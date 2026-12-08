"""Phase 7 paper-selection tests. The -110 example and payout multiples are synthetic.

They are not saved quotes and they are not PrizePicks, Underdog, or sportsbook prices.
"""

import json
import tempfile
import unittest
from datetime import timedelta
from decimal import Decimal
from pathlib import Path

import nba_backtest as backtest
import nba_calibration as paper
import nba_selection as sel
import test_nba_phase6 as phase6


ROOT = Path(__file__).resolve().parent.parent
PAPER_RULE = ROOT / 'data' / 'nba' / 'paper' / 'rule.json'
BACKTEST_RULE = ROOT / 'data' / 'nba' / 'backtest' / 'rule.json'


class LockedRules(unittest.TestCase):
    def test_phase_5_and_6_rules_are_not_rewritten(self):
        paper_before = PAPER_RULE.read_bytes()
        backtest_before = BACKTEST_RULE.read_bytes()
        sel.worked_minus_110(Decimal('0.02'))
        sel.load_sizing()
        self.assertEqual(PAPER_RULE.read_bytes(), paper_before)
        self.assertEqual(BACKTEST_RULE.read_bytes(), backtest_before)
        self.assertIs(sel.PLACES_BET, False)
        self.assertIs(sel.SIZING_ACTIVE, False)
        sizing = sel.load_sizing()
        self.assertIs(sizing['active'], False)
        self.assertIs(sizing['places_bet'], False)


class EvAndBuffer(unittest.TestCase):
    def test_minus_110_is_a_pass_under_the_locked_buffer(self):
        example = sel.worked_minus_110(Decimal('0.02'))
        self.assertEqual(example['win'].quantize(Decimal('0.0001')), Decimal('0.9091'))
        self.assertEqual(example['loss'], Decimal(1))
        self.assertEqual(
            (example['p_break_even'] * 100).quantize(Decimal('0.01')),
            Decimal('52.38'),
        )
        self.assertEqual(example['action'], 'pass')
        self.assertEqual(example['reason'], 'failed_edge_check')
        self.assertLess(Decimal('0.54'), example['p_break_even'] + Decimal('0.02'))
        self.assertEqual(example['ev_low'].quantize(Decimal('0.001')), Decimal('0.031'))
        self.assertEqual(example['ev_high'].quantize(Decimal('0.001')), Decimal('0.107'))
        text = sel.render_worked_example(example)
        self.assertIn('PASS', text)
        self.assertIn('not a saved quote', text)

    def test_break_even_matches_l_over_w_plus_l(self):
        win, loss = Decimal('0.9090909090909090909090909091'), Decimal(1)
        self.assertEqual(sel.break_even_probability(win, loss), loss / (win + loss))
        self.assertEqual(
            sel.expected_value(Decimal('0.54'), win, loss),
            Decimal('0.54') * win - Decimal('0.46') * loss,
        )


