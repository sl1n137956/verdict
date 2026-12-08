#!/usr/bin/env python3
"""Write prospective new-Elo forecasts for one collector snapshot.

This script does not collect odds and does not edit the collector. The
snapshot is the triggering collector run, looked up by the exact run_id on
that run's report and manifest. A newer snapshot on the branch is not used.
If that snapshot is not on disk, the script writes nothing.

It reads the frozen seeds, applies only finals that have an observed
result_available_utc strictly before that snapshot, and appends one row per
seed variant. Every new row is stamped with the run_id stored on that
manifest. forecast_captured_utc is the time this process writes the row, not
the snapshot's capture time.

A snapshot taken before the seed was frozen is skipped. Filling it in later
would use ratings that already include later games. Re-running the same
snapshot does not apply a final twice and does not append a second row.
Saved rows that have no run_id are left as they are.

Usage:
    python scripts/forecast_nba_seed_elo.py --history-dir /path/to/odds-history \\
        --workflow-run-id 48016626911 --workflow-run-attempt 1
"""

from __future__ import annotations

import argparse
import copy
import json
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

import build_nba_features as feat
import collect_odds as odds
import nba_seed_elo as seeds


FORECAST_KEYS = (
    'model_name', 'run_id', 'game_id', 'slate_game_id', 'forecast_captured_utc',
    'scheduled_start_utc', 'minutes_to_start', 'eligible_pregame',
    'seed_version', 'model_version', 'home_win_prob', 'status',
    'home_team', 'away_team', 'neutral', 'comparison_role', 'missing_reason',
)


def forecast_dir(history: Path) -> Path:
    return Path(history) / 'odds' / 'nba' / 'forecasts'


def state_path(history: Path, variant: str) -> Path:
    return forecast_dir(history) / 'state' / f'{variant}.json'


def compose_triggering_run_id(workflow_run_id: str, attempt: str) -> str:
    """The collector's run_id for one Actions run: GITHUB_RUN_ID.GITHUB_RUN_ATTEMPT.

    The attempt is kept. Attempt 2 stays `.2` and is not rewritten to `.1`
    or to the bare run id. A suffix is not added twice.
    """
    workflow_run_id = str(workflow_run_id).strip()
    attempt = str(attempt).strip()
    if not workflow_run_id or not attempt:
        raise RuntimeError(
            'triggering collector run id and attempt are required. '
            'Refusing to use the latest snapshot. No forecast rows were written.'
        )
    if not workflow_run_id.isdecimal() or not attempt.isdecimal() or '.' in workflow_run_id:
        raise RuntimeError(
            f'triggering collector run id {workflow_run_id!r} attempt {attempt!r} '
            'is not a workflow run id and attempt. No forecast rows were written.'
        )
    return f'{workflow_run_id}.{attempt}'


def resolve_triggering_run_id(*, workflow_run_id: str | None = None,
                              workflow_run_attempt: str | None = None,
                              run_id: str | None = None) -> str:
    """Lookup key for the triggering snapshot.

    A workflow_run event supplies the collector's run id and attempt as two
    fields. Those are joined with one dot. A manual dispatch supplies the
    exact manifest string instead. This does not read GITHUB_RUN_ID. That
    variable on the seed job is a different Actions run.
    """
    event_id = '' if workflow_run_id is None else str(workflow_run_id).strip()
    attempt = '' if workflow_run_attempt is None else str(workflow_run_attempt).strip()
    explicit = '' if run_id is None else str(run_id).strip()
    if event_id or attempt:
        composed = compose_triggering_run_id(event_id, attempt)
        if explicit and explicit != composed:
            raise RuntimeError(
                f'triggering run id {explicit} does not match the workflow run {composed}. '
                'No forecast rows were written.'
            )
        return composed
    if not explicit:
        raise RuntimeError(
            'triggering collector run id is missing. '
            'Refusing to use the latest snapshot. No forecast rows were written.'
        )
    return explicit


def _read_json_object(path: Path) -> dict | None:
    try:
        document = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(document, dict):
        return None
    return document


