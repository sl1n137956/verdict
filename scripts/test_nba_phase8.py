"""Phase 8 paper-report tests. Prices and scores here are fixtures, not a saved slate.

The report does not place a bet. The frozen rules are read and must not be rewritten.
"""

import json
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import collect_odds as odds
import nba_backtest as backtest
import nba_calibration as paper
import nba_phase8_report as phase8


UTC = timezone.utc
ROOT = Path(__file__).resolve().parent.parent
RUN_A = '48036427386.1'
RUN_B = '48036427387.1'
PAPER_RULE = ROOT / 'data' / 'nba' / 'paper' / 'rule.json'
BACKTEST_RULE = ROOT / 'data' / 'nba' / 'backtest' / 'rule.json'
SIZING = ROOT / 'data' / 'nba' / 'selection' / 'sizing.json'
MANIFEST = ROOT / 'data' / 'nba' / 'models' / 'manifest.json'
SPECIALISTS = ROOT / 'dist' / 'model' / 'specialists.js'
SEEDS = (
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_seed24.json',
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_seed6.json',
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_1500.json',
)


def at(year, month, day, hour=0, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=UTC)


def game(game_id, start, home_score=None, away_score=None, available=None, **extra):
    row = {
        'game_id': game_id,
        'season': 2026,
        'starts_at': start,
        'local_date': start.date(),
        'home': 'det',
        'away': 'bos',
        'home_score': home_score,
        'away_score': away_score,
        'neutral': 0,
        'result_available_utc': available,
        'result_available_source': 'test_fixture' if available is not None else None,
        'timing_basis': 'observed',
    }
    row.update(extra)
    return row


def write_snapshot(history, capture, run_id, slate, quotes):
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


def slate_for(row, home='Detroit Pistons', away='Boston Celtics'):
    return {
        'game_id': row['game_id'],
        'home': home,
        'away': away,
        'scheduled_start_utc': odds.iso(row['starts_at']),
    }


def quote(venue, moment, start, side, run_id, *, price='0.40', size='1000', game_id='g1',
          settlement=True, fee=True, implied=None):
    row = {
        'capture_utc': odds.iso(moment),
        'scheduled_start_utc': odds.iso(start),
        'game_id': game_id,
        'venue': venue,
        'side': side,
        'home': 'det',
        'away': 'bos',
        'best_ask': price,
        'raw_price': price,
        'implied_prob': implied if implied is not None else price,
        'run_id': run_id,
    }
    if size is not None:
        row['ask_size'] = size
    if fee and venue == 'kalshi':
        row['fee_schedule'] = {'fee_type': 'quadratic_with_maker_fees', 'fee_multiplier': 1}
    if fee and venue == 'polymarket_us':
        row['fee_schedule'] = {
            'fee_coefficient': '0.07',
            'schedule_note': 'coefficient is stored. The tier is not.',
        }
    if settlement:
        row['ot_check'] = 'explicit'
        row['settlement'] = {'ot_included': True, 'postponement': 'void if the game is postponed'}
    return row


def forecast(moment, game_id, probability, run_id, model=paper.PICK_ENGINE):
    row = {
        'game_id': game_id,
        'model_name': model,
        'forecast_captured_utc': odds.iso(moment),
        'scheduled_start_utc': odds.iso(moment),
        'home_win_prob': str(probability),
        'status': 'ok',
        'home': 'det',
        'away': 'bos',
    }
    if run_id is not None:
        row['run_id'] = run_id
    return row


def files_bytes(directory: Path) -> dict:
    if not directory.exists():
        return {}
    found = {}
    for path in sorted(directory.rglob('*')):
        if path.is_file():
            found[str(path.relative_to(directory))] = path.read_bytes()
    return found


def side_row(report, venue, side, source='snapshot'):
    matches = [
        row for row in report['rows']
        if row['venue'] == venue and row['side'] == side and row['source'] == source
    ]
    return matches[0] if matches else None


