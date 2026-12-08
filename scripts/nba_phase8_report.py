#!/usr/bin/env python3
"""Phase 8 paper report for one collector snapshot.

This does not fetch odds, retrain a model, place a bet, or make a live
recommendation. It reads the quotes and forecasts the collector and the seed
forecast job already saved.

The snapshot is the triggering collector run_id. A newer snapshot already on
the branch is not a substitute. If that snapshot is not on disk, the script
writes nothing.

Inside that snapshot the decision follows paper rule v4. A quote counts only
when its capture is still at least 60 minutes before tip. A forecast is used
only when its recorded run_id is exactly that quote run. A row with no run_id
stays ungradable and is not assigned to a run by the clock. Nothing is
backfilled.

The ranked table can have zero candidates. That is a result, not a prompt to
loosen the buffer, the cutoff, or the 30-game band. Suggested stake is one
flat paper unit. The sizing shadow stays inactive.

Usage:
    python scripts/nba_phase8_report.py --history-dir /path/to/odds-history \\
        --run-id 48036427386.1
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from decimal import Decimal
from pathlib import Path

import compare_nba_models as comparison
import nba_backtest as backtest
import nba_calibration as paper
import nba_seed_elo as seeds
import nba_selection as selection
import collect_odds as odds
import forecast_nba_seed_elo as forecast


VENUES = paper.VENUES
PLATFORM_NAME = {
    'draftkings': 'DraftKings',
    'kalshi': 'Kalshi',
    'polymarket_us': 'Polymarket US',
}
FLAT_STAKE = '1 paper unit'
REPORT_DIR = Path('odds') / 'nba' / 'paper-reports'
TRIGGER_DIR = Path('odds') / 'nba' / 'forecasts' / 'triggers'
BET_LOG_NAME = 'bet-log.jsonl'
GAP_HISTORY_NAME = 'gap-history.jsonl'
GAP_SUMMARY_NAME = 'gap-summary.json'
BET_SUMMARY_NAME = 'bet-log-summary.json'
CLOSE_BENCHMARK = (
    'last DraftKings two-sided no-vig quote from 30 minutes before tip up to but not including tip, '
    'on the same overtime treatment'
)


def repo_root() -> Path:
    return seeds.repo_root()


def _s(value):
    if isinstance(value, Decimal):
        return format(value, 'f')
    return value


def _dump(payload) -> str:
    return json.dumps(payload, sort_keys=True, separators=(',', ':')) + '\n'


def _load_json(path: Path) -> dict | None:
    try:
        document = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(document, dict):
        return None
    return document


def _decimal(value):
    return paper._decimal(value)


def _safe_token(value: str, label: str) -> str:
    text = str(value or '').strip()
    if not text or text in {'.', '..'} or '/' in text or '\\' in text or '\x00' in text:
        raise RuntimeError(
            f'{label} {value!r} is not a usable id. No paper report was written.'
        )
    return text


def report_dir(history: Path) -> Path:
    return Path(history) / REPORT_DIR


def trigger_path(history: Path, seed_run_id: str) -> Path:
    return Path(history) / TRIGGER_DIR / f'{seed_run_id}.json'


def compose_seed_run_id(workflow_run_id: str | None, attempt: str | None) -> str:
    """Seed-job id the next workflow_run event exposes: GITHUB_RUN_ID.GITHUB_RUN_ATTEMPT."""
    return forecast.compose_triggering_run_id(workflow_run_id or '', attempt or '')


def write_trigger_pointer(history: Path, seed_run_id: str, collector_run_id: str) -> bool:
    """Record which collector snapshot one seed-forecast run used.

    The paper report is triggered by that seed run, whose own Actions id is
    not the collector id. The file is the pin. A second write of the same
    pair changes nothing. A different collector id for the same seed run fails
    and leaves the file in place.
    """
    seed_run_id = _safe_token(seed_run_id, 'seed workflow run id')
    collector_run_id = _safe_token(collector_run_id, 'collector run id')
    path = trigger_path(history, seed_run_id)
    payload = {
        'collector_run_id': collector_run_id,
        'live_recommendation': False,
        'places_bet': False,
        'seed_workflow_run_id': seed_run_id,
    }
    text = _dump(payload)
    if path.exists():
        current = path.read_text(encoding='utf-8')
        if current == text:
            return False
        document = _load_json(path) or {}
        raise RuntimeError(
            f'seed run {seed_run_id} already points at collector snapshot '
            f'{document.get("collector_run_id")!r}, not {collector_run_id}. '
            'The pointer was not changed. No paper report was written.'
        )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8')
    return True


def read_trigger_pointer(history: Path, seed_run_id: str) -> str:
    seed_run_id = _safe_token(seed_run_id, 'seed workflow run id')
    path = trigger_path(history, seed_run_id)
    document = _load_json(path) if path.is_file() else None
    collector = None if document is None else document.get('collector_run_id')
    if not isinstance(collector, str) or not collector.strip():
        raise RuntimeError(
            f'triggering seed run {seed_run_id} did not record a collector snapshot. '
            'Refusing to use the latest snapshot. No paper report was written.'
        )
    if document.get('seed_workflow_run_id') not in (None, seed_run_id):
        raise RuntimeError(
            f'triggering seed run {seed_run_id} recorded '
            f'{document.get("seed_workflow_run_id")!r}. No paper report was written.'
        )
    return _safe_token(collector, 'collector run id')


def resolve_collector_run_id(history: Path, *, seed_workflow_run_id: str | None = None,
                             seed_workflow_run_attempt: str | None = None,
                             run_id: str | None = None) -> str:
    """Collector snapshot this report is allowed to grade.

    A seed-workflow id is looked up in the pointer that job wrote. It is not
    treated as a collector run_id. An explicit run_id is the manifest string.
    Neither path reads the newest file on the branch.
    """
    event_id = '' if seed_workflow_run_id is None else str(seed_workflow_run_id).strip()
    attempt = '' if seed_workflow_run_attempt is None else str(seed_workflow_run_attempt).strip()
    explicit = '' if run_id is None else str(run_id).strip()
    if event_id or attempt:
        seed_run_id = compose_seed_run_id(event_id, attempt)
        collector = read_trigger_pointer(history, seed_run_id)
        if explicit and explicit != collector:
            raise RuntimeError(
                f'triggering run id {explicit} does not match the collector snapshot '
                f'{collector} recorded for seed run {seed_run_id}. No paper report was written.'
            )
        return collector
    if not explicit:
        raise RuntimeError(
            'No triggering collector run id. Refusing to use the latest snapshot. '
            'No paper report was written.'
        )
    return _safe_token(explicit, 'collector run id')


def _postponement_text(quote: dict):
    settlement = quote.get('settlement') if isinstance(quote.get('settlement'), dict) else {}
    postponement = settlement.get('postponement')
    if postponement is None:
        postponement = quote.get('postponement_rule')
    if postponement is None or not str(postponement).strip():
        return None
    return str(postponement)


def _overtime_explicit(quote: dict) -> bool:
    settlement = quote.get('settlement') if isinstance(quote.get('settlement'), dict) else {}
    ot = str(quote.get('ot_check') or settlement.get('ot_check') or '').strip().lower()
    if settlement.get('ot_included') is False or ot in paper.OT_MISMATCH:
        return False
    return ot in paper.OT_EXPLICIT or settlement.get('ot_included') is True


def _size_absent(quote: dict) -> bool:
    if paper._decimal(quote.get('ask_size')) is not None:
        return False
    if paper._book_levels(quote):
        return False
    return not any(paper._nonempty(quote.get(name)) for name in paper.DEPTH_FIELDS)


def _fee_tier_missing(quote: dict) -> bool:
    """Polymarket US tier is missing unless the saved quote says the coefficient applies.

    A stored coefficient is not a tier. This does not set coefficient_applies.
    """
    schedule = quote.get('fee_schedule') if isinstance(quote.get('fee_schedule'), dict) else None
    if not schedule:
        return True
    return schedule.get('coefficient_applies') is not True


def _blank_venue_gap() -> dict:
    return {
        'rows': 0,
        'sides': 0,
        'missing_size_or_depth': 0,
        'insufficient_size_or_depth': 0,
        'missing_or_insufficient_size_or_depth': 0,
        'missing_overtime_rule': 0,
        'missing_postponement': 0,
        'missing_settlement_or_postponement': 0,
        'missing_fee_tier': None,
        'blocked_grading': {
            'missing_or_insufficient_depth': 0,
            'missing_or_unknown_fees': 0,
            'unknown_or_mismatched_settlement': 0,
            'rows': 0,
        },
    }


def measure_gaps(quotes: list[dict], run_id: str, stake: Decimal) -> dict:
    """Count missing fee, size, and settlement fields on this snapshot.

    Counts are the only output. No fee, size, or postponement rule is filled in.
    A field blocks grading when the saved-quote grade says so.
    """
    venues = {venue: _blank_venue_gap() for venue in VENUES}
    venues['polymarket_us']['missing_fee_tier'] = 0
    for quote in quotes:
        if paper.recorded_run_id(quote) != run_id:
            continue
        venue = str(quote.get('venue') or '').strip().lower()
        if venue not in venues:
            continue
        block = venues[venue]
        block['rows'] += 1
        side = str(quote.get('game_side') or quote.get('side') or '').strip().lower()
        if side not in ('home', 'away'):
            continue
        block['sides'] += 1
        grade = paper.grade_quote(venue, quote, stake)
        reasons = set(grade.get('ungradable_reasons') or [])
        if _size_absent(quote):
            block['missing_size_or_depth'] += 1
        elif 'missing_or_insufficient_depth' in reasons:
            block['insufficient_size_or_depth'] += 1
        if 'missing_or_insufficient_depth' in reasons or _size_absent(quote):
            block['missing_or_insufficient_size_or_depth'] += 1
        if not _overtime_explicit(quote):
            block['missing_overtime_rule'] += 1
        if _postponement_text(quote) is None:
            block['missing_postponement'] += 1
        if paper.settlement_detail(quote):
            block['missing_settlement_or_postponement'] += 1
        if venue == 'polymarket_us' and _fee_tier_missing(quote):
            block['missing_fee_tier'] += 1
        blocked = False
        for reason in (
            'missing_or_insufficient_depth',
            'missing_or_unknown_fees',
            'unknown_or_mismatched_settlement',
        ):
            if reason in reasons:
                block['blocked_grading'][reason] += 1
                blocked = True
        if blocked:
            block['blocked_grading']['rows'] += 1
    return {
        'record': 'venue_gap_snapshot',
        'run_id': run_id,
        'places_bet': False,
        'live_recommendation': False,
        'venues': venues,
    }


def summarize_gaps(records: list[dict]) -> dict:
    """Running tally. Null fee tiers stay null. Nothing is filled in."""
    venues = {venue: _blank_venue_gap() for venue in VENUES}
    venues['polymarket_us']['missing_fee_tier'] = 0
    blocking_snapshots = {venue: 0 for venue in VENUES}
    for record in records:
        for venue in VENUES:
            source = (record.get('venues') or {}).get(venue) or {}
            target = venues[venue]
            for key in (
                'rows', 'sides', 'missing_size_or_depth', 'insufficient_size_or_depth',
                'missing_or_insufficient_size_or_depth', 'missing_overtime_rule',
                'missing_postponement', 'missing_settlement_or_postponement',
            ):
                target[key] += int(source.get(key) or 0)
            if venue == 'polymarket_us':
                target['missing_fee_tier'] += int(source.get('missing_fee_tier') or 0)
            blocked = (source.get('blocked_grading') or {})
            for reason in (
                'missing_or_insufficient_depth',
                'missing_or_unknown_fees',
                'unknown_or_mismatched_settlement',
                'rows',
            ):
                target['blocked_grading'][reason] += int(blocked.get(reason) or 0)
            if int(blocked.get('rows') or 0) > 0:
                blocking_snapshots[venue] += 1
    return {
        'record': 'venue_gap_summary',
        'places_bet': False,
        'live_recommendation': False,
        'snapshots': len(records),
        'snapshots_blocking_grade': blocking_snapshots,
        'venues': venues,
        'note': (
            'Counts of missing or insufficient saved fields. '
            'Fees, sizes, and settlement rules are not filled in.'
        ),
    }


def _group(games, quotes, forecasts):
    by_id = {game['game_id']: game for game in games}
    by_pair = defaultdict(list)
    for game in games:
        home = game.get('home')
        away = game.get('away')
        if home and away:
            by_pair[(home, away)].append(game)
    quote_groups = defaultdict(list)
    forecast_groups = defaultdict(list)
    for quote in quotes:
        venue = str(quote.get('venue') or '').strip().lower()
        if venue in {'polymarket', 'polymarket_intl', 'polymarket_international'}:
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
    wanted = {paper.PICK_ENGINE, paper.PAGE_MODEL, *seeds.ALL_VARIANTS}
    for row in forecasts:
        name = str(row.get('model_name') or '')
        if name not in wanted:
            continue
        game, _reason = paper.match_to_game(row, by_id, by_pair)
        if game is None:
            continue
        copied = dict(row)
        probability = paper._forecast_probability(copied, game)
        if probability is None:
            continue
        copied['home_win_prob'] = format(probability, 'f')
        forecast_groups[game['game_id']].append(copied)
    return by_id, by_pair, quote_groups, forecast_groups


def _band_history(games, quote_groups, forecast_groups, minutes: int, frozen) -> list[dict]:
    """Verified games scored the v4 way: latest eligible quote run, exact forecast join."""
    rows = []
    for game in games:
        if not paper.verified_final(game, frozen):
            continue
        chosen = paper.select_decision(
            game['starts_at'],
            quote_groups.get(game['game_id'], []),
            forecast_groups.get(game['game_id'], []),
            minutes,
        )
        if chosen['decision_time'] is None:
            continue
        pick = chosen['forecasts'].get(paper.PICK_ENGINE)
        if pick is None:
            continue
        home = game.get('home_score')
        away = game.get('away_score')
        if home is None or away is None or home == away:
            continue
        rows.append({
            'game_id': game['game_id'],
            'probability': pick['probability'],
            'label': 1 if home > away else 0,
            'result_available_utc': game.get('result_available_utc'),
            'decision_time': chosen['decision_time'],
        })
    return rows


def _earlier_pairs(history: list[dict], game_id: str, decision_time, side: str):
    if decision_time is None:
        return []
    pairs = []
    cutoff = seeds.as_utc(decision_time)
    for row in history:
        if row['game_id'] == game_id:
            continue
        available = row.get('result_available_utc')
        if available is None or seeds.as_utc(available) >= cutoff:
            continue
        if side == 'home':
            pairs.append((row['probability'], row['label']))
        else:
            pairs.append((Decimal(1) - row['probability'], 1 - row['label']))
    return pairs


def _band_count(point, pairs, rule: dict) -> int:
    point = _decimal(point)
    if point is None:
        return 0
    index = paper.band_index(point, rule['bands'])
    if index is None:
        return 0
    low, high = rule['bands'][index]
    last = index == len(rule['bands']) - 1
    count = 0
    for forecast_value, _label in pairs:
        forecast_value = _decimal(forecast_value)
        if forecast_value is None:
            continue
        keep = low <= forecast_value <= high if last else low <= forecast_value < high
        if keep:
            count += 1
    return count


def _match_slate(item: dict, by_id: dict, by_pair: dict):
    row = {
        'game_id': item.get('game_id'),
        'home': item.get('home'),
        'away': item.get('away'),
        'scheduled_start_utc': item.get('scheduled_start_utc'),
    }
    game, _reason = paper.match_to_game(row, by_id, by_pair)
    return game


def _team_name(game: dict, slate: dict | None, side: str) -> str:
    if slate and slate.get(side):
        return str(slate[side])
    key = 'home' if side == 'home' else 'away'
    return str(game.get(key) or side)


def _inside_cutoff(quote: dict, start, minutes: int) -> bool:
    capture = paper._capture(quote, 'capture_utc')
    if capture is None or start is None:
        return False
    return not paper.at_or_before_deadline(capture, start, minutes)


def _grade_quote(venue: str, quote: dict, rule: dict):
    if venue == 'draftkings':
        grade = backtest._draftkings_grade(quote, rule['paper_risk_usd'])
        limit_value, limit_status = backtest.draftkings_limit(quote)
        limit_check = backtest.limit_against_risk(limit_value, limit_status, rule['paper_risk_usd'])
    else:
        grade = backtest._exchange_grade(venue, quote, rule['paper_risk_usd'])
        limit_value, limit_status, limit_check = None, 'not_applicable', 'not_applicable'
    return grade, backtest.ot_label(quote), limit_value, limit_status, limit_check


def _is_candidate(item: dict, ranges: dict, rule: dict) -> bool:
    side = item['side']
    packed = {side: ranges[side]}
    return backtest.choose_pick([item], packed, rule) is not None


def _row_shell(game, slate, venue, side, source: str) -> dict:
    team = _team_name(game, slate, side)
    return {
        'record': 'paper_bet',
        'source': source,
        'game_id': game.get('game_id'),
        'starts_at_utc': None if game.get('starts_at') is None else odds.iso(seeds.as_utc(game['starts_at'])),
        'bet': f'{team} moneyline',
        'platform': PLATFORM_NAME[venue],
        'venue': venue,
        'side': side,
        'rank': None,
        'candidate': False,
        'paper_pick': False,
        'action': 'pass',
        'model_probability_range': None,
        'model_probability_low': None,
        'model_probability_high': None,
        'market_probability': None,
        'edge': None,
        'suggested_stake': None,
        'confidence': 'insufficient',
        'main_reasons': [],
        'details': [],
        'places_bet': False,
        'live_recommendation': False,
        'sizing_active': False,
        'auto_promote': False,
        'shadow_action': None,
        'shadow_stake_units': None,
        'run_id': None,
        'break_even': None,
        'cash_usd': None,
        'win_usd': None,
        'loss_usd': None,
        'win_units': None,
        'loss_units': None,
        'ot': None,
        'home_win_prob': None,
        'decision_time_utc': None,
    }


def _apply_range(row: dict, low, high, reliable: bool, note, count: int):
    if reliable and low is not None and high is not None:
        row['model_probability_low'] = _s(low)
        row['model_probability_high'] = _s(high)
        row['model_probability_range'] = f'{_s(low)} to {_s(high)}'
        row['confidence'] = f'{count} verified games'
    else:
        row['confidence'] = 'insufficient'
        if note and note not in row['main_reasons']:
            row['main_reasons'].append('model_range_insufficient')
            row['details'].append(note)


def _finish_reasons(row: dict):
    row['main_reasons'] = list(dict.fromkeys(row['main_reasons']))
    row['details'] = list(dict.fromkeys(row['details']))


def build_table(games, quotes, forecasts, *, run_id: str, paper_rule: dict, backtest_rule: dict,
                sizing: dict, frozen, slate: list[dict]) -> dict:
    """Ranked paper table for one pinned snapshot. Ungradable rows stay in the list."""
    minutes = int(paper_rule['decision_minutes_before_tip'])
    by_id, by_pair, quote_groups, forecast_groups = _group(games, quotes, forecasts)
    history = _band_history(games, quote_groups, forecast_groups, minutes, frozen)
    slate_by_game = {}
    wanted = []
    seen = set()
    shells = []
    for item in slate or []:
        matched = _match_slate(item, by_id, by_pair)
        if matched is None:
            start = odds.parse_time(item.get('scheduled_start_utc'))
            shell_id = str(item.get('game_id') or '')
            if start is None or not shell_id or shell_id in by_id:
                continue
            shell = {
                'game_id': shell_id,
                'starts_at': start,
                'home': item.get('home'),
                'away': item.get('away'),
                'home_score': None,
                'away_score': None,
                'result_available_utc': None,
            }
            shells.append(shell)
            matched = shell
            by_id[shell_id] = shell
        slate_by_game[matched['game_id']] = item
        if matched['game_id'] not in seen:
            wanted.append(matched)
            seen.add(matched['game_id'])
    for game in games:
        rows = quote_groups.get(game['game_id'], [])
        if any(paper.recorded_run_id(row) == run_id for row in rows) and game['game_id'] not in seen:
            wanted.append(game)
            seen.add(game['game_id'])
    for shell in shells:
        quote_groups.setdefault(shell['game_id'], [])
        forecast_groups.setdefault(shell['game_id'], [])

    table_rows = []
    for game in wanted:
        start = game.get('starts_at')
        game_quotes = quote_groups.get(game['game_id'], [])
        game_forecasts = forecast_groups.get(game['game_id'], [])
        pinned_quotes = [
            row for row in game_quotes
            if paper.recorded_run_id(row) == run_id or paper.recorded_run_id(row) is None
        ]
        pinned_forecasts = [
            row for row in game_forecasts
            if paper.recorded_run_id(row) == run_id or paper.recorded_run_id(row) is None
        ]
        # v4 join, restricted to this snapshot plus rows that have no run_id.
        # A newer run's quotes are not in this list, so they cannot become the decision.
        chosen = paper.select_decision(start, pinned_quotes, pinned_forecasts, minutes)
        if chosen['snapshot_run_id'] not in (None, run_id):
            raise RuntimeError(
                f'snapshot {run_id} selected {chosen["snapshot_run_id"]}. No paper report was written.'
            )
        home_forecast = chosen['forecasts'].get(paper.PICK_ENGINE)
        home_prob = None if home_forecast is None else home_forecast['probability']
        decision_time = chosen['decision_time']
        entry_blocked = backtest.actual_tip_blocks_entry(game, decision_time, minutes)
        slate = slate_by_game.get(game['game_id'])
        ranges = {}
        range_notes = {}
        for side in ('home', 'away'):
            point = None if home_prob is None else (home_prob if side == 'home' else Decimal(1) - home_prob)
            pairs = _earlier_pairs(history, game['game_id'], decision_time, side)
            low, high, reliable, note = paper.probability_range(point, pairs, paper_rule)
            ranges[side] = (low, high, reliable)
            range_notes[side] = (low, high, reliable, note, _band_count(point, pairs, paper_rule))
        for venue in VENUES:
            for side in ('home', 'away'):
                decision_quote = (chosen['quotes'].get(venue) or {}).get(side)
                bare = [
                    row for row in game_quotes
                    if paper.recorded_run_id(row) is None
                    and str(row.get('venue') or '') == venue
                    and str(row.get('game_side') or row.get('side') or '') == side
                ]
                inside = [
                    row for row in game_quotes
                    if paper.recorded_run_id(row) == run_id
                    and str(row.get('venue') or '') == venue
                    and str(row.get('game_side') or row.get('side') or '') == side
                    and _inside_cutoff(row, start, minutes)
                ]
                if decision_quote is not None:
                    item = _decision_item(
                        game, slate, venue, side, decision_quote, backtest_rule, ranges,
                        range_notes[side], home_prob, decision_time, run_id, entry_blocked,
                    )
                    table_rows.append(item['row'])
                elif inside:
                    table_rows.append(_ineligible_row(
                        game, slate, venue, side, inside[-1], run_id, backtest_rule['paper_risk_usd'],
                        range_notes[side],
                    ))
                elif bare:
                    table_rows.append(_bare_row(
                        game, slate, venue, side, bare[-1], start, minutes, backtest_rule['paper_risk_usd'],
                    ))
                else:
                    empty = _row_shell(game, slate, venue, side, 'snapshot')
                    empty['run_id'] = run_id
                    empty['action'] = 'pass'
                    empty['main_reasons'] = ['no_eligible_quote']
                    _apply_range(empty, *range_notes[side][:4], range_notes[side][4])
                    _finish_reasons(empty)
                    table_rows.append(empty)
                if decision_quote is not None and bare:
                    table_rows.append(_bare_row(
                        game, slate, venue, side, bare[-1], start, minutes, backtest_rule['paper_risk_usd'],
                    ))
        if entry_blocked:
            for row in table_rows:
                if row['game_id'] != game['game_id'] or row.get('run_id') != run_id:
                    continue
                row['candidate'] = False
                row['paper_pick'] = False
                row['suggested_stake'] = None
                row['market_probability'] = None
                row['edge'] = None
                if row['action'] != 'ungradable':
                    row['action'] = 'ineligible'
                if 'ineligible_actual_tip_earlier' not in row['main_reasons']:
                    row['main_reasons'].insert(0, 'ineligible_actual_tip_earlier')
                _finish_reasons(row)

    _assign_ranks(table_rows, sizing)
    candidates = [row for row in table_rows if row['candidate']]
    candidates.sort(key=lambda row: row['rank'] or 0)
    not_ranked = [row for row in table_rows if not row['candidate']]
    not_ranked.sort(key=lambda row: (
        row.get('starts_at_utc') or '', row.get('game_id') or '', row.get('venue') or '',
        row.get('side') or '', row.get('source') or '',
    ))
    return {
        'rows': candidates + not_ranked,
        'candidates': candidates,
        'not_ranked': not_ranked,
        'candidate_count': len(candidates),
    }


def _decision_item(game, slate, venue, side, quote, rule, ranges, range_note, home_prob,
                   decision_time, run_id: str, entry_blocked: bool):
    grade, ot, _limit, _limit_status, limit_check = _grade_quote(venue, quote, rule)
    low, high, reliable, note, count = range_note
    row = _row_shell(game, slate, venue, side, 'snapshot')
    row['run_id'] = run_id
    row['ot'] = ot
    row['decision_time_utc'] = None if decision_time is None else odds.iso(seeds.as_utc(decision_time))
    if home_prob is not None:
        row['home_win_prob'] = _s(home_prob)
    _apply_range(row, low, high, reliable, note, count)
    reasons = list(grade.get('ungradable_reasons') or [])
    details = list(grade.get('details') or [])
    graded_item = None
    if grade.get('ungraded') or not grade.get('has_quote') or grade.get('break_even') is None:
        row['action'] = 'ungradable'
        row['main_reasons'].extend(reasons or ['ungradable_price'])
        row['details'].extend(details)
    else:
        row['break_even'] = _s(grade['break_even'])
        row['cash_usd'] = _s(grade.get('cash_usd'))
        row['win_usd'] = _s(grade.get('win_usd'))
        row['loss_usd'] = _s(grade.get('loss_usd'))
        row['win_units'] = _s(grade.get('win_units'))
        row['loss_units'] = _s(grade.get('loss_units'))
        row['market_probability'] = _s(grade['break_even'])
        if reliable and low is not None:
            row['edge'] = _s(low - grade['break_even'])
        graded_item = {
            'venue': venue,
            'side': side,
            'quote': quote,
            'grade': grade,
            'ot': ot,
            'limit_vs_risk': limit_check,
        }
        if not reliable:
            row['action'] = 'pass'
            row['main_reasons'].append('model_range_insufficient')
        elif low is None or low < grade['break_even'] + rule['buffer']:
            row['action'] = 'pass'
            row['main_reasons'].append('failed_edge_check')
        elif entry_blocked:
            row['action'] = 'ineligible'
            row['market_probability'] = None
            row['edge'] = None
        else:
            # choose_pick applies the same buffer, overtime, and DraftKings limit checks.
            if _is_candidate(graded_item, ranges, rule):
                row['candidate'] = True
                row['action'] = 'candidate'
                row['main_reasons'].append('clears the 2 percentage point buffer')
            else:
                row['action'] = 'pass'
                row['main_reasons'].append('failed_edge_check')
                row['edge'] = None
                row['market_probability'] = None
    if entry_blocked:
        row['candidate'] = False
        row['action'] = 'ineligible'
        row['suggested_stake'] = None
        row['market_probability'] = None
        row['edge'] = None
        row['main_reasons'].insert(0, 'ineligible_actual_tip_earlier')
    _finish_reasons(row)
    return {'row': row, 'graded_item': graded_item if row['candidate'] else None}


def _ineligible_row(game, slate, venue, side, quote, run_id: str, stake: Decimal, range_note) -> dict:
    row = _row_shell(game, slate, venue, side, 'snapshot')
    row['run_id'] = run_id
    row['action'] = 'ineligible'
    row['main_reasons'] = ['inside_decision_cutoff']
    grade = paper.grade_quote(venue, quote, stake)
    # The blocking field reasons stay visible. The row is still not a candidate.
    row['main_reasons'].extend(grade.get('ungradable_reasons') or [])
    row['details'].extend(grade.get('details') or [])
    low, high, reliable, note, count = range_note
    _apply_range(row, None, None, False, note or 'the quote is inside 60 minutes of tip', 0)
    row['model_probability_range'] = None
    row['model_probability_low'] = None
    row['model_probability_high'] = None
    row['confidence'] = 'insufficient'
    row['market_probability'] = None
    row['edge'] = None
    _finish_reasons(row)
    return row


def _bare_row(game, slate, venue, side, quote, start, minutes: int, stake: Decimal) -> dict:
    """A saved quote with no run_id. The snapshot id is not written onto it."""
    row = _row_shell(game, slate, venue, side, 'missing_run_id')
    row['run_id'] = None
    row['action'] = 'ungradable'
    row['main_reasons'] = ['missing_run_id']
    row['details'] = ['run_id is missing']
    if _inside_cutoff(quote, start, minutes):
        row['action'] = 'ineligible'
        row['main_reasons'].insert(0, 'inside_decision_cutoff')
    grade = paper.grade_quote(venue, quote, stake)
    for reason in grade.get('ungradable_reasons') or []:
        if reason not in row['main_reasons']:
            row['main_reasons'].append(reason)
    row['details'].extend(grade.get('details') or [])
    row['confidence'] = 'insufficient'
    _finish_reasons(row)
    return row


def _assign_ranks(table_rows: list[dict], sizing: dict):
    """Rank every candidate. One flat paper unit per game, on that game's best side."""
    candidates = [row for row in table_rows if row['candidate'] and row['edge'] is not None]
    candidates.sort(key=lambda row: (
        -Decimal(row['edge']), row['venue'], row['side'], row.get('game_id') or '',
    ))
    for index, row in enumerate(candidates, start=1):
        row['rank'] = index
    by_game = defaultdict(list)
    for row in candidates:
        by_game[row.get('game_id')].append(row)
    for rows in by_game.values():
        rows.sort(key=lambda row: (-Decimal(row['edge']), row['venue'], row['side']))
        winner = rows[0]
        winner['paper_pick'] = True
        winner['action'] = 'pick'
        winner['suggested_stake'] = FLAT_STAKE
        winner['sizing_active'] = False
        if winner.get('win_units') is not None and winner.get('loss_units') is not None and winner.get('model_probability_low'):
            shadow = selection.shadow_stake(
                Decimal(winner['model_probability_low']),
                Decimal(winner['win_units']),
                Decimal(winner['loss_units']),
                sizing,
            )
            winner['shadow_action'] = shadow['shadow_action']
            winner['shadow_stake_units'] = _s(shadow['stake_units'])
        for row in rows[1:]:
            row['paper_pick'] = False
            row['action'] = 'candidate'
            row['suggested_stake'] = None
            row['sizing_active'] = False
            if 'one flat paper unit is already assigned to the best side' not in row['main_reasons']:
                row['main_reasons'].append('one flat paper unit is already assigned to the best side')
            _finish_reasons(row)
    for row in table_rows:
        if not row['candidate']:
            row['rank'] = None
            row['paper_pick'] = False
            row['suggested_stake'] = None


