"""Phase 6 paper-backtest tests. Scores and prices here are fixtures, not real results.

The frozen backtest rule is read and must not be rewritten.
"""

import copy
import json
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import nba_backtest as backtest
import nba_calibration as paper


UTC = timezone.utc
ROOT = Path(__file__).resolve().parent.parent
RULE_PATH = ROOT / 'data' / 'nba' / 'backtest' / 'rule.json'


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


def stamp(moment):
    return moment.strftime('%Y-%m-%dT%H:%M:%SZ')


def kalshi(moment, start, side, price='0.40', size='1000', game_id='g1'):
    return {
        'capture_utc': stamp(moment),
        'scheduled_start_utc': stamp(start),
        'game_id': game_id,
        'venue': 'kalshi',
        'side': side,
        'home': 'det',
        'away': 'bos',
        'best_ask': price,
        'raw_price': price,
        'ask_size': size,
        'fee_schedule': {'fee_type': 'quadratic_with_maker_fees', 'fee_multiplier': 1},
        'ot_check': 'explicit',
        'settlement': {'ot_included': True, 'postponement': 'void if the game is postponed'},
    }


def forecast(moment, game_id, probability, model=paper.PICK_ENGINE):
    return {
        'game_id': game_id,
        'model_name': model,
        'forecast_captured_utc': stamp(moment),
        'home_win_prob': str(probability),
        'status': 'ok',
        'home_team': 'det',
        'away_team': 'bos',
    }


def dk(moment, start, side, implied, game_id='g1'):
    return {
        'capture_utc': stamp(moment),
        'scheduled_start_utc': stamp(start),
        'game_id': game_id,
        'venue': 'draftkings',
        'side': side,
        'home': 'det',
        'away': 'bos',
        'implied_prob': implied,
        'raw_price': -110,
        'ot_check': 'explicit',
        'settlement': {'ot_included': True, 'postponement': 'void if the game is postponed'},
    }


def loose_rule():
    rule = copy.deepcopy(backtest.load_rule(RULE_PATH))
    rule['min_band_games'] = 5
    # The committed rule starts at the seed freeze. Tests use an earlier clock
    # so fixture games are inside the forward window. The file is not changed.
    rule['effective'] = at(2025, 1, 1)
    return rule


class RuleFrozen(unittest.TestCase):
    def test_file_is_version_v1_and_returns_do_not_change_it(self):
        before = RULE_PATH.read_bytes()
        raw = json.loads(before)
        self.assertEqual(raw['backtest_rule_version'], 'nba_moneyline_backtest_v1')
        self.assertEqual(raw['buffer'], '0.02')
        self.assertEqual(raw['stake_contracts'], '100')
        self.assertEqual(raw['close_window_minutes_before_tip'], 30)
        self.assertEqual(raw['flat_unit'], '1')
        self.assertIs(raw['places_bet'], False)
        self.assertIs(raw['live_recommendation'], False)
        rule = backtest.load_rule(RULE_PATH)
        start = at(2026, 3, 2, 0)
        sample = game('g1', start, 110, 100, available=start + timedelta(hours=4))
        backtest.build_ledger(
            [sample],
            [kalshi(start - timedelta(hours=2), start, 'home', game_id='g1')],
            [forecast(start - timedelta(hours=2), 'g1', '0.80')],
            None, None, rule,
        )
        sample['home_score'], sample['away_score'] = 90, 100
        backtest.build_ledger(
            [sample],
            [kalshi(start - timedelta(hours=2), start, 'home', game_id='g1')],
            [forecast(start - timedelta(hours=2), 'g1', '0.20')],
            None, None, rule,
        )
        self.assertEqual(RULE_PATH.read_bytes(), before)


