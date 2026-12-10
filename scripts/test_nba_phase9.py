"""Phase 9 paper-monitor tests. Prices and scores here are fixtures, not a saved slate.

The monitor does not place a bet. The frozen rules are read and must not be rewritten.
"""

import json
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import collect_odds as odds
import nba_backtest as backtest
import nba_phase8_report as phase8
import nba_phase9_monitor as phase9


UTC = timezone.utc
ROOT = Path(__file__).resolve().parent.parent
RUN_A = '48036427386.1'
RUN_B = '48036427387.1'
PAPER_RULE = ROOT / 'data' / 'nba' / 'paper' / 'rule.json'
BACKTEST_RULE = ROOT / 'data' / 'nba' / 'backtest' / 'rule.json'
SIZING = ROOT / 'data' / 'nba' / 'selection' / 'sizing.json'
MANIFEST = ROOT / 'data' / 'nba' / 'models' / 'manifest.json'
SPECIALISTS = ROOT / 'dist' / 'model' / 'specialists.js'
SEEDS = {
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_seed24.json': 'bdb1cf85',
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_seed6.json': '6f6aac2e',
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_1500.json': '3b5eba04',
}


def at(year, month, day, hour=0, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=UTC)


def game(game_id, start, home_score=None, away_score=None, available=None):
    return {
        'game_id': game_id,
        'season': 2026,
        'starts_at': start,
        'local_date': start.date(),
        'home': 'det',
        'away': 'bos',
        'home_score': home_score,
        'away_score': away_score,
        'neutral': 0,
        'result_available_utc': None if available is None else odds.iso(available),
        'result_available_source': None if available is None else 'test_fixture',
        'timing_basis': 'observed',
    }


def write_snapshot(history, capture, run_id, slate, quotes=None):
    stamp = capture.astimezone(UTC).strftime('%Y-%m-%dT%H%M%SZ')
    report = {'capture_utc': odds.iso(capture), 'run_id': run_id, 'slate': slate}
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


def slate_for(row):
    return {
        'game_id': row['game_id'],
        'home': 'Detroit Pistons',
        'away': 'Boston Celtics',
        'scheduled_start_utc': odds.iso(row['starts_at']),
    }


def quote(venue, moment, start, side, run_id, *, price='0.40', game_id='g1', fee='quadratic_with_maker_fees'):
    return {
        'capture_utc': odds.iso(moment),
        'scheduled_start_utc': odds.iso(start),
        'game_id': game_id,
        'venue': venue,
        'side': side,
        'home': 'det',
        'away': 'bos',
        'best_ask': price,
        'raw_price': price,
        'implied_prob': price,
        'ask_size': '1000',
        'run_id': run_id,
        'fee_schedule': {'fee_type': fee, 'fee_multiplier': 1},
        'ot_check': 'explicit',
        'settlement': {'ot_included': True, 'postponement': 'void if the game is postponed'},
    }


def forecast(moment, start, game_id, run_id, *, leak=None):
    row = {
        'game_id': game_id,
        'model_name': 'verdict_live_elo_pick_engine',
        'forecast_captured_utc': odds.iso(moment),
        'scheduled_start_utc': odds.iso(start),
        'home_win_prob': '0.62',
        'status': 'ok',
        'eligible_pregame': True,
        'run_id': run_id,
        'home': 'det',
        'away': 'bos',
    }
    if leak is not None:
        row['result_available_utc'] = odds.iso(leak)
    return row


def feature_root(folder: Path, capture, hours_before: int) -> Path:
    root = folder / 'features'
    report_dir = root / 'data' / 'nba'
    report_dir.mkdir(parents=True)
    built = capture - timedelta(hours=hours_before)
    (report_dir / 'build_report.txt').write_text(
        'Run time used only as an upper bound and as the clock for a newly flipped final: '
        f'{odds.iso(built)}.\n',
        encoding='utf-8',
    )
    return root


def lock_line(game_id, *, fee=True, locked_by='earlier.1'):
    row = {
        'action': 'pick',
        'break_even': '0.40',
        'cash_usd': '100',
        'game_id': game_id,
        'live_recommendation': False,
        'loss_units': '1',
        'loss_usd': '100',
        'ot': 'ot_included',
        'paper_pick': True,
        'places_bet': False,
        'side': 'home',
        'venue': 'kalshi',
        'win_units': '0.10',
        'win_usd': '10',
    }
    if fee:
        row['fee_schedule'] = {'fee_multiplier': 1, 'fee_type': 'quadratic_with_maker_fees'}
        row['ot_check'] = 'explicit'
        row['settlement'] = {'ot_included': True, 'postponement': 'void if the game is postponed'}
    record = {
        'capture_utc': '2027-06-01T21:00:00Z',
        'decision_key': f'nba_moneyline_paper_v4|{game_id}',
        'game_id': game_id,
        'live_recommendation': False,
        'locked_by_run_id': locked_by,
        'paper_rule_version': 'nba_moneyline_paper_v4',
        'places_bet': False,
        'record': 'paper_decision_lock',
        'rows': [row],
        'snapshot_run_id': locked_by,
        'starts_at_utc': '2027-06-02T00:00:00Z',
        'status': 'locked',
    }
    return phase8._dump(record).encode('utf-8')


def write_locks(history: Path, blobs: list[bytes]) -> Path:
    path = history / 'odds' / 'nba' / 'paper-reports' / 'decisions.jsonl'
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b''.join(blobs))
    return path