def roi_from_picks(picks: list[dict]) -> dict:
    """ROI is net profit in dollars divided by cash actually risked.

    The denominator is cash_usd on each settled pick (premium plus fees, or the
    posted DraftKings stake). It is not a count of picks and it is not a
    default 100 when the fill was smaller. Voids stay out. A push keeps its
    cash in the denominator.
    """
    table = backtest.roi_table(picks)
    by_venue = {}
    for venue in VENUES:
        block = table['by_venue'][venue]
        by_venue[venue] = {
            'picks': block['picks'],
            'net_profit_usd': _s(block['net_usd']),
            'cash_risked_usd': _s(block['cash_risked_usd']),
            'roi': _s(block['roi']),
        }
    return {
        'roi_metric': 'net_profit_usd / cash_risked_usd',
        'picks': table['picks'],
        'voids': table['voids'],
        'net_profit_usd': _s(table['net_usd']),
        'cash_risked_usd': _s(table['cash_risked_usd']),
        'roi': _s(table['roi']),
        'by_venue': by_venue,
    }


def _clv_public(table: dict) -> dict:
    by_venue = {}
    for venue in VENUES:
        block = table['by_venue'][venue]
        by_venue[venue] = {
            'picks': block['picks'],
            'with_close': block['with_close'],
            'share': _s(block['share']),
        }
    return {
        'benchmark': CLOSE_BENCHMARK,
        'picks': table['picks'],
        'with_close': table['with_close'],
        'mean': _s(table['mean']),
        'by_venue': by_venue,
    }