def find_triggering_snapshot(history: Path, run_id: str) -> tuple[dict, dict]:
    """Report and manifest whose run_id is exactly `run_id`.

    The branch tip is not consulted. A newer report is not a substitute.
    The returned documents are copies, so a later write on disk cannot
    change the slate this process forecasts. Zero matches and more than
    one match both fail, and nothing is written.
    """
    if not isinstance(run_id, str) or not run_id:
        raise RuntimeError(
            'triggering collector run id is missing. '
            'Refusing to use the latest snapshot. No forecast rows were written.'
        )
    reports = []
    directory = Path(history) / 'odds' / 'nba' / 'reports'
    if directory.exists():
        for path in sorted(directory.glob('*.json')):
            document = _read_json_object(path)
            if document is not None and document.get('run_id') == run_id:
                reports.append(document)
    manifests = []
    raw = Path(history) / 'odds' / 'nba' / 'raw'
    if raw.exists():
        for path in sorted(raw.glob('*/manifest.json')):
            document = _read_json_object(path)
            if document is not None and document.get('run_id') == run_id:
                manifests.append(document)
    if len(reports) != 1 or len(manifests) != 1:
        raise RuntimeError(
            f'triggering snapshot {run_id} was not found '
            f'({len(reports)} reports, {len(manifests)} manifests). '
            'Refusing to use another snapshot. No forecast rows were written.'
        )
    report = copy.deepcopy(reports[0])
    manifest = copy.deepcopy(manifests[0])
    if manifest.get('run_id') != run_id or report.get('run_id') != run_id:
        raise RuntimeError(
            f'triggering snapshot {run_id} did not keep its run_id. '
            'No forecast rows were written.'
        )
    report_capture = odds.parse_time(report.get('capture_utc'))
    manifest_capture = odds.parse_time(manifest.get('capture_utc'))
    if report_capture is None or report_capture != manifest_capture:
        raise RuntimeError(
            f'triggering snapshot {run_id} report and manifest do not name the same capture. '
            'No forecast rows were written.'
        )
    return report, manifest


def match_slate_game(row: dict, games: list[dict]):
    by_id = {game['game_id']: game for game in games}
    by_pair = defaultdict(list)
    for game in games:
        by_pair[(game['home'], game['away'])].append(game)
    return feat._match_quote(row, by_id, by_pair)


def forecast_identity(row: dict) -> tuple:
    """Identity of one saved forecast row.

    A row with a run_id is that snapshot's row. A saved row with no run_id
    keeps the older capture-time identity and is not given a run_id here.
    """
    recorded = row.get('run_id')
    model = str(row.get('model_name') or '')
    game_id = str(row.get('game_id') or '')
    if isinstance(recorded, str) and recorded:
        return ('run', model, game_id, recorded)
    return ('capture', model, game_id, str(row.get('forecast_captured_utc') or ''))


def existing_forecast_keys(history: Path) -> set[tuple]:
    keys = set()
    directory = forecast_dir(history)
    if not directory.exists():
        return keys
    paths = list(directory.glob('*.jsonl.gz')) + list(directory.glob('*.jsonl'))
    for path in paths:
        if path.suffix == '.gz':
            rows = odds.read_jsonl_gz(path)
        else:
            rows = []
            for line in path.read_text(encoding='utf-8').splitlines():
                if line.strip():
                    rows.append(json.loads(line))
        for row in rows:
            keys.add(forecast_identity(row))
    return keys


def load_runtime_state(history: Path, seed_dir: Path, variant: str) -> dict:
    path = state_path(history, variant)
    document = seeds.load_seed(seeds.seed_path(seed_dir, variant))
    if path.exists():
        state = seeds.load_state(path)
        if state.get('seed_version') != document['seed_version']:
            raise RuntimeError(
                f'{variant} runtime state was built from seed {state.get("seed_version")}, '
                f'not the frozen seed {document["seed_version"]}'
            )
        if state.get('variant') != variant:
            raise RuntimeError(f'{path} is not the {variant} state')
        return state
    return seeds.state_from_seed(document)