class SettlementAndPrices(unittest.TestCase):
    def test_win_loss_push_and_void(self):
        be = Decimal('0.40')
        win = backtest.settle('home', game('g', at(2026, 3, 2), 110, 100), be)
        loss = backtest.settle('home', game('g', at(2026, 3, 2), 90, 100), be)
        push = backtest.settle('home', game('g', at(2026, 3, 2), 100, 100), be)
        voided = game('g', at(2026, 3, 2), settlement_status='postponed')
        void = backtest.settle('home', voided, be)
        self.assertEqual(win['result'], 'win')
        self.assertEqual(win['net_per_unit'], Decimal('1.5'))
        self.assertEqual(loss['result'], 'loss')
        self.assertEqual(loss['net_per_unit'], Decimal('-1'))
        self.assertEqual(push['result'], 'push')
        self.assertEqual(push['net_per_unit'], Decimal('0'))
        self.assertTrue(push['stake_returned'])
        self.assertEqual(void['result'], 'void')
        self.assertEqual(void['net_per_unit'], Decimal('0'))
        self.assertEqual(void['exception'], 'postponed')

    def test_fee_is_inside_the_break_even(self):
        fee = paper.kalshi_taker_fee(100, '0.40', 1)
        premium = Decimal('40')
        break_even = (premium + fee) / Decimal('100')
        profit, loss = backtest.unit_terms(break_even)
        self.assertEqual(profit, (Decimal(1) / break_even) - Decimal(1))
        self.assertEqual(loss, Decimal(1))
        self.assertLess(profit, backtest.unit_terms(Decimal('0.40'))[0])

    def test_closing_value_formula(self):
        value, reason = backtest.closing_value('0.60', '0.40', '1.5', '1')
        self.assertIsNone(reason)
        self.assertEqual(value, Decimal('0.5'))
        skipped, why = backtest.closing_value('0.70', '0.20', '1', '1')
        self.assertIsNone(skipped)
        self.assertIn('two-outcome', why)

    def test_draftkings_limit_unknown_is_not_an_accepted_stake(self):
        value, status = backtest.draftkings_limit({'ask_size': None, 'raw_price': -150})
        self.assertIsNone(value)
        self.assertEqual(status, 'unknown')
        recorded, recorded_status = backtest.draftkings_limit({'ask_size': '250'})
        self.assertEqual(recorded_status, 'recorded')
        self.assertEqual(recorded, '250')