def _calibration(labels, probabilities) -> dict:
    return {
        'games': len(labels),
        'includes_passes': True,
        'brier': None if not labels else _s(Decimal(str(comparison.brier(labels, probabilities)))),
        'log_loss': None if not labels else _s(Decimal(str(comparison.log_loss(labels, probabilities)))),
    }


def settle_logged_picks(log_rows: list[dict], games, quotes, rule: dict, frozen) -> dict:
    """CLV, ROI, and calibration from the append-only log and the saved history.

    Results and the closing line are read from the saved games and quotes.
    Missing closes stay missing. Fees and sizes are not invented.
    """
    by_id, _by_pair, quote_groups, _forecast_groups = _group(games, quotes, [])
    picks = []
    seen_games = {}
    for row in log_rows:
        if row.get('record') != 'paper_bet':
            continue
        game = by_id.get(row.get('game_id'))
        if (
            row.get('home_win_prob') is not None
            and game is not None
            and paper.verified_final(game, frozen)
            and row['game_id'] not in seen_games
        ):
            seen_games[row['game_id']] = (int(game['home_score'] > game['away_score']), float(row['home_win_prob']))
        if row.get('action') != 'pick' or row.get('paper_pick') is not True:
            continue
        if game is None or row.get('break_even') is None or row.get('cash_usd') is None:
            continue
        break_even = Decimal(str(row['break_even']))
        settled = backtest.settle(row['side'], game, break_even)
        win_usd = Decimal(str(row['win_usd']))
        loss_usd = Decimal(str(row['loss_usd']))
        win_units = Decimal(str(row['win_units']))
        loss_units = Decimal(str(row['loss_units']))
        cash = Decimal(str(row['cash_usd']))
        if settled['result'] == 'win':
            net_usd, net_units = win_usd, win_units
        elif settled['result'] == 'loss':
            net_usd, net_units = -loss_usd, -loss_units
        elif settled['result'] in {'push', 'void'}:
            net_usd, net_units = Decimal(0), Decimal(0)
        else:
            net_usd, net_units = None, None
        clv = None
        if settled['result'] not in {'push', 'void'}:
            tip = backtest.tip_time(game)
            close = None
            if tip is not None:
                close = backtest.draftkings_close(
                    quote_groups.get(game['game_id'], []), tip, rule['close_window_minutes_before_tip'],
                )
            p_win, p_loss, reason = backtest._comparable_close({'ot': row.get('ot'), 'side': row['side']}, close)
            if reason is None:
                value, value_reason = backtest.closing_value(p_win, p_loss, win_units, loss_units)
                if value_reason is None:
                    clv = value
        block = paper.block_key(game['starts_at']) if game.get('starts_at') is not None else None
        picks.append({
            'role': 'paper',
            'action': 'pick',
            'result': settled['result'],
            'venue': row.get('venue'),
            'game_id': row.get('game_id'),
            'net_usd': net_usd,
            'net_per_unit': net_units,
            'cash_usd': cash if settled['result'] in {'win', 'loss', 'push'} else None,
            'clv_per_unit': clv,
            'block': block,
            'decision_time_utc': row.get('decision_time_utc') or '',
        })
    labels = [label for label, _prob in seen_games.values()]
    probs = [prob for _label, prob in seen_games.values()]
    return {
        'roi': roi_from_picks(picks),
        'clv': _clv_public(backtest.clv_table(picks)),
        'calibration': _calibration(labels, probs),
    }


