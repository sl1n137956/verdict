#!/usr/bin/env python3
"""Write the read-only NBA paper summary the site is allowed to show.

The summary is a copy of fields already stored under odds/nba/paper-reports
on the odds-history branch. It does not recompute log loss, Brier, closing
value, or drawdown. A weekly scorecard or a daily coverage file is used when
that file is present. When it is not, the phase 8 log summary and the venue
gap tally are copied, and the missing scorecard fields stay missing.

This does not place a bet, change a paper rule, or edit decisions.jsonl.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import collect_odds as odds
import nba_calibration as paper
import nba_phase9_monitor as phase9


RECORD = 'paper_testing_public_summary'
SUMMARY_NAME = 'public-summary.json'
VENUES = ('draftkings', 'kalshi', 'polymarket_us')
PLATFORM = {
    'draftkings': 'DraftKings',
    'kalshi': 'Kalshi',
    'polymarket_us': 'Polymarket US',
}
RUN_FILE = re.compile(r'\d+\.\d+\.json$')
WEEK_FILE = re.compile(r'\d{4}-W\d{2}\.json$')
DAY_FILE = re.compile(r'\d{4}-\d{2}-\d{2}\.json$')
BANNED_KEYS = frozenset({
    'suggested_stake',
    'shadow_stake_units',
    'shadow_action',
    'break_even',
    'edge',
    'win_usd',
    'loss_usd',
    'win_units',
    'loss_units',
    'cash_usd',
    'net_profit_usd',
    'home_win_prob',
    'authorization',
    'api_key',
    'token',
    'secret',
    'password',
})
LIVE_FLAGS = ('places_bet', 'live_recommendation', 'sizing_active', 'auto_promote')


def _dump(payload) -> str:
    return json.dumps(payload, sort_keys=True, separators=(',', ':')) + '\n'


def _load(path: Path):
    if not path.is_file():
        return None, 'missing'
    try:
        document = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return None, 'unreadable'
    if not isinstance(document, dict):
        return None, 'unreadable'
    return document, 'ok'


def _read_jsonl(path: Path):
    if not path.is_file():
        return None, 'missing'
    rows = []
    try:
        text = path.read_text(encoding='utf-8')
    except OSError:
        return None, 'unreadable'
    for line in text.splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            return None, 'unreadable'
        if not isinstance(row, dict):
            return None, 'unreadable'
        rows.append(row)
    return rows, 'ok'


def _int(value):
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def _str(value):
    if isinstance(value, str):
        return value
    return None


def _bool(value):
    if isinstance(value, bool):
        return value
    return None


def _decimal(value):
    """Keep a stored decimal string. Do not reformat a number."""
    if isinstance(value, str):
        return value
    return None


def _reject_live(payload) -> None:
    if isinstance(payload, dict):
        for flag in LIVE_FLAGS:
            if payload.get(flag) is True:
                raise RuntimeError(f'{flag} is true. No paper summary was written.')
        for key in payload:
            if key in BANNED_KEYS:
                raise RuntimeError(f'{key} is not part of the public summary. No paper summary was written.')
            _reject_live(payload[key])
    elif isinstance(payload, list):
        for item in payload:
            _reject_live(item)


def _source(path: str, status: str) -> dict:
    return {'path': path, 'status': status}


def _named(directory: Path, pattern: re.Pattern, record: str):
    if not directory.is_dir():
        return None, 'missing'
    matches = sorted(path for path in directory.glob('*.json') if pattern.fullmatch(path.name))
    if not matches:
        return None, 'missing'
    document, status = _load(matches[-1])
    if status != 'ok':
        return None, status
    if document.get('record') != record:
        return None, 'unreadable'
    return document, 'ok'


def _latest_report_run(directory: Path):
    best = None
    if not directory.is_dir():
        return None
    for path in directory.glob('*.json'):
        if not RUN_FILE.fullmatch(path.name):
            continue
        stem = path.stem
        left, right = stem.split('.')
        key = (int(left), int(right))
        if best is None or key > best[0]:
            best = (key, stem)
    return None if best is None else best[1]


def _snapshot_rows(decision: dict):
    snapshot = decision.get('snapshot_run_id')
    rows = []
    for row in decision.get('rows') or []:
        if not isinstance(row, dict) or row.get('source') != 'snapshot':
            continue
        if row.get('run_id') not in (None, snapshot):
            continue
        rows.append(row)
    return rows


def _team_name(row: dict):
    bet = row.get('bet')
    if not isinstance(bet, str) or not bet.endswith(' moneyline'):
        return None
    name = bet[:-len(' moneyline')].strip()
    return name or None


def _names(decision: dict):
    home = away = None
    home_conflict = away_conflict = False
    for row in _snapshot_rows(decision):
        name = _team_name(row)
        if not name:
            continue
        if row.get('side') == 'home':
            if home is None:
                home = name
            elif home != name:
                home_conflict = True
        elif row.get('side') == 'away':
            if away is None:
                away = name
            elif away != name:
                away_conflict = True
    return None if home_conflict else home, None if away_conflict else away


def _probability(decision: dict):
    lows = []
    highs = []
    for row in _snapshot_rows(decision):
        low = row.get('model_probability_low')
        high = row.get('model_probability_high')
        if low not in (None, '') and low not in lows:
            lows.append(low)
        if high not in (None, '') and high not in highs:
            highs.append(high)
    if len(lows) == 1 and len(highs) == 1 and isinstance(lows[0], str) and isinstance(highs[0], str):
        return lows[0], highs[0], 'range'
    return None, None, 'insufficient'


def _pick(rows: list[dict]):
    picked = [
        row for row in rows
        if row.get('paper_pick') is True and row.get('action') == 'pick'
    ]
    if len(picked) > 1:
        return 'disagreement', None
    if len(picked) == 1:
        return 'pick', _str(picked[0].get('bet'))
    return 'pass', None


def _settlement_side(settlement: dict | None):
    if not isinstance(settlement, dict):
        return None
    if settlement.get('paper_pick') is True:
        return 'pick'
    if settlement.get('result') == 'pass' or settlement.get('paper_pick') is False:
        return 'pass'
    if settlement.get('result') in {'win', 'loss', 'push', 'void'}:
        return 'pick'
    return None


def _public_settlement(row: dict | None):
    if not isinstance(row, dict):
        return None
    return {
        'result': _str(row.get('result')),
        'winner': _str(row.get('winner')),
        'home_score': _int(row.get('home_score')),
        'away_score': _int(row.get('away_score')),
        'result_available_utc': _str(row.get('result_available_utc')),
        'clv_per_unit': None if row.get('clv_per_unit') in (None, '') else _decimal(row.get('clv_per_unit')),
        'clv_reason': _str(row.get('clv_reason')),
        'net_units': None if row.get('net_units') in (None, '') else _decimal(row.get('net_units')),
        'cash_risked_usd': None if row.get('cash_risked_usd') in (None, '') else _decimal(row.get('cash_risked_usd')),
        'paper_pick': _bool(row.get('paper_pick')),
        'appended_by_run_id': _str(row.get('appended_by_run_id')),
    }


def _project(decision: dict, settlement: dict | None, *, status: str, duplicate_lock: bool, settlement_count: int):
    rows = _snapshot_rows(decision)
    home, away = _names(decision)
    low, high, probability_status = _probability(decision)
    pick_or_pass, pick_label = _pick(rows)
    settled_side = _settlement_side(settlement)
    if settled_side is not None and settled_side != pick_or_pass:
        pick_or_pass = 'disagreement'
        pick_label = None
    actions = [row.get('action') for row in rows]
    projected = {
        'decision_key': _str(decision.get('decision_key')),
        'game_id': _str(decision.get('game_id')),
        'paper_rule_version': _str(decision.get('paper_rule_version')),
        'status': status,
        'starts_at_utc': _str(decision.get('starts_at_utc')),
        'capture_utc': _str(decision.get('capture_utc')),
        'snapshot_run_id': _str(decision.get('snapshot_run_id')),
        'away_name': away,
        'home_name': home,
        'pick_or_pass': pick_or_pass,
        'pick_label': pick_label,
        'ungradable': bool(actions) and all(action == 'ungradable' for action in actions),
        'probability_low': low,
        'probability_high': high,
        'probability_status': probability_status,
        'settlement': _public_settlement(settlement),
        'settlement_count': settlement_count,
    }
    if status == 'locked':
        projected['locked_by_run_id'] = _str(decision.get('locked_by_run_id'))
        projected['duplicate_lock'] = duplicate_lock
    return projected


def _decisions(lines):
    lock_counts = {}
    first_lock = {}
    latest_provisional = {}
    settlements = {}
    settlement_counts = {}
    for row in lines:
        record = row.get('record')
        key = row.get('decision_key')
        if not isinstance(key, str) or not key:
            continue
        if record == 'paper_decision_lock':
            lock_counts[key] = lock_counts.get(key, 0) + 1
            if key not in first_lock:
                first_lock[key] = row
        elif record == 'paper_decision' and row.get('status') == 'provisional':
            current = latest_provisional.get(key)
            stamp = (row.get('capture_utc') or '', row.get('snapshot_run_id') or '')
            if current is None or stamp >= (current.get('capture_utc') or '', current.get('snapshot_run_id') or ''):
                latest_provisional[key] = row
        elif record == 'paper_settlement':
            settlements[key] = row
            settlement_counts[key] = settlement_counts.get(key, 0) + 1
    locked = []
    for key, decision in first_lock.items():
        locked.append(_project(
            decision,
            settlements.get(key),
            status='locked',
            duplicate_lock=lock_counts.get(key, 0) > 1,
            settlement_count=settlement_counts.get(key, 0),
        ))
    provisional = []
    for key, decision in latest_provisional.items():
        if key in first_lock:
            continue
        provisional.append(_project(
            decision,
            None,
            status='provisional',
            duplicate_lock=False,
            settlement_count=0,
        ))
    locked.sort(key=lambda row: (row.get('starts_at_utc') or '', row.get('game_id') or ''))
    provisional.sort(key=lambda row: (row.get('starts_at_utc') or '', row.get('game_id') or ''))
    return locked, provisional


def _review_public(status: dict, source: str, count_status: str) -> dict:
    public = {
        'source': source,
        'count_status': count_status,
        'review_floor_settled_picks_with_close': status.get('review_floor_settled_picks_with_close'),
        'review_floor_nba_weeks': status.get('review_floor_nba_weeks'),
        'settled_with_close': status.get('settled_with_close'),
        'nba_weeks_with_close': status.get('nba_weeks_with_close'),
        'review_earned': status.get('review_earned') if isinstance(status.get('review_earned'), bool) else None,
        'live_eligible': False,
        'automatic_live_promotion': False,
        'live_promotion': 'never_automatic',
        'note': 'Reaching the floor earns a review. It does not make the paper rule live.',
    }
    if status.get('live_eligible') not in (None, False) or status.get('automatic_live_promotion') not in (None, False):
        raise RuntimeError('a review marked itself live. No paper summary was written.')
    if public['live_promotion'] != 'never_automatic':
        raise RuntimeError('live promotion is not never_automatic. No paper summary was written.')
    return public


def _count_review(lines: list[dict]) -> dict:
    locks = {}
    settlements = {}
    for row in lines:
        key = row.get('decision_key')
        if not isinstance(key, str):
            continue
        if row.get('record') == 'paper_decision_lock' and key not in locks:
            locks[key] = row
        elif row.get('record') == 'paper_settlement':
            settlements[key] = row
    count = 0
    weeks = set()
    for key, settlement in settlements.items():
        if settlement.get('result') not in {'win', 'loss', 'push'}:
            continue
        if settlement.get('paper_pick') is False or settlement.get('clv_reason') == 'no_pick':
            continue
        if settlement.get('clv_per_unit') in (None, ''):
            continue
        count += 1
        start = odds.parse_time((locks.get(key) or {}).get('starts_at_utc'))
        if start is not None:
            weeks.add(paper.block_key(start))
    return phase9.review_status(count, len(weeks))


def _review(weekly, lines, lines_status: str) -> dict:
    review = weekly.get('review') if isinstance(weekly, dict) else None
    if isinstance(review, dict) and 'settled_with_close' in review and 'nba_weeks_with_close' in review:
        return _review_public(dict(review), 'phase9_weekly_scorecard', 'counted')
    if lines_status != 'ok':
        blank = phase9.review_status(0, 0)
        public = _review_public(blank, 'not_on_file', 'unreadable' if lines_status == 'unreadable' else 'missing')
        public['settled_with_close'] = None
        public['nba_weeks_with_close'] = None
        public['review_earned'] = None
        why = 'could not be read' if lines_status == 'unreadable' else 'is not on file'
        public['note'] = (
            f'The decision log {why}. The review count was not filled in. '
            'Reaching the floor earns a review. It does not make the paper rule live.'
        )
        return public
    return _review_public(_count_review(lines or []), 'decision_log', 'counted')


def _buckets(calibration: dict) -> list[dict]:
    buckets = []
    for band in calibration.get('buckets') or []:
        if not isinstance(band, dict):
            continue
        buckets.append({
            'low': band.get('low') if isinstance(band.get('low'), str) else None,
            'high': band.get('high') if isinstance(band.get('high'), str) else None,
            'games': _int(band.get('games')),
            'average_forecast': band.get('average_forecast') if isinstance(band.get('average_forecast'), str) else None,
            'wins': _int(band.get('wins')),
            'insufficient': band.get('insufficient') if isinstance(band.get('insufficient'), bool) else None,
        })
    return buckets


def _forecast(weekly, bet_summary) -> dict:
    if isinstance(weekly, dict) and isinstance(weekly.get('calibration'), dict):
        calibration = weekly['calibration']
        return {
            'source': 'phase9_weekly_scorecard',
            'source_week': _str(weekly.get('week')),
            'as_of_utc': _str(weekly.get('as_of_utc')),
            'status': _str(calibration.get('status')) or _str(weekly.get('status')) or 'insufficient',
            'games': _int(calibration.get('games')),
            'includes_passes': _bool(calibration.get('includes_passes')),
            'passes_included': _int(weekly.get('passes_included')),
            'brier': _decimal(calibration.get('brier')),
            'log_loss': _decimal(calibration.get('log_loss')),
            'buckets': _buckets(calibration),
            'buckets_status': 'on_file',
            'note': _str(calibration.get('note')) or _str(weekly.get('note')),
        }
    calibration = bet_summary.get('calibration') if isinstance(bet_summary, dict) else None
    if isinstance(calibration, dict):
        games = _int(calibration.get('games'))
        scored = bool(games) and calibration.get('brier') not in (None, '') and calibration.get('log_loss') not in (None, '')
        return {
            'source': 'phase8_bet_log_summary',
            'source_week': None,
            'as_of_utc': None,
            'status': 'scored' if scored else 'insufficient',
            'games': games,
            'includes_passes': _bool(calibration.get('includes_passes')),
            'passes_included': None,
            'brier': _decimal(calibration.get('brier')) if scored else None,
            'log_loss': _decimal(calibration.get('log_loss')) if scored else None,
            'buckets': [],
            'buckets_status': 'not_on_file',
            'note': (
                'Log loss and Brier are copied from the phase 8 paper log. '
                'Calibration bands are written on the weekly scorecard. That file is not on file.'
            ),
        }
    return {
        'source': 'not_on_file',
        'source_week': None,
        'as_of_utc': None,
        'status': 'insufficient',
        'games': None,
        'includes_passes': None,
        'passes_included': None,
        'brier': None,
        'log_loss': None,
        'buckets': [],
        'buckets_status': 'not_on_file',
        'note': 'No forecast score is on file. Nothing was filled in.',
    }


def _venue_betting(block: dict | None, *, weekly: bool) -> dict:
    block = block if isinstance(block, dict) else {}
    public = {
        'picks': _int(block.get('picks')),
        'net_units': _decimal(block.get('net_units')) if weekly else None,
        'cash_risked_usd': _decimal(block.get('cash_risked_usd')),
        'roi': _decimal(block.get('roi')) if block.get('roi') not in (None, '') else None,
        'max_drawdown_units': _decimal(block.get('max_drawdown_units')) if weekly else None,
        'clv_with_close': _int(block.get('clv_with_close')) if weekly else _int(block.get('with_close')),
        'clv_missing': _int(block.get('clv_missing')) if weekly else None,
        'clv_coverage': _decimal(block.get('clv_coverage')) if weekly else _decimal(block.get('share')),
    }
    return public


def _betting(weekly, bet_summary) -> dict:
    if isinstance(weekly, dict) and isinstance(weekly.get('settled'), dict):
        settled = weekly['settled']
        by_venue = {}
        for venue in VENUES:
            by_venue[venue] = _venue_betting((settled.get('by_venue') or {}).get(venue), weekly=True)
            by_venue[venue]['platform'] = PLATFORM[venue]
        picks = _int(settled.get('settled'))
        return {
            'source': 'phase9_weekly_scorecard',
            'status': 'insufficient' if not picks else 'scored',
            'picks_only': True,
            'includes_passes': False,
            'settled_picks': picks,
            'net_units': _decimal(settled.get('net_units')),
            'cash_risked_usd': _decimal(settled.get('cash_risked_usd')),
            'roi': _decimal(settled.get('roi')) if settled.get('roi') not in (None, '') else None,
            'clv_mean': _decimal(settled.get('clv_mean')),
            'clv_with_close': _int(settled.get('clv_with_close')),
            'clv_missing': _int(settled.get('clv_missing')),
            'clv_coverage': _decimal(settled.get('clv_coverage')),
            'max_drawdown_units': _decimal(settled.get('max_drawdown_units')),
            'by_venue': by_venue,
            'net_units_on_file': 'net_units' in settled,
            'drawdown_on_file': 'max_drawdown_units' in settled,
            'note': 'Settled paper picks only. Passes are not in this count. Closing value is fee-adjusted.',
        }
    roi = bet_summary.get('roi') if isinstance(bet_summary, dict) else None
    clv = bet_summary.get('clv') if isinstance(bet_summary, dict) else None
    if isinstance(roi, dict) or isinstance(clv, dict):
        roi = roi if isinstance(roi, dict) else {}
        clv = clv if isinstance(clv, dict) else {}
        by_venue = {}
        for venue in VENUES:
            block = _venue_betting((roi.get('by_venue') or {}).get(venue), weekly=False)
            close = (clv.get('by_venue') or {}).get(venue) if isinstance(clv.get('by_venue'), dict) else {}
            if isinstance(close, dict):
                block['clv_with_close'] = _int(close.get('with_close'))
                block['clv_coverage'] = _decimal(close.get('share')) if close.get('share') not in (None, '') else None
            block['platform'] = PLATFORM[venue]
            by_venue[venue] = block
        picks = _int(roi.get('picks'))
        return {
            'source': 'phase8_bet_log_summary',
            'status': 'insufficient' if not picks else 'scored',
            'picks_only': True,
            'includes_passes': False,
            'settled_picks': picks,
            'net_units': None,
            'cash_risked_usd': _decimal(roi.get('cash_risked_usd')),
            'roi': _decimal(roi.get('roi')) if roi.get('roi') not in (None, '') else None,
            'clv_mean': _decimal(clv.get('mean')) if clv.get('mean') not in (None, '') else None,
            'clv_with_close': _int(clv.get('with_close')),
            'clv_missing': None,
            'clv_coverage': None,
            'max_drawdown_units': None,
            'by_venue': by_venue,
            'net_units_on_file': False,
            'drawdown_on_file': False,
            'note': (
                'ROI and fee-adjusted closing value are copied from the phase 8 paper log. '
                'Net units and drawdown are written on the weekly scorecard. That file is not on file. '
                'Passes are not in this count.'
            ),
        }
    return {
        'source': 'not_on_file',
        'status': 'insufficient',
        'picks_only': True,
        'includes_passes': False,
        'settled_picks': None,
        'net_units': None,
        'cash_risked_usd': None,
        'roi': None,
        'clv_mean': None,
        'clv_with_close': None,
        'clv_missing': None,
        'clv_coverage': None,
        'max_drawdown_units': None,
        'by_venue': {},
        'net_units_on_file': False,
        'drawdown_on_file': False,
        'note': 'No betting result is on file. Nothing was filled in.',
    }


def _gap_venue(block: dict) -> dict:
    blocked = block.get('blocked_grading') if isinstance(block.get('blocked_grading'), dict) else {}
    return {
        'rows': _int(block.get('rows')),
        'sides': _int(block.get('sides')),
        'missing_size_or_depth': _int(block.get('missing_size_or_depth')),
        'insufficient_size_or_depth': _int(block.get('insufficient_size_or_depth')),
        'missing_or_insufficient_size_or_depth': _int(block.get('missing_or_insufficient_size_or_depth')),
        'missing_settlement_or_postponement': _int(block.get('missing_settlement_or_postponement')),
        'missing_fee_tier': _int(block.get('missing_fee_tier')),
        'blocked_grading': {
            'rows': _int(blocked.get('rows')),
            'missing_or_insufficient_depth': _int(blocked.get('missing_or_insufficient_depth')),
            'missing_or_unknown_fees': _int(blocked.get('missing_or_unknown_fees')),
            'unknown_or_mismatched_settlement': _int(blocked.get('unknown_or_mismatched_settlement')),
        },
    }


def _coverage(daily, gap) -> dict:
    public_daily = None
    if isinstance(daily, dict):
        venues = {}
        for venue in VENUES:
            block = (daily.get('venues') or {}).get(venue) if isinstance(daily.get('venues'), dict) else None
            if not isinstance(block, dict):
                venues[venue] = None
                continue
            venues[venue] = {
                'platform': _str(block.get('platform')) or PLATFORM[venue],
                'rows': _int(block.get('rows')),
                'sides': _int(block.get('sides')),
                'missing_fees': _int(block.get('missing_fees')),
                'missing_depth_or_limits': _int(block.get('missing_depth_or_limits')),
                'missing_settlement_rules': _int(block.get('missing_settlement_rules')),
                'blocked_rows': _int(block.get('blocked_rows')),
                'blocked_sides': _int(block.get('blocked_sides')),
                'unblocked_sides': _int(block.get('unblocked_sides')),
                'blocked': _bool(block.get('blocked')),
            }
        drop = daily.get('coverage_drop') if isinstance(daily.get('coverage_drop'), dict) else {}
        public_daily = {
            'source': 'phase9_daily_coverage',
            'status': _str(daily.get('status')),
            'report_day': _str(daily.get('report_day')),
            'report_clock_utc': _str(daily.get('report_clock_utc')),
            'venues': venues,
            'blocked_venues': [venue for venue in (daily.get('blocked_venues') or []) if venue in VENUES],
            'eligible_closing_quotes': _int(daily.get('eligible_closing_quotes')),
            'missing_eligible_closing_quotes': _int(daily.get('missing_eligible_closing_quotes')),
            'close_window_not_reached': _int(daily.get('close_window_not_reached')),
            'close_time_missing': _int(daily.get('close_time_missing')),
            'coverage_drop': _bool(drop.get('coverage_drop')),
            'coverage_drop_message': _str(drop.get('message')),
            'note': _str(daily.get('note')),
        }
    public_gap = None
    if isinstance(gap, dict) and isinstance(gap.get('venues'), dict):
        venues = {}
        blocking = gap.get('snapshots_blocking_grade') if isinstance(gap.get('snapshots_blocking_grade'), dict) else {}
        for venue in VENUES:
            block = gap['venues'].get(venue)
            venues[venue] = None if not isinstance(block, dict) else _gap_venue(block)
            if isinstance(venues[venue], dict):
                venues[venue]['platform'] = PLATFORM[venue]
                venues[venue]['snapshots_blocking_grade'] = _int(blocking.get(venue))
        public_gap = {
            'source': 'venue_gap_summary',
            'snapshots': _int(gap.get('snapshots')),
            'venues': venues,
            'note': _str(gap.get('note')),
        }
    return {
        'daily_status': 'on_file' if public_daily else 'not_on_file',
        'daily': public_daily,
        'gap_status': 'on_file' if public_gap else 'not_on_file',
        'gap': public_gap,
    }


def _integrity(state, state_status: str, report_dir: Path) -> dict:
    if state_status != 'ok' or not isinstance(state, dict) or not isinstance(state.get('paused'), bool):
        fallback = _latest_report_run(report_dir) if state_status != 'ok' else None
        return {
            'source': 'phase9_monitor_state',
            'status': 'missing' if state_status == 'missing' else 'unreadable',
            'paused': None,
            'reason': None,
            'reasons': [],
            'last_report_run_id': fallback,
            'last_report_at_utc': None,
            'feature_freshness': None,
            'awaiting_replay': None,
            'quote_rows': None,
            'forecast_rows': None,
            'missing_forecast_information_time': None,
            'note': (
                'Monitor state is not on file. This summary does not call the feed running.'
                if state_status == 'missing' else
                'Monitor state could not be read. This summary does not call the feed running.'
            ),
        }
    fresh = state.get('feature_freshness') if isinstance(state.get('feature_freshness'), dict) else {}
    reasons = [item for item in (state.get('reasons') or []) if isinstance(item, str)]
    return {
        'source': 'phase9_monitor_state',
        'status': 'paused' if state.get('paused') else 'running',
        'paused': state.get('paused'),
        'reason': _str(state.get('reason')),
        'reasons': reasons,
        'last_report_run_id': _str(state.get('run_id')),
        'last_report_at_utc': _str(state.get('timestamp')),
        'feature_freshness': {
            'built_at_utc': _str(fresh.get('built_at_utc')),
            'age_hours': _decimal(fresh.get('age_hours')),
            'stale': _bool(fresh.get('stale')),
            'stale_after_hours': _int(fresh.get('stale_after_hours')),
            'source': _str(fresh.get('source')),
        },
        'awaiting_replay': _bool(state.get('awaiting_replay')),
        'quote_rows': _int(state.get('quote_rows')),
        'forecast_rows': _int(state.get('forecast_rows')),
        'missing_forecast_information_time': _int(state.get('missing_forecast_information_time')),
        'note': _str(state.get('note')),
    }


def _versions(lines) -> list[str]:
    found = []
    for row in lines or []:
        version = row.get('paper_rule_version')
        if isinstance(version, str) and version and version not in found:
            found.append(version)
    return sorted(found)


def build_summary(history: Path) -> dict:
    history = Path(history)
    report_dir = history / 'odds' / 'nba' / 'paper-reports'
    monitor_dir = report_dir / 'monitor'
    state, state_status = _load(monitor_dir / 'state.json')
    if state_status == 'ok' and state.get('record') not in (None, 'phase9_monitor_state'):
        state, state_status = None, 'unreadable'
    lines, lines_status = _read_jsonl(report_dir / 'decisions.jsonl')
    gap, gap_status = _load(report_dir / 'gap-summary.json')
    if gap_status == 'ok' and gap.get('record') != 'venue_gap_summary':
        gap, gap_status = None, 'unreadable'
    bet, bet_status = _load(report_dir / 'bet-log-summary.json')
    if bet_status == 'ok' and bet.get('record') != 'paper_bet_summary':
        bet, bet_status = None, 'unreadable'
    weekly, weekly_status = _named(monitor_dir / 'weekly', WEEK_FILE, 'phase9_weekly_scorecard')
    daily, daily_status = _named(monitor_dir / 'daily', DAY_FILE, 'phase9_daily_coverage')
    locked, provisional = _decisions(lines or []) if lines_status == 'ok' else ([], [])
    versions = _versions(lines if lines_status == 'ok' else [])
    summary = {
        'record': RECORD,
        'sport': 'nba',
        'paper_only': True,
        'places_bet': False,
        'live_recommendation': False,
        'sizing_active': False,
        'auto_promote': False,
        'execution': 'simulated',
        'paper_rule_version': versions[0] if len(versions) == 1 else None,
        'paper_rule_versions': versions,
        'sources': [
            _source('odds/nba/paper-reports/monitor/state.json', state_status),
            _source('odds/nba/paper-reports/decisions.jsonl', lines_status),
            _source('odds/nba/paper-reports/bet-log-summary.json', bet_status),
            _source('odds/nba/paper-reports/gap-summary.json', gap_status),
            _source('odds/nba/paper-reports/monitor/weekly', weekly_status),
            _source('odds/nba/paper-reports/monitor/daily', daily_status),
        ],
        'integrity': _integrity(state, state_status, report_dir),
        'decisions_status': lines_status,
        'locked_decisions': locked if lines_status == 'ok' else None,
        'provisional_decisions': provisional if lines_status == 'ok' else None,
        'forecast': _forecast(weekly, bet),
        'betting': _betting(weekly, bet),
        'review': _review(weekly, lines, lines_status),
        'venues': _coverage(daily, gap),
        'note': 'Paper only. Reaching the review floor starts a review. It does not make the rule live.',
    }
    _reject_live(summary)
    for flag in LIVE_FLAGS:
        if summary[flag] is not False:
            raise RuntimeError(f'{flag} must stay false. No paper summary was written.')
    if summary['paper_only'] is not True:
        raise RuntimeError('paper_only must stay true. No paper summary was written.')
    return summary


def write_summary(history: Path, output: Path | None = None) -> Path:
    history = Path(history)
    path = Path(output) if output is not None else history / 'odds' / 'nba' / 'paper-reports' / SUMMARY_NAME
    payload = build_summary(history)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(_dump(payload), encoding='utf-8')
    return path


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Write the read-only NBA paper summary. Does not place a bet.')
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--output', type=Path, default=None)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    try:
        path = write_summary(args.history_dir, args.output)
    except Exception as exc:
        print(f'NBA paper summary was not written: {exc}')
        return 1
    print(f'Wrote {path}. Paper only. This file does not place a bet.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