class LiveFlags(unittest.TestCase):
    def test_rules_and_seeds_stay_off(self):
        watched = [PAPER_RULE, BACKTEST_RULE, SIZING, MANIFEST, SPECIALISTS, *SEEDS]
        before = {path: path.read_bytes() for path in watched}
        start = at(2027, 1, 10, 0)
        captured = start - timedelta(hours=3)
        sample = game('g-flags', start)
        quotes = [quote('draftkings', captured, start, 'home', RUN_A, size=None, settlement=False, fee=False, game_id='g-flags')]
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)], quotes)
            odds.append_jsonl_gz(
                history / 'odds' / 'nba' / 'forecasts' / '2027-01-09.jsonl.gz',
                [forecast(captured, 'g-flags', '0.55', RUN_A)],
            )
            result = phase8.run(history, RUN_A, games=[sample])
        for path, blob in before.items():
            self.assertEqual(path.read_bytes(), blob, path.name)
        report = result['report']
        self.assertIs(report['places_bet'], False)
        self.assertIs(report['live_recommendation'], False)
        self.assertIs(report['sizing_active'], False)
        self.assertIs(report['auto_promote'], False)
        self.assertEqual(report['buffer'], '0.02')
        self.assertEqual(report['decision_minutes_before_tip'], 60)
        self.assertEqual(report['suggested_stake'], '1 paper unit')
        self.assertEqual(json.loads(SIZING.read_text(encoding='utf-8'))['active'], False)
        self.assertEqual(json.loads(MANIFEST.read_text(encoding='utf-8'))['auto_promote'], False)
        for path in SEEDS:
            self.assertIs(json.loads(path.read_text(encoding='utf-8'))['auto_promote'], False)
        self.assertEqual(report['candidate_count'], 0)
        self.assertTrue(all(row['rank'] is None for row in report['rows']))
        self.assertTrue(all(row['candidate'] is False for row in report['rows']))
        self.assertIn('model_range_insufficient', side_row(report, 'draftkings', 'home')['main_reasons'])


