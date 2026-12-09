"""The public paper summary copies stored fields and does not place a bet.

Fixtures here are not a saved slate. Frozen rules, seeds, and specialists.js
must stay byte-for-byte unchanged.
"""

import json
import tempfile
import unittest
from pathlib import Path

import collect_odds as odds
import nba_calibration as paper
import nba_phase9_monitor as phase9
import nba_paper_public_summary as summary


ROOT = Path(__file__).resolve().parent.parent
FROZEN = (
    ROOT / 'data' / 'nba' / 'paper' / 'rule.json',
    ROOT / 'data' / 'nba' / 'backtest' / 'rule.json',
    ROOT / 'data' / 'nba' / 'selection' / 'sizing.json',
    ROOT / 'data' / 'nba' / 'models' / 'manifest.json',
    ROOT / 'dist' / 'model' / 'specialists.js',
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_seed24.json',
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_seed6.json',
    ROOT / 'data' / 'nba' / 'seeds' / 'new_elo_1500.json',
)


def _write(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(payload, str):
        path.write_text(payload, encoding='utf-8')
    else:
        path.write_text(json.dumps(payload) + '\n', encoding='utf-8')


def _history(root: Path, *, state=None, decisions='', gap=None, bet=None, weekly=None, daily=None):
    base = root / 'odds' / 'nba' / 'paper-reports'
    if state is not None:
        _write(base / 'monitor' / 'state.json', state)
    if decisions is not None:
        _write(base / 'decisions.jsonl', decisions)
    if gap is not None:
        _write(base / 'gap-summary.json', gap)
    if bet is not None:
        _write(base / 'bet-log-summary.json', bet)
    if weekly is not None:
        _write(base / 'monitor' / 'weekly' / '2026-W49.json', weekly)
    if daily is not None:
        _write(base / 'monitor' / 'daily' / '2026-12-09.json', daily)
    return root


def _state(**extra):
    payload = {
        'record': 'phase9_monitor_state',
        'paused': False,
        'reason': None,
        'reasons': [],
        'run_id': '48277858279.1',
        'timestamp': '2026-12-09T10:07:44Z',
        'feature_freshness': {
            'built_at_utc': '2026-12-08T22:36:14Z',
            'age_hours': '11.5250',
            'stale': False,
            'stale_after_hours': 30,
            'source': 'data/nba/build_report.txt',
        },
        'quote_rows': 144,
        'forecast_rows': 30,
        'missing_forecast_information_time': 30,
        'places_bet': False,
        'live_recommendation': False,
    }
    payload.update(extra)
    return payload


def _pass_line():
    lock = {
        'record': 'paper_decision_lock',
        'status': 'locked',
        'decision_key': 'nba_moneyline_paper_v4|espn:nba:401937079',
        'paper_rule_version': 'nba_moneyline_paper_v4',
        'game_id': 'espn:nba:401937079',
        'snapshot_run_id': '48178362339.1',
        'capture_utc': '2026-12-08T22:37:44Z',
        'starts_at_utc': '2026-12-09T00:00:00Z',
        'locked_by_run_id': '48183527821.1',
        'places_bet': False,
        'live_recommendation': False,
        'rows': [{
            'source': 'snapshot',
            'run_id': '48178362339.1',
            'action': 'ungradable',
            'paper_pick': False,
            'side': 'home',
            'bet': 'Atlanta Hawks moneyline',
            'model_probability_low': None,
            'model_probability_high': None,
            'home_win_prob': '0.5531129007365984',
            'suggested_stake': '1 paper unit',
            'cash_usd': '100',
            'places_bet': False,
        }, {
            'source': 'snapshot',
            'run_id': '48178362339.1',
            'action': 'ungradable',
            'paper_pick': False,
            'side': 'away',
            'bet': 'Boston Celtics moneyline',
            'home_win_prob': '0.5531129007365984',
            'places_bet': False,
        }],
    }
    settlement = {
        'record': 'paper_settlement',
        'decision_key': lock['decision_key'],
        'paper_rule_version': 'nba_moneyline_paper_v4',
        'game_id': 'espn:nba:401937079',
        'snapshot_run_id': '48178362339.1',
        'result': 'pass',
        'winner': 'away',
        'home': 'atl',
        'away': 'bos',
        'home_score': 97,
        'away_score': 111,
        'result_available_utc': '2026-12-09T02:37:41Z',
        'home_win_prob': '0.5531129007365984',
        'net_units': None,
        'cash_risked_usd': None,
        'clv_per_unit': None,
        'clv_reason': 'no_pick',
        'paper_pick': False,
        'places_bet': False,
        'live_recommendation': False,
    }
    return json.dumps(lock) + '\n' + json.dumps(settlement) + '\n'


def _gap():
    return {
        'record': 'venue_gap_summary',
        'snapshots': 24,
        'snapshots_blocking_grade': {'draftkings': 18, 'kalshi': 24, 'polymarket_us': 24},
        'venues': {
            'draftkings': {
                'rows': 96,
                'sides': 96,
                'missing_size_or_depth': 96,
                'insufficient_size_or_depth': 0,
                'missing_or_insufficient_size_or_depth': 96,
                'missing_settlement_or_postponement': 96,
                'missing_fee_tier': None,
                'blocked_grading': {
                    'rows': 96,
                    'missing_or_insufficient_depth': 96,
                    'missing_or_unknown_fees': 0,
                    'unknown_or_mismatched_settlement': 96,
                },
            },
            'kalshi': {
                'rows': 136,
                'sides': 136,
                'missing_size_or_depth': 0,
                'insufficient_size_or_depth': 16,
                'missing_or_insufficient_size_or_depth': 16,
                'missing_settlement_or_postponement': 136,
                'missing_fee_tier': None,
                'blocked_grading': {
                    'rows': 136,
                    'missing_or_insufficient_depth': 16,
                    'missing_or_unknown_fees': 0,
                    'unknown_or_mismatched_settlement': 136,
                },
            },
            'polymarket_us': {
                'rows': 136,
                'sides': 136,
                'missing_size_or_depth': 0,
                'insufficient_size_or_depth': 11,
                'missing_or_insufficient_size_or_depth': 11,
                'missing_settlement_or_postponement': 136,
                'missing_fee_tier': 136,
                'blocked_grading': {
                    'rows': 136,
                    'missing_or_insufficient_depth': 11,
                    'missing_or_unknown_fees': 136,
                    'unknown_or_mismatched_settlement': 136,
                },
            },
        },
        'places_bet': False,
        'live_recommendation': False,
    }


def _bet():
    return {
        'record': 'paper_bet_summary',
        'calibration': {
            'brier': '0.2448765922961273',
            'games': 2,
            'includes_passes': True,
            'log_loss': '0.6826814043568415',
        },
        'clv': {'mean': None, 'picks': 0, 'with_close': 0, 'by_venue': {}},
        'roi': {
            'picks': 0,
            'roi': None,
            'cash_risked_usd': '0',
            'roi_metric': 'net_profit_usd / cash_risked_usd',
            'by_venue': {},
            'net_profit_usd': '0',
        },
        'places_bet': False,
        'live_recommendation': False,
        'sizing_active': False,
        'auto_promote': False,
    }


class PublicSummary(unittest.TestCase):
    def setUp(self):
        self.frozen = {path: path.read_bytes() for path in FROZEN}

    def tearDown(self):
        for path, blob in self.frozen.items():
            self.assertEqual(path.read_bytes(), blob, path)

    def test_review_floor_constants_stay_put(self):
        self.assertEqual(phase9.REVIEW_FLOOR_SETTLED_PICKS, 200)
        self.assertEqual(phase9.REVIEW_FLOOR_NBA_WEEKS, 20)

    def test_pass_is_copied_and_stake_fields_are_left_out(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = _history(
                Path(tmp), state=_state(), decisions=_pass_line(), gap=_gap(), bet=_bet(),
            )
            before = (root / 'odds' / 'nba' / 'paper-reports' / 'decisions.jsonl').read_bytes()
            built = summary.build_summary(root)
            self.assertEqual((root / 'odds' / 'nba' / 'paper-reports' / 'decisions.jsonl').read_bytes(), before)
            text = json.dumps(built)
            self.assertNotIn('home_win_prob', text)
            self.assertNotIn('suggested_stake', text)
            self.assertNotIn('cash_usd', text)
            self.assertNotIn('net_profit_usd', text)
            self.assertNotIn('"places_bet": true', text)
            self.assertFalse(built['places_bet'])
            self.assertFalse(built['live_recommendation'])
            self.assertFalse(built['sizing_active'])
            self.assertFalse(built['auto_promote'])
            self.assertTrue(built['paper_only'])
            self.assertEqual(built['integrity']['status'], 'running')
            self.assertIsNone(built['integrity']['reason'])
            self.assertEqual(built['integrity']['last_report_run_id'], '48277858279.1')
            self.assertEqual(built['integrity']['feature_freshness']['age_hours'], '11.5250')
            self.assertFalse(built['integrity']['feature_freshness']['stale'])
            row = built['locked_decisions'][0]
            self.assertEqual(row['game_id'], 'espn:nba:401937079')
            self.assertEqual(row['away_name'], 'Boston Celtics')
            self.assertEqual(row['home_name'], 'Atlanta Hawks')
            self.assertEqual(row['pick_or_pass'], 'pass')
            self.assertTrue(row['ungradable'])
            self.assertEqual(row['probability_status'], 'insufficient')
            self.assertIsNone(row['probability_low'])
            self.assertEqual(row['settlement']['result'], 'pass')
            self.assertEqual(row['settlement']['clv_reason'], 'no_pick')
            self.assertIsNone(row['settlement']['clv_per_unit'])
            self.assertEqual(row['settlement']['away_score'], 111)
            self.assertEqual(row['settlement']['home_score'], 97)
            self.assertEqual(built['forecast']['source'], 'phase8_bet_log_summary')
            self.assertEqual(built['forecast']['brier'], '0.2448765922961273')
            self.assertEqual(built['forecast']['log_loss'], '0.6826814043568415')
            self.assertEqual(built['forecast']['games'], 2)
            self.assertTrue(built['forecast']['includes_passes'])
            self.assertEqual(built['forecast']['buckets_status'], 'not_on_file')
            self.assertEqual(built['betting']['settled_picks'], 0)
            self.assertEqual(built['betting']['status'], 'insufficient')
            self.assertIsNone(built['betting']['roi'])
            self.assertIsNone(built['betting']['net_units'])
            self.assertFalse(built['betting']['drawdown_on_file'])
            self.assertEqual(built['review']['settled_with_close'], 0)
            self.assertEqual(built['review']['nba_weeks_with_close'], 0)
            self.assertEqual(built['review']['review_floor_settled_picks_with_close'], 200)
            self.assertEqual(built['review']['review_floor_nba_weeks'], 20)
            self.assertFalse(built['review']['review_earned'])
            self.assertFalse(built['review']['live_eligible'])
            draftkings = built['venues']['gap']['venues']['draftkings']
            self.assertEqual(draftkings['rows'], 96)
            self.assertIsNone(draftkings['missing_fee_tier'])
            self.assertEqual(draftkings['blocked_grading']['unknown_or_mismatched_settlement'], 96)
            self.assertEqual(built['venues']['gap']['venues']['polymarket_us']['missing_fee_tier'], 136)
            self.assertEqual(built['venues']['daily_status'], 'not_on_file')
            self.assertIsNone(built['venues']['daily'])

    def test_paused_reason_is_copied(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = _history(
                Path(tmp),
                state=_state(paused=True, reason='duplicate_lock', reasons=['duplicate_lock']),
                decisions='',
                gap=None,
                bet=None,
            )
            built = summary.build_summary(root)
            self.assertEqual(built['integrity']['status'], 'paused')
            self.assertEqual(built['integrity']['reason'], 'duplicate_lock')
            self.assertEqual(built['locked_decisions'], [])

    def test_unreadable_log_does_not_invent_a_zero_count(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = _history(Path(tmp), state=_state(), decisions='not json\n', gap=None, bet=None)
            built = summary.build_summary(root)
            self.assertEqual(built['decisions_status'], 'unreadable')
            self.assertIsNone(built['locked_decisions'])
            self.assertIsNone(built['review']['settled_with_close'])
            self.assertIsNone(built['review']['nba_weeks_with_close'])
            self.assertEqual(built['review']['review_floor_settled_picks_with_close'], 200)
            self.assertIsNone(built['review']['review_earned'])

    def test_weekly_scorecard_replaces_the_phase8_numbers(self):
        weekly = {
            'record': 'phase9_weekly_scorecard',
            'week': '2026-W49',
            'as_of_utc': '2026-12-08T00:00:00Z',
            'passes_included': 2,
            'calibration': {
                'status': 'scored',
                'games': 4,
                'includes_passes': True,
                'brier': '0.2000000000000000',
                'log_loss': '0.5000000000000000',
                'buckets': [{
                    'low': '0.5', 'high': '0.6', 'games': 4,
                    'average_forecast': '0.55', 'wins': 1, 'insufficient': True,
                }],
            },
            'settled': {
                'settled': 1,
                'net_units': '1.0',
                'cash_risked_usd': '100',
                'roi': '0.01',
                'roi_metric': 'net_profit_usd / cash_risked_usd',
                'clv_mean': '0.02',
                'clv_with_close': 1,
                'clv_missing': 0,
                'clv_coverage': '1',
                'max_drawdown_units': '0',
                'net_profit_usd': '1',
                'by_venue': {
                    'draftkings': {
                        'picks': 1, 'net_units': '1.0', 'cash_risked_usd': '100', 'roi': '0.01',
                        'max_drawdown_units': '0', 'clv_with_close': 1, 'clv_missing': 0, 'clv_coverage': '1',
                        'net_profit_usd': '1',
                    },
                },
            },
            'review': phase9.review_status(1, 1),
            'places_bet': False,
            'live_recommendation': False,
            'sizing_active': False,
            'auto_promote': False,
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = _history(Path(tmp), state=_state(), decisions='', gap=None, bet=_bet(), weekly=weekly)
            built = summary.build_summary(root)
        self.assertEqual(built['forecast']['source'], 'phase9_weekly_scorecard')
        self.assertEqual(built['forecast']['brier'], '0.2000000000000000')
        self.assertEqual(built['forecast']['buckets_status'], 'on_file')
        self.assertTrue(built['forecast']['buckets'][0]['insufficient'])
        self.assertEqual(built['betting']['source'], 'phase9_weekly_scorecard')
        self.assertEqual(built['betting']['net_units'], '1.0')
        self.assertEqual(built['betting']['max_drawdown_units'], '0')
        self.assertNotIn('net_profit_usd', json.dumps(built['betting']))
        self.assertEqual(built['review']['source'], 'phase9_weekly_scorecard')
        self.assertEqual(built['review']['settled_with_close'], 1)
        self.assertFalse(built['review']['live_eligible'])

    def test_a_settled_pick_with_a_close_counts_toward_the_floor(self):
        start = '2026-12-09T00:00:00Z'
        lock = {
            'record': 'paper_decision_lock',
            'decision_key': 'nba_moneyline_paper_v4|g1',
            'paper_rule_version': 'nba_moneyline_paper_v4',
            'game_id': 'g1',
            'snapshot_run_id': '1.1',
            'starts_at_utc': start,
            'capture_utc': '2026-12-08T20:00:00Z',
            'rows': [{
                'source': 'snapshot', 'run_id': '1.1', 'action': 'pick', 'paper_pick': True,
                'side': 'home', 'bet': 'Home Team moneyline',
                'model_probability_low': '0.40', 'model_probability_high': '0.55',
            }, {
                'source': 'snapshot', 'run_id': '1.1', 'action': 'pass', 'paper_pick': False,
                'side': 'away', 'bet': 'Away Team moneyline',
                'model_probability_low': '0.40', 'model_probability_high': '0.55',
            }],
        }
        settlement = {
            'record': 'paper_settlement',
            'decision_key': lock['decision_key'],
            'result': 'win',
            'paper_pick': True,
            'clv_per_unit': '0.0100',
            'clv_reason': None,
            'net_units': '0.9000',
            'cash_risked_usd': '100',
            'winner': 'home',
            'home_score': 110,
            'away_score': 99,
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = _history(
                Path(tmp), state=_state(),
                decisions=json.dumps(lock) + '\n' + json.dumps(settlement) + '\n',
                gap=None, bet=None,
            )
            built = summary.build_summary(root)
        row = built['locked_decisions'][0]
        self.assertEqual(row['pick_or_pass'], 'pick')
        self.assertEqual(row['pick_label'], 'Home Team moneyline')
        self.assertEqual(row['probability_status'], 'range')
        self.assertEqual(row['probability_low'], '0.40')
        self.assertEqual(row['probability_high'], '0.55')
        self.assertEqual(built['review']['settled_with_close'], 1)
        self.assertEqual(built['review']['nba_weeks_with_close'], 1)
        self.assertRegex(paper.block_key(odds.parse_time(start)), r'^\d{4}-W\d{2}$')

    def test_a_summary_that_would_go_live_is_refused(self):
        weekly = {
            'record': 'phase9_weekly_scorecard',
            'calibration': {'status': 'insufficient', 'games': 0, 'brier': None, 'log_loss': None, 'buckets': []},
            'settled': {'settled': 0},
            'review': {'settled_with_close': 0, 'nba_weeks_with_close': 0, 'live_eligible': True,
                       'review_floor_settled_picks_with_close': 200, 'review_floor_nba_weeks': 20,
                       'review_earned': False},
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = _history(Path(tmp), state=_state(), decisions='', gap=None, bet=None, weekly=weekly)
            with self.assertRaises(RuntimeError):
                summary.build_summary(root)

    def test_workflows_write_the_summary_before_publish(self):
        phase8 = (ROOT / '.github/workflows/nba-phase8-report.yml').read_text(encoding='utf-8')
        phase9_text = (ROOT / '.github/workflows/nba-phase9-monitor.yml').read_text(encoding='utf-8')
        for text in (phase8, phase9_text):
            call = text.index('python scripts/nba_paper_public_summary.py')
            publish = text.index('bash scripts/publish_git_changes.sh', call)
            self.assertLess(call, publish)
        self.assertIn('odds/nba/paper-reports/public-summary.json', phase9_text)


if __name__ == '__main__':
    unittest.main()
