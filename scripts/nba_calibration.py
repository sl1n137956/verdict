#!/usr/bin/env python3
"""Paper calibration and price check for NBA moneylines.

This does not place a bet, publish a pick, or change the live Elo. It reads
the frozen paper rule in data/nba/paper/rule.json and does not tune it.

A game is judged once, from the latest quote snapshot that is still at least
60 minutes before the listed tip. That snapshot is the quote rows' run_id.
A forecast run_id is not a snapshot and cannot replace those quotes. The
forecast used for the decision has that same recorded run_id. A quote from
an earlier run is not carried forward. Closing quotes are stored and are
not used for that decision.
A final counts only when result_available_utc is already before the decision
or the block opening. Verified scores use observed result_available_utc only.

Fee formulas, used only when the saved quote contains the inputs they need:

Kalshi taker fee, fee_type quadratic or quadratic_with_maker_fees.
Buying the displayed ask takes liquidity, so the taker formula applies.
The maker rate is not used for that buy.
  fees = round up to the next cent of (M × 0.07 × C × P × (1 − P))
The general table in the July 7, 2026 schedule is in cents. One contract at
$0.50 is a $0.02 fee. That is the table this function reproduces.
  https://kalshi.com/docs/kalshi-fee-schedule.pdf
fee_type names:
  https://docs.kalshi.com/api-reference/market/get-series

Polymarket US standard fee, only when the saved quote says the coefficient
is the one that applies (coefficient_applies). Otherwise the row is ungraded,
because the public schedule depends on channel and trailing volume.
  Fee = Θ × C × p × (1 − p), nearest cent, half to even.
  https://docs.polymarket.us/fees.md

DraftKings payout is the posted American price. No second fee is added.
The no-vig number is a separate benchmark and does not set the payout.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_EVEN
from pathlib import Path

import compare_nba_models as comparison
import build_nba_features as feat
import collect_odds as odds
import nba_models as models
import nba_seed_elo as seeds


PICK_ENGINE = comparison.LIVE_MODEL_DEFAULT
PAGE_MODEL = comparison.PAGE_MODEL
VENUES = ('draftkings', 'kalshi', 'polymarket_us')
KALSHI_TAKER_TYPES = ('quadratic', 'quadratic_with_maker_fees')
# Fields a full book would use. The saved quotes are checked for these names.
DEPTH_FIELDS = (
    'ask_levels', 'bid_levels', 'levels', 'asks', 'bids', 'depth',
    'orderbook', 'yes_dollars', 'no_dollars',
)
TOP_FIELDS = ('best_bid', 'best_ask', 'bid_size', 'ask_size')
OT_EXPLICIT = {'explicit'}
OT_MISMATCH = {'excluded', 'regulation', 'regulation_only', 'rejected'}

NO_CORRECTION = (
    'There isn\'t enough evidence to learn a correction. '
    'The probabilities below are the raw model outputs, next to the market benchmark.'
)
NO_ADDED_VALUE = 'The model has not shown added value.'
ASSUMED_TIMING = (
    'The 6-hour and 24-hour history files use an assumed delay, not an observed result time. '
    'This report does not score them. They are not a live check.'
)
PAPER_BANNER = (
    'This is a paper check. It does not place a bet, recommend a live bet, or promise a profit.'
)


def repo_root() -> Path:
    return seeds.repo_root()


def rule_path(root: Path | None = None) -> Path:
    return (root or repo_root()) / 'data' / 'nba' / 'paper' / 'rule.json'


def load_rule(path: Path | None = None) -> dict:
    """Read the frozen rule. This function does not write the file."""
    path = Path(path) if path else rule_path()
    payload = path.read_bytes()
    data = json.loads(payload)
    if data.get('places_bet') is not False:
        raise RuntimeError('the paper rule must keep places_bet false')
    buffer = Decimal(str(data['buffer']))
    stake = Decimal(str(data['stake_contracts']))
    minutes = int(data['decision_minutes_before_tip'])
    if buffer <= 0 or stake <= 0 or minutes < 60:
        raise RuntimeError('paper rule buffer, stake, or cutoff is not usable')
    bands = [(Decimal(str(lo)), Decimal(str(hi))) for lo, hi in data['bands']]
    weights = [Decimal(str(item)) for item in data['blend_weights']]
    if not bands or any(lo >= hi or lo < 0 or hi > 1 for lo, hi in bands):
        raise RuntimeError('paper rule bands are not usable')
    if Decimal('0') not in weights or any(item < 0 or item > 1 for item in weights):
        raise RuntimeError('paper rule blend weights must include the market-only weight 0')
    return {
        'paper_rule_version': str(data['paper_rule_version']),
        'places_bet': False,
        'buffer': buffer,
        'stake_contracts': stake,
        'decision_minutes_before_tip': minutes,
        'bands': bands,
        'min_band_games': int(data['min_band_games']),
        'min_games_to_learn_a_correction': int(data['min_games_to_learn_a_correction']),
        'blend_weights': weights,
        'wilson_z': Decimal(str(data['wilson_z'])),
        'quote_source': str(data.get('quote_source') or 'selected_snapshot_only'),
        'snapshot_id_field': str(data.get('snapshot_id_field') or 'run_id'),
        'sha256': hashlib.sha256(payload).hexdigest(),
        'path': str(path),
    }


def _decimal(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, str) and not value.strip():
        return None
    try:
        number = Decimal(str(value))
    except Exception:
        return None
    if not number.is_finite():
        return None
    return number


def _capture(row: dict, key: str):
    return odds.parse_time(row.get(key))


def deadline(start, minutes: int):
    return seeds.as_utc(start) - timedelta(minutes=int(minutes))


def at_or_before_deadline(capture, start, minutes: int) -> bool:
    """True when the capture is at least `minutes` before the listed tip."""
    if capture is None or start is None:
        return False
    return seeds.as_utc(capture) <= deadline(start, minutes)


def no_vig(home_implied, away_implied):
    """Divide each side by the sum. Both inputs must come from one snapshot."""
    home = _decimal(home_implied)
    away = _decimal(away_implied)
    if home is None or away is None or home <= 0 or away <= 0:
        return None
    total = home + away
    if total <= 0:
        return None
    return home / total, away / total


def walk_asks(levels, stake):
    """Buy `stake` contracts, cheapest ask first. Price is the size-weighted average.

    `levels` is a list of (price, size). A level outside (0, 1) or with no size
    is skipped. If the book runs out, complete is false and nothing is filled
    for a grade.
    """
    stake = _decimal(stake)
    if stake is None or stake <= 0:
        raise ValueError('stake must be positive')
    book = []
    for level in levels or []:
        if isinstance(level, dict):
            price, size = level.get('price'), level.get('size')
        else:
            price, size = level[0], level[1]
        price = _decimal(price)
        size = _decimal(size)
        if price is None or size is None or price <= 0 or price >= 1 or size <= 0:
            continue
        book.append((price, size))
    book.sort(key=lambda item: (item[0], item[1]))
    remaining = stake
    premium = Decimal('0')
    filled = Decimal('0')
    used = []
    for price, size in book:
        take = size if size < remaining else remaining
        if take <= 0:
            continue
        premium += take * price
        filled += take
        remaining -= take
        used.append((price, take))
        if remaining <= 0:
            break
    complete = remaining <= 0 and filled > 0
    return {
        'filled': filled,
        'premium': premium,
        'vwap': (premium / filled) if filled > 0 else None,
        'complete': complete,
        'shortfall': remaining if remaining > 0 else Decimal('0'),
        'levels_used': used,
    }


def round_up_cent(amount: Decimal) -> Decimal:
    """Next cent. An amount that is already a whole cent stays put."""
    return amount.quantize(Decimal('0.01'), rounding=ROUND_CEILING)


def round_half_even_cent(amount: Decimal) -> Decimal:
    return amount.quantize(Decimal('0.01'), rounding=ROUND_HALF_EVEN)


def kalshi_taker_fee(contracts, price, multiplier) -> Decimal:
    """Taker fee from the July 7, 2026 Kalshi general table.

    fees = round up to the next cent of M × 0.07 × C × P × (1 − P).
    https://kalshi.com/docs/kalshi-fee-schedule.pdf
    """
    contracts = _decimal(contracts)
    price = _decimal(price)
    multiplier = _decimal(multiplier)
    if contracts is None or price is None or multiplier is None:
        raise ValueError('kalshi fee inputs are missing')
    if contracts <= 0 or price <= 0 or price >= 1 or multiplier < 0:
        raise ValueError('kalshi fee inputs are out of range')
    raw = multiplier * Decimal('0.07') * contracts * price * (Decimal('1') - price)
    return round_up_cent(raw)


def polymarket_us_fee(contracts, price, coefficient) -> Decimal:
    """Standard Polymarket US fee, nearest cent, half to even.

    Fee = Θ × C × p × (1 − p).
    https://docs.polymarket.us/fees.md
    """
    contracts = _decimal(contracts)
    price = _decimal(price)
    coefficient = _decimal(coefficient)
    if contracts is None or price is None or coefficient is None:
        raise ValueError('polymarket fee inputs are missing')
    if contracts <= 0 or price <= 0 or price >= 1:
        raise ValueError('polymarket fee inputs are out of range')
    raw = coefficient * contracts * price * (Decimal('1') - price)
    return round_half_even_cent(raw)


def binary_break_even(filled, premium, fee) -> Decimal | None:
    """Win probability where a $1-per-contract buy has zero expected value.

    Cost is the premium plus the fee. Payout is one dollar per filled contract.
    """
    filled = _decimal(filled)
    premium = _decimal(premium)
    fee = _decimal(fee)
    if filled is None or premium is None or fee is None or filled <= 0:
        return None
    if fee < 0 or premium <= 0:
        return None
    return (premium + fee) / filled


def draftkings_implied(quote: dict):
    """Implied probability of the posted American price. provider_timestamp is not read."""
    number = _decimal(quote.get('implied_prob'))
    if number is not None and number > 0 and number < 1:
        return number
    american = odds.american_price(quote.get('raw_price'))
    if american is None:
        return None
    parsed = odds.american_implied(american)
    number = _decimal(parsed)
    if number is None or number <= 0 or number >= 1:
        return None
    return number


def expected_return(probability, break_even):
    """Expected profit per dollar of cost. Zero when probability equals break-even."""
    probability = _decimal(probability)
    break_even = _decimal(break_even)
    if probability is None or break_even is None or break_even <= 0:
        return None
    return probability / break_even - Decimal('1')


def wilson_interval(wins: int, count: int, z) -> tuple[Decimal, Decimal] | None:
    """Wilson score interval. Ends are clipped to [0, 1]."""
    if count <= 0:
        return None
    z = float(z)
    proportion = wins / count
    z2 = z * z
    denom = 1.0 + z2 / count
    center = (proportion + z2 / (2.0 * count)) / denom
    margin = z * math.sqrt(proportion * (1.0 - proportion) / count + z2 / (4.0 * count * count)) / denom
    low = max(0.0, center - margin)
    high = min(1.0, center + margin)
    return Decimal(str(low)), Decimal(str(high))


def band_index(probability, bands) -> int | None:
    probability = _decimal(probability)
    if probability is None:
        return None
    last = len(bands) - 1
    for index, (low, high) in enumerate(bands):
        if index == last:
            if low <= probability <= high:
                return index
        elif low <= probability < high:
            return index
    return None


def calibration_bands(pairs, rule: dict) -> list[dict]:
    """pairs are (forecast, label). A band under the minimum count is insufficient."""
    rows = []
    last = len(rule['bands']) - 1
    for index, (low, high) in enumerate(rule['bands']):
        inside = []
        for forecast, label in pairs:
            forecast = _decimal(forecast)
            if forecast is None:
                continue
            if index == last:
                keep = low <= forecast <= high
            else:
                keep = low <= forecast < high
            if keep:
                inside.append((forecast, int(label)))
        count = len(inside)
        wins = sum(label for _forecast, label in inside)
        average = (sum(forecast for forecast, _label in inside) / count) if count else None
        interval = wilson_interval(wins, count, rule['wilson_z']) if count else None
        insufficient = count < int(rule['min_band_games'])
        rows.append({
            'low': low,
            'high': high,
            'games': count,
            'average_forecast': average,
            'wins': wins,
            'observed_rate': (Decimal(wins) / Decimal(count)) if count else None,
            'interval_low': None if interval is None else interval[0],
            'interval_high': None if interval is None else interval[1],
            'insufficient_data': insufficient,
        })
    return rows


def probability_range(point, history, rule: dict):
    """Wilson range from earlier games in the same band. Not a fit on this game."""
    point = _decimal(point)
    if point is None:
        return None, None, False, 'no pick-engine forecast at or before the decision time'
    index = band_index(point, rule['bands'])
    if index is None:
        return None, None, False, 'the forecast is outside the probability bands'
    low, high = rule['bands'][index]
    last = index == len(rule['bands']) - 1
    inside = []
    for forecast, label in history:
        forecast = _decimal(forecast)
        if forecast is None:
            continue
        keep = low <= forecast <= high if last else low <= forecast < high
        if keep:
            inside.append(int(label))
    if len(inside) < int(rule['min_band_games']):
        return None, None, False, (
            f'{len(inside)} earlier verified games in this band, '
            f'below the minimum of {rule["min_band_games"]}'
        )
    interval = wilson_interval(sum(inside), len(inside), rule['wilson_z'])
    return interval[0], interval[1], True, None


def learn_correction(point, earlier_pairs, rule: dict):
    """Map a raw forecast to the earlier band's win rate, or leave it raw.

    The map is learned only when there are enough earlier scored games and
    the band itself has enough of them. Later labels are not an input.
    """
    point = _decimal(point)
    if point is None:
        return None, False
    if len(earlier_pairs) < int(rule['min_games_to_learn_a_correction']):
        return point, False
    index = band_index(point, rule['bands'])
    if index is None:
        return point, False
    low, high = rule['bands'][index]
    last = index == len(rule['bands']) - 1
    inside = []
    for forecast, label in earlier_pairs:
        forecast = _decimal(forecast)
        if forecast is None:
            continue
        keep = low <= forecast <= high if last else low <= forecast < high
        if keep:
            inside.append(int(label))
    if len(inside) < int(rule['min_band_games']):
        return point, False
    rate = Decimal(sum(inside)) / Decimal(len(inside))
    return rate, True


def best_blend_weight(rows, weights):
    """Weight on the model that minimizes log loss. Ties keep the smaller weight.

    `rows` must be the earlier block only. Market-only is weight 0.
    """
    if not rows:
        return None
    labels = [row['label'] for row in rows]
    best = None
    best_loss = None
    for weight in weights:
        probs = []
        for row in rows:
            probs.append(float(weight) * row['model'] + (1.0 - float(weight)) * row['market'])
        loss = comparison.log_loss(labels, probs)
        if loss is None:
            continue
        if best_loss is None or loss < best_loss - 1e-15 or (
            abs(loss - best_loss) <= 1e-15 and weight < best
        ):
            best = weight
            best_loss = loss
    return best


def _as_time(value):
    if isinstance(value, datetime):
        return seeds.as_utc(value)
    return odds.parse_time(value)


def results_known_before(rows, cutoff) -> list:
    """Finals whose result_available_utc is already strictly before cutoff."""
    cutoff = _as_time(cutoff)
    if cutoff is None:
        return []
    kept = []
    for row in rows:
        available = _as_time(row.get('result_available_utc'))
        if available is not None and available < cutoff:
            kept.append(row)
    return kept


def walk_forward_blend(rows, weights):
    """Pick the weight on earlier weeks, freeze it, score the next week.

    A prior label is usable only when result_available_utc is already before
    the opening decision time of the block being scored. Rows without that
    clock are not used.
    """
    blocks = []
    for row in rows:
        if not blocks or blocks[-1]['block'] != row['block']:
            blocks.append({'block': row['block'], 'rows': []})
        blocks[-1]['rows'].append(row)
    if len(blocks) < 2:
        return {
            'status': 'no_later_block',
            'blocks_scored': [],
            'later_games': 0,
            'blend_log_loss': None,
            'market_log_loss': None,
            'model_added_value': False,
        }
    scored = []
    later_labels = []
    later_blend = []
    later_market = []
    for index in range(1, len(blocks)):
        opens = [_as_time(item.get('decision_time')) for item in blocks[index]['rows']]
        opens = [item for item in opens if item is not None]
        block_open = min(opens) if opens else None
        earlier = []
        for block in blocks[:index]:
            earlier.extend(results_known_before(block['rows'], block_open))
        weight = best_blend_weight(earlier, weights)
        labels = [item['label'] for item in blocks[index]['rows']]
        market = [item['market'] for item in blocks[index]['rows']]
        blend = None
        if weight is not None:
            blend = [
                float(weight) * item['model'] + (1.0 - float(weight)) * item['market']
                for item in blocks[index]['rows']
            ]
        scored.append({
            'block': blocks[index]['block'],
            'trained_on_blocks': [block['block'] for block in blocks[:index]],
            'trained_on_games': [item.get('game_id') for item in earlier if item.get('game_id')],
            'weight': weight,
            'games': len(labels),
            'blend_log_loss': None if blend is None else comparison.log_loss(labels, blend),
            'market_log_loss': comparison.log_loss(labels, market),
        })
        if blend is not None:
            later_labels.extend(labels)
            later_blend.extend(blend)
            later_market.extend(market)
    blend_loss = comparison.log_loss(later_labels, later_blend)
    market_loss = comparison.log_loss(later_labels, later_market)
    added = (
        blend_loss is not None and market_loss is not None and blend_loss < market_loss - 1e-15
    )
    return {
        'status': 'scored',
        'blocks_scored': scored,
        'later_games': len(later_labels),
        'blend_log_loss': blend_loss,
        'market_log_loss': market_loss,
        'model_added_value': added,
    }


def block_key(start) -> str:
    day = seeds.as_utc(start).date()
    year, week, _weekday = day.isocalendar()
    return f'{year}-W{week:02d}'


def _nonempty(value) -> bool:
    if value is None:
        return False
    if isinstance(value, str) and not value.strip():
        return False
    if value in ([], {}):
        return False
    return True


def field_inventory(quotes: list[dict]) -> dict:
    """Count which saved fields are actually filled, by venue."""
    inventory = {}
    for venue in VENUES:
        rows = [row for row in quotes if str(row.get('venue') or '').strip().lower() == venue]
        fields = Counter()
        ot_values = Counter()
        fee_types = Counter()
        coefficients = Counter()
        applies = 0
        tracked = list(DEPTH_FIELDS) + list(TOP_FIELDS) + [
            'fee_schedule', 'ot_check', 'postponement_rule', 'settlement', 'implied_prob', 'raw_price',
        ]
        for row in rows:
            keys = set(row)
            for name in tracked:
                if _nonempty(row.get(name)):
                    fields[name] += 1
            for name in sorted(keys):
                lowered = name.lower()
                if any(token in lowered for token in ('level', 'depth', 'orderbook', 'ladder')):
                    if _nonempty(row.get(name)):
                        fields[name] += 1
            if _nonempty(row.get('ot_check')):
                ot_values[str(row.get('ot_check'))] += 1
            schedule = row.get('fee_schedule') if isinstance(row.get('fee_schedule'), dict) else {}
            if schedule and schedule.get('fee_type') is not None:
                fee_types[str(schedule.get('fee_type'))] += 1
            if schedule and schedule.get('fee_coefficient') is not None:
                coefficients[str(schedule.get('fee_coefficient'))] += 1
            if schedule and schedule.get('coefficient_applies') is True:
                applies += 1
        inventory[venue] = {
            'rows': len(rows),
            'nonempty': dict(fields),
            'ot_check': dict(ot_values),
            'fee_type': dict(fee_types),
            'fee_coefficient': dict(coefficients),
            'coefficient_applies': applies,
            'depth_fields_present': [name for name in DEPTH_FIELDS if fields.get(name)],
        }
    return inventory


def settlement_detail(quote: dict) -> str | None:
    """None when overtime is explicit and a postponement rule is saved."""
    settlement = quote.get('settlement') if isinstance(quote.get('settlement'), dict) else {}
    ot = str(quote.get('ot_check') or settlement.get('ot_check') or '').strip().lower()
    if settlement.get('ot_included') is False or ot in OT_MISMATCH:
        return 'the saved quote says the market does not include overtime'
    postponement = settlement.get('postponement') or quote.get('postponement_rule')
    explicit = ot in OT_EXPLICIT or settlement.get('ot_included') is True
    if postponement is not None and not str(postponement).strip():
        postponement = None
    if not explicit and postponement is None:
        shown = ot or 'missing'
        return (
            f'overtime inclusion is not explicit in the saved quote (ot_check={shown}), '
            'and postponement handling is not in the saved quote'
        )
    if not explicit:
        shown = ot or 'missing'
        return f'overtime inclusion is not explicit in the saved quote (ot_check={shown})'
    if postponement is None:
        return 'postponement handling is not in the saved quote'
    return None


def _book_levels(quote: dict):
    for key in ('ask_levels', 'levels'):
        levels = quote.get(key)
        if isinstance(levels, list) and levels:
            return levels
    return None


def _consume_ask(quote: dict, stake: Decimal):
    levels = _book_levels(quote)
    ask = _decimal(quote.get('best_ask'))
    if ask is None:
        ask = _decimal(quote.get('raw_price'))
    size = _decimal(quote.get('ask_size'))
    if levels is not None:
        level_prices = []
        for level in levels:
            raw = level.get('price') if isinstance(level, dict) else level[0]
            number = _decimal(raw)
            if number is not None and 0 < number < 1:
                level_prices.append(number)
        if ask is not None and level_prices and min(level_prices) != ask:
            return None, 'the best ask does not match the best price in the saved book'
        walk = walk_asks(levels, stake)
        if not walk['complete']:
            return None, (
                'the saved book does not cover the stake. '
                f'Shortfall {walk["shortfall"]} contracts.'
            )
        return walk, None
    if ask is None or ask <= 0 or ask >= 1:
        return None, 'best_ask is missing or outside (0, 1), and ask_levels is missing'
    if size is None:
        return None, 'ask_size is missing, and ask_levels is missing'
    if size < stake:
        return None, (
            f'ask_levels is missing, and ask_size {size} is below the stake of {stake} contracts'
        )
    return walk_asks([(ask, size)], stake), None


def kalshi_fee_problem(quote: dict) -> str | None:
    schedule = quote.get('fee_schedule') if isinstance(quote.get('fee_schedule'), dict) else None
    if not schedule:
        return 'the saved Kalshi quote has no fee schedule'
    fee_type = str(schedule.get('fee_type') or '')
    if fee_type not in KALSHI_TAKER_TYPES:
        return (
            f'fee_type {fee_type or "missing"} is not the taker formula '
            '(quadratic or quadratic_with_maker_fees) applied to a saved multiplier'
        )
    if _decimal(schedule.get('fee_multiplier')) is None:
        return 'the saved Kalshi quote has no fee multiplier'
    return None


def kalshi_fee_for(quote: dict, walk: dict):
    problem = kalshi_fee_problem(quote)
    if problem:
        return None, problem
    multiplier = _decimal(quote['fee_schedule']['fee_multiplier'])
    fee = Decimal('0')
    for price, contracts in walk['levels_used']:
        fee += kalshi_taker_fee(contracts, price, multiplier)
    return fee, None


def polymarket_fee_problem(quote: dict) -> str | None:
    schedule = quote.get('fee_schedule') if isinstance(quote.get('fee_schedule'), dict) else None
    if not schedule:
        return 'the saved Polymarket US quote has no fee schedule'
    if schedule.get('coefficient_applies') is not True:
        coefficient = schedule.get('fee_coefficient')
        if coefficient is None:
            return 'the saved Polymarket US quote has no fee coefficient'
        return (
            f'the saved quote has fee_coefficient {coefficient}, but the official Polymarket US '
            'schedule sets the taker coefficient by channel and trailing volume '
            '(API traders 0.0695, with a 70 percent rebate from 2026-11-21; '
            'app tiers run from 0.0695 to 0.11). The channel and the tier are not in the saved quote. '
            'Source: https://docs.polymarket.us/fees.md'
        )
    if _decimal(schedule.get('fee_coefficient')) is None:
        return 'the saved Polymarket US quote has no usable fee coefficient'
    return None


def polymarket_fee_for(quote: dict, walk: dict):
    problem = polymarket_fee_problem(quote)
    if problem:
        return None, problem
    coefficient = _decimal(quote['fee_schedule']['fee_coefficient'])
    fee = Decimal('0')
    for price, contracts in walk['levels_used']:
        fee += polymarket_us_fee(contracts, price, coefficient)
    return fee, None


def grade_quote(venue: str, quote: dict | None, stake: Decimal) -> dict:
    """Price one side. Missing fees, depth, or settlement leave the row ungraded."""
    blank = {
        'has_quote': False,
        'ungraded': False,
        'ungradable_reasons': [],
        'details': [],
        'break_even': None,
        'fee': None,
        'vwap': None,
        'available_size': None,
        'decision_price': None,
        'no_vig': None,
        'fee_note': None,
    }
    if quote is None:
        return blank
    grade = dict(blank)
    grade['has_quote'] = True
    reasons = []
    details = []
    if venue == 'draftkings':
        implied = draftkings_implied(quote)
        grade['decision_price'] = None if implied is None else format(implied, 'f')
        grade['break_even'] = implied
        grade['fee'] = Decimal('0')
        grade['fee_note'] = (
            'DraftKings payout is the posted American price. '
            'No separate fee is in the saved quote, and none is added.'
        )
        if implied is None:
            reasons.append('missing_or_insufficient_depth')
            details.append('the saved DraftKings quote has no usable posted price')
        size = _decimal(quote.get('ask_size'))
        grade['available_size'] = size
        if size is None and not _book_levels(quote):
            reasons.append('missing_or_insufficient_depth')
            details.append('the saved DraftKings quote has no size, so the stake cannot be checked')
        elif size is not None and size < stake:
            reasons.append('missing_or_insufficient_depth')
            details.append(f'the saved DraftKings size {size} is below the stake of {stake}')
    else:
        walk, depth_detail = _consume_ask(quote, stake)
        grade['available_size'] = _decimal(quote.get('ask_size'))
        if depth_detail:
            reasons.append('missing_or_insufficient_depth')
            details.append(depth_detail)
        if venue == 'kalshi':
            fee_detail = kalshi_fee_problem(quote)
        elif venue == 'polymarket_us':
            fee_detail = polymarket_fee_problem(quote)
        else:
            fee_detail = 'this venue is not priced'
        if fee_detail:
            reasons.append('missing_or_unknown_fees')
            details.append(fee_detail)
        elif walk is not None and walk['complete']:
            if venue == 'kalshi':
                fee, fee_error = kalshi_fee_for(quote, walk)
            else:
                fee, fee_error = polymarket_fee_for(quote, walk)
            if fee_error:
                reasons.append('missing_or_unknown_fees')
                details.append(fee_error)
            else:
                grade['fee'] = fee
                grade['vwap'] = walk['vwap']
                grade['decision_price'] = format(walk['vwap'], 'f')
                grade['break_even'] = binary_break_even(walk['filled'], walk['premium'], fee)
    settlement = settlement_detail(quote)
    if settlement:
        reasons.append('unknown_or_mismatched_settlement')
        details.append(settlement)
    # One row can miss depth twice (no price and no size). Keep each reason once.
    grade['ungradable_reasons'] = list(dict.fromkeys(reasons))
    grade['details'] = details
    grade['ungraded'] = bool(grade['ungradable_reasons'])
    if grade['ungraded']:
        # A break-even on an ungraded row is not a value grade.
        grade['break_even_ungraded'] = grade['break_even']
        grade['break_even'] = None
    return grade


def _price_key(value) -> str | None:
    number = _decimal(value)
    if number is None:
        return None
    return format(number.quantize(Decimal('0.000001')), 'f')


def _prices_agree(rows: list[dict], reader) -> dict | None:
    if not rows:
        return None
    values = []
    for row in rows:
        value = reader(row)
        key = _price_key(value)
        if key is None:
            return None
        values.append((key, row))
    if len({key for key, _row in values}) != 1:
        return None
    return values[-1][1]


def _latest_capture_group(rows: list[dict]):
    if not rows:
        return []
    stamped = []
    for row in rows:
        capture = _capture(row, 'capture_utc')
        if capture is not None:
            stamped.append((capture, row))
    if not stamped:
        return []
    latest = max(item[0] for item in stamped)
    return [row for capture, row in stamped if capture == latest]


def recorded_run_id(row: dict) -> str | None:
    """The collector's run_id. A blank value is not a run, and the clock is not a substitute."""
    value = row.get('run_id')
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def normalized_run_id(row: dict) -> str | None:
    """Recorded run id used to match rows from one snapshot.

    The collector writes one string from new_snapshot_run_id. This returns
    that recorded string and does not change it. A historical bare id such
    as 48010528630 is not rewritten to 48010528630.1, and a suffixed id is
    not stripped. Two rows are the same run only when these strings are equal.
    """
    return recorded_run_id(row)


