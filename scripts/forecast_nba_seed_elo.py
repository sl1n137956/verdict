#!/usr/bin/env python3
"""Write prospective new-Elo forecasts after an odds snapshot.

This script does not collect odds and does not edit the collector. It reads
the frozen seeds, applies only finals that have an observed result_available_utc
strictly before the snapshot, and appends one row per seed variant.

A snapshot taken before the seed was frozen is skipped. Filling it in later
would use ratings that already include later games. Re-running the same
snapshot does not apply a final twice and does not append a second row.

Usage:
    python scripts/forecast_nba_seed_elo.py --history-dir /path/to/odds-history
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

import build_nba_features as feat
import collect_odds as odds
import nba_seed_elo as seeds


FORECAST_KEYS = (
    'model_name', 'game_id', 'slate_game_id', 'forecast_captured_utc',
    'scheduled_start_utc', 'minutes_to_start', 'eligible_pregame',
    'seed_version', 'model_version', 'home_win_prob', 'status',
    'home_team', 'away_team', 'neutral', 'comparison_role', 'missing_reason',
)


def forecast_dir(history: Path) -> Path:
    return Path(history) / 'odds' / 'nba' / 'forecasts'


def state_path(history: Path, variant: str) -> Path:
    return forecast_dir(history) / 'state' / f'{variant}.json'


def load_reports(history: Path) -> list[dict]:
    directory = Path(history) / 'odds' / 'nba' / 'reports'
    reports = []
    if not directory.exists():
        return reports
    for path in sorted(directory.glob('*.json')):
        try:
            document = json.loads(path.read_text(encoding='utf-8'))
        except json.JSONDecodeError:
            continue
        if isinstance(document, dict):
            document['_path'] = str(path)
            reports.append(document)
    return reports


def latest_report(reports: list[dict]) -> dict | None:
    stamped = []
    for report in reports:
        capture = odds.parse_time(report.get('capture_utc'))
        if capture is None:
            continue
        stamped.append((capture, report))
    if not stamped:
        return None
    stamped.sort(key=lambda item: item[0])
    return stamped[-1][1]


def match_slate_game(row: dict, games: list[dict]):
    by_id = {game['game_id']: game for game in games}
    by_pair = defaultdict(list)
    for game in games:
        by_pair[(game['home'], game['away'])].append(game)
    return feat._match_quote(row, by_id, by_pair)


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
            keys.add((
                str(row.get('model_name') or ''),
                str(row.get('game_id') or ''),
                str(row.get('forecast_captured_utc') or ''),
            ))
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


def build_rows(state: dict, slate: list[dict], games: list[dict], capture: datetime,
               *, seed_version: str, comparison_role: str) -> list[dict]:
    """One forecast per slate game. Ratings in `state` must already be current."""
    capture = seeds.as_utc(capture)
    rows = []
    version = seeds.model_version()
    for item in slate:
        slate_id = str(item.get('game_id') or '')
        listed = odds.parse_time(item.get('scheduled_start_utc'))
        matched, reason = match_slate_game(item, games)
        base = {
            'model_name': state['variant'],
            'slate_game_id': slate_id or None,
            'forecast_captured_utc': odds.iso(capture),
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
        minutes = odds.minutes_to_start(listed, capture)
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


def run(history: Path, seed_dir: Path, games_path: Path) -> dict:
    history = Path(history)
    seed_dir = Path(seed_dir)
    games = feat.load_games(Path(games_path))
    report = latest_report(load_reports(history))
    if report is None:
        return {'wrote': 0, 'skipped': 'no collector snapshot with a capture_utc'}
    capture = odds.parse_time(report.get('capture_utc'))
    if capture is None:
        raise RuntimeError('the latest snapshot has no capture_utc')
    primary = seeds.load_seed(seeds.seed_path(seed_dir, seeds.PRIMARY_VARIANT))
    frozen = odds.parse_time(primary['seed_frozen_utc'])
    if frozen is None:
        raise RuntimeError('primary seed has no seed_frozen_utc')
    if capture < frozen:
        return {
            'wrote': 0,
            'skipped': (
                f'snapshot {odds.iso(capture)} is before the seed freeze {odds.iso(frozen)}. '
                'It was not backfilled.'
            ),
        }
    slate = report.get('slate') or []
    if not isinstance(slate, list):
        raise RuntimeError('snapshot slate is not a list')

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
            updated, slate, games, capture,
            seed_version=document['seed_version'],
            comparison_role=document['comparison_role'],
        )
        fresh = []
        for row in rows:
            key = (row['model_name'], str(row.get('game_id') or ''), row['forecast_captured_utc'])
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
            stamp = listed or capture
            by_day[stamp.astimezone(feat.EASTERN).date().isoformat()].append(row)
        for day, day_rows in by_day.items():
            odds.append_jsonl_gz(forecast_dir(history) / f'{day}.jsonl.gz', day_rows)
    return {
        'wrote': len(new_rows),
        'capture_utc': odds.iso(capture),
        'variants': summaries,
        'skipped': None,
    }


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Append prospective new-Elo forecasts for the latest odds snapshot.')
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--seed-dir', type=Path, default=None)
    parser.add_argument('--games', type=Path, default=None)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    root = seeds.repo_root()
    seed_dir = args.seed_dir or (root / 'data' / 'nba' / 'seeds')
    games_path = args.games or (root / 'data' / 'nba' / 'games.csv')
    try:
        summary = run(args.history_dir, seed_dir, games_path)
    except Exception as exc:
        print(f'New-Elo forecasts were not written: {exc}')
        return 1
    print(seeds.PRIMARY_BASELINE_STATEMENT)
    if summary.get('skipped'):
        print(summary['skipped'])
        return 0
    print(f"Snapshot {summary['capture_utc']}: wrote {summary['wrote']} forecast rows.")
    for item in summary['variants']:
        label = 'primary baseline' if item['role'] == 'primary_baseline' else 'check'
        print(f"  {item['variant']} ({label}): {item['rows']} new rows, {item['included']} games in its included set")
    return 0


if __name__ == '__main__':
    sys.exit(main())