class SnapshotPin(unittest.TestCase):
    def _history(self, folder):
        history = Path(folder)
        start = at(2027, 1, 12, 1)
        captured_a = start - timedelta(hours=3)
        captured_b = start - timedelta(hours=2)
        self.assertGreater(captured_b, captured_a)
        sample = game('g-pin', start)
        quote_a = quote('kalshi', captured_a, start, 'home', RUN_A, price='0.40', game_id='g-pin')
        quote_b = quote('kalshi', captured_b, start, 'home', RUN_B, price='0.80', game_id='g-pin')
        bare = quote('kalshi', captured_a - timedelta(minutes=1), start, 'home', None, price='0.15', game_id='g-pin')
        bare.pop('run_id')
        write_snapshot(history, captured_a, RUN_A, [slate_for(sample)], [quote_a, bare])
        write_snapshot(history, captured_b, RUN_B, [slate_for(sample)], [quote_b])
        odds.append_jsonl_gz(history / 'odds' / 'nba' / 'forecasts' / '2027-01-11.jsonl.gz', [
            forecast(captured_a, 'g-pin', '0.55', RUN_A),
            forecast(captured_a, 'g-pin', '0.99', RUN_B),
            forecast(captured_a, 'g-pin', '0.10', None),
        ])
        return history, sample, quote_a

    def test_newer_snapshot_does_not_change_the_report(self):
        with tempfile.TemporaryDirectory() as folder:
            history, sample, quote_a = self._history(folder)
            # v4 across every saved quote would pick the newer run. The report must not.
            chosen = paper.select_decision(
                sample['starts_at'],
                [quote_a, quote('kalshi', sample['starts_at'] - timedelta(hours=2), sample['starts_at'], 'home', RUN_B, price='0.80', game_id='g-pin')],
                [],
                60,
            )
            self.assertEqual(chosen['snapshot_run_id'], RUN_B)
            result = phase8.run(history, RUN_A, games=[sample])
            report = result['report']
            self.assertEqual(report['snapshot_run_id'], RUN_A)
            self.assertNotEqual(report['snapshot_run_id'], RUN_B)
            home = side_row(report, 'kalshi', 'home')
            self.assertEqual(home['run_id'], RUN_A)
            self.assertLess(Decimal(home['market_probability']), Decimal('0.55'))
            self.assertGreater(Decimal(home['market_probability']), Decimal('0.40'))
            self.assertEqual(Decimal(home['home_win_prob']), Decimal('0.55'))
            self.assertNotEqual(Decimal(home['home_win_prob']), Decimal('0.99'))
            self.assertNotEqual(Decimal(home['home_win_prob']), Decimal('0.10'))
            bare_row = side_row(report, 'kalshi', 'home', source='missing_run_id')
            self.assertIsNone(bare_row['run_id'])
            self.assertIn('missing_run_id', bare_row['main_reasons'])
            self.assertIsNone(bare_row['rank'])
            self.assertFalse(bare_row['candidate'])
            self.assertIsNone(bare_row['market_probability'])
            self.assertEqual(report['candidate_count'], 0)

    def test_seed_pointer_pins_the_collector_run(self):
        with tempfile.TemporaryDirectory() as folder:
            history, sample, _quote_a = self._history(folder)
            phase8.write_trigger_pointer(history, '900.1', RUN_A)
            before = (history / 'odds' / 'nba' / 'forecasts' / 'triggers' / '900.1.json').read_bytes()
            self.assertFalse(phase8.write_trigger_pointer(history, '900.1', RUN_A))
            self.assertEqual((history / 'odds' / 'nba' / 'forecasts' / 'triggers' / '900.1.json').read_bytes(), before)
            with self.assertRaises(RuntimeError):
                phase8.write_trigger_pointer(history, '900.1', RUN_B)
            self.assertEqual((history / 'odds' / 'nba' / 'forecasts' / 'triggers' / '900.1.json').read_bytes(), before)
            collector = phase8.resolve_collector_run_id(
                history, seed_workflow_run_id='900', seed_workflow_run_attempt='1',
            )
            self.assertEqual(collector, RUN_A)
            result = phase8.run(history, collector, games=[sample], seed_workflow_run_id='900.1')
            report = result['report']
            self.assertEqual(report['snapshot_run_id'], RUN_A)
            self.assertEqual(report['seed_workflow_run_id'], '900.1')
            home = side_row(report, 'kalshi', 'home')
            self.assertLess(Decimal(home['market_probability']), Decimal('0.55'))
            saved = (history / 'odds' / 'nba' / 'paper-reports' / f'{RUN_A}.json').read_bytes()
            code = phase8.main([
                '--history-dir', str(history),
                '--seed-workflow-run-id', '900',
                '--seed-workflow-run-attempt', '1',
            ])
            self.assertEqual(code, 0)
            self.assertEqual((history / 'odds' / 'nba' / 'paper-reports' / f'{RUN_A}.json').read_bytes(), saved)
            self.assertFalse((history / 'odds' / 'nba' / 'paper-reports' / f'{RUN_B}.json').exists())

    def test_missing_snapshot_writes_nothing(self):
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            start = at(2027, 1, 12, 1)
            sample = game('g-other', start)
            write_snapshot(history, start - timedelta(hours=2), RUN_B, [slate_for(sample)], [
                quote('kalshi', start - timedelta(hours=2), start, 'home', RUN_B, game_id='g-other'),
            ])
            sentinel_dir = history / 'odds' / 'nba' / 'paper-reports'
            sentinel_dir.mkdir(parents=True)
            sentinel = sentinel_dir / 'sentinel.txt'
            sentinel.write_text('keep\n', encoding='utf-8')
            before = files_bytes(sentinel_dir)
            code = phase8.main(['--history-dir', str(history), '--run-id', RUN_A])
            self.assertEqual(code, 1)
            self.assertEqual(files_bytes(sentinel_dir), before)
            self.assertFalse((sentinel_dir / f'{RUN_A}.json').exists())
            self.assertFalse((sentinel_dir / 'bet-log.jsonl').exists())
            self.assertFalse((sentinel_dir / 'gap-history.jsonl').exists())

    def test_missing_pointer_writes_nothing(self):
        with tempfile.TemporaryDirectory() as folder:
            history, _sample, _quote_a = self._history(folder)
            code = phase8.main([
                '--history-dir', str(history),
                '--seed-workflow-run-id', '901',
                '--seed-workflow-run-attempt', '1',
            ])
            self.assertEqual(code, 1)
            self.assertFalse((history / 'odds' / 'nba' / 'paper-reports').exists())

    def test_rerun_is_idempotent(self):
        with tempfile.TemporaryDirectory() as folder:
            history, sample, _quote_a = self._history(folder)
            first = phase8.run(history, RUN_A, games=[sample])
            self.assertTrue(first['wrote_report'])
            self.assertTrue(first['added_log'])
            self.assertTrue(first['added_gap'])
            saved = files_bytes(history / 'odds' / 'nba' / 'paper-reports')
            second = phase8.run(history, RUN_A, games=[sample])
            self.assertFalse(second['wrote_report'])
            self.assertFalse(second['added_log'])
            self.assertFalse(second['added_gap'])
            self.assertEqual(files_bytes(history / 'odds' / 'nba' / 'paper-reports'), saved)
            gap_lines = [
                json.loads(line)
                for line in (history / 'odds' / 'nba' / 'paper-reports' / 'gap-history.jsonl').read_text(encoding='utf-8').splitlines()
            ]
            self.assertEqual([row['run_id'] for row in gap_lines], [RUN_A])