def select_decision(start, quotes: list[dict], forecasts: list[dict], minutes: int) -> dict:
    """Latest eligible quote snapshot, identified by the recorded run_id.

    Eligible means the capture is at least `minutes` before the tip. The
    decision run is chosen from quote rows only. A forecast run_id cannot
    replace it. A forecast is used only when its recorded id equals that
    quote run. Rows with no run_id are not placed in a run. A venue with no
    quote in the selected run is missing. Closing quotes stay separate.
    """
    start = seeds.as_utc(start)
    eligible_quotes = []
    eligible_forecasts = []
    missing_run_id = Counter()
    for quote in quotes:
        capture = _capture(quote, 'capture_utc')
        if not at_or_before_deadline(capture, start, minutes):
            continue
        eligible_quotes.append(quote)
        if recorded_run_id(quote) is None:
            venue = str(quote.get('venue') or '').strip().lower()
            side = str(quote.get('game_side') or quote.get('side') or '').strip().lower()
            if venue in VENUES and side in ('home', 'away'):
                missing_run_id[(venue, side)] += 1
    for forecast in forecasts:
        capture = _capture(forecast, 'forecast_captured_utc')
        if at_or_before_deadline(capture, start, minutes):
            eligible_forecasts.append(forecast)
    quote_run_times = defaultdict(list)
    for quote in eligible_quotes:
        run_id = normalized_run_id(quote)
        capture = _capture(quote, 'capture_utc')
        if run_id is not None and capture is not None:
            quote_run_times[run_id].append(capture)
    if quote_run_times:
        selected_id = max(
            quote_run_times, key=lambda run_id: (max(quote_run_times[run_id]), run_id),
        )
        decision_time = max(quote_run_times[selected_id])
    else:
        selected_id = None
        decision_time = None

    decision_quotes = [
        row for row in eligible_quotes
        if normalized_run_id(row) == selected_id and selected_id is not None
    ]
    # Same recorded id only. A bare historical id does not match a suffixed one.
    # The live Elo row is stamped when it is computed, which can be a second
    # after the quotes, and it is still this run. The decision time moves to
    # that stamp so the forecast is at the decision time. A forecast from
    # another run is not used, including one captured earlier.
    decision_forecasts = []
    for row in eligible_forecasts:
        if normalized_run_id(row) != selected_id or selected_id is None:
            continue
        capture = _capture(row, 'forecast_captured_utc')
        decision_forecasts.append(row)
        if capture is not None and (decision_time is None or capture > decision_time):
            decision_time = capture

    by_venue_side = defaultdict(list)
    for quote in decision_quotes:
        venue = str(quote.get('venue') or '').strip().lower()
        side = str(quote.get('game_side') or quote.get('side') or '').strip().lower()
        if venue in VENUES and side in ('home', 'away'):
            by_venue_side[(venue, side)].append(quote)

    chosen = {}
    conflicts = []
    draftkings = {}
    for side in ('home', 'away'):
        grouped = defaultdict(list)
        for quote in by_venue_side[('draftkings', side)]:
            grouped[_capture(quote, 'capture_utc')].append(quote)
        complete = []
        for capture, rows in grouped.items():
            agreed = _prices_agree(rows, draftkings_implied)
            if len(rows) > 1 and agreed is None:
                conflicts.append(('draftkings', side, capture))
                continue
            if agreed is not None:
                complete.append((capture, agreed))
        if complete:
            complete.sort(key=lambda item: item[0])
            draftkings[side] = complete[-1][1]
    # Both DraftKings sides have to be in this recorded run. Their captures
    # can differ inside that run. A side from another run_id is not here.
    chosen['draftkings'] = draftkings if set(draftkings) == {'home', 'away'} else {}

    for venue in ('kalshi', 'polymarket_us'):
        chosen[venue] = {}
        for side in ('home', 'away'):
            rows = by_venue_side[(venue, side)]
            if not rows:
                continue
            latest_rows = _latest_capture_group(rows)
            agreed = _prices_agree(latest_rows, lambda row: _decimal(row.get('best_ask') or row.get('raw_price')))
            if agreed is None:
                conflicts.append((venue, side, _capture(latest_rows[0], 'capture_utc') if latest_rows else None))
                continue
            chosen[venue][side] = agreed

    chosen_forecasts = {}
    for row in decision_forecasts:
        name = str(row.get('model_name') or '')
        if not name:
            continue
        capture = _capture(row, 'forecast_captured_utc')
        current = chosen_forecasts.get(name)
        if current is None or capture > current[0]:
            chosen_forecasts[name] = (capture, [row])
        elif capture == current[0]:
            current[1].append(row)
    forecasts_out = {}
    for name, (capture, rows) in chosen_forecasts.items():
        probs = []
        for row in rows:
            if str(row.get('status') or 'ok').lower() not in ('', 'ok'):
                continue
            number = _decimal(row.get('home_win_prob'))
            if number is None or number < 0 or number > 1:
                continue
            probs.append(number)
        unique = {str(item) for item in probs}
        if len(unique) != 1:
            conflicts.append((name, 'forecast', capture))
            continue
        forecasts_out[name] = {'capture': capture, 'probability': probs[-1], 'row': rows[-1]}

    closing = {venue: {} for venue in VENUES}
    pre_tip = []
    for quote in quotes:
        capture = _capture(quote, 'capture_utc')
        if capture is None or capture >= start:
            continue
        pre_tip.append(quote)
    closing_groups = defaultdict(list)
    for quote in pre_tip:
        venue = str(quote.get('venue') or '').strip().lower()
        side = str(quote.get('game_side') or quote.get('side') or '').strip().lower()
        if venue in VENUES and side in ('home', 'away'):
            closing_groups[(venue, side)].append(quote)
    for key, rows in closing_groups.items():
        latest_rows = _latest_capture_group(rows)
        if latest_rows:
            closing[key[0]][key[1]] = latest_rows[-1]

    return {
        'decision_time': decision_time,
        'quotes': chosen,
        'forecasts': forecasts_out,
        'closing': closing,
        'conflicts': conflicts,
        'eligible_quote_rows': len(eligible_quotes),
        'eligible_forecast_rows': len(eligible_forecasts),
        'quote_rows': len(quotes),
        'snapshot_run_id': selected_id,
        'missing_run_id': dict(missing_run_id),
    }


