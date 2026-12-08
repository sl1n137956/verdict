"""Phase 5 paper-check tests. Prices and scores here are fixtures, not real odds.

The frozen rule file is read and must not be rewritten. One block uses real
saved quotes to check that venue rows match the schedule game.
"""

import copy
import json
import math
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import pandas as pd

import build_nba_features as feat
import nba_calibration as cal
import nba_models as models
import nba_seed_elo as seeds


UTC = timezone.utc
ROOT = Path(__file__).resolve().parent.parent
RULE_PATH = ROOT / 'data' / 'nba' / 'paper' / 'rule.json'
FIXTURE = ROOT / 'data' / 'nba' / 'paper' / 'fixtures' / 'quotes_2026-12-05T1037.jsonl'


def at(year, month, day, hour=0, minute=0, second=0):
    return datetime(year, month, day, hour, minute, second, tzinfo=UTC)


def game(game_id, start, home, away, home_score=None, away_score=None, available=None):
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
        'result_available_utc': available,
        'result_available_source': 'test_fixture' if available is not None else None,
    }


def quote(capture, start, venue, side, run_id='run-1', **extra):
    row = {
        'capture_utc': capture.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'provider_timestamp': None,
        'scheduled_start_utc': start.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'game_id': 'g1',
        'venue': venue,
        'side': side,
        'game_side': side,
        'home': 'Home Team',
        'away': 'Away Team',
    }
    if run_id is not None:
        row['run_id'] = run_id
    row.update(extra)
    return row


def forecast(capture, model, probability, status='ok', run_id='run-1'):
    row = {
        'game_id': 'g1',
        'forecast_captured_utc': capture.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'model_name': model,
        'home_win_prob': format(Decimal(str(probability)), 'f'),
        'status': status,
    }
    if run_id is not None:
        row['run_id'] = run_id
    return row


def graded_ask(capture, start, side, price, size='1000', run_id='run-1'):
    return quote(
        capture, start, 'kalshi', side, run_id=run_id,
        best_ask=price, raw_price=price, ask_size=size,
        fee_schedule={'fee_type': 'quadratic_with_maker_fees', 'fee_multiplier': 1},
        ot_check='explicit',
        settlement={'ot_included': True, 'postponement': 'void and stake returned if postponed'},
    )


class RuleFrozen(unittest.TestCase):
    def test_committed_rule_is_the_two_point_buffer(self):
        raw = json.loads(RULE_PATH.read_text(encoding='utf-8'))
        self.assertEqual(raw['paper_rule_version'], 'nba_moneyline_paper_v4')
        self.assertEqual(raw['quote_source'], 'selected_snapshot_only')
        self.assertEqual(raw['snapshot_id_field'], 'run_id')
        self.assertNotIn('snapshot_run_gap_seconds', raw)
        self.assertEqual(raw['v1_scored_picks'], 0)
        self.assertEqual(raw['v2_scored_picks'], 0)
        self.assertEqual(raw['v3_scored_picks'], 0)
        self.assertEqual(raw['buffer'], '0.02')
        self.assertEqual(raw['stake_contracts'], '100')
        self.assertIs(raw['places_bet'], False)
        self.assertEqual(raw['decision_minutes_before_tip'], 60)
        loaded = cal.load_rule(RULE_PATH)
        self.assertEqual(loaded['buffer'], Decimal('0.02'))
        self.assertEqual(loaded['stake_contracts'], Decimal('100'))
        self.assertIn(Decimal('0'), loaded['blend_weights'])

    def test_changing_returns_does_not_change_the_rule(self):
        before = RULE_PATH.read_bytes()
        rule = cal.load_rule(RULE_PATH)
        start = at(2026, 12, 20, 0, 0)
        frozen = at(2026, 12, 5, 11, 29, 9)
        captured = start - timedelta(minutes=90)
        quotes = []
        for _copy in range(4):
            quotes.append(quote(
                captured, start, 'draftkings', 'home', raw_price=-150, implied_prob='0.60',
            ))
            quotes.append(quote(
                captured, start, 'draftkings', 'away', raw_price=130, implied_prob='0.43',
            ))
        forecasts = [forecast(captured, cal.PICK_ENGINE, '0.62')]
        versions = []
        buffers = []
        stakes = []
        for home_score, away_score in ((110, 90), (90, 110)):
            sample = game(
                'g1', start, 'det', 'bos', home_score, away_score,
                available=start + timedelta(hours=4),
            )
            report = cal.build_report([sample], quotes, forecasts, None, None, rule, frozen)
            versions.append(report['paper_rule_version'])
            buffers.append(report['buffer'])
            stakes.append(report['stake_contracts'])
            self.assertTrue(report['paper_rows'])
            for row in report['paper_rows']:
                self.assertEqual(row['paper_rule_version'], 'nba_moneyline_paper_v4')
                self.assertEqual(row['buffer'], '0.02')
                self.assertEqual(row['stake_contracts'], '100')
                self.assertIs(row['places_bet'], False)
        self.assertEqual(versions[0], versions[1])
        self.assertEqual(buffers[0], buffers[1])
        self.assertEqual(stakes[0], stakes[1])
        self.assertEqual(RULE_PATH.read_bytes(), before)
        self.assertEqual(cal.load_rule(RULE_PATH)['sha256'], rule['sha256'])


