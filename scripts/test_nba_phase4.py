"""Phase 4 tests. Scores and prices here are fixtures, not real results or odds.

The frozen seed files under data/nba/seeds are checked, not rewritten.
"""

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

import build_nba_features as feat
import collect_odds as odds
import compare_nba_models as compare
import forecast_nba_seed_elo as forecast
import nba_models as models
import nba_seed_elo as seeds


UTC = timezone.utc
SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent


def at(year, month, day, hour=0, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=UTC)


def game(game_id, start, home, away, home_score=None, away_score=None, neutral=0,
         season=2026, available=None):
    return {
        'game_id': game_id,
        'season': season,
        'starts_at': start,
        'local_date': start.date(),
        'home': home,
        'away': away,
        'home_score': home_score,
        'away_score': away_score,
        'neutral': neutral,
        'result_available_utc': available,
        'result_available_source': 'test_fixture' if available is not None else None,
    }


def dump_game(row):
    return {
        'game_id': row['game_id'],
        'season': row['season'],
        'starts_at': odds.iso(row['starts_at']),
        'home': row['home'],
        'away': row['away'],
        'home_score': row['home_score'],
        'away_score': row['away_score'],
        'neutral': row['neutral'],
        'result_available_utc': odds.iso(row['result_available_utc']) if row.get('result_available_utc') else None,
    }


def feature_frame(rows, dataset, basis, lag):
    frame = pd.DataFrame(rows)
    frame['dataset'] = dataset
    frame['timing_basis'] = basis
    frame['assumed_lag_hours'] = lag
    return frame


def base_feature(game_id, start, cutoff, elo=0.0):
    row = {name: np.nan for name in models.FEATURES}
    row.update({
        'game_id': game_id,
        'row_kind': 'schedule',
        'starts_at_utc': odds.iso(start),
        'cutoff_at_utc': odds.iso(cutoff),
        'home_team': 'bos',
        'away_team': 'nyk',
        'home_elo': 1500.0 + elo,
        'away_elo': 1500.0,
        'elo_diff': elo,
        'neutral': 0,
        'home_form_games': 0,
        'away_form_games': 0,
        'home_sos_games': 0,
        'away_sos_games': 0,
        'home_rest_games': 0,
        'away_rest_games': 0,
    })
    return row