def match_to_game(row: dict, by_id: dict, by_pair: dict):
    """One saved quote or forecast to one schedule game, or a reason."""
    game, reason = feat._match_quote(row, by_id, by_pair)
    if game is not None:
        return game, None
    slate = str(row.get('slate_game_id') or '').strip()
    if slate and slate in by_id:
        return by_id[slate], None
    if row.get('home_team') or row.get('away_team'):
        renamed = dict(row)
        renamed['home'] = row.get('home') or row.get('home_team')
        renamed['away'] = row.get('away') or row.get('away_team')
        game, reason = feat._match_quote(renamed, by_id, by_pair)
        if game is not None:
            return game, None
    return None, reason or 'unmatched'


def _forecast_probability(row: dict, game: dict):
    """Home-win probability for the schedule game's home team. No Elo formula is applied."""
    number = _decimal(row.get('home_win_prob'))
    if number is None:
        return None
    home = feat._team_name(row.get('home') or row.get('home_team'))
    away = feat._team_name(row.get('away') or row.get('away_team'))
    if home == game['away'] and away == game['home']:
        return Decimal('1') - number
    return number


def _prepare_quote(quote: dict, game: dict):
    prepared = dict(quote)
    side = feat._oriented_side(prepared, game)
    if side not in ('home', 'away'):
        return None
    prepared['game_side'] = side
    prepared['venue'] = str(prepared.get('venue') or '').strip().lower()
    return prepared


