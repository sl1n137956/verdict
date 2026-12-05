#!/usr/bin/env python3
"""Logistic regression and a shallow boosted tree for NBA moneyline research.

The frozen pair is trained on historical_research rows labeled assumed_lag,
and only on games that tipped before the seed was frozen. Readiness is scored
later, on verified_timing games only. Travel is not a feature.

Python 3.11+. scikit-learn is pinned in scripts/requirements-features.txt.
"""

from __future__ import annotations

import json
import pickle
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
import sklearn
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression

import build_nba_features as feat
import collect_odds as odds
import nba_seed_elo as seeds


# Pregame columns from the feature file. Travel is omitted on purpose.
FEATURES = [
    'elo_diff',
    'neutral',
    'home_form', 'away_form', 'form_diff',
    'home_form_games', 'away_form_games',
    'home_sos', 'away_sos', 'sos_diff',
    'home_sos_games', 'away_sos_games',
    'home_rest_days', 'away_rest_days', 'rest_diff',
    'home_rest_games', 'away_rest_games',
    'home_b2b', 'away_b2b', 'b2b_diff',
]
# Blank until an observed (or, in training, assumed) result is allowed in.
# A blank is not filled with zero.
NULLABLE = [
    'home_form', 'away_form', 'form_diff',
    'home_sos', 'away_sos', 'sos_diff',
    'home_rest_days', 'away_rest_days', 'rest_diff',
    'home_b2b', 'away_b2b', 'b2b_diff',
]
REQUIRED = [name for name in FEATURES if name not in NULLABLE]

BOOSTING_PARAMS = {
    'max_depth': 3,
    'max_iter': 200,
    'learning_rate': 0.05,
    'min_samples_leaf': 20,
    'l2_regularization': 1.0,
    'random_state': 0,
    'early_stopping': False,
}
LOGISTIC_PARAMS = {'C': 1.0, 'solver': 'lbfgs', 'max_iter': 1000}

TRAINING_LABEL = (
    'Trained on historical_research. timing_basis is assumed_lag, 24 hours. '
    'A game is in the fit only when its listed tip plus 24 hours is strictly '
    'before the freeze, so the assumed clock had already released the result. '
    'This fit is not a verified result. Judge readiness only on verified '
    'games that tipped after the seed was frozen. Recent form on those games '
    'uses observed results only and stays missing until those results exist.'
)


class ModelFrozenError(FileExistsError):
    """Raised when a frozen model would be overwritten."""


def _numbers(frame: pd.DataFrame, column: str) -> np.ndarray:
    if column not in frame.columns:
        return np.full(len(frame), np.nan)
    return pd.to_numeric(frame[column], errors='coerce').to_numpy(dtype=float)


def assert_assumed_training_frame(frame: pd.DataFrame, lag: int) -> None:
    if frame is None or len(frame) == 0:
        raise RuntimeError('training frame is empty')
    feat.require_single_dataset(frame)
    dataset = str(frame['dataset'].iloc[0])
    basis = str(frame['timing_basis'].iloc[0])
    if dataset != feat.HISTORICAL or basis != feat.ASSUMED:
        raise RuntimeError(
            'logistic and boosting train only on historical_research rows '
            f'labeled assumed_lag, found {dataset} / {basis}'
        )
    lags = {int(value) for value in frame['assumed_lag_hours'].dropna().unique()}
    if lags != {int(lag)}:
        raise RuntimeError(f'training rows must share assumed lag {lag}, found {lags}')


def assert_verified_scoring_frame(frame: pd.DataFrame) -> None:
    if frame is None or len(frame) == 0:
        return
    feat.require_single_dataset(frame)
    dataset = str(frame['dataset'].iloc[0])
    basis = str(frame['timing_basis'].iloc[0])
    if dataset != feat.VERIFIED or basis != feat.OBSERVED:
        raise RuntimeError(
            'readiness is scored on verified_timing rows with timing_basis '
            f'observed, found {dataset} / {basis}'
        )
    if frame['assumed_lag_hours'].notna().any():
        raise RuntimeError('verified scoring rows must not carry an assumed lag')