def render_table(report: dict) -> str:
    columns = (
        'bet', 'platform', 'model probability range', 'market probability',
        'edge', 'suggested stake', 'confidence', 'main reasons',
    )
    lines = [
        'NBA phase 8 paper report',
        '',
        'This is a paper report. It does not place a bet, recommend a live bet, or promise a profit.',
        f"Snapshot {report['snapshot_run_id']} captured {report['capture_utc']}.",
        'The decision snapshot is this run_id. A newer snapshot is not a substitute. '
        'Forecasts join only on that exact run_id. A row with no run_id is ungradable and is not backfilled. '
        'A quote inside 60 minutes of tip is ineligible.',
        f"live_recommendation: false. places_bet: false. sizing active: false. auto_promote: false.",
        f"Suggested stake is {FLAT_STAKE}. The sizing shadow is inactive and is not the stake.",
        f"Paper rule {report['paper_rule_version']}. Buffer {report['buffer']}. "
        f"Cutoff {report['decision_minutes_before_tip']} minutes.",
        '',
        f"Candidates: {report['candidate_count']}.",
        '',
        'Ranked paper candidates',
        ' | '.join(columns),
    ]
    if not report['candidates']:
        lines.append('(none)')
    for row in report['candidates']:
        lines.append(_format_row(row))
    lines.append('')
    lines.append('Not ranked. These rows are not candidates.')
    lines.append(' | '.join(columns))
    if not report['not_ranked']:
        lines.append('(none)')
    for row in report['not_ranked']:
        lines.append(_format_row(row))
    lines.append('')
    roi = report['roi']
    clv = report['clv']
    calibration = report['calibration']
    lines.append(
        f"ROI ({roi['roi_metric']}): {roi['roi']}. "
        f"Net profit usd {roi['net_profit_usd']}. Cash risked usd {roi['cash_risked_usd']}. "
        f"Settled picks {roi['picks']}."
    )
    for venue in VENUES:
        block = roi['by_venue'][venue]
        lines.append(
            f"  {PLATFORM_NAME[venue]}: roi {block['roi']}, "
            f"net profit usd {block['net_profit_usd']}, cash risked usd {block['cash_risked_usd']}, "
            f"picks {block['picks']}."
        )
    lines.append(
        f"CLV vs {clv['benchmark']}: mean {clv['mean']}. "
        f"Picks with a close {clv['with_close']} of {clv['picks']}."
    )
    for venue in VENUES:
        block = clv['by_venue'][venue]
        lines.append(
            f"  {PLATFORM_NAME[venue]}: picks {block['picks']}, with a close {block['with_close']}."
        )
    lines.append(
        f"Calibration, including passes: games {calibration['games']}, "
        f"Brier {calibration['brier']}, log loss {calibration['log_loss']}."
    )
    lines.append('')
    lines.append('Venue gaps for this snapshot. Missing fields are counted and not filled in.')
    gap = report['gap']
    for venue in VENUES:
        block = gap['venues'][venue]
        fee = 'n/a' if block['missing_fee_tier'] is None else block['missing_fee_tier']
        lines.append(
            f"  {PLATFORM_NAME[venue]}: rows {block['rows']}, sides {block['sides']}, "
            f"missing size or depth {block['missing_size_or_depth']}, "
            f"insufficient size or depth {block['insufficient_size_or_depth']}, "
            f"missing settlement or postponement {block['missing_settlement_or_postponement']}, "
            f"missing fee tier {fee}, "
            f"blocked grading {block['blocked_grading']['rows']}."
        )
    lines.append('')
    return '\n'.join(lines)