def verified_final(game: dict, frozen) -> bool:
    if game.get('starts_at') is None or frozen is None:
        return False
    if seeds.as_utc(game['starts_at']) <= seeds.as_utc(frozen):
        return False
    if game.get('result_available_utc') is None:
        return False
    home_score = game.get('home_score')
    away_score = game.get('away_score')
    if home_score is None or away_score is None or home_score == away_score:
        return False
    return True


def _logistic_at(features, logistic, game, decision_time, minutes: int):
    if features is None or logistic is None or decision_time is None or len(features) == 0:
        return None
    game_id = str(game['game_id'])
    subset = features[features['game_id'].astype(str) == game_id]
    best = None
    best_cutoff = None
    for index, row in subset.iterrows():
        cutoff = odds.parse_time(row.get('cutoff_at_utc'))
        if not at_or_before_deadline(cutoff, game['starts_at'], minutes):
            continue
        if cutoff > decision_time:
            continue
        if best_cutoff is None or cutoff > best_cutoff:
            best_cutoff = cutoff
            best = index
    if best is None:
        return None
    frame = subset.loc[[best]]
    probability = models.logistic_probabilities(logistic, frame)[0]
    number = _decimal(probability)
    if number is None or number < 0 or number > 1:
        return None
    return number


def _side_history(earlier: list[dict], side: str):
    history = []
    for game in earlier:
        home = game.get('pick_probability')
        if home is None:
            continue
        if side == 'home':
            history.append((home, game['label']))
        else:
            history.append((Decimal('1') - home, 1 - game['label']))
    return history