class ShadowSizing(unittest.TestCase):
    def setUp(self):
        self.sizing = sel.load_sizing()

    def test_quarter_kelly_and_zero_edge(self):
        b = Decimal(2)
        full = sel.kelly_edge_fraction(Decimal('0.5'), b)
        self.assertEqual(full, Decimal('0.25'))
        self.assertEqual(sel.quarter_kelly(Decimal('0.5'), b), Decimal('0.0625'))
        win, loss = Decimal('1'), Decimal('1')
        even = sel.break_even_probability(win, loss)
        self.assertEqual(sel.quarter_kelly(even, sel.odds_b(win, loss)), Decimal(0))
        self.assertEqual(sel.quarter_kelly(Decimal('0.4'), sel.odds_b(win, loss)), Decimal(0))

    def test_kelly_below_unit_does_not_consume_the_daily_cap(self):
        # b = 1. A tiny edge has quarter Kelly below 0.25% of bankroll.
        below = sel.shadow_stake(Decimal('0.501'), Decimal(1), Decimal(1), self.sizing)
        self.assertEqual(below['shadow_reason'], 'kelly_below_unit')
        self.assertIs(below['places_bet'], False)
        self.assertEqual(below['potential_loss_units'], Decimal(0))
        clear = sel.shadow_stake(Decimal('0.60'), Decimal(1), Decimal(1), self.sizing)
        self.assertEqual(clear['shadow_action'], 'shadow')
        self.assertEqual(clear['potential_loss_units'], Decimal(1))
        rows = [
            {'day': 'd1', 'shadow_action': 'pass', 'shadow_reason': 'kelly_below_unit', 'potential_loss_units': Decimal(0)},
            {'day': 'd1', 'shadow_action': 'shadow', 'potential_loss_units': Decimal(1), 'result': 'win'},
            {'day': 'd1', 'shadow_action': 'shadow', 'potential_loss_units': Decimal(1), 'result': 'open'},
            {'day': 'd1', 'shadow_action': 'shadow', 'potential_loss_units': Decimal(1), 'result': 'open'},
            {'day': 'd1', 'shadow_action': 'shadow', 'potential_loss_units': Decimal(1), 'result': 'open'},
        ]
        capped = sel.apply_daily_cap(rows, Decimal(3))
        self.assertEqual(capped[0]['shadow_reason'], 'kelly_below_unit')
        self.assertEqual(capped[1]['shadow_action'], 'shadow')
        self.assertEqual(capped[2]['shadow_action'], 'shadow')
        self.assertEqual(capped[3]['shadow_action'], 'shadow')
        self.assertEqual(capped[4]['shadow_reason'], 'daily_cap')

    def test_a_win_does_not_restore_the_daily_budget(self):
        rows = [
            {'day': 'd1', 'shadow_action': 'shadow', 'potential_loss_units': Decimal(1), 'result': 'win'},
            {'day': 'd1', 'shadow_action': 'shadow', 'potential_loss_units': Decimal(1), 'result': 'open'},
            {'day': 'd1', 'shadow_action': 'shadow', 'potential_loss_units': Decimal(1), 'result': 'loss'},
            {'day': 'd1', 'shadow_action': 'shadow', 'potential_loss_units': Decimal(1), 'result': 'open'},
        ]
        capped = sel.apply_daily_cap(rows, Decimal(3))
        self.assertEqual([row['shadow_action'] for row in capped[:3]], ['shadow', 'shadow', 'shadow'])
        self.assertEqual(capped[3]['shadow_reason'], 'daily_cap')