class SeedRules(unittest.TestCase):
    def test_seed_file_is_immutable(self):
        frozen = at(2026, 1, 10, 12)
        state = seeds.control_state(frozen)
        document = seeds.build_seed_document(
            state, frozen_utc=frozen, git_sha='a' * 40, schedule_hash='b' * 64, schedule_games=0,
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'new_elo_1500.json'
            seeds.write_seed(path, document)
            original = path.read_bytes()
            with self.assertRaises(seeds.SeedFrozenError):
                seeds.write_seed(path, document)
            self.assertEqual(path.read_bytes(), original)
            loaded = seeds.load_seed(path)
            self.assertEqual(loaded['seed_version'], document['seed_version'])
            self.assertIn('assumed timing', loaded['timing_label'])
            self.assertFalse(loaded['auto_promote'])
            self.assertEqual(loaded['comparison_role'], 'check')

    def test_only_an_observed_timestamp_can_update(self):
        frozen = at(2026, 1, 10, 12)
        state = seeds.control_state(frozen)
        scored = game('silent', at(2026, 1, 11), 'bos', 'nyk', 120, 100)
        observed_late = game('late', at(2026, 1, 11), 'bos', 'nyk', 120, 100, available=at(2026, 1, 13))
        observed_at_cutoff = game('edge', at(2026, 1, 11), 'bos', 'nyk', 120, 100, available=at(2026, 1, 12))
        observed = game('seen', at(2026, 1, 11), 'bos', 'nyk', 120, 100, available=at(2026, 1, 11, 18))
        cutoff = at(2026, 1, 12)
        untouched = seeds.advance(state, [scored, observed_late, observed_at_cutoff], cutoff)
        self.assertEqual(seeds.canonical_bytes(seeds.ratings_blob(untouched)), seeds.canonical_bytes(seeds.ratings_blob(state)))
        moved = seeds.advance(state, [observed], cutoff)
        self.assertNotEqual(moved['teams']['bos']['elo'], state['teams']['bos']['elo'])
        self.assertIn('seen', moved['included_game_ids'])
        self.assertNotIn('silent', moved['included_game_ids'])

    def test_dec4_finals_never_move_the_24_hour_seed(self):
        frozen = at(2026, 12, 5, 12)
        state = seeds.replay_assumed([], 'new_elo_seed24', frozen)
        state['seed_version'] = 'fixture'
        stamped = [
            game(game_id, at(2026, 12, 5), 'bos', 'nyk', 120, 100, available=at(2026, 12, 5, 18))
            for game_id in seeds.SEED24_NEVER_APPLIED
        ]
        after = seeds.advance(state, stamped, at(2026, 12, 6))
        self.assertEqual(after['teams']['bos']['elo'], state['teams']['bos']['elo'])
        for game_id in seeds.SEED24_NEVER_APPLIED:
            self.assertNotIn(game_id, after['included_game_ids'])
        self.assertEqual(seeds.SEED24_NEVER_APPLIED, ('espn:nba:401909450', 'espn:nba:401909451'))

    def test_included_game_is_not_applied_again(self):
        frozen = at(2026, 1, 10, 12)
        early = game('early', at(2026, 1, 1), 'bos', 'nyk', 130, 100)
        state = seeds.replay_assumed([early], 'new_elo_seed24', frozen)
        self.assertIn('early', state['included_game_ids'])
        before = state['teams']['bos']['elo']
        stamped = game('early', at(2026, 1, 1), 'bos', 'nyk', 130, 100, available=at(2026, 1, 11))
        after = seeds.advance(state, [stamped], at(2026, 1, 12))
        self.assertEqual(after['teams']['bos']['elo'], before)
        self.assertEqual(after['included_game_ids'], state['included_game_ids'])

    def test_six_and_twenty_four_keep_separate_included_sets(self):
        frozen = at(2026, 1, 10, 12)
        shared = game('shared', at(2026, 1, 1), 'bos', 'nyk', 120, 100)
        recent = game('recent', at(2026, 1, 10), 'bos', 'nyk', 120, 100)
        games = [shared, recent]
        seed24 = seeds.replay_assumed(games, 'new_elo_seed24', frozen)
        seed6 = seeds.replay_assumed(games, 'new_elo_seed6', frozen)
        seeds.assert_separate_included_sets(seed24, seed6)
        self.assertIn('shared', seed24['included_game_ids'])
        self.assertIn('shared', seed6['included_game_ids'])
        self.assertNotIn('recent', seed24['included_game_ids'])
        self.assertIn('recent', seed6['included_game_ids'])
        self.assertIsNot(seed24['included_game_ids'], seed6['included_game_ids'])
        stamped = [
            game('shared', at(2026, 1, 1), 'bos', 'nyk', 120, 100, available=at(2026, 1, 11)),
            game('recent', at(2026, 1, 10), 'bos', 'nyk', 120, 100, available=at(2026, 1, 11)),
        ]
        cutoff = at(2026, 1, 12)
        next24 = seeds.advance(seed24, stamped, cutoff)
        next6 = seeds.advance(seed6, stamped, cutoff)
        self.assertNotEqual(next24['teams']['bos']['elo'], seed24['teams']['bos']['elo'])
        self.assertEqual(next6['teams']['bos']['elo'], seed6['teams']['bos']['elo'])
        self.assertIn('recent', next24['included_game_ids'])
        self.assertEqual(next6['included_game_ids'], seed6['included_game_ids'])

    def test_restart_is_byte_identical_and_does_not_double_apply(self):
        frozen = at(2026, 1, 10, 12)
        state = seeds.control_state(frozen)
        final = game('final', at(2026, 1, 11), 'bos', 'nyk', 110, 100, available=at(2026, 1, 11, 18))
        cutoff = at(2026, 1, 12)
        once = seeds.advance(state, [final], cutoff)
        twice = seeds.advance(once, [final], cutoff)
        self.assertEqual(
            seeds.canonical_bytes(seeds.ratings_blob(once)),
            seeds.canonical_bytes(seeds.ratings_blob(twice)),
        )
        self.assertEqual(once['teams']['bos']['games'], twice['teams']['bos']['games'])
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            state_path = directory / 'state.json'
            games_path = directory / 'games.json'
            seeds.save_state(state_path, once)
            games_path.write_text(json.dumps([dump_game(final)]), encoding='utf-8')
            code = (
                'import json, sys\n'
                'from pathlib import Path\n'
                'sys.path.insert(0, sys.argv[1])\n'
                'import nba_seed_elo as elo\n'
                'state = elo.load_state(Path(sys.argv[2]))\n'
                'rows = json.loads(Path(sys.argv[3]).read_text())\n'
                'games = [elo.game_from_json(row) for row in rows]\n'
                'cutoff = elo.parse_time(sys.argv[4])\n'
                'again = elo.advance(state, games, cutoff)\n'
                'sys.stdout.buffer.write(elo.canonical_bytes(elo.ratings_blob(again)))\n'
            )
            completed = subprocess.run(
                [sys.executable, '-c', code, str(SCRIPTS), str(state_path), str(games_path), odds.iso(cutoff)],
                check=True, capture_output=True,
            )
        self.assertEqual(completed.stdout, seeds.canonical_bytes(seeds.ratings_blob(once)))


class ComparisonRules(unittest.TestCase):
    def setUp(self):
        rows = []
        games = []
        for index in range(40):
            start = at(2024, 1, 1) + timedelta(days=index)
            home_win = index % 2 == 0
            rows.append(base_feature(f'train-{index}', start, start - timedelta(minutes=60), elo=8.0 if home_win else -8.0))
            games.append(game(f'train-{index}', start, 'bos', 'nyk', 110 if home_win else 100, 100 if home_win else 110))
        self.train_frame = feature_frame(rows, feat.HISTORICAL, feat.ASSUMED, 24)
        self.train_games = games
        labeled = models.labeled_schedule(self.train_frame, games, lag=24)
        self.logistic, self.boosting, _params = models.fit_pair(labeled, min_samples_leaf=5, max_iter=20)
        self.frozen = at(2024, 3, 1)
        self.before = game('before', at(2024, 2, 1), 'bos', 'nyk', 110, 100)
        self.after = game('after', at(2024, 3, 15), 'bos', 'nyk', 110, 100)
        self.features = feature_frame([
            base_feature('before', self.before['starts_at'], self.before['starts_at'] - timedelta(minutes=60)),
            base_feature('after', self.after['starts_at'], self.after['starts_at'] - timedelta(minutes=90), elo=3.0),
            base_feature('after-late', self.after['starts_at'], self.after['starts_at'] - timedelta(minutes=30), elo=99.0),
        ], feat.VERIFIED, feat.OBSERVED, np.nan)
        self.features.loc[self.features['game_id'] == 'after-late', 'game_id'] = 'after'

    def _forecast(self, model, game_id, probability, start, minutes=120, **extra):
        row = {
            'model_name': model,
            'game_id': game_id,
            'forecast_captured_utc': odds.iso(start - timedelta(minutes=minutes)),
            'scheduled_start_utc': odds.iso(start),
            'minutes_to_start': minutes,
            'eligible_pregame': minutes >= 60,
            'home_win_prob': probability,
            'status': 'ok',
            'home_team': 'bos',
            'away_team': 'nyk',
        }
        row.update(extra)
        return row

    def _report(self, forecasts):
        return compare.verified_report(
            self.train_games + [self.before, self.after],
            self.features,
            forecasts,
            self.logistic,
            self.boosting,
            frozen_utc=self.frozen,
            live_model_names={'live_elo'},
        )

    def test_games_before_the_freeze_are_not_scored(self):
        forecasts = [
            self._forecast('new_elo_seed24', 'before', 0.99, self.before['starts_at']),
            self._forecast('new_elo_seed24', 'after', 0.55, self.after['starts_at']),
            self._forecast('new_elo_seed6', 'after', 0.55, self.after['starts_at']),
            self._forecast('new_elo_1500', 'after', 0.55, self.after['starts_at']),
        ]
        report = self._report(forecasts)
        self.assertGreaterEqual(report['finals_before_freeze_not_scored'], 1)
        self.assertEqual(report['finals_after_freeze'], 1)
        primary = next(row for row in report['primary'] if row['model'] == 'new_elo_seed24')
        self.assertEqual(primary['games'], 1)
        rendered = compare.render_verified(report)
        self.assertIn('not scored', rendered)

    def test_default_live_model_is_the_pick_engine_not_the_page(self):
        self.assertEqual(compare.LIVE_MODEL_DEFAULT, 'verdict_live_elo_pick_engine')
        forecasts = [
            self._forecast('new_elo_seed24', 'after', 0.55, self.after['starts_at']),
            self._forecast('new_elo_seed6', 'after', 0.55, self.after['starts_at']),
            self._forecast('new_elo_1500', 'after', 0.55, self.after['starts_at']),
            self._forecast('verdict_live_elo_pick_engine', 'after', 0.62, self.after['starts_at']),
            self._forecast('verdict_live_elo_page', 'after', 0.11, self.after['starts_at']),
        ]
        report = compare.verified_report(
            self.train_games + [self.before, self.after],
            self.features,
            forecasts,
            self.logistic,
            self.boosting,
            frozen_utc=self.frozen,
            live_model_names={compare.LIVE_MODEL_DEFAULT},
        )
        live = next(row for row in report['pick_engine'] if row['model'] == 'verdict_live_elo_pick_engine')
        page = next(row for row in report['page'] if row['model'] == 'verdict_live_elo_page')
        self.assertAlmostEqual(live['log_loss'], compare.log_loss([1], [0.62]))
        self.assertEqual(page['role'], 'forecast users see')
        self.assertEqual(page['games'], 1)
        self.assertAlmostEqual(page['log_loss'], compare.log_loss([1], [0.11]))
        self.assertNotIn('verdict_live_elo_page', report['ignored_forecast_names'])
        self.assertEqual(report['n_page'], 1)
        self.assertEqual(report['n_pick_engine'], 1)

    def test_live_elo_is_the_saved_forecast_only(self):
        forecasts = [
            self._forecast('new_elo_seed24', 'after', 0.20, self.after['starts_at']),
            self._forecast('new_elo_seed6', 'after', 0.85, self.after['starts_at']),
            self._forecast('new_elo_1500', 'after', 0.40, self.after['starts_at']),
            self._forecast(
                'live_elo', 'after', 0.62, self.after['starts_at'],
                recomputed_home_win_prob=0.11,
            ),
        ]
        report = self._report(forecasts)
        self.assertEqual(report['n_primary'], 1)
        self.assertEqual(report['n_pick_engine'], 1)
        self.assertFalse(report['live_elo_recomputed'])
        self.assertFalse(report['boosting_in_comparison'])
        live = next(row for row in report['pick_engine'] if row['model'] == 'live_elo')
        self.assertEqual(live['role'], 'primary live baseline')
        self.assertAlmostEqual(live['log_loss'], compare.log_loss([1], [0.62]))
        self.assertNotAlmostEqual(live['log_loss'], compare.log_loss([1], [0.11]))
        without_live = self._report(forecasts[:-1])
        self.assertEqual(without_live['n_primary'], 1)
        self.assertEqual(without_live['n_pick_engine'], 0)

    def test_a_better_check_is_not_promoted(self):
        forecasts = [
            self._forecast('new_elo_seed24', 'after', 0.20, self.after['starts_at']),
            self._forecast('new_elo_seed6', 'after', 0.90, self.after['starts_at']),
            self._forecast('new_elo_1500', 'after', 0.90, self.after['starts_at']),
        ]
        report = self._report(forecasts)
        seed24 = next(row for row in report['primary'] if row['model'] == 'new_elo_seed24')
        seed6 = next(row for row in report['primary'] if row['model'] == 'new_elo_seed6')
        self.assertNotIn('boosting', [row['model'] for row in report['primary']])
        self.assertLess(seed6['log_loss'], seed24['log_loss'])
        self.assertEqual(report['primary_baseline'], 'new_elo_seed24')
        self.assertEqual(report['checks'], ['new_elo_seed6', 'new_elo_1500'])
        self.assertFalse(report['auto_promoted'])
        self.assertEqual(seed24['role'], 'primary_baseline')
        self.assertEqual(seed6['role'], 'check')
        text = compare.render_verified(report)
        self.assertIn(seeds.PRIMARY_BASELINE_STATEMENT, text)
        self.assertIn('still a check', text)
        self.assertIn(
            'Both finals were first observed at 3:26 AM PT on Dec 5 '
            '(result_available_utc 2026-12-05T11:26:02Z), before the freeze, but fell outside '
            "the primary seed's 24-hour assumed-availability cutoff.",
            text,
        )
        self.assertNotIn('have no result_available_utc', text)
        self.assertNotIn('first-seen ledger existed', text)

    def test_inside_60_minutes_is_not_eligible(self):
        forecasts = [
            self._forecast('new_elo_seed24', 'after', 0.99, self.after['starts_at'], minutes=20),
            self._forecast('new_elo_seed6', 'after', 0.55, self.after['starts_at']),
            self._forecast('new_elo_1500', 'after', 0.55, self.after['starts_at']),
        ]
        report = self._report(forecasts)
        self.assertEqual(report['n_primary'], 0)
        primary = next(row for row in report['primary'] if row['model'] == 'new_elo_seed24')
        self.assertEqual(primary['games'], 0)

    def test_dataset_labels_are_refused_when_mixed(self):
        historical = self.train_frame
        verified = self.features
        models.assert_assumed_training_frame(historical, 24)
        models.assert_verified_scoring_frame(verified)
        mixed = pd.concat([historical, verified], ignore_index=True)
        with self.assertRaises(RuntimeError):
            feat.require_single_dataset(mixed)
        with self.assertRaises(RuntimeError):
            models.assert_assumed_training_frame(verified, 24)
        with self.assertRaises(RuntimeError):
            models.assert_verified_scoring_frame(historical)
        with self.assertRaises(RuntimeError):
            models.labeled_schedule(verified, self.train_games, lag=24)

    def test_historical_mode_is_exploratory_and_has_no_live_elo(self):
        report = compare.historical_report(self.train_frame, self.train_games, 24)
        self.assertTrue(report['exploratory'])
        self.assertEqual(report['timing_basis'], feat.ASSUMED)
        self.assertFalse(report['live_elo_included'])
        self.assertEqual(report['primary_baseline'], 'new_elo_seed24')
        self.assertFalse(report['auto_promoted'])
        self.assertFalse(report['boosting_in_comparison'])
        names = [row['model'] for row in report['models']]
        self.assertEqual(names, ['new_elo_assumed_lag_24h', 'logistic'])
        text = compare.render_historical(report)
        self.assertIn('EXPLORATORY', text)
        self.assertIn('assumed_lag', text)
        self.assertIn(seeds.PRIMARY_BASELINE_STATEMENT, text)
        self.assertIn(compare.NO_WINNER_SENTENCE, text)
        self.assertNotIn('live_elo', text)
        self.assertIn('espn:nba:401909450', text)
        self.assertIn('espn:nba:401909451', text)
        self.assertIn(
            'Both finals were first observed at 3:26 AM PT on Dec 5 '
            '(result_available_utc 2026-12-05T11:26:02Z), before the freeze, but fell outside '
            "the primary seed's 24-hour assumed-availability cutoff.",
            text,
        )
        self.assertNotIn('have no result_available_utc', text)
        self.assertNotIn('first-seen ledger existed', text)


class ForecastAndDraftKings(unittest.TestCase):
    def test_snapshot_before_the_freeze_is_not_backfilled(self):
        frozen = at(2026, 2, 1, 12)
        past = game('past', at(2026, 1, 1), 'bos', 'nyk', 120, 100)
        future = game('espn:nba:future', frozen + timedelta(days=2), 'bos', 'nyk')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            seed_dir = root / 'seeds'
            history = root / 'history'
            self._write_seeds(seed_dir, [past, future], frozen)
            self._write_report(history, frozen - timedelta(days=1), future['starts_at'])
            summary = forecast.run(
                history, seed_dir, self._write_games(root, [past, future]), run_id='fixture-run.1',
            )
            self.assertEqual(summary['wrote'], 0)
            self.assertIn('before the seed freeze', summary['skipped'])
            self.assertFalse((history / 'odds' / 'nba' / 'forecasts' / 'state').exists())

    def test_rerunning_a_snapshot_does_not_double_apply_or_duplicate(self):
        frozen = at(2026, 2, 1, 12)
        past = game('past', at(2026, 1, 1), 'bos', 'nyk', 120, 100)
        future_start = frozen + timedelta(days=2)
        future = game('espn:nba:future', future_start, 'bos', 'nyk')
        stamped = game('past', at(2026, 1, 1), 'bos', 'nyk', 120, 100, available=frozen + timedelta(hours=1))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            seed_dir = root / 'seeds'
            history = root / 'history'
            self._write_seeds(seed_dir, [past, future], frozen)
            seed_bytes = {path.name: path.read_bytes() for path in seed_dir.glob('*.json')}
            games_path = self._write_games(root, [stamped, future])
            capture = frozen + timedelta(hours=2)
            self._write_report(history, capture, future_start)
            first = forecast.run(history, seed_dir, games_path, run_id='fixture-run.1')
            self.assertGreater(first['wrote'], 0)
            seed24 = seeds.state_from_seed(seeds.load_seed(seeds.seed_path(seed_dir, 'new_elo_seed24')))
            state_path = forecast.state_path(history, 'new_elo_seed24')
            runtime = seeds.load_state(state_path)
            self.assertEqual(runtime['teams']['bos']['elo'], seed24['teams']['bos']['elo'])
            self.assertEqual(runtime['teams']['bos']['games'], seed24['teams']['bos']['games'])
            control = seeds.load_state(forecast.state_path(history, 'new_elo_1500'))
            self.assertEqual(control['teams']['bos']['games'], 1)
            self.assertIn('past', control['included_game_ids'])
            blob = seeds.canonical_bytes(seeds.ratings_blob(runtime))
            control_blob = seeds.canonical_bytes(seeds.ratings_blob(control))
            second = forecast.run(history, seed_dir, games_path, run_id='fixture-run.1')
            self.assertEqual(second['wrote'], 0)
            self.assertEqual(seeds.canonical_bytes(seeds.ratings_blob(seeds.load_state(state_path))), blob)
            self.assertEqual(
                seeds.canonical_bytes(seeds.ratings_blob(seeds.load_state(forecast.state_path(history, 'new_elo_1500')))),
                control_blob,
            )
            for path in seed_dir.glob('*.json'):
                self.assertEqual(path.read_bytes(), seed_bytes[path.name])
            rows = []
            for path in (history / 'odds' / 'nba' / 'forecasts').glob('*.jsonl.gz'):
                rows.extend(odds.read_jsonl_gz(path))
            keys = {(row['model_name'], row['game_id'], row['forecast_captured_utc']) for row in rows}
            self.assertEqual(len(keys), len(rows))
            self.assertTrue(any(row['model_name'] == 'new_elo_seed24' and row['status'] == 'ok' for row in rows))
            self.assertTrue(all(row['comparison_role'] == 'check' for row in rows if row['model_name'] != 'new_elo_seed24'))

    def test_draftkings_needs_both_captures_before_the_cutoff(self):
        frozen = at(2026, 3, 1, 12)
        start = at(2026, 3, 3, 0)
        early = at(2026, 3, 1, 18)
        late_start = at(2026, 3, 4, 0)
        late_capture = late_start - timedelta(minutes=20)
        matched = game('espn:nba:1', start, 'bos', 'nyk', 110, 100)
        quotes = [
            self._dk('keep', 'Boston Celtics', 'New York Knicks', 'home', 0.60, early, start),
            self._dk('keep', 'Boston Celtics', 'New York Knicks', 'away', 0.50, early, start),
            self._dk('late', 'Boston Celtics', 'New York Knicks', 'home', 0.70, late_capture, late_start,
                     provider='2026-03-01T00:00:00Z'),
            self._dk('late', 'Boston Celtics', 'New York Knicks', 'away', 0.40, late_capture, late_start,
                     provider='2026-03-01T00:00:00Z'),
            self._dk('one', 'Boston Celtics', 'New York Knicks', 'home', 0.55, early, start),
        ]
        report = __import__('benchmark_draftkings').evaluate(quotes, [matched], frozen)
        self.assertEqual(report['both_sides_any_capture'], 2)
        self.assertEqual(report['both_sides_before_cutoff'], 1)
        self.assertEqual(report['one_side_before_cutoff'], 1)
        self.assertEqual(report['scored_games'], 1)
        self.assertAlmostEqual(report['log_loss'], compare.log_loss([1], [0.60 / 1.10]))
        self.assertIn('cannot show a pricing edge', report['small_sample_sentence'])

    def _write_seeds(self, seed_dir, games, frozen):
        seed_dir.mkdir(parents=True, exist_ok=True)
        states = seeds.freeze_states(games, frozen)
        for variant, state in states.items():
            document = seeds.build_seed_document(
                state, frozen_utc=frozen, git_sha='c' * 40, schedule_hash='d' * 64, schedule_games=len(games),
            )
            seeds.write_seed(seeds.seed_path(seed_dir, variant), document)

    def _write_games(self, root, games):
        path = root / 'games.csv'
        feat.write_frame(feat.games_frame(games), path, feat.GAME_COLUMNS)
        return path

    def _write_report(self, history, capture, start, run_id='fixture-run.1'):
        directory = history / 'odds' / 'nba' / 'reports'
        directory.mkdir(parents=True, exist_ok=True)
        document = {
            'capture_utc': odds.iso(capture),
            'run_id': run_id,
            'slate': [{
                'game_id': 'nba:boston-newyork:test',
                'home': 'Boston Celtics',
                'away': 'New York Knicks',
                'scheduled_start_utc': odds.iso(start),
            }],
        }
        (directory / 'snapshot.json').write_text(json.dumps(document), encoding='utf-8')
        stamp = capture.astimezone(UTC).strftime('%Y-%m-%dT%H%M%SZ')
        raw = history / 'odds' / 'nba' / 'raw' / stamp
        raw.mkdir(parents=True, exist_ok=True)
        manifest = {'capture_utc': odds.iso(capture), 'run_id': run_id, 'files': {}}
        (raw / 'manifest.json').write_text(json.dumps(manifest), encoding='utf-8')

    def _dk(self, game_id, home, away, side, implied, capture, start, provider=None):
        return {
            'venue': 'draftkings',
            'game_id': game_id,
            'home': home,
            'away': away,
            'side': side,
            'implied_prob': implied,
            'capture_utc': odds.iso(capture),
            'scheduled_start_utc': odds.iso(start),
            'provider_timestamp': provider,
            'price_format': 'probability',
        }


class FrozenFiles(unittest.TestCase):
    def test_committed_seeds_match_a_replay_and_stay_checks(self):
        seed_dir = ROOT / 'data' / 'nba' / 'seeds'
        documents = {variant: seeds.load_seed(seeds.seed_path(seed_dir, variant))
                     for variant in seeds.ALL_VARIANTS}
        # Replay against the exact input revision, even as the daily schedule grows.
        source = documents['new_elo_seed24']['input_data_version']
        self.assertEqual(source['schedule_cache_path'], 'data/nba/games.csv')
        archived = subprocess.check_output(
            ['git', 'show', f"{source['git_sha']}:{source['schedule_cache_path']}"], cwd=ROOT,
        )
        self.assertEqual(hashlib.sha256(archived).hexdigest(), source['schedule_cache_sha256'])
        with tempfile.TemporaryDirectory() as directory:
            games_path = Path(directory) / 'games.csv'
            games_path.write_bytes(archived)
            games = feat.load_games(games_path)
        for variant in seeds.ALL_VARIANTS:
            self.assertEqual(documents[variant]['input_data_version'], source)
            self.assertFalse(documents[variant]['auto_promote'])
            self.assertEqual(documents[variant]['baseline_statement'], seeds.PRIMARY_BASELINE_STATEMENT)
        self.assertEqual(documents['new_elo_seed24']['comparison_role'], 'primary_baseline')
        self.assertTrue(documents['new_elo_seed24']['inputs_used_assumed_timing'])
        self.assertEqual(documents['new_elo_seed24']['timing_basis'], 'assumed_lag')
        self.assertEqual(documents['new_elo_seed24']['assumed_lag_hours'], 24)
        self.assertEqual(documents['new_elo_seed6']['comparison_role'], 'check')
        self.assertEqual(documents['new_elo_seed6']['assumed_lag_hours'], 6)
        self.assertTrue(documents['new_elo_seed6']['inputs_used_assumed_timing'])
        self.assertEqual(documents['new_elo_1500']['comparison_role'], 'check')
        self.assertEqual(documents['new_elo_1500']['included_game_ids'], [])
        self.assertFalse(documents['new_elo_1500']['inputs_used_assumed_timing'])
        self.assertTrue(all(float(row['elo']) == 1500 for row in documents['new_elo_1500']['teams'].values()))
        self.assertIn('assumed timing', documents['new_elo_1500']['timing_label'])
        frozen = odds.parse_time(documents['new_elo_seed24']['data_cutoff_utc'])
        for variant in ('new_elo_seed24', 'new_elo_seed6'):
            replayed = seeds.replay_assumed(games, variant, frozen)
            self.assertEqual(replayed['included_game_ids'], documents[variant]['included_game_ids'])
            self.assertEqual(
                seeds.canonical_bytes(seeds.ratings_blob(replayed)),
                seeds.canonical_bytes(seeds.ratings_blob(seeds.state_from_seed(documents[variant]))),
            )
        only_in_6 = set(documents['new_elo_seed6']['included_game_ids']) - set(documents['new_elo_seed24']['included_game_ids'])
        only_in_24 = set(documents['new_elo_seed24']['included_game_ids']) - set(documents['new_elo_seed6']['included_game_ids'])
        self.assertEqual(only_in_24, set())
        self.assertEqual(only_in_6, set(seeds.SEED24_NEVER_APPLIED))
        by_id = {row['game_id']: row for row in games}
        for game_id in only_in_6:
            tip = by_id[game_id]['starts_at']
            self.assertLess(tip + timedelta(hours=6), frozen)
            self.assertGreaterEqual(tip + timedelta(hours=24), frozen)

    def test_frozen_models_used_assumed_timing_and_keep_the_baseline(self):
        manifest, logistic, _boosting = models.load_frozen_models(ROOT / 'data' / 'nba' / 'models')
        self.assertTrue(manifest['inputs_used_assumed_timing'])
        self.assertEqual(manifest['dataset'], feat.HISTORICAL)
        self.assertEqual(manifest['timing_basis'], feat.ASSUMED)
        self.assertEqual(manifest['assumed_lag_hours'], 24)
        self.assertEqual(manifest['primary_baseline'], 'new_elo_seed24')
        self.assertFalse(manifest['auto_promote'])
        self.assertEqual(manifest['excluded'], ['travel'])
        self.assertLess(manifest['training_start_max'], manifest['seed_frozen_utc'])
        self.assertEqual(logistic['model_version'], manifest['model_version'])
        self.assertIn('assumed_lag', manifest['timing_label'])


if __name__ == '__main__':
    unittest.main()