class UngradableRows(unittest.TestCase):
    def test_old_rows_without_run_id_are_not_backfilled(self):
        start = at(2027, 1, 15, 0)
        captured = start - timedelta(hours=3)
        sample = game('g-bare', start)
        saved = quote('draftkings', captured, start, 'home', None, size=None, settlement=False, fee=False, price='0.42', game_id='g-bare')
        saved.pop('run_id')
        stamped = quote('draftkings', captured, start, 'away', RUN_A, size=None, settlement=False, fee=False, price='0.61', game_id='g-bare')
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)], [saved, stamped])
            quote_path = history / 'odds' / 'nba' / 'quotes' / f'{captured.strftime("%Y-%m-%dT%H%M%SZ")}.jsonl.gz'
            before = quote_path.read_bytes()
            result = phase8.run(history, RUN_A, games=[sample])
            self.assertEqual(quote_path.read_bytes(), before)
            bare_row = side_row(result['report'], 'draftkings', 'home', source='missing_run_id')
            self.assertIsNotNone(bare_row)
            self.assertIsNone(bare_row['run_id'])
            self.assertIn('missing_run_id', bare_row['main_reasons'])
            self.assertFalse(bare_row['candidate'])
            self.assertIsNone(bare_row['rank'])
            self.assertIsNone(bare_row['market_probability'])
            away = side_row(result['report'], 'draftkings', 'away')
            self.assertEqual(away['run_id'], RUN_A)
            self.assertIsNone(bare_row['run_id'])
            loaded = []
            for row in odds.read_jsonl_gz(quote_path):
                loaded.append(row)
            bare_saved = [row for row in loaded if row.get('side') == 'home']
            self.assertEqual(len(bare_saved), 1)
            self.assertNotIn('run_id', bare_saved[0])

    def test_inside_60_minutes_is_ineligible(self):
        start = at(2027, 1, 16, 2)
        captured = start - timedelta(minutes=20)
        self.assertLess(captured, start)
        self.assertGreater(captured, start - timedelta(minutes=60))
        sample = game('g-late', start)
        late = quote('kalshi', captured, start, 'home', RUN_A, price='0.20', game_id='g-late')
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)], [late])
            odds.append_jsonl_gz(
                history / 'odds' / 'nba' / 'forecasts' / '2027-01-15.jsonl.gz',
                [forecast(captured, 'g-late', '0.90', RUN_A)],
            )
            result = phase8.run(history, RUN_A, games=[sample])
        report = result['report']
        home = side_row(report, 'kalshi', 'home')
        self.assertEqual(home['action'], 'ineligible')
        self.assertIn('inside_decision_cutoff', home['main_reasons'])
        self.assertFalse(home['candidate'])
        self.assertIsNone(home['rank'])
        self.assertIsNone(home['suggested_stake'])
        self.assertIsNone(home['market_probability'])
        self.assertIsNone(home['home_win_prob'])
        self.assertEqual(report['candidate_count'], 0)
        self.assertIn('Kalshi', result['text'])
        self.assertIn('Not ranked', result['text'])