def labeled_schedule(frame: pd.DataFrame, games: list[dict], *, lag: int,
                     start_before: datetime | None = None,
                     start_on_or_after: datetime | None = None) -> pd.DataFrame:
    """One schedule row per game, with a home-win label from the final score.

    Games that start at or after start_before are left out. Ties are left out.
    Scores are the label only. They are not copied into the feature columns.
    """
    assert_assumed_training_frame(frame, lag)
    schedule = frame[frame['row_kind'].astype(str) == 'schedule'].copy()
    if schedule['game_id'].duplicated().any():
        raise RuntimeError('schedule rows repeat a game id')
    by_id = {str(game['game_id']): game for game in games}
    schedule['game_id'] = schedule['game_id'].astype(str)
    schedule['starts_at'] = schedule['starts_at_utc'].map(odds.parse_time)
    schedule = schedule[schedule['starts_at'].map(lambda value: value is not None)]
    limit = None if start_before is None else seeds.as_utc(start_before)
    floor = None if start_on_or_after is None else seeds.as_utc(start_on_or_after)
    if limit is not None:
        schedule = schedule[schedule['starts_at'].map(lambda value: value < limit)]
    if floor is not None:
        schedule = schedule[schedule['starts_at'].map(lambda value: value >= floor)]
    elo = pd.to_numeric(schedule['elo_diff'], errors='coerce').to_numpy(dtype=float)
    neutral = pd.to_numeric(schedule['neutral'], errors='coerce').to_numpy(dtype=float)
    keep = []
    labels = []
    for position, game_id in enumerate(schedule['game_id'].tolist()):
        if not np.isfinite(elo[position]) or not np.isfinite(neutral[position]):
            continue
        if int(neutral[position]) not in (0, 1):
            continue
        game = by_id.get(game_id)
        if game is None:
            continue
        home_score = game.get('home_score')
        away_score = game.get('away_score')
        if home_score is None or away_score is None or home_score == away_score:
            continue
        keep.append(schedule.index[position])
        labels.append(1 if home_score > away_score else 0)
    out = schedule.loc[keep].copy()
    out['home_win'] = labels
    return out.sort_values(['starts_at', 'game_id']).reset_index(drop=True)


def _design(frame: pd.DataFrame, medians: dict | None = None,
            means: dict | None = None, scales: dict | None = None):
    """Scaled logistic matrix. Nullable inputs keep a missing flag.

    Medians, means, and scales come from the training rows. At score time the
    training median fills a blank so the linear model can run, and the missing
    flag tells it the value was not observed. The fill is not a real form.
    """
    fit = medians is None
    medians = {} if medians is None else dict(medians)
    columns = []
    names = []
    usable = np.ones(len(frame), dtype=bool)
    raw = {}
    missing = {}
    for name in FEATURES:
        values = _numbers(frame, name)
        if name in NULLABLE:
            blank = ~np.isfinite(values)
            missing[name] = blank
            if fit:
                finite = values[np.isfinite(values)]
                medians[name] = float(np.median(finite)) if len(finite) else 0.0
            filled = values.copy()
            filled[blank] = medians[name]
            raw[name] = filled
        else:
            usable &= np.isfinite(values)
            raw[name] = values
    if fit:
        means = {}
        scales = {}
    else:
        means = dict(means)
        scales = dict(scales)
    ordered = list(FEATURES) + [f'{name}_missing' for name in NULLABLE]
    pieces = []
    for name in ordered:
        if name.endswith('_missing') and name[: -len('_missing')] in NULLABLE:
            source = name[: -len('_missing')]
            column = missing[source].astype(float)
        else:
            column = raw[name]
        if fit:
            mean = float(np.mean(column[usable])) if usable.any() else 0.0
            scale = float(np.std(column[usable])) if usable.any() else 1.0
            if not np.isfinite(scale) or scale < 1e-12:
                scale = 1.0
            means[name] = mean
            scales[name] = scale
        else:
            mean = means[name]
            scale = scales[name]
        pieces.append((column - mean) / scale)
        names.append(name)
    matrix = np.column_stack(pieces) if pieces else np.zeros((len(frame), 0))
    return matrix, usable, medians, means, scales, names


def _boosting_matrix(frame: pd.DataFrame):
    columns = [_numbers(frame, name) for name in FEATURES]
    matrix = np.column_stack(columns)
    required = np.column_stack([_numbers(frame, name) for name in REQUIRED])
    usable = np.isfinite(required).all(axis=1)
    neutral = _numbers(frame, 'neutral')
    usable &= np.isfinite(neutral) & ((neutral == 0) | (neutral == 1))
    return matrix, usable


def _varying_columns(matrix: np.ndarray, usable: np.ndarray) -> list[int]:
    """Columns with at least two different observed values.

    A constant column is left out. HistGradientBoosting cannot bin a column
    that never changes, and a constant is not a signal.
    """
    kept = []
    for index in range(matrix.shape[1]):
        finite = matrix[usable, index]
        finite = finite[np.isfinite(finite)]
        if len(np.unique(finite)) >= 2:
            kept.append(index)
    return kept