def build_rows(state: dict, slate: list[dict], games: list[dict], produced_at: datetime,
               *, seed_version: str, comparison_role: str, run_id: str) -> list[dict]:
    """One forecast per slate game. Ratings in `state` must already be current.

    `produced_at` is when this process writes the row. It is not the snapshot
    capture. `run_id` is the string stored on the triggering manifest.
    """
    produced_at = seeds.as_utc(produced_at)
    rows = []
    version = seeds.model_version()
    for item in slate:
        slate_id = str(item.get('game_id') or '')
        listed = odds.parse_time(item.get('scheduled_start_utc'))
        matched, reason = match_slate_game(item, games)
        base = {
            'model_name': state['variant'],
            'run_id': run_id,
            'slate_game_id': slate_id or None,
            'forecast_captured_utc': odds.iso(produced_at),
            'scheduled_start_utc': odds.iso(listed) if listed else None,
            'seed_version': seed_version,
            'model_version': version,
            'comparison_role': comparison_role,
            'auto_promote': False,
        }
        if listed is None:
            base.update({
                'game_id': slate_id or None,
                'minutes_to_start': None,
                'eligible_pregame': False,
                'home_win_prob': None,
                'status': 'missing',
                'home_team': None,
                'away_team': None,
                'neutral': None,
                'missing_reason': 'no scheduled start on the snapshot',
            })
            rows.append(base)
            continue
        minutes = odds.minutes_to_start(listed, produced_at)
        eligible = minutes >= feat.CUTOFF_MINUTES
        if matched is None:
            base.update({
                'game_id': slate_id or None,
                'minutes_to_start': minutes,
                'eligible_pregame': eligible,
                'home_win_prob': None,
                'status': 'missing',
                'home_team': None,
                'away_team': None,
                'neutral': None,
                'missing_reason': reason or 'unmatched',
            })
            rows.append(base)
            continue
        probability = seeds.home_win_probability(
            state, matched['home'], matched['away'], matched['season'], matched.get('neutral'),
        )
        base.update({
            'game_id': matched['game_id'],
            'minutes_to_start': minutes,
            'eligible_pregame': eligible,
            'home_team': matched['home'],
            'away_team': matched['away'],
            'neutral': matched.get('neutral'),
            'home_win_prob': None if probability is None else round(float(probability), 6),
            'status': 'ok' if probability is not None else 'missing',
            'missing_reason': None if probability is not None else 'neutral site flag is missing',
        })
        rows.append(base)
    return rows