class MoneyAndGaps(unittest.TestCase):
    def test_roi_denominator_is_cash_risked(self):
        picks = [
            {
                'role': 'paper', 'action': 'pick', 'result': 'win', 'venue': 'kalshi',
                'net_usd': Decimal('10'), 'cash_usd': Decimal('93.43'), 'net_per_unit': Decimal('0.107'),
                'block': '2026-W50', 'decision_time_utc': '2026-12-08T00:00:00Z', 'game_id': 'a',
                'clv_per_unit': None,
            },
            {
                'role': 'paper', 'action': 'pick', 'result': 'loss', 'venue': 'draftkings',
                'net_usd': Decimal('-100'), 'cash_usd': Decimal('100'), 'net_per_unit': Decimal('-1'),
                'block': '2026-W50', 'decision_time_utc': '2026-12-08T02:00:00Z', 'game_id': 'b',
                'clv_per_unit': None,
            },
            {
                'role': 'paper', 'action': 'pick', 'result': 'void', 'venue': 'kalshi',
                'net_usd': Decimal('0'), 'cash_usd': Decimal('40'), 'net_per_unit': Decimal('0'),
                'block': '2026-W50', 'decision_time_utc': '2026-12-08T03:00:00Z', 'game_id': 'c',
                'clv_per_unit': None,
            },
        ]
        table = phase8.roi_from_picks(picks)
        self.assertEqual(table['roi_metric'], 'net_profit_usd / cash_risked_usd')
        self.assertEqual(Decimal(table['cash_risked_usd']), Decimal('193.43'))
        self.assertEqual(Decimal(table['net_profit_usd']), Decimal('-90'))
        self.assertEqual(Decimal(table['roi']), Decimal('-90') / Decimal('193.43'))
        self.assertNotEqual(Decimal(table['cash_risked_usd']), Decimal('200'))
        self.assertEqual(Decimal(table['by_venue']['kalshi']['cash_risked_usd']), Decimal('93.43'))
        self.assertEqual(Decimal(table['by_venue']['kalshi']['roi']), Decimal('10') / Decimal('93.43'))
        self.assertEqual(Decimal(table['by_venue']['draftkings']['roi']), Decimal('-1'))
        self.assertEqual(table['picks'], 2)
        self.assertEqual(table['voids'], 1)

    def test_gap_tracker_counts_missing_fields_and_does_not_fill_them(self):
        start = at(2027, 1, 20, 0)
        captured = start - timedelta(hours=3)
        sample = game('g-gap', start)
        dk_home = quote('draftkings', captured, start, 'home', RUN_A, size=None, settlement=False, fee=False, price='0.55', implied='0.55', game_id='g-gap')
        dk_away = quote('draftkings', captured, start, 'away', RUN_A, size=None, settlement=False, fee=False, price='0.50', implied='0.50', game_id='g-gap')
        pm_home = quote('polymarket_us', captured, start, 'home', RUN_A, size='500', settlement=False, fee=True, price='0.56', game_id='g-gap')
        pm_home['ot_check'] = 'explicit'
        pm_away = quote('polymarket_us', captured, start, 'away', RUN_A, size='500', settlement=False, fee=True, price='0.46', game_id='g-gap')
        pm_away['ot_check'] = 'explicit'
        self.assertNotIn('coefficient_applies', pm_home['fee_schedule'])
        self.assertIsNone(dk_home.get('ask_size'))
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)], [dk_home, dk_away, pm_home, pm_away])
            result = phase8.run(history, RUN_A, games=[sample])
            summary = json.loads((history / 'odds' / 'nba' / 'paper-reports' / 'gap-summary.json').read_text(encoding='utf-8'))
        gap = result['report']['gap']
        draftkings = gap['venues']['draftkings']
        polymarket = gap['venues']['polymarket_us']
        kalshi = gap['venues']['kalshi']
        self.assertEqual(draftkings['rows'], 2)
        self.assertEqual(draftkings['sides'], 2)
        self.assertEqual(draftkings['missing_size_or_depth'], 2)
        self.assertEqual(draftkings['missing_or_insufficient_size_or_depth'], 2)
        self.assertEqual(draftkings['missing_settlement_or_postponement'], 2)
        self.assertIsNone(draftkings['missing_fee_tier'])
        self.assertEqual(draftkings['blocked_grading']['missing_or_insufficient_depth'], 2)
        self.assertEqual(draftkings['blocked_grading']['unknown_or_mismatched_settlement'], 2)
        self.assertEqual(polymarket['rows'], 2)
        self.assertEqual(polymarket['missing_fee_tier'], 2)
        self.assertEqual(polymarket['missing_postponement'], 2)
        self.assertEqual(polymarket['missing_size_or_depth'], 0)
        self.assertGreater(polymarket['blocked_grading']['missing_or_unknown_fees'], 0)
        self.assertEqual(kalshi['rows'], 0)
        self.assertIsNone(kalshi['missing_fee_tier'])
        encoded = json.dumps(gap)
        self.assertNotIn('coefficient_applies":true', encoded.replace(' ', ''))
        self.assertNotIn('filled_fee', encoded)
        self.assertNotIn('ask_size', encoded)
        self.assertNotIn('void if the game is postponed', encoded)
        home = side_row(result['report'], 'polymarket_us', 'home')
        self.assertIn('missing_or_unknown_fees', home['main_reasons'])
        self.assertIn('unknown_or_mismatched_settlement', home['main_reasons'])
        self.assertFalse(home['candidate'])
        self.assertIsNone(home['rank'])
        self.assertEqual(summary['snapshots'], 1)
        self.assertEqual(summary['venues']['polymarket_us']['missing_fee_tier'], 2)
        self.assertIsNone(summary['venues']['draftkings']['missing_fee_tier'])
        self.assertEqual(result['report']['candidate_count'], 0)

    def test_a_qualified_pick_uses_cash_risked_and_one_paper_unit(self):
        """Thirty earlier verified wins make the band usable. The stake stays one paper unit."""
        games = []
        quotes = []
        forecasts = []
        for index in range(30):
            start = at(2026, 12, 7, 0) + timedelta(days=index)
            game_id = f'hist-{index}'
            captured = start - timedelta(hours=3)
            games.append(game(game_id, start, 110, 100, available=start + timedelta(hours=4)))
            run_id = f'hist-{index}.1'
            quotes.append(quote('draftkings', captured, start, 'home', run_id, size=None, settlement=False, fee=False, price='0.60', implied='0.60', game_id=game_id))
            forecasts.append(forecast(captured, game_id, '0.80', run_id))
        start = at(2027, 3, 2, 0)
        captured = start - timedelta(hours=2)
        close_at = start - timedelta(minutes=15)
        sample = game('g-pick', start, 110, 100, available=start + timedelta(hours=3))
        games.append(sample)
        home = quote('kalshi', captured, start, 'home', RUN_A, price='0.40', game_id='g-pick')
        away = quote('kalshi', captured, start, 'away', RUN_A, price='0.70', game_id='g-pick')
        graded = backtest._exchange_grade('kalshi', home, Decimal('100'))
        self.assertTrue(graded['ok'] if 'ok' in graded else not graded['ungraded'])
        self.assertIsNotNone(graded['cash_usd'])
        quotes.extend([
            home, away,
            quote('draftkings', captured, start, 'home', RUN_A, size=None, settlement=False, fee=False, price='0.42', implied='0.42', game_id='g-pick'),
            quote('draftkings', captured, start, 'away', RUN_A, size=None, settlement=False, fee=False, price='0.62', implied='0.62', game_id='g-pick'),
            quote('draftkings', close_at, start, 'home', 'close.1', price='0.48', implied='0.48', game_id='g-pick', size='1000'),
            quote('draftkings', close_at, start, 'away', 'close.1', price='0.56', implied='0.56', game_id='g-pick', size='1000'),
            quote('polymarket_us', captured, start, 'home', RUN_A, size='400', settlement=False, fee=True, price='0.41', game_id='g-pick'),
        ])
        forecasts.append(forecast(captured, 'g-pick', '0.80', RUN_A))
        forecasts.append(forecast(captured, 'g-pick', '0.99', RUN_B))
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            write_snapshot(history, captured, RUN_A, [slate_for(sample)], [])
            odds.append_jsonl_gz(history / 'odds' / 'nba' / 'quotes' / 'all.jsonl.gz', quotes)
            odds.append_jsonl_gz(history / 'odds' / 'nba' / 'forecasts' / 'rows.jsonl.gz', forecasts)
            result = phase8.run(history, RUN_A, games=games)
        report = result['report']
        self.assertEqual(report['snapshot_run_id'], RUN_A)
        self.assertEqual(report['candidate_count'], 1)
        pick = report['candidates'][0]
        self.assertEqual(pick['venue'], 'kalshi')
        self.assertEqual(pick['side'], 'home')
        self.assertEqual(pick['action'], 'pick')
        self.assertEqual(pick['suggested_stake'], '1 paper unit')
        self.assertEqual(pick['rank'], 1)
        self.assertEqual(pick['bet'], 'Detroit Pistons moneyline')
        self.assertEqual(pick['platform'], 'Kalshi')
        self.assertIs(pick['sizing_active'], False)
        self.assertIs(pick['places_bet'], False)
        self.assertEqual(Decimal(pick['home_win_prob']), Decimal('0.80'))
        self.assertEqual(Decimal(pick['cash_usd']), graded['cash_usd'])
        self.assertEqual(Decimal(report['roi']['cash_risked_usd']), graded['cash_usd'])
        self.assertEqual(Decimal(report['roi']['net_profit_usd']), graded['win_usd'])
        self.assertEqual(
            Decimal(report['roi']['roi']),
            graded['win_usd'] / graded['cash_usd'],
        )
        self.assertEqual(Decimal(report['roi']['by_venue']['kalshi']['roi']), graded['win_usd'] / graded['cash_usd'])
        self.assertIsNotNone(report['clv']['mean'])
        self.assertEqual(report['clv']['by_venue']['kalshi']['with_close'], 1)
        self.assertGreater(report['calibration']['games'], 0)
        self.assertIsNotNone(report['calibration']['brier'])
        self.assertIsNotNone(report['calibration']['log_loss'])
        draftkings = side_row(report, 'draftkings', 'home')
        self.assertFalse(draftkings['candidate'])
        self.assertIsNone(draftkings['rank'])
        self.assertIn('missing_or_insufficient_depth', draftkings['main_reasons'])
        polymarket = side_row(report, 'polymarket_us', 'home')
        self.assertFalse(polymarket['candidate'])
        self.assertIn('missing_or_unknown_fees', polymarket['main_reasons'])
        self.assertIn('model probability range', result['text'])
        self.assertIn('1 paper unit', result['text'])
        self.assertIn('Candidates: 1', result['text'])