class NoVigMath(unittest.TestCase):
    def test_divides_each_side_by_the_sum(self):
        home, away = cal.no_vig('0.60', '0.50')
        self.assertEqual(home, Decimal('0.60') / Decimal('1.10'))
        self.assertEqual(away, Decimal('0.50') / Decimal('1.10'))
        self.assertEqual(home + away, Decimal('1'))

    def test_missing_side_is_not_filled_in(self):
        self.assertIsNone(cal.no_vig('0.60', None))
        self.assertIsNone(cal.no_vig('0', '0.40'))


class BookWalk(unittest.TestCase):
    def test_vwap_walks_cheapest_first(self):
        walk = cal.walk_asks([('0.50', '10'), ('0.40', '10'), ('0.70', '10')], Decimal('15'))
        self.assertTrue(walk['complete'])
        self.assertEqual(walk['filled'], Decimal('15'))
        self.assertEqual(walk['premium'], Decimal('10') * Decimal('0.40') + Decimal('5') * Decimal('0.50'))
        self.assertEqual(walk['vwap'], Decimal('6.5') / Decimal('15'))
        self.assertEqual(walk['levels_used'], [(Decimal('0.40'), Decimal('10')), (Decimal('0.50'), Decimal('5'))])

    def test_short_book_is_not_a_complete_fill(self):
        walk = cal.walk_asks([('0.40', '10')], Decimal('15'))
        self.assertFalse(walk['complete'])
        self.assertEqual(walk['shortfall'], Decimal('5'))

    def test_bad_levels_are_skipped(self):
        walk = cal.walk_asks([('0', '10'), ('1', '10'), ('0.40', '0'), ('0.25', '4')], Decimal('4'))
        self.assertTrue(walk['complete'])
        self.assertEqual(walk['vwap'], Decimal('0.25'))


class FeesAndBreakEven(unittest.TestCase):
    def test_kalshi_taker_fee_matches_the_published_table(self):
        # General table, July 7, 2026: one contract at 50 cents is a 2 cent fee.
        self.assertEqual(cal.kalshi_taker_fee(1, '0.50', 1), Decimal('0.02'))
        self.assertEqual(cal.kalshi_taker_fee(100, '0.50', 1), Decimal('1.75'))
        self.assertEqual(cal.kalshi_taker_fee(100, '0.01', 1), Decimal('0.07'))
        self.assertEqual(cal.kalshi_taker_fee(1, '0.20', 1), Decimal('0.02'))

    def test_polymarket_fee_matches_the_published_example(self):
        # 100 contracts at 10 cents, coefficient 0.0695, rounds to 63 cents.
        self.assertEqual(cal.polymarket_us_fee(100, '0.10', '0.0695'), Decimal('0.63'))
        self.assertEqual(cal.polymarket_us_fee(100, '0.50', '0.0695'), Decimal('1.74'))

    def test_break_even_uses_price_plus_fee(self):
        fee = cal.kalshi_taker_fee(100, '0.50', 1)
        break_even = cal.binary_break_even(100, Decimal('50'), fee)
        self.assertEqual(break_even, Decimal('51.75') / Decimal('100'))
        self.assertEqual(cal.expected_return(break_even, break_even), Decimal('0'))
        self.assertGreater(cal.expected_return(Decimal('0.60'), break_even), 0)

    def test_per_level_fee_is_not_the_fee_at_the_average_price(self):
        start = at(2026, 12, 20)
        capture = start - timedelta(hours=3)
        row = graded_ask(capture, start, 'home', '0.40', size='1000')
        row['ask_levels'] = [['0.40', '60'], ['0.50', '50']]
        row['best_ask'] = '0.40'
        grade = cal.grade_quote('kalshi', row, Decimal('100'))
        self.assertFalse(grade['ungraded'])
        fee_levels = (
            cal.kalshi_taker_fee(60, '0.40', 1) + cal.kalshi_taker_fee(40, '0.50', 1)
        )
        fee_at_average = cal.kalshi_taker_fee(100, '0.44', 1)
        self.assertNotEqual(fee_levels, fee_at_average)
        self.assertEqual(grade['fee'], fee_levels)
        premium = Decimal('60') * Decimal('0.40') + Decimal('40') * Decimal('0.50')
        self.assertEqual(grade['break_even'], (premium + fee_levels) / Decimal('100'))