def _paper_row(rule, game, slate_id, decision_time, venue, side, grade, selection, low, high, reliable, range_note):
    closing = (selection['closing'].get(venue) or {}).get(side) if selection else None
    closing_price = None
    closing_capture = None
    if closing is not None:
        closing_capture = odds.iso(_capture(closing, 'capture_utc')) if _capture(closing, 'capture_utc') else None
        if venue == 'draftkings':
            implied = draftkings_implied(closing)
            closing_price = None if implied is None else format(implied, 'f')
        else:
            ask = _decimal(closing.get('best_ask') or closing.get('raw_price'))
            closing_price = None if ask is None else format(ask, 'f')
    decision_capture = None
    if grade['has_quote']:
        chosen = (selection['quotes'].get(venue) or {}).get(side) if selection else None
        if chosen is not None and _capture(chosen, 'capture_utc'):
            decision_capture = odds.iso(_capture(chosen, 'capture_utc'))
    buffer = rule['buffer']
    action = 'pass'
    reasons = []
    if not grade['has_quote']:
        reasons.append('no_eligible_quote')
    elif grade['ungraded']:
        reasons.append('ungradable_price')
    if not reliable:
        reasons.append('model_range_insufficient')
    returns = {'low': None, 'high': None}
    edge_note = None
    if grade['has_quote'] and not grade['ungraded'] and reliable and grade['break_even'] is not None and low is not None:
        if low >= grade['break_even'] + buffer:
            action = 'candidate'
            reasons = []
        else:
            reasons.append('failed_edge_check')
            if high is not None and low < grade['break_even'] <= high:
                edge_note = 'the probability range overlaps break-even'
            elif high is not None and high < grade['break_even']:
                edge_note = 'the probability range is below break-even'
            else:
                edge_note = 'the low end does not clear break-even by the buffer'
        if high is not None:
            returns['low'] = expected_return(low, grade['break_even'])
            returns['high'] = expected_return(high, grade['break_even'])
    novig = None
    if venue == 'draftkings' and selection is not None:
        pair = selection['quotes'].get('draftkings') or {}
        if pair.get('home') is not None and pair.get('away') is not None:
            home_p = draftkings_implied(pair['home'])
            away_p = draftkings_implied(pair['away'])
            split = no_vig(home_p, away_p)
            if split is not None:
                novig = split[0] if side == 'home' else split[1]
    return {
        'record': 'paper_only',
        'places_bet': False,
        'paper_rule_version': rule['paper_rule_version'],
        'buffer': format(rule['buffer'], 'f'),
        'stake_contracts': format(rule['stake_contracts'], 'f'),
        'game_id': game['game_id'],
        'slate_game_id': slate_id,
        'starts_at_utc': odds.iso(game['starts_at']),
        'decision_time_utc': None if decision_time is None else odds.iso(decision_time),
        'venue': venue,
        'side': side,
        'action': action,
        'reasons': reasons,
        'ungradable_reasons': list(grade['ungradable_reasons']),
        'details': list(grade['details']) + ([edge_note] if edge_note else []),
        'range_note': range_note,
        'model': PICK_ENGINE,
        'range_reliable': reliable,
        'probability_low': None if low is None or not reliable else format(low, 'f'),
        'probability_high': None if high is None or not reliable else format(high, 'f'),
        'break_even': None if grade['break_even'] is None else format(grade['break_even'], 'f'),
        'expected_return_low': None if returns['low'] is None else format(returns['low'], 'f'),
        'expected_return_high': None if returns['high'] is None else format(returns['high'], 'f'),
        'decision_capture_utc': decision_capture,
        'decision_price': grade['decision_price'],
        'closing_capture_utc': closing_capture,
        'closing_price': closing_price,
        'fee': None if grade['fee'] is None else format(grade['fee'], 'f'),
        'fee_note': grade['fee_note'],
        'available_size': None if grade['available_size'] is None else format(grade['available_size'], 'f'),
        'vwap': None if grade['vwap'] is None else format(grade['vwap'], 'f'),
        'no_vig': None if novig is None else format(novig, 'f'),
        'has_quote': grade['has_quote'],
        'ungraded': grade['ungraded'],
    }


def _metric(name: str, role: str, labels, probabilities) -> dict:
    return {
        'model': name,
        'role': role,
        'games': len(labels),
        'log_loss': comparison.log_loss(labels, probabilities) if labels else None,
        'brier': comparison.brier(labels, probabilities) if labels else None,
    }


