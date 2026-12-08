#!/usr/bin/env python3
"""Paper bet selection and an inactive sizing shadow.

This module does not place a bet. The singles test stays one flat paper unit
under the locked 2 percentage point rule. Quarter-Kelly sizing is computed as
a shadow column and is not used to send an order.

Parlay and DFS-style tickets are a separate paper ledger. They are not part
of the singles closing value or the singles return. Every payout multiple
below is hypothetical. None of them is a PrizePicks, Underdog, or sportsbook
price.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

import nba_backtest as backtest
import nba_calibration as paper


PLACES_BET = False
SIZING_ACTIVE = False
HYPOTHETICAL = 'hypothetical'


def repo_root() -> Path:
    return backtest.repo_root()


def sizing_path(root: Path | None = None) -> Path:
    return (root or repo_root()) / 'data' / 'nba' / 'selection' / 'sizing.json'


def load_sizing(path: Path | None = None) -> dict:
    """Read the inactive sizer. This function does not write the file."""
    path = Path(path) if path else sizing_path()
    payload = path.read_bytes()
    data = json.loads(payload)
    if data.get('active') is not False or data.get('places_bet') is not False:
        raise RuntimeError('live-trial sizing must stay inactive and must not place a bet')
    if data.get('module_role') != 'inactive_shadow':
        raise RuntimeError('sizing config must be labeled inactive_shadow')
    return {
        'sizing_rule_version': str(data['sizing_rule_version']),
        'active': False,
        'places_bet': False,
        'bankroll': Decimal(str(data['bankroll'])),
        'flat_unit_fraction': Decimal(str(data['flat_unit_fraction_of_bankroll'])),
        'kelly_fraction': Decimal(str(data['kelly_fraction'])),
        'pass_if_kelly_below_unit': data.get('pass_if_kelly_below_unit') is not False,
        'daily_loss_cap_units': Decimal(str(data['daily_loss_cap_units'])),
        'sha256': __import__('hashlib').sha256(payload).hexdigest(),
        'path': str(path),
    }


def net_win_loss_from_american(american: int) -> tuple[Decimal, Decimal]:
    """Net profit W and net loss L per 1 unit staked. Loss of the stake is 1."""
    price = int(american)
    if price < 0:
        win = Decimal(100) / Decimal(abs(price))
    elif price > 0:
        win = Decimal(price) / Decimal(100)
    else:
        raise ValueError('american price cannot be zero')
    return win, Decimal(1)


def net_win_loss_from_break_even(break_even: Decimal) -> tuple[Decimal, Decimal]:
    """W and L when the break-even already includes fees and the loss is the stake."""
    win, loss = backtest.unit_terms(break_even)
    return win, loss


def break_even_probability(win: Decimal, loss: Decimal) -> Decimal:
    """p_break_even = L / (W + L)."""
    if win < 0 or loss <= 0:
        raise ValueError('win and loss must be usable')
    return loss / (win + loss)


def expected_value(probability: Decimal, win: Decimal, loss: Decimal) -> Decimal:
    """EV = p*W - (1-p)*L, per unit staked, after fees."""
    return probability * win - (Decimal(1) - probability) * loss


def qualifies(p_low: Decimal, p_break_even: Decimal, buffer: Decimal) -> bool:
    """Locked rule: the low end must clear break-even by the frozen buffer."""
    return p_low >= p_break_even + buffer


def grade_ev(p_low, p_high, win: Decimal, loss: Decimal, buffer: Decimal, graded: bool = True) -> dict:
    """EV at both ends. An unverified price is ungradable and is not a candidate."""
    if not graded:
        return {
            'graded': False,
            'action': 'pass',
            'reason': 'ungradable_price',
            'win': None,
            'loss': None,
            'p_break_even': None,
            'ev_low': None,
            'ev_high': None,
        }
    p_be = break_even_probability(win, loss)
    low = Decimal(p_low)
    high = Decimal(p_high)
    ev_low = expected_value(low, win, loss)
    ev_high = expected_value(high, win, loss)
    ok = qualifies(low, p_be, buffer)
    return {
        'graded': True,
        'action': 'candidate' if ok else 'pass',
        'reason': None if ok else 'failed_edge_check',
        'win': win,
        'loss': loss,
        'p_break_even': p_be,
        'ev_low': ev_low,
        'ev_high': ev_high,
        'buffer': buffer,
    }


def odds_b(win: Decimal, loss: Decimal) -> Decimal:
    """Net win per 1 unit lost, after fees."""
    return win / loss


def kelly_edge_fraction(probability: Decimal, b: Decimal) -> Decimal:
    """Full Kelly fraction of bankroll. Zero when the edge is not positive."""
    if b <= 0:
        return Decimal(0)
    edge = (b * probability - (Decimal(1) - probability)) / b
    if edge <= 0:
        return Decimal(0)
    return edge


def quarter_kelly(probability: Decimal, b: Decimal, fraction: Decimal = Decimal('0.25')) -> Decimal:
    """fraction * max(0, (b*p - (1-p)) / b). Default fraction is one quarter."""
    return fraction * kelly_edge_fraction(probability, b)


def shadow_stake(p_low: Decimal, win: Decimal, loss: Decimal, sizing: dict) -> dict:
    """Inactive size for one candidate. Does not place a bet."""
    if sizing.get('active') is not False or sizing.get('places_bet') is not False:
        raise RuntimeError('shadow sizing was marked active')
    b = odds_b(win, loss)
    fraction = quarter_kelly(p_low, b, sizing['kelly_fraction'])
    unit = sizing['flat_unit_fraction']
    if sizing['pass_if_kelly_below_unit'] and fraction < unit:
        return {
            'shadow_action': 'pass',
            'shadow_reason': 'kelly_below_unit',
            'places_bet': False,
            'kelly_fraction_of_bankroll': fraction,
            'stake_fraction_of_bankroll': None,
            'stake_units': Decimal(0),
            'potential_loss_units': Decimal(0),
        }
    stake_fraction = fraction if fraction < unit else unit
    stake_units = stake_fraction / unit
    potential = stake_units * loss
    return {
        'shadow_action': 'shadow',
        'shadow_reason': None,
        'places_bet': False,
        'kelly_fraction_of_bankroll': fraction,
        'stake_fraction_of_bankroll': stake_fraction,
        'stake_units': stake_units,
        'potential_loss_units': potential,
    }


def apply_daily_cap(rows: list[dict], cap_units: Decimal) -> list[dict]:
    """Cap potential losses at `cap_units` per day. A win does not restore the budget.

    Kelly passes are already marked and do not consume the cap. Open bets count
    because the loss is reserved when the shadow row is accepted, not when it settles.
    """
    used = defaultdict(lambda: Decimal(0))
    out = []
    for row in rows:
        copied = dict(row)
        if copied.get('shadow_action') != 'shadow':
            out.append(copied)
            continue
        day = copied['day']
        loss = copied['potential_loss_units']
        if used[day] + loss > cap_units:
            copied['shadow_action'] = 'pass'
            copied['shadow_reason'] = 'daily_cap'
            copied.pop('shadow_stake_dollars', None)
            copied['stake_units'] = Decimal(0)
            copied['potential_loss_units'] = Decimal(0)
        else:
            used[day] += loss
        out.append(copied)
    return out


def _binom(n: int, k: int) -> int:
    if k < 0 or k > n:
        return 0
    value = 1
    for index in range(k):
        value = value * (n - index) // (index + 1)
    return value


def all_hit_break_even(multiplier: Decimal) -> Decimal:
    """1/M. M is hypothetical total return including the stake."""
    multiplier = Decimal(multiplier)
    if multiplier <= 0:
        raise ValueError('multiplier must be positive')
    return Decimal(1) / multiplier


def per_leg_break_even(multiplier: Decimal, legs: int) -> Decimal:
    """M^(-1/n) under an independent and equal assumption. Hypothetical M."""
    if legs < 1:
        raise ValueError('legs must be positive')
    return Decimal(multiplier) ** (-Decimal(1) / Decimal(legs))


def flex_expected_return(probability: Decimal, payouts: dict, legs: int) -> Decimal:
    """Sum of hypothetical payout_k * P(k hits). Payouts are total return multiples."""
    total = Decimal(0)
    for hits in range(legs + 1):
        multiple = Decimal(payouts.get(hits, 0))
        chance = Decimal(_binom(legs, hits)) * (probability ** hits) * ((Decimal(1) - probability) ** (legs - hits))
        total += multiple * chance
    return total


def parlay_decision(*, legs: int, same_game: bool, ticket_multiple, conditional,
                    independence_assumed: bool = False, same_game_justified: bool = False) -> dict:
    """Two-leg paper ticket only. Missing price or joint range is a pass.

    `ticket_multiple` is a hypothetical exact ticket return, including stake.
    """
    if legs != 2:
        return {'action': 'not_tracked', 'reason': 'not_a_two_leg_ticket', 'places_bet': False, 'hypothetical': True}
    if ticket_multiple is None:
        return {'action': 'pass', 'reason': 'no_exact_ticket', 'places_bet': False, 'hypothetical': True}
    if same_game and not (conditional is not None and not independence_assumed or (independence_assumed and same_game_justified)):
        return {'action': 'pass', 'reason': 'no_joint_range', 'places_bet': False, 'hypothetical': True}
    if conditional is None and not independence_assumed:
        return {'action': 'pass', 'reason': 'no_joint_range', 'places_bet': False, 'hypothetical': True}
    if independence_assumed and same_game and not same_game_justified:
        return {'action': 'pass', 'reason': 'no_joint_range', 'places_bet': False, 'hypothetical': True}
    label = 'conditional' if conditional is not None else 'independence_assumed'
    return {
        'action': 'paper',
        'reason': None,
        'joint_basis': label,
        'ticket_multiple': Decimal(ticket_multiple),
        'places_bet': False,
        'hypothetical': True,
        'ledger': 'parlay',
    }


def joint_range(p_low: Decimal, p_high: Decimal, cond_low: Decimal, cond_high: Decimal):
    """Range for P(A) * P(B|A)."""
    return p_low * cond_low, p_high * cond_high


def worked_minus_110(buffer: Decimal = Decimal('0.02')) -> dict:
    """Synthetic -110 example. Not a saved quote."""
    win, loss = net_win_loss_from_american(-110)
    low = Decimal('0.54')
    high = Decimal('0.58')
    graded = grade_ev(low, high, win, loss, buffer, graded=True)
    return {
        'label': 'synthetic worked example, not a saved quote',
        'price': '-110',
        'hypothetical': True,
        'win': win,
        'loss': loss,
        **graded,
    }


def _fmt(value, places: str | None = None) -> str:
    if value is None:
        return 'n/a'
    if isinstance(value, Decimal):
        if places:
            return format(value.quantize(Decimal(places), rounding=ROUND_HALF_UP), 'f')
        return format(value, 'f')
    return str(value)


def render_worked_example(example: dict) -> str:
    win = example['win']
    p_be = example['p_break_even']
    lines = [
        'Synthetic worked example. This is not a saved quote and it is not a pick.',
        'Price: American -110, per 1 unit staked. Fees are the price itself. No extra fee is added.',
        f"W = {_fmt(win, '0.0001')} (exact {format(win, 'f')}). L = {_fmt(example['loss'])}.",
        f"Break-even = L/(W+L) = {_fmt(p_be * 100, '0.01')}%.",
        f"Range 54% to 58%. EV_low = {_fmt(example['ev_low'], '0.000')}u. EV_high = {_fmt(example['ev_high'], '0.000')}u.",
        f"Locked rule: low end must be at least break-even plus {example['buffer']}.",
        f"54% is below {_fmt((p_be + example['buffer']) * 100, '0.01')}%, so this is a {example['action'].upper()} under the locked 2 percentage point rule.",
        'The inactive sizer is not applied, because this row is not a candidate.',
        '',
    ]
    return '\n'.join(lines)


def _win_loss_units(comp: dict, paper_risk: Decimal) -> tuple[Decimal, Decimal]:
    """W and L in units of the fixed cash risk. Fees are already in the cash cost."""
    contracts = comp.get('contracts')
    cash = comp.get('cash_usd')
    if contracts not in (None, '') and cash not in (None, ''):
        contracts = Decimal(str(contracts))
        cash = Decimal(str(cash))
        return (contracts - cash) / paper_risk, cash / paper_risk
    return net_win_loss_from_break_even(Decimal(str(comp['break_even'])))


def _public_shadow(shadow: dict | None) -> dict:
    if shadow is None:
        return {
            'shadow_action': None,
            'shadow_reason': None,
            'kelly_fraction_of_bankroll': None,
            'stake_fraction_of_bankroll': None,
            'stake_units': None,
            'potential_loss_units': None,
        }
    return {
        'shadow_action': shadow['shadow_action'],
        'shadow_reason': shadow['shadow_reason'],
        'kelly_fraction_of_bankroll': shadow['kelly_fraction_of_bankroll'],
        'stake_fraction_of_bankroll': shadow['stake_fraction_of_bankroll'],
        'stake_units': shadow['stake_units'],
        'potential_loss_units': shadow['potential_loss_units'],
    }


def selection_entries(rows: list[dict], sizing: dict, buffer: Decimal, paper_risk: Decimal) -> list[dict]:
    """One row per gradable single, candidate or pass. Ungraded prices stay blank."""
    entries = []
    for row in rows:
        if row.get('record') != 'paper_ledger':
            continue
        wrote = False
        for comp in row.get('comparisons') or []:
            if comp.get('ungraded') or not comp.get('break_even'):
                continue
            wrote = True
            win, loss = _win_loss_units(comp, paper_risk)
            low = comp.get('probability_low')
            high = comp.get('probability_high')
            if low in (None, '') or high in (None, ''):
                graded = {
                    'action': 'pass',
                    'reason': 'model_range_insufficient',
                    'p_break_even': break_even_probability(win, loss),
                    'ev_low': None,
                    'ev_high': None,
                }
                shadow = None
            else:
                graded = grade_ev(Decimal(str(low)), Decimal(str(high)), win, loss, buffer, graded=True)
                shadow = None
                if graded['action'] == 'candidate':
                    shadow = shadow_stake(Decimal(str(low)), win, loss, sizing)
            public = _public_shadow(shadow)
            entries.append({
                'record': 'selection_row',
                'places_bet': False,
                'game_id': row.get('game_id'),
                'venue': comp.get('venue'),
                'side': comp.get('side'),
                'action': graded['action'],
                'reason': graded['reason'],
                'ledger_action': row.get('action'),
                'p_break_even': graded['p_break_even'],
                'ev_low': graded['ev_low'],
                'ev_high': graded['ev_high'],
                'win_units': win,
                'loss_units': loss,
                'day': (row.get('decision_time_utc') or '')[:10],
                **public,
            })
        if not wrote:
            entries.append({
                'record': 'selection_row',
                'places_bet': False,
                'game_id': row.get('game_id'),
                'venue': None,
                'side': None,
                'action': 'pass',
                'reason': (row.get('reasons') or ['ungradable_price'])[0],
                'ledger_action': row.get('action'),
                'p_break_even': None,
                'ev_low': None,
                'ev_high': None,
                'win_units': None,
                'loss_units': None,
                'day': (row.get('decision_time_utc') or '')[:10],
                **_public_shadow(None),
            })
    capped = apply_daily_cap(entries, sizing['daily_loss_cap_units'])
    return capped


def selection_from_ledger(rows: list[dict], sizing: dict, buffer: Decimal, paper_risk: Decimal | None = None) -> dict:
    """Annotate the singles ledger. Does not change a singles decision."""
    if paper_risk is None:
        paper_risk = Decimal('100')
    reason_counts = Counter()
    candidates = 0
    passes = 0
    for row in rows:
        if row.get('record') != 'paper_ledger':
            continue
        if row.get('action') == 'pick':
            candidates += 1
        else:
            passes += 1
        for reason in row.get('reasons') or []:
            reason_counts[reason] += 1
        for comp in row.get('comparisons') or []:
            if comp.get('ungraded'):
                for reason in comp.get('reasons') or []:
                    reason_counts[reason] += 1
    entries = selection_entries(rows, sizing, buffer, paper_risk)
    graded_rows = sum(1 for entry in entries if entry.get('ev_low') is not None)
    shadow_passes = Counter(entry.get('shadow_reason') for entry in entries if entry.get('shadow_reason'))
    for entry in entries:
        if entry.get('ev_low') is not None and entry.get('reason'):
            reason_counts[entry['reason']] += 1
        if entry.get('shadow_reason'):
            reason_counts[entry['shadow_reason']] += 1
    for name in ('kelly_below_unit', 'daily_cap', 'no_joint_range', 'no_exact_ticket', 'failed_edge_check'):
        reason_counts.setdefault(name, 0)
    return {
        'singles_candidates': candidates,
        'singles_passes': passes,
        'graded_rows_with_ev': graded_rows,
        'entries': entries,
        'reasons': reason_counts,
        'shadow_passes': shadow_passes,
        'sizing_active': False,
        'places_bet': False,
        'buffer': buffer,
        'sizing_version': sizing['sizing_rule_version'],
    }


def parlay_real_section() -> dict:
    """No exact ticket price is stored on the odds history, so nothing is graded."""
    return {
        'ledger': 'parlay',
        'separate_from_singles': True,
        'tickets_saved': 0,
        'candidates': 0,
        'reasons': {'no_exact_ticket': 0, 'no_joint_range': 0},
        'note': (
            'No exact two-leg ticket price is saved, and no conditional probability range is saved. '
            'Nothing was priced. Hypothetical payout multiples are not treated as a sportsbook price.'
        ),
    }


def render_selection(summary: dict, parlay: dict, sizing: dict) -> str:
    reasons = summary['reasons']
    lines = [
        'NBA paper bet selection',
        '',
        'This does not place a bet. Singles stay one flat paper unit of 100 dollars under the locked 2 percentage point rule. '
        'The 30-minute close is unchanged.',
        f"Inactive sizer {sizing['sizing_rule_version']}. It is a shadow column. "
        'A flat unit is 0.25% of bankroll, shown as 1 unit. Quarter Kelly is a fraction of bankroll. '
        'The placeholder bankroll is not shown as dollars. The shadow does not send an order.',
        '',
        f"Singles candidates: {summary['singles_candidates']}. Singles passes: {summary['singles_passes']}.",
        f"Graded rows with an EV range: {summary['graded_rows_with_ev']}.",
        'Pass and candidate counts by reason:',
    ]
    for name in (
        'model_range_insufficient', 'ungradable_price', 'missing_run_id', 'no_eligible_quote', 'no_eligible_snapshot',
        'no_pick_engine_forecast', 'failed_edge_check', 'kelly_below_unit', 'daily_cap',
        'no_joint_range', 'no_exact_ticket', 'missing_or_unknown_fees',
        'missing_or_insufficient_depth', 'unknown_or_mismatched_settlement',
    ):
        lines.append(f"  {name}: {reasons.get(name, 0)}.")
    lines.append('')
    lines.append('EV columns are p*W - (1-p)*L at the low end and the high end, after fees. '
                 'They are blank when the price is ungradable or the range is missing.')
    lines.append(
        'Shadow columns (inactive): Kelly fraction of bankroll, stake in units, shadow action. '
        'No dollar amount is taken from the placeholder bankroll.'
    )
    lines.append('')
    lines.append('Parlay and DFS-style ledger. Separate from singles. Not in closing value. Not in singles return.')
    lines.append(parlay['note'])
    lines.append(f"Tickets saved: {parlay['tickets_saved']}. Candidates: {parlay['candidates']}.")
    lines.append(f"  no_exact_ticket: {parlay['reasons']['no_exact_ticket']}.")
    lines.append(f"  no_joint_range: {parlay['reasons']['no_joint_range']}.")
    lines.append('Every payout multiple used in tests is hypothetical.')
    lines.append('')
    return '\n'.join(lines)


def render_report(selection_text: str, example_text: str) -> str:
    return selection_text + example_text


def _json_value(value):
    if isinstance(value, Decimal):
        return format(value, 'f')
    return value


def write_selection_log(path: Path, sizing: dict, rows: list[dict], buffer: Decimal = Decimal('0.02'),
                        paper_risk: Decimal = Decimal('100')) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    header = {
        'record': 'sizing_rule',
        'sizing_rule_version': sizing['sizing_rule_version'],
        'active': False,
        'places_bet': False,
        'display': 'fraction_of_bankroll_and_units',
        'note': 'Inactive shadow. Amounts are a fraction of bankroll and units, not placeholder dollars. This file does not place a bet.',
    }
    lines = [json.dumps(header, sort_keys=True)]
    entries = rows if rows and rows[0].get('record') == 'selection_row' else selection_entries(rows, sizing, buffer, paper_risk)
    for entry in entries:
        public = {key: _json_value(value) for key, value in entry.items()}
        lines.append(json.dumps(public, sort_keys=True))
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8')


def write_parlay_log(path: Path, tickets: list[dict] | None = None) -> None:
    """Append or replace by ticket id. A rerun keeps tickets already on the ledger."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    stored = {}
    if path.exists():
        for line in path.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            if row.get('record') == 'parlay_ticket' and row.get('ticket_id'):
                stored[str(row['ticket_id'])] = row
    for ticket in tickets or []:
        copied = dict(ticket)
        ticket_id = copied.get('ticket_id')
        if not ticket_id:
            continue
        copied['record'] = 'parlay_ticket'
        copied['places_bet'] = False
        stored[str(ticket_id)] = copied
    header = {
        'record': 'parlay_ledger',
        'places_bet': False,
        'separate_from_singles': True,
        'tickets': len(stored),
        'note': 'Tickets are kept across runs and merged by ticket id. Hypothetical multiples are not sportsbook prices. Not in singles CLV or ROI.',
    }
    lines = [json.dumps(header, sort_keys=True)]
    for ticket_id in sorted(stored):
        lines.append(json.dumps(stored[ticket_id], sort_keys=True))
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8')


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Paper selection report. Does not place a bet.')
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--out', type=Path, default=None)
    parser.add_argument('--root', type=Path, default=None)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    root = Path(args.root) if args.root else repo_root()
    rule = backtest.load_rule(backtest.rule_path(root))
    sizing = load_sizing(sizing_path(root))
    import build_nba_features as feat
    import compare_nba_models as comparison
    games = feat.load_games(root / 'data' / 'nba' / 'games.csv')
    quotes = paper.load_quotes(args.history_dir)
    forecasts = comparison.load_forecast_rows(args.history_dir)
    import pandas as pd
    features = pd.read_csv(
        root / 'data' / 'nba' / 'verified_timing' / 'nba_features.csv',
        dtype={'game_id': str, 'home_team': str, 'away_team': str},
    )
    _manifest, logistic = paper.load_logistic(root / 'data' / 'nba' / 'models')
    built = backtest.build_ledger(games, quotes, forecasts, features, logistic, rule)
    summary = selection_from_ledger(built['ledger'], sizing, rule['buffer'], rule['paper_risk_usd'])
    parlay = parlay_real_section()
    text = render_report(render_selection(summary, parlay, sizing), render_worked_example(worked_minus_110(rule['buffer'])))
    print(text, end='')
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding='utf-8')
    write_selection_log(
        root / 'data' / 'nba' / 'selection' / 'selection_log.jsonl', sizing, summary['entries'],
        rule['buffer'], rule['paper_risk_usd'],
    )
    write_parlay_log(root / 'data' / 'nba' / 'selection' / 'parlay_ledger.jsonl')
    return 0


if __name__ == '__main__':
    sys.exit(main())