def fit_pair(frame: pd.DataFrame, *, min_samples_leaf: int = 20, max_iter: int = 200):
    """Fit logistic regression and a shallow boosted tree. Does not write a file."""
    if len(frame) < 30:
        raise RuntimeError(f'need at least 30 labeled games to fit, found {len(frame)}')
    labels = frame['home_win'].to_numpy(dtype=int)
    if len(set(labels.tolist())) < 2:
        raise RuntimeError('training labels are all the same result')
    matrix, usable, medians, means, scales, names = _design(frame)
    if usable.sum() < 30:
        raise RuntimeError('too few rows with elo and a neutral flag')
    logistic = LogisticRegression(**LOGISTIC_PARAMS)
    logistic.fit(matrix[usable], labels[usable])
    coefficients = [float(value) for value in logistic.coef_.ravel()]
    intercept = float(logistic.intercept_[0])
    logistic_payload = {
        'estimator': 'LogisticRegression',
        'params': dict(LOGISTIC_PARAMS),
        'features': names,
        'medians': medians,
        'means': means,
        'scales': scales,
        'coefficients': coefficients,
        'intercept': intercept,
        'nullable': list(NULLABLE),
    }
    check = logistic_probabilities(logistic_payload, frame)
    sklearn_prob = np.full(len(frame), np.nan)
    sklearn_prob[usable] = logistic.predict_proba(matrix[usable])[:, 1]
    gap = np.nanmax(np.abs(check - sklearn_prob))
    if not np.isfinite(gap) or gap > 1e-6:
        raise RuntimeError('the saved logistic formula does not match the fitted model')
    params = dict(BOOSTING_PARAMS)
    params['min_samples_leaf'] = int(min_samples_leaf)
    params['max_iter'] = int(max_iter)
    tree_matrix, tree_usable = _boosting_matrix(frame)
    if tree_usable.sum() < 30:
        raise RuntimeError('too few rows for the boosted tree')
    kept = _varying_columns(tree_matrix, tree_usable)
    if not kept:
        raise RuntimeError('no feature varies across the training games, so the boosted tree was not fit')
    boosting = HistGradientBoostingClassifier(**params)
    rows = np.flatnonzero(tree_usable)
    boosting.fit(tree_matrix[np.ix_(rows, kept)], labels[rows])
    bundle = {
        'estimator': boosting,
        'columns': kept,
        'feature_names': [FEATURES[index] for index in kept],
        'params': params,
    }
    return logistic_payload, bundle, params


def logistic_probabilities(payload: dict, frame: pd.DataFrame) -> np.ndarray:
    matrix, usable, _medians, _means, _scales, names = _design(
        frame, payload['medians'], payload['means'], payload['scales'],
    )
    if names != list(payload['features']):
        raise RuntimeError('logistic feature order does not match the frozen model')
    coefficients = np.asarray(payload['coefficients'], dtype=float)
    linear = matrix @ coefficients + float(payload['intercept'])
    linear = np.clip(linear, -30, 30)
    probability = 1.0 / (1.0 + np.exp(-linear))
    probability = probability.astype(float)
    probability[~usable] = np.nan
    return probability


def boosting_probabilities(model, frame: pd.DataFrame) -> np.ndarray:
    columns = None
    estimator = model
    if isinstance(model, dict):
        columns = model['columns']
        estimator = model['estimator']
    matrix, usable = _boosting_matrix(frame)
    if columns is not None:
        matrix = matrix[:, columns]
    probability = np.full(len(frame), np.nan)
    if usable.any():
        probability[usable] = estimator.predict_proba(matrix[usable])[:, 1]
    return probability


def _training_id_hash(frame: pd.DataFrame) -> str:
    text = '\n'.join(str(game_id) for game_id in frame['game_id'].tolist())
    return seeds.sha256_bytes(text.encode('utf-8'))


def model_version(logistic_payload: dict, boosting_bytes: bytes, training_hash: str, frozen_utc: str) -> str:
    body = {
        'logistic': {
            'coefficients': logistic_payload['coefficients'],
            'intercept': logistic_payload['intercept'],
            'features': logistic_payload['features'],
            'medians': logistic_payload['medians'],
            'means': logistic_payload['means'],
            'scales': logistic_payload['scales'],
        },
        'boosting_sha256': seeds.sha256_bytes(boosting_bytes),
        'training_game_id_sha256': training_hash,
        'seed_frozen_utc': frozen_utc,
        'assumed_lag_hours': 24,
        'dataset': feat.HISTORICAL,
        'timing_basis': feat.ASSUMED,
    }
    return seeds.sha256_payload(body)


