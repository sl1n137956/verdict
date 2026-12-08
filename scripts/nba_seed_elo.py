#!/usr/bin/env python3
"""Frozen NBA Elo seeds and the only way those seeds are allowed to move.

The 24-hour seed is the primary baseline. The 6-hour seed and the 1500
control are checks. Nothing in this module promotes a check because it
scored better.

A seed file is written once. A game id inside that seed's own included set
is never applied again, even if the game later receives an observed
result_available_utc. The 6-hour seed and the 24-hour seed keep separate sets.

Python 3.11+. Uses the Elo constants and RatingBook in build_nba_features.py.
"""

from __future__ import annotations

import copy
import hashlib
import json
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

import build_nba_features as feat
import collect_odds as odds


PRIMARY_VARIANT = 'new_elo_seed24'
CHECK_VARIANTS = ('new_elo_seed6', 'new_elo_1500')

# Dec 4, 2026 finals (local date). They are in the 6-hour seed and not in the
# frozen 24-hour seed. Both finals were first observed at 3:26 AM PT on Dec 5
# (result_available_utc 2026-12-05T11:26:02Z), before the freeze, but fell
# outside the primary seed's 24-hour assumed-availability cutoff. The 24-hour
# seed can never apply them. The seed files themselves are not edited for this list.
SEED24_NEVER_APPLIED = (
    'espn:nba:401909450',
    'espn:nba:401909451',
)
ALL_VARIANTS = (PRIMARY_VARIANT, 'new_elo_seed6', 'new_elo_1500')

# Fixed sentence. Reports and seed files repeat it so a better early score
# cannot be read as a change of baseline.
PRIMARY_BASELINE_STATEMENT = (
    'The primary baseline is the frozen 24-hour seed (new_elo_seed24). '
    'The 6-hour seed and the 1500 control are checks. '
    'A better score does not promote a check.'
)

ASSUMED_TIMING_LABEL = (
    'Inputs used assumed timing. The dataset is historical_research and '
    'timing_basis is assumed_lag. The lag was added to the listed tip. '
    'It is not an observed result_available_utc.'
)

CONTROL_TIMING_LABEL = (
    'This control applied no results. Every team starts at 1500 and its '
    'included game set is empty. The primary seed and the 6-hour seed were '
    'built from inputs that used assumed timing (historical_research, '
    'timing_basis assumed_lag). This control is a check, not the baseline.'
)

VARIANTS = {
    'new_elo_seed24': {
        'comparison_role': 'primary_baseline',
        'check_name': None,
        'assumed_lag_hours': 24,
        'kind': 'assumed',
    },
    'new_elo_seed6': {
        'comparison_role': 'check',
        'check_name': 'sensitivity_6h',
        'assumed_lag_hours': 6,
        'kind': 'assumed',
    },
    'new_elo_1500': {
        'comparison_role': 'check',
        'check_name': 'control_1500',
        'assumed_lag_hours': None,
        'kind': 'control',
    },
}

ELO_SETTINGS = {
    'start_elo': feat.START_ELO,
    'home_adv': feat.HOME_ADV,
    'neutral_home_adv': 0.0,
    'k_factor': feat.K_FACTOR,
    'season_keep': feat.SEASON_KEEP,
    'points_per_elo': feat.POINTS_PER_ELO,
    'mov_multiplier': 'fivethirtyeight_nba_2015',
    'form_games': feat.FORM_GAMES,
    'half_life_days': feat.HALF_LIFE_DAYS,
    'cutoff_minutes': feat.CUTOFF_MINUTES,
}


class SeedFrozenError(FileExistsError):
    """Raised when a frozen seed would be overwritten."""


def repo_root() -> Path:
    return Path(__file__).resolve().parents[1]


def as_utc(value: datetime) -> datetime:
    return odds.as_utc(value)


def parse_time(value):
    return odds.parse_time(value)


def dump_float(value) -> str:
    """Shortest round-trip decimal, so a saved rating reloads as the same text."""
    return format(float(value), '.17g')


