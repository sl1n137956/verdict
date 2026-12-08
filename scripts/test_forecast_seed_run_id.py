"""Seed forecasts attach to the triggering collector snapshot.

Prices, scores, and run ids here are fixtures. They are not a live slate
and they do not place a bet.
"""

import contextlib
import gzip
import io
import json
import os
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import build_nba_features as feat
import collect_odds as odds
import forecast_nba_seed_elo as forecast
import nba_calibration as cal
import nba_seed_elo as seeds


UTC = timezone.utc
ROOT = Path(__file__).resolve().parent.parent
PUBLISH = ROOT / 'scripts' / 'publish_git_changes.sh'

RUN_A = '48016626911.1'
RUN_B = '48016709000.1'
RUN_ATTEMPT_2 = '48016709000.2'

NAMES = {
    'bos': 'Boston Celtics',
    'nyk': 'New York Knicks',
    'lal': 'Los Angeles Lakers',
    'gsw': 'Golden State Warriors',
}


def at(year, month, day, hour=0, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=UTC)


def game(game_id, start, home, away, home_score=None, away_score=None):
    return {
        'game_id': game_id,
        'season': 2026,
        'starts_at': start,
        'local_date': start.date(),
        'home': home,
        'away': away,
        'home_score': home_score,
        'away_score': away_score,
        'neutral': 0,
        'result_available_utc': None,
        'result_available_source': None,
    }


def slate_item(row):
    return {
        'game_id': row['game_id'],
        'home': NAMES[row['home']],
        'away': NAMES[row['away']],
        'scheduled_start_utc': odds.iso(row['starts_at']),
    }


def dk_quotes(row, capture, run_id, home_implied, away_implied):
    quotes = []
    for side, implied in (('home', home_implied), ('away', away_implied)):
        quotes.append({
            'venue': 'draftkings',
            'game_id': row['game_id'],
            'home': NAMES[row['home']],
            'away': NAMES[row['away']],
            'side': side,
            'game_side': side,
            'implied_prob': implied,
            'capture_utc': odds.iso(capture),
            'scheduled_start_utc': odds.iso(row['starts_at']),
            'run_id': run_id,
            'price_format': 'probability',
        })
    return quotes


def write_seeds(seed_dir, games, frozen):
    seed_dir.mkdir(parents=True, exist_ok=True)
    states = seeds.freeze_states(games, frozen)
    for variant, state in states.items():
        document = seeds.build_seed_document(
            state, frozen_utc=frozen, git_sha='c' * 40, schedule_hash='d' * 64, schedule_games=len(games),
        )
        seeds.write_seed(seeds.seed_path(seed_dir, variant), document)


def write_games(path, games):
    feat.write_frame(feat.games_frame(games), path, feat.GAME_COLUMNS)
    return path


def write_snapshot(history, capture, run_id, slate, quotes):
    """One collector snapshot: report, manifest, and quote rows. The run_id is exact."""
    stamp = capture.astimezone(UTC).strftime('%Y-%m-%dT%H%M%SZ')
    report = {
        'capture_utc': odds.iso(capture),
        'run_id': run_id,
        'slate': slate,
    }
    report_dir = history / 'odds' / 'nba' / 'reports'
    report_dir.mkdir(parents=True, exist_ok=True)
    (report_dir / f'{stamp}.json').write_text(json.dumps(report), encoding='utf-8')
    raw = history / 'odds' / 'nba' / 'raw' / stamp
    raw.mkdir(parents=True, exist_ok=True)
    manifest = {'capture_utc': odds.iso(capture), 'run_id': run_id, 'files': {}}
    (raw / 'manifest.json').write_text(json.dumps(manifest) + '\n', encoding='utf-8')
    if quotes:
        odds.append_jsonl_gz(history / 'odds' / 'nba' / 'quotes' / f'{stamp}.jsonl.gz', quotes)
    return stamp


def read_forecasts(history):
    rows = []
    directory = history / 'odds' / 'nba' / 'forecasts'
    if not directory.exists():
        return rows
    for path in sorted(directory.glob('*.jsonl.gz')):
        rows.extend(odds.read_jsonl_gz(path))
    return rows