def write_frozen_models(directory: Path, logistic_payload: dict, boosting, boosting_params: dict,
                        training: pd.DataFrame, *, frozen_utc: datetime, seed_version: str,
                        git_sha: str, schedule_hash: str) -> dict:
    """Write the frozen pair once. A second call leaves the files untouched."""
    directory = Path(directory)
    manifest_path = directory / 'manifest.json'
    logistic_path = directory / 'logistic.json'
    boosting_path = directory / 'boosting.pkl'
    for path in (manifest_path, logistic_path, boosting_path):
        if path.exists():
            raise ModelFrozenError(f'model already frozen: {path}')
    frozen_text = odds.iso(seeds.as_utc(frozen_utc))
    boosting_bytes = pickle.dumps(boosting, protocol=4)
    training_hash = _training_id_hash(training)
    version = model_version(logistic_payload, boosting_bytes, training_hash, frozen_text)
    logistic_document = dict(logistic_payload)
    logistic_document['model_version'] = version
    logistic_document['timing_label'] = TRAINING_LABEL
    logistic_document['inputs_used_assumed_timing'] = True
    manifest = {
        'schema': 1,
        'role': 'frozen_initial',
        'model_version': version,
        'seed_version': seed_version,
        'primary_baseline': seeds.PRIMARY_VARIANT,
        'baseline_statement': seeds.PRIMARY_BASELINE_STATEMENT,
        'auto_promote': False,
        'timing_label': TRAINING_LABEL,
        'inputs_used_assumed_timing': True,
        'dataset': feat.HISTORICAL,
        'timing_basis': feat.ASSUMED,
        'assumed_lag_hours': 24,
        'seed_frozen_utc': frozen_text,
        'training_games': int(len(training)),
        'training_start_min': odds.iso(training['starts_at'].iloc[0]),
        'training_start_max': odds.iso(training['starts_at'].iloc[-1]),
        'training_game_id_sha256': training_hash,
        'sklearn_version': sklearn.__version__,
        'features': list(FEATURES),
        'nullable_features': list(NULLABLE),
        'excluded': ['travel'],
        'logistic_params': dict(LOGISTIC_PARAMS),
        'boosting_params': boosting_params,
        'boosting_features': list(boosting['feature_names']),
        'input_data_version': {
            'git_sha': git_sha,
            'schedule_cache_sha256': schedule_hash,
        },
        'files': {
            'logistic': 'logistic.json',
            'boosting': 'boosting.pkl',
        },
    }
    directory.mkdir(parents=True, exist_ok=True)
    _write_new(logistic_path, seeds.canonical_bytes(logistic_document) + b'\n')
    _write_new(boosting_path, boosting_bytes)
    _write_new(manifest_path, seeds.canonical_bytes(manifest) + b'\n')
    return manifest


def _write_new(path: Path, payload: bytes) -> None:
    if path.exists():
        raise ModelFrozenError(f'model already frozen: {path}')
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_bytes(payload)
    temporary.replace(path)


def load_frozen_models(directory: Path):
    directory = Path(directory)
    manifest = json.loads((directory / 'manifest.json').read_text(encoding='utf-8'))
    if manifest.get('inputs_used_assumed_timing') is not True:
        raise RuntimeError('frozen models must say they were trained on assumed timing')
    if manifest.get('timing_basis') != feat.ASSUMED or manifest.get('dataset') != feat.HISTORICAL:
        raise RuntimeError('frozen models must be labeled historical_research / assumed_lag')
    if manifest.get('primary_baseline') != seeds.PRIMARY_VARIANT or manifest.get('auto_promote') is not False:
        raise RuntimeError('frozen models must keep the 24-hour seed as the baseline')
    if manifest.get('sklearn_version') != sklearn.__version__:
        raise RuntimeError(
            'frozen boosting model was fit with scikit-learn '
            f"{manifest.get('sklearn_version')}, this environment has {sklearn.__version__}"
        )
    logistic = json.loads((directory / 'logistic.json').read_text(encoding='utf-8'))
    if logistic.get('model_version') != manifest.get('model_version'):
        raise RuntimeError('logistic model_version does not match the manifest')
    with (directory / 'boosting.pkl').open('rb') as handle:
        boosting = pickle.load(handle)
    return manifest, logistic, boosting


def exploratory_split(frame: pd.DataFrame, train_fraction: float = 0.8):
    """Earlier games train, later games are the exploratory check. Not readiness."""
    if not 0.5 <= train_fraction <= 0.9:
        raise ValueError('train_fraction must stay between 0.5 and 0.9')
    ordered = frame.sort_values(['starts_at', 'game_id']).reset_index(drop=True)
    cut = int(len(ordered) * train_fraction)
    cut = min(max(cut, 1), len(ordered) - 1)
    return ordered.iloc[:cut].reset_index(drop=True), ordered.iloc[cut:].reset_index(drop=True)