class BandsAndScores(unittest.TestCase):
    def test_wilson_and_insufficient_flag(self):
        rule = cal.load_rule(RULE_PATH)
        low, high = cal.wilson_interval(30, 40, rule['wilson_z'])
        self.assertAlmostEqual(float(low), 0.598057409330299, places=9)
        self.assertAlmostEqual(float(high), 0.8581303210445048, places=9)
        self.assertGreaterEqual(low, 0)
        self.assertLessEqual(high, 1)
        short = cal.calibration_bands([(Decimal('0.55'), 1)] * 5, rule)
        self.assertTrue(all(band['insufficient_data'] for band in short))
        filled = cal.calibration_bands([(Decimal('0.55'), 1)] * 30, rule)
        enough = [band for band in filled if band['games'] >= 30]
        self.assertEqual(len(enough), 1)
        self.assertFalse(enough[0]['insufficient_data'])
        self.assertEqual(enough[0]['observed_rate'], Decimal('1'))
        self.assertEqual(enough[0]['average_forecast'], Decimal('0.55'))

    def test_brier_and_log_loss(self):
        labels = [1, 0]
        probabilities = [0.7, 0.4]
        brier = ((0.7 - 1) ** 2 + (0.4 - 0) ** 2) / 2
        log_loss = -((math.log(0.7) + math.log(0.6)) / 2)
        self.assertAlmostEqual(cal.comparison.brier(labels, probabilities), brier)
        self.assertAlmostEqual(cal.comparison.log_loss(labels, probabilities), log_loss)
        self.assertIsNone(cal.comparison.brier([], []))


class WalkForward(unittest.TestCase):
    def test_weight_is_frozen_before_the_next_block(self):
        weights = [Decimal(item) for item in ('0', '0.25', '0.5', '0.75', '1')]
        week1_done = at(2026, 1, 2, 18)
        week2_open = at(2026, 1, 10, 12)
        earlier_good_market = [
            {'label': 1, 'model': 0.1, 'market': 0.9, 'block': '2026-W01', 'game_id': 'a',
             'decision_time': at(2026, 1, 2, 12), 'result_available_utc': week1_done},
            {'label': 0, 'model': 0.9, 'market': 0.1, 'block': '2026-W01', 'game_id': 'b',
             'decision_time': at(2026, 1, 2, 12), 'result_available_utc': week1_done},
        ]
        later = {'label': 1, 'model': 0.8, 'market': 0.2, 'block': '2026-W02', 'game_id': 'c',
                 'decision_time': week2_open, 'result_available_utc': at(2026, 1, 10, 20)}
        first = cal.walk_forward_blend(earlier_good_market + [later], weights)
        flipped = cal.walk_forward_blend(
            earlier_good_market + [{**later, 'label': 0}], weights,
        )
        self.assertEqual(first['blocks_scored'][0]['weight'], Decimal('0'))
        self.assertEqual(flipped['blocks_scored'][0]['weight'], Decimal('0'))
        self.assertEqual(first['blocks_scored'][0]['trained_on_blocks'], ['2026-W01'])
        self.assertEqual(first['blocks_scored'][0]['trained_on_games'], ['a', 'b'])
        late_final = dict(earlier_good_market[0])
        late_final['result_available_utc'] = at(2026, 1, 11, 0)
        late_final['game_id'] = 'late'
        held = cal.walk_forward_blend([late_final, earlier_good_market[1], later], weights)
        self.assertNotIn('late', held['blocks_scored'][0]['trained_on_games'])
        self.assertFalse(first['model_added_value'])
        self.assertEqual(first['blend_log_loss'], first['market_log_loss'])

    def test_one_block_is_not_scored_as_later_evidence(self):
        weights = [Decimal('0'), Decimal('1')]
        result = cal.walk_forward_blend(
            [{'label': 1, 'model': 0.8, 'market': 0.2, 'block': '2026-W01'}], weights,
        )
        self.assertEqual(result['status'], 'no_later_block')
        self.assertFalse(result['model_added_value'])


