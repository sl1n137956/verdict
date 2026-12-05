#!/usr/bin/env python3
"""Freeze the three Elo seeds and the initial logistic and boosting models.

Run this once, before any verified game is scored. It refuses to overwrite a
seed or a model that is already on disk.

The 24-hour seed is the primary baseline. The 6-hour seed and the 1500
control are checks and stay checks.

Usage:
    python scripts/freeze_nba_seeds.py
"""

from __future__ import annotations

import sys
from datetime import timedelta
from pathlib import Path

import pandas as pd

import nba_models as models
import nba_seed_elo as seeds


def freeze(root: Path | None = None, frozen_utc=None) -> dict:
    root = Path(root) if root is not None else seeds.repo_root()
    games_path = root / 'data' / 'nba' / 'games.csv'
    feature_path = root / 'data' / 'nba' / 'historical_research' / 'lag_24h' / 'nba_features.csv'
    seed_dir = root / 'data' / 'nba' / 'seeds'
    model_dir = root / 'data' / 'nba' / 'models'
    destinations = [seeds.seed_path(seed_dir, variant) for variant in seeds.ALL_VARIANTS]
    destinations += [
        model_dir / 'manifest.json',
        model_dir / 'logistic.json',
        model_dir / 'boosting.pkl',
    ]
    existing = [path for path in destinations if path.exists()]
    if existing:
        joined = ', '.join(str(path.relative_to(root)) for path in existing)
        raise seeds.SeedFrozenError(f'already frozen, leaving these files untouched: {joined}')
    if not games_path.exists():
        raise RuntimeError(f'missing schedule cache: {games_path}')
    if not feature_path.exists():
        raise RuntimeError(f'missing 24-hour feature file: {feature_path}')

    frozen_utc = seeds.as_utc(frozen_utc or seeds.odds.utcnow())
    games = seeds.feat.load_games(games_path)
    if not games:
        raise RuntimeError('schedule cache has no games')
    git_sha = seeds.git_head_sha(root)
    schedule_hash = seeds.file_sha256(games_path)
    states = seeds.freeze_states(games, frozen_utc)
    documents = {
        variant: seeds.build_seed_document(
            state,
            frozen_utc=frozen_utc,
            git_sha=git_sha,
            schedule_hash=schedule_hash,
            schedule_games=len(games),
        )
        for variant, state in states.items()
    }
    for document in documents.values():
        states[document['variant']]['seed_version'] = document['seed_version']

    features = pd.read_csv(feature_path, dtype={'game_id': str, 'home_team': str, 'away_team': str})
    # The assumed 24-hour clock has to have released the result before the freeze.
    training = models.labeled_schedule(
        features, games, lag=24, start_before=frozen_utc - timedelta(hours=24),
    )
    if training['starts_at'].max() >= frozen_utc:
        raise RuntimeError('training included a game that tipped at or after the freeze')
    logistic, boosting, boosting_params = models.fit_pair(training)

    seed_dir.mkdir(parents=True, exist_ok=True)
    for variant, document in documents.items():
        seeds.write_seed(seeds.seed_path(seed_dir, variant), document)
    manifest = models.write_frozen_models(
        model_dir,
        logistic,
        boosting,
        boosting_params,
        training,
        frozen_utc=frozen_utc,
        seed_version=documents[seeds.PRIMARY_VARIANT]['seed_version'],
        git_sha=git_sha,
        schedule_hash=schedule_hash,
    )
    return {
        'frozen_utc': documents[seeds.PRIMARY_VARIANT]['seed_frozen_utc'],
        'seeds': {variant: documents[variant]['seed_version'] for variant in seeds.ALL_VARIANTS},
        'included': {variant: documents[variant]['counts']['included_games'] for variant in seeds.ALL_VARIANTS},
        'model_version': manifest['model_version'],
        'training_games': manifest['training_games'],
    }


def main(argv=None) -> int:
    try:
        summary = freeze()
    except (seeds.SeedFrozenError, models.ModelFrozenError) as exc:
        print(exc)
        return 2
    print('Froze NBA Elo seeds and the initial models.')
    print(seeds.PRIMARY_BASELINE_STATEMENT)
    print(f"Freeze time: {summary['frozen_utc']}")
    for variant in seeds.ALL_VARIANTS:
        role = 'primary baseline' if variant == seeds.PRIMARY_VARIANT else 'check'
        print(f"  {variant} ({role}): {summary['seeds'][variant]}")
        print(f"    games included in this seed only: {summary['included'][variant]}")
    print(f"Frozen model version: {summary['model_version']}")
    print(f"Training games (assumed 24-hour lag, before the freeze): {summary['training_games']}")
    print('The 24-hour and 6-hour seeds used assumed timing. They are not verified results.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