def build_report(games, quotes, forecasts, features, logistic, rule: dict, frozen_utc) -> dict:
    """One pass over the saved rows. Does not write the rule file or place a bet."""
    minutes = int(rule['decision_minutes_before_tip'])
    if features is not None and len(features) > 0:
        models.assert_verified_scoring_frame(features)
    by_id = {game['game_id']: game for game in games}
    by_pair = defaultdict(list)
    for game in games:
        by_pair[(game['home'], game['away'])].append(game)

    quote_groups = defaultdict(list)
    forecast_groups = defaultdict(list)
    slate_ids = {}
    unmatched_quotes = []
    unmatched_forecasts = []
    ignored_international = 0
    for quote in quotes:
        venue = str(quote.get('venue') or '').strip().lower()
        if venue in {'polymarket', 'polymarket_intl', 'polymarket_international'}:
            ignored_international += 1
            continue
        if venue not in VENUES:
            continue
        game, reason = match_to_game(quote, by_id, by_pair)
        if game is None:
            unmatched_quotes.append({'venue': venue, 'game_id': quote.get('game_id'), 'reason': reason})
            continue
        prepared = _prepare_quote(quote, game)
        if prepared is None:
            unmatched_quotes.append({'venue': venue, 'game_id': quote.get('game_id'), 'reason': 'side'})
            continue
        quote_groups[game['game_id']].append(prepared)
        slate_ids.setdefault(game['game_id'], str(quote.get('game_id') or ''))
    wanted = {PICK_ENGINE, PAGE_MODEL, *seeds.ALL_VARIANTS}
    ignored_models = Counter()
    for forecast in forecasts:
        name = str(forecast.get('model_name') or '')
        if name not in wanted:
            if name:
                ignored_models[name] += 1
            continue
        game, reason = match_to_game(forecast, by_id, by_pair)
        if game is None:
            unmatched_forecasts.append({'model': name, 'game_id': forecast.get('game_id'), 'reason': reason})
            continue
        copied = dict(forecast)
        probability = _forecast_probability(copied, game)
        if probability is None:
            continue
        copied['home_win_prob'] = format(probability, 'f')
        forecast_groups[game['game_id']].append(copied)
        if forecast.get('slate_game_id'):
            slate_ids.setdefault(game['game_id'], str(forecast.get('slate_game_id')))
        elif forecast.get('game_id') and str(forecast.get('game_id')) != game['game_id']:
            slate_ids.setdefault(game['game_id'], str(forecast.get('game_id')))

    game_ids = sorted(set(quote_groups) | set(forecast_groups), key=lambda game_id: (
        seeds.as_utc(by_id[game_id]['starts_at']), game_id,
    ))
    selections = {}
    for game_id in game_ids:
        game = by_id[game_id]
        selections[game_id] = select_decision(
            game['starts_at'], quote_groups.get(game_id, []), forecast_groups.get(game_id, []), minutes,
        )

    scored = []
    for game_id in game_ids:
        game = by_id[game_id]
        if not verified_final(game, frozen_utc):
            continue
        selection = selections[game_id]
        if selection['decision_time'] is None:
            continue
        label = 1 if game['home_score'] > game['away_score'] else 0
        forecasts_out = selection['forecasts']
        pick = forecasts_out.get(PICK_ENGINE)
        page = forecasts_out.get(PAGE_MODEL)
        seed24 = forecasts_out.get(seeds.PRIMARY_VARIANT)
        logistic_p = _logistic_at(features, logistic, game, selection['decision_time'], minutes)
        pair = selection['quotes'].get('draftkings') or {}
        novig = None
        if pair.get('home') is not None and pair.get('away') is not None:
            split = no_vig(draftkings_implied(pair['home']), draftkings_implied(pair['away']))
            if split is not None:
                novig = split[0]
        scored.append({
            'game_id': game_id,
            'starts_at': game['starts_at'],
            'label': label,
            'pick_probability': None if pick is None else pick['probability'],
            'page_probability': None if page is None else page['probability'],
            'seed24_probability': None if seed24 is None else seed24['probability'],
            'logistic_probability': logistic_p,
            'novig': novig,
            'block': block_key(game['starts_at']),
            'result_available_utc': game.get('result_available_utc'),
            'decision_time': selection['decision_time'],
        })
    scored.sort(key=lambda row: (seeds.as_utc(row['starts_at']), row['game_id']))

    def earlier_rows(decision_time):
        return [
            row for row in results_known_before(scored, decision_time)
            if row.get('pick_probability') is not None or row.get('novig') is not None
        ]

    corrections = []
    for row in scored:
        earlier = [
            (item['pick_probability'], item['label'])
            for item in earlier_rows(row['decision_time'])
            if item['pick_probability'] is not None and item['game_id'] != row['game_id']
        ]
        adjusted, applied = learn_correction(row['pick_probability'], earlier, rule)
        corrections.append({'game_id': row['game_id'], 'adjusted': adjusted, 'applied': applied})
    correction_applied = any(item['applied'] for item in corrections)

    shared = [
        row for row in scored
        if row['pick_probability'] is not None
        and row['seed24_probability'] is not None
        and row['logistic_probability'] is not None
    ]
    page_rows = [row for row in scored if row['page_probability'] is not None]
    novig_rows = [row for row in scored if row['novig'] is not None]

    def pack(name, role, subset, key):
        labels = [row['label'] for row in subset]
        probs = [float(row[key]) for row in subset]
        return _metric(name, role, labels, probs)

    metrics = [
        pack(PICK_ENGINE, 'primary live baseline', shared, 'pick_probability'),
        pack(seeds.PRIMARY_VARIANT, 'primary seeded baseline', shared, 'seed24_probability'),
        pack('logistic', 'challenger', shared, 'logistic_probability'),
        pack(PAGE_MODEL, 'page benchmark, own count', page_rows, 'page_probability'),
        pack('draftkings_no_vig', 'market benchmark, own count', novig_rows, 'novig'),
    ]
    band_sets = {
        PICK_ENGINE: calibration_bands(
            [(row['pick_probability'], row['label']) for row in shared], rule,
        ),
        seeds.PRIMARY_VARIANT: calibration_bands(
            [(row['seed24_probability'], row['label']) for row in shared], rule,
        ),
        'logistic': calibration_bands(
            [(row['logistic_probability'], row['label']) for row in shared], rule,
        ),
        PAGE_MODEL: calibration_bands(
            [(row['page_probability'], row['label']) for row in page_rows], rule,
        ),
        'draftkings_no_vig': calibration_bands(
            [(row['novig'], row['label']) for row in novig_rows], rule,
        ),
    }
    blend_input = []
    for row in shared:
        if row['novig'] is None or row['pick_probability'] is None:
            continue
        blend_input.append({
            'label': row['label'],
            'model': float(row['pick_probability']),
            'market': float(row['novig']),
            'block': row['block'],
            'game_id': row['game_id'],
            'result_available_utc': row['result_available_utc'],
            'decision_time': row['decision_time'],
        })
    blend = walk_forward_blend(blend_input, rule['blend_weights'])

    paper_rows = []
    for game_id in game_ids:
        game = by_id[game_id]
        selection = selections[game_id]
        earlier = [row for row in earlier_rows(selection['decision_time']) if row['game_id'] != game_id]
        pick = selection['forecasts'].get(PICK_ENGINE)
        point = None if pick is None else pick['probability']
        for venue in VENUES:
            for side in ('home', 'away'):
                quote = (selection['quotes'].get(venue) or {}).get(side)
                if quote is None and selection.get('missing_run_id', {}).get((venue, side)):
                    grade = grade_quote(venue, None, rule['stake_contracts'])
                    grade['has_quote'] = True
                    grade['ungraded'] = True
                    grade['ungradable_reasons'] = ['missing_run_id']
                    grade['details'] = ['run_id is missing']
                else:
                    grade = grade_quote(venue, quote, rule['stake_contracts'])
                if venue == 'draftkings' and quote is not None and grade['break_even'] is not None:
                    # no-vig stays a separate field; the posted price already set break_even.
                    pass
                history = _side_history(earlier, side)
                side_point = None if point is None else (point if side == 'home' else Decimal('1') - point)
                low, high, reliable, note = probability_range(side_point, history, rule)
                paper_rows.append(_paper_row(
                    rule, game, slate_ids.get(game_id), selection['decision_time'],
                    venue, side, grade, selection, low, high, reliable, note,
                ))

    breakdown = {}
    for venue in VENUES:
        rows = [row for row in paper_rows if row['venue'] == venue]
        sub = Counter()
        details = Counter()
        for row in rows:
            for reason in row['ungradable_reasons']:
                sub[reason] += 1
            for detail in row['details']:
                if row['ungraded']:
                    details[detail] += 1
        breakdown[venue] = {
            'game_sides': len(rows),
            'no_eligible_quote': sum(1 for row in rows if 'no_eligible_quote' in row['reasons']),
            'ungradable_price': sum(1 for row in rows if 'ungradable_price' in row['reasons']),
            'missing_or_unknown_fees': sub['missing_or_unknown_fees'],
            'missing_or_insufficient_depth': sub['missing_or_insufficient_depth'],
            'unknown_or_mismatched_settlement': sub['unknown_or_mismatched_settlement'],
            'missing_run_id': sub['missing_run_id'],
            'model_range_insufficient': sum(1 for row in rows if 'model_range_insufficient' in row['reasons']),
            'failed_edge_check': sum(1 for row in rows if 'failed_edge_check' in row['reasons']),
            'candidates': sum(1 for row in rows if row['action'] == 'candidate'),
            'details': details.most_common(),
        }

    closing_later = 0
    for row in paper_rows:
        if row['closing_capture_utc'] and row['decision_capture_utc'] and (
            row['closing_capture_utc'] > row['decision_capture_utc']
        ):
            closing_later += 1

    missing_rows_by_venue = {venue: 0 for venue in VENUES}
    quote_rows_by_venue = {venue: 0 for venue in VENUES}
    for row in quotes:
        venue = str(row.get('venue') or '').strip().lower()
        if venue not in quote_rows_by_venue:
            continue
        quote_rows_by_venue[venue] += 1
        if recorded_run_id(row) is None:
            missing_rows_by_venue[venue] += 1
    decision_games_missing_run_id = {venue: set() for venue in VENUES}
    for row in paper_rows:
        if 'missing_run_id' in (row.get('ungradable_reasons') or []):
            decision_games_missing_run_id[row['venue']].add(row['game_id'])

    return {
        'paper_rule_version': rule['paper_rule_version'],
        'quote_source': rule['quote_source'],
        'snapshot_id_field': rule['snapshot_id_field'],
        'quotes_missing_run_id': sum(1 for row in quotes if recorded_run_id(row) is None),
        'quotes_with_run_id': sum(1 for row in quotes if recorded_run_id(row) is not None),
        'forecasts_missing_run_id': sum(1 for row in forecasts if recorded_run_id(row) is None),
        'forecasts_with_run_id': sum(1 for row in forecasts if recorded_run_id(row) is not None),
        'forecast_run_id_example': next((recorded_run_id(row) for row in forecasts if recorded_run_id(row)), None),
        'missing_run_id_by_venue': {
            venue: {
                'quote_rows': quote_rows_by_venue[venue],
                'missing_rows': missing_rows_by_venue[venue],
                'decision_games': len(decision_games_missing_run_id[venue]),
            }
            for venue in VENUES
        },
        'places_bet': False,
        'buffer': rule['buffer'],
        'stake_contracts': rule['stake_contracts'],
        'rule_sha256': rule['sha256'],
        'decision_minutes_before_tip': minutes,
        'min_band_games': int(rule['min_band_games']),
        'seed_frozen_utc': None if frozen_utc is None else odds.iso(seeds.as_utc(frozen_utc)),
        'games_considered': len(game_ids),
        'games_with_decision': sum(1 for game_id in game_ids if selections[game_id]['decision_time'] is not None),
        'verified_finals_with_decision': len(scored),
        'shared_games': len(shared),
        'page_games': len(page_rows),
        'novig_games': len(novig_rows),
        'correction_applied': correction_applied,
        'metrics': metrics,
        'bands': band_sets,
        'blend': blend,
        'paper_rows': paper_rows,
        'breakdown': breakdown,
        'inventory': field_inventory(quotes),
        'unmatched_quotes': len(unmatched_quotes),
        'unmatched_forecasts': len(unmatched_forecasts),
        'ignored_international': ignored_international,
        'ignored_models': dict(ignored_models),
        'closing_later_than_decision': closing_later,
        'candidate_count': sum(1 for row in paper_rows if row['action'] == 'candidate'),
        'boosting_in_comparison': False,
    }