class DecisionSnapshot(unittest.TestCase):
    def setUp(self):
        self.start = at(2026, 12, 20, 0, 0)
        self.early = self.start - timedelta(minutes=120)
        self.latest = self.start - timedelta(minutes=90)
        self.after = self.start - timedelta(minutes=20)

    def test_latest_eligible_snapshot_beats_an_earlier_one(self):
        quotes = [
            graded_ask(self.early, self.start, 'home', '0.40', run_id='run-old'),
            graded_ask(self.latest, self.start, 'home', '0.62', run_id='run-new'),
        ]
        forecasts = [
            forecast(self.early, cal.PICK_ENGINE, '0.51', run_id='run-old'),
            forecast(self.latest, cal.PICK_ENGINE, '0.70', run_id='run-new'),
        ]
        chosen = cal.select_decision(self.start, quotes, forecasts, 60)
        self.assertEqual(chosen['decision_time'], self.latest)
        self.assertEqual(chosen['quotes']['kalshi']['home']['best_ask'], '0.62')
        self.assertEqual(chosen['forecasts'][cal.PICK_ENGINE]['probability'], Decimal('0.70'))

    def test_quote_or_forecast_after_the_decision_changes_nothing(self):
        quotes = [graded_ask(self.latest, self.start, 'home', '0.40')]
        forecasts = [forecast(self.latest, cal.PICK_ENGINE, '0.61')]
        before = cal.select_decision(self.start, quotes, forecasts, 60)
        later_quote = graded_ask(self.after, self.start, 'home', '0.99')
        later_quote['provider_timestamp'] = self.early.strftime('%Y-%m-%dT%H:%M:%SZ')
        later_forecast = forecast(self.after, cal.PICK_ENGINE, '0.05')
        after = cal.select_decision(self.start, quotes + [later_quote], forecasts + [later_forecast], 60)
        self.assertEqual(before['decision_time'], after['decision_time'])
        self.assertEqual(after['quotes']['kalshi']['home']['best_ask'], '0.40')
        self.assertEqual(after['forecasts'][cal.PICK_ENGINE]['probability'], Decimal('0.61'))
        self.assertEqual(after['closing']['kalshi']['home']['best_ask'], '0.99')
        grade = cal.grade_quote('kalshi', after['quotes']['kalshi']['home'], Decimal('100'))
        closing_grade = cal.grade_quote('kalshi', after['closing']['kalshi']['home'], Decimal('100'))
        self.assertNotEqual(grade['break_even'], closing_grade['break_even'])
        self.assertEqual(grade['vwap'], Decimal('0.40'))

    def test_provider_timestamp_does_not_move_the_cutoff(self):
        early = graded_ask(self.latest, self.start, 'home', '0.40')
        early['provider_timestamp'] = self.after.strftime('%Y-%m-%dT%H:%M:%SZ')
        late = graded_ask(self.after, self.start, 'home', '0.90')
        late['provider_timestamp'] = self.early.strftime('%Y-%m-%dT%H:%M:%SZ')
        chosen = cal.select_decision(self.start, [early, late], [], 60)
        self.assertEqual(chosen['quotes']['kalshi']['home']['best_ask'], '0.40')
        self.assertEqual(chosen['closing']['kalshi']['home']['best_ask'], '0.90')

    def test_sixty_minutes_is_eligible_and_fifty_nine_is_not(self):
        on_cutoff = graded_ask(self.start - timedelta(minutes=60), self.start, 'home', '0.44')
        inside = graded_ask(self.start - timedelta(minutes=59), self.start, 'home', '0.80')
        chosen = cal.select_decision(self.start, [on_cutoff, inside], [], 60)
        self.assertEqual(chosen['decision_time'], self.start - timedelta(minutes=60))
        self.assertEqual(chosen['quotes']['kalshi']['home']['best_ask'], '0.44')

    def test_draftkings_sides_must_share_one_snapshot(self):
        start = self.start
        home_only_late = quote(self.latest, start, 'draftkings', 'home', run_id='run-new', raw_price=-150, implied_prob='0.60')
        away_early = quote(self.early, start, 'draftkings', 'away', run_id='run-old', raw_price=130, implied_prob='0.43')
        home_early = quote(self.early, start, 'draftkings', 'home', run_id='run-old', raw_price=-120, implied_prob='0.55')
        split = cal.select_decision(start, [home_only_late, away_early], [], 60)
        self.assertEqual(split['quotes']['draftkings'], {})
        both = cal.select_decision(start, [home_early, away_early, home_only_late], [], 60)
        self.assertEqual(both['quotes']['draftkings'], {})
        same_run = cal.select_decision(start, [home_early, away_early], [], 60)
        self.assertEqual(same_run['quotes']['draftkings']['home']['implied_prob'], '0.55')
        self.assertEqual(same_run['quotes']['draftkings']['away']['implied_prob'], '0.43')
        pair = cal.no_vig('0.55', '0.43')
        self.assertEqual(pair[0] + pair[1], Decimal('1'))

    def test_same_night_final_is_not_known_at_the_next_decision(self):
        # Sunday night into Monday morning. A tips first. Its final is posted
        # after B has already been decided. A is the previous ISO week, so a
        # blend that ignores result_available_utc would train on A.
        frozen = at(2026, 12, 5, 11, 29, 9)
        tip_a = at(2026, 12, 6, 23, 0)
        tip_b = at(2026, 12, 7, 2, 0)
        decision_a = tip_a - timedelta(hours=2)
        decision_b = tip_b - timedelta(hours=2)
        result_a = at(2026, 12, 7, 4, 0)
        result_b = at(2026, 12, 7, 6, 0)
        self.assertLess(tip_a, tip_b)
        self.assertLess(decision_b, result_a)
        self.assertNotEqual(cal.block_key(tip_a), cal.block_key(tip_b))
        games = [
            game('A', tip_a, 'atl', 'phi', 110, 100, result_a),
            game('B', tip_b, 'dal', 'sas', 108, 101, result_b),
        ]
        forecasts = [
            {**forecast(decision_a, cal.PICK_ENGINE, '0.55'), 'game_id': 'A'},
            {**forecast(decision_b, cal.PICK_ENGINE, '0.55'), 'game_id': 'B'},
        ]
        quotes = []
        for game_id, tip, decision, home, away in (
            ('A', tip_a, decision_a, 'atl', 'phi'),
            ('B', tip_b, decision_b, 'dal', 'sas'),
        ):
            row = graded_ask(decision, tip, 'home', '0.40', run_id='run-1')
            row['game_id'] = game_id
            row['home'] = home
            row['away'] = away
            quotes.append(row)
        rule = cal.load_rule(RULE_PATH)
        report = cal.build_report(games, quotes, forecasts, None, None, rule, frozen)
        home_b = next(row for row in report['paper_rows'] if row['game_id'] == 'B' and row['side'] == 'home')
        self.assertTrue(home_b['range_note'].startswith('0 earlier verified games'))
        known = cal.results_known_before(
            [
                {'game_id': 'A', 'result_available_utc': result_a, 'pick_probability': Decimal('0.55')},
                {'game_id': 'B', 'result_available_utc': result_b, 'pick_probability': Decimal('0.55')},
            ],
            decision_b,
        )
        self.assertEqual([row['game_id'] for row in known], [])

        weights = rule['blend_weights']
        blend_rows = [
            {
                'label': 1, 'model': 0.55, 'market': 0.50, 'block': cal.block_key(tip_a),
                'game_id': 'A', 'decision_time': decision_a, 'result_available_utc': result_a,
            },
            {
                'label': 1, 'model': 0.55, 'market': 0.50, 'block': cal.block_key(tip_b),
                'game_id': 'B', 'decision_time': decision_b, 'result_available_utc': result_b,
            },
        ]
        blend = cal.walk_forward_blend(blend_rows, weights)
        self.assertEqual(blend['blocks_scored'][0]['block'], cal.block_key(tip_b))
        self.assertNotIn('A', blend['blocks_scored'][0]['trained_on_games'])
        self.assertIsNone(blend['blocks_scored'][0]['weight'])

        early_final = at(2026, 12, 6, 23, 30)
        self.assertLess(early_final, decision_b)
        available = dict(blend_rows[0])
        available['result_available_utc'] = early_final
        trained = cal.walk_forward_blend([available, blend_rows[1]], weights)
        self.assertEqual(trained['blocks_scored'][0]['trained_on_games'], ['A'])

    def test_stale_ask_from_an_earlier_snapshot_is_not_used(self):
        stale = graded_ask(self.early, self.start, 'home', '0.33', run_id='run-old')
        fresh_forecast = forecast(self.latest, cal.PICK_ENGINE, '0.62', run_id='run-new')
        # A later forecast id is not a snapshot. It does not drop the quote run.
        chosen = cal.select_decision(self.start, [stale], [fresh_forecast], 60)
        self.assertEqual(chosen['snapshot_run_id'], 'run-old')
        self.assertEqual(chosen['decision_time'], self.early)
        self.assertEqual(chosen['quotes']['kalshi']['home']['best_ask'], '0.33')
        self.assertNotIn(cal.PICK_ENGINE, chosen['forecasts'])
        same_run = graded_ask(self.latest - timedelta(seconds=5), self.start, 'home', '0.41', run_id='run-new')
        kept = cal.select_decision(self.start, [stale, same_run], [fresh_forecast], 60)
        self.assertEqual(kept['snapshot_run_id'], 'run-new')
        self.assertEqual(kept['quotes']['kalshi']['home']['best_ask'], '0.41')
        self.assertNotEqual(kept['quotes']['kalshi']['home']['best_ask'], '0.33')
        self.assertEqual(kept['forecasts'][cal.PICK_ENGINE]['probability'], Decimal('0.62'))

    def test_forecast_one_second_later_does_not_replace_the_quote_run(self):
        # Real stored formats from one collector run: quotes 48010528630.1,
        # forecast 48010528630 a second later. The bare id is not rewritten.
        quote_at = self.latest
        forecast_at = quote_at + timedelta(seconds=1)
        quotes = [
            quote(
                quote_at, self.start, 'draftkings', 'home', run_id='48010528630.1',
                raw_price=-150, implied_prob='0.60',
            ),
            quote(
                quote_at, self.start, 'draftkings', 'away', run_id='48010528630.1',
                raw_price=130, implied_prob='0.43',
            ),
            graded_ask(quote_at, self.start, 'home', '0.55', run_id='48010528630.1'),
            quote(
                quote_at, self.start, 'polymarket_us', 'home', run_id='48010528630.1',
                best_ask='0.52', raw_price='0.52',
            ),
        ]
        bare = forecast(forecast_at, cal.PICK_ENGINE, '0.61', run_id='48010528630')
        chosen = cal.select_decision(self.start, quotes, [bare], 60)
        self.assertEqual(chosen['snapshot_run_id'], '48010528630.1')
        self.assertEqual(chosen['decision_time'], quote_at)
        self.assertEqual(chosen['quotes']['draftkings']['home']['implied_prob'], '0.60')
        self.assertEqual(chosen['quotes']['draftkings']['away']['implied_prob'], '0.43')
        self.assertEqual(chosen['quotes']['kalshi']['home']['best_ask'], '0.55')
        self.assertEqual(chosen['quotes']['polymarket_us']['home']['best_ask'], '0.52')
        self.assertNotIn(cal.PICK_ENGINE, chosen['forecasts'])
        self.assertEqual(cal.normalized_run_id(bare), '48010528630')
        self.assertNotEqual(cal.normalized_run_id(bare), '48010528630.1')

        matched = forecast(forecast_at, cal.PICK_ENGINE, '0.61', run_id='48010528630.1')
        joined = cal.select_decision(self.start, quotes, [matched], 60)
        self.assertEqual(joined['snapshot_run_id'], '48010528630.1')
        self.assertEqual(joined['quotes']['kalshi']['home']['best_ask'], '0.55')
        self.assertIn('home', joined['quotes']['draftkings'])
        self.assertIn('home', joined['quotes']['polymarket_us'])
        self.assertEqual(joined['forecasts'][cal.PICK_ENGINE]['probability'], Decimal('0.61'))
        self.assertEqual(joined['decision_time'], forecast_at)

    def test_a_newer_run_within_60_seconds_does_not_borrow_the_older_venue(self):
        older_at = self.latest - timedelta(seconds=30)
        older = graded_ask(older_at, self.start, 'home', '0.22', run_id='47514430570')
        newer_home = quote(
            self.latest, self.start, 'draftkings', 'home', run_id='47515416041',
            raw_price=-150, implied_prob='0.60',
        )
        newer_away = quote(
            self.latest, self.start, 'draftkings', 'away', run_id='47515416041',
            raw_price=130, implied_prob='0.45',
        )
        chosen = cal.select_decision(self.start, [older, newer_home, newer_away], [], 60)
        self.assertEqual(chosen['snapshot_run_id'], '47515416041')
        self.assertEqual(chosen['quotes']['kalshi'], {})
        self.assertEqual(chosen['quotes']['draftkings']['home']['implied_prob'], '0.60')
        self.assertNotEqual(chosen['quotes']['kalshi'].get('home', {}).get('best_ask'), '0.22')

    def test_a_quote_with_no_run_id_is_ungradable(self):
        bare = graded_ask(self.latest, self.start, 'home', '0.40', run_id=None)
        bare['home'] = 'det'
        bare['away'] = 'bos'
        self.assertNotIn('run_id', bare)
        chosen = cal.select_decision(self.start, [bare], [], 60)
        self.assertIsNone(chosen['snapshot_run_id'])
        self.assertEqual(chosen['quotes']['kalshi'], {})
        self.assertEqual(chosen['missing_run_id'][('kalshi', 'home')], 1)
        rule = cal.load_rule(RULE_PATH)
        sample = game('g1', self.start, 'det', 'bos')
        report = cal.build_report(
            [sample], [bare], [], None, None, rule, at(2026, 12, 5, 11, 29, 9),
        )
        row = next(item for item in report['paper_rows'] if item['venue'] == 'kalshi' and item['side'] == 'home')
        self.assertIn('missing_run_id', row['ungradable_reasons'])
        self.assertIn('run_id is missing', row['details'])
        self.assertEqual(report['quotes_missing_run_id'], 1)
        self.assertEqual(report['quotes_with_run_id'], 0)
        self.assertEqual(report['missing_run_id_by_venue']['kalshi']['missing_rows'], 1)
        self.assertEqual(report['missing_run_id_by_venue']['kalshi']['decision_games'], 1)
        self.assertEqual(report['missing_run_id_by_venue']['draftkings']['missing_rows'], 0)

    def test_repeated_snapshots_do_not_add_games(self):
        rule = cal.load_rule(RULE_PATH)
        frozen = at(2026, 12, 5, 11, 29, 9)
        start = self.start
        captured = self.latest
        one = []
        for _copy in range(6):
            one.append(quote(captured, start, 'draftkings', 'home', raw_price=-110, implied_prob='0.524'))
            one.append(quote(captured, start, 'draftkings', 'away', raw_price=-110, implied_prob='0.524'))
        forecasts = []
        for _copy in range(6):
            forecasts.append(forecast(captured, cal.PICK_ENGINE, '0.57'))
            forecasts.append(forecast(captured, seeds.PRIMARY_VARIANT, '0.54'))
        sample = game('g1', start, 'det', 'bos', 100, 90, available=start + timedelta(hours=3))
        report = cal.build_report([sample], one, forecasts, None, None, rule, frozen)
        self.assertEqual(report['games_considered'], 1)
        self.assertEqual(report['novig_games'], 1)
        self.assertEqual(len(report['paper_rows']), 6)
        self.assertEqual(len({row['game_id'] for row in report['paper_rows']}), 1)


