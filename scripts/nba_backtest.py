#!/usr/bin/env python3
"""Paper backtest for NBA moneylines.

This does not place a bet and does not make a live recommendation. It reads
data/nba/backtest/rule.json and does not tune it. A later edit of that file
is a new version. Rows scored under an older version are research, not the
current paper test.

The decision snapshot is the Phase 5 rule: one decision per game, at the
latest snapshot still at least 60 minutes before the listed tip. Training
uses only earlier verified games whose result_available_utc is already in
the past at the start of the week being scored. The week is then scored
with that freeze left in place.

Closing value uses the last DraftKings two-sided no-vig quote in the
30 minutes before tip, and only when overtime treatment matches.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path

import numpy as np

import build_nba_features as feat
import collect_odds as odds
import compare_nba_models as comparison
import nba_calibration as paper
import nba_seed_elo as seeds


PICK = paper.PICK_ENGINE
PAGE = paper.PAGE_MODEL
VENUES = paper.VENUES
NOT_LIVE = 'This is not a live recommendation.'
CHANGING_MARKET = (
    'These ranges resample past weeks. They cannot capture a market that changes.'
)
ASSUMED = (
    'The 6-hour and 24-hour files use an assumed delay. '
    'They are not part of this backtest and they cannot decide a live recommendation.'
)
LINEUP_TOKENS = ('lineup', 'injury', 'inactive', 'scratch', 'news')


def repo_root() -> Path:
    return seeds.repo_root()


def rule_path(root: Path | None = None) -> Path:
    return (root or repo_root()) / 'data' / 'nba' / 'backtest' / 'rule.json'


def load_rule(path: Path | None = None) -> dict:
    """Read the frozen backtest rule. This function does not write the file."""
    path = Path(path) if path else rule_path()
    payload = path.read_bytes()
    data = json.loads(payload)
    if data.get('places_bet') is not False or data.get('live_recommendation') is not False:
        raise RuntimeError('the backtest rule must not place a bet or make a live recommendation')
    if data.get('execution') != 'simulated':
        raise RuntimeError('backtest executions are simulated')
    buffer = Decimal(str(data['buffer']))
    risk = Decimal(str(data['paper_risk_usd']))
    close_window = int(data['close_window_minutes_before_tip'])
    decision_minutes = int(data['decision_minutes_before_tip'])
    if buffer != Decimal('0.02') or risk != Decimal('100') or close_window != 30 or decision_minutes < 60:
        raise RuntimeError('backtest v2 buffer, cash risk, or windows are not the frozen values')
    if str(data.get('backtest_rule_version')) != 'nba_moneyline_backtest_v3':
        raise RuntimeError('this loader reads nba_moneyline_backtest_v3 only')
    if data.get('roi_metric') != 'net_profit_usd / cash_risked_usd':
        raise RuntimeError('backtest v3 ROI is net profit divided by cash actually risked')
    bands = [(Decimal(str(lo)), Decimal(str(hi))) for lo, hi in data['bands']]
    weights = [Decimal(str(item)) for item in data['blend_weights']]
    effective = odds.parse_time(data['effective_utc'])
    if effective is None:
        raise RuntimeError('backtest rule has no effective time')
    return {
        'backtest_rule_version': str(data['backtest_rule_version']),
        'places_bet': False,
        'live_recommendation': False,
        'execution': 'simulated',
        'paper_rule_version': str(data['paper_rule_version']),
        'buffer': buffer,
        'paper_risk_usd': risk,
        'flat_unit': Decimal(str(data['flat_unit'])),
        'decision_minutes_before_tip': decision_minutes,
        'roi_metric': str(data['roi_metric']),
        'close_window_minutes_before_tip': close_window,
        'effective': effective,
        'bands': bands,
        'min_band_games': int(data['min_band_games']),
        'min_games_to_learn_a_correction': int(data['min_games_to_learn_a_correction']),
        'blend_weights': weights,
        'wilson_z': Decimal(str(data['wilson_z'])),
        'bootstrap_draws': int(data['bootstrap_draws']),
        'bootstrap_seed': int(data['bootstrap_seed']),
        'drawdown_block_weeks': int(data['drawdown_block_weeks']),
        'drawdown_draws': int(data['drawdown_draws']),
        'review_min_settled_with_close': int(data['review_min_settled_with_close']),
        'review_min_weeks': int(data['review_min_weeks']),
        'worse_entry': [Decimal(str(item)) for item in data['worse_entry']],
        'depth_haircut': Decimal(str(data['depth_haircut'])),
        'volatile_move': Decimal(str(data['volatile_move'])),
        'sha256': hashlib.sha256(payload).hexdigest(),
        'path': str(path),
    }


def _fmt(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, Decimal):
        return format(value, 'f')
    return str(value)


def _as_decimal(value):
    return paper._decimal(value)


def ot_label(quote: dict | None) -> str | None:
    """How the saved quote says overtime is treated. Unknown stays None."""
    if not quote:
        return None
    settlement = quote.get('settlement') if isinstance(quote.get('settlement'), dict) else {}
    ot = str(quote.get('ot_check') or settlement.get('ot_check') or '').strip().lower()
    if settlement.get('ot_included') is False or ot in paper.OT_MISMATCH:
        return 'ot_excluded'
    if settlement.get('ot_included') is True or ot in paper.OT_EXPLICIT:
        return 'ot_included'
    return None


def unit_terms(break_even: Decimal) -> tuple[Decimal, Decimal]:
    """Profit and loss per 1 unit of stake, fees already inside the break-even.

    The unit is the money paid. A win pays 1/break-even back, so the profit
    is that minus 1. A loss costs the unit.
    """
    if break_even is None or break_even <= 0 or break_even >= 1:
        raise ValueError('break-even must be inside (0, 1)')
    return (Decimal(1) / break_even) - Decimal(1), Decimal(1)


def closing_value(p_win, p_loss, net_profit_on_win, net_loss_on_loss):
    """Closing value per unit at the paper entry terms.

    p_close_win * net profit if the side wins, minus p_close_loss * net loss
    if it loses. Both profit and loss include fees. The two probabilities
    have to be a two-outcome market.
    """
    p_win = _as_decimal(p_win)
    p_loss = _as_decimal(p_loss)
    profit = _as_decimal(net_profit_on_win)
    loss = _as_decimal(net_loss_on_loss)
    if None in (p_win, p_loss, profit, loss):
        return None, 'a closing input is missing'
    if p_win < 0 or p_loss < 0 or profit < 0 or loss < 0:
        return None, 'a closing input is negative'
    if abs((p_win + p_loss) - Decimal(1)) > Decimal('0.000001'):
        return None, 'the close is not a two-outcome win/loss market'
    return p_win * profit - p_loss * loss, None


def settle(side: str, game: dict, break_even: Decimal) -> dict:
    """Win, loss, push, or void. Fees are inside the break-even."""
    status = str(game.get('settlement_status') or '').strip().lower()
    profit, loss = unit_terms(break_even)
    if status in {'void', 'postponed', 'cancelled', 'canceled'}:
        return {
            'result': 'void',
            'net_per_unit': Decimal(0),
            'stake_returned': True,
            'exception': status,
        }
    home = game.get('home_score')
    away = game.get('away_score')
    if home is None or away is None:
        return {'result': 'unsettled', 'net_per_unit': None, 'stake_returned': False, 'exception': None}
    if home == away:
        return {
            'result': 'push',
            'net_per_unit': Decimal(0),
            'stake_returned': True,
            'exception': 'tied score, stake returned',
        }
    won = (side == 'home' and home > away) or (side == 'away' and away > home)
    if won:
        return {'result': 'win', 'net_per_unit': profit, 'stake_returned': False, 'exception': None}
    return {'result': 'loss', 'net_per_unit': -loss, 'stake_returned': False, 'exception': None}


def draftkings_limit(quote: dict | None) -> tuple[str | None, str]:
    """A posted DraftKings price is not a known stake limit."""
    if quote is None:
        return None, 'unknown'
    size = _as_decimal(quote.get('ask_size'))
    if size is None:
        return None, 'unknown'
    return format(size, 'f'), 'recorded'


def limit_against_risk(limit_value, limit_status, risk: Decimal) -> str:
    """Compare a recorded dollar limit with the same cash risk. Unknown stays unknown."""
    if limit_status != 'recorded' or limit_value is None:
        return 'unknown'
    amount = _as_decimal(limit_value)
    if amount is None:
        return 'unknown'
    if amount < risk:
        return 'below'
    return 'above_or_equal'


def _quote_levels(quote: dict):
    levels = paper._book_levels(quote)
    if levels is not None:
        return levels
    ask = paper._decimal(quote.get('best_ask'))
    if ask is None:
        ask = paper._decimal(quote.get('raw_price'))
    size = paper._decimal(quote.get('ask_size'))
    if ask is None or size is None:
        return None
    return [(ask, size)]


def _walk_fee(venue: str, quote: dict, walk: dict):
    if venue == 'kalshi':
        return paper.kalshi_fee_for(quote, walk)
    if venue == 'polymarket_us':
        return paper.polymarket_fee_for(quote, walk)
    return None, 'this venue is not priced'


def contracts_for_cash(venue: str, quote: dict, risk: Decimal) -> dict:
    """Largest whole-contract fill whose walked cost plus fees is within `risk`.

    The fill is ungradable when the saved book runs out while another contract
    would still fit under the cash risk. Fees are charged on each level walked.
    """
    levels = _quote_levels(quote)
    if levels is None:
        return {'ok': False, 'reason': 'missing_or_insufficient_depth',
                'detail': 'ask_levels is missing, and the saved quote has no ask size'}
    book = paper._book_levels(quote)
    if book is not None:
        ask = paper._decimal(quote.get('best_ask'))
        if ask is None:
            ask = paper._decimal(quote.get('raw_price'))
        priced = []
        for level in book:
            raw = level.get('price') if isinstance(level, dict) else level[0]
            number = paper._decimal(raw)
            if number is not None and 0 < number < 1:
                priced.append(number)
        if ask is not None and priced and min(priced) != ask:
            return {'ok': False, 'reason': 'missing_or_insufficient_depth',
                    'detail': 'the best ask does not match the best price in the saved book'}
    available = paper.walk_asks(levels, Decimal('1000000000'))['filled']
    max_whole = int(available)
    if max_whole < 1:
        return {'ok': False, 'reason': 'missing_or_insufficient_depth',
                'detail': 'the saved book has no whole contract'}
    best = None
    fee_error = None
    lo, hi = 1, max_whole
    while lo <= hi:
        mid = (lo + hi) // 2
        walk = paper.walk_asks(levels, Decimal(mid))
        if not walk['complete']:
            hi = mid - 1
            continue
        fee, error = _walk_fee(venue, quote, walk)
        if error:
            fee_error = error
            break
        cash = walk['premium'] + fee
        if cash <= risk:
            best = {'contracts': mid, 'walk': walk, 'fee': fee, 'cash': cash}
            lo = mid + 1
        else:
            hi = mid - 1
    if fee_error and best is None:
        return {'ok': False, 'reason': 'missing_or_unknown_fees', 'detail': fee_error}
    if best is None:
        return {'ok': False, 'reason': 'missing_or_insufficient_depth',
                'detail': f'one contract costs more than the cash risk of {risk}'}
    if best['contracts'] == max_whole and best['cash'] < risk:
        return {
            'ok': False,
            'reason': 'missing_or_insufficient_depth',
            'detail': (
                f'the saved book cannot cover the cash risk of {risk}. '
                f'The largest complete fill is {best["contracts"]} contracts '
                f'and costs {best["cash"]}.'
            ),
            'contracts': best['contracts'],
            'cash': best['cash'],
            'fee': best['fee'],
        }
    walk = best['walk']
    return {
        'ok': True,
        'contracts': best['contracts'],
        'fee': best['fee'],
        'cash': best['cash'],
        'premium': walk['premium'],
        'vwap': walk['vwap'],
        'break_even': paper.binary_break_even(Decimal(best['contracts']), walk['premium'], best['fee']),
        'available_size': available,
        'levels_used': walk['levels_used'],
    }


def outcome_amounts(win_usd: Decimal, loss_usd: Decimal, risk: Decimal) -> dict:
    """Win and loss in dollars and in units of the fixed cash risk."""
    return {
        'win_usd': win_usd,
        'loss_usd': loss_usd,
        'win_units': win_usd / risk,
        'loss_units': loss_usd / risk,
    }


def _capture(row: dict, key: str):
    return odds.parse_time(row.get(key))


CLOSE_MISSING = 'close_missing'
CLOSE_BUCKETS = ((0, 5), (5, 10), (10, 15), (15, 20), (20, 25), (25, 30))


def _moment(value):
    if isinstance(value, datetime):
        return seeds.as_utc(value)
    return odds.parse_time(value)


def tip_time(game: dict):
    """Earlier of scheduled tip and recorded actual tip. Otherwise the one that exists."""
    scheduled = _moment(game.get('starts_at') or game.get('scheduled_start_utc') or game.get('scheduled_tip_utc'))
    actual = None
    for key in ('actual_tip_utc', 'actual_start_utc', 'actual_tip'):
        actual = _moment(game.get(key))
        if actual is not None:
            break
    if scheduled is not None and actual is not None:
        return scheduled if scheduled <= actual else actual
    return scheduled or actual


def actual_tip_blocks_entry(game: dict, decision_time, minutes: int) -> bool:
    """True when the captured decision is later than effective_tip minus the cutoff.

    The decision row is kept. It is not a pick, and it is left out of the
    return and closing value.
    """
    if decision_time is None:
        return False
    actual = None
    for key in ('actual_tip_utc', 'actual_start_utc', 'actual_tip'):
        actual = _moment(game.get(key))
        if actual is not None:
            break
    if actual is None:
        return False
    effective = tip_time(game)
    if effective is None:
        return False
    return seeds.as_utc(decision_time) > effective - timedelta(minutes=int(minutes))


def draftkings_close(quotes: list[dict], tip, window_minutes: int) -> dict | None:
    """Last two-sided DraftKings snapshot in [tip - window, tip).

    Both sides have to share one capture_utc. A quote exactly `window` minutes
    before tip counts. A quote at or after tip does not.
    """
    tip = seeds.as_utc(tip)
    window_open = tip - timedelta(minutes=int(window_minutes))
    by_capture = defaultdict(list)
    for quote in quotes:
        if str(quote.get('venue') or '').strip().lower() != 'draftkings':
            continue
        capture = _capture(quote, 'capture_utc')
        if capture is None or capture < window_open or capture >= tip:
            continue
        by_capture[capture].append(quote)
    found = None
    for capture in sorted(by_capture):
        rows = by_capture[capture]
        home = [row for row in rows if str(row.get('game_side') or row.get('side') or '') == 'home']
        away = [row for row in rows if str(row.get('game_side') or row.get('side') or '') == 'away']
        if not home or not away:
            continue
        home_prices = {_fmt(paper.draftkings_implied(row)) for row in home}
        away_prices = {_fmt(paper.draftkings_implied(row)) for row in away}
        if None in home_prices or None in away_prices or len(home_prices) != 1 or len(away_prices) != 1:
            continue
        split = paper.no_vig(paper.draftkings_implied(home[-1]), paper.draftkings_implied(away[-1]))
        if split is None:
            continue
        minutes = Decimal(str((tip - capture).total_seconds())) / Decimal(60)
        found = {
            'capture': capture,
            'home': home[-1],
            'away': away[-1],
            'p_home': split[0],
            'p_away': split[1],
            'minutes_before_tip': minutes,
        }
    return found


def _last_dk_capture(quotes: list[dict], start):
    start = seeds.as_utc(start)
    latest = None
    two_sided = None
    by_capture = defaultdict(set)
    for quote in quotes:
        if str(quote.get('venue') or '').strip().lower() != 'draftkings':
            continue
        capture = _capture(quote, 'capture_utc')
        if capture is None or capture >= start:
            continue
        side = str(quote.get('game_side') or quote.get('side') or '')
        by_capture[capture].add(side)
        if latest is None or capture > latest:
            latest = capture
    for capture in sorted(by_capture):
        if {'home', 'away'} <= by_capture[capture]:
            two_sided = capture
    return latest, two_sided


def assumed_timing(game: dict) -> bool:
    return str(game.get('timing_basis') or '') == feat.ASSUMED or game.get('assumed_lag_hours') not in (None, '')


def in_version(game: dict, rule: dict) -> bool:
    if game.get('starts_at') is None:
        return False
    if assumed_timing(game):
        return False
    return seeds.as_utc(game['starts_at']) > rule['effective']


def max_drawdown(nets: list[Decimal]) -> Decimal:
    """Drop from a previous high of cumulative units. Flat stake, time order."""
    cumulative = Decimal(0)
    peak = Decimal(0)
    worst = Decimal(0)
    for net in nets:
        cumulative += net
        if cumulative > peak:
            peak = cumulative
        drop = peak - cumulative
        if drop > worst:
            worst = drop
    return worst


def longest_losing_streak(nets: list[Decimal]) -> int:
    streak = 0
    worst = 0
    for net in nets:
        if net < 0:
            streak += 1
            worst = max(worst, streak)
        else:
            streak = 0
    return worst


def _percentile(values: list[float], q: float) -> float | None:
    if not values:
        return None
    return float(np.percentile(np.asarray(values, dtype=float), q))


def bootstrap_weeks(picks: list[dict], seed: int, draws: int) -> dict:
    """Resample whole weeks for CLV and ROI. Same seed, same ranges."""
    settled = [
        row for row in picks
        if row.get('action') == 'pick' and row.get('result') in {'win', 'loss', 'push'}
    ]
    weeks = list(dict.fromkeys(row['block'] for row in settled))
    if len(weeks) < 2:
        return {
            'status': 'not_enough_weeks',
            'weeks': len(weeks),
            'clv_low': None,
            'clv_high': None,
            'roi_low': None,
            'roi_high': None,
            'note': CHANGING_MARKET,
        }
    grouped = defaultdict(list)
    for row in settled:
        grouped[row['block']].append(row)
    rng = np.random.default_rng(int(seed))
    clv_draws = []
    roi_draws = []
    for _draw in range(int(draws)):
        chosen = rng.choice(np.asarray(weeks), size=len(weeks), replace=True)
        sample = [row for week in chosen for row in grouped[str(week)]]
        net = sum((_money(row.get('net_usd')) for row in sample), Decimal(0))
        cash = sum((_money(row.get('cash_usd')) for row in sample), Decimal(0))
        if cash > 0:
            roi_draws.append(float(net / cash))
        closed = [row['clv_per_unit'] for row in sample if row.get('clv_per_unit') is not None]
        if closed:
            clv_draws.append(float(sum(closed) / Decimal(len(closed))))
    return {
        'status': 'ok',
        'weeks': len(weeks),
        'draws': int(draws),
        'seed': int(seed),
        'clv_low': _percentile(clv_draws, 2.5),
        'clv_high': _percentile(clv_draws, 97.5),
        'clv_draws': len(clv_draws),
        'roi_low': _percentile(roi_draws, 2.5),
        'roi_high': _percentile(roi_draws, 97.5),
        'note': CHANGING_MARKET,
    }


def resample_drawdowns(picks: list[dict], block_weeks: int, draws: int, seed: int) -> dict:
    """Resample consecutive multi-week blocks. Order inside a block stays put."""
    settled = [
        row for row in picks
        if row.get('action') == 'pick' and row.get('result') in {'win', 'loss', 'push'}
    ]
    weeks = list(dict.fromkeys(row['block'] for row in settled))
    grouped = defaultdict(list)
    for row in settled:
        grouped[row['block']].append(row)
    if len(weeks) < int(block_weeks):
        return {
            'status': 'not_enough_weeks',
            'weeks': len(weeks),
            'note': CHANGING_MARKET,
        }
    blocks = [weeks[index:index + int(block_weeks)] for index in range(0, len(weeks) - int(block_weeks) + 1)]
    rng = np.random.default_rng(int(seed))
    endings = []
    drawdowns = []
    streaks = []
    for _draw in range(int(draws)):
        built = []
        while len(built) < len(weeks):
            pick = blocks[int(rng.integers(0, len(blocks)))]
            built.extend(pick)
        built = built[:len(weeks)]
        nets = [row['net_per_unit'] for week in built for row in grouped[week]]
        endings.append(float(sum(nets, Decimal(0))))
        drawdowns.append(float(max_drawdown(nets)))
        streaks.append(longest_losing_streak(nets))
    return {
        'status': 'ok',
        'weeks': len(weeks),
        'block_weeks': int(block_weeks),
        'draws': int(draws),
        'seed': int(seed),
        'ending_low': _percentile(endings, 2.5),
        'ending_high': _percentile(endings, 97.5),
        'drawdown_low': _percentile(drawdowns, 2.5),
        'drawdown_high': _percentile(drawdowns, 97.5),
        'streak_low': _percentile(streaks, 2.5),
        'streak_high': _percentile(streaks, 97.5),
        'note': CHANGING_MARKET,
    }


def relabel(rows: list[dict], active_version: str) -> list[dict]:
    """Rows from another rule version are research. They are not the current test."""
    labeled = []
    for row in rows:
        copied = dict(row)
        if copied.get('backtest_rule_version') != active_version:
            copied['role'] = 'research'
            copied['counts_in_review'] = False
        else:
            copied['role'] = 'paper'
        labeled.append(copied)
    return labeled


def _positive(low) -> bool:
    return low is not None and low > 0


def formal_review(summary: dict, rule: dict) -> dict:
    """Four paper outcomes. Never a live recommendation."""
    reached = (
        summary['settled_with_close'] >= rule['review_min_settled_with_close']
        and summary['weeks_with_close'] >= rule['review_min_weeks']
    )
    if not reached:
        return {
            'reached': False,
            'outcome': None,
            'live_recommendation': False,
            'text': (
                f"Settled paper picks with a usable close: {summary['settled_with_close']} "
                f"of {rule['review_min_settled_with_close']}. "
                f"Distinct weeks: {summary['weeks_with_close']} of {rule['review_min_weeks']}. "
                'The formal review is not reached. ' + NOT_LIVE
            ),
        }
    clv_pos = _positive(summary.get('clv_low'))
    roi_pos = _positive(summary.get('roi_low'))
    if clv_pos and roi_pos:
        if summary.get('concentrated'):
            text = (
                'The full sample is positive on closing value and on return, but it does not '
                'stay positive when the top pick or the top week is removed. Keep paper testing. '
                + NOT_LIVE
            )
            outcome = 'concentrated'
        else:
            text = (
                'Closing value and return are both positive, and the sample still clears the '
                'review floor with the top pick removed and with the top week removed. '
                'Review the uncertainty ranges, the simulated execution, and the drawdowns. '
                'The result has to hold across weeks. ' + NOT_LIVE
            )
            outcome = 'both_positive'
    elif clv_pos:
        text = (
            'Closing value is positive. Return is weak or uncertain. '
            'Keep paper testing and check execution and coverage. ' + NOT_LIVE
        )
        outcome = 'positive_clv_uncertain_roi'
    elif roi_pos:
        text = (
            'Return is positive. Closing value is weak or negative. Keep paper testing. ' + NOT_LIVE
        )
        outcome = 'positive_roi_weak_clv'
    else:
        text = (
            'Closing value and return are both weak. The strategy failed. '
            'A revision gets a new version and a fresh forward test. ' + NOT_LIVE
        )
        outcome = 'weak_both'
    return {'reached': True, 'outcome': outcome, 'live_recommendation': False, 'text': text}


def _paper_shape(rule: dict) -> dict:
    return {
        'bands': rule['bands'],
        'min_band_games': rule['min_band_games'],
        'wilson_z': rule['wilson_z'],
        'buffer': rule['buffer'],
    }


def _history_pairs(train: list[dict], side: str):
    pairs = []
    for game in train:
        probability = game.get('pick_probability')
        label = game.get('label')
        if probability is None or label is None:
            continue
        if side == 'home':
            pairs.append((probability, label))
        else:
            pairs.append((Decimal(1) - probability, 1 - label))
    return pairs


def _blank_grade() -> dict:
    return {
        'has_quote': False,
        'ungraded': False,
        'ungradable_reasons': [],
        'details': [],
        'break_even': None,
        'fee': None,
        'vwap': None,
        'available_size': None,
        'contracts': None,
        'cash_usd': None,
        'win_usd': None,
        'loss_usd': None,
        'win_units': None,
        'loss_units': None,
        'fill': None,
    }


def _attach_amounts(grade: dict, amounts: dict) -> None:
    grade.update(amounts)


def _exchange_grade(venue: str, quote: dict, risk: Decimal) -> dict:
    grade = _blank_grade()
    grade['has_quote'] = True
    reasons = []
    details = []
    if venue == 'kalshi':
        fee_detail = paper.kalshi_fee_problem(quote)
    elif venue == 'polymarket_us':
        fee_detail = paper.polymarket_fee_problem(quote)
    else:
        fee_detail = 'this venue is not priced'
    sized = None
    if fee_detail:
        reasons.append('missing_or_unknown_fees')
        details.append(fee_detail)
    else:
        sized = contracts_for_cash(venue, quote, risk)
        if not sized['ok']:
            reasons.append(sized['reason'])
            details.append(sized['detail'])
        else:
            grade['fee'] = sized['fee']
            grade['vwap'] = sized['vwap']
            grade['break_even'] = sized['break_even']
            grade['available_size'] = sized['available_size']
            grade['contracts'] = Decimal(sized['contracts'])
            grade['cash_usd'] = sized['cash']
            grade['fill'] = 'simulated'
            win_usd = Decimal(sized['contracts']) - sized['cash']
            _attach_amounts(grade, outcome_amounts(win_usd, sized['cash'], risk))
    settlement = paper.settlement_detail(quote)
    if settlement:
        reasons.append('unknown_or_mismatched_settlement')
        details.append(settlement)
    grade['ungradable_reasons'] = list(dict.fromkeys(reasons))
    grade['details'] = details
    grade['ungraded'] = bool(grade['ungradable_reasons'])
    if grade['ungraded']:
        grade['break_even'] = None
    return grade


def _draftkings_grade(quote: dict, risk: Decimal) -> dict:
    """Risk the fixed cash at the posted price. The limit is compared with that cash."""
    grade = paper.grade_quote('draftkings', quote, risk)
    grade['contracts'] = None
    grade['fill'] = None
    grade['cash_usd'] = None
    grade['win_usd'] = None
    grade['loss_usd'] = None
    grade['win_units'] = None
    grade['loss_units'] = None
    if grade['has_quote'] and not grade['ungraded'] and grade['break_even'] is not None:
        profit, loss = unit_terms(grade['break_even'])
        _attach_amounts(grade, outcome_amounts(risk * profit, risk * loss, risk))
        grade['cash_usd'] = risk
        grade['fill'] = 'simulated'
    return grade


def _grade_sides(selection, rule: dict) -> list[dict]:
    risk = rule['paper_risk_usd']
    graded = []
    for venue in VENUES:
        for side in ('home', 'away'):
            quote = (selection['quotes'].get(venue) or {}).get(side)
            limit_value, limit_status = (None, 'not_applicable')
            limit_check = 'not_applicable'
            if quote is None and (selection.get('missing_run_id') or {}).get((venue, side)):
                grade = _blank_grade()
                grade['has_quote'] = True
                grade['ungraded'] = True
                grade['ungradable_reasons'] = ['missing_run_id']
                grade['details'] = ['run_id is missing']
                graded.append({
                    'venue': venue,
                    'side': side,
                    'quote': None,
                    'grade': grade,
                    'ot': None,
                    'limit': None,
                    'limit_status': 'unknown' if venue == 'draftkings' else 'not_applicable',
                    'limit_vs_risk': 'unknown' if venue == 'draftkings' else 'not_applicable',
                })
                continue
            if venue == 'draftkings':
                grade = _draftkings_grade(quote, risk) if quote is not None else paper.grade_quote(venue, None, risk)
                if quote is None:
                    grade = _blank_grade()
                limit_value, limit_status = draftkings_limit(quote)
                limit_check = limit_against_risk(limit_value, limit_status, risk)
            else:
                grade = _exchange_grade(venue, quote, risk) if quote is not None else _blank_grade()
            graded.append({
                'venue': venue,
                'side': side,
                'quote': quote,
                'grade': grade,
                'ot': ot_label(quote),
                'limit': limit_value,
                'limit_status': limit_status,
                'limit_vs_risk': limit_check,
            })
    return graded


def choose_pick(graded: list[dict], ranges: dict, rule: dict) -> dict | None:
    """One pick: the best eligible price for one outcome. None is a pass."""
    found = []
    for row in graded:
        grade = row['grade']
        low, _high, reliable = ranges.get(row['side'], (None, None, False))
        if not grade['has_quote'] or grade['ungraded'] or grade['break_even'] is None:
            continue
        if row['ot'] is None or not reliable or low is None:
            continue
        if row['venue'] == 'draftkings' and row['limit_vs_risk'] != 'above_or_equal':
            continue
        gap = low - grade['break_even']
        if gap < rule['buffer']:
            continue
        found.append((gap, row['venue'], row['side'], row, low))
    if not found:
        return None
    found.sort(key=lambda item: (-item[0], item[1], item[2]))
    gap, _venue, _side, row, low = found[0]
    return {'row': row, 'gap': gap, 'low': low}


def _match_groups(games, quotes, forecasts):
    by_id = {game['game_id']: game for game in games}
    by_pair = defaultdict(list)
    for game in games:
        by_pair[(game['home'], game['away'])].append(game)
    quote_groups = defaultdict(list)
    forecast_groups = defaultdict(list)
    slate_ids = {}
    ignored_international = 0
    lineup_fields = []
    for quote in quotes:
        for key, value in quote.items():
            if any(token in str(key).lower() for token in LINEUP_TOKENS) and value not in (None, '', [], {}):
                lineup_fields.append(str(key))
        venue = str(quote.get('venue') or '').strip().lower()
        if venue in {'polymarket', 'polymarket_intl', 'polymarket_international'}:
            ignored_international += 1
            continue
        if venue not in VENUES:
            continue
        game, _reason = paper.match_to_game(quote, by_id, by_pair)
        if game is None:
            continue
        prepared = paper._prepare_quote(quote, game)
        if prepared is None:
            continue
        quote_groups[game['game_id']].append(prepared)
        slate_ids.setdefault(game['game_id'], str(quote.get('game_id') or ''))
    wanted = {PICK, PAGE, seeds.PRIMARY_VARIANT}
    for forecast in forecasts:
        name = str(forecast.get('model_name') or '')
        if name not in wanted:
            continue
        game, _reason = paper.match_to_game(forecast, by_id, by_pair)
        if game is None:
            continue
        copied = dict(forecast)
        probability = paper._forecast_probability(copied, game)
        if probability is None:
            continue
        copied['home_win_prob'] = format(probability, 'f')
        forecast_groups[game['game_id']].append(copied)
    return quote_groups, forecast_groups, slate_ids, ignored_international, sorted(set(lineup_fields))


def _prepare_game(game, quote_rows, forecast_rows, rule):
    minutes = rule['decision_minutes_before_tip']
    selection = paper.select_decision(
        game['starts_at'], quote_rows, forecast_rows, minutes,
    )
    pick = selection['forecasts'].get(PICK)
    seed = selection['forecasts'].get(seeds.PRIMARY_VARIANT)
    page = selection['forecasts'].get(PAGE)
    tip = tip_time(game)
    close = draftkings_close(quote_rows, tip, rule['close_window_minutes_before_tip']) if tip is not None else None
    latest, two_sided = _last_dk_capture(quote_rows, tip if tip is not None else game['starts_at'])
    last_novig = None
    if two_sided is not None:
        home = [
            row for row in quote_rows
            if str(row.get('venue') or '').lower() == 'draftkings'
            and str(row.get('game_side') or row.get('side') or '') == 'home'
            and _capture(row, 'capture_utc') == two_sided
        ]
        away = [
            row for row in quote_rows
            if str(row.get('venue') or '').lower() == 'draftkings'
            and str(row.get('game_side') or row.get('side') or '') == 'away'
            and _capture(row, 'capture_utc') == two_sided
        ]
        if home and away:
            split = paper.no_vig(paper.draftkings_implied(home[-1]), paper.draftkings_implied(away[-1]))
            if split is not None:
                last_novig = split[0]
    label = None
    home = game.get('home_score')
    away = game.get('away_score')
    if home is not None and away is not None and home != away:
        label = 1 if home > away else 0
    pair = selection['quotes'].get('draftkings') or {}
    novig = None
    if pair.get('home') is not None and pair.get('away') is not None:
        split = paper.no_vig(paper.draftkings_implied(pair['home']), paper.draftkings_implied(pair['away']))
        if split is not None:
            novig = split[0]
    return {
        'game': game,
        'selection': selection,
        'decision_time': selection['decision_time'],
        'pick_probability': None if pick is None else pick['probability'],
        'seed_probability': None if seed is None else seed['probability'],
        'page_probability': None if page is None else page['probability'],
        'label': label,
        'tip': tip,
        'close': close,
        'last_dk': latest,
        'last_two_sided': two_sided,
        'last_novig': last_novig,
        'novig': novig,
        'block': paper.block_key(game['starts_at']) if game.get('starts_at') else None,
        'quote_rows': quote_rows,
        'entry_blocked': actual_tip_blocks_entry(game, selection['decision_time'], minutes),
    }


def _stamp_close(row: dict, close: dict | None) -> None:
    if close is None:
        return
    row['close_capture_utc'] = odds.iso(close['capture'])
    row['close_minutes_before_tip'] = _fmt(close['minutes_before_tip'])


def _comparable_close(pick_row, close) -> tuple[Decimal | None, Decimal | None, str | None]:
    if close is None:
        return None, None, CLOSE_MISSING
    entry_ot = pick_row['ot']
    close_ot = ot_label(close['home'])
    away_ot = ot_label(close['away'])
    if close_ot is None or away_ot is None or close_ot != away_ot:
        return None, None, 'the DraftKings close does not record a matching overtime treatment'
    if entry_ot != close_ot:
        return None, None, 'the entry and the DraftKings close do not have the same overtime treatment'
    if pick_row['side'] == 'home':
        p_win, p_loss = close['p_home'], close['p_away']
    else:
        p_win, p_loss = close['p_away'], close['p_home']
    return p_win, p_loss, None


def _ledger_shell(rule, game, slate_id, prepared) -> dict:
    return {
        'record': 'paper_ledger',
        'execution': 'not_executed',
        'places_bet': False,
        'live_recommendation': False,
        'role': 'paper',
        'counts_in_review': True,
        'backtest_rule_version': rule['backtest_rule_version'],
        'paper_rule_version': rule['paper_rule_version'],
        'buffer': _fmt(rule['buffer']),
        'paper_risk_usd': _fmt(rule['paper_risk_usd']),
        'flat_unit': _fmt(rule['flat_unit']),
        'close_window_minutes_before_tip': rule['close_window_minutes_before_tip'],
        'effective_tip_utc': None if prepared['tip'] is None else odds.iso(prepared['tip']),
        'entry_status': 'ineligible_actual_tip_earlier' if prepared.get('entry_blocked') else 'eligible',
        'game_id': game['game_id'],
        'slate_game_id': slate_id,
        'starts_at_utc': odds.iso(game['starts_at']),
        'decision_time_utc': None if prepared['decision_time'] is None else odds.iso(prepared['decision_time']),
        'block': prepared['block'],
        'action': 'pass',
        'side': None,
        'venue': None,
        'probability_low': None,
        'probability_high': None,
        'break_even': None,
        'gap': None,
        'fee': None,
        'vwap': None,
        'available_size': None,
        'draftkings_limit': None,
        'draftkings_limit_status': 'unknown',
        'draftkings_limit_vs_risk': 'unknown',
        'contracts': None,
        'cash_usd': None,
        'win_usd': None,
        'loss_usd': None,
        'win_units': None,
        'loss_units': None,
        'net_usd': None,
        'fill': None,
        'result': 'unsettled',
        'net_per_unit': None,
        'clv_per_unit': None,
        'clv_reason': None,
        'p_close_win': None,
        'p_close_loss': None,
        'close_capture_utc': None,
        'close_minutes_before_tip': None,
        'reasons': [],
        'blend_weight': None,
        'comparisons': [],
    }


def build_ledger(games, quotes, forecasts, features, logistic, rule: dict) -> dict:
    """Score the forward window. Does not write the rule file."""
    if features is not None and len(features) > 0:
        import nba_models as models
        models.assert_verified_scoring_frame(features)
    quote_groups, forecast_groups, slate_ids, ignored_international, lineup_fields = _match_groups(
        games, quotes, forecasts,
    )
    considered = []
    for game in games:
        if not in_version(game, rule):
            continue
        if game['game_id'] not in quote_groups and game['game_id'] not in forecast_groups:
            continue
        prepared = _prepare_game(
            game, quote_groups.get(game['game_id'], []), forecast_groups.get(game['game_id'], []), rule,
        )
        if features is not None and logistic is not None and prepared['decision_time'] is not None:
            prepared['logistic_probability'] = paper._logistic_at(
                features, logistic, game, prepared['decision_time'], rule['decision_minutes_before_tip'],
            )
        else:
            prepared['logistic_probability'] = None
        considered.append(prepared)
    considered.sort(key=lambda row: (
        row['decision_time'] or seeds.as_utc(row['game']['starts_at']),
        row['game']['game_id'],
    ))
    blocks = []
    for row in considered:
        if not blocks or blocks[-1]['block'] != row['block']:
            blocks.append({'block': row['block'], 'rows': []})
        blocks[-1]['rows'].append(row)

    shape = _paper_shape(rule)
    ledger = []
    weights = []
    for block in blocks:
        times = [row['decision_time'] for row in block['rows'] if row['decision_time'] is not None]
        block_open = min(times) if times else None
        train = []
        if block_open is not None:
            for earlier in considered:
                available = earlier['game'].get('result_available_utc')
                if available is None or seeds.as_utc(available) >= block_open:
                    continue
                if earlier['label'] is None or earlier['pick_probability'] is None:
                    continue
                if earlier['block'] == block['block']:
                    continue
                train.append(earlier)
        blend_rows = [
            {
                'label': row['label'],
                'model': float(row['pick_probability']),
                'market': float(row['novig']),
            }
            for row in train
            if row['novig'] is not None and row['pick_probability'] is not None
        ]
        weight = paper.best_blend_weight(blend_rows, rule['blend_weights']) if blend_rows else None
        weights.append({'block': block['block'], 'weight': None if weight is None else _fmt(weight), 'train_games': len(train)})
        for prepared in block['rows']:
            game = prepared['game']
            row = _ledger_shell(rule, game, slate_ids.get(game['game_id']), prepared)
            row['blend_weight'] = None if weight is None else _fmt(weight)
            graded = _grade_sides(prepared['selection'], rule)
            ranges = {}
            for side in ('home', 'away'):
                point = prepared['pick_probability']
                if point is not None and side == 'away':
                    point = Decimal(1) - point
                low, high, reliable, note = paper.probability_range(point, _history_pairs(train, side), shape)
                ranges[side] = (low, high, reliable, note)
            comparisons = []
            for item in graded:
                low, high, reliable, _note = ranges[item['side']]
                comparisons.append({
                    'venue': item['venue'],
                    'side': item['side'],
                    'break_even': _fmt(item['grade']['break_even']),
                    'ungraded': item['grade']['ungraded'],
                    'reasons': list(item['grade']['ungradable_reasons']),
                    'ot': item['ot'],
                    'limit': item['limit'],
                    'limit_status': item['limit_status'],
                    'limit_vs_risk': item['limit_vs_risk'],
                    'contracts': _fmt(item['grade'].get('contracts')),
                    'cash_usd': _fmt(item['grade'].get('cash_usd')),
                    'range_reliable': reliable,
                    'probability_low': _fmt(low) if reliable else None,
                    'probability_high': _fmt(high) if reliable else None,
                    'chosen': False,
                })
            home_limit = next((item for item in graded if item['venue'] == 'draftkings' and item['side'] == 'home'), None)
            if home_limit is not None:
                row['draftkings_limit'] = home_limit['limit']
                row['draftkings_limit_status'] = home_limit['limit_status']
                row['draftkings_limit_vs_risk'] = home_limit['limit_vs_risk']
            home_low, home_high, home_reliable, _home_note = ranges['home']
            if home_reliable:
                row['probability_low'] = _fmt(home_low)
                row['probability_high'] = _fmt(home_high)
            chosen = choose_pick(
                graded,
                {side: (values[0], values[1], values[2]) for side, values in ranges.items()},
                rule,
            )
            if prepared.get('entry_blocked'):
                row['reasons'] = ['ineligible_actual_tip_earlier']
                row['action'] = 'pass'
                row['execution'] = 'not_executed'
                row['result'] = 'unsettled'
            elif prepared['decision_time'] is None:
                row['reasons'] = ['no_eligible_snapshot']
            elif prepared['pick_probability'] is None:
                row['reasons'] = ['no_pick_engine_forecast']
            elif chosen is None:
                notes = []
                if all(not values[2] for values in ranges.values()):
                    notes.append('model_range_insufficient')
                if all(not item['grade']['has_quote'] for item in graded):
                    notes.append('no_eligible_quote')
                elif all(item['grade']['ungraded'] or item['ot'] is None for item in graded if item['grade']['has_quote']):
                    notes.append('ungradable_price')
                else:
                    notes.append('failed_edge_check')
                row['reasons'] = notes
            else:
                pick = chosen['row']
                grade = pick['grade']
                low, high, _reliable, _note = ranges[pick['side']]
                row['action'] = 'pick'
                row['execution'] = 'simulated'
                row['side'] = pick['side']
                row['venue'] = pick['venue']
                row['probability_low'] = _fmt(low)
                row['probability_high'] = _fmt(high)
                row['break_even'] = _fmt(grade['break_even'])
                row['gap'] = _fmt(chosen['gap'])
                row['fee'] = _fmt(grade['fee'])
                row['vwap'] = _fmt(grade['vwap'])
                row['available_size'] = _fmt(grade['available_size'])
                row['contracts'] = _fmt(grade.get('contracts'))
                row['cash_usd'] = _fmt(grade.get('cash_usd'))
                row['win_usd'] = _fmt(grade.get('win_usd'))
                row['loss_usd'] = _fmt(grade.get('loss_usd'))
                row['win_units'] = _fmt(grade.get('win_units'))
                row['loss_units'] = _fmt(grade.get('loss_units'))
                row['fill'] = 'simulated'
                for item in comparisons:
                    item['chosen'] = item['venue'] == pick['venue'] and item['side'] == pick['side']
                settled = settle(pick['side'], game, grade['break_even'])
                row['result'] = settled['result']
                row['exception'] = settled['exception']
                if settled['result'] == 'win':
                    row['net_usd'] = grade['win_usd']
                    row['net_per_unit'] = grade['win_units']
                elif settled['result'] == 'loss':
                    row['net_usd'] = -grade['loss_usd']
                    row['net_per_unit'] = -grade['loss_units']
                elif settled['result'] in {'push', 'void'}:
                    row['net_usd'] = Decimal(0)
                    row['net_per_unit'] = Decimal(0)
                if settled['result'] in {'win', 'loss'}:
                    p_win, p_loss, reason = _comparable_close(pick, prepared['close'])
                    if reason:
                        row['clv_reason'] = reason
                    else:
                        value, value_reason = closing_value(
                            p_win, p_loss, grade['win_units'], grade['loss_units'],
                        )
                        row['clv_per_unit'] = value
                        row['clv_reason'] = value_reason
                        row['p_close_win'] = p_win
                        row['p_close_loss'] = p_loss
                        _stamp_close(row, prepared['close'])
                elif settled['result'] in {'push', 'void'}:
                    row['clv_reason'] = 'closing value is only for a two-outcome win or loss'
                else:
                    p_win, p_loss, reason = _comparable_close(pick, prepared['close'])
                    if reason:
                        row['clv_reason'] = reason
                    else:
                        value, value_reason = closing_value(
                            p_win, p_loss, grade['win_units'], grade['loss_units'],
                        )
                        row['clv_per_unit'] = value
                        row['clv_reason'] = value_reason
                        row['p_close_win'] = p_win
                        row['p_close_loss'] = p_loss
                        _stamp_close(row, prepared['close'])
            row['comparisons'] = comparisons
            row['pick_probability'] = _fmt(prepared['pick_probability'])
            row['seed_probability'] = _fmt(prepared['seed_probability'])
            row['page_probability'] = _fmt(prepared['page_probability'])
            row['logistic_probability'] = _fmt(prepared['logistic_probability'])
            row['label'] = prepared['label']
            row['timing_basis'] = 'observed' if game.get('result_available_utc') is not None else None
            ledger.append(row)
            prepared['ledger'] = row

    return {
        'ledger': ledger,
        'weights': weights,
        'considered': considered,
        'ignored_international': ignored_international,
        'lineup_fields': lineup_fields,
        'rule': rule,
    }


def _nets(rows: list[dict]) -> list[Decimal]:
    return [
        row['net_per_unit'] for row in rows
        if row.get('action') == 'pick' and row.get('result') in {'win', 'loss', 'push'} and row.get('net_per_unit') is not None
    ]


def _money(value) -> Decimal:
    if value is None or value == '':
        return Decimal(0)
    return Decimal(str(value))


def roi_table(rows: list[dict]) -> dict:
    """Net dollars over cash actually risked. Net units stay a separate total.

    Voids are out. A push keeps its cash in the denominator and its net at zero.
    """
    paper_rows = [row for row in rows if row.get('role', 'paper') == 'paper']
    settled = [
        row for row in paper_rows
        if row.get('action') == 'pick' and row.get('result') in {'win', 'loss', 'push'}
    ]
    voids = [row for row in paper_rows if row.get('action') == 'pick' and row.get('result') == 'void']
    net = sum((_money(row.get('net_per_unit')) for row in settled), Decimal(0))
    net_usd = sum((_money(row.get('net_usd')) for row in settled), Decimal(0))
    cash = sum((_money(row.get('cash_usd')) for row in settled), Decimal(0))
    stake = Decimal(len(settled))
    by_venue = {}
    for venue in VENUES:
        group = [row for row in settled if row.get('venue') == venue]
        venue_net = sum((_money(row.get('net_per_unit')) for row in group), Decimal(0))
        venue_net_usd = sum((_money(row.get('net_usd')) for row in group), Decimal(0))
        venue_cash = sum((_money(row.get('cash_usd')) for row in group), Decimal(0))
        by_venue[venue] = {
            'picks': len(group),
            'stake_units': len(group),
            'net_units': venue_net,
            'net_usd': venue_net_usd,
            'cash_risked_usd': venue_cash,
            'roi': None if venue_cash == 0 else venue_net_usd / venue_cash,
        }
    ordered = sorted(settled, key=lambda row: (row.get('decision_time_utc') or '', row.get('game_id') or ''))
    return {
        'picks': len(settled),
        'voids': len(voids),
        'stake_units': stake,
        'net_units': net,
        'net_usd': net_usd,
        'cash_risked_usd': cash,
        'roi': None if cash == 0 else net_usd / cash,
        'by_venue': by_venue,
        'max_drawdown': max_drawdown([row['net_per_unit'] for row in ordered]),
        'longest_losing_streak': longest_losing_streak([row['net_per_unit'] for row in ordered]),
    }


def clv_table(rows: list[dict]) -> dict:
    paper_rows = [row for row in rows if row.get('role', 'paper') == 'paper' and row.get('action') == 'pick']
    by_venue = {}
    usable = [row for row in paper_rows if row.get('clv_per_unit') is not None]
    for venue in VENUES:
        group = [row for row in paper_rows if row.get('venue') == venue]
        closed = [row for row in group if row.get('clv_per_unit') is not None]
        by_venue[venue] = {
            'picks': len(group),
            'with_close': len(closed),
            'share': None if not group else Decimal(len(closed)) / Decimal(len(group)),
        }
    mean = None
    if usable:
        mean = sum((row['clv_per_unit'] for row in usable), Decimal(0)) / Decimal(len(usable))
    settled_closed = [
        row for row in usable
        if row.get('result') in {'win', 'loss'}
    ]
    weeks = list(dict.fromkeys(row['block'] for row in settled_closed))
    return {
        'picks': len(paper_rows),
        'with_close': len(usable),
        'share': None if not paper_rows else Decimal(len(usable)) / Decimal(len(paper_rows)),
        'mean': mean,
        'by_venue': by_venue,
        'settled_with_close': len(settled_closed),
        'weeks_with_close': len(weeks),
    }


def _bucket(minutes: Decimal) -> str:
    for low, high in CLOSE_BUCKETS[:-1]:
        if Decimal(low) <= minutes < Decimal(high):
            return f'{low} to {high}'
    return '25 to 30'


def _timing(minutes: list[Decimal]) -> dict:
    histogram = {f'{low} to {high}': 0 for low, high in CLOSE_BUCKETS}
    if not minutes:
        return {'count': 0, 'min': None, 'median': None, 'max': None, 'histogram': histogram}
    ordered = sorted(minutes)
    count = len(ordered)
    if count % 2:
        median = ordered[count // 2]
    else:
        median = (ordered[count // 2 - 1] + ordered[count // 2]) / Decimal(2)
    for value in ordered:
        histogram[_bucket(value)] += 1
    return {'count': count, 'min': ordered[0], 'median': median, 'max': ordered[-1], 'histogram': histogram}


def close_timing(rows: list[dict]) -> dict:
    """Minutes before tip for usable closes on paper picks, overall and by venue."""
    picks = [
        row for row in rows
        if row.get('role', 'paper') == 'paper'
        and row.get('action') == 'pick'
        and row.get('close_minutes_before_tip') is not None
    ]
    by_venue = {}
    for venue in VENUES:
        group = [Decimal(row['close_minutes_before_tip']) for row in picks if row.get('venue') == venue]
        by_venue[venue] = _timing(group)
    return {
        'overall': _timing([Decimal(row['close_minutes_before_tip']) for row in picks]),
        'by_venue': by_venue,
    }


def forecast_scores(rows: list[dict]) -> dict:
    """Brier and log loss on verified games, including games that were passed."""
    def pack(key):
        labels = []
        probs = []
        for row in rows:
            if row.get('role', 'paper') != 'paper' or row.get('label') is None or row.get(key) is None:
                continue
            labels.append(row['label'])
            probs.append(float(row[key]))
        return {
            'games': len(labels),
            'includes_passes': True,
            'log_loss': comparison.log_loss(labels, probs) if labels else None,
            'brier': comparison.brier(labels, probs) if labels else None,
        }
    shared_labels = []
    shared = {PICK: [], seeds.PRIMARY_VARIANT: [], 'logistic': []}
    for row in rows:
        if row.get('role', 'paper') != 'paper' or row.get('label') is None:
            continue
        if None in (row.get('pick_probability'), row.get('seed_probability'), row.get('logistic_probability')):
            continue
        shared_labels.append(row['label'])
        shared[PICK].append(float(row['pick_probability']))
        shared[seeds.PRIMARY_VARIANT].append(float(row['seed_probability']))
        shared['logistic'].append(float(row['logistic_probability']))
    shared_out = {}
    for name, probs in shared.items():
        shared_out[name] = {
            'games': len(shared_labels),
            'includes_passes': True,
            'log_loss': comparison.log_loss(shared_labels, probs) if shared_labels else None,
            'brier': comparison.brier(shared_labels, probs) if shared_labels else None,
        }
    return {
        'pick_engine': pack('pick_probability'),
        'page': pack('page_probability'),
        'shared': shared_out,
    }


def _without_top(rows: list[dict]) -> tuple[list[dict], list[dict]]:
    closed = [
        row for row in rows
        if row.get('action') == 'pick' and row.get('result') in {'win', 'loss'} and row.get('clv_per_unit') is not None
    ]
    if not closed:
        return rows, rows
    top_pick = max(closed, key=lambda row: row['clv_per_unit'])
    by_week = defaultdict(lambda: Decimal(0))
    for row in closed:
        by_week[row['block']] += row['clv_per_unit']
    top_week = max(by_week, key=lambda week: by_week[week])
    no_pick = [row for row in rows if row.get('game_id') != top_pick.get('game_id')]
    no_week = [row for row in rows if row.get('block') != top_week]
    return no_pick, no_week


def _interval_positive(table: dict, clv: dict) -> tuple[bool, bool]:
    return _positive(clv.get('mean') and float(clv['mean'])), _positive(table.get('roi') and float(table['roi']))


def concentration(rows: list[dict], rule: dict) -> bool:
    """True when dropping the top pick or the top week removes the positive result."""
    def positive(subset):
        sample = [row for row in subset if row.get('role', 'paper') == 'paper']
        returns = roi_table(sample)
        closes = clv_table(sample)
        boots = bootstrap_weeks(sample, rule['bootstrap_seed'], min(rule['bootstrap_draws'], 200))
        clv_low = boots.get('clv_low')
        roi_low = boots.get('roi_low')
        if clv_low is None and closes['mean'] is not None:
            clv_low = float(closes['mean'])
        if roi_low is None and returns['roi'] is not None:
            roi_low = float(returns['roi'])
        return _positive(clv_low) and _positive(roi_low)
    no_pick, no_week = _without_top(rows)
    if not no_pick or not no_week:
        return False
    return not positive(no_pick) or not positive(no_week)


def sensitivity(rows: list[dict], rule: dict) -> dict:
    picks = [row for row in rows if row.get('role', 'paper') == 'paper' and row.get('action') == 'pick']
    worse = []
    for cents in rule['worse_entry']:
        kept = 0
        for row in picks:
            if row.get('break_even') is None or row.get('probability_low') is None:
                continue
            shifted = Decimal(row['break_even']) + cents
            if Decimal(row['probability_low']) >= shifted + rule['buffer']:
                kept += 1
        worse.append({'cents': cents, 'picks_remaining': kept, 'picks': len(picks)})
    haircut = rule['depth_haircut']
    kept = 0
    unknown = 0
    risk = rule['paper_risk_usd']
    for row in picks:
        if row.get('venue') == 'draftkings':
            if row.get('draftkings_limit_vs_risk') == 'unknown':
                unknown += 1
                continue
            limit = _as_decimal(row.get('draftkings_limit'))
            if limit is not None and limit * haircut >= risk:
                kept += 1
            continue
        size = _as_decimal(row.get('available_size'))
        needed = _as_decimal(row.get('contracts'))
        if size is None or needed is None:
            unknown += 1
            continue
        if size * haircut >= needed:
            kept += 1
    return {'worse_entry': worse, 'depth_haircut': haircut, 'depth_remaining': kept, 'depth_unknown': unknown, 'picks': len(picks)}


def missing_close_report(built: dict, rule: dict) -> dict:
    window = timedelta(minutes=rule['close_window_minutes_before_tip'])
    buckets = {
        'no_draftkings_quote': 0,
        'last_quote_older_than_window': 0,
        'quote_inside_window_but_not_two_sided': 0,
        'two_sided_but_overtime_does_not_match': 0,
        'usable': 0,
    }
    volatile_games = 0
    volatile_missing = 0
    move = rule['volatile_move']
    for prepared in built['considered']:
        game = prepared['game']
        start = prepared.get('tip') or seeds.as_utc(game['starts_at'])
        close = prepared['close']
        latest = prepared['last_dk']
        two_sided = prepared['last_two_sided']
        entry_ot = None
        ledger = prepared.get('ledger') or {}
        if ledger.get('venue'):
            entry_ot = next(
                (item.get('ot') for item in ledger.get('comparisons') or [] if item.get('chosen')),
                None,
            )
        if close is not None and (entry_ot is None or ot_label(close['home']) == entry_ot):
            buckets['usable'] += 1
            close_missing = False
        elif close is not None:
            buckets['two_sided_but_overtime_does_not_match'] += 1
            close_missing = True
        elif latest is None:
            buckets['no_draftkings_quote'] += 1
            close_missing = True
        elif latest >= start - window and (two_sided is None or two_sided < start - window):
            buckets['quote_inside_window_but_not_two_sided'] += 1
            close_missing = True
        else:
            buckets['last_quote_older_than_window'] += 1
            close_missing = True
        later_price = close['p_home'] if close is not None else prepared.get('last_novig')
        if prepared['novig'] is not None and later_price is not None and abs(prepared['novig'] - later_price) >= move:
            volatile_games += 1
            if close_missing:
                volatile_missing += 1
    return {
        'games': len(built['considered']),
        'buckets': buckets,
        'lineup_fields': built['lineup_fields'],
        'volatile_games': volatile_games,
        'volatile_missing': volatile_missing,
        'volatile_move': rule['volatile_move'],
    }


def summarize(built: dict) -> dict:
    rule = built['rule']
    rows = relabel(built['ledger'], rule['backtest_rule_version'])
    returns = roi_table(rows)
    closes = clv_table(rows)
    scores = forecast_scores(rows)
    boots = bootstrap_weeks(
        [row for row in rows if row.get('role') == 'paper'],
        rule['bootstrap_seed'],
        rule['bootstrap_draws'],
    )
    paths = resample_drawdowns(
        [row for row in rows if row.get('role') == 'paper'],
        rule['drawdown_block_weeks'],
        rule['drawdown_draws'],
        rule['bootstrap_seed'],
    )
    concentrated = False
    if closes['settled_with_close'] >= rule['review_min_settled_with_close']:
        concentrated = concentration(rows, rule)
    review = formal_review({
        'settled_with_close': closes['settled_with_close'],
        'weeks_with_close': closes['weeks_with_close'],
        'clv_low': boots.get('clv_low'),
        'roi_low': boots.get('roi_low'),
        'concentrated': concentrated,
    }, rule)
    return {
        'rule': rule,
        'rows': rows,
        'roi': returns,
        'clv': closes,
        'close_timing': close_timing(rows),
        'scores': scores,
        'bootstrap': boots,
        'drawdowns': paths,
        'review': review,
        'sensitivity': sensitivity(rows, rule),
        'missing_close': missing_close_report(built, rule),
        'weights': built['weights'],
        'ignored_international': built['ignored_international'],
    }


def _render_timing(timing: dict | None) -> list[str]:
    if not timing:
        return []
    lines = ['Minutes before tip for each usable close on a paper pick. Buckets are 5 minutes.']

    def one(label, block):
        lines.append(
            f"  {label}: count {block['count']}, min {_num(block['min'])}, "
            f"median {_num(block['median'])}, max {_num(block['max'])}."
        )
        for name, count in block['histogram'].items():
            lines.append(f"    {name} minutes: {count}.")

    one('overall', timing['overall'])
    lines.append('  By venue of the pick:')
    for venue, block in timing['by_venue'].items():
        one(venue, block)
    return lines


def _num(value) -> str:
    if value is None:
        return 'n/a'
    if isinstance(value, Decimal):
        return f'{value:.4f}'
    if isinstance(value, float):
        return f'{value:.4f}'
    return str(value)


def render_report(summary: dict) -> str:
    rule = summary['rule']
    roi = summary['roi']
    clv = summary['clv']
    review = summary['review']
    lines = [
        'NBA moneyline paper backtest',
        '',
        'This is a paper backtest. It does not place a bet. ' + NOT_LIVE,
        '',
        f"Rule {rule['backtest_rule_version']}. Paper selection rule {rule['paper_rule_version']}.",
        'The buffer is 2 percentage points. One paper unit risks '
        f"{rule['paper_risk_usd']} dollars. Exchange contracts are the largest whole count whose "
        'walked cost plus fees stays within that cash. DraftKings risks the same cash at the posted price. '
        'Every fill is simulated.',
        'Entry uses the earlier of the scheduled tip and a recorded actual tip. '
        'A captured decision that is inside 60 minutes of that earlier tip is kept for audit and marked '
        'ineligible_actual_tip_earlier. It is not a pick and it is left out of the return and closing value.',
        'Tip time is the earlier of the scheduled tip and a recorded actual tip, when both exist.',
        f"The close is the last DraftKings two-sided snapshot from {rule['close_window_minutes_before_tip']} "
        'minutes before that tip up to, but not including, the tip. Both sides come from that one snapshot.',
        f"Forward test starts at {odds.iso(rule['effective'])}.",
        f"Rule file sha256: {rule['sha256']}.",
        'This run reads that rule and does not change it. A later change is a new version. '
        'Older rows stay on the version that scored them and are research under the new version.',
        '',
        'Each game is judged once, at the latest saved snapshot that is still at least 60 minutes before tip. '
        'The calibration and the blend weight are frozen from earlier verified games whose results were already recorded, then the week is scored without refitting.',
        ASSUMED,
        '',
        review['text'],
        '',
        'Closing value is the early test. It uses the last DraftKings two-sided no-vig price in the closing window, '
        'on the same side, with the same overtime treatment. A missing close skips that comparison. '
        'The settled result still counts in the return.',
        f"Picks: {clv['picks']}. Picks with a usable close: {clv['with_close']}. "
        f"Share: {_num(clv['share'])}. Mean closing value per unit: {_num(clv['mean'])}.",
        f"Settled wins and losses with a usable close: {clv['settled_with_close']}. Weeks: {clv['weeks_with_close']}.",
    ]
    for venue in VENUES:
        block = clv['by_venue'][venue]
        lines.append(
            f"  {venue}: picks {block['picks']}, with a usable close {block['with_close']}, share {_num(block['share'])}."
        )
    lines.extend(_render_timing(summary.get('close_timing')))
    lines.append('')
    lines.append(
        'Net units are the profit measured in units of the 100 dollar risk. '
        'ROI is separate: total net profit in dollars divided by the cash actually risked, '
        'premium plus fees on each fill. A void is left out of both. A push keeps its cash in the '
        'ROI denominator and its net at zero.'
    )
    lines.append(
        f"Settled picks: {roi['picks']}. Voids: {roi['voids']}. "
        f"Net units: {_num(roi['net_units'])}. "
        f"Net dollars: {_num(roi.get('net_usd'))}. "
        f"Cash risked: {_num(roi.get('cash_risked_usd'))}. "
        f"ROI (net dollars / cash risked): {_num(roi['roi'])}."
    )
    lines.append(
        f"Max drawdown from a previous high: {_num(roi['max_drawdown'])} units. "
        f"Longest losing streak: {roi['longest_losing_streak']}."
    )
    for venue in VENUES:
        block = roi['by_venue'][venue]
        lines.append(
            f"  {venue}: picks {block['picks']}, net units {_num(block['net_units'])}, "
            f"net dollars {_num(block.get('net_usd'))}, cash risked {_num(block.get('cash_risked_usd'))}, "
            f"ROI {_num(block['roi'])}."
        )
    lines.append('')
    lines.append('Forecast scores on verified games, including games that were passed.')
    pick = summary['scores']['pick_engine']
    lines.append(
        f"Pick-engine Elo: games {pick['games']}, log loss {_num(pick['log_loss'])}, brier {_num(pick['brier'])}."
    )
    lines.append('Shared sample (pick-engine, 24-hour seed, and logistic on the same games):')
    for name, block in summary['scores']['shared'].items():
        lines.append(
            f"  {name}: games {block['games']}, log loss {_num(block['log_loss'])}, brier {_num(block['brier'])}."
        )
    lines.append('')
    boots = summary['bootstrap']
    lines.append('Uncertainty. Weeks are resampled with replacement. ' + boots.get('note', CHANGING_MARKET))
    if boots.get('status') != 'ok':
        lines.append('There are not two settled weeks, so the ranges are not computed.')
    else:
        lines.append(
            f"Closing value per unit, 95% range: {_num(boots.get('clv_low'))} to {_num(boots.get('clv_high'))} "
            f"({boots.get('clv_draws')} draws had a close)."
        )
        lines.append(f"Return, 95% range: {_num(boots.get('roi_low'))} to {_num(boots.get('roi_high'))}.")
    paths = summary['drawdowns']
    lines.append(
        'Drawdown paths resample consecutive multi-week blocks and keep the order inside each block. '
        + paths.get('note', CHANGING_MARKET)
    )
    if paths.get('status') != 'ok':
        lines.append('There are not enough settled weeks to build those paths.')
    else:
        lines.append(
            f"Ending units, 95% range: {_num(paths.get('ending_low'))} to {_num(paths.get('ending_high'))}."
        )
        lines.append(
            f"Max drawdown, 95% range: {_num(paths.get('drawdown_low'))} to {_num(paths.get('drawdown_high'))}."
        )
        lines.append(
            f"Longest losing streak, 95% range: {_num(paths.get('streak_low'))} to {_num(paths.get('streak_high'))}."
        )
    lines.append('')
    sense = summary['sensitivity']
    lines.append('Sensitivity. These checks do not change the frozen rule.')
    if sense['picks'] == 0:
        lines.append('There is no settled paper pick, so a worse price and a smaller book do not change a result.')
    for item in sense['worse_entry']:
        lines.append(
            f"Entry worse by {item['cents']} (added to the break-even): "
            f"{item['picks_remaining']} of {item['picks']} picks would still clear the buffer."
        )
    lines.append(
        f"Usable depth cut to {sense['depth_haircut']} of the displayed size: "
        f"{sense['depth_remaining']} picks would still cover the stake. "
        f"Unknown displayed size: {sense['depth_unknown']}."
    )
    lines.append('')
    missing = summary['missing_close']
    lines.append('Missing closes, on games that had a decision snapshot.')
    lines.append(f"Games: {missing['games']}.")
    for name, count in missing['buckets'].items():
        lines.append(f"  {name.replace('_', ' ')}: {count}.")
    if missing['lineup_fields']:
        lines.append('Lineup or injury fields found: ' + ', '.join(missing['lineup_fields']) + '.')
    else:
        lines.append('Lineup news is not in the saved quotes, so missing closes cannot be tied to a late lineup.')
    lines.append(
        f"Games with a price move of at least {missing['volatile_move']} between the decision no-vig price "
        f"and a later price: {missing['volatile_games']}. Of those, missing a fresh close: {missing['volatile_missing']}."
    )
    if summary['weights']:
        lines.append('')
        lines.append('Frozen blend weight by week. Market-only is weight 0. The weight is not refit during the week.')
        for item in summary['weights']:
            lines.append(f"  {item['block']}: weight {item['weight'] or 'n/a'}, earlier games {item['train_games']}.")
    lines.append('')
    lines.append(f"International Polymarket rows ignored: {summary['ignored_international']}.")
    lines.append(NOT_LIVE)
    lines.append('')
    return '\n'.join(lines)


def write_ledger(path: Path, rule: dict, rows: list[dict]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    header = {
        'record': 'backtest_rule',
        'places_bet': False,
        'live_recommendation': False,
        'execution': 'simulated',
        'backtest_rule_version': rule['backtest_rule_version'],
        'buffer': _fmt(rule['buffer']),
        'paper_risk_usd': _fmt(rule['paper_risk_usd']),
        'flat_unit': _fmt(rule['flat_unit']),
        'close_window_minutes_before_tip': rule['close_window_minutes_before_tip'],
        'rule_sha256': rule['sha256'],
        'note': 'Paper ledger only. This file does not place a bet and it is not a live recommendation.',
    }
    lines = [json.dumps(header, sort_keys=True, separators=(',', ':'))]
    skip = {'pick_probability', 'seed_probability', 'page_probability', 'logistic_probability', 'label'}
    for row in rows:
        public = {}
        for key, value in row.items():
            if key in skip:
                continue
            if isinstance(value, Decimal):
                public[key] = format(value, 'f')
            else:
                public[key] = value
        lines.append(json.dumps(public, sort_keys=True, separators=(',', ':')))
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8')


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Paper NBA moneyline backtest. Not a live recommendation.')
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--out', type=Path, default=None)
    parser.add_argument('--ledger', type=Path, default=None)
    parser.add_argument('--root', type=Path, default=None)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    root = Path(args.root) if args.root else repo_root()
    rule = load_rule(rule_path(root))
    games = feat.load_games(root / 'data' / 'nba' / 'games.csv')
    import pandas as pd
    features = pd.read_csv(
        root / 'data' / 'nba' / 'verified_timing' / 'nba_features.csv',
        dtype={'game_id': str, 'home_team': str, 'away_team': str},
    )
    _manifest, logistic = paper.load_logistic(root / 'data' / 'nba' / 'models')
    quotes = paper.load_quotes(args.history_dir)
    forecasts = comparison.load_forecast_rows(args.history_dir)
    built = build_ledger(games, quotes, forecasts, features, logistic, rule)
    summary = summarize(built)
    text = render_report(summary)
    print(text, end='')
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding='utf-8')
    ledger_path = args.ledger or (root / 'data' / 'nba' / 'backtest' / 'ledger.jsonl')
    write_ledger(ledger_path, rule, summary['rows'])
    return 0


if __name__ == '__main__':
    sys.exit(main())
