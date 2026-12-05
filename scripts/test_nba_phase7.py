"""Phase 7 paper-selection tests. The -110 example and payout multiples are synthetic.

They are not saved quotes and they are not PrizePicks, Underdog, or sportsbook prices.
"""

import json
import unittest
from decimal import Decimal
from pathlib import Path

import nba_selection as sel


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


if __name__ == '__main__':
    unittest.main()