class PaperDecisions(unittest.TestCase):
    def test_candidate_only_when_the_low_end_clears_the_buffer(self):
        rule = cal.load_rule(RULE_PATH)
        start = at(2026, 12, 20)
        capture = start - timedelta(hours=2)
        sample = game('g1', start, 'det', 'bos')
        row = graded_ask(capture, start, 'home', '0.40')
        # Two ask levels. The stake walks both. These prices are synthetic.
        row['ask_levels'] = [['0.40', '60'], ['0.50', '50']]
        selection = cal.select_decision(start, [row], [], 60)
        grade = cal.grade_quote('kalshi', selection['quotes']['kalshi']['home'], rule['stake_contracts'])
        break_even = grade['break_even']
        self.assertIsNotNone(break_even)
        clear = break_even + rule['buffer']
        candidate = cal._paper_row(
            rule, sample, 'slate', selection['decision_time'], 'kalshi', 'home', grade, selection,
            clear, clear + Decimal('0.05'), True, None,
        )
        short = cal._paper_row(
            rule, sample, 'slate', selection['decision_time'], 'kalshi', 'home', grade, selection,
            clear - Decimal('0.001'), clear + Decimal('0.05'), True, None,
        )
        overlap = cal._paper_row(
            rule, sample, 'slate', selection['decision_time'], 'kalshi', 'home', grade, selection,
            break_even - Decimal('0.03'), break_even + Decimal('0.03'), True, None,
        )
        self.assertEqual(candidate['action'], 'candidate')
        self.assertEqual(candidate['paper_rule_version'], 'nba_moneyline_paper_v4')
        self.assertEqual(candidate['buffer'], '0.02')
        self.assertEqual(candidate['stake_contracts'], '100')
        self.assertEqual(
            Decimal(candidate['probability_low']) - Decimal(candidate['break_even']),
            Decimal('0.02'),
        )
        self.assertEqual(Decimal(candidate['vwap']), Decimal('0.44'))
        self.assertEqual(short['action'], 'pass')
        self.assertIn('failed_edge_check', short['reasons'])
        self.assertIn('the low end does not clear break-even by the buffer', short['details'])
        self.assertIn('the probability range overlaps break-even', overlap['details'])
        self.assertIsNotNone(candidate['expected_return_low'])
        self.assertGreater(Decimal(candidate['expected_return_low']), 0)

    def test_missing_range_fees_depth_and_settlement_are_passes(self):
        rule = cal.load_rule(RULE_PATH)
        start = at(2026, 12, 20)
        capture = start - timedelta(hours=2)
        sample = game('g1', start, 'det', 'bos')
        empty = cal.select_decision(start, [], [], 60)
        no_quote = cal.grade_quote('kalshi', None, rule['stake_contracts'])
        passed = cal._paper_row(
            rule, sample, None, None, 'kalshi', 'home', no_quote, empty,
            None, None, False, 'no earlier games',
        )
        self.assertIn('no_eligible_quote', passed['reasons'])
        self.assertIn('model_range_insufficient', passed['reasons'])
        self.assertEqual(passed['action'], 'pass')

        thin = graded_ask(capture, start, 'home', '0.40', size='10')
        self.assertNotIn('ask_levels', thin)
        thin_grade = cal.grade_quote('kalshi', thin, rule['stake_contracts'])
        thin_row = cal._paper_row(
            rule, sample, 'slate', capture, 'kalshi', 'home', thin_grade, empty,
            None, None, False, 'no earlier games',
        )
        self.assertIn('missing_or_insufficient_depth', thin_row['ungradable_reasons'])
        self.assertIn('ungradable_price', thin_row['reasons'])
        self.assertTrue(any('ask_levels is missing' in detail for detail in thin_row['details']))
        self.assertEqual(thin_row['action'], 'pass')

        unknown_fee = graded_ask(capture, start, 'home', '0.40')
        unknown_fee['venue'] = 'polymarket_us'
        unknown_fee['fee_schedule'] = {'fee_coefficient': 0.11}
        fee_grade = cal.grade_quote('polymarket_us', unknown_fee, rule['stake_contracts'])
        self.assertIn('missing_or_unknown_fees', fee_grade['ungradable_reasons'])

        series_only = graded_ask(capture, start, 'home', '0.40')
        series_only['ot_check'] = 'series'
        series_only['settlement'] = {}
        settlement = cal.grade_quote('kalshi', series_only, rule['stake_contracts'])
        self.assertIn('unknown_or_mismatched_settlement', settlement['ungradable_reasons'])
        self.assertIsNone(settlement['break_even'])

    def test_small_sample_does_not_learn_a_correction(self):
        rule = cal.load_rule(RULE_PATH)
        earlier = [(Decimal('0.70'), 1)] * 10
        adjusted, applied = cal.learn_correction(Decimal('0.70'), earlier, rule)
        self.assertFalse(applied)
        self.assertEqual(adjusted, Decimal('0.70'))
        loose = copy.deepcopy(rule)
        loose['min_games_to_learn_a_correction'] = 4
        loose['min_band_games'] = 4
        train = [(Decimal('0.70'), 1), (Decimal('0.70'), 1), (Decimal('0.70'), 0), (Decimal('0.70'), 0)]
        adjusted, applied = cal.learn_correction(Decimal('0.70'), train, loose)
        self.assertTrue(applied)
        self.assertEqual(adjusted, Decimal('0.5'))
        # A later result is not part of `train`, so it cannot move the correction.
        adjusted_again, applied_again = cal.learn_correction(Decimal('0.70'), train, loose)
        self.assertEqual(adjusted_again, adjusted)
        self.assertTrue(applied_again)
        with_later = train + [(Decimal('0.70'), 1)]
        moved, _applied = cal.learn_correction(Decimal('0.70'), with_later, loose)
        self.assertNotEqual(moved, adjusted)