class LedgerRules(unittest.TestCase):
    def _train(self, n=5):
        games = []
        quotes = []
        forecasts = []
        for index in range(n):
            start = at(2026, 1, 5, 0) + timedelta(days=7 * index)
            game_id = f't{index}'
            games.append(game(game_id, start, 110, 100, available=start + timedelta(hours=5)))
            captured = start - timedelta(hours=3)
            quotes.append(kalshi(captured, start, 'home', game_id=game_id))
            forecasts.append(forecast(captured, game_id, '0.80'))
        return games, quotes, forecasts

    def test_one_pick_and_missing_close_still_counts_in_return(self):
        rule = loose_rule()
        games, quotes, forecasts = self._train()
        start = at(2026, 3, 2, 0)
        games.append(game('pick', start, 120, 100, available=start + timedelta(hours=4)))
        captured = start - timedelta(hours=3)
        quotes.append(kalshi(captured, start, 'home', game_id='pick'))
        quotes.append(kalshi(captured, start, 'away', price='0.70', game_id='pick'))
        forecasts.append(forecast(captured, 'pick', '0.80'))
        # A better price after the decision must not be the entry.
        quotes.append(kalshi(start - timedelta(minutes=20), start, 'home', price='0.20', game_id='pick'))
        built = backtest.build_ledger(games, quotes, forecasts, None, None, rule)
        picks = [row for row in built['ledger'] if row['game_id'] == 'pick']
        self.assertEqual(len(picks), 1)
        pick = picks[0]
        self.assertEqual(pick['action'], 'pick')
        self.assertEqual(pick['execution'], 'simulated')
        self.assertEqual(pick['side'], 'home')
        self.assertEqual(pick['venue'], 'kalshi')
        self.assertEqual(pick['backtest_rule_version'], 'nba_moneyline_backtest_v1')
        self.assertEqual(pick['buffer'], '0.02')
        self.assertEqual(pick['stake_contracts'], '100')
        self.assertEqual(pick['result'], 'win')
        self.assertIsNone(pick['clv_per_unit'])
        self.assertEqual(pick['clv_reason'], 'close_missing')
        table = backtest.roi_table(built['ledger'])
        self.assertGreater(table['picks'], 0)
        self.assertEqual(table['net_units'], sum(row['net_per_unit'] for row in built['ledger'] if row['result'] == 'win'))

    def test_missing_quote_does_not_invent_a_pick(self):
        rule = loose_rule()
        games, quotes, forecasts = self._train()
        start = at(2026, 3, 2, 0)
        games.append(game('empty', start, 110, 90, available=start + timedelta(hours=4)))
        forecasts.append(forecast(start - timedelta(hours=3), 'empty', '0.80'))
        built = backtest.build_ledger(games, quotes, forecasts, None, None, rule)
        row = next(item for item in built['ledger'] if item['game_id'] == 'empty')
        self.assertEqual(row['action'], 'pass')
        self.assertIn('no_eligible_quote', row['reasons'])
        self.assertEqual(row['execution'], 'not_executed')

    def test_venue_is_chosen_before_tip_and_only_one_side(self):
        rule = loose_rule()
        low = Decimal('0.70')
        high = Decimal('0.90')
        ranges = {'home': (low, high, True), 'away': (low, high, True)}
        home = {
            'venue': 'kalshi', 'side': 'home', 'ot': 'ot_included', 'limit_status': 'not_applicable',
            'grade': {'has_quote': True, 'ungraded': False, 'break_even': Decimal('0.50'), 'fee': Decimal('1'), 'vwap': Decimal('0.48'), 'available_size': Decimal('1000')},
        }
        away = {
            'venue': 'polymarket_us', 'side': 'away', 'ot': 'ot_included', 'limit_status': 'not_applicable',
            'grade': {'has_quote': True, 'ungraded': False, 'break_even': Decimal('0.45'), 'fee': Decimal('1'), 'vwap': Decimal('0.44'), 'available_size': Decimal('1000')},
        }
        worse_home = {
            'venue': 'polymarket_us', 'side': 'home', 'ot': 'ot_included', 'limit_status': 'not_applicable',
            'grade': {'has_quote': True, 'ungraded': False, 'break_even': Decimal('0.62'), 'fee': Decimal('1'), 'vwap': Decimal('0.60'), 'available_size': Decimal('1000')},
        }
        chosen = backtest.choose_pick([home, away, worse_home], ranges, rule)
        self.assertEqual(chosen['row']['side'], 'away')
        self.assertEqual(chosen['row']['venue'], 'polymarket_us')
        unknown = {
            'venue': 'draftkings', 'side': 'away', 'ot': 'ot_included', 'limit_status': 'unknown',
            'grade': {'has_quote': True, 'ungraded': True, 'break_even': None, 'fee': None, 'vwap': None, 'available_size': None},
        }
        still = backtest.choose_pick([home, unknown], {'home': (low, high, True), 'away': (None, None, False)}, rule)
        self.assertEqual(still['row']['venue'], 'kalshi')

    def test_a_later_result_does_not_train_the_open_week(self):
        rule = loose_rule()
        rule['min_band_games'] = 1
        early_start = at(2026, 1, 5, 0)
        late_available = at(2026, 1, 14, 12)
        early = game('early', early_start, 110, 100, available=late_available)
        start = at(2026, 1, 12, 0)
        nxt = game('next', start, 110, 100, available=start + timedelta(hours=6))
        captured = start - timedelta(hours=3)
        built = backtest.build_ledger(
            [early, nxt],
            [
                kalshi(early_start - timedelta(hours=3), early_start, 'home', game_id='early'),
                kalshi(captured, start, 'home', game_id='next'),
            ],
            [
                forecast(early_start - timedelta(hours=3), 'early', '0.80'),
                forecast(captured, 'next', '0.80'),
            ],
            None, None, rule,
        )
        row = next(item for item in built['ledger'] if item['game_id'] == 'next')
        self.assertIn('model_range_insufficient', row['reasons'])
        self.assertEqual(row['action'], 'pass')
        early['result_available_utc'] = early_start + timedelta(hours=4)
        built_ok = backtest.build_ledger(
            [early, nxt],
            [
                kalshi(early_start - timedelta(hours=3), early_start, 'home', game_id='early'),
                kalshi(captured, start, 'home', game_id='next'),
            ],
            [
                forecast(early_start - timedelta(hours=3), 'early', '0.80'),
                forecast(captured, 'next', '0.80'),
            ],
            None, None, rule,
        )
        ready = next(item for item in built_ok['ledger'] if item['game_id'] == 'next')
        self.assertNotIn('model_range_insufficient', ready['reasons'])
        self.assertIn('failed_edge_check', ready['reasons'])

    def test_same_week_result_does_not_update_the_freeze(self):
        rule = loose_rule()
        rule['min_band_games'] = 1
        first = at(2026, 1, 5, 18)
        second = at(2026, 1, 6, 18)
        games = [
            game('a', first, 110, 100, available=first + timedelta(hours=3)),
            game('b', second, 110, 100, available=second + timedelta(hours=3)),
        ]
        quotes = [
            kalshi(first - timedelta(hours=2), first, 'home', game_id='a'),
            kalshi(second - timedelta(hours=2), second, 'home', game_id='b'),
        ]
        forecasts = [
            forecast(first - timedelta(hours=2), 'a', '0.80'),
            forecast(second - timedelta(hours=2), 'b', '0.80'),
        ]
        built = backtest.build_ledger(games, quotes, forecasts, None, None, rule)
        later = next(item for item in built['ledger'] if item['game_id'] == 'b')
        self.assertIsNone(later['probability_low'])
        self.assertEqual(later['action'], 'pass')

    def test_close_is_used_for_closing_value_and_not_as_the_entry(self):
        rule = loose_rule()
        games, quotes, forecasts = self._train()
        start = at(2026, 3, 2, 0)
        games.append(game('pick', start, 100, 110, available=start + timedelta(hours=4)))
        captured = start - timedelta(hours=3)
        quotes.append(kalshi(captured, start, 'home', price='0.40', game_id='pick'))
        close_at = start - timedelta(minutes=20)
        quotes.append(dk(close_at, start, 'home', '0.62', game_id='pick'))
        quotes.append(dk(close_at, start, 'away', '0.38', game_id='pick'))
        forecasts.append(forecast(captured, 'pick', '0.80'))
        built = backtest.build_ledger(games, quotes, forecasts, None, None, rule)
        pick = next(item for item in built['ledger'] if item['game_id'] == 'pick')
        self.assertEqual(pick['action'], 'pick')
        self.assertEqual(pick['result'], 'loss')
        self.assertEqual(pick['net_per_unit'], Decimal('-1'))
        self.assertNotEqual(Decimal(pick['break_even']), Decimal('0.62'))
        profit, loss = backtest.unit_terms(Decimal(pick['break_even']))
        expected, _reason = backtest.closing_value(Decimal('0.62'), Decimal('0.38'), profit, loss)
        self.assertEqual(pick['clv_per_unit'], expected)
        self.assertIn(pick['game_id'], {row['game_id'] for row in built['ledger'] if row['result'] == 'loss'})
        table = backtest.roi_table(built['ledger'])
        self.assertEqual(table['picks'], 1)

    def test_assumed_timing_is_not_in_the_verified_ledger(self):
        rule = loose_rule()
        start = at(2026, 3, 2, 0)
        assumed = game(
            'old', start, 110, 100, available=start + timedelta(hours=4),
            timing_basis='assumed_lag', assumed_lag_hours=24,
        )
        built = backtest.build_ledger(
            [assumed],
            [kalshi(start - timedelta(hours=2), start, 'home', game_id='old')],
            [forecast(start - timedelta(hours=2), 'old', '0.80')],
            None, None, rule,
        )
        self.assertEqual(built['ledger'], [])

    def test_a_new_version_relabels_old_rows_as_research(self):
        rule = loose_rule()
        games, quotes, forecasts = self._train()
        start = at(2026, 3, 2, 0)
        games.append(game('pick', start, 120, 100, available=start + timedelta(hours=4)))
        captured = start - timedelta(hours=3)
        quotes.append(kalshi(captured, start, 'home', game_id='pick'))
        forecasts.append(forecast(captured, 'pick', '0.80'))
        built = backtest.build_ledger(games, quotes, forecasts, None, None, rule)
        relabeled = backtest.relabel(built['ledger'], 'nba_moneyline_backtest_v2')
        self.assertTrue(all(row['role'] == 'research' for row in relabeled))
        self.assertTrue(all(row['counts_in_review'] is False for row in relabeled))
        self.assertEqual(backtest.roi_table(relabeled)['picks'], 0)
        later = at(2026, 4, 6, 0)
        games.append(game('after', later))
        quotes.append(kalshi(later - timedelta(hours=3), later, 'home', game_id='after'))
        forecasts.append(forecast(later - timedelta(hours=3), 'after', '0.80'))
        newer = copy.deepcopy(rule)
        newer['backtest_rule_version'] = 'nba_moneyline_backtest_v2'
        newer['effective'] = at(2026, 4, 1, 0)
        rescored = backtest.build_ledger(games, quotes, forecasts, None, None, newer)
        self.assertEqual([row['game_id'] for row in rescored['ledger']], ['after'])
        self.assertEqual(rescored['ledger'][0]['backtest_rule_version'], 'nba_moneyline_backtest_v2')


