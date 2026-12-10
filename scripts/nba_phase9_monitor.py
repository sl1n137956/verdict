#!/usr/bin/env python3
"""Phase 9 paper monitor for NBA moneylines.

This does not place a bet, recommend a live bet, retrain a model, or change
the frozen paper rule. It checks one collector snapshot, writes a pause when
that snapshot is not safe to lock, and writes daily, weekly, and monthly
reports from rows that are already saved.

A missing number stays missing. Nothing in this file fills in a fee, a price,
a score, or a timestamp.

Usage:
    python scripts/nba_phase9_monitor.py --gate --history-dir /path/to/odds-history --run-id 48036427386.1
    python scripts/nba_phase9_monitor.py --replay --history-dir /path/to/odds-history --run-id 48036427386.1
    python scripts/nba_phase9_monitor.py --daily --history-dir /path/to/odds-history
    python scripts/nba_phase9_monitor.py --weekly --history-dir /path/to/odds-history
    python scripts/nba_phase9_monitor.py --monthly --history-dir /path/to/odds-history
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import subprocess
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import build_nba_features as feat
import collect_odds as odds
import compare_nba_models as comparison
import forecast_nba_seed_elo as forecast
import nba_backtest as backtest
import nba_calibration as paper
import nba_phase8_report as phase8
import nba_seed_elo as seeds


# Frozen constant. Do not edit this number in place.
# Closing coverage is adequate at or above this share of settled paper picks
# with a usable close. 0.80 means four out of five. A weekly fee-adjusted CLV
# range that sits entirely below zero retires the rule from selection only
# when coverage is at least this constant. Below it, missing closes can move
# the range, so the range is not a retire signal.
ADEQUATE_CLOSING_COVERAGE = Decimal('0.80')

# Same floor the backtest report already uses. Reaching it earns a review.
# It does not make a paper rule eligible to go live.
REVIEW_FLOOR_SETTLED_PICKS = 200
REVIEW_FLOOR_NBA_WEEKS = 20

# A coverage drop compares the report day with this many earlier days that
# have saved quotes. The day is a drop when unblocked sides fall below half
# the earlier median, or the blocked share rises by 0.20 or more.
COVERAGE_PRIOR_DAYS = 7
COVERAGE_DROP_COUNT_RATIO = Decimal('0.5')
COVERAGE_DROP_BLOCKED_SHARE = Decimal('0.20')
COVERAGE_DROP_MESSAGE = 'investigate data before reading a quiet slate as a model signal'

ROLLING_WEEK_WINDOWS = (4, 8)
BOOTSTRAP_DRAWS_CAP = 2000

INTEGRITY_CAUSES = frozenset({
    'duplicate_lock',
    'entry_changed_after_lock',
    'future_leakage',
    'unverified_fee_or_settlement_change',
})
LEAK_FIELDS = (
    'result_available_utc',
    'info_through_utc',
    'features_as_of_utc',
    'trained_through_utc',
    'data_cutoff_utc',
)
FROZEN_MODELS = frozenset({
    paper.PICK_ENGINE,
    paper.PAGE_MODEL,
    *seeds.ALL_VARIANTS,
})
PLATFORM_NAME = phase8.PLATFORM_NAME
VENUES = paper.VENUES
CAPTURE_SLACK = timedelta(seconds=5)
EMPTY_VENUE_CONFIG = '{"fee_schedule":null,"ot_check":null,"postponement_rule":null,"settlement":null}'


def _s(value):
    if isinstance(value, Decimal):
        return format(value, 'f')
    if isinstance(value, float):
        return format(Decimal(str(value)), 'f')
    return value


def _dump(payload) -> str:
    return json.dumps(payload, sort_keys=True, separators=(',', ':')) + '\n'


def _load(path: Path) -> dict | None:
    try:
        document = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(document, dict):
        return None
    return document


def _parse(value):
    if value is None or value == '':
        return None
    if hasattr(value, 'tzinfo'):
        return seeds.as_utc(value)
    return odds.parse_time(value)


def _iso(value):
    moment = _parse(value)
    if moment is None:
        return None
    return odds.iso(moment)


def _unique(items) -> list:
    found = []
    for item in items:
        if item not in found:
            found.append(item)
    return found


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def _paper_flags() -> dict:
    return {
        'places_bet': False,
        'live_recommendation': False,
        'sizing_active': False,
        'auto_promote': False,
        'automatic_live_promotion': False,
        'live_promotion': 'never_automatic',
        'execution': 'simulated',
    }


def _close_in_time(left, right) -> bool:
    if left is None or right is None:
        return False
    return abs(left - right) <= CAPTURE_SLACK


def eastern_day(value) -> str | None:
    moment = _parse(value)
    if moment is None:
        return None
    return moment.astimezone(feat.EASTERN).date().isoformat()


def monitor_dir(history: Path) -> Path:
    return phase8.report_dir(history) / 'monitor'


def state_path(history: Path) -> Path:
    return phase8.monitor_state_path(history)


def venue_config_path(history: Path) -> Path:
    return monitor_dir(history) / 'venue-config.json'


def lock_bytes_path(history: Path) -> Path:
    return monitor_dir(history) / 'lock-bytes.json'


def _write(path: Path, text: str) -> bool:
    if path.exists() and path.read_text(encoding='utf-8') == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8')
    return True


def _fee_without_series_clock(fee):
    """Drop Kalshi's series-record update clock. It is not a fee or settlement term.

    collect_odds.fee_from_series copies last_updated_ts onto the quote as
    series_updated_ts. The series can be touched without a change to the fee
    type, the multiplier, the contract, or the settlement terms. Those fields
    stay in the compared line.
    """
    if not isinstance(fee, dict) or 'series_updated_ts' not in fee:
        return fee
    return {key: value for key, value in fee.items() if key != 'series_updated_ts'}


def canonical_config(row: dict) -> str | None:
    """One stable line for the fee and settlement fields actually saved on a row."""
    if not isinstance(row, dict):
        return None
    fee = row.get('fee_schedule') if isinstance(row.get('fee_schedule'), dict) else None
    fee = _fee_without_series_clock(fee)
    settlement = row.get('settlement') if isinstance(row.get('settlement'), dict) else None
    postponement = row.get('postponement_rule')
    ot_check = row.get('ot_check')
    if fee is None and settlement is None and postponement in (None, '') and ot_check in (None, ''):
        return None
    payload = {
        'fee_schedule': fee,
        'ot_check': None if ot_check in (None, '') else ot_check,
        'postponement_rule': None if postponement in (None, '') else postponement,
        'settlement': settlement,
    }
    return json.dumps(payload, sort_keys=True, separators=(',', ':'), default=str)


def stored_config_for_compare(text: str) -> str:
    """Read a trusted line the same way a new quote is read.

    A line with no series clock is left as it was saved. A line that carries
    the clock is compared without that clock, so an older trusted line still
    matches a later quote when the fee and settlement terms are the same.
    """
    if not isinstance(text, str) or 'series_updated_ts' not in text:
        return text
    try:
        payload = json.loads(text)
    except json.JSONDecodeError:
        return text
    if not isinstance(payload, dict):
        return text
    normalized = canonical_config(payload)
    return text if normalized is None else normalized


def configs_by_venue(quotes: list[dict]) -> dict[str, list[str]]:
    """Every saved fee and settlement shape, including a quote that has neither.

    A venue with quotes and no fee fields still has a recorded shape. A later
    fee is then a change, not the first time the venue was seen.
    """
    found = {venue: set() for venue in VENUES}
    seen = {venue: False for venue in VENUES}
    for quote in quotes:
        venue = str(quote.get('venue') or '').strip().lower()
        if venue not in found:
            continue
        seen[venue] = True
        found[venue].add(canonical_config(quote) or EMPTY_VENUE_CONFIG)
    return {venue: sorted(found[venue]) if seen[venue] else [] for venue in VENUES}


def fingerprint_of(configs: list[str]) -> str | None:
    if not configs:
        return None
    return _sha256('\n'.join(configs))


def load_venue_store(history: Path) -> dict:
    document = _load(venue_config_path(history)) or {}
    venues = document.get('venues') if isinstance(document.get('venues'), dict) else {}
    clean = {}
    for venue in VENUES:
        block = venues.get(venue) if isinstance(venues.get(venue), dict) else None
        if block is None:
            continue
        configs = block.get('configs') if isinstance(block.get('configs'), list) else []
        clean[venue] = {
            'configs': [item for item in configs if isinstance(item, str)],
            'fingerprint': block.get('fingerprint'),
        }
    return {'venues': clean}


def save_venue_store(history: Path, store: dict, run_id: str, timestamp: str | None) -> None:
    payload = {
        'record': 'phase9_venue_config',
        'run_id': run_id,
        'timestamp': timestamp,
        'venues': store.get('venues') or {},
        'note': (
            'Fingerprint of the fee and settlement fields saved on each venue. '
            'A new config is not trusted until the cause is cleared and the replay has run. '
            'This file does not place a bet.'
        ),
    }
    payload.update(_paper_flags())
    _write(venue_config_path(history), _dump(payload))


def fee_causes(observed: dict[str, list[str]], store: dict) -> list[str]:
    """A config that is not already in the trusted set is an unverified change.

    A smaller set on a quiet day is not a change. The first time a venue has
    any saved config, that set is recorded and is not itself a pause.
    """
    trusted = store.get('venues') or {}
    for venue in VENUES:
        current = observed.get(venue) or []
        if not current:
            continue
        prior = trusted.get(venue)
        if prior is None:
            continue
        trusted_configs = [
            stored_config_for_compare(item)
            for item in (prior.get('configs') or [])
            if isinstance(item, str)
        ]
        if not set(current) <= set(trusted_configs):
            return ['unverified_fee_or_settlement_change']
    return []


def adopt_venue_configs(observed: dict[str, list[str]], store: dict, changed: bool) -> dict:
    """Record a venue the first time it appears. Do not replace a trusted set."""
    if changed:
        return store
    venues = dict(store.get('venues') or {})
    for venue in VENUES:
        current = observed.get(venue) or []
        if not current or venue in venues:
            continue
        venues[venue] = {'configs': list(current), 'fingerprint': fingerprint_of(current)}
    store = dict(store)
    store['venues'] = venues
    return store


def read_lock_lines(path: Path) -> list[tuple[str, bytes]]:
    if not path.is_file():
        return []
    found = []
    for line in path.read_bytes().splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line.decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError):
            continue
        if not isinstance(row, dict) or row.get('record') != 'paper_decision_lock':
            continue
        found.append((str(row.get('decision_key') or ''), line))
    return found


def load_lock_store(history: Path) -> dict[str, bytes]:
    document = _load(lock_bytes_path(history)) or {}
    raw = document.get('locks') if isinstance(document.get('locks'), dict) else {}
    found = {}
    for key, encoded in raw.items():
        if not isinstance(encoded, str):
            continue
        try:
            found[str(key)] = base64.b64decode(encoded.encode('ascii'), validate=True)
        except (ValueError, UnicodeEncodeError):
            continue
    return found


def save_lock_store(history: Path, locks: dict[str, bytes], run_id: str, timestamp: str | None) -> None:
    payload = {
        'record': 'phase9_lock_bytes',
        'run_id': run_id,
        'timestamp': timestamp,
        'locks': {
            key: base64.b64encode(line).decode('ascii')
            for key, line in sorted(locks.items())
        },
        'note': (
            'Exact bytes of each locked paper decision the first time it was seen. '
            'A later difference is a change after lock. This file does not place a bet.'
        ),
    }
    payload.update(_paper_flags())
    _write(lock_bytes_path(history), _dump(payload))


def git_lock_lines(history: Path) -> dict[str, bytes]:
    """Lock lines committed at HEAD, when `history` is its own git checkout.

    A temp directory inside another repo is ignored, so this does not compare
    against an unrelated tree.
    """
    history = Path(history)
    try:
        top = subprocess.check_output(
            ['git', '-C', str(history), 'rev-parse', '--show-toplevel'],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
    except (subprocess.CalledProcessError, FileNotFoundError, OSError):
        return {}
    if Path(top).resolve() != history.resolve():
        return {}
    try:
        output = subprocess.check_output(
            ['git', '-C', str(history), 'show', 'HEAD:odds/nba/paper-reports/decisions.jsonl'],
            stderr=subprocess.DEVNULL,
        )
    except (subprocess.CalledProcessError, FileNotFoundError, OSError):
        return {}
    found = {}
    for line in output.splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line.decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError):
            continue
        if isinstance(row, dict) and row.get('record') == 'paper_decision_lock':
            key = str(row.get('decision_key') or '')
            if key in found and found[key] != line:
                found[key] = b''
            elif key not in found:
                found[key] = line
    return found


def lock_causes(lines: list[tuple[str, bytes]], stored: dict[str, bytes], committed: dict[str, bytes]) -> list[dict]:
    """Duplicate locks, and lock lines whose bytes differ from the prior copy."""
    causes = []
    counts = Counter(key for key, _line in lines)
    for key, count in sorted(counts.items()):
        if key and count > 1:
            causes.append({
                'code': 'duplicate_lock',
                'decision_key': key,
                'copies': count,
            })
    seen = set()
    for key, line in lines:
        if not key or key in seen or counts[key] != 1:
            continue
        seen.add(key)
        prior = stored.get(key)
        git_line = committed.get(key)
        if prior is not None and prior != line:
            causes.append({'code': 'entry_changed_after_lock', 'decision_key': key, 'compared_with': 'recorded_bytes'})
        elif prior is None and git_line not in (None, b'') and git_line != line:
            causes.append({'code': 'entry_changed_after_lock', 'decision_key': key, 'compared_with': 'git_head'})
        elif git_line == b'':
            causes.append({'code': 'duplicate_lock', 'decision_key': key, 'copies': 'git_head'})
    return causes


def record_unchanged_locks(lines, stored, causes) -> dict[str, bytes]:
    """Keep the first bytes. Do not adopt a line that just failed the check."""
    bad = {item['decision_key'] for item in causes if item.get('decision_key')}
    updated = dict(stored)
    counts = Counter(key for key, _line in lines)
    for key, line in lines:
        if not key or key in updated or key in bad or counts[key] != 1:
            continue
        updated[key] = line
    return updated


def rows_for_snapshot(run_id: str, capture, quotes, forecasts, slate_ids: set[str]):
    cap = _parse(capture)
    chosen_quotes = []
    chosen_forecasts = []
    for quote in quotes:
        if not isinstance(quote, dict):
            continue
        qid = quote.get('run_id')
        qcap = _parse(quote.get('capture_utc'))
        gid = str(quote.get('game_id') or '')
        in_run = qid == run_id
        in_time = _close_in_time(qcap, cap)
        if slate_ids and gid and gid not in slate_ids and not in_run:
            continue
        if in_run or in_time:
            chosen_quotes.append(quote)
    for row in forecasts:
        if not isinstance(row, dict):
            continue
        fid = row.get('run_id')
        fcap = _parse(row.get('forecast_captured_utc'))
        gid = str(row.get('game_id') or row.get('slate_game_id') or '')
        in_run = fid == run_id
        in_time = _close_in_time(fcap, cap)
        if slate_ids and gid and gid not in slate_ids and not in_run:
            continue
        if in_run or in_time:
            chosen_forecasts.append(row)
    return chosen_quotes, chosen_forecasts


def snapshot_id_causes(run_id: str, manifest: dict, quotes, forecasts) -> list[str]:
    causes = []
    if manifest.get('run_id') != run_id:
        causes.append('snapshot_id_mismatch')
    if quotes:
        quote_ids = {quote.get('run_id') for quote in quotes}
        if quote_ids != {run_id}:
            causes.append('snapshot_id_mismatch')
    if forecasts:
        forecast_ids = {row.get('run_id') for row in forecasts}
        if forecast_ids != {run_id}:
            causes.append('snapshot_id_mismatch')
    if quotes and forecasts:
        if {quote.get('run_id') for quote in quotes} != {row.get('run_id') for row in forecasts}:
            causes.append('snapshot_id_mismatch')
    return _unique(causes)


def forecast_gate_causes(forecasts, minutes: int) -> list[str]:
    """Cutoff and future-information checks for forecasts tied to this snapshot.

    A row marked ineligible, or a row with no probability, is not used. A row
    that is used has to be at least the cutoff before tip. A saved information
    time after the forecast's own capture is future leakage. A missing time is
    reported by the caller and is not treated as leakage.
    """
    causes = []
    cutoff = timedelta(minutes=int(minutes))
    for row in forecasts:
        if row.get('eligible_pregame') is False or row.get('status') == 'missing':
            continue
        if row.get('status') not in (None, 'ok'):
            continue
        if row.get('home_win_prob') in (None, ''):
            continue
        captured = _parse(row.get('forecast_captured_utc'))
        start = _parse(row.get('scheduled_start_utc'))
        if captured is None or start is None:
            causes.append('forecast_cutoff_time_missing')
        elif captured > start - cutoff:
            causes.append('forecast_inside_cutoff')
        for field in LEAK_FIELDS:
            if field not in row or row.get(field) in (None, ''):
                continue
            moment = _parse(row.get(field))
            if moment is None:
                causes.append('forecast_information_time_unreadable')
                continue
            if captured is not None and moment > captured:
                causes.append('future_leakage')
    return _unique(causes)


def load_state(history: Path) -> dict:
    document = _load(state_path(history)) or {}
    if not isinstance(document, dict):
        return {}
    return document


def build_state(*, paused: bool, reasons: list[str], run_id: str, timestamp: str | None,
                previous: dict, awaiting_replay: bool, replay: dict | None = None,
                cleared_reasons: list | None = None) -> dict:
    reason = None
    if awaiting_replay:
        reason = 'awaiting_replay'
    elif reasons:
        reason = reasons[0]
    payload = {
        'record': 'phase9_monitor_state',
        'paused': paused,
        'reason': reason,
        'reasons': list(reasons),
        'run_id': run_id,
        'timestamp': timestamp,
        'awaiting_replay': awaiting_replay,
        'cleared_reasons': list(cleared_reasons or []),
        'replay': replay if isinstance(replay, dict) else {'completed': False, 'entries': []},
        'stops_new_paper_decisions': paused,
        'preserves_previous_locks': True,
        'grades_locked_entries': True,
        'immediate': any(code in INTEGRITY_CAUSES for code in reasons),
        'note': (
            'A pause stops new paper decisions and new locks. '
            'Previous locks stay. A locked entry is graded only after its result is verified. '
            'Clearing the cause does not resume on its own. The replay has to run. '
            'Live promotion is never automatic.'
        ),
    }
    if previous.get('resumed_at') and not paused:
        payload['resumed_at'] = previous.get('resumed_at')
    payload.update(_paper_flags())
    return payload


def render_state(state: dict) -> str:
    paused = 'paused' if state.get('paused') else 'not paused'
    reasons = ', '.join(state.get('reasons') or []) or 'none'
    lines = [
        'NBA phase 9 monitor',
        '',
        'This is a paper check. It does not place a bet. Live promotion is never automatic.',
        f"Run {state.get('run_id')}. Timestamp {state.get('timestamp') or 'missing'}.",
        f"State: {paused}. Reason: {state.get('reason') or 'none'}. Causes: {reasons}.",
    ]
    fresh = state.get('feature_freshness') or {}
    if fresh:
        stale = fresh.get('stale')
        stale_text = 'missing' if stale is None else ('yes' if stale else 'no')
        lines.append(
            f"Feature build {fresh.get('built_at_utc') or 'missing'}. "
            f"Stale: {stale_text}. Limit {fresh.get('stale_after_hours')} hours."
        )
    if state.get('missing_forecast_information_time'):
        lines.append(
            f"Forecasts with no recorded information time: {state.get('missing_forecast_information_time')}. "
            'That missing time is not treated as leakage.'
        )
    if state.get('paused'):
        lines.append(
            'New paper decisions and locks are stopped. Previous locks stay. '
            'A locked entry is still graded after its result is verified.'
        )
    if state.get('awaiting_replay'):
        lines.append('The cause is clear. The replay has not run, so the pause stays.')
    replay = state.get('replay') or {}
    if replay.get('completed'):
        trusted = sum(1 for row in replay.get('entries') or [] if row.get('status') == 'trusted')
        unverifiable = sum(1 for row in replay.get('entries') or [] if row.get('status') == 'unverifiable')
        lines.append(f"Replay complete. Trusted entries {trusted}. Unverifiable entries {unverifiable}.")
    elif replay.get('refused'):
        lines.append(f"Replay did not resume. {replay.get('refused')}.")
    lines.append('')
    return '\n'.join(lines)


def _decision_lines(history: Path) -> list[tuple[str, bytes]]:
    return read_lock_lines(phase8.report_dir(history) / phase8.DECISIONS_NAME)


def collect_causes(history, run_id, snapshot, manifest, quotes, forecasts, feature_root, minutes: int) -> dict:
    slate = snapshot.get('slate') if isinstance(snapshot.get('slate'), list) else []
    slate_ids = {str(item.get('game_id') or '') for item in slate if isinstance(item, dict)}
    slate_ids.discard('')
    capture = snapshot.get('capture_utc')
    chosen_quotes, chosen_forecasts = rows_for_snapshot(run_id, capture, quotes, forecasts, slate_ids)
    reasons = []
    reasons.extend(snapshot_id_causes(run_id, manifest, chosen_quotes, chosen_forecasts))
    reasons.extend(forecast_gate_causes(chosen_forecasts, minutes))
    freshness = phase8.read_feature_freshness(feature_root, as_of=capture)
    if freshness.get('stale') is True:
        reasons.append('stale_feature_build')
    elif freshness.get('stale') is None:
        reasons.append('feature_build_missing')
    if capture in (None, ''):
        reasons.append('snapshot_capture_missing')
    observed = configs_by_venue(chosen_quotes)
    store = load_venue_store(history)
    fee = fee_causes(observed, store)
    reasons.extend(fee)
    lock_lines = _decision_lines(history)
    stored = load_lock_store(history)
    committed = git_lock_lines(history)
    lock_hits = lock_causes(lock_lines, stored, committed)
    reasons.extend(item['code'] for item in lock_hits)
    missing_information_times = 0
    for row in chosen_forecasts:
        if row.get('status') == 'missing' or row.get('home_win_prob') in (None, ''):
            continue
        if not any(field in row and row.get(field) not in (None, '') for field in LEAK_FIELDS):
            missing_information_times += 1
    return {
        'reasons': _unique(reasons),
        'quotes': chosen_quotes,
        'forecasts': chosen_forecasts,
        'observed_configs': observed,
        'venue_store': store,
        'fee_changed': bool(fee),
        'lock_lines': lock_lines,
        'stored_locks': stored,
        'lock_hits': lock_hits,
        'freshness': freshness,
        'missing_information_times': missing_information_times,
        'timestamp': _iso(capture),
    }


def run_gate(history: Path, run_id: str, *, root: Path | None = None, feature_root: Path | None = None,
             quotes: list[dict] | None = None, forecasts: list[dict] | None = None) -> dict:
    """Check one snapshot and write the pause file. Does not resume by itself."""
    history = Path(history)
    root = Path(root) if root is not None else phase8.repo_root()
    feature_root = Path(feature_root) if feature_root is not None else root
    run_id = phase8._safe_token(run_id, 'collector run id')
    snapshot, manifest, quotes, forecasts = _load_inputs(history, run_id, quotes, forecasts)
    paper_rule, _backtest_rule, _sizing, _frozen = phase8._load_flags(root)
    checked = collect_causes(
        history, run_id, snapshot, manifest, quotes, forecasts, feature_root,
        int(paper_rule['decision_minutes_before_tip']),
    )
    reasons = checked['reasons']
    previous = load_state(history)
    replay = previous.get('replay') if isinstance(previous.get('replay'), dict) else {'completed': False, 'entries': []}
    if reasons:
        awaiting = False
        cleared = []
        replay = {'completed': False, 'entries': []}
        paused = True
    elif previous.get('paused') is True and not replay.get('completed'):
        awaiting = True
        cleared = list(previous.get('reasons') or previous.get('cleared_reasons') or [])
        paused = True
        reasons = []
    else:
        awaiting = False
        cleared = []
        paused = False
    store = adopt_venue_configs(checked['observed_configs'], checked['venue_store'], checked['fee_changed'])
    locks = record_unchanged_locks(checked['lock_lines'], checked['stored_locks'], checked['lock_hits'])
    timestamp = checked['timestamp']
    save_venue_store(history, store, run_id, timestamp)
    save_lock_store(history, locks, run_id, timestamp)
    state = build_state(
        paused=paused,
        reasons=reasons,
        run_id=run_id,
        timestamp=timestamp,
        previous=previous,
        awaiting_replay=awaiting,
        replay=replay,
        cleared_reasons=cleared,
    )
    state['feature_freshness'] = {
        'built_at_utc': checked['freshness'].get('built_at_utc'),
        'stale': checked['freshness'].get('stale'),
        'stale_after_hours': checked['freshness'].get('stale_after_hours'),
        'age_hours': checked['freshness'].get('age_hours'),
        'source': checked['freshness'].get('source'),
    }
    state['quote_rows'] = len(checked['quotes'])
    state['forecast_rows'] = len(checked['forecasts'])
    state['missing_forecast_information_time'] = checked['missing_information_times']
    state['venue_fingerprints'] = {
        venue: (store.get('venues') or {}).get(venue, {}).get('fingerprint')
        for venue in VENUES
    }
    state['lock_findings'] = checked['lock_hits']
    _write(state_path(history), _dump(state))
    text = render_state(state)
    _write(monitor_dir(history) / 'state.txt', text if text.endswith('\n') else text + '\n')
    return {'state': state, 'text': text, 'paused': paused}


def _pick_row(lock: dict) -> dict | None:
    for row in lock.get('rows') or []:
        if isinstance(row, dict):
            return row
    return None


def replay_entries(lock_lines, stored, venue_store, cleared_reasons) -> list[dict]:
    """Mark each locked entry trusted, or unverifiable when the bytes or fee cannot be checked."""
    counts = Counter(key for key, _line in lock_lines)
    trusted_sets = {
        venue: {
            stored_config_for_compare(item)
            for item in ((block or {}).get('configs') or [])
            if isinstance(item, str)
        }
        for venue, block in (venue_store.get('venues') or {}).items()
    }
    fee_was_the_cause = 'unverified_fee_or_settlement_change' in (cleared_reasons or [])
    entries = []
    seen = set()
    for key, line in lock_lines:
        if not key or key in seen:
            continue
        seen.add(key)
        if counts[key] != 1:
            entries.append({
                'decision_key': key,
                'status': 'unverifiable',
                'reason': 'more than one lock is saved for this game and rule',
            })
            continue
        prior = stored.get(key)
        if prior is None:
            entries.append({
                'decision_key': key,
                'status': 'unverifiable',
                'reason': 'no prior lock bytes were recorded',
            })
            continue
        if prior != line:
            entries.append({
                'decision_key': key,
                'status': 'unverifiable',
                'reason': 'the lock bytes differ from the recorded copy',
            })
            continue
        if fee_was_the_cause:
            try:
                row = json.loads(line.decode('utf-8'))
            except (UnicodeDecodeError, json.JSONDecodeError):
                row = {}
            picked = _pick_row(row if isinstance(row, dict) else {})
            blob = canonical_config(picked or {})
            venue = None if picked is None else str(picked.get('venue') or '').strip().lower()
            trusted = trusted_sets.get(venue) or set()
            if blob is None or blob not in trusted:
                entries.append({
                    'decision_key': key,
                    'status': 'unverifiable',
                    'reason': 'the locked entry does not carry the trusted fee and settlement config',
                })
                continue
        entries.append({'decision_key': key, 'status': 'trusted', 'reason': None})
    return entries


def run_replay(history: Path, run_id: str, *, root: Path | None = None, feature_root: Path | None = None,
               quotes: list[dict] | None = None, forecasts: list[dict] | None = None) -> dict:
    """Resume only when the cause is gone and each affected entry has been marked.

    If the cause is still there, the pause stays and no entry is marked trusted.
    """
    history = Path(history)
    root = Path(root) if root is not None else phase8.repo_root()
    feature_root = Path(feature_root) if feature_root is not None else root
    run_id = phase8._safe_token(run_id, 'collector run id')
    snapshot, manifest, quotes, forecasts = _load_inputs(history, run_id, quotes, forecasts)
    paper_rule, _backtest_rule, _sizing, _frozen = phase8._load_flags(root)
    checked = collect_causes(
        history, run_id, snapshot, manifest, quotes, forecasts, feature_root,
        int(paper_rule['decision_minutes_before_tip']),
    )
    previous = load_state(history)
    timestamp = checked['timestamp']
    if checked['reasons']:
        state = build_state(
            paused=True,
            reasons=checked['reasons'],
            run_id=run_id,
            timestamp=timestamp,
            previous=previous,
            awaiting_replay=False,
            replay={
                'completed': False,
                'refused': 'the cause is still present',
                'entries': [],
            },
        )
        _write(state_path(history), _dump(state))
        text = render_state(state)
        _write(monitor_dir(history) / 'state.txt', text if text.endswith('\n') else text + '\n')
        return {'state': state, 'text': text, 'paused': True}
    cleared = list(previous.get('cleared_reasons') or previous.get('reasons') or [])
    entries = replay_entries(checked['lock_lines'], checked['stored_locks'], checked['venue_store'], cleared)
    state = build_state(
        paused=False,
        reasons=[],
        run_id=run_id,
        timestamp=timestamp,
        previous=previous,
        awaiting_replay=False,
        replay={'completed': True, 'entries': entries, 'timestamp': timestamp},
        cleared_reasons=cleared,
    )
    state['resumed_at'] = timestamp
    _write(state_path(history), _dump(state))
    text = render_state(state)
    _write(monitor_dir(history) / 'state.txt', text if text.endswith('\n') else text + '\n')
    return {'state': state, 'text': text, 'paused': False}


def _load_inputs(history, run_id, quotes, forecasts):
    try:
        if quotes is None or forecasts is None:
            snapshot, manifest, loaded_quotes, loaded_forecasts = phase8.read_saved_inputs(history, run_id)
            if quotes is None:
                quotes = loaded_quotes
            if forecasts is None:
                forecasts = loaded_forecasts
        else:
            snapshot, manifest = forecast.find_triggering_snapshot(history, run_id)
    except RuntimeError as exc:
        message = str(exc).replace('No forecast rows were written', 'No monitor state was written')
        message = message.replace('No paper report was written', 'No monitor state was written')
        raise RuntimeError(message) from exc
    if snapshot.get('run_id') != run_id or manifest.get('run_id') != run_id:
        raise RuntimeError(
            f'triggering snapshot {run_id} did not keep its run_id. No monitor state was written.'
        )
    return snapshot, manifest, quotes, forecasts


def review_status(settled_with_close: int, nba_weeks: int) -> dict:
    """200 settled picks with a close, across 20 NBA weeks, earns a review only."""
    reached = (
        int(settled_with_close) >= REVIEW_FLOOR_SETTLED_PICKS
        and int(nba_weeks) >= REVIEW_FLOOR_NBA_WEEKS
    )
    return {
        'review_floor_settled_picks_with_close': REVIEW_FLOOR_SETTLED_PICKS,
        'review_floor_nba_weeks': REVIEW_FLOOR_NBA_WEEKS,
        'settled_with_close': int(settled_with_close),
        'nba_weeks_with_close': int(nba_weeks),
        'review_earned': reached,
        'live_eligible': False,
        'automatic_live_promotion': False,
        'live_promotion': 'never_automatic',
        'note': 'Reaching the floor earns a review. It does not make the paper rule live.',
    }


def classify_clv(low, high, coverage, roi) -> dict:
    """Retire only when the whole CLV range is below zero and coverage is adequate.

    A range that contains zero is inconclusive. Positive ROI does not repair a
    weak closing-value range.
    """
    has_range = low is not None and high is not None
    low_n = None if low is None else Decimal(str(low))
    high_n = None if high is None else Decimal(str(high))
    coverage_n = None if coverage is None else Decimal(str(coverage))
    roi_n = None if roi is None else Decimal(str(roi))
    adequate = coverage_n is not None and coverage_n >= ADEQUATE_CLOSING_COVERAGE
    entirely_below = bool(has_range and high_n < 0 and low_n < 0)
    spans_zero = bool(has_range and low_n <= 0 <= high_n)
    retire = entirely_below and adequate
    if not has_range:
        clv_status = 'insufficient'
    elif retire:
        clv_status = 'retire'
    elif spans_zero:
        clv_status = 'inconclusive'
    elif entirely_below:
        clv_status = 'below_zero_coverage_not_adequate'
    elif low_n > 0 and high_n > 0:
        clv_status = 'above_zero'
    else:
        clv_status = 'insufficient'
    weak_clv = not (has_range and low_n > 0)
    positive_roi = roi_n is not None and roi_n > 0
    return {
        'retire_from_selection': retire,
        'clv_status': clv_status,
        'inconclusive': clv_status == 'inconclusive',
        'adequate_closing_coverage': adequate,
        'adequate_closing_coverage_constant': format(ADEQUATE_CLOSING_COVERAGE, 'f'),
        'closing_coverage': None if coverage_n is None else format(coverage_n, 'f'),
        'clv_low': None if low_n is None else format(low_n, 'f'),
        'clv_high': None if high_n is None else format(high_n, 'f'),
        'positive_roi_with_weak_clv_is_sufficient': False,
        'positive_roi_is_not_sufficient': bool(positive_roi and weak_clv),
        'automatic_live_promotion': False,
        'live_promotion': 'never_automatic',
        'live_eligible': False,
        'note': 'Positive ROI with weak CLV is not sufficient. Live promotion is never automatic.',
    }


def _money(value) -> Decimal | None:
    if value is None or value == '':
        return None
    try:
        return Decimal(str(value))
    except (ArithmeticError, ValueError):
        return None


def settled_rows(picks: list[dict]) -> list[dict]:
    rows = []
    for row in picks:
        if row.get('role', 'paper') != 'paper':
            continue
        if row.get('action') != 'pick':
            continue
        if row.get('result') not in {'win', 'loss', 'push'}:
            continue
        rows.append(row)
    return rows


def coverage_of(picks: list[dict]) -> dict:
    """Settled picks stay in the denominator. A missing close is CLV-missing, not a dropped pick."""
    rows = settled_rows(picks)
    with_close = [row for row in rows if row.get('clv_per_unit') is not None]
    missing = [row for row in rows if row.get('clv_per_unit') is None]
    coverage = None if not rows else Decimal(len(with_close)) / Decimal(len(rows))
    return {
        'settled': len(rows),
        'with_close': len(with_close),
        'clv_missing': len(missing),
        'coverage': coverage,
    }


def score_settled(picks: list[dict], *, seed: int, draws: int) -> dict:
    """ROI, fee-adjusted CLV, drawdown, and the week-resampled CLV range.

    ROI is net profit divided by cash risked. Picks with no close stay in that
    ratio and are counted as CLV-missing. Voids are not part of either count.
    """
    table = backtest.roi_table(picks)
    closes = backtest.clv_table(picks)
    covered = coverage_of(picks)
    by_venue = {}
    for venue in VENUES:
        group = [
            row for row in settled_rows(picks)
            if row.get('venue') == venue and row.get('net_per_unit') is not None
        ]
        ordered = sorted(group, key=lambda row: (row.get('decision_time_utc') or '', row.get('game_id') or ''))
        nets = [Decimal(str(row['net_per_unit'])) for row in ordered]
        roi_block = table['by_venue'][venue]
        clv_block = closes['by_venue'][venue]
        venue_empty = roi_block['picks'] == 0
        by_venue[venue] = {
            'picks': roi_block['picks'],
            'net_units': None if venue_empty else _s(roi_block['net_units']),
            'net_profit_usd': None if venue_empty else _s(roi_block['net_usd']),
            'cash_risked_usd': None if venue_empty else _s(roi_block['cash_risked_usd']),
            'roi': None if venue_empty else _s(roi_block['roi']),
            'clv_picks': clv_block['picks'],
            'clv_with_close': clv_block['with_close'],
            'clv_missing': clv_block['picks'] - clv_block['with_close'],
            'clv_coverage': _s(clv_block['share']),
            'max_drawdown_units': None if not nets else _s(backtest.max_drawdown(nets)),
        }
    empty = table['picks'] == 0
    boots = backtest.bootstrap_weeks(picks, int(seed), int(draws))
    status = classify_clv(
        None if empty else boots.get('clv_low'),
        None if empty else boots.get('clv_high'),
        covered['coverage'],
        None if empty else table.get('roi'),
    )
    weeks = {
        row.get('block') for row in settled_rows(picks)
        if row.get('clv_per_unit') is not None and row.get('block')
    }
    review = review_status(covered['with_close'], len(weeks))
    return {
        'roi_metric': 'net_profit_usd / cash_risked_usd',
        'settled': table['picks'],
        'voids': table['voids'],
        'net_units': None if empty else _s(table['net_units']),
        'net_profit_usd': None if empty else _s(table['net_usd']),
        'cash_risked_usd': None if empty else _s(table['cash_risked_usd']),
        'roi': None if empty else _s(table['roi']),
        'max_drawdown_units': None if empty else _s(table['max_drawdown']),
        'clv_mean': _s(closes['mean']),
        'clv_with_close': covered['with_close'],
        'clv_missing': covered['clv_missing'],
        'clv_coverage': _s(covered['coverage']),
        'by_venue': by_venue,
        'bootstrap': {
            'status': 'insufficient' if boots.get('status') != 'ok' else 'ok',
            'weeks': boots.get('weeks'),
            'draws': boots.get('draws'),
            'seed': boots.get('seed'),
            'clv_low': _s(boots.get('clv_low')),
            'clv_high': _s(boots.get('clv_high')),
            'note': 'Whole weeks are resampled. The range is not a promise about the next week.',
        },
        'stop': status,
        'review': review,
    }


def calibration_block(pairs, rule: dict) -> dict:
    """Log loss, Brier, and the frozen bands on one set of verified games.

    `pairs` are (forecast, label). Passes stay in the list. An empty list is
    insufficient, and no score is filled in.
    """
    labels = []
    probs = []
    for forecast_p, label in pairs:
        number = paper._decimal(forecast_p)
        if number is None or label is None:
            continue
        labels.append(int(label))
        probs.append(float(number))
    if not labels:
        return {
            'status': 'insufficient',
            'games': 0,
            'includes_passes': True,
            'brier': None,
            'log_loss': None,
            'buckets': [],
            'note': 'No verified games with a saved forecast. Scores were not filled in.',
        }
    buckets = []
    for band in paper.calibration_bands(list(zip(probs, labels)), rule):
        buckets.append({
            'low': _s(band['low']),
            'high': _s(band['high']),
            'games': band['games'],
            'average_forecast': _s(band['average_forecast']),
            'wins': band.get('wins'),
            'insufficient': band.get('insufficient_data'),
        })
    return {
        'status': 'scored',
        'games': len(labels),
        'includes_passes': True,
        'brier': _s(comparison.brier(labels, probs)),
        'log_loss': _s(comparison.log_loss(labels, probs)),
        'buckets': buckets,
        'note': 'Passes and taken paper picks are in the same games.',
    }


def rolling_comparison(week_rows: list[dict]) -> list[dict]:
    """Compare the latest weeks with the weeks just before them.

    A higher Brier or log loss points at the forecast. A lower fee-adjusted
    CLV points at the fill. A higher share of missing closes points at missing
    data. Too few weeks is insufficient, not a quiet-slate signal.
    """
    ordered = [row for row in week_rows if row.get('week')]
    ordered.sort(key=lambda row: row['week'])
    reports = []
    for size in ROLLING_WEEK_WINDOWS:
        if len(ordered) < size * 2:
            reports.append({
                'window_weeks': size,
                'status': 'insufficient',
                'hints': [],
                'note': f'Fewer than {size * 2} weeks are saved, so this window was not compared.',
            })
            continue
        prior = ordered[-2 * size:-size]
        recent = ordered[-size:]
        hints = []
        changes = {}
        for key, worse in (
            ('brier', 'higher'),
            ('log_loss', 'higher'),
            ('clv_mean', 'lower'),
            ('missing_close_share', 'higher'),
        ):
            before = _mean_field(prior, key)
            after = _mean_field(recent, key)
            changes[key] = {'before': _s(before), 'after': _s(after)}
            if before is None or after is None:
                continue
            if worse == 'higher' and after > before:
                if key in {'brier', 'log_loss'}:
                    hints.append('forecast')
                else:
                    hints.append('missing data')
            if worse == 'lower' and after < before:
                hints.append('fill')
        hints = _unique(hints)
        if not hints:
            note = 'No deterioration showed up in this window.'
        else:
            named = ', '.join(hints)
            note = (
                f'The last {size} weeks look worse than the {size} before them. '
                f'The hint is {named}.'
            )
        reports.append({
            'window_weeks': size,
            'status': 'compared',
            'hints': hints,
            'changes': changes,
            'note': note,
        })
    return reports


def _mean_field(rows: list[dict], key: str):
    values = []
    for row in rows:
        number = _money(row.get(key))
        if number is not None:
            values.append(number)
    if not values:
        return None
    return sum(values, Decimal(0)) / Decimal(len(values))


def week_rows_from_pairs(pairs_by_week: dict, picks: list[dict]) -> list[dict]:
    rows = []
    weeks = set(pairs_by_week) | {row.get('block') for row in settled_rows(picks) if row.get('block')}
    for week in weeks:
        if not week:
            continue
        pairs = pairs_by_week.get(week) or []
        labels = []
        probs = []
        for forecast_p, label in pairs:
            number = paper._decimal(forecast_p)
            if number is None or label is None:
                continue
            labels.append(int(label))
            probs.append(float(number))
        group = [row for row in settled_rows(picks) if row.get('block') == week]
        with_close = [row for row in group if row.get('clv_per_unit') is not None]
        missing_share = None
        clv_mean = None
        if group:
            missing_share = Decimal(len(group) - len(with_close)) / Decimal(len(group))
        if with_close:
            clv_mean = sum((Decimal(str(row['clv_per_unit'])) for row in with_close), Decimal(0)) / Decimal(len(with_close))
        rows.append({
            'week': week,
            'games': len(labels),
            'brier': None if not labels else Decimal(str(comparison.brier(labels, probs))),
            'log_loss': None if not labels else Decimal(str(comparison.log_loss(labels, probs))),
            'clv_mean': clv_mean,
            'missing_close_share': missing_share,
            'settled': len(group),
        })
    return rows


# A fee audit tag says the bet's cost could not be checked. It does not change
# the saved pregame forecast or the verified final. The phrase is the one
# Stanley uses. The longer phrase is what the replay writes today.
FEE_AUDIT_REASONS = frozenset({
    'fee terms unverifiable',
    'the locked entry does not carry the trusted fee and settlement config',
})


def _replay_entries(history: Path) -> list[dict]:
    state = load_state(history)
    replay = state.get('replay') if isinstance(state.get('replay'), dict) else {}
    entries = replay.get('entries') if isinstance(replay.get('entries'), list) else []
    return [row for row in entries if isinstance(row, dict)]


def _is_fee_audit(row: dict) -> bool:
    return row.get('status') == 'unverifiable' and row.get('reason') in FEE_AUDIT_REASONS


def _unverifiable_keys(history: Path) -> set[str]:
    keys = set()
    for row in _replay_entries(history):
        if row.get('status') == 'unverifiable' and row.get('decision_key'):
            keys.add(row['decision_key'])
    return keys


def _fee_audit_keys(history: Path) -> set[str]:
    keys = set()
    for row in _replay_entries(history):
        if _is_fee_audit(row) and row.get('decision_key'):
            keys.add(row['decision_key'])
    return keys


def _first_locks(lines: list[dict]) -> dict[str, dict]:
    counts = Counter(
        row.get('decision_key') for row in lines if row.get('record') == 'paper_decision_lock'
    )
    found = {}
    for row in lines:
        if row.get('record') != 'paper_decision_lock':
            continue
        key = row.get('decision_key')
        if counts[key] == 1:
            found[key] = row
    return found


def _latest_provisional_by_key(lines: list[dict]) -> dict[str, dict]:
    found = {}
    for row in lines:
        if row.get('record') != 'paper_decision' or row.get('status') != 'provisional':
            continue
        key = row.get('decision_key')
        current = found.get(key)
        if current is None or (row.get('capture_utc') or '') >= (current.get('capture_utc') or ''):
            found[key] = row
    return found


def scorecard_inputs(lines: list[dict], games: list[dict], frozen, *, skip_keys: set[str] | None = None,
                     forecast_keys: set[str] | None = None):
    """One row per verified game from the locked decision, or the latest provisional.

    Eligible passes stay in. A duplicate lock is left out rather than picked.
    `skip_keys` stay out of stake, net units, ROI, CLV, and drawdown. Keys also
    listed in `forecast_keys` still count in the forecast sample. A fee audit
    tag is that kind of key: the cost could not be checked, and the saved
    forecast and the verified final are unchanged.
    """
    skip = skip_keys or set()
    in_forecast = forecast_keys or set()
    by_id = {game.get('game_id'): game for game in games if game.get('game_id')}
    locks = _first_locks(lines)
    provisional = _latest_provisional_by_key(lines)
    settlements = {}
    for row in lines:
        if row.get('record') == 'paper_settlement' and row.get('decision_key') not in skip:
            settlements[row.get('decision_key')] = row
    duplicate_keys = [
        key for key, count in Counter(
            row.get('decision_key') for row in lines if row.get('record') == 'paper_decision_lock'
        ).items() if count and count > 1
    ]
    pairs = []
    pairs_by_week = defaultdict(list)
    picks = []
    passes = 0
    for key, decision in {**provisional, **locks}.items():
        if key in duplicate_keys or (key in skip and key not in in_forecast):
            continue
        decision = locks.get(key, decision)
        game = by_id.get(decision.get('game_id'))
        if game is None or not paper.verified_final(game, frozen):
            continue
        capture = _parse(decision.get('capture_utc'))
        start = _parse(decision.get('starts_at_utc') or game.get('starts_at'))
        minutes = 60
        if capture is not None and start is not None and capture > start - timedelta(minutes=minutes):
            continue
        home_prob = None
        took = False
        for row in decision.get('rows') or []:
            if not isinstance(row, dict):
                continue
            if row.get('home_win_prob') not in (None, ''):
                home_prob = row.get('home_win_prob')
            if row.get('paper_pick') is True and row.get('action') == 'pick':
                took = True
        if home_prob is None:
            continue
        label = int(game['home_score'] > game['away_score'])
        week = paper.block_key(game['starts_at']) if game.get('starts_at') is not None else None
        pairs.append((home_prob, label))
        if week:
            pairs_by_week[week].append((home_prob, label))
        if not took:
            passes += 1
        if key in skip:
            continue
        settlement = settlements.get(key)
        picked = None
        for row in decision.get('rows') or []:
            if isinstance(row, dict) and row.get('paper_pick') is True and row.get('action') == 'pick':
                picked = row
                break
        if settlement is None or picked is None:
            continue
        if settlement.get('paper_pick') is False or settlement.get('clv_reason') == 'no_pick':
            continue
        result = settlement.get('result')
        if result not in {'win', 'loss', 'push'}:
            continue
        net_units = None
        if result == 'win':
            net_units = _money(picked.get('win_units'))
        elif result == 'loss':
            loss = _money(picked.get('loss_units'))
            net_units = None if loss is None else -loss
        elif result == 'push':
            net_units = Decimal(0)
        picks.append({
            'role': 'paper',
            'action': 'pick',
            'result': result,
            'venue': picked.get('venue'),
            'game_id': decision.get('game_id'),
            'net_usd': _money(settlement.get('net_profit_usd')),
            'net_per_unit': net_units,
            'cash_usd': _money(settlement.get('cash_risked_usd')),
            'clv_per_unit': _money(settlement.get('clv_per_unit')),
            'block': week,
            'decision_time_utc': decision.get('capture_utc') or '',
            'decision_key': key,
        })
    return {
        'pairs': pairs,
        'pairs_by_week': pairs_by_week,
        'picks': picks,
        'passes': passes,
        'duplicate_locks': duplicate_keys,
    }


def render_weekly(report: dict) -> str:
    lines = [
        'NBA phase 9 weekly scorecard',
        '',
        'This is a paper scorecard. It does not place a bet. Live promotion is never automatic.',
        'Positive ROI with weak closing value is not sufficient.',
        f"Sample: {report.get('status')}.",
        f"Verified games, including passes: {report.get('calibration', {}).get('games')}.",
        f"Brier {report.get('calibration', {}).get('brier')}. Log loss {report.get('calibration', {}).get('log_loss')}.",
    ]
    for band in report.get('calibration', {}).get('buckets') or []:
        mark = 'insufficient' if band.get('insufficient') else 'counted'
        lines.append(
            f"  Band {band.get('low')} to {band.get('high')}: games {band.get('games')}, "
            f"average forecast {band.get('average_forecast')}, {mark}."
        )
    scored = report.get('settled') or {}
    lines.append(
        f"ROI (net profit / cash risked): {scored.get('roi')}. "
        f"Net units {scored.get('net_units')}. Cash risked usd {scored.get('cash_risked_usd')}. "
        f"Settled picks {scored.get('settled')}. CLV-missing {scored.get('clv_missing')}."
    )
    lines.append(
        f"Fee-adjusted CLV mean {scored.get('clv_mean')}. "
        f"CLV coverage {scored.get('clv_coverage')}. Max drawdown units {scored.get('max_drawdown_units')}."
    )
    for venue in VENUES:
        block = (scored.get('by_venue') or {}).get(venue) or {}
        lines.append(
            f"  {PLATFORM_NAME[venue]}: roi {block.get('roi')}, net units {block.get('net_units')}, "
            f"CLV coverage {block.get('clv_coverage')}, CLV-missing {block.get('clv_missing')}, "
            f"max drawdown units {block.get('max_drawdown_units')}."
        )
    boots = scored.get('bootstrap') or {}
    lines.append(
        f"Weekly CLV range: {boots.get('clv_low')} to {boots.get('clv_high')}. "
        f"Status {boots.get('status')}."
    )
    stop = report.get('stop') or {}
    review = report.get('review') or {}
    lines.append(
        f"Stop status: {stop.get('clv_status')}. Retire from selection: {stop.get('retire_from_selection')}. "
        f"Adequate coverage constant: {stop.get('adequate_closing_coverage_constant')}."
    )
    lines.append(
        f"Review floor: {review.get('settled_with_close')} settled picks with a close "
        f"across {review.get('nba_weeks_with_close')} weeks. "
        f"Review earned: {review.get('review_earned')}. Live eligible: false."
    )
    if stop.get('positive_roi_is_not_sufficient'):
        lines.append('ROI is positive and CLV is not. That is not sufficient.')
    for window in report.get('rolling') or []:
        lines.append(window.get('note') or '')
    if report.get('duplicate_locks'):
        lines.append(f"Duplicate locks left out: {len(report['duplicate_locks'])}.")
    if report.get('fee_audit'):
        lines.append(
            f"Fee terms unverifiable: {len(report['fee_audit'])}. "
            'Those games stay in the forecast sample. '
            'They stay out of stake, net units, ROI, CLV, and drawdown.'
        )
    if report.get('unverifiable'):
        lines.append(f"Other unverifiable entries left out: {len(report['unverifiable'])}.")
    lines.append('')
    return '\n'.join(lines)


def build_weekly(history: Path, *, root: Path, games: list[dict] | None = None, as_of=None,
                 picks: list[dict] | None = None, pairs=None, pairs_by_week=None,
                 seed: int | None = None, draws: int | None = None) -> dict:
    root = Path(root)
    paper_rule, backtest_rule, _sizing, frozen = phase8._load_flags(root)
    if picks is None:
        if games is None:
            games = phase8.apply_first_seen_finals(
                feat.load_games(root / 'data' / 'nba' / 'games.csv'), history,
            )
        path = phase8.report_dir(history) / phase8.DECISIONS_NAME
        lines = phase8._read_jsonl(path) if path.exists() else []
        skip = _unverifiable_keys(history)
        fee_audit = _fee_audit_keys(history)
        built = scorecard_inputs(lines, games, frozen, skip_keys=skip, forecast_keys=fee_audit)
        picks = built['picks']
        pairs = built['pairs']
        pairs_by_week = built['pairs_by_week']
        duplicate_locks = built['duplicate_locks']
        passes = built['passes']
        unverifiable = sorted(skip - fee_audit)
        fee_audit_keys = sorted(fee_audit)
    else:
        duplicate_locks = []
        passes = None
        unverifiable = []
        fee_audit_keys = []
        pairs = pairs or []
        pairs_by_week = pairs_by_week or {}
    seed = int(backtest_rule['bootstrap_seed'] if seed is None else seed)
    draws = int(backtest_rule['bootstrap_draws'] if draws is None else draws)
    draws = min(draws, BOOTSTRAP_DRAWS_CAP if draws == int(backtest_rule['bootstrap_draws']) else draws)
    settled = score_settled(picks, seed=seed, draws=draws)
    calibration = calibration_block(pairs, paper_rule)
    rolling = rolling_comparison(week_rows_from_pairs(pairs_by_week, picks))
    sample_ok = calibration['games'] > 0 or settled['settled'] > 0
    moment = _parse(as_of) or datetime.now(timezone.utc)
    week = paper.block_key(moment)
    report = {
        'record': 'phase9_weekly_scorecard',
        'status': 'scored' if sample_ok else 'insufficient',
        'week': week,
        'as_of_utc': odds.iso(seeds.as_utc(moment)),
        'passes_included': passes,
        'calibration': calibration,
        'settled': settled,
        'stop': settled['stop'],
        'review': settled['review'],
        'rolling': rolling,
        'duplicate_locks': duplicate_locks,
        'unverifiable': unverifiable,
        'fee_audit': fee_audit_keys,
        'fee_adjusted_clv': True,
        'note': (
            'Insufficient means the saved paper rows do not support a score. '
            'Nothing was filled in. Live promotion is never automatic.'
            if not sample_ok else
            'Scores use the saved paper decisions on verified games, including passes.'
        ),
    }
    report.update(_paper_flags())
    return report


def _side_grade(venue: str, quote: dict, stake: Decimal) -> dict:
    grade = paper.grade_quote(venue, quote, stake)
    reasons = list(grade.get('ungradable_reasons') or [])
    blocked = bool(set(reasons) & phase8.VENUE_DATA_REASONS)
    if not grade.get('has_quote'):
        return {
            'status': 'missing',
            'reasons': ['no_eligible_quote'],
            'blocked': True,
        }
    if reasons:
        return {'status': 'ungradable', 'reasons': reasons, 'blocked': blocked or bool(reasons)}
    return {
        'status': 'venue_fields_present',
        'reasons': ['venue fields are present; pass or play is decided in the paper log, not in this count'],
        'blocked': False,
    }


def _day_counts(quotes: list[dict], stake: Decimal, close_window: int, games_by_id: dict, clock) -> dict:
    by_pair = defaultdict(list)
    for game in games_by_id.values():
        if game.get('home') and game.get('away'):
            by_pair[(game['home'], game['away'])].append(game)
    by_venue = {}
    for venue in VENUES:
        rows = [row for row in quotes if str(row.get('venue') or '').strip().lower() == venue]
        missing_fees = 0
        missing_depth = 0
        missing_settlement = 0
        blocked_rows = 0
        sides = {}
        for row in rows:
            grade = _side_grade(venue, row, stake)
            if 'missing_or_unknown_fees' in grade['reasons']:
                missing_fees += 1
            if 'missing_or_insufficient_depth' in grade['reasons']:
                missing_depth += 1
            if 'unknown_or_mismatched_settlement' in grade['reasons']:
                missing_settlement += 1
            if grade['blocked']:
                blocked_rows += 1
            game_id = str(row.get('game_id') or '')
            side = str(row.get('side') or row.get('game_side') or '')
            key = (game_id, side)
            current = sides.get(key)
            capture = _parse(row.get('capture_utc')) or datetime.min.replace(tzinfo=timezone.utc)
            if current is None or capture >= current['capture']:
                sides[key] = {
                    'capture': capture,
                    'row': row,
                    'game_id': game_id or None,
                    'side': side or None,
                    'status': grade['status'],
                    'reasons': grade['reasons'],
                    'blocked': grade['blocked'],
                }
        side_rows = []
        blocked_sides = 0
        for item in sorted(sides.values(), key=lambda row: (row.get('game_id') or '', row.get('side') or '')):
            matched, _reason = paper.match_to_game(item['row'], games_by_id, by_pair)
            schedule_id = None if matched is None else matched.get('game_id')
            public = {
                'game_id': item['game_id'],
                'schedule_game_id': schedule_id,
                'side': item['side'],
                'status': item['status'],
                'reasons': item['reasons'],
                'blocked': item['blocked'],
            }
            side_rows.append(public)
            if item['blocked']:
                blocked_sides += 1
        by_venue[venue] = {
            'rows': len(rows),
            'sides': len(side_rows),
            'missing_fees': missing_fees,
            'missing_depth_or_limits': missing_depth,
            'missing_settlement_rules': missing_settlement,
            'blocked_rows': blocked_rows,
            'blocked_sides': blocked_sides,
            'unblocked_sides': len(side_rows) - blocked_sides,
            'blocked': blocked_sides > 0,
            'sides_detail': side_rows,
        }
    game_ids = {str(row.get('game_id') or '') for row in quotes if row.get('game_id')}
    game_ids.discard('')
    eligible_closes = 0
    missing_closes = 0
    close_not_observable = 0
    close_time_missing = 0
    now = _parse(clock)
    for game_id in sorted(game_ids):
        game = games_by_id.get(game_id)
        tip = None
        if isinstance(game, dict):
            tip = backtest.tip_time(game)
        if tip is None:
            for row in quotes:
                if str(row.get('game_id') or '') == game_id:
                    tip = _parse(row.get('scheduled_start_utc'))
                    if tip is not None:
                        break
        if tip is None:
            close_time_missing += 1
            continue
        if now is not None and now < tip:
            close_not_observable += 1
            continue
        pool = []
        for row in quotes:
            if str(row.get('game_id') or '') != game_id:
                continue
            pool.append(row)
        # The close uses every DraftKings quote passed in for the game, which
        # the caller sets to the full history, not only the report day.
        close = backtest.draftkings_close(pool, tip, close_window)
        if close is None:
            missing_closes += 1
        else:
            eligible_closes += 1
    unblocked = sum(block['unblocked_sides'] for block in by_venue.values())
    blocked_sides = sum(block['blocked_sides'] for block in by_venue.values())
    side_total = unblocked + blocked_sides
    blocked_share = None if side_total == 0 else Decimal(blocked_sides) / Decimal(side_total)
    return {
        'venues': by_venue,
        'unblocked_sides': unblocked,
        'blocked_sides': blocked_sides,
        'blocked_share': blocked_share,
        'blocked_venues': [venue for venue in VENUES if by_venue[venue]['blocked']],
        'eligible_closing_quotes': eligible_closes,
        'missing_eligible_closing_quotes': missing_closes,
        'close_window_not_reached': close_not_observable,
        'close_time_missing': close_time_missing,
    }


def _median(values: list[Decimal]) -> Decimal | None:
    if not values:
        return None
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) / Decimal(2)


def coverage_drop(today: dict, prior: list[dict]) -> dict:
    if not prior:
        return {
            'coverage_drop': False,
            'prior_days': 0,
            'prior_days_status': 'missing',
            'message': None,
            'note': 'No earlier day with saved quotes. A drop was not called.',
        }
    count_median = _median([Decimal(item['unblocked_sides']) for item in prior])
    share_values = [item['blocked_share'] for item in prior if item.get('blocked_share') is not None]
    share_median = _median(share_values)
    drop = False
    reasons = []
    if count_median is not None and count_median > 0:
        if Decimal(today['unblocked_sides']) < COVERAGE_DROP_COUNT_RATIO * count_median:
            drop = True
            reasons.append('unblocked sides are below half the earlier median')
    if (
        share_median is not None
        and today.get('blocked_share') is not None
        and today['blocked_share'] >= share_median + COVERAGE_DROP_BLOCKED_SHARE
    ):
        drop = True
        reasons.append('the blocked share is up by 0.20 or more')
    return {
        'coverage_drop': drop,
        'prior_days': len(prior),
        'prior_days_status': 'compared',
        'earlier_unblocked_median': _s(count_median),
        'earlier_blocked_share_median': _s(share_median),
        'reasons': reasons,
        'message': COVERAGE_DROP_MESSAGE if drop else None,
        'note': COVERAGE_DROP_MESSAGE if drop else 'No coverage drop against the earlier days.',
    }


def _attach_log_reasons(day: dict, log_rows: list[dict]) -> None:
    wanted = {}
    for row in log_rows:
        if row.get('record') != 'paper_bet':
            continue
        key = (str(row.get('game_id') or ''), str(row.get('venue') or ''), str(row.get('side') or ''))
        wanted[key] = row
    for venue, block in day['venues'].items():
        for side in block['sides_detail']:
            logged = None
            for game_id in (side.get('schedule_game_id'), side.get('game_id')):
                if not game_id:
                    continue
                logged = wanted.get((str(game_id), venue, str(side.get('side') or '')))
                if logged is not None:
                    break
            if logged is None:
                side['paper_log'] = 'missing'
                continue
            side['paper_log'] = logged.get('action') or 'missing'
            logged_reasons = list(logged.get('main_reasons') or [])
            if logged_reasons:
                side['reasons'] = _unique(list(side['reasons']) + logged_reasons)


def build_daily(history: Path, *, root: Path, games: list[dict] | None = None, quotes: list[dict] | None = None,
                as_of=None, report_day: str | None = None) -> dict:
    root = Path(root)
    paper_rule, backtest_rule, _sizing, _frozen = phase8._load_flags(root)
    if quotes is None:
        quotes = paper.load_quotes(history)
    if games is None:
        games_path = root / 'data' / 'nba' / 'games.csv'
        games = feat.load_games(games_path) if games_path.exists() else []
    games_by_id = {game.get('game_id'): game for game in games if game.get('game_id')}
    clock = _parse(as_of) or datetime.now(timezone.utc)
    by_day = defaultdict(list)
    for quote in quotes:
        day = eastern_day(quote.get('capture_utc'))
        if day:
            by_day[day].append(quote)
    if report_day is None:
        report_day = max(by_day) if by_day else None
    stake = paper_rule['stake_contracts']
    window = int(backtest_rule['close_window_minutes_before_tip'])
    if report_day is None:
        day_counts = _day_counts([], stake, window, games_by_id, clock)
        prior = []
    else:
        # Closing quotes can be captured on a later Eastern date than the decision.
        # The day's grades use that day's quotes. The close search uses the full history.
        day_quotes = by_day.get(report_day, [])
        graded = _day_counts(day_quotes, stake, window, games_by_id, clock)
        # The close can be saved on a later Eastern date than the decision quote.
        today_ids = {str(row.get('game_id') or '') for row in day_quotes}
        today_ids.discard('')
        today_only = [row for row in quotes if str(row.get('game_id') or '') in today_ids]
        closes = _day_counts(today_only, stake, window, games_by_id, clock)
        graded['eligible_closing_quotes'] = closes['eligible_closing_quotes']
        graded['missing_eligible_closing_quotes'] = closes['missing_eligible_closing_quotes']
        graded['close_window_not_reached'] = closes['close_window_not_reached']
        graded['close_time_missing'] = closes['close_time_missing']
        day_counts = graded
        earlier = sorted(day for day in by_day if day < report_day)[-COVERAGE_PRIOR_DAYS:]
        prior = []
        for day in earlier:
            prior.append(_day_counts(by_day[day], stake, window, games_by_id, clock))
    log_path = phase8.report_dir(history) / phase8.BET_LOG_NAME
    log_rows = phase8._read_jsonl(log_path) if log_path.exists() else []
    _attach_log_reasons(day_counts, log_rows)
    drop = coverage_drop(day_counts, prior)
    public_venues = {}
    for venue in VENUES:
        block = day_counts['venues'][venue]
        public_venues[venue] = {
            'platform': PLATFORM_NAME[venue],
            'rows': block['rows'],
            'sides': block['sides'],
            'missing_fees': block['missing_fees'],
            'missing_depth_or_limits': block['missing_depth_or_limits'],
            'missing_settlement_rules': block['missing_settlement_rules'],
            'blocked_rows': block['blocked_rows'],
            'blocked_sides': block['blocked_sides'],
            'unblocked_sides': block['unblocked_sides'],
            'blocked': block['blocked'],
            'sides_detail': block['sides_detail'],
        }
    report = {
        'record': 'phase9_daily_coverage',
        'status': 'insufficient' if report_day is None or sum(block['rows'] for block in public_venues.values()) == 0 else 'counted',
        'report_day': report_day,
        'report_clock_utc': odds.iso(seeds.as_utc(clock)),
        'venues': public_venues,
        'blocked_venues': day_counts['blocked_venues'],
        'eligible_closing_quotes': day_counts['eligible_closing_quotes'],
        'missing_eligible_closing_quotes': day_counts['missing_eligible_closing_quotes'],
        'close_window_not_reached': day_counts['close_window_not_reached'],
        'close_time_missing': day_counts['close_time_missing'],
        'coverage_drop': drop,
        'note': (
            'Counts are the saved quotes. A blocked side is missing a fee, a size, or a settlement rule. '
            'Those quotes are not graded. Nothing was filled in.'
        ),
    }
    report.update(_paper_flags())
    return report


def render_daily(report: dict) -> str:
    lines = [
        'NBA phase 9 daily coverage',
        '',
        'This is a paper coverage count. It does not place a bet. Live promotion is never automatic.',
        f"Day {report.get('report_day') or 'missing'}. Clock {report.get('report_clock_utc')}. Status {report.get('status')}.",
        f"Eligible closing quotes {report.get('eligible_closing_quotes')}. "
        f"Missing eligible closing quotes {report.get('missing_eligible_closing_quotes')}. "
        f"Close window not reached {report.get('close_window_not_reached')}. "
        f"Tip time missing {report.get('close_time_missing')}.",
    ]
    blocked = ', '.join(PLATFORM_NAME[venue] for venue in report.get('blocked_venues') or []) or 'none'
    lines.append(f"Blocked venues: {blocked}.")
    for venue in VENUES:
        block = report['venues'][venue]
        lines.append(
            f"  {block['platform']}: rows {block['rows']}, sides {block['sides']}, "
            f"missing fees {block['missing_fees']}, missing depth or limits {block['missing_depth_or_limits']}, "
            f"missing settlement rules {block['missing_settlement_rules']}, "
            f"blocked sides {block['blocked_sides']}."
        )
        for side in block['sides_detail']:
            reasons = '; '.join(side.get('reasons') or []) or 'none'
            paper_log = side.get('paper_log') or 'missing'
            lines.append(
                f"    {side.get('game_id')} {side.get('side')}: {side.get('status')}. {reasons}. Paper log {paper_log}."
            )
    drop = report.get('coverage_drop') or {}
    if drop.get('coverage_drop'):
        lines.append(drop.get('message') or COVERAGE_DROP_MESSAGE)
    else:
        lines.append(drop.get('note') or '')
    lines.append('')
    return '\n'.join(lines)


def _forecast_probability(row: dict):
    return paper._decimal(row.get('home_win_prob'))


def build_monthly(history: Path, *, root: Path, games: list[dict] | None = None,
                  forecasts: list[dict] | None = None, quotes: list[dict] | None = None,
                  as_of=None) -> dict:
    """Compare a saved challenger with the frozen model and the market.

    The challenger needs its own version id and a training cutoff. Games at or
    before that cutoff are not scored. This function does not fit a model and
    does not swap the frozen one.
    """
    root = Path(root)
    _paper_rule, backtest_rule, _sizing, frozen = phase8._load_flags(root)
    if games is None:
        games_path = root / 'data' / 'nba' / 'games.csv'
        games = feat.load_games(games_path) if games_path.exists() else []
    if forecasts is None:
        forecasts = comparison.load_forecast_rows(history)
    if quotes is None:
        quotes = paper.load_quotes(history)
    clock = _parse(as_of) or datetime.now(timezone.utc)
    by_id = {game.get('game_id'): game for game in games}
    grouped = defaultdict(list)
    skipped = []
    for row in forecasts:
        if not isinstance(row, dict):
            continue
        name = str(row.get('model_name') or '').strip()
        if not name or name in FROZEN_MODELS:
            continue
        version = row.get('challenger_version') or row.get('model_version')
        cutoff = row.get('trained_through_utc') or row.get('data_cutoff_utc')
        if not version or not cutoff:
            skipped.append({
                'model_name': name,
                'version': version,
                'reason': 'version id or point-in-time training cutoff is missing',
            })
            continue
        captured = _parse(row.get('forecast_captured_utc'))
        if captured is not None and captured > clock:
            continue
        grouped[(name, str(version), str(cutoff))].append(row)
    challengers = []
    minutes = int(backtest_rule['decision_minutes_before_tip'])
    window = timedelta(minutes=minutes)
    for (name, version, cutoff_text), rows in sorted(grouped.items()):
        cutoff = _parse(cutoff_text)
        trained_ids = set()
        for row in rows:
            for game_id in row.get('trained_game_ids') or []:
                trained_ids.add(str(game_id))
        shared = []
        market_missing = 0
        frozen_missing = 0
        for row in rows:
            game = by_id.get(row.get('game_id'))
            probability = _forecast_probability(row)
            captured = _parse(row.get('forecast_captured_utc'))
            if game is None or probability is None or captured is None or cutoff is None:
                continue
            if not paper.verified_final(game, frozen):
                continue
            start = _parse(game.get('starts_at'))
            if start is None or start <= cutoff or captured > start - window:
                continue
            if str(game.get('game_id')) in trained_ids:
                continue
            label = int(game['home_score'] > game['away_score'])
            frozen_prob = _frozen_probability(forecasts, game['game_id'], captured, start, window)
            market_prob = _market_probability(quotes, game, captured, window)
            if frozen_prob is None:
                frozen_missing += 1
            if market_prob is None:
                market_missing += 1
            if frozen_prob is None or market_prob is None:
                continue
            shared.append((label, probability, frozen_prob, market_prob))
        def _pack(index):
            if not shared:
                return {'games': 0, 'brier': None, 'log_loss': None, 'status': 'insufficient'}
            labels = [item[0] for item in shared]
            probs = [float(item[index]) for item in shared]
            return {
                'games': len(labels),
                'brier': _s(comparison.brier(labels, probs)),
                'log_loss': _s(comparison.log_loss(labels, probs)),
                'status': 'scored',
            }
        challengers.append({
            'model_name': name,
            'version': version,
            'trained_through_utc': cutoff_text,
            'unseen_games': len(shared),
            'frozen_model_missing': frozen_missing,
            'market_missing': market_missing,
            'challenger': _pack(1),
            'frozen_model': _pack(2),
            'market': _pack(3),
            'automatic_swap': False,
            'retrained': False,
        })
    status = 'insufficient' if not challengers else 'compared'
    report = {
        'record': 'phase9_monthly_challenger',
        'status': status,
        'month': seeds.as_utc(clock).astimezone(feat.EASTERN).strftime('%Y-%m'),
        'as_of_utc': odds.iso(seeds.as_utc(clock)),
        'frozen_models': sorted(FROZEN_MODELS),
        'challengers': challengers,
        'not_scored': skipped,
        'automatic_swap': False,
        'retrained': False,
        'note': (
            'No challenger with its own version id and a point-in-time training cutoff was saved. '
            'Nothing was retrained. No swap was made.'
            if not challengers else
            'The challenger is scored only on verified games after its training cutoff. '
            'Nothing was retrained. No swap was made.'
        ),
    }
    report.update(_paper_flags())
    return report


def _frozen_probability(forecasts, game_id, captured, start, window):
    best = None
    best_time = None
    for row in forecasts:
        if row.get('model_name') != paper.PICK_ENGINE:
            continue
        if row.get('game_id') != game_id or row.get('status') == 'missing':
            continue
        moment = _parse(row.get('forecast_captured_utc'))
        probability = _forecast_probability(row)
        if moment is None or probability is None or moment > captured or moment > start - window:
            continue
        if best_time is None or moment > best_time:
            best_time = moment
            best = probability
    return best


def _market_probability(quotes, game, captured, window):
    start = _parse(game.get('starts_at'))
    if start is None:
        return None
    by_capture = defaultdict(dict)
    for quote in quotes:
        if str(quote.get('venue') or '').strip().lower() != 'draftkings':
            continue
        if quote.get('game_id') != game.get('game_id'):
            continue
        moment = _parse(quote.get('capture_utc'))
        if moment is None or moment > captured or moment > start - window:
            continue
        side = str(quote.get('game_side') or quote.get('side') or '')
        if side in {'home', 'away'}:
            by_capture[moment][side] = quote
    usable = [moment for moment, sides in by_capture.items() if 'home' in sides and 'away' in sides]
    if not usable:
        return None
    moment = max(usable)
    home = by_capture[moment]['home']
    away = by_capture[moment]['away']
    split = paper.no_vig(paper.draftkings_implied(home), paper.draftkings_implied(away))
    if split is None:
        return None
    return split[0]


def render_monthly(report: dict) -> str:
    lines = [
        'NBA phase 9 monthly challenger review',
        '',
        'This is a paper comparison. It does not retrain a model, swap the frozen model, or place a bet.',
        'Live promotion is never automatic.',
        f"Month {report.get('month')}. Status {report.get('status')}.",
        report.get('note') or '',
    ]
    if report.get('not_scored'):
        lines.append(f"Challenger rows left unscored because a version or a training cutoff is missing: {len(report['not_scored'])}.")
    for row in report.get('challengers') or []:
        lines.append(
            f"{row['model_name']} version {row['version']}, trained through {row['trained_through_utc']}. "
            f"Unseen verified games {row['unseen_games']}."
        )
        for label in ('challenger', 'frozen_model', 'market'):
            block = row[label]
            lines.append(
                f"  {label}: games {block['games']}, Brier {block['brier']}, log loss {block['log_loss']}, {block['status']}."
            )
    if not report.get('challengers'):
        lines.append('No comparison numbers were produced.')
    lines.append('')
    return '\n'.join(lines)


def write_report(history: Path, kind: str, name: str, report: dict, text: str) -> dict:
    directory = monitor_dir(history) / kind
    json_path = directory / f'{name}.json'
    text_path = directory / f'{name}.txt'
    body = text if text.endswith('\n') else text + '\n'
    wrote_json = _write(json_path, _dump(report))
    wrote_text = _write(text_path, body)
    return {'json': str(json_path), 'text': str(text_path), 'wrote': wrote_json or wrote_text}


def _resolve_run_id(history, args) -> str:
    return phase8.resolve_collector_run_id(
        history,
        seed_workflow_run_id=args.seed_workflow_run_id,
        seed_workflow_run_attempt=args.seed_workflow_run_attempt,
        run_id=args.run_id,
    )


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Phase 9 NBA paper monitor. Does not place a bet.')
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--root', type=Path, default=None)
    parser.add_argument('--feature-root', type=Path, default=None)
    parser.add_argument('--run-id', default=None)
    parser.add_argument('--seed-workflow-run-id', default=None)
    parser.add_argument('--seed-workflow-run-attempt', default=None)
    parser.add_argument('--as-of', default=None, help='Clock for a daily, weekly, or monthly report. A snapshot time is not invented.')
    parser.add_argument('--gate', action='store_true')
    parser.add_argument('--replay', action='store_true')
    parser.add_argument('--daily', action='store_true')
    parser.add_argument('--weekly', action='store_true')
    parser.add_argument('--monthly', action='store_true')
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    history = Path(args.history_dir)
    root = Path(args.root) if args.root else phase8.repo_root()
    feature_root = Path(args.feature_root) if args.feature_root else root
    try:
        if args.gate or args.replay:
            run_id = _resolve_run_id(history, args)
            if args.gate:
                result = run_gate(history, run_id, root=root, feature_root=feature_root)
                print(result['text'], end='' if result['text'].endswith('\n') else '\n')
            if args.replay:
                result = run_replay(history, run_id, root=root, feature_root=feature_root)
                print(result['text'], end='' if result['text'].endswith('\n') else '\n')
            return 0
        if args.daily:
            report = build_daily(history, root=root, as_of=args.as_of)
            text = render_daily(report)
            name = report.get('report_day') or 'missing-day'
            write_report(history, 'daily', name, report, text)
            print(text, end='')
            return 0
        if args.weekly:
            report = build_weekly(history, root=root, as_of=args.as_of)
            text = render_weekly(report)
            write_report(history, 'weekly', report.get('week') or 'missing-week', report, text)
            print(text, end='')
            return 0
        if args.monthly:
            report = build_monthly(history, root=root, as_of=args.as_of)
            text = render_monthly(report)
            write_report(history, 'monthly', report.get('month') or 'missing-month', report, text)
            print(text, end='')
            return 0
    except Exception as exc:
        print(f'NBA phase 9 monitor was not written: {exc}')
        return 1
    print('Choose --gate, --replay, --daily, --weekly, or --monthly. Nothing was written.')
    return 2


if __name__ == '__main__':
    raise SystemExit(main())