def _pass_lock(game_id: str, probability: str) -> bytes:
    record = json.loads(lock_line(game_id))
    record['rows'] = [{
        'action': 'pass',
        'paper_pick': False,
        'home_win_prob': probability,
        'run_id': record['snapshot_run_id'],
        'side': 'home',
        'venue': 'kalshi',
        'places_bet': False,
        'live_recommendation': False,
    }]
    return phase8._dump(record).encode('utf-8')


def paper_pick(**extra):
    row = {
        'role': 'paper',
        'action': 'pick',
        'result': 'win',
        'venue': 'draftkings',
        'game_id': extra.get('game_id', 'g'),
        'net_usd': Decimal('10'),
        'net_per_unit': Decimal('0.10'),
        'cash_usd': Decimal('100'),
        'clv_per_unit': Decimal('0.01'),
        'block': '2026-W10',
        'decision_time_utc': '2026-03-01T00:00:00Z',
    }
    row.update(extra)
    return row


class MonitorGate(unittest.TestCase):
    def setUp(self):
        self.rule_bytes = {path: path.read_bytes() for path in (PAPER_RULE, BACKTEST_RULE, SIZING, MANIFEST, SPECIALISTS, *SEEDS)}

    def tearDown(self):
        for path, blob in self.rule_bytes.items():
            self.assertEqual(path.read_bytes(), blob)

    def test_stale_feature_build_pauses_new_decisions_and_still_grades_locks(self):
        """One past-cutoff fixture, run twice. Only the feature-build age changes.

        g-locked already has a lock and a verified final. g-new has one eligible
        exact-run_id decision from 3 hours before tip. The fixture run is 20
        minutes before tip, inside the window that locks that decision.
        A 2-hour-old feature build writes exactly one lock for g-new. A
        31-hour-old build pauses with reason stale_feature_build, appends no
        provisional row and no lock for g-new, and appends one settlement for
        the verified lock. There is no eligible DraftKings close, so closing
        value is missing and is not filled from another venue. A retry appends
        nothing. An unverified final does not settle while the monitor is paused.
        """
        import shutil
        import tempfile
        tip = at(2027, 6, 2)
        eligible_at = tip - timedelta(hours=3)
        lock_at = tip - timedelta(minutes=20)
        self.assertLessEqual(eligible_at, tip - timedelta(minutes=60))
        self.assertGreater(lock_at, tip - timedelta(minutes=60))
        self.assertLess(lock_at, tip)
        run_eligible = '48036427390.1'
        run_lock = '48036427391.1'
        locked = game('g-locked', tip)
        fresh = game('g-new', tip)
        verified = game('g-locked', tip, 110, 100, available=tip + timedelta(hours=4))
        no_clock = game('g-no-clock', tip, 110, 90)
        no_score = game('g-no-score', tip, available=tip + timedelta(hours=4))
        games = [verified, fresh, no_clock, no_score]
        slate = [slate_for(locked), slate_for(fresh)]
        eligible_quote = quote('kalshi', eligible_at, tip, 'home', run_eligible, game_id='g-new')
        # No DraftKings quote in the 30-minute close window. These prices must
        # not be copied into the settlement.
        late_quotes = [
            quote('kalshi', lock_at, tip, 'home', run_lock, game_id='g-new', price='0.55'),
            quote('kalshi', lock_at, tip, 'home', run_lock, game_id='g-locked', price='0.33'),
            quote('kalshi', lock_at, tip, 'away', run_lock, game_id='g-locked', price='0.67'),
            quote('draftkings', tip - timedelta(minutes=45), tip, 'home', run_lock, game_id='g-locked', price='0.61'),
            quote('draftkings', tip - timedelta(minutes=45), tip, 'away', run_lock, game_id='g-locked', price='0.41'),
            quote('draftkings', tip, tip, 'home', run_lock, game_id='g-locked', price='0.66'),
            quote('draftkings', tip, tip, 'away', run_lock, game_id='g-locked', price='0.36'),
            quote('draftkings', lock_at, tip, 'home', run_lock, game_id='g-other', price='0.77'),
            quote('draftkings', lock_at, tip, 'away', run_lock, game_id='g-other', price='0.27'),
        ]
        filled_prices = ('0.33', '0.67', '0.61', '0.41', '0.66', '0.36', '0.77', '0.27', '0.55')

        def rows_of(path: Path):
            return [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines() if line.strip()]

        def lines_for(path: Path, record: str, game_id: str) -> list[bytes]:
            needle_record = f'"record":"{record}"'.encode()
            needle_game = f'"game_id":"{game_id}"'.encode()
            return [
                line for line in path.read_bytes().splitlines()
                if needle_record in line and needle_game in line
            ]

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            fixture = root / 'fixture'
            write_snapshot(fixture, eligible_at, run_eligible, slate)
            write_snapshot(fixture, lock_at, run_lock, slate)
            locked_blob = lock_line('g-locked')
            decisions_name = write_locks(fixture, [
                locked_blob,
                lock_line('g-no-clock', locked_by='earlier-clock.1'),
                lock_line('g-no-score', locked_by='earlier-score.1'),
            ])
            phase8.run(
                fixture, run_eligible, root=ROOT, games=[locked, fresh],
                quotes=[eligible_quote], forecasts=[],
            )
            fresh_history = root / 'fresh'
            stale_history = root / 'stale'
            shutil.copytree(fixture, fresh_history)
            shutil.copytree(fixture, stale_history)
            fresh_decisions = fresh_history / decisions_name.relative_to(fixture)
            stale_decisions = stale_history / decisions_name.relative_to(fixture)
            self.assertEqual(fresh_decisions.read_bytes(), stale_decisions.read_bytes())
            provisional_before = lines_for(stale_decisions, 'paper_decision', 'g-new')
            self.assertEqual(len(provisional_before), 1)
            self.assertEqual(lines_for(stale_decisions, 'paper_decision_lock', 'g-new'), [])

            def run_past_cutoff(history: Path, decisions: Path, hours_before: int):
                features = feature_root(history, lock_at, hours_before)
                gate = phase9.run_gate(
                    history, run_lock, root=ROOT, feature_root=features,
                    quotes=late_quotes, forecasts=[],
                )
                phase8.run(
                    history, run_lock, root=ROOT, games=games,
                    quotes=late_quotes, forecasts=[],
                )
                return gate

            opened = run_past_cutoff(fresh_history, fresh_decisions, 2)
            self.assertIs(opened['state']['paused'], False)
            fresh_locks = [
                row for row in rows_of(fresh_decisions)
                if row.get('record') == 'paper_decision_lock' and row.get('game_id') == 'g-new'
            ]
            self.assertEqual(len(fresh_locks), 1)
            self.assertEqual(fresh_locks[0]['snapshot_run_id'], run_eligible)
            self.assertEqual(fresh_locks[0]['locked_by_run_id'], run_lock)
            self.assertEqual(fresh_locks[0]['status'], 'locked')

            paused = run_past_cutoff(stale_history, stale_decisions, 31)
            self.assertIs(paused['state']['paused'], True)
            self.assertEqual(paused['state']['reason'], 'stale_feature_build')
            self.assertIn('stale_feature_build', paused['text'])
            self.assertEqual(paused['state']['feature_freshness']['stale_after_hours'], 30)
            self.assertIs(paused['state']['places_bet'], False)
            self.assertIs(paused['state']['live_recommendation'], False)
            self.assertIs(paused['state']['automatic_live_promotion'], False)
            self.assertIs(phase8.decisions_allowed(stale_history), False)
            self.assertEqual(lines_for(stale_decisions, 'paper_decision', 'g-new'), provisional_before)
            self.assertEqual(lines_for(stale_decisions, 'paper_decision_lock', 'g-new'), [])
            self.assertEqual(lines_for(stale_decisions, 'paper_decision_lock', 'g-locked'), [locked_blob.strip()])
            rows = rows_of(stale_decisions)
            settlements = [row for row in rows if row.get('record') == 'paper_settlement']
            self.assertEqual(len(settlements), 1)
            settlement = settlements[0]
            self.assertEqual(settlement['game_id'], 'g-locked')
            self.assertEqual(settlement['result'], 'win')
            self.assertIsNone(settlement['clv_per_unit'])
            self.assertEqual(settlement['clv_reason'], 'close_missing')
            saved = json.dumps(settlement, sort_keys=True)
            for price in filled_prices:
                self.assertNotIn(price, saved)
            self.assertFalse(any(
                row.get('record') == 'paper_settlement' and row.get('game_id') in {'g-no-clock', 'g-no-score'}
                for row in rows
            ))
            settled_bytes = stale_decisions.read_bytes()
            phase8.run(
                stale_history, run_lock, root=ROOT, games=games,
                quotes=late_quotes, forecasts=[],
            )
            self.assertEqual(stale_decisions.read_bytes(), settled_bytes)

    def test_a_verified_pass_settles_once_and_an_unverified_pass_does_not(self):
        import tempfile
        tip = at(2027, 6, 8)
        verified = game('g-pass', tip, 90, 100, available=tip + timedelta(hours=3))
        unverified = game('g-open', tip, 110, 100)
        no_score = game('g-blank', tip, available=tip + timedelta(hours=3))
        rule = backtest.load_rule(BACKTEST_RULE)
        blob = _pass_lock('g-pass', '0.55')
        open_blob = _pass_lock('g-open', '0.61')
        blank_blob = _pass_lock('g-blank', '0.42')
        decoys = [
            quote('draftkings', tip - timedelta(minutes=15), tip, 'home', 'close.1', game_id='g-pass', price='0.48'),
            quote('draftkings', tip - timedelta(minutes=15), tip, 'away', 'close.1', game_id='g-pass', price='0.52'),
            quote('kalshi', tip - timedelta(minutes=10), tip, 'home', 'close.1', game_id='g-pass', price='0.33'),
        ]
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            decisions = write_locks(history, [blob, open_blob, blank_blob])
            phase8.sync_decisions(
                decisions, run_id='settle-pass.1', capture=tip + timedelta(hours=5),
                rule_version='nba_moneyline_paper_v4', minutes=60, table_rows=[],
                games=[verified, unverified, no_score], quotes=decoys, backtest_rule=rule,
            )
            after = decisions.read_bytes()
            self.assertEqual(after.splitlines()[0], blob.strip())
            rows = [json.loads(line) for line in after.decode().splitlines()]
            settlements = [row for row in rows if row.get('record') == 'paper_settlement']
            self.assertEqual(len(settlements), 1)
            settlement = settlements[0]
            self.assertEqual(settlement['game_id'], 'g-pass')
            self.assertIs(settlement['paper_pick'], False)
            self.assertEqual(settlement['result'], 'pass')
            self.assertEqual(settlement['winner'], 'away')
            self.assertEqual(settlement['home_score'], 90)
            self.assertEqual(settlement['away_score'], 100)
            self.assertEqual(settlement['home_win_prob'], '0.55')
            self.assertIsNone(settlement['clv_per_unit'])
            self.assertEqual(settlement['clv_reason'], 'no_pick')
            self.assertIsNone(settlement['cash_risked_usd'])
            self.assertIsNone(settlement['net_profit_usd'])
            self.assertIsNone(settlement['net_units'])
            self.assertIs(settlement['places_bet'], False)
            self.assertIs(settlement['live_recommendation'], False)
            saved = json.dumps(settlement, sort_keys=True)
            for price in ('0.48', '0.52', '0.33'):
                self.assertNotIn(price, saved)
            self.assertFalse(any(row.get('game_id') in {'g-open', 'g-blank'} and row.get('record') == 'paper_settlement' for row in rows))
            phase8.sync_decisions(
                decisions, run_id='settle-pass.1', capture=tip + timedelta(hours=5),
                rule_version='nba_moneyline_paper_v4', minutes=60, table_rows=[],
                games=[verified, unverified, no_score], quotes=decoys, backtest_rule=rule,
            )
            self.assertEqual(decisions.read_bytes(), after)
            phase8.sync_decisions(
                decisions, run_id='settle-pass.2', capture=tip + timedelta(hours=6),
                rule_version='nba_moneyline_paper_v4', minutes=60, table_rows=[],
                games=[verified, unverified, no_score], quotes=decoys, backtest_rule=rule,
            )
            self.assertEqual(decisions.read_bytes(), after)

    def test_a_settled_pass_counts_in_calibration_and_not_in_roi(self):
        tip = at(2027, 6, 8)
        sample = game('g-pass', tip, 90, 100, available=tip + timedelta(hours=3))
        _paper_rule, _backtest_rule, _sizing, frozen = phase8._load_flags(ROOT)
        lines = [
            json.loads(_pass_lock('g-pass', '0.40')),
            {
                'record': 'paper_settlement',
                'decision_key': 'nba_moneyline_paper_v4|g-pass',
                'game_id': 'g-pass',
                'paper_pick': False,
                'result': 'pass',
                'winner': 'away',
                'home_score': 90,
                'away_score': 100,
                'home_win_prob': '0.40',
                'clv_per_unit': None,
                'clv_reason': 'no_pick',
                'net_profit_usd': None,
                'net_units': None,
                'cash_risked_usd': None,
                'places_bet': False,
                'live_recommendation': False,
            },
        ]
        built = phase9.scorecard_inputs(lines, [sample], frozen)
        self.assertEqual(built['passes'], 1)
        self.assertEqual(len(built['pairs']), 1)
        self.assertEqual(built['picks'], [])
        scored = phase9.score_settled(built['picks'], seed=7, draws=20)
        self.assertEqual(scored['settled'], 0)
        self.assertIsNone(scored['roi'])
        self.assertIsNone(scored['net_units'])
        self.assertIsNone(scored['max_drawdown_units'])
        self.assertIsNone(scored['clv_mean'])
        paper_rule = phase8._load_flags(ROOT)[0]
        calibration = phase9.calibration_block(built['pairs'], paper_rule)
        self.assertEqual(calibration['games'], 1)
        self.assertIs(calibration['includes_passes'], True)
        self.assertIsNotNone(calibration['brier'])
        self.assertIsNotNone(calibration['log_loss'])

    def test_fee_terms_unverifiable_pass_counts_in_forecast_not_in_money(self):
        """A fee audit tag does not change the saved forecast or the final.

        The tagged pass stays in the sample, log loss, and Brier. It has no
        stake, so ROI, net units, CLV, and drawdown stay on the untagged pick.
        A tagged pick stays out of those money figures. A different
        unverifiable reason stays out of the forecast sample too.
        """
        tip = at(2027, 6, 2)
        games = [
            game('g-pass', tip, 90, 100, available=tip + timedelta(hours=3)),
            game('g-clean', tip, 110, 100, available=tip + timedelta(hours=3)),
            game('g-tagged-pick', tip, 80, 100, available=tip + timedelta(hours=3)),
            game('g-changed', tip, 120, 90, available=tip + timedelta(hours=3)),
        ]

        def with_probability(blob: bytes, probability: str) -> bytes:
            record = json.loads(blob)
            record['rows'][0]['home_win_prob'] = probability
            return phase8._dump(record).encode('utf-8')

        def settlement(game_id, **fields):
            row = {
                'record': 'paper_settlement',
                'decision_key': f'nba_moneyline_paper_v4|{game_id}',
                'game_id': game_id,
                'places_bet': False,
                'live_recommendation': False,
            }
            row.update(fields)
            return phase8._dump(row).encode('utf-8')

        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            decisions = write_locks(history, [
                with_probability(_pass_lock('g-pass', '0.40'), '0.40'),
                with_probability(lock_line('g-clean'), '0.70'),
                with_probability(lock_line('g-tagged-pick'), '0.30'),
                with_probability(_pass_lock('g-changed', '0.90'), '0.90'),
            ])
            with decisions.open('ab') as handle:
                handle.write(settlement(
                    'g-pass', paper_pick=False, result='pass', winner='away',
                    home_score=90, away_score=100, home_win_prob='0.40',
                    clv_per_unit=None, clv_reason='no_pick', net_profit_usd=None,
                    net_units=None, cash_risked_usd=None,
                ))
                handle.write(settlement(
                    'g-clean', paper_pick=True, result='win', cash_risked_usd='100',
                    net_profit_usd='10', clv_per_unit='0.02',
                ))
                handle.write(settlement(
                    'g-tagged-pick', paper_pick=True, result='loss', cash_risked_usd='100',
                    net_profit_usd='-100', clv_per_unit='-0.05',
                ))
                handle.write(settlement(
                    'g-changed', paper_pick=False, result='pass', clv_reason='no_pick',
                    cash_risked_usd=None, net_profit_usd=None, net_units=None, clv_per_unit=None,
                ))
            phase9._write(phase9.state_path(history), phase9._dump({
                'paused': False,
                'replay': {
                    'completed': True,
                    'entries': [
                        {
                            'decision_key': 'nba_moneyline_paper_v4|g-pass',
                            'status': 'unverifiable',
                            'reason': 'fee terms unverifiable',
                        },
                        {
                            'decision_key': 'nba_moneyline_paper_v4|g-tagged-pick',
                            'status': 'unverifiable',
                            'reason': 'the locked entry does not carry the trusted fee and settlement config',
                        },
                        {
                            'decision_key': 'nba_moneyline_paper_v4|g-changed',
                            'status': 'unverifiable',
                            'reason': 'the lock bytes differ from the recorded copy',
                        },
                    ],
                },
            }))
            before = decisions.read_bytes()
            report = phase9.build_weekly(
                history, root=ROOT, games=games, as_of=tip + timedelta(days=2), draws=20,
            )
            self.assertEqual(decisions.read_bytes(), before)
            calibration = report['calibration']
            self.assertEqual(calibration['games'], 3)
            self.assertIs(calibration['includes_passes'], True)
            self.assertEqual(report['passes_included'], 1)
            self.assertIsNotNone(calibration['brier'])
            self.assertIsNotNone(calibration['log_loss'])
            alone = phase9.calibration_block([('0.70', 1)], phase8._load_flags(ROOT)[0])
            self.assertNotEqual(calibration['brier'], alone['brier'])
            settled = report['settled']
            self.assertEqual(settled['settled'], 1)
            self.assertEqual(settled['cash_risked_usd'], '100')
            self.assertEqual(settled['net_profit_usd'], '10')
            self.assertEqual(settled['net_units'], '0.10')
            self.assertEqual(settled['roi'], '0.1')
            self.assertEqual(settled['clv_mean'], '0.02')
            self.assertEqual(settled['max_drawdown_units'], '0')
            self.assertEqual(report['fee_audit'], [
                'nba_moneyline_paper_v4|g-pass',
                'nba_moneyline_paper_v4|g-tagged-pick',
            ])
            self.assertEqual(report['unverifiable'], ['nba_moneyline_paper_v4|g-changed'])
            self.assertIs(report['places_bet'], False)
            self.assertIs(report['live_recommendation'], False)
            self.assertIs(report['sizing_active'], False)
            text = phase9.render_weekly(report)
            self.assertIn('Verified games, including passes: 3.', text)
            self.assertIn('Fee terms unverifiable: 2.', text)
            self.assertIn('Those games stay in the forecast sample.', text)
            self.assertIn('Other unverifiable entries left out: 1.', text)

    def test_snapshot_id_mismatch_pauses(self):
        tip = at(2027, 6, 3)
        captured = tip - timedelta(hours=3)
        sample = game('g-mismatch', tip)
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)])
            features = feature_root(history, captured, 2)
            result = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features,
                quotes=[quote('kalshi', captured, tip, 'home', RUN_A, game_id='g-mismatch')],
                forecasts=[forecast(captured, tip, 'g-mismatch', RUN_B)],
            )
            self.assertIs(result['state']['paused'], True)
            self.assertIn('snapshot_id_mismatch', result['state']['reasons'])
            self.assertEqual(result['state']['run_id'], RUN_A)
            self.assertEqual(result['state']['timestamp'], odds.iso(captured))

    def test_duplicate_lock_and_changed_lock_pause(self):
        tip = at(2027, 6, 4)
        captured = tip - timedelta(hours=3)
        sample = game('g-lock', tip)
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)])
            features = feature_root(history, captured, 2)
            first = lock_line('g-lock')
            second = lock_line('g-lock', locked_by='other.1')
            decisions = write_locks(history, [first, second])
            duplicate = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features,
                quotes=[quote('kalshi', captured, tip, 'home', RUN_A, game_id='g-lock')],
                forecasts=[forecast(captured, tip, 'g-lock', RUN_A)],
            )
            self.assertIs(duplicate['state']['paused'], True)
            self.assertIn('duplicate_lock', duplicate['state']['reasons'])
            self.assertTrue(duplicate['state']['immediate'])

        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)])
            features = feature_root(history, captured, 2)
            blob = lock_line('g-changed')
            decisions = write_locks(history, [blob])
            quotes = [quote('kalshi', captured, tip, 'home', RUN_A, game_id='g-changed')]
            forecasts = [forecast(captured, tip, 'g-changed', RUN_A)]
            first_pass = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features, quotes=quotes, forecasts=forecasts,
            )
            self.assertIs(first_pass['state']['paused'], False)
            changed = blob.replace(b'"status":"locked"', b'"status":"edited"')
            decisions.write_bytes(changed)
            second = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features, quotes=quotes, forecasts=forecasts,
            )
            self.assertIs(second['state']['paused'], True)
            self.assertIn('entry_changed_after_lock', second['state']['reasons'])

    def test_fee_change_pauses_and_resume_waits_for_replay(self):
        tip = at(2027, 6, 5)
        captured = tip - timedelta(hours=3)
        sample = game('g-fee', tip)
        other = game('g-bare', tip)
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample), slate_for(other)])
            features = feature_root(history, captured, 2)
            trusted = lock_line('g-fee', fee=True)
            bare = lock_line('g-bare', fee=False)
            write_locks(history, [trusted, bare])
            original = [quote('kalshi', captured, tip, 'home', RUN_A, game_id='g-fee')]
            forecasts = [forecast(captured, tip, 'g-fee', RUN_A)]
            opened = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features, quotes=original, forecasts=forecasts,
            )
            self.assertIs(opened['state']['paused'], False)
            self.assertTrue(opened['state']['venue_fingerprints']['kalshi'])
            changed = [quote('kalshi', captured, tip, 'home', RUN_A, game_id='g-fee', fee='quadratic')]
            paused = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features, quotes=changed, forecasts=forecasts,
            )
            self.assertIs(paused['state']['paused'], True)
            self.assertIn('unverified_fee_or_settlement_change', paused['state']['reasons'])
            refused = phase9.run_replay(
                history, RUN_A, root=ROOT, feature_root=features, quotes=changed, forecasts=forecasts,
            )
            self.assertIs(refused['state']['paused'], True)
            self.assertFalse(refused['state']['replay']['completed'])
            cleared = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features, quotes=original, forecasts=forecasts,
            )
            self.assertIs(cleared['state']['paused'], True)
            self.assertEqual(cleared['state']['reason'], 'awaiting_replay')
            resumed = phase9.run_replay(
                history, RUN_A, root=ROOT, feature_root=features, quotes=original, forecasts=forecasts,
            )
            self.assertIs(resumed['state']['paused'], False)
            self.assertTrue(resumed['state']['replay']['completed'])
            by_key = {row['decision_key']: row for row in resumed['state']['replay']['entries']}
            self.assertEqual(by_key['nba_moneyline_paper_v4|g-fee']['status'], 'trusted')
            self.assertEqual(by_key['nba_moneyline_paper_v4|g-bare']['status'], 'unverifiable')
            self.assertIs(resumed['state']['automatic_live_promotion'], False)
            self.assertIs(phase8.decisions_allowed(history), True)

    def test_kalshi_series_update_clock_is_not_a_fee_or_settlement_change(self):
        """These two lines are the Kalshi configs from the Dec 9 pause.

        Fee type, multiplier, contract URL, overtime, and settlement match.
        Only series_updated_ts, the series record's update clock, differs.
        That clock is not a fee or a settlement term. A multiplier change
        still pauses. A pause already on file is not cleared.
        """
        accepted = (
            '{"fee_schedule":{"contract_terms_url":"https://assets.kalshi.com/contract_terms/BASKETBALLGAMEWIN.pdf",'
            '"fee_multiplier":1,"fee_type":"quadratic_with_maker_fees","series_ticker":"KXNBAGAME",'
            '"series_updated_ts":"2026-12-07T23:22:57.885023Z","venue":"kalshi"},'
            '"ot_check":"series","postponement_rule":null,"settlement":null}'
        )
        accepted_fee = json.loads(accepted)['fee_schedule']
        flagged_fee = dict(accepted_fee)
        flagged_fee['series_updated_ts'] = '2026-12-09T19:48:35.994256Z'

        def row(fee):
            quote_row = quote(
                'kalshi', at(2026, 12, 9, 21, 7), at(2026, 12, 11), 'home', '48405483433.1', game_id='g-clock',
            )
            quote_row['fee_schedule'] = fee
            quote_row['ot_check'] = 'series'
            quote_row['settlement'] = None
            quote_row['postponement_rule'] = None
            return quote_row

        store = {'venues': {'kalshi': {'configs': [accepted], 'fingerprint': 'stored'}}}
        self.assertEqual(phase9.fee_causes(phase9.configs_by_venue([row(accepted_fee)]), store), [])
        self.assertEqual(phase9.fee_causes(phase9.configs_by_venue([row(flagged_fee)]), store), [])
        moved = dict(flagged_fee)
        moved['fee_multiplier'] = 2
        self.assertEqual(
            phase9.fee_causes(phase9.configs_by_venue([row(moved)]), store),
            ['unverified_fee_or_settlement_change'],
        )

        tip = at(2027, 6, 5)
        captured = tip - timedelta(hours=3)
        sample = game('g-clock', tip)
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)])
            features = feature_root(history, captured, 2)
            forecasts = [forecast(captured, tip, 'g-clock', RUN_A)]
            opened = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features,
                quotes=[row(accepted_fee)], forecasts=forecasts,
            )
            self.assertIs(opened['state']['paused'], False)
            state_file = phase9.state_path(history)
            saved = json.loads(state_file.read_text(encoding='utf-8'))
            saved['paused'] = True
            saved['reason'] = 'unverified_fee_or_settlement_change'
            saved['reasons'] = ['unverified_fee_or_settlement_change']
            saved['awaiting_replay'] = False
            saved['replay'] = {'completed': False, 'entries': []}
            state_file.write_text(json.dumps(saved), encoding='utf-8')
            held = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features,
                quotes=[row(flagged_fee)], forecasts=forecasts,
            )
            self.assertIs(held['state']['paused'], True)
            self.assertEqual(held['state']['reason'], 'awaiting_replay')
            self.assertNotIn('unverified_fee_or_settlement_change', held['state']['reasons'])
            self.assertIs(phase8.decisions_allowed(history), False)

    def test_future_leakage_pauses(self):
        tip = at(2027, 6, 6)
        captured = tip - timedelta(hours=3)
        sample = game('g-leak', tip)
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)])
            features = feature_root(history, captured, 2)
            leaked = forecast(captured, tip, 'g-leak', RUN_A, leak=captured + timedelta(minutes=5))
            result = phase9.run_gate(
                history, RUN_A, root=ROOT, feature_root=features,
                quotes=[quote('kalshi', captured, tip, 'home', RUN_A, game_id='g-leak')],
                forecasts=[leaked],
            )
            self.assertIs(result['state']['paused'], True)
            self.assertIn('future_leakage', result['state']['reasons'])