def _format_row(row: dict) -> str:
    reasons = '; '.join(row.get('main_reasons') or [])
    rank = '' if row.get('rank') is None else str(row['rank'])
    cells = [
        row.get('bet') or '',
        row.get('platform') or '',
        row.get('model_probability_range') or '',
        row.get('market_probability') or '',
        row.get('edge') or '',
        row.get('suggested_stake') or '',
        row.get('confidence') or '',
        reasons,
    ]
    prefix = f'{rank} | ' if rank else ''
    return prefix + ' | '.join(cells)


def _read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding='utf-8').splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return rows


def _append_new(path: Path, rows: list[dict], key_fn) -> bool:
    existing = set()
    if path.exists():
        for row in _read_jsonl(path):
            existing.add(key_fn(row))
    added = []
    for row in rows:
        key = key_fn(row)
        if key in existing:
            continue
        added.append(row)
        existing.add(key)
    if not added:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a', encoding='utf-8') as handle:
        for row in added:
            handle.write(_dump(row))
    return True


def _bet_key(row: dict):
    if row.get('record') != 'paper_bet':
        return ('header', row.get('record'))
    return (
        'bet', row.get('run_id') or '', row.get('game_id') or '', row.get('venue') or '',
        row.get('side') or '', row.get('source') or '',
    )