def _fmt_prob(value) -> str:
    if value is None:
        return 'n/a'
    if isinstance(value, Decimal):
        return f'{value:.4f}'
    return f'{float(value):.4f}'


def _fmt_rate(value) -> str:
    if value is None:
        return 'n/a'
    return f'{float(value):.4f}'


def render_report(report: dict) -> str:
    lines = [
        'NBA moneyline paper check',
        '',
        PAPER_BANNER,
        '',
        f"Rule {report['paper_rule_version']}.",
        'The buffer is 2 percentage points. A candidate needs the low end of the model range '
        'to be at least that far above the venue break-even, after fees, at the stake.',
        f"Stake: {report['stake_contracts']} contracts.",
        f"Rule file sha256: {report['rule_sha256']}.",
        'This run reads that rule and does not change it.',
        '',
        'Each game is judged once, from the latest quote run_id that is still at least '
        f"{report['decision_minutes_before_tip']} minutes before tip. "
        f"quote_source = {report['quote_source']}. snapshot_id_field = {report['snapshot_id_field']}. "
        'The collector writes that same run_id on the quote rows, the live Elo forecast rows, '
        'and the manifest. In Actions it is GITHUB_RUN_ID.GITHUB_RUN_ATTEMPT. '
        'A forecast run_id is not a snapshot and cannot replace the quotes. '
        'A forecast is used only when its recorded run_id equals the selected quote run_id. '
        'A historical forecast that stored a bare GITHUB_RUN_ID is left as stored. '
        'This check does not append an attempt to it, so it does not match a quote id that includes the attempt. '
        'It does not invent a run_id from the clock, a file name, or a commit. '
        'A row with no run_id is ungradable, and the missing field is run_id. '
        'A quote from a different run_id is not carried into the selected run. '
        'A venue with no quote in that run is no_eligible_quote. '
        'Inside the selected run the forecast may be stamped a second after the quotes. '
        'That row is still the run\'s forecast, and the decision time is the later of those captures. '
        'A forecast captured inside the last 60 minutes is not used. '
        'DraftKings no-vig uses the two sides from that same run_id. '
        'A final counts toward calibration only when result_available_utc is already before the decision, '
        'and toward the blend only when it is already before the block opening. '
        'The last quote before tip is stored as a closing price and is not part of the decision.',
        f"Quote rows missing run_id: {report['quotes_missing_run_id']} of "
        f"{report['quotes_missing_run_id'] + report['quotes_with_run_id']}. "
        f"Forecast rows missing run_id: {report['forecasts_missing_run_id']} of "
        f"{report['forecasts_missing_run_id'] + report['forecasts_with_run_id']}. "
        f"Example recorded forecast run_id: {report['forecast_run_id_example'] or 'none'}.",
        'Saved quote rows with no run_id stay ungradable. Nothing is filled in from the clock.',
    ]
    for venue in VENUES:
        block = report['missing_run_id_by_venue'][venue]
        lines.append(
            f"  {venue}: {block['missing_rows']} of {block['quote_rows']} quote rows, "
            f"{block['decision_games']} decision games."
        )
    lines.extend([
        'Repeated snapshots do not add extra games.',
        '',
        f"Seed frozen at {report['seed_frozen_utc']}.",
        f"Games with a saved quote or forecast: {report['games_considered']}.",
        f"Of those, with a decision at least 60 minutes before tip: {report['games_with_decision']}.",
        f"Verified finals after the freeze with a decision: {report['verified_finals_with_decision']}.",
        'A verified final needs an observed result_available_utc. A blank time is not filled in.',
        f"Shared scored games (pick-engine Elo, 24-hour seed, and logistic): {report['shared_games']}.",
        f"Page Elo, its own count: {report['page_games']}.",
        f"DraftKings no-vig, its own count, two sides from the same snapshot: {report['novig_games']}.",
        'The no-vig number divides each side by the sum of the two posted probabilities. '
        'It is a benchmark. The payout uses the posted price.',
        ASSUMED_TIMING,
        'The boosted tree is not in this check.',
        '',
    ])
    if report['correction_applied']:
        lines.append(
            'A band correction was fit on earlier verified games only and applied to later games. '
            'The table below is still the raw model.'
        )
    else:
        lines.append(NO_CORRECTION)
    lines.append('')
    lines.append('Scores. Log loss and Brier use the raw probabilities. Page Elo and DraftKings are not forced onto the shared count.')
    lines.append('model                                role                           games   log loss     brier')
    for row in report['metrics']:
        lines.append(
            f"{row['model']:<36} {row['role']:<28} {row['games']:>5}   "
            f"{_fmt_prob(row['log_loss']):>8}   {_fmt_prob(row['brier']):>8}"
        )
    lines.append('')
    lines.append(
        f"Probability bands. A band with fewer than {report['min_band_games']} games "
        'is marked insufficient and is not a reliable range.'
    )
    for name, bands in report['bands'].items():
        lines.append(f'  {name}:')
        for band in bands:
            flag = 'insufficient data' if band['insufficient_data'] else 'enough games to show a range'
            rate = _fmt_rate(band['observed_rate'])
            average = _fmt_rate(band['average_forecast'])
            if band['interval_low'] is None:
                interval = 'n/a'
            else:
                interval = f"{_fmt_rate(band['interval_low'])} to {_fmt_rate(band['interval_high'])}"
            lines.append(
                f"    {band['low']} to {band['high']}: games {band['games']}, "
                f"average forecast {average}, observed win rate {rate}, range {interval}. {flag}."
            )
    lines.append('')
    blend = report['blend']
    lines.append('Market blend. The weight is chosen on earlier weeks and frozen for the next week. Market-only stays in the comparison.')
    if blend['status'] != 'scored':
        lines.append('There are no later verified games, so the blend was not scored.')
        lines.append(NO_ADDED_VALUE)
    else:
        for block in blend['blocks_scored']:
            lines.append(
                f"  {block['block']}: weight on the model {block['weight']}, "
                f"games {block['games']}, blend log loss {_fmt_prob(block['blend_log_loss'])}, "
                f"market-only log loss {_fmt_prob(block['market_log_loss'])}."
            )
        lines.append(
            f"Later games pooled: {blend['later_games']}. "
            f"Blend log loss {_fmt_prob(blend['blend_log_loss'])}. "
            f"Market-only log loss {_fmt_prob(blend['market_log_loss'])}."
        )
        if blend['model_added_value']:
            lines.append('On these later games the blend had a lower log loss than the market-only price.')
        else:
            lines.append('On the later games, the blend did not beat the market-only price.')
            lines.append(NO_ADDED_VALUE)
    lines.append('')
    lines.append('No-candidate breakdown. Counts are game-sides. A side can be in more than one of the first rows.')
    lines.append('The edge-check row is only a side with a valid price and a reliable range whose low end is under the break-even plus 2 percentage points.')
    lines.append(f"Candidates: {report['candidate_count']}.")
    for venue in VENUES:
        block = report['breakdown'][venue]
        lines.append(f"  {venue} ({block['game_sides']} game-sides)")
        lines.append(f"    no eligible quote by decision time: {block['no_eligible_quote']}")
        lines.append(f"    ungradable price: {block['ungradable_price']}")
        lines.append(f"      missing or unknown fees: {block['missing_or_unknown_fees']}")
        lines.append(f"      missing or insufficient depth at the stake: {block['missing_or_insufficient_depth']}")
        lines.append(f"      unknown or mismatched settlement rules: {block['unknown_or_mismatched_settlement']}")
        lines.append(f"      run_id is missing: {block['missing_run_id']}")
        lines.append(f"    model range insufficient or unreliable: {block['model_range_insufficient']}")
        lines.append(f"    valid price, failed the edge check: {block['failed_edge_check']}")
        lines.append(f"    candidates: {block['candidates']}")
    lines.append('')
    lines.append('Why prices were ungradable. These are the saved-field gaps, not a guess at a fee or a rule.')
    for venue in VENUES:
        details = report['breakdown'][venue]['details']
        lines.append(f"  {venue}:")
        if not details:
            lines.append('    none')
            continue
        for detail, count in details:
            lines.append(f"    {count}: {detail}")
    lines.append('')
    lines.append('Fields present on the saved quotes. A depth field at zero means the book past the best price was not stored.')
    for venue in VENUES:
        block = report['inventory'][venue]
        lines.append(f"  {venue}: {block['rows']} rows.")
        if not block['rows']:
            continue
        shown = []
        names = list(TOP_FIELDS) + list(DEPTH_FIELDS) + [
            'fee_schedule', 'ot_check', 'postponement_rule', 'settlement',
        ]
        for name in names:
            shown.append(f"{name} {block['nonempty'].get(name, 0)}")
        lines.append('    ' + ', '.join(shown))
        if block['ot_check']:
            ot = ', '.join(f'{name} {count}' for name, count in sorted(block['ot_check'].items()))
            lines.append(f'    ot_check values: {ot}')
        if block['fee_type']:
            kinds = ', '.join(f'{name} {count}' for name, count in sorted(block['fee_type'].items()))
            lines.append(f'    fee_type values: {kinds}')
        if block['fee_coefficient']:
            coef = ', '.join(f'{name} {count}' for name, count in sorted(block['fee_coefficient'].items()))
            lines.append(f'    fee_coefficient values: {coef}')
        lines.append(f"    coefficient_applies true: {block['coefficient_applies']}")
        if block['depth_fields_present']:
            lines.append('    deeper book fields with data: ' + ', '.join(block['depth_fields_present']))
        else:
            lines.append('    no deeper book field has data. Only the top of book can be used, and only when its size covers the stake.')
    lines.append('')
    lines.append(
        'Kalshi taker fee, when the saved series says quadratic or quadratic_with_maker_fees: '
        'round up to the next cent of multiplier × 0.07 × contracts × price × (1 − price). '
        'Buying the ask is a taker. The maker rate is not used for that buy. '
        'Source: https://kalshi.com/docs/kalshi-fee-schedule.pdf (effective July 7, 2026) '
        'and https://docs.kalshi.com/api-reference/market/get-series.'
    )
    lines.append(
        'Polymarket US standard fee is coefficient × contracts × price × (1 − price), nearest cent. '
        'The public schedule changes the coefficient by channel and trailing volume. '
        'Source: https://docs.polymarket.us/fees.md.'
    )
    lines.append(
        'DraftKings break-even is the posted American price. The no-vig number is not the payout.'
    )
    lines.append(
        f"Closing prices later than the decision quote, stored and not scored: {report['closing_later_than_decision']}."
    )
    lines.append(
        f"Quotes that did not match one game: {report['unmatched_quotes']}. "
        f"Forecasts that did not match one game: {report['unmatched_forecasts']}. "
        f"International Polymarket rows ignored: {report['ignored_international']}."
    )
    if report['ignored_models']:
        names = ', '.join(f'{name} {count}' for name, count in sorted(report['ignored_models'].items()))
        lines.append('Forecast names left out: ' + names)
    lines.append('')
    lines.append(PAPER_BANNER)
    lines.append('')
    return '\n'.join(lines)