def git(repo, *args, text=True):
    return subprocess.check_output(['git', '-C', str(repo), *args], text=text)


class TriggeringSnapshot(unittest.TestCase):
    def test_race_newer_snapshot_keeps_the_triggering_run(self):
        """Collector A saves a snapshot. Newer collector B saves one before the seed job writes.

        The worktree is already at B, which is the branch tip. Seed rows still
        carry A's run_id, A's game, and A's quotes. v4 joins them to A and
        does not join them to B. The push uses publish_git_changes.sh.
        """
        frozen = at(2026, 2, 1, 12)
        tip_a = at(2026, 2, 3, 0)
        tip_b = at(2026, 2, 3, 5)
        capture_a = tip_a - timedelta(hours=3)
        capture_b = tip_a - timedelta(minutes=90)
        produced = tip_a - timedelta(minutes=80)
        self.assertGreater(capture_b, capture_a)
        self.assertGreater(produced, capture_b)
        game_a = game('espn:nba:game-a', tip_a, 'bos', 'nyk')
        game_b = game('espn:nba:game-b', tip_b, 'lal', 'gsw')
        past = game('past', at(2026, 1, 1), 'bos', 'nyk', 120, 100)
        quotes_a = dk_quotes(game_a, capture_a, RUN_A, '0.41', '0.62')
        quotes_b = dk_quotes(game_b, capture_b, RUN_B, '0.72', '0.31')

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            remote = root / 'remote.git'
            stage = root / 'odds'
            seed_dir = root / 'seeds'
            games_path = write_games(root / 'games.csv', [past, game_a, game_b])
            write_seeds(seed_dir, [past, game_a, game_b], frozen)
            subprocess.check_call(['git', 'init', '--bare', '-b', 'odds-history', str(remote)])
            subprocess.check_call(['git', 'init', '-b', 'odds-history', str(stage)])
            subprocess.check_call(['git', '-C', str(stage), 'config', 'user.name', 'Test'])
            subprocess.check_call(['git', '-C', str(stage), 'config', 'user.email', 'test@example.com'])
            subprocess.check_call(['git', '-C', str(stage), 'config', 'commit.gpgsign', 'false'])
            subprocess.check_call(['git', '-C', str(stage), 'remote', 'add', 'origin', str(remote)])

            write_snapshot(stage, capture_a, RUN_A, [slate_item(game_a)], quotes_a)
            self._commit_and_push(stage, 'Record collector snapshot A')
            write_snapshot(stage, capture_b, RUN_B, [slate_item(game_b)], quotes_b)
            self._commit_and_push(stage, 'Record collector snapshot B')
            tip_b_sha = git(stage, 'rev-parse', 'HEAD').strip()
            quote_paths = [
                line for line in git(stage, 'ls-tree', '-r', '--name-only', 'HEAD').splitlines()
                if line.startswith('odds/nba/quotes/')
            ]
            self.assertEqual(len(quote_paths), 2)
            quote_blobs = {path: self._blob(remote, tip_b_sha, path) for path in quote_paths}

            summary = forecast.run(
                stage, seed_dir, games_path, run_id=RUN_A, clock=produced,
            )
            self.assertEqual(summary['run_id'], RUN_A)
            self.assertEqual(summary['capture_utc'], odds.iso(capture_a))
            self.assertEqual(summary['forecast_captured_utc'], odds.iso(produced))
            self.assertGreater(summary['wrote'], 0)

            rows = read_forecasts(stage)
            self._assert_rows_are_snapshot_a(rows, produced)
            state = seeds.load_state(forecast.state_path(stage, 'new_elo_seed24'))
            self.assertEqual(state['updated_through_utc'], odds.iso(capture_a))
            self.assertNotEqual(state['updated_through_utc'], odds.iso(capture_b))
            self.assertFalse(state['auto_promote'])

            subprocess.check_call([
                'bash', str(PUBLISH), '--repo', str(stage),
                'odds-history', 'Record NBA seed Elo forecasts', 'Forecasts unchanged.',
                'odds/nba/forecasts',
            ])
            head = git(remote, 'rev-parse', 'refs/heads/odds-history').strip()
            parent = git(remote, 'rev-parse', 'refs/heads/odds-history^').strip()
            self.assertEqual(parent, tip_b_sha)
            self.assertNotEqual(head, tip_b_sha)
            author = git(remote, 'log', '-1', '--format=%an %ae', head).strip()
            self.assertEqual(
                author,
                'github-actions[bot] 41898282+github-actions[bot]@users.noreply.github.com',
            )
            for path, blob in quote_blobs.items():
                self.assertEqual(self._blob(remote, head, path), blob)
            pushed = self._rows_from_commit(remote, head)
            self._assert_rows_are_snapshot_a(pushed, produced)
            self._assert_v4_joins_a_not_b(pushed, quotes_a, quotes_b, tip_a, tip_b)

    def test_retried_attempt_keeps_the_suffix(self):
        frozen = at(2026, 2, 1, 12)
        tip = at(2026, 2, 4, 0)
        bare_capture = tip - timedelta(hours=2)
        attempt1_capture = tip - timedelta(hours=3)
        attempt2_capture = tip - timedelta(hours=4)
        self.assertGreater(bare_capture, attempt1_capture)
        game_bare = game('espn:nba:bare', tip, 'lal', 'gsw')
        game_1 = game('espn:nba:attempt-1', tip, 'lal', 'gsw')
        game_2 = game('espn:nba:attempt-2', tip, 'bos', 'nyk')
        past = game('past', at(2026, 1, 1), 'bos', 'nyk', 110, 100)
        self.assertEqual(forecast.compose_triggering_run_id('48016709000', '2'), RUN_ATTEMPT_2)
        self.assertEqual(
            forecast.resolve_triggering_run_id(workflow_run_id='48016709000', workflow_run_attempt='2'),
            RUN_ATTEMPT_2,
        )
        self.assertEqual(forecast.resolve_triggering_run_id(run_id=RUN_ATTEMPT_2), RUN_ATTEMPT_2)
        self.assertNotEqual(RUN_ATTEMPT_2, '48016709000')
        self.assertNotEqual(RUN_ATTEMPT_2, '48016709000.1')

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            history = root / 'history'
            seed_dir = root / 'seeds'
            games_path = write_games(root / 'games.csv', [past, game_bare, game_1, game_2])
            write_seeds(seed_dir, [past, game_bare, game_1, game_2], frozen)
            write_snapshot(history, attempt2_capture, RUN_ATTEMPT_2, [slate_item(game_2)], [])
            write_snapshot(history, attempt1_capture, '48016709000.1', [slate_item(game_1)], [])
            write_snapshot(history, bare_capture, '48016709000', [slate_item(game_bare)], [])
            env = os.environ.copy()
            env['GITHUB_RUN_ID'] = '111'
            env['GITHUB_RUN_ATTEMPT'] = '1'
            with mock.patch.dict(os.environ, env, clear=False):
                buffer = io.StringIO()
                with contextlib.redirect_stdout(buffer):
                    code = forecast.main([
                        '--history-dir', str(history),
                        '--seed-dir', str(seed_dir),
                        '--games', str(games_path),
                        '--workflow-run-id', '48016709000',
                        '--workflow-run-attempt', '2',
                    ])
            self.assertEqual(code, 0, buffer.getvalue())
            rows = read_forecasts(history)
            self.assertTrue(rows)
            self.assertTrue(all(row['run_id'] == RUN_ATTEMPT_2 for row in rows))
            self.assertEqual({row['game_id'] for row in rows}, {'espn:nba:attempt-2'})
            self.assertNotIn('111.1', {row['run_id'] for row in rows})
            self.assertNotIn('48016709000', {row['run_id'] for row in rows})
            self.assertNotIn('48016709000.1', {row['run_id'] for row in rows})
            self.assertIn('48016709000.2', buffer.getvalue())

    def test_missing_triggering_snapshot_writes_no_rows(self):
        frozen = at(2026, 2, 1, 12)
        tip = at(2026, 2, 4, 0)
        capture = tip - timedelta(hours=3)
        other = game('espn:nba:other', tip, 'lal', 'gsw')
        past = game('past', at(2026, 1, 1), 'bos', 'nyk', 110, 100)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            history = root / 'history'
            seed_dir = root / 'seeds'
            games_path = write_games(root / 'games.csv', [past, other])
            write_seeds(seed_dir, [past, other], frozen)
            write_snapshot(history, capture, RUN_B, [slate_item(other)], dk_quotes(other, capture, RUN_B, '0.72', '0.31'))
            sentinel_row = {
                'model_name': 'new_elo_seed24',
                'game_id': 'espn:nba:old',
                'forecast_captured_utc': odds.iso(capture),
                'home_win_prob': 0.5,
                'status': 'ok',
            }
            sentinel = history / 'odds' / 'nba' / 'forecasts' / 'sentinel.jsonl.gz'
            odds.append_jsonl_gz(sentinel, [sentinel_row])
            before = sentinel.read_bytes()
            with self.subTest('another snapshot is not a substitute'):
                with self.assertRaises(RuntimeError) as caught:
                    forecast.run(history, seed_dir, games_path, run_id=RUN_A, clock=capture)
                message = str(caught.exception)
                self.assertIn(RUN_A, message)
                self.assertIn('No forecast rows were written', message)
                self.assertEqual(sentinel.read_bytes(), before)
                self.assertFalse((history / 'odds' / 'nba' / 'forecasts' / 'state').exists())
                self.assertEqual(read_forecasts(history), [sentinel_row])
            with self.subTest('cli exits nonzero'):
                buffer = io.StringIO()
                with contextlib.redirect_stdout(buffer):
                    code = forecast.main([
                        '--history-dir', str(history),
                        '--seed-dir', str(seed_dir),
                        '--games', str(games_path),
                        '--run-id', RUN_A,
                    ])
                self.assertEqual(code, 1)
                self.assertIn('No forecast rows were written', buffer.getvalue())
                self.assertIn(RUN_A, buffer.getvalue())
                self.assertEqual(sentinel.read_bytes(), before)
                self.assertFalse((history / 'odds' / 'nba' / 'forecasts' / 'state').exists())

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            history = root / 'history'
            seed_dir = root / 'seeds'
            games_path = write_games(root / 'games.csv', [past, other])
            write_seeds(seed_dir, [past, other], frozen)
            report_dir = history / 'odds' / 'nba' / 'reports'
            report_dir.mkdir(parents=True)
            (report_dir / 'only-report.json').write_text(json.dumps({
                'capture_utc': odds.iso(capture),
                'run_id': RUN_A,
                'slate': [slate_item(other)],
            }), encoding='utf-8')
            with self.subTest('report without a manifest'):
                with self.assertRaises(RuntimeError) as caught:
                    forecast.run(history, seed_dir, games_path, run_id=RUN_A, clock=capture)
                self.assertIn('No forecast rows were written', str(caught.exception))
                self.assertEqual(read_forecasts(history), [])
                self.assertFalse((history / 'odds' / 'nba' / 'forecasts' / 'state').exists())

    def test_capture_timestamp_is_preserved_and_inside_cutoff_rows_are_ineligible(self):
        frozen = at(2026, 2, 1, 12)
        tip = at(2026, 2, 5, 0)
        snapshot_at = tip - timedelta(hours=3)
        game_row = game('espn:nba:timed', tip, 'bos', 'nyk')
        past = game('past', at(2026, 1, 1), 'bos', 'nyk', 101, 99)
        run_id = '48016626911.1'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            seed_dir = root / 'seeds'
            games_path = write_games(root / 'games.csv', [past, game_row])
            write_seeds(seed_dir, [past, game_row], frozen)
            quotes = dk_quotes(game_row, snapshot_at, run_id, '0.44', '0.60')

            with self.subTest('production time is kept when the row is still eligible'):
                history = root / 'eligible'
                produced = tip - timedelta(minutes=70)
                write_snapshot(history, snapshot_at, run_id, [slate_item(game_row)], quotes)
                forecast.run(history, seed_dir, games_path, run_id=run_id, clock=produced)
                rows = read_forecasts(history)
                self.assertTrue(rows)
                for row in rows:
                    self.assertEqual(row['forecast_captured_utc'], odds.iso(produced))
                    self.assertNotEqual(row['forecast_captured_utc'], odds.iso(snapshot_at))
                    self.assertTrue(row['eligible_pregame'])
                    self.assertGreaterEqual(row['minutes_to_start'], 60)
                    self.assertEqual(row['run_id'], run_id)
                chosen = cal.select_decision(tip, quotes, rows, 60)
                self.assertEqual(chosen['snapshot_run_id'], run_id)
                self.assertIn('new_elo_seed24', chosen['forecasts'])
                kept = chosen['forecasts']['new_elo_seed24']
                self.assertEqual(kept['row']['forecast_captured_utc'], odds.iso(produced))
                self.assertEqual(kept['row']['run_id'], run_id)

            with self.subTest('a row produced inside the cutoff stays ineligible'):
                history = root / 'inside'
                produced = tip - timedelta(minutes=20)
                write_snapshot(history, snapshot_at, run_id, [slate_item(game_row)], quotes)
                forecast.run(history, seed_dir, games_path, run_id=run_id, clock=produced)
                rows = read_forecasts(history)
                self.assertTrue(rows)
                for row in rows:
                    self.assertEqual(row['forecast_captured_utc'], odds.iso(produced))
                    self.assertNotEqual(row['forecast_captured_utc'], odds.iso(snapshot_at))
                    self.assertFalse(row['eligible_pregame'])
                    self.assertLess(row['minutes_to_start'], 60)
                    self.assertEqual(row['run_id'], run_id)
                chosen = cal.select_decision(tip, quotes, rows, 60)
                self.assertEqual(chosen['snapshot_run_id'], run_id)
                self.assertEqual(chosen['quotes']['draftkings']['home']['run_id'], run_id)
                for variant in seeds.ALL_VARIANTS:
                    self.assertNotIn(variant, chosen['forecasts'])

    def test_old_seed_rows_without_run_id_are_not_backfilled(self):
        frozen = at(2026, 2, 1, 12)
        tip = at(2026, 2, 6, 0)
        snapshot_at = tip - timedelta(hours=3)
        produced = tip - timedelta(minutes=70)
        game_row = game('espn:nba:game-a', tip, 'bos', 'nyk')
        past = game('past', at(2026, 1, 1), 'bos', 'nyk', 100, 90)
        old = {
            'model_name': 'new_elo_seed24',
            'game_id': 'espn:nba:game-a',
            'forecast_captured_utc': odds.iso(tip - timedelta(hours=5)),
            'scheduled_start_utc': odds.iso(tip),
            'home_win_prob': 0.5,
            'status': 'ok',
            'home_team': 'bos',
            'away_team': 'nyk',
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            history = root / 'history'
            seed_dir = root / 'seeds'
            games_path = write_games(root / 'games.csv', [past, game_row])
            write_seeds(seed_dir, [past, game_row], frozen)
            quotes = dk_quotes(game_row, snapshot_at, RUN_A, '0.41', '0.62')
            write_snapshot(history, snapshot_at, RUN_A, [slate_item(game_row)], quotes)
            day = tip.astimezone(feat.EASTERN).date().isoformat()
            odds.append_jsonl_gz(history / 'odds' / 'nba' / 'forecasts' / f'{day}.jsonl.gz', [old])
            forecast.run(history, seed_dir, games_path, run_id=RUN_A, clock=produced)
            rows = read_forecasts(history)
            untouched = [row for row in rows if 'run_id' not in row]
            self.assertEqual(untouched, [old])
            stamped = [row for row in rows if row.get('run_id') == RUN_A]
            self.assertEqual(len(stamped), 3)
            self.assertTrue(all(row['game_id'] == 'espn:nba:game-a' for row in stamped))
            chosen = cal.select_decision(tip, quotes, rows, 60)
            self.assertEqual(chosen['snapshot_run_id'], RUN_A)
            self.assertEqual(chosen['forecasts']['new_elo_seed24']['row']['run_id'], RUN_A)
            self.assertNotIn('run_id', untouched[0])

    def test_workflow_reads_the_triggering_run_and_publishes_with_the_script(self):
        text = (ROOT / '.github' / 'workflows' / 'forecast-nba-seed-elo.yml').read_text(encoding='utf-8')
        self.assertIn('github.event.workflow_run.id', text)
        self.assertIn('github.event.workflow_run.run_attempt', text)
        self.assertIn('--workflow-run-id', text)
        self.assertIn('--workflow-run-attempt', text)
        self.assertIn('publish_git_changes.sh', text)
        self.assertIn('odds-history', text)
        self.assertIn('odds/nba/forecasts', text)
        self.assertIn('Refusing to use the latest snapshot', text)
        self.assertNotIn('python scripts/forecast_nba_seed_elo.py --history-dir "$STAGE"\n', text)
        ci = (ROOT / '.github' / 'workflows' / 'test-nba-features.yml').read_text(encoding='utf-8')
        self.assertIn('python scripts/test_forecast_seed_run_id.py', ci)

    def _assert_rows_are_snapshot_a(self, rows, produced):
        self.assertEqual(len(rows), 3)
        self.assertEqual({row['model_name'] for row in rows}, set(seeds.ALL_VARIANTS))
        for row in rows:
            self.assertEqual(row['run_id'], RUN_A)
            self.assertNotEqual(row['run_id'], RUN_B)
            self.assertEqual(row['game_id'], 'espn:nba:game-a')
            self.assertEqual(row['home_team'], 'bos')
            self.assertEqual(row['away_team'], 'nyk')
            self.assertEqual(row['scheduled_start_utc'], odds.iso(at(2026, 2, 3, 0)))
            self.assertEqual(row['forecast_captured_utc'], odds.iso(produced))
            self.assertTrue(row['eligible_pregame'])
            self.assertIs(row['auto_promote'], False)
            self.assertEqual(row['status'], 'ok')

    def _assert_v4_joins_a_not_b(self, rows, quotes_a, quotes_b, tip_a, tip_b):
        joined = cal.select_decision(tip_a, quotes_a, rows, 60)
        self.assertEqual(joined['snapshot_run_id'], RUN_A)
        self.assertEqual(joined['quotes']['draftkings']['home']['run_id'], RUN_A)
        self.assertEqual(joined['quotes']['draftkings']['home']['game_id'], 'espn:nba:game-a')
        self.assertEqual(joined['quotes']['draftkings']['home']['implied_prob'], '0.41')
        self.assertEqual(joined['quotes']['draftkings']['away']['implied_prob'], '0.62')
        for variant in seeds.ALL_VARIANTS:
            self.assertEqual(joined['forecasts'][variant]['row']['run_id'], RUN_A)
            self.assertEqual(joined['forecasts'][variant]['row']['game_id'], 'espn:nba:game-a')
        stolen = cal.select_decision(tip_b, quotes_b, rows, 60)
        self.assertEqual(stolen['snapshot_run_id'], RUN_B)
        self.assertEqual(stolen['quotes']['draftkings']['home']['run_id'], RUN_B)
        self.assertEqual(stolen['quotes']['draftkings']['home']['game_id'], 'espn:nba:game-b')
        self.assertEqual(stolen['quotes']['draftkings']['home']['implied_prob'], '0.72')
        for variant in seeds.ALL_VARIANTS:
            self.assertNotIn(variant, stolen['forecasts'])

    def _commit_and_push(self, repo, message):
        subprocess.check_call(['git', '-C', str(repo), 'add', '-A'])
        subprocess.check_call(['git', '-C', str(repo), 'commit', '-m', message])
        subprocess.check_call(['git', '-C', str(repo), 'push', 'origin', 'HEAD:odds-history'])

    def _blob(self, repo, rev, path):
        return git(repo, 'rev-parse', f'{rev}:{path}').strip()

    def _rows_from_commit(self, repo, rev):
        listing = git(repo, 'ls-tree', '-r', '--name-only', rev)
        paths = [
            line for line in listing.splitlines()
            if line.startswith('odds/nba/forecasts/') and line.endswith('.jsonl.gz')
        ]
        self.assertEqual(paths, ['odds/nba/forecasts/2026-02-02.jsonl.gz'])
        rows = []
        for path in paths:
            blob = subprocess.check_output(['git', '-C', str(repo), 'cat-file', 'blob', f'{rev}:{path}'])
            text = gzip.decompress(blob).decode('utf-8')
            for line in text.splitlines():
                if line.strip():
                    rows.append(json.loads(line))
        return rows


if __name__ == '__main__':
    unittest.main()