class CloseWindow(unittest.TestCase):
    def test_boundary_actual_tip_and_same_snapshot(self):
        tip = at(2026, 3, 2, 2, 0)
        on_edge = tip - timedelta(minutes=30)
        paired = [dk(on_edge, tip, 'home', '0.60'), dk(on_edge, tip, 'away', '0.40')]
        close = backtest.draftkings_close(paired, tip, 30)
        self.assertIsNotNone(close)
        self.assertEqual(close['capture'], on_edge)
        self.assertEqual(close['minutes_before_tip'], Decimal(30))

        at_tip = [dk(tip, tip, 'home', '0.60'), dk(tip, tip, 'away', '0.40')]
        self.assertIsNone(backtest.draftkings_close(at_tip, tip, 30))

        actual = tip - timedelta(minutes=20)
        sample = {'starts_at': tip, 'actual_tip_utc': actual}
        self.assertEqual(backtest.tip_time(sample), actual)
        after_actual = [
            dk(tip - timedelta(minutes=10), tip, 'home', '0.60'),
            dk(tip - timedelta(minutes=10), tip, 'away', '0.40'),
        ]
        self.assertIsNone(backtest.draftkings_close(after_actual, backtest.tip_time(sample), 30))
        before_actual = [
            dk(tip - timedelta(minutes=25), tip, 'home', '0.55'),
            dk(tip - timedelta(minutes=25), tip, 'away', '0.45'),
        ]
        found = backtest.draftkings_close(before_actual, backtest.tip_time(sample), 30)
        self.assertEqual(found['capture'], tip - timedelta(minutes=25))

        split = [
            dk(tip - timedelta(minutes=10), tip, 'home', '0.60'),
            dk(tip - timedelta(minutes=12), tip, 'away', '0.40'),
        ]
        self.assertIsNone(backtest.draftkings_close(split, tip, 30))
        together = split + [
            dk(tip - timedelta(minutes=8), tip, 'home', '0.52'),
            dk(tip - timedelta(minutes=8), tip, 'away', '0.48'),
        ]
        latest = backtest.draftkings_close(together, tip, 30)
        self.assertEqual(latest['capture'], tip - timedelta(minutes=8))
        only_scheduled = {'starts_at': tip}
        self.assertEqual(backtest.tip_time(only_scheduled), tip)
        only_actual = {'actual_tip_utc': actual}
        self.assertEqual(backtest.tip_time(only_actual), actual)

    def test_histogram_buckets_include_the_30_minute_edge(self):
        rows = [
            {'role': 'paper', 'action': 'pick', 'venue': 'kalshi', 'close_minutes_before_tip': '30'},
            {'role': 'paper', 'action': 'pick', 'venue': 'kalshi', 'close_minutes_before_tip': '5'},
            {'role': 'paper', 'action': 'pick', 'venue': 'draftkings', 'close_minutes_before_tip': '4'},
            {'role': 'paper', 'action': 'pick', 'venue': 'kalshi', 'clv_reason': 'close_missing'},
        ]
        timing = backtest.close_timing(rows)
        self.assertEqual(timing['overall']['count'], 3)
        self.assertEqual(timing['overall']['min'], Decimal(4))
        self.assertEqual(timing['overall']['max'], Decimal(30))
        self.assertEqual(timing['overall']['median'], Decimal(5))
        self.assertEqual(timing['overall']['histogram']['0 to 5'], 1)
        self.assertEqual(timing['overall']['histogram']['5 to 10'], 1)
        self.assertEqual(timing['overall']['histogram']['25 to 30'], 1)
        self.assertEqual(timing['by_venue']['kalshi']['count'], 2)
        self.assertEqual(timing['by_venue']['draftkings']['count'], 1)
        self.assertEqual(timing['by_venue']['polymarket_us']['count'], 0)