class RealSavedQuotes(unittest.TestCase):
    def test_venue_rows_match_the_schedule_game(self):
        games = feat.load_games(ROOT / 'data' / 'nba' / 'games.csv')
        by_id = {row['game_id']: row for row in games}
        by_pair = {}
        for row in games:
            by_pair.setdefault((row['home'], row['away']), []).append(row)
        raws = [json.loads(line) for line in FIXTURE.read_text(encoding='utf-8').splitlines() if line.strip()]
        self.assertEqual(len(raws), 12)
        expected = {
            'nba:bostonceltics-detroitpistons:2026-12-06': 'espn:nba:401909452',
            'nba:memphisgrizzlies-portlandtrailblazers:2026-12-06': 'espn:nba:401909453',
        }
        seen = {}
        for raw in raws:
            self.assertIn(raw['venue'], ('draftkings', 'kalshi', 'polymarket_us'))
            self.assertNotIn('ask_levels', raw)
            self.assertNotIn('levels', raw)
            matched, reason = cal.match_to_game(raw, by_id, by_pair)
            self.assertIsNone(reason)
            self.assertEqual(matched['game_id'], expected[raw['game_id']])
            self.assertEqual(
                {matched['home'], matched['away']},
                {feat._team_name(raw['home']), feat._team_name(raw['away'])},
            )
            side = feat._oriented_side(raw, matched)
            self.assertEqual(side, raw['side'])
            seen.setdefault(matched['game_id'], set()).add((raw['venue'], raw['side']))
        self.assertEqual(set(seen), {'espn:nba:401909452', 'espn:nba:401909453'})
        for sides in seen.values():
            self.assertEqual(len(sides), 6)

    def test_real_rows_stay_ungraded_where_the_saved_fields_are_short(self):
        rule = cal.load_rule(RULE_PATH)
        raws = [json.loads(line) for line in FIXTURE.read_text(encoding='utf-8').splitlines() if line.strip()]
        inventory = cal.field_inventory(raws)
        for venue in cal.VENUES:
            self.assertEqual(inventory[venue]['depth_fields_present'], [])
            self.assertGreater(inventory[venue]['rows'], 0)
        self.assertEqual(inventory['kalshi']['fee_type'].get('quadratic_with_maker_fees'), 4)
        self.assertEqual(inventory['kalshi']['ot_check'].get('series'), 4)
        self.assertEqual(inventory['polymarket_us']['fee_coefficient'].get('0.11'), 4)
        self.assertEqual(inventory['polymarket_us']['ot_check'].get('explicit'), 4)
        self.assertEqual(inventory['polymarket_us']['coefficient_applies'], 0)
        sample = next(row for row in raws if row['venue'] == 'kalshi' and row['side'] == 'home')
        kalshi = cal.grade_quote('kalshi', sample, rule['stake_contracts'])
        self.assertIn('unknown_or_mismatched_settlement', kalshi['ungradable_reasons'])
        self.assertNotIn('missing_or_unknown_fees', kalshi['ungradable_reasons'])
        self.assertNotIn('missing_or_insufficient_depth', kalshi['ungradable_reasons'])
        polymarket = next(row for row in raws if row['venue'] == 'polymarket_us')
        us = cal.grade_quote('polymarket_us', polymarket, rule['stake_contracts'])
        self.assertIn('missing_or_unknown_fees', us['ungradable_reasons'])
        self.assertIn('unknown_or_mismatched_settlement', us['ungradable_reasons'])
        draftkings = next(row for row in raws if row['venue'] == 'draftkings')
        book = cal.grade_quote('draftkings', draftkings, rule['stake_contracts'])
        self.assertIn('missing_or_insufficient_depth', book['ungradable_reasons'])
        self.assertIn('unknown_or_mismatched_settlement', book['ungradable_reasons'])
        self.assertNotIn('missing_or_unknown_fees', book['ungradable_reasons'])
        international = dict(sample)
        international['venue'] = 'polymarket'
        report = cal.build_report([], [international], [], None, None, rule, at(2026, 12, 5))
        self.assertEqual(report['ignored_international'], 1)
        self.assertEqual(report['paper_rows'], [])