class Scorecard(unittest.TestCase):
    def test_missing_closes_stay_in_roi_and_clv_coverage(self):
        picks = [
            paper_pick(game_id='missing', clv_per_unit=None, net_usd=Decimal('10'), cash_usd=Decimal('100')),
            paper_pick(
                game_id='closed', clv_per_unit=Decimal('0.02'), net_usd=Decimal('-40'),
                cash_usd=Decimal('100'), result='loss', net_per_unit=Decimal('-1'),
            ),
        ]
        scored = phase9.score_settled(picks, seed=7, draws=50)
        self.assertEqual(scored['settled'], 2)
        self.assertEqual(scored['clv_missing'], 1)
        self.assertEqual(scored['clv_with_close'], 1)
        self.assertEqual(Decimal(scored['clv_coverage']), Decimal('0.5'))
        self.assertEqual(Decimal(scored['net_profit_usd']), Decimal('-30'))
        self.assertEqual(Decimal(scored['cash_risked_usd']), Decimal('200'))
        self.assertEqual(Decimal(scored['roi']), Decimal('-0.15'))
        self.assertEqual(scored['roi_metric'], 'net_profit_usd / cash_risked_usd')

    def test_clv_range_retire_and_inconclusive(self):
        negative = []
        for week, label in (('2026-W10', 'a'), ('2026-W11', 'b')):
            for index in range(4):
                negative.append(paper_pick(
                    game_id=f'{label}-{index}',
                    block=week,
                    clv_per_unit=Decimal('-0.05'),
                    net_usd=Decimal('-10'),
                    net_per_unit=Decimal('-0.10'),
                    result='loss',
                    decision_time_utc=f'2026-03-0{index + 1}T00:00:00Z',
                ))
        retired = phase9.score_settled(negative, seed=7, draws=40)
        self.assertEqual(retired['stop']['clv_status'], 'retire')
        self.assertIs(retired['stop']['retire_from_selection'], True)
        self.assertIs(retired['stop']['inconclusive'], False)
        self.assertEqual(retired['stop']['adequate_closing_coverage_constant'], '0.80')
        self.assertIs(retired['stop']['live_eligible'], False)
        self.assertIs(retired['stop']['positive_roi_with_weak_clv_is_sufficient'], False)

        thin = []
        for week, label in (('2026-W10', 'a'), ('2026-W11', 'b')):
            thin.append(paper_pick(
                game_id=f'{label}-closed', block=week, clv_per_unit=Decimal('-0.05'),
                net_usd=Decimal('-10'), net_per_unit=Decimal('-0.10'), result='loss',
            ))
            thin.append(paper_pick(
                game_id=f'{label}-open', block=week, clv_per_unit=None,
                net_usd=Decimal('-10'), net_per_unit=Decimal('-0.10'), result='loss',
            ))
        not_adequate = phase9.score_settled(thin, seed=7, draws=40)
        self.assertIs(not_adequate['stop']['retire_from_selection'], False)
        self.assertEqual(not_adequate['stop']['clv_status'], 'below_zero_coverage_not_adequate')

        spanning = []
        for index in range(8):
            spanning.append(paper_pick(
                game_id=f'up-{index}', block='2026-W12', clv_per_unit=Decimal('0.20'),
                net_usd=Decimal('10'), decision_time_utc=f'2026-03-{index + 1:02d}T00:00:00Z',
            ))
            spanning.append(paper_pick(
                game_id=f'down-{index}', block='2026-W13', clv_per_unit=Decimal('-0.20'),
                net_usd=Decimal('10'), decision_time_utc=f'2026-03-{index + 10:02d}T00:00:00Z',
            ))
        mixed = phase9.score_settled(spanning, seed=7, draws=400)
        self.assertEqual(mixed['stop']['clv_status'], 'inconclusive')
        self.assertIs(mixed['stop']['inconclusive'], True)
        self.assertIs(mixed['stop']['retire_from_selection'], False)
        self.assertIs(mixed['stop']['positive_roi_is_not_sufficient'], True)
        self.assertLess(Decimal(mixed['bootstrap']['clv_low']), Decimal(0))
        self.assertGreater(Decimal(mixed['bootstrap']['clv_high']), Decimal(0))
        self.assertGreater(Decimal(mixed['roi']), Decimal(0))

    def test_review_floor_earns_a_review_and_not_a_live_rule(self):
        self.assertEqual(phase9.REVIEW_FLOOR_SETTLED_PICKS, 200)
        self.assertEqual(phase9.REVIEW_FLOOR_NBA_WEEKS, 20)
        rule = json.loads(BACKTEST_RULE.read_text(encoding='utf-8'))
        self.assertEqual(rule['review_min_settled_with_close'], 200)
        self.assertEqual(rule['review_min_weeks'], 20)
        short = phase9.review_status(199, 20)
        self.assertIs(short['review_earned'], False)
        self.assertIs(short['live_eligible'], False)
        few_weeks = phase9.review_status(200, 19)
        self.assertIs(few_weeks['review_earned'], False)
        reached = phase9.review_status(200, 20)
        self.assertIs(reached['review_earned'], True)
        self.assertIs(reached['live_eligible'], False)
        self.assertIs(reached['automatic_live_promotion'], False)
        self.assertEqual(reached['live_promotion'], 'never_automatic')
        picks = []
        for week in range(1, 21):
            for index in range(10):
                picks.append(paper_pick(
                    game_id=f'w{week}-{index}',
                    block=f'2024-W{week:02d}',
                    clv_per_unit=Decimal('0.01'),
                    decision_time_utc=f'2024-01-{min(index + 1, 28):02d}T00:00:00Z',
                ))
        scored = phase9.score_settled(picks, seed=7, draws=30)
        self.assertIs(scored['review']['review_earned'], True)
        self.assertIs(scored['review']['live_eligible'], False)
        self.assertEqual(scored['review']['settled_with_close'], 200)
        self.assertEqual(scored['review']['nba_weeks_with_close'], 20)

    def test_rolling_window_names_forecast_fill_or_missing_data(self):
        weeks = []
        for index in range(1, 9):
            weeks.append({
                'week': f'2026-W{index:02d}',
                'brier': Decimal('0.20'),
                'log_loss': Decimal('0.50'),
                'clv_mean': Decimal('0.01'),
                'missing_close_share': Decimal('0'),
            })
        for index in range(9, 13):
            weeks.append({
                'week': f'2026-W{index:02d}',
                'brier': Decimal('0.30'),
                'log_loss': Decimal('0.70'),
                'clv_mean': Decimal('0.01'),
                'missing_close_share': Decimal('0'),
            })
        compared = phase9.rolling_comparison(weeks)
        four = [row for row in compared if row['window_weeks'] == 4][0]
        self.assertEqual(four['status'], 'compared')
        self.assertEqual(four['hints'], ['forecast'])
        self.assertIn('forecast', four['note'])

    def test_coverage_drop_uses_the_data_warning(self):
        today = {'unblocked_sides': 1, 'blocked_share': Decimal('0.8')}
        prior = [
            {'unblocked_sides': 10, 'blocked_share': Decimal('0.1')},
            {'unblocked_sides': 12, 'blocked_share': Decimal('0.1')},
        ]
        drop = phase9.coverage_drop(today, prior)
        self.assertIs(drop['coverage_drop'], True)
        self.assertEqual(drop['message'], phase9.COVERAGE_DROP_MESSAGE)
        quiet = phase9.coverage_drop(today, [])
        self.assertIs(quiet['coverage_drop'], False)
        self.assertEqual(quiet['prior_days_status'], 'missing')
        self.assertIsNone(quiet['message'])