class UncertaintyAndReview(unittest.TestCase):
    def _picks(self):
        rows = []
        for week in range(8):
            net = Decimal(week - 3)
            rows.append({
                'action': 'pick',
                'role': 'paper',
                'result': 'win' if net > 0 else 'loss',
                'net_per_unit': net,
                'clv_per_unit': net / Decimal(5),
                'block': f'2026-W{week + 1:02d}',
                'game_id': f'w{week}',
                'venue': 'kalshi',
            })
        return rows

    def test_resampling_is_deterministic(self):
        rows = self._picks()
        first = backtest.bootstrap_weeks(rows, seed=7, draws=40)
        second = backtest.bootstrap_weeks(rows, seed=7, draws=40)
        other = backtest.bootstrap_weeks(rows, seed=8, draws=40)
        self.assertEqual(first['roi_low'], second['roi_low'])
        self.assertEqual(first['clv_high'], second['clv_high'])
        self.assertNotEqual((first['roi_low'], first['roi_high']), (other['roi_low'], other['roi_high']))
        path = backtest.resample_drawdowns(rows, block_weeks=2, draws=20, seed=7)
        again = backtest.resample_drawdowns(rows, block_weeks=2, draws=20, seed=7)
        self.assertEqual(path['ending_low'], again['ending_low'])
        self.assertEqual(path['drawdown_high'], again['drawdown_high'])
        self.assertIn('cannot capture a market that changes', path['note'])

    def test_review_floor_and_the_four_outcomes_are_not_a_live_bet(self):
        rule = backtest.load_rule(RULE_PATH)
        early = backtest.formal_review({'settled_with_close': 0, 'weeks_with_close': 0}, rule)
        self.assertFalse(early['reached'])
        self.assertFalse(early['live_recommendation'])
        self.assertIn('not reached', early['text'])
        self.assertIn(backtest.NOT_LIVE, early['text'])
        base = {'settled_with_close': 200, 'weeks_with_close': 20, 'concentrated': False}
        cases = [
            ({**base, 'clv_low': 0.02, 'roi_low': -0.01}, 'positive_clv_uncertain_roi'),
            ({**base, 'clv_low': -0.01, 'roi_low': 0.04}, 'positive_roi_weak_clv'),
            ({**base, 'clv_low': -0.01, 'roi_low': -0.02}, 'weak_both'),
            ({**base, 'clv_low': 0.03, 'roi_low': 0.02}, 'both_positive'),
            ({**base, 'clv_low': 0.03, 'roi_low': 0.02, 'concentrated': True}, 'concentrated'),
        ]
        for summary, outcome in cases:
            result = backtest.formal_review(summary, rule)
            self.assertEqual(result['outcome'], outcome)
            self.assertFalse(result['live_recommendation'])
            self.assertIn(backtest.NOT_LIVE, result['text'])
            self.assertNotIn('place a live', result['text'])


if __name__ == '__main__':
    unittest.main()