class LogisticCutoff(unittest.TestCase):
    def test_a_feature_row_after_the_decision_is_not_used(self):
        _manifest, logistic = cal.load_logistic(ROOT / 'data' / 'nba' / 'models')
        start = at(2026, 12, 20)
        decision = start - timedelta(minutes=90)
        early = {name: float('nan') for name in models.FEATURES}
        early.update({
            'game_id': 'g1', 'row_kind': 'schedule', 'dataset': feat.VERIFIED,
            'timing_basis': feat.OBSERVED, 'assumed_lag_hours': float('nan'),
            'starts_at_utc': start.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'cutoff_at_utc': decision.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'elo_diff': 40, 'neutral': 0,
            'home_form_games': 0, 'away_form_games': 0,
            'home_sos_games': 0, 'away_sos_games': 0,
            'home_rest_games': 0, 'away_rest_games': 0,
        })
        late = dict(early)
        late['cutoff_at_utc'] = (start - timedelta(minutes=30)).strftime('%Y-%m-%dT%H:%M:%SZ')
        late['elo_diff'] = -400
        frame = pd.DataFrame([early, late])
        sample = game('g1', start, 'det', 'bos')
        used = cal._logistic_at(frame, logistic, sample, decision, 60)
        early_only = cal._logistic_at(pd.DataFrame([early]), logistic, sample, decision, 60)
        self.assertEqual(used, early_only)
        self.assertIsNotNone(used)


if __name__ == '__main__':
    unittest.main()