def _gap_key(row: dict):
    return ('gap', row.get('run_id') or '')


def _write_if_changed(path: Path, text: str) -> bool:
    if path.exists() and path.read_text(encoding='utf-8') == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8')
    return True


def _write_once(path: Path, text: str) -> bool:
    if path.exists():
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8')
    return True


def _public_row(row: dict) -> dict:
    """JSON row. Decimals are already strings. Rank stays null for non-candidates."""
    return {
        key: row[key] for key in (
            'action', 'auto_promote', 'backtest_rule_version', 'bet', 'break_even',
            'buffer', 'candidate', 'cash_usd', 'confidence', 'decision_time_utc',
            'details', 'edge', 'flat_unit', 'game_id', 'home_win_prob',
            'live_recommendation', 'loss_units', 'loss_usd', 'main_reasons',
            'market_probability', 'model_probability_high', 'model_probability_low',
            'model_probability_range', 'ot', 'paper_pick', 'paper_rule_version',
            'places_bet', 'platform', 'rank', 'record', 'run_id', 'shadow_action',
            'shadow_stake_units', 'side', 'sizing_active', 'snapshot_run_id',
            'source', 'starts_at_utc', 'suggested_stake', 'venue', 'win_units', 'win_usd',
        )
        if key in row
    }