def load_logistic(directory: Path):
    """Logistic regression only. The boosted tree is not loaded."""
    directory = Path(directory)
    manifest = json.loads((directory / 'manifest.json').read_text(encoding='utf-8'))
    logistic = json.loads((directory / 'logistic.json').read_text(encoding='utf-8'))
    if logistic.get('model_version') != manifest.get('model_version'):
        raise RuntimeError('logistic model_version does not match the manifest')
    if manifest.get('inputs_used_assumed_timing') is not True:
        raise RuntimeError('logistic model must say it was trained on assumed timing')
    if manifest.get('auto_promote') is not False:
        raise RuntimeError('logistic model must not auto-promote')
    return manifest, logistic


def load_quotes(history: Path) -> list[dict]:
    return feat.read_quote_rows(Path(history))[0]


def write_paper_log(path: Path, rule: dict, rows: list[dict]) -> None:
    """Write the paper log. Does not write the rule file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    header = {
        'record': 'paper_rule',
        'places_bet': False,
        'paper_rule_version': rule['paper_rule_version'],
        'buffer': format(rule['buffer'], 'f'),
        'stake_contracts': format(rule['stake_contracts'], 'f'),
        'rule_sha256': rule['sha256'],
        'note': 'Paper log only. This file does not place a bet.',
    }
    lines = [json.dumps(header, sort_keys=True, separators=(',', ':'))]
    for row in rows:
        public = {key: value for key, value in row.items() if key not in ('has_quote', 'ungraded')}
        lines.append(json.dumps(public, sort_keys=True, separators=(',', ':')))
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8')


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Paper NBA moneyline calibration and price check.')
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--out', type=Path, default=None)
    parser.add_argument('--paper-log', type=Path, default=None)
    parser.add_argument('--root', type=Path, default=None)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    root = Path(args.root) if args.root else repo_root()
    rule = load_rule(rule_path(root))
    games = feat.load_games(root / 'data' / 'nba' / 'games.csv')
    features_path = root / 'data' / 'nba' / 'verified_timing' / 'nba_features.csv'
    import pandas as pd
    features = pd.read_csv(features_path, dtype={'game_id': str, 'home_team': str, 'away_team': str})
    _manifest, logistic = load_logistic(root / 'data' / 'nba' / 'models')
    frozen = odds.parse_time(_manifest['seed_frozen_utc'])
    quotes = load_quotes(args.history_dir)
    forecasts = comparison.load_forecast_rows(args.history_dir)
    report = build_report(games, quotes, forecasts, features, logistic, rule, frozen)
    text = render_report(report)
    print(text, end='')
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding='utf-8')
    log_path = args.paper_log or (root / 'data' / 'nba' / 'paper' / 'paper_picks.jsonl')
    write_paper_log(log_path, rule, report['paper_rows'])
    return 0


if __name__ == '__main__':
    sys.exit(main())
