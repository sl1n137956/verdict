#!/usr/bin/env python3
"""Compare NBA moneyline models.

Verified mode scores games that tipped after the seed was frozen. It uses the
last saved snapshot that was still at least 60 minutes before tip.

The research baseline is the frozen 24-hour seed. The 6-hour seed and the
1500 control are checks. A better score does not promote a check. Logistic
regression is the only challenger in this round. The boosted tree is saved
and is not scored.

verdict_live_elo_pick_engine is the saved forecast used as the live baseline
for betting decisions. verdict_live_elo_page is a separate benchmark, the
forecast users see. Neither probability is recomputed.

Historical mode (--mode historical --lag 6 or --lag 24) is exploratory. It
compares the Elo on that assumed-lag file with logistic regression. It does
not use live Elo, and it does not establish a winner.

Usage:
    python scripts/compare_nba_models.py
    python scripts/compare_nba_models.py --mode historical --lag 24
    python scripts/compare_nba_models.py --forecasts /path/to/odds-history
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

import build_nba_features as feat
import collect_odds as odds
import nba_models as models
import nba_seed_elo as seeds


PROB_CLIP = 1e-6
# Saved pick-engine probability. This is the live baseline for betting decisions.
LIVE_MODEL_DEFAULT = 'verdict_live_elo_pick_engine'
# Saved page probability. A separate benchmark, not the betting baseline.
PAGE_MODEL = 'verdict_live_elo_page'
EXPLORATORY_BANNER = (
    'EXPLORATORY historical research. timing_basis is assumed_lag. '
    'This is not the verified readiness test, and live Elo is not included. '
    'The frozen 24-hour seed stays the research baseline for verified games.'
)
NO_WINNER_SENTENCE = (
    'This historical run does not establish a winner between logistic regression and Elo.'
)
BOOSTING_DROPPED = (
    'A shallow boosted tree was fit on the same assumed-timing rows and saved. '
    'It is not in this round\'s comparison.'
)


def log_loss(labels, probabilities) -> float | None:
    labels = np.asarray(labels, dtype=float)
    probabilities = np.asarray(probabilities, dtype=float)
    if len(labels) == 0 or not np.isfinite(probabilities).all():
        return None
    clipped = np.clip(probabilities, PROB_CLIP, 1.0 - PROB_CLIP)
    return float(np.mean(-(labels * np.log(clipped) + (1.0 - labels) * np.log(1.0 - clipped))))


def brier(labels, probabilities) -> float | None:
    labels = np.asarray(labels, dtype=float)
    probabilities = np.asarray(probabilities, dtype=float)
    if len(labels) == 0 or not np.isfinite(probabilities).all():
        return None
    return float(np.mean((probabilities - labels) ** 2))


def month_key(game: dict) -> str:
    local = game.get('local_date')
    if local is not None:
        return f'{local.year:04d}-{local.month:02d}'
    start = seeds.as_utc(game['starts_at'])
    return f'{start.year:04d}-{start.month:02d}'


def week_key(game: dict) -> str:
    start = seeds.as_utc(game['starts_at']).date()
    year, week, _day = start.isocalendar()
    return f'{year}-W{week:02d}'


def decisive_finals(games: list[dict]) -> list[dict]:
    kept = []
    for game in games:
        home_score = game.get('home_score')
        away_score = game.get('away_score')
        if home_score is None or away_score is None or home_score == away_score:
            continue
        if game.get('starts_at') is None:
            continue
        kept.append(game)
    return kept


def after_freeze(games: list[dict], frozen_utc: datetime) -> tuple[list[dict], int]:
    """Games that tipped after the freeze, and how many finals were earlier."""
    frozen = seeds.as_utc(frozen_utc)
    later = []
    earlier = 0
    for game in decisive_finals(games):
        if seeds.as_utc(game['starts_at']) > frozen:
            later.append(game)
        else:
            earlier += 1
    return later, earlier


def last_eligible_features(frame: pd.DataFrame, min_minutes: float = 60) -> pd.DataFrame:
    """Latest feature row whose cutoff is still at least `min_minutes` before tip."""
    models.assert_verified_scoring_frame(frame)
    if frame is None or len(frame) == 0:
        return frame.iloc[0:0].copy()
    best = {}
    for index, row in frame.iterrows():
        start = odds.parse_time(row.get('starts_at_utc'))
        cutoff = odds.parse_time(row.get('cutoff_at_utc'))
        if start is None or cutoff is None:
            continue
        minutes = (start - cutoff).total_seconds() / 60.0
        if minutes + 1e-9 < min_minutes:
            continue
        game_id = str(row['game_id'])
        current = best.get(game_id)
        if current is None or cutoff > current[0]:
            best[game_id] = (cutoff, index)
    if not best:
        return frame.iloc[0:0].copy()
    order = [index for _cutoff, index in best.values()]
    return frame.loc[order].reset_index(drop=True)


def _saved_probability(row: dict) -> float | None:
    """Read the stored probability. No Elo formula is applied here."""
    if str(row.get('status') or '').lower() not in ('', 'ok'):
        if str(row.get('status') or '').lower() != 'ok':
            return None
    try:
        minutes = float(row.get('minutes_to_start'))
    except (TypeError, ValueError):
        return None
    if minutes < feat.CUTOFF_MINUTES:
        return None
    try:
        probability = float(row.get('home_win_prob'))
    except (TypeError, ValueError):
        return None
    if not np.isfinite(probability):
        return None
    return probability


def _row_matches_game(row: dict, game: dict) -> bool:
    game_id = str(row.get('game_id') or '')
    slate_id = str(row.get('slate_game_id') or '')
    if game_id and game_id == str(game['game_id']):
        return True
    if slate_id and slate_id == str(game['game_id']):
        return True
    start = odds.parse_time(row.get('scheduled_start_utc'))
    home = odds.resolve_team(row.get('home_team') or row.get('home'))
    away = odds.resolve_team(row.get('away_team') or row.get('away'))
    if start is None or home in (None, 'ambiguous') or away in (None, 'ambiguous'):
        return False
    if {home, away} != {game['home'], game['away']}:
        return False
    return abs((start - seeds.as_utc(game['starts_at'])).total_seconds()) <= 6 * 3600


def last_saved_forecasts(rows: list[dict], games: list[dict], model_names: set[str]) -> dict[str, dict]:
    """game_id -> {capture, probability} for the last eligible saved forecast.

    A row that matches more than one game is dropped. Nothing is recomputed.
    """
    names = {str(name) for name in model_names}
    chosen = {}
    for row in rows:
        if str(row.get('model_name') or '') not in names:
            continue
        probability = _saved_probability(row)
        capture = odds.parse_time(row.get('forecast_captured_utc'))
        if probability is None or capture is None:
            continue
        hits = [game for game in games if _row_matches_game(row, game)]
        if len(hits) != 1:
            continue
        game_id = hits[0]['game_id']
        current = chosen.get(game_id)
        if current is None or capture > current['capture']:
            chosen[game_id] = {'capture': capture, 'probability': probability}
    return chosen


def _metric_row(name: str, role: str, labels, probabilities) -> dict:
    labels = np.asarray(labels, dtype=float)
    probabilities = np.asarray(probabilities, dtype=float)
    return {
        'model': name,
        'role': role,
        'games': int(len(labels)),
        'log_loss': log_loss(labels, probabilities),
        'brier': brier(labels, probabilities),
    }


def _by_month(games: list[dict], probabilities: dict[str, float]) -> list[dict]:
    buckets = {}
    for game in games:
        probability = probabilities.get(game['game_id'])
        if probability is None:
            continue
        label = 1 if game['home_score'] > game['away_score'] else 0
        buckets.setdefault(month_key(game), []).append((label, probability))
    rows = []
    for month in sorted(buckets):
        labels, probs = zip(*buckets[month])
        rows.append({
            'month': month,
            'games': len(labels),
            'log_loss': log_loss(labels, probs),
            'brier': brier(labels, probs),
        })
    return rows


def block_bootstrap(games: list[dict], boosting: dict[str, float], logistic: dict[str, float],
                    draws: int = 2000, seed: int = 0) -> dict:
    """95% range for boosting log loss minus logistic log loss, resampling weeks."""
    paired = []
    for game in games:
        game_id = game['game_id']
        if game_id not in boosting or game_id not in logistic:
            continue
        label = 1 if game['home_score'] > game['away_score'] else 0
        paired.append((week_key(game), label, boosting[game_id], logistic[game_id]))
    if not paired:
        return {'status': 'no_games', 'weeks': 0, 'games': 0, 'point': None}
    weeks = np.array([item[0] for item in paired])
    labels = np.array([item[1] for item in paired], dtype=float)
    boost = np.array([item[2] for item in paired], dtype=float)
    logit = np.array([item[3] for item in paired], dtype=float)
    point = log_loss(labels, boost) - log_loss(labels, logit)
    unique = list(dict.fromkeys(weeks.tolist()))
    if len(set(unique)) < 2:
        return {
            'status': 'not_enough_weeks',
            'weeks': len(set(unique)),
            'games': len(paired),
            'point': point,
            'low': None,
            'high': None,
        }
    groups = {week: np.flatnonzero(weeks == week) for week in set(unique)}
    week_list = list(groups)
    rng = np.random.default_rng(seed)
    samples = np.empty(draws)
    for draw in range(draws):
        chosen = rng.choice(week_list, size=len(week_list), replace=True)
        index = np.concatenate([groups[week] for week in chosen])
        samples[draw] = log_loss(labels[index], boost[index]) - log_loss(labels[index], logit[index])
    low, high = np.quantile(samples, [0.025, 0.975])
    return {
        'status': 'ok',
        'weeks': len(week_list),
        'games': len(paired),
        'draws': draws,
        'point': point,
        'low': float(low),
        'high': float(high),
    }


def _probs_from_features(frame: pd.DataFrame, logistic, boosting) -> tuple[dict, dict, dict]:
    if len(frame) == 0:
        return {}, {}, {}
    elo_probs = {}
    for row in frame.itertuples(index=False):
        probability = seeds.probability_from_elos(row.home_elo, row.away_elo, int(row.neutral) if pd.notna(row.neutral) else None)
        if probability is not None:
            elo_probs[str(row.game_id)] = probability
    logistic_probs = {
        str(game_id): float(probability)
        for game_id, probability in zip(frame['game_id'], models.logistic_probabilities(logistic, frame))
        if np.isfinite(probability)
    }
    tree_probs = {
        str(game_id): float(probability)
        for game_id, probability in zip(frame['game_id'], models.boosting_probabilities(boosting, frame))
        if np.isfinite(probability)
    }
    return elo_probs, logistic_probs, tree_probs


def verified_report(games: list[dict], features: pd.DataFrame, forecasts: list[dict],
                    logistic: dict, boosting, *, frozen_utc: datetime,
                    live_model_names: set[str]) -> dict:
    """Score verified games after the freeze. Live Elo comes only from `forecasts`."""
    models.assert_verified_scoring_frame(features)
    later, earlier = after_freeze(games, frozen_utc)
    feature_rows = last_eligible_features(features)
    feature_ids = set(feature_rows['game_id'].astype(str)) if len(feature_rows) else set()
    _elo_on_row, logistic_probs, _tree_probs = _probs_from_features(feature_rows, logistic, boosting)
    # The Elo on the verified feature row is not the frozen seed. Do not score it.
    saved = {
        variant: last_saved_forecasts(forecasts, later, {variant})
        for variant in seeds.ALL_VARIANTS
    }
    live = last_saved_forecasts(forecasts, later, set(live_model_names))
    seed_probs = {
        variant: {game_id: item['probability'] for game_id, item in rows.items()}
        for variant, rows in saved.items()
    }
    live_probs = {game_id: item['probability'] for game_id, item in live.items()}

    def in_primary(game) -> bool:
        game_id = game['game_id']
        return game_id in seed_probs[seeds.PRIMARY_VARIANT] and game_id in logistic_probs

    common = [game for game in later if in_primary(game)]
    pick_games = [game for game in common if game['game_id'] in live_probs]
    page = last_saved_forecasts(forecasts, later, {PAGE_MODEL})
    page_probs = {game_id: item['probability'] for game_id, item in page.items()}
    page_games = [game for game in later if game['game_id'] in page_probs]
    live_label = next(iter(live_model_names)) if len(live_model_names) == 1 else 'live_elo'

    def pack(name, role, subset, table):
        labels = [1 if game['home_score'] > game['away_score'] else 0 for game in subset if game['game_id'] in table]
        probs = [table[game['game_id']] for game in subset if game['game_id'] in table]
        return _metric_row(name, role, labels, probs)

    primary_tables = {
        seeds.PRIMARY_VARIANT: ('primary_baseline', seed_probs[seeds.PRIMARY_VARIANT]),
        'logistic': ('challenger', logistic_probs),
        'new_elo_seed6': ('check', seed_probs['new_elo_seed6']),
        'new_elo_1500': ('check', seed_probs['new_elo_1500']),
    }
    primary_rows = [pack(name, role, common, table) for name, (role, table) in primary_tables.items()]
    pick_rows = [pack(live_label, 'primary live baseline', pick_games, live_probs)]
    page_rows = [pack(PAGE_MODEL, 'forecast users see', page_games, page_probs)]
    reserved = set(seeds.ALL_VARIANTS) | set(live_model_names) | {PAGE_MODEL}
    other_names = sorted({
        str(row.get('model_name') or '')
        for row in forecasts
        if str(row.get('model_name') or '') and str(row.get('model_name')) not in reserved
    })
    return {
        'mode': 'verified',
        'exploratory': False,
        'baseline_statement': seeds.PRIMARY_BASELINE_STATEMENT,
        'primary_baseline': seeds.PRIMARY_VARIANT,
        'live_baseline': live_label,
        'page_benchmark': PAGE_MODEL,
        'challenger': 'logistic',
        'boosting_in_comparison': False,
        'checks': list(seeds.CHECK_VARIANTS),
        'auto_promoted': False,
        'seed_frozen_utc': odds.iso(seeds.as_utc(frozen_utc)),
        'finals_after_freeze': len(later),
        'finals_before_freeze_not_scored': earlier,
        'games_with_feature_row': len(feature_ids & {game['game_id'] for game in later}),
        'n_primary': len(common),
        'n_pick_engine': len(pick_games),
        'n_page': len(page_games),
        'seed24_never_applied': list(seeds.SEED24_NEVER_APPLIED),
        'live_model_names': sorted(live_model_names),
        'ignored_forecast_names': other_names,
        'primary': primary_rows,
        'pick_engine': pick_rows,
        'page': page_rows,
        'by_month': {
            'primary_baseline': _by_month(common, seed_probs[seeds.PRIMARY_VARIANT]),
            'logistic': _by_month(common, logistic_probs),
        },
        'convergence': _convergence(later, seed_probs),
        'live_elo_recomputed': False,
    }


def _convergence(games: list[dict], seed_probs: dict) -> list[dict]:
    rows = []
    buckets = {}
    for game in games:
        game_id = game['game_id']
        triple = [seed_probs[name].get(game_id) for name in seeds.ALL_VARIANTS]
        if any(value is None for value in triple):
            continue
        buckets.setdefault(month_key(game), []).append(triple)
    for month in sorted(buckets):
        values = np.asarray(buckets[month], dtype=float)
        rows.append({
            'month': month,
            'games': int(len(values)),
            'mean_abs_seed24_minus_seed6': float(np.mean(np.abs(values[:, 0] - values[:, 1]))),
            'mean_abs_seed24_minus_1500': float(np.mean(np.abs(values[:, 0] - values[:, 2]))),
            'mean_abs_seed6_minus_1500': float(np.mean(np.abs(values[:, 1] - values[:, 2]))),
        })
    return rows


def historical_report(frame: pd.DataFrame, games: list[dict], lag: int) -> dict:
    """Exploratory split on one assumed-lag file. Elo and logistic only. No live Elo."""
    labeled = models.labeled_schedule(frame, games, lag=lag)
    train, test = models.exploratory_split(labeled)
    logistic, _boosting, _params = models.fit_pair(train)
    elo_probs, logistic_probs, _tree_probs = _probs_from_features(test, logistic, _boosting)
    test_games = []
    for row in test.itertuples(index=False):
        start = row.starts_at
        if not isinstance(start, datetime):
            start = odds.parse_time(str(start))
        test_games.append({
            'game_id': str(row.game_id),
            'starts_at': start,
            'local_date': None,
            'home_score': 1 if int(row.home_win) == 1 else 0,
            'away_score': 0 if int(row.home_win) == 1 else 1,
        })
    common = [
        game for game in test_games
        if game['game_id'] in elo_probs and game['game_id'] in logistic_probs
    ]

    def pack(name, table):
        labels = [1 if game['home_score'] > game['away_score'] else 0 for game in common]
        probs = [table[game['game_id']] for game in common]
        return _metric_row(name, 'exploratory', labels, probs)

    return {
        'mode': 'historical_research',
        'exploratory': True,
        'banner': EXPLORATORY_BANNER,
        'no_winner': NO_WINNER_SENTENCE,
        'baseline_statement': seeds.PRIMARY_BASELINE_STATEMENT,
        'primary_baseline': seeds.PRIMARY_VARIANT,
        'auto_promoted': False,
        'boosting_in_comparison': False,
        'dataset': feat.HISTORICAL,
        'timing_basis': feat.ASSUMED,
        'assumed_lag_hours': int(lag),
        'inputs_used_assumed_timing': True,
        'train_games': int(len(train)),
        'test_games': int(len(test)),
        'n_primary': len(common),
        'live_elo_included': False,
        'models': [
            pack(f'new_elo_assumed_lag_{int(lag)}h', elo_probs),
            pack('logistic', logistic_probs),
        ],
        'by_month': {
            'new_elo': _by_month(common, elo_probs),
            'logistic': _by_month(common, logistic_probs),
        },
        'seed24_never_applied': list(seeds.SEED24_NEVER_APPLIED),
    }


def _fmt(value) -> str:
    if value is None:
        return 'n/a'
    return f'{value:.4f}'


def _format_metrics(rows: list[dict]) -> list[str]:
    lines = ['model                                role                      games   log loss    brier']
    for row in rows:
        lines.append(
            f"{row['model']:<36} {row['role']:<24} {row['games']:>5}   {_fmt(row['log_loss']):>8}   {_fmt(row['brier']):>8}"
        )
    return lines


def seed24_gap_lines() -> list[str]:
    """The two Dec 4 finals that the frozen 24-hour seed can never apply."""
    ids = ', '.join(seeds.SEED24_NEVER_APPLIED)
    return [
        'Two Dec 4, 2026 finals are in the 6-hour seed and not in the frozen 24-hour seed: '
        + ids + '.',
        'espn:nba:401909450 is Philadelphia at Atlanta. espn:nba:401909451 is San Antonio at Dallas.',
        'Both finals were first observed at 3:26 AM PT on Dec 5 '
        '(result_available_utc 2026-12-05T11:26:02Z), before the freeze, but fell outside '
        "the primary seed's 24-hour assumed-availability cutoff. "
        'The 24-hour seed can never apply them. The seed files are unchanged.',
    ]


def _format_bootstrap(result: dict) -> list[str]:
    if result.get('status') == 'no_games':
        return ['Boosting minus logistic: no games to compare.']
    point = _fmt(result.get('point'))
    if result.get('status') == 'not_enough_weeks':
        return [
            f"Boosting minus logistic log loss: {point} on {result['games']} games.",
            f"Only {result['weeks']} week of games, so there is no weekly block range.",
        ]
    return [
        f"Boosting minus logistic log loss: {point} on {result['games']} games in {result['weeks']} weeks.",
        f"Weekly block bootstrap, 95% range: {_fmt(result['low'])} to {_fmt(result['high'])} ({result['draws']} draws).",
        'The range resamples whole weeks. It is a spread, not a promise of an edge.',
    ]


def render_verified(report: dict) -> str:
    lines = [
        'NBA moneyline comparison, verified games',
        '',
        report['baseline_statement'],
        'A check that scores better early is still a check.',
        f"{report['live_baseline']} is the primary live baseline for evaluating betting decisions. "
        'It is the saved forecast. It is not recomputed.',
        f"{PAGE_MODEL} is a separate benchmark, the forecast users see. "
        'It is scored on its own games. It is not recomputed, and it is not the betting baseline.',
        'Logistic regression is the only challenger in this round.',
        BOOSTING_DROPPED,
        '',
        f"Seed frozen at {report['seed_frozen_utc']}.",
        f"Finals before that time, not scored: {report['finals_before_freeze_not_scored']}.",
        f"Finals after that time: {report['finals_after_freeze']}.",
        f"Of those, with a verified feature row at least 60 minutes before tip: {report['games_with_feature_row']}.",
        f"Primary comparison games (24-hour seed and logistic): {report['n_primary']}.",
        f"Of those, with a saved {report['live_baseline']} forecast: {report['n_pick_engine']}.",
        f"Page Elo games, its own subset: {report['n_page']}.",
        'Games without a saved pick-engine forecast stay in the primary count.',
        'Form on a verified game stays blank until an observed final exists.',
        '',
    ]
    lines.extend(seed24_gap_lines())
    lines.append('')
    lines.append('Primary comparison, including the checks:')
    lines.extend(_format_metrics(report['primary']))
    lines.append('')
    lines.append(f"Pick-engine subset ({report['n_pick_engine']} games):")
    if report['n_pick_engine'] == 0:
        lines.append('No saved pick-engine forecast on a primary-comparison game yet.')
    else:
        lines.extend(_format_metrics(report['pick_engine']))
    lines.append('')
    lines.append(f"Page benchmark, forecast users see ({report['n_page']} games):")
    if report['n_page'] == 0:
        lines.append('No saved page forecast on a final after the freeze yet.')
    else:
        lines.extend(_format_metrics(report['page']))
    lines.append('')
    lines.append('By month, on the primary comparison:')
    if not report['by_month']['primary_baseline']:
        lines.append('No primary-comparison games yet, so there is no monthly split.')
    else:
        for label, rows in report['by_month'].items():
            lines.append(f'  {label}:')
            for row in rows:
                lines.append(f"    {row['month']}  games {row['games']}  log loss {_fmt(row['log_loss'])}  brier {_fmt(row['brier'])}")
    lines.append('')
    lines.append('Seed checks over time (mean absolute gap in home-win probability):')
    if not report['convergence']:
        lines.append('The three seeds have no month in common yet.')
    else:
        for row in report['convergence']:
            lines.append(
                f"  {row['month']}  games {row['games']}  "
                f"24h vs 6h {row['mean_abs_seed24_minus_seed6']:.4f}  "
                f"24h vs 1500 {row['mean_abs_seed24_minus_1500']:.4f}  "
                f"6h vs 1500 {row['mean_abs_seed6_minus_1500']:.4f}"
            )
    if report['ignored_forecast_names']:
        lines.append('')
        lines.append('Forecast names left out of this report: ' + ', '.join(report['ignored_forecast_names']))
    lines.append('')
    return '\n'.join(lines)


def render_historical(report: dict) -> str:
    lines = [
        'NBA moneyline comparison, historical research',
        '',
        report['banner'],
        '',
        report['baseline_statement'],
        'This run does not change that baseline.',
        '',
        f"Dataset {report['dataset']}, timing_basis {report['timing_basis']}, assumed lag {report['assumed_lag_hours']} hours.",
        f"Training games (earlier): {report['train_games']}.",
        f"Scored games (later): {report['n_primary']} of {report['test_games']}.",
        'Live Elo is not in this report.',
        report['no_winner'],
        BOOSTING_DROPPED,
        '',
    ]
    lines.extend(seed24_gap_lines())
    lines.append('')
    lines.extend(_format_metrics(report['models']))
    lines.append('')
    lines.append('By month, on the scored games:')
    for label, rows in report['by_month'].items():
        lines.append(f'  {label}:')
        if not rows:
            lines.append('    no games')
            continue
        for row in rows:
            lines.append(f"    {row['month']}  games {row['games']}  log loss {_fmt(row['log_loss'])}  brier {_fmt(row['brier'])}")
    lines.append('')
    lines.append(report['no_winner'])
    lines.append('')
    return '\n'.join(lines)


def load_forecast_rows(path: Path | None) -> list[dict]:
    if path is None:
        return []
    path = Path(path)
    directory = path / 'odds' / 'nba' / 'forecasts'
    if not directory.exists():
        directory = path
    rows = []
    if not directory.exists():
        return rows
    for file_path in sorted(directory.rglob('*')):
        if file_path.suffix == '.csv' or file_path.name.endswith('.csv'):
            frame = pd.read_csv(file_path, dtype=str)
            rows.extend(frame.to_dict(orient='records'))
            continue
        if file_path.name.endswith('.jsonl.gz'):
            rows.extend(odds.read_jsonl_gz(file_path))
            continue
        if file_path.name.endswith('.jsonl'):
            for line in file_path.read_text(encoding='utf-8').splitlines():
                if line.strip():
                    rows.append(json.loads(line))
    return [row for row in rows if isinstance(row, dict)]


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Compare NBA moneyline models.')
    parser.add_argument('--mode', choices=('verified', 'historical'), default='verified')
    parser.add_argument('--lag', type=int, choices=(6, 24), default=24)
    parser.add_argument('--forecasts', type=Path, default=None)
    parser.add_argument('--live-model', action='append', default=None)
    parser.add_argument('--out', type=Path, default=None)
    parser.add_argument('--root', type=Path, default=None)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    root = Path(args.root) if args.root else seeds.repo_root()
    games = feat.load_games(root / 'data' / 'nba' / 'games.csv')
    if args.mode == 'historical':
        path = root / 'data' / 'nba' / 'historical_research' / f'lag_{args.lag}h' / 'nba_features.csv'
        frame = pd.read_csv(path, dtype={'game_id': str, 'home_team': str, 'away_team': str})
        report = historical_report(frame, games, args.lag)
        text = render_historical(report)
    else:
        feature_path = root / 'data' / 'nba' / 'verified_timing' / 'nba_features.csv'
        features = pd.read_csv(feature_path, dtype={'game_id': str, 'home_team': str, 'away_team': str})
        manifest, logistic, boosting = models.load_frozen_models(root / 'data' / 'nba' / 'models')
        frozen = odds.parse_time(manifest['seed_frozen_utc'])
        if frozen is None:
            raise RuntimeError('frozen model manifest has no seed_frozen_utc')
        live_names = set(args.live_model or [LIVE_MODEL_DEFAULT])
        report = verified_report(
            games, features, load_forecast_rows(args.forecasts), logistic, boosting,
            frozen_utc=frozen, live_model_names=live_names,
        )
        text = render_verified(report)
    print(text, end='')
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())