class ParlayLedger(unittest.TestCase):
    def test_hypothetical_all_hit_and_flex_break_evens(self):
        three = sel.per_leg_break_even(Decimal(3), 2)
        six = sel.per_leg_break_even(Decimal(6), 3)
        self.assertEqual((three * 100).quantize(Decimal('0.01')), Decimal('57.74'))
        self.assertEqual((six * 100).quantize(Decimal('0.01')), Decimal('55.03'))
        self.assertEqual(sel.all_hit_break_even(Decimal(3)), Decimal(1) / Decimal(3))
        flex = sel.flex_expected_return(Decimal('0.48'), {3: Decimal(5), 2: Decimal('1.25'), 1: 0, 0: 0}, 3)
        self.assertLess(abs(flex - Decimal(1)), Decimal('0.01'))
        self.assertEqual(sel.HYPOTHETICAL, 'hypothetical')

    def test_missing_ticket_and_missing_joint_range(self):
        missing_price = sel.parlay_decision(
            legs=2, same_game=False, ticket_multiple=None, conditional=None,
        )
        self.assertEqual(missing_price['reason'], 'no_exact_ticket')
        self.assertIs(missing_price['places_bet'], False)
        same_game = sel.parlay_decision(
            legs=2, same_game=True, ticket_multiple=Decimal(3), conditional=None,
            independence_assumed=True, same_game_justified=False,
        )
        self.assertEqual(same_game['reason'], 'no_joint_range')
        no_conditional = sel.parlay_decision(
            legs=2, same_game=False, ticket_multiple=Decimal(3), conditional=None,
        )
        self.assertEqual(no_conditional['reason'], 'no_joint_range')
        priced = sel.parlay_decision(
            legs=2, same_game=False, ticket_multiple=Decimal(3),
            conditional=(Decimal('0.5'), Decimal('0.6')),
        )
        self.assertEqual(priced['action'], 'paper')
        self.assertEqual(priced['ledger'], 'parlay')
        self.assertTrue(priced['hypothetical'])
        low, high = sel.joint_range(Decimal('0.40'), Decimal('0.50'), Decimal('0.50'), Decimal('0.60'))
        self.assertEqual(low, Decimal('0.20'))
        self.assertEqual(high, Decimal('0.30'))

    def test_a_rerun_keeps_previously_recorded_tickets(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'parlay_ledger.jsonl'
            first = {
                'ticket_id': 'ticket-1',
                'action': 'paper',
                'hypothetical': True,
                'ticket_multiple': '3',
            }
            sel.write_parlay_log(path, [first])
            sel.write_parlay_log(path, [{
                'ticket_id': 'ticket-2',
                'action': 'paper',
                'hypothetical': True,
                'ticket_multiple': '6',
            }])
            sel.write_parlay_log(path)
            rows = [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines()]
            header = rows[0]
            tickets = {row['ticket_id']: row for row in rows if row.get('record') == 'parlay_ticket'}
            self.assertEqual(header['tickets'], 2)
            self.assertEqual(set(tickets), {'ticket-1', 'ticket-2'})
            self.assertEqual(tickets['ticket-1']['ticket_multiple'], '3')


class HandCheckedGame(unittest.TestCase):
    """One synthetic game. Prices, fees, and the score are fixtures, not a saved game."""

    def _stack(self):
        rule = phase6.loose_rule()
        games, quotes, forecasts = [], [], []
        for index in range(5):
            start = phase6.at(2026, 1, 5, 0) + timedelta(days=7 * index)
            game_id = f't{index}'
            games.append(phase6.game(game_id, start, 110, 100, available=start + timedelta(hours=5)))
            captured = start - timedelta(hours=3)
            quotes.append(phase6.kalshi(captured, start, 'home', game_id=game_id))
            forecasts.append(phase6.forecast(captured, game_id, '0.80'))
        scheduled = phase6.at(2026, 12, 20, 2, 0)
        actual = scheduled - timedelta(minutes=10)
        decision = scheduled - timedelta(minutes=90)
        stale_at = scheduled - timedelta(minutes=180)
        close_at = actual - timedelta(minutes=15)
        games.append(phase6.game(
            'hand', scheduled, 110, 100, available=scheduled + timedelta(hours=3),
            actual_tip_utc=actual,
        ))
        stale = phase6.kalshi(stale_at, scheduled, 'home', price='0.20', game_id='hand')
        stale['run_id'] = 'run-old'
        stale['ask_levels'] = [['0.20', '500']]
        fresh = phase6.kalshi(decision, scheduled, 'home', price='0.40', game_id='hand')
        fresh['best_ask'] = '0.40'
        fresh['ask_levels'] = [['0.40', '100'], ['0.50', '200']]
        home = phase6.dk(decision, scheduled, 'home', '0.60', game_id='hand')
        home['ask_size'] = '250'
        away = phase6.dk(decision, scheduled, 'away', '0.50', game_id='hand')
        away['ask_size'] = '250'
        close_home = phase6.dk(close_at, scheduled, 'home', '0.55', game_id='hand')
        close_away = phase6.dk(close_at, scheduled, 'away', '0.50', game_id='hand')
        quotes.extend([stale, fresh, home, away, close_home, close_away])
        forecasts.append(phase6.forecast(decision, 'hand', '0.80'))
        built = backtest.build_ledger(games, quotes, forecasts, None, None, rule)
        return rule, built, decision, actual, scheduled, close_at

    def test_full_stack_matches_the_hand_calculation(self):
        rule, built, decision, actual, scheduled, close_at = self._stack()
        row = next(item for item in built['ledger'] if item['game_id'] == 'hand')
        self.assertEqual(row['decision_time_utc'], '2026-12-20T00:30:00Z')
        self.assertEqual(row['effective_tip_utc'], '2026-12-20T01:50:00Z')
        self.assertEqual(row['starts_at_utc'], '2026-12-20T02:00:00Z')
        self.assertLessEqual(decision, actual - timedelta(minutes=60))
        self.assertEqual(row['entry_status'], 'eligible')
        self.assertEqual(row['action'], 'pick')
        self.assertEqual(row['fill'], 'simulated')
        self.assertEqual(row['venue'], 'kalshi')
        self.assertEqual(row['side'], 'home')
        self.assertEqual(Decimal(row['contracts']), Decimal(212))
        self.assertEqual(Decimal(row['fee']), Decimal('3.64'))
        self.assertEqual(Decimal(row['cash_usd']), Decimal('99.64'))
        self.assertEqual(Decimal(row['break_even']), Decimal('0.47'))
        self.assertNotEqual(Decimal(row['vwap']).quantize(Decimal('0.01')), Decimal('0.20'))
        self.assertEqual(Decimal(row['win_usd']), Decimal('112.36'))
        self.assertEqual(Decimal(row['loss_usd']), Decimal('99.64'))
        self.assertEqual(Decimal(row['win_units']), Decimal('1.1236'))
        self.assertEqual(Decimal(row['loss_units']), Decimal('0.9964'))
        self.assertEqual(row['result'], 'win')
        self.assertEqual(Decimal(row['net_usd']), Decimal('112.36'))
        self.assertEqual(Decimal(row['net_per_unit']), Decimal('1.1236'))
        self.assertEqual(row['draftkings_limit'], '250')
        self.assertEqual(row['draftkings_limit_vs_risk'], 'above_or_equal')
        low, high = paper.wilson_interval(5, 5, Decimal('1.96'))
        self.assertEqual(Decimal(row['probability_low']), low)
        self.assertEqual(Decimal(row['probability_high']), high)
        self.assertGreaterEqual(low, Decimal('0.47') + rule['buffer'])
        close_win = Decimal('0.55') / Decimal('1.05')
        close_loss = Decimal('0.50') / Decimal('1.05')
        self.assertEqual(row['p_close_win'], close_win)
        self.assertEqual(row['p_close_loss'], close_loss)
        clv = close_win * Decimal('1.1236') - close_loss * Decimal('0.9964')
        self.assertEqual(row['clv_per_unit'], clv)
        table = backtest.roi_table(built['ledger'])
        self.assertEqual(table['picks'], 1)
        self.assertEqual(table['net_usd'], Decimal('112.36'))
        self.assertEqual(table['net_units'], Decimal('1.1236'))
        self.assertEqual(table['cash_risked_usd'], Decimal('99.64'))
        self.assertEqual(table['roi'], Decimal('112.36') / Decimal('99.64'))

        sizing = sel.load_sizing()
        summary = sel.selection_from_ledger(built['ledger'], sizing, rule['buffer'], rule['paper_risk_usd'])
        kalshi = next(entry for entry in summary['entries'] if entry['game_id'] == 'hand' and entry['venue'] == 'kalshi')
        draft = next(entry for entry in summary['entries'] if entry['game_id'] == 'hand' and entry['venue'] == 'draftkings' and entry['side'] == 'home')
        self.assertEqual(kalshi['action'], 'candidate')
        self.assertEqual(kalshi['p_break_even'], Decimal('0.47'))
        self.assertEqual(kalshi['ev_low'], low * Decimal('1.1236') - (Decimal(1) - low) * Decimal('0.9964'))
        self.assertEqual(kalshi['ev_high'], high * Decimal('1.1236'))
        self.assertEqual(kalshi['shadow_action'], 'shadow')
        self.assertIsNone(kalshi['shadow_reason'])
        self.assertNotIn('shadow_stake_dollars', kalshi)
        self.assertEqual(draft['action'], 'pass')
        self.assertEqual(draft['reason'], 'failed_edge_check')
        self.assertIsNotNone(draft['ev_low'])
        self.assertIsNotNone(draft['p_break_even'])
        text = sel.render_selection(summary, sel.parlay_real_section(), sizing)
        self.assertNotIn('10000', text)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'selection_log.jsonl'
            sel.write_selection_log(path, sizing, summary['entries'], rule['buffer'], rule['paper_risk_usd'])
            raw = path.read_text(encoding='utf-8')
            self.assertNotIn('10000', raw)
            logged = [
                json.loads(line) for line in raw.splitlines()
                if '"game_id": "hand"' in line and '"venue": "kalshi"' in line
            ]
            self.assertEqual(len(logged), 1)
            self.assertEqual(Decimal(logged[0]['cash_usd']) if 'cash_usd' in logged[0] else Decimal(logged[0]['ev_low']), Decimal(logged[0]['ev_low']))
            self.assertEqual(Decimal(logged[0]['p_break_even']), Decimal('0.47'))
            self.assertEqual(Decimal(logged[0]['win_units']), Decimal('1.1236'))
            self.assertEqual(logged[0]['fill'] if 'fill' in logged[0] else logged[0]['action'], 'candidate')

    def test_report_does_not_print_the_placeholder_bankroll(self):
        sizing = sel.load_sizing()
        self.assertEqual(sizing['sizing_rule_version'], 'nba_live_trial_sizing_v2')
        self.assertEqual(sizing['bankroll'], Decimal('10000'))
        text = sel.render_selection({
            'singles_candidates': 0,
            'singles_passes': 0,
            'graded_rows_with_ev': 0,
            'reasons': {},
        }, sel.parlay_real_section(), sizing)
        self.assertNotIn('10000', text)
        self.assertIn('not shown as dollars', text)


if __name__ == '__main__':
    unittest.main()