class Schedule(unittest.TestCase):
    def test_workflow_pins_the_triggering_snapshot_and_does_not_force_push(self):
        phase8_text = (ROOT / '.github' / 'workflows' / 'nba-phase8-report.yml').read_text(encoding='utf-8')
        seed_text = (ROOT / '.github' / 'workflows' / 'forecast-nba-seed-elo.yml').read_text(encoding='utf-8')
        ci = (ROOT / '.github' / 'workflows' / 'test-nba-features.yml').read_text(encoding='utf-8')
        self.assertIn('Forecast NBA seed Elo', phase8_text)
        self.assertIn('github.event.workflow_run.id', phase8_text)
        self.assertIn('github.event.workflow_run.run_attempt', phase8_text)
        self.assertIn('--seed-workflow-run-id', phase8_text)
        self.assertIn('--seed-workflow-run-attempt', phase8_text)
        self.assertIn('publish_git_changes.sh', phase8_text)
        self.assertIn('odds-history', phase8_text)
        self.assertIn('odds/nba/paper-reports', phase8_text)
        self.assertIn('Refusing to use the latest snapshot', phase8_text)
        self.assertIn('No paper report was written', phase8_text)
        self.assertNotIn('--force', phase8_text)
        self.assertNotIn('git push --force', phase8_text)
        self.assertIn('--write-trigger-pointer', seed_text)
        self.assertIn('GITHUB_RUN_ID', seed_text)
        self.assertIn('GITHUB_RUN_ATTEMPT', seed_text)
        self.assertIn('publish_git_changes.sh', seed_text)
        self.assertNotIn('--force', seed_text)
        self.assertIn('python scripts/test_nba_phase8.py', ci)
        publish = (ROOT / 'scripts' / 'publish_git_changes.sh').read_text(encoding='utf-8')
        self.assertNotIn('--force', publish)
        self.assertIn('never force-pushes', publish)


if __name__ == '__main__':
    unittest.main()