def _load_flags(root: Path):
    paper_rule = paper.load_rule(paper.rule_path(root))
    backtest_rule = backtest.load_rule(backtest.rule_path(root))
    sizing = selection.load_sizing(selection.sizing_path(root))
    if paper_rule['places_bet'] is not False or backtest_rule['places_bet'] is not False:
        raise RuntimeError('places_bet must stay false. No paper report was written.')
    if backtest_rule['live_recommendation'] is not False or sizing['active'] is not False or sizing['places_bet'] is not False:
        raise RuntimeError('live recommendation and sizing must stay off. No paper report was written.')
    if Decimal(paper_rule['buffer']) != Decimal('0.02') or int(paper_rule['decision_minutes_before_tip']) < 60:
        raise RuntimeError('the 2 percentage point buffer and 60 minute cutoff are unchanged. No paper report was written.')
    if Decimal(backtest_rule['buffer']) != Decimal('0.02') or int(backtest_rule['decision_minutes_before_tip']) < 60:
        raise RuntimeError('the backtest buffer and cutoff are unchanged. No paper report was written.')
    if backtest_rule['roi_metric'] != 'net_profit_usd / cash_risked_usd':
        raise RuntimeError('ROI stays net profit divided by cash risked. No paper report was written.')
    primary = seeds.load_seed(seeds.seed_path(root / 'data' / 'nba' / 'seeds', seeds.PRIMARY_VARIANT))
    if primary.get('auto_promote') is not False:
        raise RuntimeError('auto_promote must stay false. No paper report was written.')
    frozen = odds.parse_time(primary.get('seed_frozen_utc'))
    if frozen is None:
        raise RuntimeError('primary seed has no seed_frozen_utc. No paper report was written.')
    return paper_rule, backtest_rule, sizing, frozen