def canonical_bytes(payload) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('utf-8')


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def sha256_payload(payload) -> str:
    return sha256_bytes(canonical_bytes(payload))


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open('rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def git_head_sha(root: Path | None = None) -> str:
    """The commit that was checked out when the seed was frozen. Never invented."""
    root = root or repo_root()
    try:
        out = subprocess.check_output(
            ['git', 'rev-parse', 'HEAD'],
            cwd=root,
            stderr=subprocess.DEVNULL,
        )
    except (subprocess.CalledProcessError, FileNotFoundError) as exc:
        raise RuntimeError('the seed needs the git SHA of the checkout, and git did not return one') from exc
    text = out.decode().strip()
    if len(text) != 40 or any(ch not in '0123456789abcdef' for ch in text):
        raise RuntimeError(f'git returned an unexpected SHA: {text!r}')
    return text


def model_version() -> str:
    return sha256_payload(ELO_SETTINGS)


def franchise_ids() -> list[str]:
    return sorted(set(feat.ESPN_ABBR.values()))


def current_season(moment: datetime) -> int:
    return feat.season_years(as_utc(moment).astimezone(feat.EASTERN).date())[-1]


def _team_row(elo, games: int, season: int) -> dict:
    return {'elo': dump_float(elo), 'games': int(games), 'season': int(season)}


def ratings_blob(state: dict) -> dict:
    """Ratings and this state's own included ids. Used for byte-identical checks."""
    teams = {}
    for team in sorted(state['teams']):
        row = state['teams'][team]
        elo = row['elo'] if isinstance(row['elo'], str) else dump_float(row['elo'])
        teams[team] = {'elo': elo, 'games': int(row['games']), 'season': int(row['season'])}
    return {
        'variant': state['variant'],
        'included_game_ids': sorted(str(game_id) for game_id in state['included_game_ids']),
        'teams': teams,
    }


def _blank_state(variant: str, seed_version: str, teams: dict, included: list[str], cutoff: datetime) -> dict:
    spec = VARIANTS[variant]
    return {
        'variant': variant,
        'comparison_role': spec['comparison_role'],
        'check_name': spec['check_name'],
        'auto_promote': False,
        'seed_version': seed_version,
        'assumed_lag_hours': spec['assumed_lag_hours'],
        'included_game_ids': sorted(set(included)),
        'teams': {team: dict(teams[team]) for team in sorted(teams)},
        'updated_through_utc': odds.iso(cutoff),
    }


def book_from_state(state: dict) -> feat.RatingBook:
    book = feat.RatingBook()
    book.dataset = feat.VERIFIED
    book.assumed_lag_hours = None
    for team, row in state['teams'].items():
        book.elo[team] = float(row['elo'])
        book.games[team] = int(row['games'])
        book.season[team] = int(row['season'])
    return book


def _state_from_book(variant: str, seed_version: str, book: feat.RatingBook,
                     included: set[str], cutoff: datetime) -> dict:
    season = current_season(cutoff)
    teams = {}
    for team, elo in book.elo.items():
        teams[team] = _team_row(elo, book.games.get(team, 0), book.season.get(team, season))
    for team in franchise_ids():
        teams.setdefault(team, _team_row(feat.START_ELO, 0, season))
    return _blank_state(variant, seed_version, teams, sorted(included), cutoff)


def _apply_succeeded(book: feat.RatingBook, game: dict) -> bool:
    home_games = book.games.get(game['home'], 0)
    book.apply(game)
    return book.games.get(game['home'], 0) == home_games + 1


def replay_assumed(games: list[dict], variant: str, cutoff: datetime) -> dict:
    """Replay historical_research Elo up to cutoff. cutoff is exclusive.

    Only finals whose assumed gate (listed tip plus this variant's lag) is
    strictly before cutoff are included. The included ids belong to this
    variant alone.
    """
    spec = VARIANTS[variant]
    if spec['kind'] != 'assumed':
        raise ValueError(f'{variant} is not an assumed-lag seed')
    lag = spec['assumed_lag_hours']
    cutoff = as_utc(cutoff)
    book = feat.RatingBook()
    book.dataset = feat.HISTORICAL
    book.assumed_lag_hours = lag
    book.as_of = cutoff
    pending = []
    for game in games:
        if game.get('home_score') is None or game.get('away_score') is None:
            continue
        if game.get('neutral') not in (0, 1):
            continue
        gate = feat.gate_time(game, feat.HISTORICAL, lag)
        if not isinstance(gate, datetime) or as_utc(gate) >= cutoff:
            continue
        copied = dict(game)
        copied.pop('result_available_utc', None)
        copied['_snap'] = None
        copied['_gate'] = as_utc(gate)
        pending.append(copied)
    by_id = {}
    for game in pending:
        by_id[str(game['game_id'])] = game
    events = []
    for game in by_id.values():
        # Same pregame instant as the feature builder: listed tip minus 60 minutes.
        tip_cut = as_utc(game['starts_at']) - timedelta(minutes=feat.CUTOFF_MINUTES)
        events.append((tip_cut, 0, str(game['game_id'])))
        events.append((game['_gate'], 1, str(game['game_id'])))
    events.sort(key=lambda item: (item[0], item[1], item[2]))
    included = set()
    for _when, kind, game_id in events:
        game = by_id[game_id]
        if kind == 0:
            home_elo, _home_n = book.pregame(game['home'], game['season'])
            away_elo, _away_n = book.pregame(game['away'], game['season'])
            game['_snap'] = (home_elo, away_elo)
            continue
        if _apply_succeeded(book, game):
            included.add(game_id)
    return _state_from_book(variant, '', book, included, cutoff)


def control_state(cutoff: datetime, variant: str = 'new_elo_1500') -> dict:
    """Every franchise at 1500. No game is included."""
    cutoff = as_utc(cutoff)
    season = current_season(cutoff)
    teams = {team: _team_row(feat.START_ELO, 0, season) for team in franchise_ids()}
    return _blank_state(variant, '', teams, [], cutoff)


def advance(state: dict, games: list[dict], cutoff: datetime, as_of: datetime | None = None) -> dict:
    """Apply observed finals strictly before cutoff. Return a new state.

    A game id already in this state's included set is skipped, even when the
    row now has result_available_utc. A final with no observed timestamp is
    skipped. The input state is not mutated. Replaying the same finals is a
    no-op the second time.
    """
    cutoff = as_utc(cutoff)
    as_of = cutoff if as_of is None else as_utc(as_of)
    included = set(str(game_id) for game_id in state['included_game_ids'])
    pending = {}
    for game in games:
        game_id = str(game.get('game_id') or '')
        if not game_id or game_id in included or game_id in pending:
            continue
        if state.get('variant') == PRIMARY_VARIANT and game_id in SEED24_NEVER_APPLIED:
            continue
        if game.get('home_score') is None or game.get('away_score') is None:
            continue
        if game.get('neutral') not in (0, 1):
            continue
        gate = game.get('result_available_utc')
        if not isinstance(gate, datetime):
            continue
        gate = as_utc(gate)
        # Strictly before the row cutoff, and not after the run clock.
        if gate >= cutoff or gate > as_of:
            continue
        copied = dict(game)
        copied['game_id'] = game_id
        copied['result_available_utc'] = gate
        copied['_snap'] = None
        pending[game_id] = copied
    if not pending:
        return copy.deepcopy(state)

    book = book_from_state(state)
    book.dataset = feat.VERIFIED
    book.as_of = as_of
    events = []
    for game in pending.values():
        tip_cut = as_utc(game['starts_at']) - timedelta(minutes=feat.CUTOFF_MINUTES)
        events.append((tip_cut, 0, str(game['game_id'])))
        events.append((game['result_available_utc'], 1, str(game['game_id'])))
    events.sort(key=lambda item: (item[0], item[1], item[2]))
    applied = False
    for _when, kind, game_id in events:
        game = pending[game_id]
        if kind == 0:
            home_elo, _home_n = book.pregame(game['home'], game['season'])
            away_elo, _away_n = book.pregame(game['away'], game['season'])
            game['_snap'] = (home_elo, away_elo)
            continue
        if game.get('_snap') is None:
            home_elo, _home_n = book.pregame(game['home'], game['season'])
            away_elo, _away_n = book.pregame(game['away'], game['season'])
            game['_snap'] = (home_elo, away_elo)
        if _apply_succeeded(book, game):
            included.add(game_id)
            applied = True
    if not applied:
        return copy.deepcopy(state)
    updated = _state_from_book(state['variant'], state.get('seed_version') or '', book, included, cutoff)
    updated['comparison_role'] = state.get('comparison_role', updated['comparison_role'])
    updated['check_name'] = state.get('check_name', updated['check_name'])
    updated['auto_promote'] = False
    return updated


def rating_for(state: dict, team: str, season: int) -> float:
    """Pregame Elo for a forecast. Does not change the saved state."""
    row = state['teams'].get(team)
    if row is None:
        return float(feat.START_ELO)
    elo = float(row['elo'])
    if int(season) > int(row['season']):
        elo = feat.START_ELO + (elo - feat.START_ELO) * feat.SEASON_KEEP
    return elo


def home_win_probability(state: dict, home: str, away: str, season: int, neutral) -> float | None:
    if neutral not in (0, 1):
        return None
    if not home or not away:
        return None
    home_elo = rating_for(state, home, season)
    away_elo = rating_for(state, away, season)
    hca = 0.0 if neutral else feat.HOME_ADV
    return float(feat.expected_win(home_elo + hca - away_elo))


def probability_from_elos(home_elo, away_elo, neutral) -> float | None:
    if neutral not in (0, 1):
        return None
    try:
        home_elo = float(home_elo)
        away_elo = float(away_elo)
    except (TypeError, ValueError):
        return None
    hca = 0.0 if neutral else feat.HOME_ADV
    return float(feat.expected_win(home_elo + hca - away_elo))


def _seed_body(state: dict, *, frozen_utc: datetime, git_sha: str, schedule_hash: str,
               schedule_games: int) -> dict:
    variant = state['variant']
    spec = VARIANTS[variant]
    assumed = spec['kind'] == 'assumed'
    cutoff = odds.iso(frozen_utc)
    return {
        'schema': 1,
        'variant': variant,
        'comparison_role': spec['comparison_role'],
        'check_name': spec['check_name'],
        'auto_promote': False,
        'baseline_statement': PRIMARY_BASELINE_STATEMENT,
        'timing_label': ASSUMED_TIMING_LABEL if assumed else CONTROL_TIMING_LABEL,
        'inputs_used_assumed_timing': assumed,
        'dataset': feat.HISTORICAL if assumed else 'control',
        'timing_basis': feat.ASSUMED if assumed else 'none',
        'assumed_lag_hours': spec['assumed_lag_hours'],
        'seed_frozen_utc': cutoff,
        'data_cutoff_utc': cutoff,
        'input_data_version': {
            'git_sha': git_sha,
            'schedule_cache_path': 'data/nba/games.csv',
            'schedule_cache_sha256': schedule_hash,
        },
        'elo_settings': {
            key: dump_float(value) if isinstance(value, float) else value
            for key, value in ELO_SETTINGS.items()
        },
        'model_version': model_version(),
        'included_game_ids': list(state['included_game_ids']),
        'teams': {team: dict(state['teams'][team]) for team in sorted(state['teams'])},
        'counts': {
            'schedule_games': int(schedule_games),
            'included_games': len(state['included_game_ids']),
            'teams': len(state['teams']),
        },
    }


def attach_version(body: dict) -> dict:
    payload = dict(body)
    payload.pop('seed_version', None)
    version = sha256_payload(payload)
    payload['seed_version'] = version
    return payload


def build_seed_document(state: dict, *, frozen_utc: datetime, git_sha: str,
                        schedule_hash: str, schedule_games: int) -> dict:
    body = _seed_body(
        state,
        frozen_utc=frozen_utc,
        git_sha=git_sha,
        schedule_hash=schedule_hash,
        schedule_games=schedule_games,
    )
    return attach_version(body)


def verify_seed_document(document: dict) -> None:
    """Reject a seed whose stored hash does not match its contents."""
    version = document.get('seed_version')
    payload = dict(document)
    payload.pop('seed_version', None)
    expected = sha256_payload(payload)
    if version != expected:
        raise RuntimeError('seed_version does not match the seed contents')
    variant = document.get('variant')
    if variant not in VARIANTS:
        raise RuntimeError(f'unknown seed variant {variant}')
    spec = VARIANTS[variant]
    if document.get('comparison_role') != spec['comparison_role']:
        raise RuntimeError(f'{variant} has the wrong comparison role')
    if document.get('auto_promote') is not False:
        raise RuntimeError('auto_promote must stay false')
    if spec['comparison_role'] == 'primary_baseline' and variant != PRIMARY_VARIANT:
        raise RuntimeError('only the 24-hour seed is the primary baseline')
    if variant != PRIMARY_VARIANT and document.get('comparison_role') != 'check':
        raise RuntimeError('seed6 and the 1500 control must stay checks')
    included = document.get('included_game_ids')
    if not isinstance(included, list):
        raise RuntimeError('included_game_ids must be a list owned by this seed')
    if list(included) != sorted(included):
        raise RuntimeError('included_game_ids must be sorted')
    if spec['kind'] == 'control' and included:
        raise RuntimeError('the 1500 control must not include historical games')
    if spec['kind'] == 'assumed' and document.get('inputs_used_assumed_timing') is not True:
        raise RuntimeError('an assumed-lag seed must say that its inputs used assumed timing')
    if spec['kind'] == 'assumed' and document.get('timing_basis') != feat.ASSUMED:
        raise RuntimeError('an assumed-lag seed must be labeled assumed_lag')


def seed_path(directory: Path, variant: str) -> Path:
    if variant not in VARIANTS:
        raise ValueError(variant)
    return Path(directory) / f'{variant}.json'


def write_seed(path: Path, document: dict) -> None:
    """Write a seed once. A second write is an error and leaves the file untouched."""
    path = Path(path)
    verify_seed_document(document)
    if path.exists():
        raise SeedFrozenError(f'seed already frozen: {path}')
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = canonical_bytes(document) + b'\n'
    temporary = path.with_suffix(path.suffix + '.tmp')
    try:
        temporary.write_bytes(payload)
        temporary.replace(path)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def load_seed(path: Path) -> dict:
    document = json.loads(Path(path).read_text(encoding='utf-8'))
    verify_seed_document(document)
    return document


def state_from_seed(document: dict) -> dict:
    verify_seed_document(document)
    teams = {}
    for team, row in document['teams'].items():
        teams[team] = {
            'elo': row['elo'] if isinstance(row['elo'], str) else dump_float(row['elo']),
            'games': int(row['games']),
            'season': int(row['season']),
        }
    return {
        'variant': document['variant'],
        'comparison_role': document['comparison_role'],
        'check_name': document.get('check_name'),
        'auto_promote': False,
        'seed_version': document['seed_version'],
        'assumed_lag_hours': document.get('assumed_lag_hours'),
        'included_game_ids': list(document['included_game_ids']),
        'teams': teams,
        'updated_through_utc': document['data_cutoff_utc'],
    }


def save_state(path: Path, state: dict) -> None:
    """Persist a runtime rating state. This is not a seed and cannot replace one."""
    path = Path(path)
    if path.name in {f'{variant}.json' for variant in VARIANTS} and path.parent.name == 'seeds':
        raise SeedFrozenError(f'refusing to overwrite a seed with runtime state: {path}')
    blob = {
        'schema': 1,
        'variant': state['variant'],
        'comparison_role': state.get('comparison_role'),
        'check_name': state.get('check_name'),
        'auto_promote': False,
        'seed_version': state.get('seed_version'),
        'assumed_lag_hours': state.get('assumed_lag_hours'),
        'included_game_ids': sorted(str(game_id) for game_id in state['included_game_ids']),
        'teams': ratings_blob(state)['teams'],
        'updated_through_utc': state.get('updated_through_utc'),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(canonical_bytes(blob) + b'\n')


def load_state(path: Path) -> dict:
    document = json.loads(Path(path).read_text(encoding='utf-8'))
    if document.get('variant') not in VARIANTS:
        raise RuntimeError('rating state has an unknown variant')
    if document.get('auto_promote') is not False:
        raise RuntimeError('rating state must not promote a check')
    return {
        'variant': document['variant'],
        'comparison_role': document.get('comparison_role') or VARIANTS[document['variant']]['comparison_role'],
        'check_name': document.get('check_name'),
        'auto_promote': False,
        'seed_version': document.get('seed_version') or '',
        'assumed_lag_hours': document.get('assumed_lag_hours'),
        'included_game_ids': [str(game_id) for game_id in document.get('included_game_ids') or []],
        'teams': {
            team: {
                'elo': row['elo'] if isinstance(row['elo'], str) else dump_float(row['elo']),
                'games': int(row['games']),
                'season': int(row['season']),
            }
            for team, row in document['teams'].items()
        },
        'updated_through_utc': document.get('updated_through_utc'),
    }


def game_from_json(row: dict) -> dict:
    """Restore a game dict written by json.dumps(..., default=str) or by tests."""
    start = parse_time(row.get('starts_at') or row.get('starts_at_utc'))
    observed = parse_time(row.get('result_available_utc'))
    local = row.get('local_date')
    if isinstance(local, str) and local:
        from datetime import date
        local = date.fromisoformat(local)
    def whole(value):
        if value is None or value == '':
            return None
        if isinstance(value, bool):
            return None
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None
        if not number.is_integer():
            return None
        return int(number)
    return {
        'game_id': str(row['game_id']),
        'season': int(row['season']),
        'starts_at': start,
        'local_date': local,
        'home': row.get('home') or row.get('home_team'),
        'away': row.get('away') or row.get('away_team'),
        'home_score': whole(row.get('home_score')),
        'away_score': whole(row.get('away_score')),
        'neutral': whole(row.get('neutral')),
        'result_available_utc': observed,
        'result_available_source': row.get('result_available_source'),
    }


def freeze_states(games: list[dict], frozen_utc: datetime) -> dict[str, dict]:
    """Build the three seed states at one cutoff. Does not write a file."""
    frozen_utc = as_utc(frozen_utc)
    states = {
        'new_elo_seed24': replay_assumed(games, 'new_elo_seed24', frozen_utc),
        'new_elo_seed6': replay_assumed(games, 'new_elo_seed6', frozen_utc),
        'new_elo_1500': control_state(frozen_utc),
    }
    return states


def assert_separate_included_sets(left: dict, right: dict) -> None:
    if left['variant'] == right['variant']:
        raise RuntimeError('the two states are the same variant')
    if left['included_game_ids'] is right['included_game_ids']:
        raise RuntimeError('included game sets must not be the same list')
