#!/usr/bin/env python3
"""Build one NBA feature row per game at a prediction cutoff.

Schedule rows use cutoff = listed tip minus 60 minutes, from the ESPN schedule
and final scores only. Market rows, when a saved odds snapshot exists, use that
snapshot as the cutoff. Prices go to a separate quote file.

The constants below are frozen. This script does not tune them, and it does not
change the Elo model the site shows.

Python 3.11+. Third-party packages: pandas, numpy, requests.
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import sys
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collect_odds as odds  # noqa: E402

# Frozen research constants. Do not tune these in this pipeline.
START_ELO = 1500.0
HOME_ADV = 55.0
K_FACTOR = 20.0
POINTS_PER_ELO = 0.035
FORM_GAMES = 10
HALF_LIFE_DAYS = 14.0
CUTOFF_MINUTES = 60
# One collector run stamps rows a few seconds apart. Half-hour runs stay separate.
SNAPSHOT_CLUSTER = timedelta(minutes=5)
# Each new season, move 25% of the gap back to 1500 (keep 75%).
SEASON_KEEP = 0.75

# Two datasets. They are written to different directories and tagged on every row.
# verified_timing is the only set for judging a live recommendation.
VERIFIED = 'verified_timing'
HISTORICAL = 'historical_research'
OBSERVED = 'observed'
ASSUMED = 'assumed_lag'
# Exploratory only. Never copied into result_available_utc.
DEFAULT_ASSUMED_LAG_HOURS = 6
SENSITIVITY_LAG_HOURS = (6, 24)

# Live site model, read from dist/model/specialists.js. Used only for the parity
# report. NBA is ELO.nba = [20, 100]; season regression keeps 2/3 of the gap.
SITE_K = 20.0
SITE_HOME_ADV = 100.0
SITE_SEASON_KEEP = 2.0 / 3.0

EASTERN = ZoneInfo('America/New_York')
ESPN_SITE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba'
# Same host as the scoreboard the worker and collect_odds already call.
# The team schedule returns the season's competition records in a few requests;
# the scoreboard itself is one day per request and rejects date ranges.
USER_AGENT = odds.USER_AGENT

# Exhibition names in dist/models/hist_nba.json. They are not franchises, and the
# site stores them under these abbreviations, so they never move a franchise rating.
SITE_ABBR = {
    'ATL': 'atl', 'BOS': 'bos', 'BKN': 'bkn', 'CHA': 'cha', 'CHI': 'chi', 'CLE': 'cle',
    'DAL': 'dal', 'DEN': 'den', 'DET': 'det', 'GS': 'gsw', 'HOU': 'hou', 'IND': 'ind',
    'LAC': 'lac', 'LAL': 'lal', 'MEM': 'mem', 'MIA': 'mia', 'MIL': 'mil', 'MIN': 'min',
    'NO': 'nop', 'NY': 'nyk', 'OKC': 'okc', 'ORL': 'orl', 'PHI': 'phi', 'PHX': 'phx',
    'POR': 'por', 'SA': 'sas', 'SAC': 'sac', 'TOR': 'tor', 'UTAH': 'uta', 'WSH': 'was',
}
ESPN_ABBR = {abbr: team_id for abbr, team_id in SITE_ABBR.items()}

# Arena and known neutral-site cities. Unrecognized cities fall back to Eastern
# time and are counted; the fallback is not a guess about a score or an injury.
TEAM_TZ = {
    'atl': 'America/New_York', 'bos': 'America/New_York', 'bkn': 'America/New_York',
    'cha': 'America/New_York', 'chi': 'America/Chicago', 'cle': 'America/New_York',
    'dal': 'America/Chicago', 'den': 'America/Denver', 'det': 'America/New_York',
    'gsw': 'America/Los_Angeles', 'hou': 'America/Chicago', 'ind': 'America/Indiana/Indianapolis',
    'lac': 'America/Los_Angeles', 'lal': 'America/Los_Angeles', 'mem': 'America/Chicago',
    'mia': 'America/New_York', 'mil': 'America/Chicago', 'min': 'America/Chicago',
    'nop': 'America/Chicago', 'nyk': 'America/New_York', 'okc': 'America/Chicago',
    'orl': 'America/New_York', 'phi': 'America/New_York', 'phx': 'America/Phoenix',
    'por': 'America/Los_Angeles', 'sac': 'America/Los_Angeles', 'sas': 'America/Chicago',
    'tor': 'America/Toronto', 'uta': 'America/Denver', 'was': 'America/New_York',
}
CITY_TZ = {
    'atlanta': 'America/New_York', 'boston': 'America/New_York', 'brooklyn': 'America/New_York',
    'charlotte': 'America/New_York', 'chicago': 'America/Chicago', 'cleveland': 'America/New_York',
    'dallas': 'America/Chicago', 'denver': 'America/Denver', 'detroit': 'America/New_York',
    'san francisco': 'America/Los_Angeles', 'oakland': 'America/Los_Angeles',
    'houston': 'America/Chicago', 'indianapolis': 'America/Indiana/Indianapolis',
    'inglewood': 'America/Los_Angeles', 'los angeles': 'America/Los_Angeles',
    'memphis': 'America/Chicago', 'miami': 'America/New_York', 'milwaukee': 'America/Chicago',
    'minneapolis': 'America/Chicago', 'new orleans': 'America/Chicago',
    'new york': 'America/New_York', 'new york city': 'America/New_York',
    'oklahoma city': 'America/Chicago', 'orlando': 'America/New_York',
    'philadelphia': 'America/New_York', 'phoenix': 'America/Phoenix',
    'portland': 'America/Los_Angeles', 'sacramento': 'America/Los_Angeles',
    'san antonio': 'America/Chicago', 'toronto': 'America/Toronto',
    'salt lake city': 'America/Denver', 'washington': 'America/New_York',
    'washington d c': 'America/New_York',
    # Neutral and international sites the league has actually used.
    'las vegas': 'America/Los_Angeles', 'paradise': 'America/Los_Angeles',
    'paris': 'Europe/Paris', 'mexico city': 'America/Mexico_City',
    'abu dhabi': 'Asia/Dubai', 'london': 'Europe/London', 'manchester': 'Europe/London',
    'berlin': 'Europe/Berlin', 'tokyo': 'Asia/Tokyo',
    'montreal': 'America/Toronto', 'vancouver': 'America/Los_Angeles',
    'seattle': 'America/Los_Angeles',
}

# Preseason (type 1) is exhibition and is not requested. 2 regular, 3 playoffs,
# 4 unused in the seasons checked, 5 play-in. All-Star is not on a franchise schedule.
SEASON_TYPES = (2, 3, 4, 5)
SKIP_STATUS = {
    'STATUS_POSTPONED', 'STATUS_CANCELED', 'STATUS_CANCELLED',
    'STATUS_SUSPENDED', 'STATUS_FORFEIT', 'STATUS_VACATED',
}

# result_available_utc is an observed first-seen time only. Blank means unknown.
GAME_COLUMNS = [
    'game_id', 'season', 'starts_at_utc', 'game_date_local',
    'home_team', 'away_team', 'home_score', 'away_score', 'neutral',
    'result_available_utc', 'result_available_source',
]
LEDGER_COLUMNS = [
    'game_id', 'result_available_utc', 'result_available_source', 'home_score', 'away_score',
]
FEATURE_COLUMNS = [
    'dataset', 'timing_basis', 'assumed_lag_hours',
    'game_id', 'season', 'row_kind', 'cutoff_at_utc', 'snapshot_at_utc',
    'starts_at_utc', 'game_date_local', 'home_team', 'away_team', 'neutral',
    'home_elo', 'away_elo', 'elo_diff', 'home_elo_games', 'away_elo_games',
    'home_form', 'away_form', 'form_diff', 'home_form_games', 'away_form_games',
    'home_sos', 'away_sos', 'sos_diff', 'home_sos_games', 'away_sos_games',
    'home_rest_days', 'away_rest_days', 'rest_diff', 'home_rest_games', 'away_rest_games',
    'home_b2b', 'away_b2b', 'b2b_diff',
    'home_injury_status', 'away_injury_status', 'home_expected_minutes', 'away_expected_minutes',
]
QUOTE_COLUMNS = [
    'dataset', 'timing_basis', 'assumed_lag_hours',
    'game_id', 'snapshot_at_utc', 'capture_utc', 'venue', 'side',
    'best_bid', 'best_ask', 'bid_size', 'ask_size', 'vig_free_implied_prob',
]
FLOAT_COLUMNS = [
    'home_elo', 'away_elo', 'elo_diff', 'home_form', 'away_form', 'form_diff',
    'home_sos', 'away_sos', 'sos_diff', 'home_rest_days', 'away_rest_days', 'rest_diff',
    'home_expected_minutes', 'away_expected_minutes',
    'best_bid', 'best_ask', 'bid_size', 'ask_size', 'vig_free_implied_prob',
]
INT_COLUMNS = [
    'season', 'neutral', 'assumed_lag_hours', 'home_elo_games', 'away_elo_games', 'home_form_games', 'away_form_games',
    'home_sos_games', 'away_sos_games', 'home_rest_games', 'away_rest_games',
    'home_b2b', 'away_b2b', 'b2b_diff',
]
# These stay empty until an injury snapshot is saved going forward. No backfill.
INJURY_COLUMNS = [
    'home_injury_status', 'away_injury_status', 'home_expected_minutes', 'away_expected_minutes',
]

_THREAD = threading.local()


def season_years(day: date) -> list[int]:
    """Ending years of the current season and the three before it.

    July through June: the season that ends in this calendar year is still the
    current one through June (finals). From July on, the next season is current.
    """
    end_year = day.year + 1 if day.month >= 7 else day.year
    return list(range(end_year - 3, end_year + 1))


def expected_win(elo_diff: float) -> float:
    return 1.0 / (1.0 + 10.0 ** (-elo_diff / 400.0))


def mov_multiplier(mov: float, winner_elo_diff: float) -> float | None:
    """FiveThirtyEight NBA margin-of-victory multiplier.

    Nate Silver, "How We Calculate NBA Elo Ratings", FiveThirtyEight (2015),
    https://fivethirtyeight.com/features/how-we-calculate-nba-elo-ratings/
    ((MOV + 3) ** 0.8) / (7.5 + 0.006 * winner's pregame Elo gap).

    The gap includes home court from the winner's side. A larger margin moves
    the rating more. A win the favorite was supposed to get moves it less,
    which is the autocorrelation adjustment. Home court inside that gap is this
    pipeline's 55 Elo points, not FiveThirtyEight's 100.
    """
    denom = 7.5 + 0.006 * winner_elo_diff
    if denom <= 0:
        return None
    return ((mov + 3.0) ** 0.8) / denom


def site_mov_multiplier(margin: float, elo_diff_with_home: float) -> float:
    """Port of dist/model/specialists.js addGame. Log margin, NFL-style.

    mult = ln(|margin| + 1) * 2.2 / (|elo diff including home court| * 0.001 + 2.2)
    """
    return math.log(abs(margin) + 1.0) * 2.2 / (abs(elo_diff_with_home) * 0.001 + 2.2)


def research_delta(home_elo: float, away_elo: float, home_score: int, away_score: int, neutral: int) -> float | None:
    hca = 0.0 if neutral else HOME_ADV
    elo_diff = home_elo + hca - away_elo
    mov = abs(home_score - away_score)
    if home_score > away_score:
        result, winner_diff = 1.0, elo_diff
    elif away_score > home_score:
        result, winner_diff = 0.0, -elo_diff
    else:
        result, winner_diff = 0.5, 0.0
    mult = mov_multiplier(mov, winner_diff)
    if mult is None:
        return None
    return K_FACTOR * mult * (result - expected_win(elo_diff))


def site_delta(home_elo: float, away_elo: float, home_score: int, away_score: int, neutral: int) -> float:
    hca = 0.0 if neutral else SITE_HOME_ADV
    elo_diff = home_elo + hca - away_elo
    margin = home_score - away_score
    if margin > 0:
        result = 1.0
    elif margin < 0:
        result = 0.0
    else:
        result = 0.5
    mult = site_mov_multiplier(margin, elo_diff)
    return SITE_K * mult * (result - expected_win(elo_diff))


def form_and_sos(records: list[dict], cutoff: datetime):
    """Decay-weighted margin residual and the unweighted mean opponent Elo.

    Last FORM_GAMES completed games only. Weight is 0.5 ** (age_days / half_life).
    Age is the past game's listed start to this cutoff. SOS is a plain mean.
    """
    window = [row for row in records if row['starts_at'] < cutoff]
    window.sort(key=lambda row: row['starts_at'])
    window = window[-FORM_GAMES:]
    count = len(window)
    if count == 0:
        return math.nan, 0, math.nan, 0
    ages = np.array(
        [(cutoff - row['starts_at']).total_seconds() / 86400.0 for row in window],
        dtype=float,
    )
    weights = np.power(0.5, ages / HALF_LIFE_DAYS)
    weight_sum = float(weights.sum())
    if weight_sum <= 0:
        return math.nan, count, math.nan, count
    residuals = np.array([row['residual'] for row in window], dtype=float)
    opponents = np.array([row['opp_elo'] for row in window], dtype=float)
    form = float(np.dot(weights, residuals) / weight_sum)
    sos = float(np.mean(opponents))
    return form, count, sos, count


def _missing(value) -> bool:
    if value is None:
        return True
    try:
        return bool(math.isnan(value))
    except TypeError:
        return False


def _diff(left, right):
    if _missing(left) or _missing(right):
        return math.nan
    return left - right


def gate_time(game: dict, dataset: str, assumed_lag_hours: float | None):
    """When a final may be used. None means the result is excluded.

    verified_timing reads only result_available_utc. historical_research adds
    the assumed lag to the listed tip and does not write that clock time anywhere.
    """
    if dataset == VERIFIED:
        stamp = game.get('result_available_utc')
        return stamp if isinstance(stamp, datetime) else None
    if dataset != HISTORICAL:
        raise ValueError(f'unknown dataset {dataset}')
    if assumed_lag_hours is None or float(assumed_lag_hours) <= 0:
        raise ValueError('historical_research requires a positive assumed_lag_hours')
    if game.get('home_score') is None or game.get('away_score') is None:
        return None
    return game['starts_at'] + timedelta(hours=float(assumed_lag_hours))


def gate_usable(gate, cutoff: datetime, as_of: datetime | None) -> bool:
    """A result is usable only strictly before the cutoff, and not after the run time."""
    if gate is None:
        return False
    if gate >= cutoff:
        return False
    if as_of is not None and gate > as_of:
        return False
    return True


def dataset_labels(dataset: str, assumed_lag_hours: float | None) -> dict:
    if dataset == VERIFIED:
        return {'dataset': VERIFIED, 'timing_basis': OBSERVED, 'assumed_lag_hours': None}
    if dataset == HISTORICAL:
        return {
            'dataset': HISTORICAL,
            'timing_basis': ASSUMED,
            'assumed_lag_hours': int(assumed_lag_hours),
        }
    raise ValueError(f'unknown dataset {dataset}')


def require_single_dataset(frame: pd.DataFrame) -> None:
    """Refuse a frame that mixes the two timing datasets."""
    if frame is None or len(frame) == 0:
        return
    if 'dataset' not in frame.columns or 'timing_basis' not in frame.columns:
        raise RuntimeError('feature rows are missing dataset and timing_basis')
    datasets = set(frame['dataset'].dropna().astype(str))
    bases = set(frame['timing_basis'].dropna().astype(str))
    if len(datasets) != 1 or len(bases) != 1:
        raise RuntimeError(f'refusing to mix datasets {datasets} bases {bases}')
    dataset = next(iter(datasets))
    basis = next(iter(bases))
    if dataset == VERIFIED:
        if basis != OBSERVED:
            raise RuntimeError('verified_timing rows must use timing_basis=observed')
        if frame['assumed_lag_hours'].notna().any():
            raise RuntimeError('verified_timing rows must not carry an assumed lag')
    elif dataset == HISTORICAL:
        if basis != ASSUMED:
            raise RuntimeError('historical_research rows must use timing_basis=assumed_lag')
        lags = set(int(value) for value in frame['assumed_lag_hours'].dropna().unique())
        if len(lags) != 1:
            raise RuntimeError(f'historical_research rows must share one assumed lag, got {lags}')
    else:
        raise RuntimeError(f'unknown dataset {dataset}')


class RatingBook:
    """Pregame Elo. A result is applied only at its gate time."""

    def __init__(self):
        self.elo: dict[str, float] = {}
        self.season: dict[str, int] = {}
        self.games: dict[str, int] = {}
        self.history: dict[str, list] = defaultdict(list)
        self.by_team = {}
        self.dataset = VERIFIED
        self.assumed_lag_hours = None
        self.as_of = None
        self.skipped_neutral = 0
        self.skipped_multiplier = 0
        self.missing_snapshot = 0

    def pregame(self, team: str, season: int):
        if team not in self.elo:
            self.elo[team] = START_ELO
            self.season[team] = season
            self.games[team] = 0
            return START_ELO, 0
        # One pull toward 1500 when the season number moves forward. A later
        # cutoff cannot regress the rating a second time, and an out-of-order
        # older season does not unwind a reset that already happened.
        if season > self.season[team]:
            self.elo[team] = START_ELO + (self.elo[team] - START_ELO) * SEASON_KEEP
            self.season[team] = season
        return self.elo[team], self.games[team]

    def features(self, game: dict, cutoff: datetime, kind: str, snapshot_at: datetime | None):
        home_elo, home_n = self.pregame(game['home'], game['season'])
        away_elo, away_n = self.pregame(game['away'], game['season'])
        if kind == 'schedule':
            # The postgame update uses the rating at tip minus 60 minutes, even
            # when the published row for this game is an earlier market snapshot.
            game['_snap'] = (home_elo, away_elo)
        home_form, home_form_n, home_sos, home_sos_n = form_and_sos(self.history[game['home']], cutoff)
        away_form, away_form_n, away_sos, away_sos_n = form_and_sos(self.history[game['away']], cutoff)
        home_rest, home_b2b, home_rest_n = self._rest(game, game['home'], cutoff)
        away_rest, away_b2b, away_rest_n = self._rest(game, game['away'], cutoff)
        local = game['local_date'].isoformat() if game.get('local_date') else None
        labels = dataset_labels(self.dataset, self.assumed_lag_hours)
        return {
            **labels,
            'game_id': game['game_id'],
            'season': game['season'],
            'row_kind': kind,
            'cutoff_at_utc': odds.iso(cutoff),
            'snapshot_at_utc': odds.iso(snapshot_at) if snapshot_at else None,
            'starts_at_utc': odds.iso(game['starts_at']),
            'game_date_local': local,
            'home_team': game['home'],
            'away_team': game['away'],
            'neutral': game.get('neutral'),
            'home_elo': home_elo,
            'away_elo': away_elo,
            'elo_diff': home_elo - away_elo,
            'home_elo_games': home_n,
            'away_elo_games': away_n,
            'home_form': home_form,
            'away_form': away_form,
            'form_diff': _diff(home_form, away_form),
            'home_form_games': home_form_n,
            'away_form_games': away_form_n,
            'home_sos': home_sos,
            'away_sos': away_sos,
            'sos_diff': _diff(home_sos, away_sos),
            'home_sos_games': home_sos_n,
            'away_sos_games': away_sos_n,
            'home_rest_days': home_rest,
            'away_rest_days': away_rest,
            'rest_diff': _diff(home_rest, away_rest),
            'home_rest_games': home_rest_n,
            'away_rest_games': away_rest_n,
            'home_b2b': home_b2b,
            'away_b2b': away_b2b,
            'b2b_diff': _diff(home_b2b, away_b2b),
            'home_injury_status': None,
            'away_injury_status': None,
            'home_expected_minutes': None,
            'away_expected_minutes': None,
        }

    def apply(self, game: dict):
        snap = game.get('_snap')
        if not snap:
            self.missing_snapshot += 1
            return
        if game.get('neutral') not in (0, 1):
            self.skipped_neutral += 1
            return
        home_score = game.get('home_score')
        away_score = game.get('away_score')
        if home_score is None or away_score is None:
            return
        home_elo, away_elo = snap
        delta = research_delta(home_elo, away_elo, home_score, away_score, game['neutral'])
        if delta is None:
            self.skipped_multiplier += 1
            return
        self.elo[game['home']] = self.elo.get(game['home'], START_ELO) + delta
        self.elo[game['away']] = self.elo.get(game['away'], START_ELO) - delta
        self.games[game['home']] = self.games.get(game['home'], 0) + 1
        self.games[game['away']] = self.games.get(game['away'], 0) + 1
        hca = 0.0 if game['neutral'] else HOME_ADV
        residual = (home_score - away_score) - POINTS_PER_ELO * (home_elo + hca - away_elo)
        start = game['starts_at']
        self.history[game['home']].append({
            'starts_at': start, 'residual': residual, 'opp_elo': away_elo,
        })
        self.history[game['away']].append({
            'starts_at': start, 'residual': -residual, 'opp_elo': home_elo,
        })

    def _rest(self, game: dict, team: str, cutoff: datetime):
        """Rest uses the previous game only when that result is already usable."""
        earlier = [
            other for other in self.by_team.get(team, [])
            if (other['starts_at'], other['game_id']) < (game['starts_at'], game['game_id'])
        ]
        if not earlier:
            return None, None, 0
        previous = earlier[-1]
        gate = gate_time(previous, self.dataset, self.assumed_lag_hours)
        if not gate_usable(gate, cutoff, self.as_of):
            return None, None, 0
        if previous.get('local_date') is None or game.get('local_date') is None:
            return None, None, 0
        gap = (game['local_date'] - previous['local_date']).days
        if gap < 0:
            return None, None, 0
        return gap, (1 if gap <= 1 else 0), 1


def build_feature_frame(games: list[dict], quote_rows: list[dict] | None = None, *,
                        dataset: str = VERIFIED, assumed_lag_hours: float | None = None,
                        as_of: datetime | None = None):
    """Feature rows and the quote table for one dataset.

    A result enters a row only when its gate time is strictly before that row's
    cutoff. Events at the same timestamp run predictions before results.
    as_of is the run time. It drops information dated after the run. It does
    not move a past cutoff forward.
    """
    if dataset == HISTORICAL and assumed_lag_hours is None:
        assumed_lag_hours = DEFAULT_ASSUMED_LAG_HOURS
    prepared = [dict(game) for game in games]
    # The assumed clock time stays off the game dict so it cannot be saved as observed.
    for game in prepared:
        game.pop('available_at', None)
    chosen, quote_stats = select_market_snapshots(prepared, quote_rows or [], as_of=as_of)
    by_id = {game['game_id']: game for game in prepared}
    by_team = defaultdict(list)
    for game in prepared:
        by_team[game['home']].append(game)
        by_team[game['away']].append(game)
    events = []
    for game in prepared:
        tip_cut = game['starts_at'] - timedelta(minutes=CUTOFF_MINUTES)
        events.append((tip_cut, 0, 'schedule', game['game_id']))
        market = chosen.get(game['game_id'])
        if market:
            events.append((market['snapshot_at'], 0, 'market', game['game_id']))
        gate = gate_time(game, dataset, assumed_lag_hours)
        # A result first seen after this run is not usable yet. Past cutoffs are
        # unchanged: their own timestamp still has to fall before the cutoff.
        if gate is not None and (as_of is None or gate <= as_of):
            events.append((gate, 1, 'result', game['game_id']))
    events.sort(key=lambda item: (item[0], item[1], item[3], item[2]))

    book = RatingBook()
    book.dataset = dataset
    book.assumed_lag_hours = assumed_lag_hours
    book.as_of = as_of
    book.by_team = by_team
    rows = []
    for when, _order, kind, game_id in events:
        game = by_id[game_id]
        if kind == 'result':
            book.apply(game)
            continue
        snapshot_at = chosen[game_id]['snapshot_at'] if kind == 'market' else None
        rows.append(book.features(game, when, kind, snapshot_at))

    features = _typed_frame(rows, FEATURE_COLUMNS)
    quotes = _typed_frame(quote_table(chosen, dataset, assumed_lag_hours), QUOTE_COLUMNS)
    stats = {
        'quotes': quote_stats,
        'missing_snapshot': book.missing_snapshot,
        'skipped_neutral': book.skipped_neutral,
        'skipped_multiplier': book.skipped_multiplier,
    }
    return features, quotes, stats


def _typed_frame(rows: list[dict], columns: list[str]) -> pd.DataFrame:
    frame = pd.DataFrame(rows, columns=columns)
    for column in columns:
        if column in FLOAT_COLUMNS:
            frame[column] = pd.to_numeric(frame[column], errors='coerce')
        elif column in INT_COLUMNS and column in frame.columns:
            frame[column] = pd.to_numeric(frame[column], errors='coerce').astype('Int64')
    for column in INJURY_COLUMNS:
        if column in frame.columns and column not in FLOAT_COLUMNS:
            frame[column] = pd.Series([pd.NA] * len(frame), dtype='string')
    return frame


def quote_table(chosen: dict, dataset: str, assumed_lag_hours: float | None) -> list[dict]:
    labels = dataset_labels(dataset, assumed_lag_hours)
    rows = []
    for game_id, market in chosen.items():
        stamp = odds.iso(market['snapshot_at'])
        for quote in market['quotes']:
            rows.append({
                **labels,
                'game_id': game_id,
                'snapshot_at_utc': stamp,
                'capture_utc': odds.iso(quote['capture_utc']),
                'venue': quote['venue'],
                'side': quote['side'],
                'best_bid': quote.get('best_bid'),
                'best_ask': quote.get('best_ask'),
                'bid_size': quote.get('bid_size'),
                'ask_size': quote.get('ask_size'),
                'vig_free_implied_prob': quote.get('vig_free'),
            })
    rows.sort(key=lambda row: (row['game_id'], row['snapshot_at_utc'], row['venue'], row['side']))
    return rows


def _number(value):
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, str) and not value.strip():
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _prob(value):
    number = _number(value)
    if number is None or number <= 0 or number >= 1:
        return None
    return number


def row_implied(row: dict):
    direct = _prob(row.get('implied_prob'))
    if direct is not None:
        return direct
    if row.get('price_format') == 'american':
        price = odds.american_price(row.get('raw_price'))
        if price is not None:
            return odds.american_implied(price)
    bid = _prob(row.get('best_bid'))
    ask = _prob(row.get('best_ask'))
    if bid is not None and ask is not None:
        mid = (bid + ask) / 2.0
        if 0 < mid < 1:
            return mid
    return None


def select_market_snapshots(games: list[dict], quote_rows: list[dict], as_of: datetime | None = None):
    """Latest snapshot at least 60 minutes before the start recorded on that snapshot.

    The clock is capture_utc, the time this collector saved the row.
    provider_timestamp is ignored. A capture after as_of is ignored.
    """
    stats = Counter()
    by_id = {game['game_id']: game for game in games}
    by_pair = defaultdict(list)
    for game in games:
        by_pair[(game['home'], game['away'])].append(game)

    # capture -> game_id -> list of oriented quote dicts
    buckets = defaultdict(lambda: defaultdict(list))
    starts = defaultdict(dict)

    for row in quote_rows:
        if not isinstance(row, dict):
            stats['ignored_rows'] += 1
            continue
        # provider_timestamp is intentionally not read.
        capture = odds.parse_time(row.get('capture_utc'))
        listed = odds.parse_time(row.get('scheduled_start_utc'))
        if capture is None or listed is None:
            stats['missing_time'] += 1
            continue
        if as_of is not None and capture > as_of:
            stats['after_run'] += 1
            continue
        if capture > listed - timedelta(minutes=CUTOFF_MINUTES):
            stats['inside_60_minutes'] += 1
            continue
        game, reason = _match_quote(row, by_id, by_pair)
        if game is None:
            stats[reason or 'unmatched'] += 1
            continue
        side = _oriented_side(row, game)
        if side is None:
            stats['bad_side'] += 1
            continue
        marker = starts[capture].get(game['game_id'])
        if marker == 'bad':
            continue
        if marker is not None and abs((marker - listed).total_seconds()) > 1:
            # The same snapshot disagrees with itself about the tip. Drop it.
            stats['start_disagreement'] += 1
            buckets[capture].pop(game['game_id'], None)
            starts[capture][game['game_id']] = 'bad'
            continue
        buckets[capture][game['game_id']].append({
            'capture_utc': capture,
            'venue': str(row.get('venue') or '').strip(),
            'side': side,
            'best_bid': _prob(row.get('best_bid')),
            'best_ask': _prob(row.get('best_ask')),
            'bid_size': _positive(row.get('bid_size')),
            'ask_size': _positive(row.get('ask_size')),
            'implied': row_implied(row),
        })
        starts[capture][game['game_id']] = listed

    chosen = {}
    for game in games:
        captures = [
            stamp for stamp, games_at in buckets.items()
            if game['game_id'] in games_at and starts[stamp].get(game['game_id']) != 'bad'
        ]
        if not captures:
            continue
        cluster = latest_capture_cluster(captures)
        listed_times = [starts[stamp][game['game_id']] for stamp in cluster]
        if max(listed_times) - min(listed_times) > timedelta(seconds=1):
            stats['start_disagreement'] += 1
            continue
        group = []
        for stamp in cluster:
            group.extend(buckets[stamp][game['game_id']])
        deduped, conflicts = _dedupe_quotes(group)
        stats['price_conflicts'] += conflicts
        _apply_vig_free(deduped)
        chosen[game['game_id']] = {'snapshot_at': cluster[-1], 'quotes': deduped}
        stats['market_games'] += 1
        stats['quote_rows'] += len(deduped)
    stats['snapshots_seen'] = len(buckets)
    return chosen, stats


def latest_capture_cluster(stamps: list[datetime]) -> list[datetime]:
    """Group captures a few seconds apart, then keep the latest group."""
    ordered = sorted(set(stamps))
    groups = [[ordered[0]]]
    for stamp in ordered[1:]:
        if stamp - groups[-1][-1] <= SNAPSHOT_CLUSTER:
            groups[-1].append(stamp)
        else:
            groups.append([stamp])
    return max(groups, key=lambda group: group[-1])


def _positive(value):
    number = _number(value)
    if number is None or number <= 0:
        return None
    return number


def _match_quote(row: dict, by_id: dict, by_pair: dict):
    game_id = str(row.get('game_id') or '').strip()
    home = _team_name(row.get('home'))
    away = _team_name(row.get('away'))
    if game_id and game_id in by_id:
        game = by_id[game_id]
        if home and away and {home, away} != {game['home'], game['away']}:
            return None, 'id_team_conflict'
        return game, None
    if not home or not away:
        return None, 'unmatched'
    listed = odds.parse_time(row.get('scheduled_start_utc'))
    if listed is None:
        return None, 'unmatched'
    hits = []
    for candidate in by_pair.get((home, away), []) + by_pair.get((away, home), []):
        gap = abs((candidate['starts_at'] - listed).total_seconds())
        if gap <= 6 * 3600:
            hits.append(candidate)
    unique = {item['game_id']: item for item in hits}
    if len(unique) == 1:
        return next(iter(unique.values())), None
    if len(unique) > 1:
        return None, 'ambiguous'
    return None, 'unmatched'


def _team_name(value):
    resolved = odds.resolve_team(value) if value else None
    if resolved in (None, 'ambiguous'):
        return None
    return resolved


def _oriented_side(row: dict, game: dict):
    side = str(row.get('side') or '').strip().lower()
    if side not in ('home', 'away'):
        return None
    home = _team_name(row.get('home'))
    away = _team_name(row.get('away'))
    if home and away and home == game['away'] and away == game['home']:
        return 'away' if side == 'home' else 'home'
    return side


def _dedupe_quotes(group: list[dict]):
    kept = {}
    conflicts = 0
    for quote in group:
        if not quote['venue']:
            continue
        key = (quote['venue'], quote['side'])
        previous = kept.get(key)
        if previous is None:
            kept[key] = quote
            continue
        if _quote_values(previous) != _quote_values(quote):
            conflicts += 1
            blank = dict(quote)
            blank['best_bid'] = blank['best_ask'] = None
            blank['bid_size'] = blank['ask_size'] = None
            blank['implied'] = None
            kept[key] = blank
    return list(kept.values()), conflicts


def _quote_values(quote: dict):
    return (
        quote.get('best_bid'), quote.get('best_ask'), quote.get('bid_size'),
        quote.get('ask_size'), quote.get('implied'),
    )


def _apply_vig_free(quotes: list[dict]):
    by_venue = defaultdict(dict)
    for quote in quotes:
        by_venue[quote['venue']][quote['side']] = quote
    for sides in by_venue.values():
        home = sides.get('home')
        away = sides.get('away')
        home_p = home.get('implied') if home else None
        away_p = away.get('implied') if away else None
        if home_p and away_p and home_p > 0 and away_p > 0:
            total = home_p + away_p
            if home:
                home['vig_free'] = home_p / total
            if away:
                away['vig_free'] = away_p / total
        else:
            if home:
                home['vig_free'] = None
            if away:
                away['vig_free'] = None


def read_quote_rows(history: Path | None) -> tuple[list[dict], int]:
    if history is None or not history.exists():
        return [], 0
    files = sorted(Path(history).glob('odds/nba/quotes/*.jsonl.gz'))
    files += sorted(Path(history).glob('odds/nba/quotes/*.jsonl'))
    rows = []
    for path in files:
        opener = gzip.open if path.suffix == '.gz' else open
        with opener(path, 'rt', encoding='utf-8') as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    parsed = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(parsed, dict):
                    rows.append(parsed)
    return rows, len(files)


def norm_city(value) -> str:
    text = str(value or '').lower().replace('.', ' ').replace(',', ' ').replace("'", '')
    return ' '.join(text.split())


def local_game_date(start: datetime, city, home_team: str, neutral):
    tz_name = CITY_TZ.get(norm_city(city))
    source = 'venue_city' if tz_name else None
    if tz_name is None and neutral != 1:
        tz_name = TEAM_TZ.get(home_team)
        source = 'home_arena' if tz_name else None
    if tz_name is None:
        tz_name = 'America/New_York'
        source = 'eastern_fallback'
    return start.astimezone(ZoneInfo(tz_name)).date(), source


def whole_score(raw):
    if isinstance(raw, dict):
        raw = raw.get('value', raw.get('displayValue'))
    if raw is None or raw == '':
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(value) or value < 0 or not value.is_integer():
        return None
    return int(value)


def team_id_of(competitor: dict):
    team = competitor.get('team') or {}
    for name in (team.get('displayName'), team.get('shortDisplayName'), team.get('name')):
        resolved = odds.resolve_team(name) if name else None
        if resolved and resolved != 'ambiguous':
            return resolved
    abbr = str(team.get('abbreviation') or '').upper()
    if abbr in ESPN_ABBR:
        return ESPN_ABBR[abbr]
    resolved = odds.resolve_team(abbr)
    if resolved and resolved != 'ambiguous':
        return resolved
    return None


def parse_event(event: dict, fallback_season: int):
    event_id = str(event.get('id') or '')
    if not re_fullmatch_id(event_id):
        return None, 'bad_id'
    competitions = event.get('competitions') or []
    competition = next((row for row in competitions if str(row.get('id')) == event_id), None)
    if competition is None and competitions:
        competition = competitions[0]
    if not isinstance(competition, dict):
        return None, 'no_competition'
    status = ((competition.get('status') or {}).get('type') or {})
    name = str(status.get('name') or '')
    if name in SKIP_STATUS:
        return None, name
    start = odds.parse_time(competition.get('date') or event.get('date'))
    if start is None:
        return None, 'no_start'
    competitors = competition.get('competitors') or []
    away = next((row for row in competitors if row.get('homeAway') == 'away'), None)
    home = next((row for row in competitors if row.get('homeAway') == 'home'), None)
    if not isinstance(away, dict) or not isinstance(home, dict):
        return None, 'home_away'
    home_id = team_id_of(home)
    away_id = team_id_of(away)
    if not home_id or not away_id:
        return None, 'unresolved_team'
    if home_id == away_id:
        return None, 'same_team'
    season_info = event.get('season') if isinstance(event.get('season'), dict) else {}
    season = season_info.get('year') or fallback_season
    try:
        season = int(season)
    except (TypeError, ValueError):
        return None, 'bad_season'
    neutral_raw = competition.get('neutralSite')
    neutral = (1 if neutral_raw else 0) if isinstance(neutral_raw, bool) else None
    completed = bool(status.get('completed')) or name == 'STATUS_FINAL'
    home_score = whole_score(home.get('score')) if completed else None
    away_score = whole_score(away.get('score')) if completed else None
    if completed and (home_score is None or away_score is None):
        home_score = away_score = None
    venue = competition.get('venue') or {}
    address = venue.get('address') if isinstance(venue, dict) else None
    city = address.get('city') if isinstance(address, dict) else None
    local_date, local_source = local_game_date(start, city, home_id, neutral)
    return {
        'game_id': f'espn:nba:{event_id}',
        'season': season,
        'starts_at': start,
        'result_available_utc': None,
        'result_available_source': None,
        'local_date': local_date,
        'local_source': local_source,
        'city': city,
        'home': home_id,
        'away': away_id,
        'home_score': home_score,
        'away_score': away_score,
        'neutral': neutral,
        'status': name or 'unknown',
    }, None


def re_fullmatch_id(event_id: str) -> bool:
    return event_id.isdigit() and 1 <= len(event_id) <= 12


def thread_session():
    session = getattr(_THREAD, 'session', None)
    if session is None:
        session = requests.Session()
        session.headers.update({'User-Agent': USER_AGENT, 'Accept': 'application/json'})
        _THREAD.session = session
    return session


def get_json(session, url: str, params=None):
    delay = 1.0
    last = 'no response'
    for _attempt in range(5):
        try:
            response = session.get(url, params=params, timeout=40)
        except requests.RequestException as exc:
            last = f'{type(exc).__name__}: {exc}'
            time.sleep(delay)
            delay = min(delay * 2, 30)
            continue
        if response.status_code == 200:
            return response.json()
        if response.status_code in (429, 500, 502, 503, 504):
            last = str(response.status_code)
            wait = delay
            retry_after = response.headers.get('retry-after')
            if retry_after and str(retry_after).isdigit():
                wait = min(int(retry_after), 60)
            time.sleep(wait)
            delay = min(delay * 2, 30)
            continue
        raise RuntimeError(f'ESPN returned {response.status_code} for {response.url}')
    raise RuntimeError(f'ESPN failed for {url}: {last}')


def fetch_team_ids(session) -> list[str]:
    payload = get_json(session, f'{ESPN_SITE}/teams', params={'limit': '50'})
    leagues = payload['sports'][0]['leagues']
    rows = leagues[0]['teams']
    ids = []
    for row in rows:
        team = row.get('team') or row
        team_id = str(team.get('id') or '')
        resolved = odds.resolve_team(team.get('displayName'))
        if not team_id or resolved in (None, 'ambiguous'):
            raise RuntimeError(f"ESPN team {team_id} {team.get('displayName')!r} did not resolve")
        ids.append(team_id)
    if len(set(ids)) != 30:
        raise RuntimeError(f'expected 30 NBA teams, ESPN returned {len(set(ids))}')
    return ids


def fetch_schedule(team_id: str, season: int, season_type: int):
    session = thread_session()
    payload = get_json(
        session,
        f'{ESPN_SITE}/teams/{team_id}/schedule',
        params={'season': str(season), 'seasontype': str(season_type)},
    )
    parsed = []
    skips = Counter()
    for event in payload.get('events') or []:
        game, reason = parse_event(event, season)
        if game is None:
            skips[reason or 'skipped'] += 1
        else:
            parsed.append(game)
    return parsed, skips


def fetch_seasons(years: list[int]) -> tuple[list[dict], Counter]:
    session = thread_session()
    team_ids = fetch_team_ids(session)
    tasks = [(team_id, year, season_type) for year in years for team_id in team_ids for season_type in SEASON_TYPES]
    parsed = []
    skips = Counter()
    done = 0
    print(f'Fetching {len(tasks)} ESPN team schedules for seasons {years[0]}-{years[-1]}', flush=True)
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(fetch_schedule, *task) for task in tasks]
        for future in as_completed(futures):
            games, task_skips = future.result()
            parsed.extend(games)
            skips.update(task_skips)
            done += 1
            if done % 40 == 0 or done == len(futures):
                print(f'  schedules {done}/{len(futures)}', flush=True)
    merged, merge_stats = dedupe_games(parsed)
    skips.update(merge_stats)
    return merged, skips


def dedupe_games(parsed: list[dict]):
    merged = {}
    stats = Counter()
    for game in parsed:
        previous = merged.get(game['game_id'])
        if previous is None:
            merged[game['game_id']] = game
            continue
        identity = (previous['home'], previous['away'], previous['starts_at'], previous['season'])
        other = (game['home'], game['away'], game['starts_at'], game['season'])
        if identity != other:
            previous['_conflict'] = True
            stats['identity_conflicts'] += 1
            continue
        if previous['home_score'] is None and game['home_score'] is not None:
            previous['home_score'] = game['home_score']
            previous['away_score'] = game['away_score']
        elif game['home_score'] is not None and previous['home_score'] is not None:
            if (previous['home_score'], previous['away_score']) != (game['home_score'], game['away_score']):
                previous['home_score'] = None
                previous['away_score'] = None
                stats['score_conflicts'] += 1
        if previous['neutral'] is None and game['neutral'] is not None:
            previous['neutral'] = game['neutral']
        elif game['neutral'] is not None and previous['neutral'] not in (None, game['neutral']):
            previous['neutral'] = None
            stats['neutral_conflicts'] += 1
    games = []
    for game in merged.values():
        if game.pop('_conflict', False):
            stats['dropped_conflicts'] += 1
            continue
        games.append(game)
    games.sort(key=lambda game: (game['starts_at'], game['game_id']))
    return games, stats


def games_frame(games: list[dict]) -> pd.DataFrame:
    rows = []
    for game in games:
        rows.append({
            'game_id': game['game_id'],
            'season': int(game['season']),
            'starts_at_utc': odds.iso(game['starts_at']),
            'game_date_local': game['local_date'].isoformat() if game.get('local_date') else '',
            'home_team': game['home'],
            'away_team': game['away'],
            'home_score': '' if game.get('home_score') is None else int(game['home_score']),
            'away_score': '' if game.get('away_score') is None else int(game['away_score']),
            'neutral': '' if game.get('neutral') is None else int(game['neutral']),
            'result_available_utc': odds.iso(game['result_available_utc']) if isinstance(game.get('result_available_utc'), datetime) else '',
            'result_available_source': game.get('result_available_source') or '',
        })
    return pd.DataFrame(rows, columns=GAME_COLUMNS)


def load_games(path: Path) -> list[dict]:
    if not path.exists():
        return []
    frame = pd.read_csv(path, dtype={'game_id': str, 'home_team': str, 'away_team': str})
    games = []
    for row in frame.itertuples(index=False):
        start = odds.parse_time(getattr(row, 'starts_at_utc'))
        if start is None or not getattr(row, 'game_id') or not getattr(row, 'home_team'):
            continue
        home_score = _whole_cell(getattr(row, 'home_score'))
        away_score = _whole_cell(getattr(row, 'away_score'))
        local_text = getattr(row, 'game_date_local', '')
        local = None
        if isinstance(local_text, str) and local_text.strip():
            local = date.fromisoformat(local_text.strip())
        neutral = _whole_cell(getattr(row, 'neutral'))
        observed = odds.parse_time(getattr(row, 'result_available_utc', '') or '')
        source = getattr(row, 'result_available_source', '') or ''
        if isinstance(source, float) and math.isnan(source):
            source = ''
        games.append({
            'game_id': str(row.game_id),
            'season': int(row.season),
            'starts_at': start,
            'local_date': local,
            'home': str(row.home_team),
            'away': str(row.away_team),
            'home_score': home_score,
            'away_score': away_score,
            'neutral': neutral,
            # Only a timestamp this pipeline recorded. The old tip-plus-lag column is ignored.
            'result_available_utc': observed,
            'result_available_source': str(source).strip() or None,
        })
    games.sort(key=lambda game: (game['starts_at'], game['game_id']))
    return games


def _whole_cell(value):
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    if isinstance(value, str) and not value.strip():
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number) or not number.is_integer():
        return None
    return int(number)


def write_frame(frame: pd.DataFrame, path: Path, columns: list[str]):
    path.parent.mkdir(parents=True, exist_ok=True)
    out = frame.reindex(columns=columns)
    out.to_csv(path, index=False, float_format='%.6f')


def load_ledger(path: Path) -> list[dict]:
    if not path.exists():
        return []
    frame = pd.read_csv(path, dtype={'game_id': str, 'result_available_source': str})
    rows = []
    for record in frame.to_dict(orient='records'):
        stamp = odds.parse_time(record.get('result_available_utc'))
        source = str(record.get('result_available_source') or '').strip()
        if not record.get('game_id') or stamp is None or not source or source == 'assumed_lag':
            continue
        rows.append({
            'game_id': str(record['game_id']),
            'result_available_utc': stamp,
            'result_available_source': source,
            'home_score': _whole_cell(record.get('home_score')),
            'away_score': _whole_cell(record.get('away_score')),
        })
    return rows


def merge_ledgers(parts: list[list[dict]]) -> list[dict]:
    """Keep the earliest observed timestamp for each game. Never invent one."""
    best = {}
    for part in parts:
        for row in part:
            previous = best.get(row['game_id'])
            if previous is None or row['result_available_utc'] < previous['result_available_utc']:
                best[row['game_id']] = row
    return [best[key] for key in sorted(best)]


def observe_transitions(previous: list[dict], current: list[dict], as_of: datetime) -> list[dict]:
    """Record a final only when this cache watched it change from unscored to final.

    A game that is already final the first time it appears stays untimed. That
    is the historical backfill. Stamping it with this run's clock would pretend
    we knew the result on the day we first downloaded the old season.
    """
    prior = {game['game_id']: game for game in previous}
    found = []
    for game in current:
        if game.get('home_score') is None or game.get('away_score') is None:
            continue
        old = prior.get(game['game_id'])
        if old is None or old.get('home_score') is not None:
            continue
        found.append({
            'game_id': game['game_id'],
            'result_available_utc': as_of,
            'result_available_source': 'feature_build_first_seen',
            'home_score': game['home_score'],
            'away_score': game['away_score'],
        })
    return found


def apply_observations(games: list[dict], ledger: list[dict]) -> int:
    """Copy observed timestamps onto games whose scores still match. Returns conflicts."""
    by_id = {row['game_id']: row for row in ledger}
    conflicts = 0
    for game in games:
        obs = by_id.get(game['game_id'])
        if obs is None:
            game['result_available_utc'] = None
            game['result_available_source'] = None
            continue
        if obs.get('home_score') != game.get('home_score') or obs.get('away_score') != game.get('away_score'):
            game['result_available_utc'] = None
            game['result_available_source'] = None
            conflicts += 1
            continue
        game['result_available_utc'] = obs['result_available_utc']
        game['result_available_source'] = obs['result_available_source']
    return conflicts


def write_ledger(path: Path, ledger: list[dict]) -> None:
    rows = [{
        'game_id': row['game_id'],
        'result_available_utc': odds.iso(row['result_available_utc']),
        'result_available_source': row['result_available_source'],
        'home_score': '' if row.get('home_score') is None else int(row['home_score']),
        'away_score': '' if row.get('away_score') is None else int(row['away_score']),
    } for row in ledger]
    frame = pd.DataFrame(rows, columns=LEDGER_COLUMNS)
    path.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(path, index=False)


def dataset_dir(out_dir: Path, dataset: str, assumed_lag_hours: float | None) -> Path:
    if dataset == VERIFIED:
        return out_dir / 'verified_timing'
    return out_dir / 'historical_research' / f'lag_{int(assumed_lag_hours)}h'


def prior_final_counts(games: list[dict]) -> dict:
    """How many earlier finals each side has on the schedule, ignoring timing."""
    by_team = defaultdict(list)
    for game in games:
        by_team[game['home']].append(game)
        by_team[game['away']].append(game)
    counts = defaultdict(dict)
    for team, rows in by_team.items():
        rows.sort(key=lambda game: (game['starts_at'], game['game_id']))
        seen = 0
        for game in rows:
            side = 'home' if game['home'] == team else 'away'
            counts[game['game_id']][side] = seen
            if game.get('home_score') is not None and game.get('away_score') is not None:
                seen += 1
    return counts


def input_loss(features: pd.DataFrame, games: list[dict]) -> dict:
    """Rows that have an earlier final on the schedule but the timing rule blocked it."""
    counts = prior_final_counts(games)
    schedule = features[features['row_kind'] == 'schedule'] if len(features) else features
    elo_blocked = 0
    form_blocked = 0
    elo_partial = 0
    form_partial = 0
    for record in schedule.itertuples(index=False):
        prior = counts.get(record.game_id, {})
        home_prior = prior.get('home', 0)
        away_prior = prior.get('away', 0)
        home_elo_n = int(record.home_elo_games or 0)
        away_elo_n = int(record.away_elo_games or 0)
        home_form_n = int(record.home_form_games or 0)
        away_form_n = int(record.away_form_games or 0)
        if (home_prior > 0 and home_elo_n == 0) or (away_prior > 0 and away_elo_n == 0):
            elo_blocked += 1
        elif (home_prior > home_elo_n) or (away_prior > away_elo_n):
            elo_partial += 1
        home_form_missing = home_prior > 0 and _missing(record.home_form)
        away_form_missing = away_prior > 0 and _missing(record.away_form)
        if home_form_missing or away_form_missing:
            form_blocked += 1
        elif (home_prior > 0 and home_form_n < min(10, home_prior)) or (away_prior > 0 and away_form_n < min(10, away_prior)):
            form_partial += 1
    return {
        'schedule_rows': int(len(schedule)),
        'elo_blocked': elo_blocked,
        'elo_partial': elo_partial,
        'form_blocked': form_blocked,
        'form_partial': form_partial,
    }


def finals_without_observation(games: list[dict]) -> dict:
    by_season = {}
    for game in games:
        if game.get('home_score') is None or game.get('away_score') is None:
            continue
        bucket = by_season.setdefault(int(game['season']), {'finals': 0, 'missing_observed_time': 0})
        bucket['finals'] += 1
        if not isinstance(game.get('result_available_utc'), datetime):
            bucket['missing_observed_time'] += 1
    return dict(sorted(by_season.items()))


def seasons_to_fetch(cached: list[dict], years: list[int], refresh: bool, refresh_all: bool) -> list[int]:
    if not refresh and not refresh_all:
        return []
    have = Counter(game['season'] for game in cached)
    if refresh_all or not cached:
        return list(years)
    latest = years[-1]
    return [year for year in years if year == latest or have[year] == 0]


def cache_coverage(games: list[dict]) -> dict:
    by_season = Counter(game['season'] for game in games)
    final = Counter(game['season'] for game in games if game.get('home_score') is not None)
    neutral = sum(1 for game in games if game.get('neutral') == 1)
    fallback = sum(1 for game in games if game.get('local_source') == 'eastern_fallback')
    cities = sorted({
        norm_city(game.get('city')) or '(blank)'
        for game in games if game.get('local_source') == 'eastern_fallback'
    })
    unknown_neutral = sum(1 for game in games if game.get('neutral') not in (0, 1))
    return {
        'seasons': dict(sorted(by_season.items())),
        'final': dict(sorted(final.items())),
        'games': len(games),
        'final_games': sum(final.values()),
        'neutral': neutral,
        'fallback_dates': fallback,
        'fallback_cities': cities,
        'unknown_neutral': unknown_neutral,
    }


def replay_pregame(games: list[dict], kind: str) -> list[dict]:
    """Tip order, no result lag. Isolates the rating formula from the cutoff rule."""
    ratings: dict[str, float] = {}
    last_season: dict[str, int] = {}
    keep = SEASON_KEEP if kind == 'research' else SITE_SEASON_KEEP
    delta_fn = research_delta if kind == 'research' else site_delta
    home_adv = HOME_ADV if kind == 'research' else SITE_HOME_ADV
    rows = []
    ordered = sorted(games, key=lambda game: (game['starts_at'], game['game_id']))
    for game in ordered:
        def pre(team, season, _ratings=ratings, _last=last_season):
            rating = _ratings.get(team, START_ELO)
            if team in _last and _last[team] != season:
                rating = START_ELO + (rating - START_ELO) * keep
            return rating

        home_elo = pre(game['home'], game['season'])
        away_elo = pre(game['away'], game['season'])
        neutral = 1 if game.get('neutral') else 0
        hca = 0.0 if neutral else home_adv
        rows.append({
            'game_id': game['game_id'],
            'starts_at': game['starts_at'],
            'season': game['season'],
            'home': game['home'],
            'away': game['away'],
            'neutral': neutral,
            'home_elo': home_elo,
            'away_elo': away_elo,
            'home_win': expected_win(home_elo + hca - away_elo),
        })
        if game.get('home_score') is None or game.get('away_score') is None:
            continue
        delta = delta_fn(home_elo, away_elo, game['home_score'], game['away_score'], neutral)
        if delta is None:
            continue
        ratings[game['home']] = home_elo + delta
        ratings[game['away']] = away_elo - delta
        last_season[game['home']] = game['season']
        last_season[game['away']] = game['season']
    return rows


def load_hist(path: Path):
    data = json.loads(path.read_text(encoding='utf-8'))
    games = []
    skipped = 0
    for row in data['g']:
        home_abbr, away_abbr = row[8], row[9]
        if home_abbr not in SITE_ABBR or away_abbr not in SITE_ABBR:
            skipped += 1
            continue
        games.append({
            'game_id': f'espn:nba:{row[0]}',
            'starts_at': datetime.fromtimestamp(int(row[1]), timezone.utc),
            'season': int(row[2]),
            'home': SITE_ABBR[home_abbr],
            'away': SITE_ABBR[away_abbr],
            'home_score': int(row[5]),
            'away_score': int(row[6]),
            'neutral': 1 if row[7] else 0,
        })
    games.sort(key=lambda game: (game['starts_at'], game['game_id']))
    return games, str(data.get('through')), skipped, len(data['g'])


def _mae(values: list[float]) -> float:
    if not values:
        return math.nan
    return float(np.mean(np.abs(np.array(values, dtype=float))))


def parity_report(hist_path: Path, our_games: list[dict], features: pd.DataFrame) -> str:
    if not hist_path.exists():
        return f'Elo parity: {hist_path} is not in this checkout, so no comparison was run.'
    hist_games, through, skipped, raw_count = load_hist(hist_path)
    research = {row['game_id']: row for row in replay_pregame(hist_games, 'research')}
    site = {row['game_id']: row for row in replay_pregame(hist_games, 'site')}
    recent_ids = [game['game_id'] for game in hist_games[-200:]]
    home_gap, away_gap, win_gap, signed = [], [], [], []
    for game_id in recent_ids:
        left = research[game_id]
        right = site[game_id]
        home_gap.append(left['home_elo'] - right['home_elo'])
        away_gap.append(left['away_elo'] - right['away_elo'])
        win_gap.append(left['home_win'] - right['home_win'])
        signed.append(left['home_elo'] - right['home_elo'])
    first = hist_games[-200]['starts_at'] if hist_games else None
    last = hist_games[-1]['starts_at'] if hist_games else None

    our_by_id = {game['game_id']: game for game in our_games}
    score_mismatch = 0
    missing_from_cache = 0
    compared = 0
    feature_home, feature_away = [], []
    schedule = features[features['row_kind'] == 'schedule'] if len(features) else features
    feature_by_id = {row.game_id: row for row in schedule.itertuples(index=False)} if len(schedule) else {}
    for game in hist_games[-200:]:
        ours = our_by_id.get(game['game_id'])
        if ours is None:
            missing_from_cache += 1
            continue
        if ours.get('home_score') != game['home_score'] or ours.get('away_score') != game['away_score']:
            score_mismatch += 1
        feature = feature_by_id.get(game['game_id'])
        site_row = site[game['game_id']]
        if feature is None or _missing(feature.home_elo):
            continue
        feature_home.append(float(feature.home_elo) - site_row['home_elo'])
        feature_away.append(float(feature.away_elo) - site_row['away_elo'])
        compared += 1

    full_mismatch = 0
    hist_only = 0
    in_both = 0
    for game in hist_games:
        ours = our_by_id.get(game['game_id'])
        if ours is None:
            hist_only += 1
            continue
        in_both += 1
        if ours.get('home_score') != game['home_score'] or ours.get('away_score') != game['away_score']:
            full_mismatch += 1

    lines = [
        'Elo parity',
        '',
        'Verdict\'s live NBA Elo is dist/model/specialists.js, seeded from dist/models/hist_nba.json.',
        'That code uses K 20, home court 100, a one-third pull back to 1500 at a new season,',
        'and a log margin multiplier: ln(|margin|+1) * 2.2 / (|elo diff| * 0.001 + 2.2).',
        'This research file uses the frozen constants: K 20, home court 55, a 25% pull back to 1500,',
        'and the FiveThirtyEight NBA margin multiplier. The site model was not changed.',
        '',
        f'History file through {through}: {raw_count} games, {skipped} exhibition games left out of both replays.',
        'Exhibition games in that file use non-franchise names, so leaving them out does not move franchise ratings.',
        'Both formulas were replayed on the remaining games in listed-tip order, with no 3-hour lag.',
        'That isolates the formula. It is not the lagged rating stored on the feature rows.',
        '',
        f'Last 200 franchise games in the history file'
        + (f', {odds.iso(first)} through {odds.iso(last)}.' if first and last else '.'),
        f'  Mean absolute home Elo gap (research minus site): {_mae(home_gap):.2f}',
        f'  Mean absolute away Elo gap: {_mae(away_gap):.2f}',
        f'  Mean signed home Elo gap (research minus site): {float(np.mean(signed)):.2f}',
        f'  Mean absolute home win-probability gap, each model using its own home court: {_mae(win_gap):.4f}',
        '',
        'Verified feature rows versus the site formula on those same 200 games:',
        f'  Overlapping rows compared: {compared}',
        f'  History games in that window missing from the ESPN cache: {missing_from_cache}',
        f'  History games in that window whose final score differs from ESPN: {score_mismatch}',
        '  Verified rows use a result only when result_available_utc was recorded.',
        '  Until a final is first seen by this pipeline, those rows stay at the 1500 start.',
        '  The number below is that gap. It is not the formula difference printed above.',
        f'  Mean absolute home Elo gap (verified feature file minus site): {_mae(feature_home):.2f}',
        f'  Mean absolute away Elo gap: {_mae(feature_away):.2f}',
        '',
        f'Full history overlap with the ESPN cache: {in_both} games share an ESPN id.',
        f'  History games with no ESPN cache row: {hist_only}',
        f'  Shared games whose final score differs: {full_mismatch}',
    ]
    hist_ids = {game['game_id'] for game in hist_games}
    hist_end = hist_games[-1]['starts_at'] if hist_games else None
    extra = [
        game for game in our_games
        if hist_end is not None and game['starts_at'] <= hist_end and game['game_id'] not in hist_ids
        and game.get('home_score') is not None
    ]
    if extra:
        lines.append(
            f'ESPN lists {len(extra)} final games on or before the history file\'s last tip that the history file does not contain.'
        )
        lines.append('Those games stay in the feature file. The formula replay above does not use them, because it follows the history file.')
    return '\n'.join(lines) + '\n'


def form_report(features: pd.DataFrame) -> str:
    schedule = features[features['row_kind'] == 'schedule'] if len(features) else features
    lines = ['verified_timing form missingness. Form is blank when no earlier result has an observed timestamp.']
    if not len(schedule):
        lines.append('  No schedule rows.')
        return '\n'.join(lines)
    def share(part, mask):
        return float(mask.mean()) if len(part) else math.nan
    for season, part in schedule.groupby('season'):
        either = part['home_form'].isna() | part['away_form'].isna()
        short = (part['home_form_games'] < 10) | (part['away_form_games'] < 10)
        lines.append(
            f'  Season {int(season)}: {len(part)} games, '
            f'{share(part, either):.1%} with home or away form missing, '
            f'{share(part, short):.1%} with fewer than 10 form games on a side.'
        )
    either = schedule['home_form'].isna() | schedule['away_form'].isna()
    lines.append(f'  All schedule rows: {share(schedule, either):.1%} with any form missing ({int(either.sum())} of {len(schedule)}).')
    return '\n'.join(lines)


def sample_rows(features: pd.DataFrame, limit: int = 3, as_of: datetime | None = None) -> str:
    schedule = features[features['row_kind'] == 'schedule'].copy()
    if not len(schedule):
        return 'Sample rows: none.'
    pool = schedule
    if as_of is not None:
        past = schedule[schedule['starts_at_utc'] <= odds.iso(as_of)]
        if len(past):
            pool = past
    pool = pool.sort_values(['starts_at_utc', 'game_id'])
    picked = []
    neutral = pool[pool['neutral'] == 1]
    if len(neutral):
        picked.append(neutral.iloc[-1])
    usable = pool[pool['home_form'].notna() & pool['away_form'].notna()]
    for _, row in usable.tail(8).iloc[::-1].iterrows():
        if any(existing.game_id == row.game_id for existing in picked):
            continue
        picked.append(row)
        if len(picked) >= limit:
            break
    lines = ['Sample schedule rows (no scores, no prices):']
    fields = [
        'game_id', 'season', 'cutoff_at_utc', 'game_date_local', 'home_team', 'away_team', 'neutral',
        'home_elo', 'away_elo', 'elo_diff', 'home_elo_games', 'away_elo_games',
        'home_form', 'away_form', 'form_diff', 'home_form_games', 'away_form_games',
        'home_sos', 'away_sos', 'sos_diff',
        'home_rest_days', 'away_rest_days', 'home_b2b', 'away_b2b',
    ]
    for row in picked[:limit]:
        parts = []
        for field in fields:
            value = row[field]
            if _missing(value):
                text = ''
            elif field in ('home_elo', 'away_elo', 'elo_diff', 'home_form', 'away_form', 'form_diff', 'home_sos', 'away_sos', 'sos_diff'):
                text = f'{float(value):.2f}'
            else:
                text = str(value)
            parts.append(f'{field}={text}')
        lines.append('  ' + ' '.join(parts))
    market = features[features['row_kind'] == 'market'] if len(features) else features
    if len(market):
        lines.append('Sample market row (joins to nba_quotes.csv on game_id and snapshot_at_utc):')
        show = market.sort_values(['starts_at_utc', 'game_id']).iloc[0]
        extra = ['snapshot_at_utc', 'row_kind']
        parts = []
        for field in extra + fields:
            value = show[field]
            if _missing(value):
                text = ''
            elif field in ('home_elo', 'away_elo', 'elo_diff', 'home_form', 'away_form', 'form_diff', 'home_sos', 'away_sos', 'sos_diff'):
                text = f'{float(value):.2f}'
            else:
                text = str(value)
            parts.append(f'{field}={text}')
        lines.append('  ' + ' '.join(parts))
    return '\n'.join(lines)


def build_summary(games, features, quotes, coverage, quote_files, odds_note, build_stats) -> str:
    schedule_n = int((features['row_kind'] == 'schedule').sum()) if len(features) else 0
    market_n = int((features['row_kind'] == 'market').sum()) if len(features) else 0
    lines = [
        'NBA feature build',
        '  Seasons: ' + ', '.join(
            '{} ({} games, {} final)'.format(year, count, coverage['final'].get(year, 0))
            for year, count in coverage['seasons'].items()
        ),
        f"  Games in cache: {coverage['games']} ({coverage['final_games']} with a final score, {coverage['neutral']} neutral-site).",
        f"  Local dates using the Eastern fallback: {coverage['fallback_dates']}"
        + (f" cities: {', '.join(coverage['fallback_cities'])}" if coverage['fallback_cities'] else '.'),
        f"  Games with no neutral-site flag: {coverage['unknown_neutral']}.",
        f"  Feature rows: {len(features)} ({schedule_n} schedule, {market_n} market).",
        f"  Quote rows: {len(quotes)}.",
        f"  Rating updates skipped for a missing neutral flag: {build_stats['skipped_neutral']}.",
        f"  Rating updates skipped for a non-positive margin denominator: {build_stats['skipped_multiplier']}.",
        f"  Results that arrived before their own schedule snapshot: {build_stats['missing_snapshot']}.",
        f"  {odds_note}",
        f"  Odds quote files read: {quote_files}. Market games: {build_stats['quotes'].get('market_games', 0)}.",
    ]
    if len(quotes):
        counts = quotes.groupby('venue').size().sort_values(ascending=False)
        lines.append('  Quote venues: ' + ', '.join(f'{name} {int(count)}' for name, count in counts.items()))
        if 'polymarket_intl' not in set(counts.index):
            lines.append('  polymarket_intl is not in the saved snapshots.')
    interesting = ('inside_60_minutes', 'unmatched', 'ambiguous', 'missing_time', 'price_conflicts', 'id_team_conflict')
    for key in interesting:
        if build_stats['quotes'].get(key):
            lines.append(f"  Quote rows {key.replace('_', ' ')}: {build_stats['quotes'][key]}.")
    return '\n'.join(lines)


def forbidden_feature_columns(frame: pd.DataFrame) -> list[str]:
    banned = ('score', 'odds', 'price', 'closing', 'implied', 'bid', 'ask')
    return [column for column in frame.columns if any(word in column.lower() for word in banned)]


def run(args) -> int:
    games_path = Path(args.games)
    out_dir = Path(args.out_dir)
    today = date.fromisoformat(args.today) if args.today else datetime.now(EASTERN).date()
    years = season_years(today)
    cached = load_games(games_path)
    fetch_years = seasons_to_fetch(cached, years, args.refresh, args.refresh_all)
    fetched_stats = Counter()
    if fetch_years:
        try:
            fetched, fetched_stats = fetch_seasons(fetch_years)
        except Exception as exc:
            print(f'ESPN fetch failed: {exc}', file=sys.stderr)
            print('The existing cache was left unchanged.', file=sys.stderr)
            return 1
        by_season = defaultdict(list)
        for game in fetched:
            by_season[game['season']].append(game)
        replaced = set()
        kept = []
        cached_counts = Counter(game['season'] for game in cached)
        for year in fetch_years:
            incoming = by_season.get(year, [])
            if not incoming and cached_counts[year]:
                print(f'Season {year} came back empty. Keeping the cached games.', flush=True)
                continue
            replaced.add(year)
        for game in cached:
            if game['season'] not in replaced:
                kept.append(game)
        games = kept + [game for game in fetched if game['season'] in replaced]
        games.sort(key=lambda game: (game['starts_at'], game['game_id']))
    elif not cached:
        print('No games cache. Re-run with --refresh to read the ESPN schedule.', file=sys.stderr)
        return 1
    else:
        games = cached
        print(f'Using cached schedule {games_path} ({len(games)} games). Pass --refresh to update the current season.', flush=True)

    as_of = odds.parse_time(args.as_of) if args.as_of else datetime.now(timezone.utc)
    if as_of is None:
        print('The run time was not a valid ISO timestamp.', file=sys.stderr)
        return 1

    ledger_parts = [load_ledger(out_dir / 'result_first_seen.csv')]
    odds_path = Path(args.odds_history) if args.odds_history else None
    if odds_path is not None and odds_path.exists():
        ledger_parts.append(load_ledger(odds_path / 'odds' / 'nba' / 'finals_first_seen.csv'))
    fresh = observe_transitions(cached, games, as_of)
    ledger = merge_ledgers(ledger_parts + [fresh])
    conflicts = apply_observations(games, ledger)
    write_ledger(out_dir / 'result_first_seen.csv', ledger)

    coverage = cache_coverage(games)
    if odds_path is None:
        odds_note = 'No odds-history directory was passed. Market rows were not built.'
        quote_rows, quote_files = [], 0
    elif not odds_path.exists():
        odds_note = f'{odds_path} does not exist. Market rows were not built.'
        quote_rows, quote_files = [], 0
    else:
        quote_rows, quote_files = read_quote_rows(odds_path)
        if quote_files == 0:
            odds_note = 'The odds-history checkout has no odds/nba/quotes files yet. The quote table is headers only.'
        else:
            odds_note = f'Read {len(quote_rows)} quote rows from {quote_files} odds/nba/quotes files. Closing lines were not read.'

    specs = [(VERIFIED, None)] + [(HISTORICAL, hours) for hours in SENSITIVITY_LAG_HOURS]
    built = []
    verified_features = None
    verified_quotes = None
    verified_stats = None
    for dataset, hours in specs:
        features, quotes, build_stats = build_feature_frame(
            games, quote_rows, dataset=dataset, assumed_lag_hours=hours, as_of=as_of,
        )
        banned = forbidden_feature_columns(features)
        if banned:
            print(f'Refusing to write feature columns that carry scores or prices: {banned}', file=sys.stderr)
            return 1
        require_single_dataset(features)
        require_single_dataset(quotes)
        if dataset == HISTORICAL and features['result_available_utc'].notna().any() if 'result_available_utc' in features.columns else False:
            print('Refusing to write an assumed lag into result_available_utc.', file=sys.stderr)
            return 1
        features = features.sort_values(['starts_at_utc', 'game_id', 'cutoff_at_utc', 'row_kind']).reset_index(drop=True)
        folder = dataset_dir(out_dir, dataset, hours)
        write_frame(features, folder / 'nba_features.csv', FEATURE_COLUMNS)
        write_frame(quotes, folder / 'nba_quotes.csv', QUOTE_COLUMNS)
        label = VERIFIED if dataset == VERIFIED else f'{HISTORICAL} assumed_lag={int(hours)}h'
        built.append((label, features))
        if dataset == VERIFIED:
            verified_features, verified_quotes, verified_stats = features, quotes, build_stats

    for legacy in (out_dir / 'nba_features.csv', out_dir / 'nba_quotes.csv'):
        if legacy.exists():
            legacy.unlink()
    write_frame(games_frame(games), games_path, GAME_COLUMNS)

    parity = parity_report(Path(args.hist), games, verified_features)
    (out_dir / 'elo_parity.txt').write_text(parity, encoding='utf-8')
    summary = '\n'.join([
        build_summary(games, verified_features, verified_quotes, coverage, quote_files, odds_note, verified_stats),
        f'  Newly observed finals this run: {len(fresh)}. Score conflicts with the ledger: {conflicts}.',
        f'  Run time used only as an upper bound and as the clock for a newly flipped final: {odds.iso(as_of)}.',
        '',
        timing_report(games, built),
        '',
        form_report(verified_features),
        '',
        sample_rows(verified_features, as_of=as_of),
        '',
        parity,
    ])
    if fetched_stats:
        summary += 'ESPN skip counts: ' + ', '.join(f'{key}={value}' for key, value in sorted(fetched_stats.items())) + '\n'
    print(summary, flush=True)
    (out_dir / 'build_report.txt').write_text(summary, encoding='utf-8')
    return 0


def timing_report(games: list[dict], built: list[tuple[str, pd.DataFrame]]) -> str:
    missing = finals_without_observation(games)
    total_final = sum(bucket['finals'] for bucket in missing.values())
    total_missing = sum(bucket['missing_observed_time'] for bucket in missing.values())
    lines = [
        'Finals lacking an observed result_available_utc',
        f'  {total_missing} of {total_final} finals have no recorded first-seen time.',
    ]
    for season, bucket in missing.items():
        lines.append(
            f"  Season {season}: {bucket['missing_observed_time']} of {bucket['finals']} finals lack an observed timestamp."
        )
    lines.append('  verified_timing excludes every one of those results. The time is left blank. It is not filled with a lag.')
    lines.append('')
    lines.append('Prediction rows that lose inputs because the timing rule blocks an earlier final:')
    for label, features in built:
        loss = input_loss(features, games)
        lines.append(
            f"  {label}: {loss['elo_blocked']} of {loss['schedule_rows']} schedule rows lose Elo inputs "
            f"on a side that has an earlier final; {loss['elo_partial']} lose some but not all; "
            f"{loss['form_blocked']} lose form entirely on such a side; {loss['form_partial']} keep a shorter form."
        )
    lines.append('  historical_research lag hours are an assumption (availability_basis=assumed_lag). They are not observed times.')
    return '\n'.join(lines)


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Build NBA pregame features and a separate quote table.')
    parser.add_argument('--games', default='data/nba/games.csv')
    parser.add_argument('--out-dir', default='data/nba')
    parser.add_argument('--hist', default='dist/models/hist_nba.json')
    parser.add_argument('--odds-history', default='', help='Checkout of the odds-history branch. Empty skips market rows.')
    parser.add_argument('--refresh', action='store_true', help='Refetch the current season, and any target season missing from the cache.')
    parser.add_argument('--refresh-all', action='store_true', help='Refetch every target season.')
    parser.add_argument('--today', default='', help='Eastern date YYYY-MM-DD used to choose seasons. Default is today.')
    parser.add_argument('--as-of', default='', help='Run time as an ISO timestamp. Default is now. Caps information; does not move past cutoffs.')
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    try:
        return run(args)
    except RuntimeError as exc:
        print(f'feature build failed: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