def run(history: Path, run_id: str, *, root: Path | None = None, games: list[dict] | None = None,
        quotes: list[dict] | None = None, forecasts: list[dict] | None = None,
        seed_workflow_run_id: str | None = None) -> dict:
    """Write the report for `run_id`. A missing snapshot raises before any report file is created."""
    history = Path(history)
    root = Path(root) if root is not None else repo_root()
    run_id = _safe_token(run_id, 'collector run id')
    try:
        snapshot, manifest = forecast.find_triggering_snapshot(history, run_id)
    except RuntimeError as exc:
        raise RuntimeError(_translate(exc)) from exc
    if snapshot.get('run_id') != run_id or manifest.get('run_id') != run_id:
        raise RuntimeError(f'triggering snapshot {run_id} did not keep its run_id. No paper report was written.')
    paper_rule, backtest_rule, sizing, frozen = _load_flags(root)
    if games is None:
        import build_nba_features as feat
        games = feat.load_games(root / 'data' / 'nba' / 'games.csv')
    if quotes is None:
        quotes = paper.load_quotes(history)
    if forecasts is None:
        forecasts = comparison.load_forecast_rows(history)
    capture = odds.parse_time(snapshot.get('capture_utc'))
    slate = snapshot.get('slate') if isinstance(snapshot.get('slate'), list) else []
    table = build_table(
        games, quotes, forecasts, run_id=run_id, paper_rule=paper_rule, backtest_rule=backtest_rule,
        sizing=sizing, frozen=frozen, slate=slate,
    )
    gap = measure_gaps(quotes, run_id, paper_rule['stake_contracts'])
    gap['capture_utc'] = None if capture is None else odds.iso(capture)
    directory = report_dir(history)
    log_path = directory / BET_LOG_NAME
    gap_path = directory / GAP_HISTORY_NAME
    header = {
        'record': 'paper_bet_log',
        'places_bet': False,
        'live_recommendation': False,
        'sizing_active': False,
        'auto_promote': False,
        'roi_metric': 'net_profit_usd / cash_risked_usd',
        'suggested_stake': FLAT_STAKE,
        'note': (
            'Append-only paper log. A rerun of the same run_id adds nothing and changes nothing. '
            'This file does not place a bet.'
        ),
    }
    bet_rows = [_public_row(row) for row in table['rows']]
    for row in bet_rows:
        row['snapshot_run_id'] = run_id
        row['paper_rule_version'] = paper_rule['paper_rule_version']
        row['backtest_rule_version'] = backtest_rule['backtest_rule_version']
        row['buffer'] = _s(paper_rule['buffer'])
        row['flat_unit'] = _s(backtest_rule['flat_unit'])
    added_log = _append_new(log_path, [header, *bet_rows], _bet_key)
    added_gap = _append_new(gap_path, [gap], _gap_key)
    stored_log = _read_jsonl(log_path)
    stored_gaps = [row for row in _read_jsonl(gap_path) if row.get('record') == 'venue_gap_snapshot']
    summary = settle_logged_picks(stored_log, games, quotes, backtest_rule, frozen)
    gap_summary = summarize_gaps(stored_gaps)
    report = {
        'record': 'phase8_paper_report',
        'places_bet': False,
        'live_recommendation': False,
        'sizing_active': False,
        'auto_promote': False,
        'execution': 'simulated',
        'paper_rule_version': paper_rule['paper_rule_version'],
        'backtest_rule_version': backtest_rule['backtest_rule_version'],
        'quote_source': paper_rule['quote_source'],
        'snapshot_id_field': paper_rule['snapshot_id_field'],
        'snapshot_run_id': run_id,
        'seed_workflow_run_id': seed_workflow_run_id,
        'capture_utc': None if capture is None else odds.iso(capture),
        'decision_minutes_before_tip': paper_rule['decision_minutes_before_tip'],
        'buffer': _s(paper_rule['buffer']),
        'suggested_stake': FLAT_STAKE,
        'candidate_count': table['candidate_count'],
        'candidates': [_public_row(row) for row in table['candidates']],
        'not_ranked': [_public_row(row) for row in table['not_ranked']],
        'rows': bet_rows,
        'gap': gap,
        'roi': summary['roi'],
        'clv': summary['clv'],
        'calibration': summary['calibration'],
    }
    text = render_table(report)
    report_path = directory / f'{run_id}.json'
    text_path = directory / f'{run_id}.txt'
    wrote_report = _write_once(report_path, _dump(report))
    wrote_text = _write_once(text_path, text if text.endswith('\n') else text + '\n')
    # A rerun of a run_id already in the log does not refresh the running files.
    # A first write, or a later new snapshot, rebuilds them from the append-only history.
    if added_log or added_gap or not (directory / BET_SUMMARY_NAME).exists():
        bet_summary = {
            'record': 'paper_bet_summary',
            'places_bet': False,
            'live_recommendation': False,
            'sizing_active': False,
            'auto_promote': False,
            'roi': summary['roi'],
            'clv': summary['clv'],
            'calibration': summary['calibration'],
        }
        _write_if_changed(directory / BET_SUMMARY_NAME, _dump(bet_summary))
        _write_if_changed(directory / GAP_SUMMARY_NAME, _dump(gap_summary))
    return {
        'wrote_report': wrote_report or wrote_text,
        'added_log': added_log,
        'added_gap': added_gap,
        'report': report,
        'text': text,
        'paths': {
            'report': str(report_path),
            'text': str(text_path),
            'bet_log': str(log_path),
            'gap_history': str(gap_path),
            'gap_summary': str(directory / GAP_SUMMARY_NAME),
            'bet_summary': str(directory / BET_SUMMARY_NAME),
        },
    }


def _translate(exc: Exception) -> str:
    message = str(exc)
    return message.replace('No forecast rows were written', 'No paper report was written')


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Phase 8 NBA paper report for one triggering collector snapshot.')
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--root', type=Path, default=None)
    parser.add_argument('--run-id', default=None, help='Exact collector run_id from the snapshot manifest.')
    parser.add_argument('--seed-workflow-run-id', default=None,
                        help='github.event.workflow_run.id of the seed-forecast run that triggered this report.')
    parser.add_argument('--seed-workflow-run-attempt', default=None,
                        help='github.event.workflow_run.run_attempt of that seed-forecast run.')
    parser.add_argument('--write-trigger-pointer', action='store_true',
                        help='Record the collector run_id for this seed-forecast run and do not write a report.')
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    history = Path(args.history_dir)
    root = Path(args.root) if args.root else repo_root()
    try:
        if args.write_trigger_pointer:
            seed_run_id = compose_seed_run_id(args.seed_workflow_run_id, args.seed_workflow_run_attempt)
            collector = _safe_token(args.run_id or '', 'collector run id')
            wrote = write_trigger_pointer(history, seed_run_id, collector)
            print(
                f'Seed run {seed_run_id} points at collector snapshot {collector}. '
                f'Pointer {"written" if wrote else "unchanged"}.'
            )
            return 0
        collector = resolve_collector_run_id(
            history,
            seed_workflow_run_id=args.seed_workflow_run_id,
            seed_workflow_run_attempt=args.seed_workflow_run_attempt,
            run_id=args.run_id,
        )
        seed_label = None
        if args.seed_workflow_run_id or args.seed_workflow_run_attempt:
            seed_label = compose_seed_run_id(args.seed_workflow_run_id, args.seed_workflow_run_attempt)
        result = run(history, collector, root=root, seed_workflow_run_id=seed_label)
    except Exception as exc:
        print(f'NBA phase 8 paper report was not written: {_translate(exc)}')
        return 1
    report = result['report']
    print(result['text'], end='')
    print(
        f"Snapshot {report['snapshot_run_id']}: candidates {report['candidate_count']}. "
        f"Report {'written' if result['wrote_report'] else 'unchanged'}."
    )
    return 0


if __name__ == '__main__':
    sys.exit(main())