class LiveFlags(unittest.TestCase):
    def test_rules_seeds_and_workflows_stay_paper_only(self):
        paper = json.loads(PAPER_RULE.read_text(encoding='utf-8'))
        sizing = json.loads(SIZING.read_text(encoding='utf-8'))
        manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
        self.assertEqual(paper['paper_rule_version'], 'nba_moneyline_paper_v4')
        self.assertIs(paper['places_bet'], False)
        self.assertEqual(Decimal(paper['buffer']), Decimal('0.02'))
        self.assertEqual(paper['stake_contracts'], '100')
        self.assertEqual(paper['decision_minutes_before_tip'], 60)
        self.assertEqual(paper['min_band_games'], 30)
        self.assertIs(sizing['active'], False)
        self.assertIs(sizing['places_bet'], False)
        self.assertIs(manifest['auto_promote'], False)
        for path, prefix in SEEDS.items():
            document = json.loads(path.read_text(encoding='utf-8'))
            self.assertTrue(document['seed_version'].startswith(prefix))
            self.assertIs(document['auto_promote'], False)
        source = (ROOT / 'scripts' / 'nba_phase9_monitor.py').read_text(encoding='utf-8')
        self.assertIn("ADEQUATE_CLOSING_COVERAGE = Decimal('0.80')", source)
        self.assertIn('Frozen constant. Do not edit this number in place.', source)
        self.assertEqual(phase9.ADEQUATE_CLOSING_COVERAGE, Decimal('0.80'))
        phase8_workflow = (ROOT / '.github' / 'workflows' / 'nba-phase8-report.yml').read_text(encoding='utf-8')
        phase9_workflow = (ROOT / '.github' / 'workflows' / 'nba-phase9-monitor.yml').read_text(encoding='utf-8')
        features = (ROOT / '.github' / 'workflows' / 'build-nba-features.yml').read_text(encoding='utf-8')
        tests = (ROOT / '.github' / 'workflows' / 'test-nba-features.yml').read_text(encoding='utf-8')
        self.assertIn('python scripts/nba_phase9_monitor.py --gate', phase8_workflow)
        self.assertIn('publish_git_changes.sh', phase8_workflow)
        self.assertNotIn('--force', phase8_workflow)
        self.assertIn('verdict-nba-phase9-monitor', phase9_workflow)
        self.assertIn('workflow_dispatch', phase9_workflow)
        self.assertIn("cron: '15 13 * * *'", phase9_workflow)
        self.assertIn("cron: '45 13 * * 1'", phase9_workflow)
        self.assertIn('publish_git_changes.sh', phase9_workflow)
        self.assertNotIn('--force', phase9_workflow)
        self.assertNotIn('git push --force', phase9_workflow)
        self.assertIn("cron: '30 11 * * *'", features)
        self.assertIn('python scripts/test_nba_phase9.py', tests)
        publish = (ROOT / 'scripts' / 'publish_git_changes.sh').read_text(encoding='utf-8')
        self.assertIn('never force-pushes', publish)
        self.assertNotIn('--force', publish)


if __name__ == '__main__':
    unittest.main()