def run(history: Path, seed_dir: Path, games_path: Path, *, run_id: str,
        clock: datetime | None = None) -> dict:
    history = Path(history)
    seed_dir = Path(seed_dir)
    # Resolve the triggering snapshot before reading games or writing rows.
    # A newer file on the branch tip is left unused.
    report, manifest = find_triggering_snapshot(history, run_id)
    stamp_run_id = manifest['run_id']
    capture = odds.parse_time(report.get('capture_utc'))
    if capture is None:
        raise RuntimeError(
            f'triggering snapshot {run_id} has no capture_utc. No forecast rows were written.'
        )
    produced_at = seeds.as_utc(clock) if clock is not None else odds.utcnow()
    primary = seeds.load_seed(seeds.seed_path(seed_dir, seeds.PRIMARY_VARIANT))
    frozen = odds.parse_time(primary['seed_frozen_utc'])
    if frozen is None:
        raise RuntimeError('primary seed has no seed_frozen_utc')
    if capture < frozen:
        return {
            'wrote': 0,
            'run_id': stamp_run_id,
            'capture_utc': odds.iso(capture),
            'forecast_captured_utc': odds.iso(produced_at),
            'skipped': (
                f'snapshot {stamp_run_id} at {odds.iso(capture)} is before the seed freeze '
                f'{odds.iso(frozen)}. It was not backfilled.'
            ),
        }
    slate = report.get('slate')
    if not isinstance(slate, list):
        raise RuntimeError(
            f'triggering snapshot {stamp_run_id} slate is not a list. No forecast rows were written.'
        )
    # The slate is the copy returned by find_triggering_snapshot. Later
    # commits on the branch do not replace it.
    games = feat.load_games(Path(games_path))

    keys = existing_forecast_keys(history)
    new_rows = []
    summaries = []
    for variant in seeds.ALL_VARIANTS:
        document = seeds.load_seed(seeds.seed_path(seed_dir, variant))
        state = load_runtime_state(history, seed_dir, variant)
        previous = odds.parse_time(state.get('updated_through_utc'))
        if previous is not None and capture < previous:
            raise RuntimeError(
                f'{variant} ratings were already advanced through {state.get("updated_through_utc")}, '
                'which is after this snapshot'
            )
        updated = seeds.advance(state, games, capture)
        updated['seed_version'] = document['seed_version']
        updated['updated_through_utc'] = odds.iso(capture)
        updated['auto_promote'] = False
        rows = build_rows(
            updated, slate, games, produced_at,
            seed_version=document['seed_version'],
            comparison_role=document['comparison_role'],
            run_id=stamp_run_id,
        )
        fresh = []
        for row in rows:
            key = forecast_identity(row)
            if key in keys:
                continue
            fresh.append(row)
            keys.add(key)
        new_rows.extend(fresh)
        seeds.save_state(state_path(history, variant), updated)
        summaries.append({
            'variant': variant,
            'role': document['comparison_role'],
            'rows': len(fresh),
            'included': len(updated['included_game_ids']),
        })

    if new_rows:
        # Same day split as the quote files and the live Elo rows: Eastern date of the tip.
        by_day = defaultdict(list)
        for row in new_rows:
            listed = odds.parse_time(row.get('scheduled_start_utc'))
            stamp = listed or produced_at
            by_day[stamp.astimezone(feat.EASTERN).date().isoformat()].append(row)
        for day, day_rows in by_day.items():
            odds.append_jsonl_gz(forecast_dir(history) / f'{day}.jsonl.gz', day_rows)
    return {
        'wrote': len(new_rows),
        'run_id': stamp_run_id,
        'capture_utc': odds.iso(capture),
        'forecast_captured_utc': odds.iso(produced_at),
        'variants': summaries,
        'skipped': None,
    }


def parse_args(argv):
    parser = argparse.ArgumentParser(
        description='Append prospective new-Elo forecasts for one triggering collector snapshot.',
    )
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--seed-dir', type=Path, default=None)
    parser.add_argument('--games', type=Path, default=None)
    parser.add_argument('--run-id', default=None,
                        help='Exact run_id string from the triggering snapshot manifest.')
    parser.add_argument('--workflow-run-id', default=None,
                        help='github.event.workflow_run.id of the triggering collector run.')
    parser.add_argument('--workflow-run-attempt', default=None,
                        help='github.event.workflow_run.run_attempt of that collector run.')
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    root = seeds.repo_root()
    seed_dir = args.seed_dir or (root / 'data' / 'nba' / 'seeds')
    games_path = args.games or (root / 'data' / 'nba' / 'games.csv')
    try:
        lookup = resolve_triggering_run_id(
            workflow_run_id=args.workflow_run_id,
            workflow_run_attempt=args.workflow_run_attempt,
            run_id=args.run_id,
        )
        summary = run(args.history_dir, seed_dir, games_path, run_id=lookup)
    except Exception as exc:
        print(f'New-Elo forecasts were not written: {exc}')
        return 1
    print(seeds.PRIMARY_BASELINE_STATEMENT)
    if summary.get('skipped'):
        print(summary['skipped'])
        return 0
    print(
        f"Snapshot {summary['run_id']} captured {summary['capture_utc']}: "
        f"wrote {summary['wrote']} forecast rows at {summary['forecast_captured_utc']}."
    )
    for item in summary['variants']:
        label = 'primary baseline' if item['role'] == 'primary_baseline' else 'check'
        print(f"  {item['variant']} ({label}): {item['rows']} new rows, {item['included']} games in its included set")
    return 0


if __name__ == '__main__':
    sys.exit(main())
