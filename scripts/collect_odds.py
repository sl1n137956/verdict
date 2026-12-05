#!/usr/bin/env python3
"""Snapshot today's and tomorrow's NBA moneylines, then exit.

Sources: the Verdict odds board (DraftKings and other sportsbooks), Kalshi
order books, and Polymarket US order books from the public gateway. International
Polymarket is stored separately as polymarket_intl. A missing price stays missing.
This script never invents odds, sizes, scores, or game matches.

Python 3.11+. The only third-party package is requests.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import os
import re
import sys
import time
import unicodedata
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

EASTERN = ZoneInfo('America/New_York')
VERDICT_BOARD = 'https://verdict-web.pages.dev/api/odds?sport=nba'
KALSHI_API = 'https://api.elections.kalshi.com/trade-api/v2'
GAMMA_API = 'https://gamma-api.polymarket.com'
CLOB_BOOK = 'https://clob.polymarket.com/book'
US_GATEWAY = 'https://gateway.polymarket.us'
US_FEE_URL = 'https://docs.polymarket.us/fees.md'
US_FULL_GAME = 'basketball_team_full_game_winner'
ESPN_SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard'
ODDS_API_HISTORICAL = 'https://api.the-odds-api.com/v4/historical/sports/basketball_nba/odds'

# Team pair must agree, and a market start must sit within this many minutes of the slate tip.
START_WINDOW_MINUTES = 360
USER_AGENT = 'VerdictResearchCollector/1.0 (+https://github.com/sl1n137956/verdict)'
RAW_GZIP_LIMIT = 400_000
SERIES_RESCAN_HOURS = 12
OBSERVED_LABEL = 'first_observed_and_last_pregame_observed'
POLYMARKET_INTL_NOTE = 'international Polymarket (polymarket.com), separate from Polymarket US'
POLYMARKET_US_NOTE = 'Polymarket US (gateway.polymarket.us), the US-regulated exchange. Public market data, no API key.'

# Exact normalized names that are two different NBA teams. Never pick one.
AMBIGUOUS_NAMES = {'los angeles', 'la', 'l a'}

# id, abbreviation, display name, other names Kalshi or Polymarket actually use.
NBA_TEAMS = [
    ('atl', 'ATL', 'Atlanta Hawks', ['atlanta hawks', 'atlanta', 'hawks']),
    ('bos', 'BOS', 'Boston Celtics', ['boston celtics', 'boston', 'celtics']),
    ('bkn', 'BKN', 'Brooklyn Nets', ['brooklyn nets', 'brooklyn', 'nets']),
    ('cha', 'CHA', 'Charlotte Hornets', ['charlotte hornets', 'charlotte', 'hornets']),
    ('chi', 'CHI', 'Chicago Bulls', ['chicago bulls', 'chicago', 'bulls']),
    ('cle', 'CLE', 'Cleveland Cavaliers', ['cleveland cavaliers', 'cleveland', 'cavaliers', 'cavs']),
    ('dal', 'DAL', 'Dallas Mavericks', ['dallas mavericks', 'dallas', 'mavericks', 'mavs']),
    ('den', 'DEN', 'Denver Nuggets', ['denver nuggets', 'denver', 'nuggets']),
    ('det', 'DET', 'Detroit Pistons', ['detroit pistons', 'detroit', 'pistons']),
    ('gsw', 'GSW', 'Golden State Warriors', ['golden state warriors', 'golden state', 'warriors']),
    ('hou', 'HOU', 'Houston Rockets', ['houston rockets', 'houston', 'rockets']),
    ('ind', 'IND', 'Indiana Pacers', ['indiana pacers', 'indiana', 'pacers']),
    ('lac', 'LAC', 'LA Clippers', ['la clippers', 'l a clippers', 'los angeles clippers', 'los angeles c', 'clippers']),
    ('lal', 'LAL', 'Los Angeles Lakers', ['los angeles lakers', 'la lakers', 'l a lakers', 'los angeles l', 'lakers']),
    ('mem', 'MEM', 'Memphis Grizzlies', ['memphis grizzlies', 'memphis', 'grizzlies']),
    ('mia', 'MIA', 'Miami Heat', ['miami heat', 'miami', 'heat']),
    ('mil', 'MIL', 'Milwaukee Bucks', ['milwaukee bucks', 'milwaukee', 'bucks']),
    ('min', 'MIN', 'Minnesota Timberwolves', ['minnesota timberwolves', 'minnesota', 'timberwolves', 'wolves']),
    ('nop', 'NOP', 'New Orleans Pelicans', ['new orleans pelicans', 'new orleans', 'pelicans']),
    ('nyk', 'NYK', 'New York Knicks', ['new york knicks', 'new york', 'new york k', 'ny knicks', 'knicks']),
    ('okc', 'OKC', 'Oklahoma City Thunder', ['oklahoma city thunder', 'oklahoma city', 'oklahoma', 'thunder']),
    ('orl', 'ORL', 'Orlando Magic', ['orlando magic', 'orlando', 'magic']),
    ('phi', 'PHI', 'Philadelphia 76ers', ['philadelphia 76ers', 'philadelphia', '76ers', 'sixers']),
    ('phx', 'PHX', 'Phoenix Suns', ['phoenix suns', 'phoenix', 'suns']),
    ('por', 'POR', 'Portland Trail Blazers', ['portland trail blazers', 'portland', 'trail blazers', 'blazers']),
    ('sac', 'SAC', 'Sacramento Kings', ['sacramento kings', 'sacramento', 'kings']),
    ('sas', 'SAS', 'San Antonio Spurs', ['san antonio spurs', 'san antonio', 'spurs']),
    ('tor', 'TOR', 'Toronto Raptors', ['toronto raptors', 'toronto', 'raptors']),
    ('uta', 'UTA', 'Utah Jazz', ['utah jazz', 'utah', 'jazz']),
    ('was', 'WAS', 'Washington Wizards', ['washington wizards', 'washington', 'wizards']),
]

MONTHS = {
    'JAN': 1, 'FEB': 2, 'MAR': 3, 'APR': 4, 'MAY': 5, 'JUN': 6,
    'JUL': 7, 'AUG': 8, 'SEP': 9, 'OCT': 10, 'NOV': 11, 'DEC': 12,
}

# Partial-game and non-winner wording. Applied to titles, questions, and short rules, not to long disclaimers.
PARTIAL_MARKET = re.compile(
    r'(1st|2nd|3rd|4th|first|second|third|fourth)\s+(half|quarter)'
    r'|(\b1h\b|\b2h\b|\bq[1-4]\b)'
    r'|(\bhalf\b|\bquarter\b|\bhalftime\b)'
    r'|(\bspread\b|\bhandicap\b)'
    r'|(\btotals?\b|\bover/under\b|\bo/u\b)'
    r'|(\bseries\b)'
    r'|(\bregulation\b|\bexcluding overtime\b|\bexcluding any overtime\b)'
    r'|(\bplayer\b|\bprops?\b|\bpoints\b|\brebounds\b|\bassists\b)',
    re.IGNORECASE,
)
OT_EXCLUDED = re.compile(r'excluding overtime|excluding any overtime|regulation only', re.IGNORECASE)
TEAM_SPLIT = re.compile(r'\s+(?:vs\.?|at|@)\s+', re.IGNORECASE)

QUOTE_KEYS = (
    'capture_utc', 'provider_timestamp', 'sport', 'game_id', 'scheduled_start_utc',
    'home', 'away', 'venue', 'venue_market_id', 'outcome', 'raw_price', 'price_format',
    'implied_prob', 'best_bid', 'best_ask', 'bid_size', 'ask_size', 'minutes_to_start',
    'game_status',
)

CLOSING_COLUMNS = [
    'sport', 'game_id', 'scheduled_start_utc', 'home', 'away', 'venue', 'venue_market_id',
    'outcome', 'side', 'label', 'quote_count',
    'first_observed_utc', 'first_minutes_to_start', 'first_raw_price', 'first_price_format',
    'first_implied_prob', 'first_best_bid', 'first_best_ask',
    'last_pregame_observed_utc', 'last_minutes_before_tip', 'last_raw_price', 'last_price_format',
    'last_implied_prob', 'last_best_bid', 'last_best_ask',
]


def normalize(value) -> str:
    text = unicodedata.normalize('NFKD', str(value or ''))
    text = ''.join(ch for ch in text if not unicodedata.combining(ch))
    text = text.lower().replace('&', ' and ').replace("'", '').replace('’', '').replace('.', '')
    return re.sub(r'[^a-z0-9]+', ' ', text).strip()


def _build_teams():
    aliases = {}
    by_id = {}
    for team_id, abbr, name, names in NBA_TEAMS:
        by_id[team_id] = {'id': team_id, 'abbr': abbr, 'name': name}
        for alias in list(names) + [abbr.lower()]:
            key = normalize(alias)
            if not key or key in AMBIGUOUS_NAMES:
                continue
            previous = aliases.get(key)
            if previous is not None and previous != team_id:
                raise RuntimeError(f'team alias {alias!r} maps to both {previous} and {team_id}')
            aliases[key] = team_id
    return aliases, by_id


ALIASES, TEAMS = _build_teams()


def resolve_team(name):
    """Return a team id, 'ambiguous', or None. Never guess between two teams."""
    key = normalize(name)
    if not key:
        return None
    if key in AMBIGUOUS_NAMES:
        return 'ambiguous'
    return ALIASES.get(key)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def parse_time(value):
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().replace(' ', 'T').replace('Z', '+00:00')
    # Polymarket US timestamps can carry nanoseconds. fromisoformat accepts microseconds.
    text = re.sub(r'(\.\d{6})\d+', r'\1', text)
    if re.search(r'[+-]\d{2}$', text):
        text += ':00'
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def eastern_date(value) -> date | None:
    parsed = parse_time(value) if not isinstance(value, datetime) else value
    if parsed is None:
        return None
    return parsed.astimezone(EASTERN).date()


def slate_bounds(now: datetime):
    """Midnight Eastern today through midnight Eastern at the end of tomorrow."""
    start = datetime.combine(now.astimezone(EASTERN).date(), datetime.min.time(), tzinfo=EASTERN)
    return start, start + timedelta(days=2)


def ticker_date(ticker: str) -> date | None:
    # Kalshi encodes the listed game date as 26DEC05, which matches the Eastern date.
    match = re.search(r'-(\d{2})([A-Z]{3})(\d{2})', ticker or '')
    if not match:
        return None
    year, month, day = match.groups()
    month_number = MONTHS.get(month)
    if not month_number:
        return None
    try:
        return date(2000 + int(year), month_number, int(day))
    except ValueError:
        return None


def event_codes(event_ticker: str):
    match = re.fullmatch(r'[A-Z0-9]+-(\d{2}[A-Z]{3}\d{2})([A-Z]{3})([A-Z]{3})', event_ticker or '')
    if not match:
        return None
    return match.group(2), match.group(3)


def split_matchup(title: str):
    parts = TEAM_SPLIT.split(str(title or '').strip(), maxsplit=1)
    parts = [part.strip() for part in parts if part.strip()]
    return parts if len(parts) == 2 else []


def json_list(value):
    if isinstance(value, list):
        return value
    if isinstance(value, str) and value.strip():
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            return []
        return parsed if isinstance(parsed, list) else []
    return []


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def american_price(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, str):
        text = value.strip().replace('−', '-').replace('+', '')
        if not re.fullmatch(r'-?\d+', text):
            return None
        value = int(text)
    if isinstance(value, float):
        if not value.is_integer():
            return None
        value = int(value)
    if isinstance(value, int) and 100 <= abs(value) <= 10000:
        return value
    return None


def american_implied(price: int):
    absolute = Decimal(abs(price))
    if price > 0:
        probability = Decimal(100) / (Decimal(price) + Decimal(100))
    else:
        probability = absolute / (absolute + Decimal(100))
    return float(probability.quantize(Decimal('0.000001')))


def probability_number(price_text):
    if price_text is None:
        return None
    try:
        value = Decimal(str(price_text))
    except Exception:
        return None
    if value <= 0 or value >= 1:
        return None
    return float(value.quantize(Decimal('0.000001')))


def best_level(levels, side: str):
    """Best bid is the highest price. Best ask is the lowest. Prices must be inside (0, 1)."""
    if side not in ('bid', 'ask'):
        raise ValueError(side)
    best = None
    grouped = []
    for level in levels or []:
        if not isinstance(level, (list, tuple)) or len(level) < 2:
            price_text = level.get('price') if isinstance(level, dict) else None
            size_text = level.get('size') if isinstance(level, dict) else None
        else:
            price_text, size_text = level[0], level[1]
        try:
            price = Decimal(str(price_text))
            size = Decimal(str(size_text))
        except Exception:
            continue
        if price <= 0 or price >= 1 or size <= 0:
            continue
        item = (price, str(price_text), str(size_text), size)
        if best is None or (side == 'bid' and price > best) or (side == 'ask' and price < best):
            best = price
            grouped = [item]
        elif price == best:
            grouped.append(item)
    if not grouped:
        return None
    if len(grouped) == 1:
        return grouped[0][1], grouped[0][2]
    total = sum((item[3] for item in grouped), Decimal(0))
    return grouped[0][1], format(total, 'f')


def derive_yes_ask(no_bid_price: str):
    """Yes ask = 1 - best No bid. The size of that ask is the size of the No bid."""
    if no_bid_price is None:
        return None
    ask = (Decimal(1) - Decimal(str(no_bid_price))).quantize(Decimal('0.0001'))
    if ask <= 0 or ask >= 1:
        return None
    return f'{ask:.4f}'


def classify_full_game(*, title='', question='', rules='', market_type='', slug=''):
    """Return a rejection reason, or None when the text is a full-game winner."""
    kind = normalize(market_type).replace(' ', '')
    if kind in {'spread', 'spreads', 'total', 'totals', 'points', 'rebounds', 'assists', 'player', 'prop', 'props'}:
        return f'market type {market_type} is not a full-game winner'
    blob = ' '.join(part for part in (title, question, rules, slug, market_type) if part)
    if OT_EXCLUDED.search(blob):
        return 'market excludes overtime or is regulation-only'
    if PARTIAL_MARKET.search(blob):
        return 'market is a half, quarter, spread, total, series, or prop'
    winner = kind == 'moneyline' or re.search(r'\bwin', blob, re.IGNORECASE)
    if not winner:
        return 'market is not identified as a full-game winner'
    return None


def overtime_check(description: str, series_is_full_game: bool):
    """How we decided the market includes overtime. Unconfirmed markets are not stored as quotes."""
    text = description or ''
    if OT_EXCLUDED.search(text):
        return 'rejected', 'rules exclude overtime or are regulation-only'
    if re.search(r'overtime', text, re.IGNORECASE):
        return 'explicit', 'market rules say the result includes overtime'
    if series_is_full_game:
        return (
            'series',
            'Kalshi series is the full NBA game (halves and quarters are other series); '
            'the market settles who wins the game and does not say regulation-only',
        )
    return 'unconfirmed', 'overtime inclusion was not in the market rules'


def as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def minutes_to_start(start: datetime, capture: datetime):
    return round((as_utc(start) - as_utc(capture)).total_seconds() / 60, 2)


def status_at(in_play: bool, start: datetime, capture: datetime) -> str:
    if in_play or as_utc(capture) >= as_utc(start):
        return 'live'
    return 'pre'


def blank_quote(**overrides):
    row = {key: None for key in QUOTE_KEYS}
    row['sport'] = 'nba'
    row.update(overrides)
    return row


def match_to_slate(slate, teams, start, listed_date):
    """Map two team names plus a time onto one slate game, or return a reason."""
    if start is None and listed_date is None:
        return None, 'market has no scheduled time'
    ids = []
    for name in teams:
        team_id = resolve_team(name)
        if team_id == 'ambiguous':
            return None, f'ambiguous team name: {name}'
        if not team_id:
            return None, f'unrecognized team name: {name}'
        ids.append(team_id)
    if len(ids) != 2 or ids[0] == ids[1]:
        return None, 'market does not name two distinct teams'
    same = [game for game in slate if {game['home_id'], game['away_id']} == set(ids)]
    if not same:
        return None, 'no slate game with these teams'
    hits = []
    for game in same:
        if start is not None and abs((game['start'] - start).total_seconds()) / 60 > START_WINDOW_MINUTES:
            continue
        if listed_date is not None and game['eastern_date'] != listed_date:
            continue
        hits.append(game)
    if len(hits) == 1:
        return hits[0], None
    listed = ', '.join(f"{game['game_id']} ({game['eastern_date'].isoformat()})" for game in same)
    if not hits:
        return None, f'teams match {listed} but the scheduled time is outside the window'
    return None, f'ambiguous: {len(hits)} slate games match these teams and time ({listed})'


def outcome_side(game, name, code=None):
    name_id = resolve_team(name) if name else None
    code_id = resolve_team(code) if code else None
    if name_id == 'ambiguous' or code_id == 'ambiguous':
        return None, f'ambiguous outcome name: {name or code}'
    if name_id and code_id and name_id != code_id:
        return None, f'outcome name {name} disagrees with market code {code}'
    team_id = name_id or code_id
    if team_id == game['home_id']:
        return ('home', game['home']), None
    if team_id == game['away_id']:
        return ('away', game['away']), None
    if not team_id:
        return None, f'unrecognized outcome name: {name or code}'
    return None, f'outcome {name or code} is not one of the two teams'


def game_shell(fixture, now: datetime):
    start = parse_time(fixture.get('commence_time'))
    away = str(fixture.get('away_team') or '').strip()
    home = str(fixture.get('home_team') or '').strip()
    game_id = str(fixture.get('id') or '').strip()
    if not start or not away or not home or not game_id:
        return None
    away_id = resolve_team(away)
    home_id = resolve_team(home)
    return {
        'game_id': game_id,
        'sport': 'nba',
        'away': away,
        'home': home,
        'away_id': away_id if away_id not in (None, 'ambiguous') else None,
        'home_id': home_id if home_id not in (None, 'ambiguous') else None,
        'away_unresolved': away if away_id in (None, 'ambiguous') else None,
        'home_unresolved': home if home_id in (None, 'ambiguous') else None,
        'start': start,
        'eastern_date': start.astimezone(EASTERN).date(),
        'in_play': fixture.get('in_play') is True,
        'captured_reference': now,
    }


def quotes_from_board(payload, capture: datetime):
    """Sportsbook moneylines from one Verdict board payload. No prices are filled in."""
    window_start, window_end = slate_bounds(capture)
    generated = parse_time(payload.get('generated_at')) if isinstance(payload, dict) else None
    fixtures = payload.get('fixtures') if isinstance(payload, dict) else None
    if not isinstance(fixtures, list):
        raise RuntimeError('Verdict board did not include a fixture list')
    slate = []
    rows = []
    errors = []
    outside = []
    for fixture in fixtures:
        if not isinstance(fixture, dict):
            errors.append('skipped a board fixture that was not an object')
            continue
        game = game_shell(fixture, capture)
        if game is None:
            errors.append('skipped a board fixture missing id, teams, or start time')
            continue
        if not (window_start <= game['start'] < window_end):
            outside.append(game['game_id'])
            continue
        if game['away_unresolved'] or game['home_unresolved']:
            errors.append(
                'slate team was not recognized, so exchange matching will skip '
                f"{game['game_id']}: {game['away_unresolved'] or ''} {game['home_unresolved'] or ''}".strip()
            )
        slate.append(game)
        for book in fixture.get('bookmakers') or []:
            if not isinstance(book, dict) or book.get('kind') != 'sportsbook':
                continue
            key = str(book.get('key') or '').strip().lower()
            if not re.fullmatch(r'[a-z0-9_-]{2,40}', key):
                errors.append(f"{game['game_id']}: skipped a sportsbook with an unusable key")
                continue
            h2h = (book.get('markets') or {}).get('h2h') if isinstance(book.get('markets'), dict) else None
            if not isinstance(h2h, list) or not h2h:
                continue
            book_time = parse_time(book.get('last_update')) or generated
            timestamp_source = 'book_last_update' if parse_time(book.get('last_update')) else (
                'verdict_board' if generated else None
            )
            for outcome in h2h:
                if not isinstance(outcome, dict):
                    continue
                label = str(outcome.get('name') or '').strip()
                price = american_price(outcome.get('price'))
                side = outcome_side(game, label) if game['home_id'] and game['away_id'] else (None, 'team ids missing')
                if price is None:
                    errors.append(f'{game["game_id"]} {key}: missing or unusable moneyline for {label or "a side"}')
                    continue
                if side[0] is None:
                    # The board's own home/away strings still count when they match exactly.
                    if normalize(label) == normalize(game['home']):
                        side_name, team_name = 'home', game['home']
                    elif normalize(label) == normalize(game['away']):
                        side_name, team_name = 'away', game['away']
                    else:
                        errors.append(f'{game["game_id"]} {key}: could not attach {label} to either team')
                        continue
                else:
                    side_name, team_name = side[0]
                rows.append(blank_quote(
                    capture_utc=iso(capture),
                    provider_timestamp=iso(book_time) if book_time else None,
                    provider_timestamp_source=timestamp_source,
                    game_id=game['game_id'],
                    scheduled_start_utc=iso(game['start']),
                    home=game['home'],
                    away=game['away'],
                    venue=key,
                    venue_market_id=f'{key}:{game["game_id"]}:h2h',
                    outcome=team_name,
                    side=side_name,
                    raw_price=price,
                    price_format='american',
                    implied_prob=american_implied(price),
                    minutes_to_start=minutes_to_start(game['start'], capture),
                    game_status=status_at(game['in_play'], game['start'], capture),
                    source='verdict',
                    observation='live',
                ))
    return slate, rows, errors, outside


class Client:
    def __init__(self, pause=0.2):
        self.pause = pause
        self.session = requests.Session()
        self.session.headers.update({'User-Agent': USER_AGENT, 'Accept': 'application/json'})
        self._last = 0.0

    def request(self, method, url, *, params=None, timeout=25):
        delay = 1.0
        last = 'no response'
        for _ in range(5):
            gap = self.pause - (time.monotonic() - self._last)
            if gap > 0:
                time.sleep(gap)
            self._last = time.monotonic()
            try:
                response = self.session.request(method, url, params=params, timeout=timeout)
            except requests.RequestException as exc:
                last = type(exc).__name__
                time.sleep(delay)
                delay = min(delay * 2, 30)
                continue
            if response.status_code == 429 or response.status_code >= 500:
                retry_after = response.headers.get('Retry-After')
                try:
                    wait = float(retry_after)
                except (TypeError, ValueError):
                    wait = delay
                time.sleep(min(max(wait, 0.5), 60))
                delay = min(delay * 2, 30)
                last = f'HTTP {response.status_code}'
                continue
            if response.status_code >= 400:
                # Path only: query strings can carry an API key.
                raise RuntimeError(f'HTTP {response.status_code} from {url.split("?", 1)[0]}')
            return response
        raise RuntimeError(f'gave up after retries ({last}) for {url.split("?", 1)[0]}')

    def get_bytes(self, url, **kwargs):
        return self.request('GET', url, **kwargs)


def series_is_nba_full_game(series: dict) -> bool:
    title = str(series.get('title') or '').strip()
    ticker = str(series.get('ticker') or '').upper()
    tags = [str(tag).lower() for tag in (series.get('tags') or [])]
    contract = str(series.get('contract_terms_url') or '')
    if title != 'NBA Game':
        return False
    if 'basketball' not in tags:
        return False
    if not ticker.startswith('KXNBA') or ticker.startswith('KXWNBA'):
        return False
    if re.search(r'(1H|2H|1Q|2Q|3Q|4Q|SPREAD|TOTAL|HALF|SERIES|PTS)', ticker):
        return False
    if not contract.endswith('BASKETBALLGAMEWIN.pdf'):
        return False
    scope = str((series.get('product_metadata') or {}).get('scope') or '')
    # The list endpoint sometimes omits product metadata. A follow-up GET must include Game.
    if series.get('product_metadata') is not None and scope != 'Game':
        return False
    return True


def fee_from_series(series: dict):
    return {
        'venue': 'kalshi',
        'fee_type': series.get('fee_type'),
        'fee_multiplier': series.get('fee_multiplier'),
        'contract_terms_url': series.get('contract_terms_url'),
        'series_ticker': series.get('ticker'),
        'series_updated_ts': series.get('last_updated_ts'),
    }


def load_series_cache(path: Path):
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return None


def discover_kalshi_series(client: Client, cache_path: Path, now: datetime):
    """Find the NBA full-game series from the API. Do not assume its ticker."""
    cache = load_series_cache(cache_path)
    scanned = parse_time(cache.get('scanned_utc')) if cache else None
    fresh = scanned is not None and (now - scanned) < timedelta(hours=SERIES_RESCAN_HOURS)
    cached_ticker = str((cache or {}).get('ticker') or '')
    if fresh and re.fullmatch(r'[A-Z0-9-]{2,48}', cached_ticker):
        response = client.get_bytes(f'{KALSHI_API}/series/{cached_ticker}')
        body = response.json()
        series = body.get('series') if isinstance(body, dict) else None
        if isinstance(series, dict) and series_is_nba_full_game(series):
            scope = str((series.get('product_metadata') or {}).get('scope') or '')
            if scope == 'Game':
                cache['validated_utc'] = iso(now)
                cache['fee'] = fee_from_series(series)
                return series, cache, response.content
    response = client.get_bytes(
        f'{KALSHI_API}/series',
        params={'category': 'Sports', 'tags': 'Basketball'},
        timeout=60,
    )
    payload = response.json()
    rows = payload.get('series') if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise RuntimeError('Kalshi series list was unreadable')
    candidates = [row for row in rows if isinstance(row, dict) and series_is_nba_full_game(row)]
    confirmed = []
    for row in candidates:
        ticker = str(row.get('ticker') or '')
        if not re.fullmatch(r'[A-Z0-9-]{2,48}', ticker):
            continue
        check = client.get_bytes(f'{KALSHI_API}/series/{ticker}')
        body = check.json()
        series = body.get('series') if isinstance(body, dict) else None
        metadata = (series or {}).get('product_metadata') if isinstance(series, dict) else None
        scope = str((metadata or {}).get('scope') or '') if isinstance(metadata, dict) else ''
        if isinstance(series, dict) and series_is_nba_full_game(series) and scope == 'Game':
            confirmed.append(series)
    if len(confirmed) != 1:
        tickers = [str(row.get('ticker')) for row in confirmed] or [str(row.get('ticker')) for row in candidates]
        raise RuntimeError(f'expected one Kalshi NBA full-game series, found {tickers or "none"}')
    series = confirmed[0]
    saved = {
        'ticker': series.get('ticker'),
        'scanned_utc': iso(now),
        'validated_utc': iso(now),
        'fee': fee_from_series(series),
    }
    return series, saved, response.content


def kalshi_candidates(events):
    candidates = []
    for event in events:
        if not isinstance(event, dict):
            continue
        event_ticker = str(event.get('event_ticker') or '')
        event_title = str(event.get('title') or '')
        listed = ticker_date(event_ticker)
        title_teams = split_matchup(event_title)
        codes = event_codes(event_ticker)
        code_teams = list(codes) if codes else []
        teams = title_teams or code_teams
        team_note = None
        if title_teams and code_teams:
            title_ids = [resolve_team(name) for name in title_teams]
            code_ids = [resolve_team(code) for code in code_teams]
            if None not in title_ids and 'ambiguous' not in title_ids and set(title_ids) != set(code_ids):
                team_note = 'event title teams disagree with the ticker abbreviations'
        for market in event.get('markets') or []:
            if not isinstance(market, dict):
                continue
            ticker = str(market.get('ticker') or '')
            title = str(market.get('title') or '')
            rules = str(market.get('rules_primary') or '')
            reason = team_note or classify_full_game(
                title=title, rules=rules, market_type=str(market.get('market_type') or ''), slug=ticker,
            )
            if reason is None and not rules:
                reason = 'market rules missing; not confirmed as a full-game winner'
            outcome = str(market.get('yes_sub_title') or '').strip() or title
            suffix = ticker.rsplit('-', 1)[-1] if '-' in ticker else ''
            candidates.append({
                'venue': 'kalshi',
                'market_id': ticker,
                'event_id': event_ticker,
                'title': title or event_title,
                'teams': teams,
                'outcome': outcome,
                'code': suffix,
                'start': None,
                'listed_date': listed,
                'reject_reason': reason,
                'status': market.get('status'),
            })
    return candidates


def discover_polymarket_nba(client: Client):
    response = client.get_bytes(f'{GAMMA_API}/sports')
    rows = response.json()
    if not isinstance(rows, list):
        raise RuntimeError('Polymarket sports list was unreadable')
    matches = [row for row in rows if isinstance(row, dict) and str(row.get('sport') or '').lower() == 'nba']
    if len(matches) != 1:
        raise RuntimeError(f'expected one Polymarket sport named nba, found {len(matches)}')
    sport = matches[0]
    series = str(sport.get('series') or '').strip()
    if not re.fullmatch(r'\d+', series):
        raise RuntimeError('Polymarket NBA series id was missing')
    return sport, response.content


def polymarket_events(client: Client, series_id: str, start: datetime, end: datetime):
    """Events in the slate window. The raw body is hashed; props are not kept."""
    events = []
    hashes = []
    offset = 0
    while offset <= 200:
        response = client.get_bytes(f'{GAMMA_API}/events', params={
            'closed': 'false',
            'series_id': series_id,
            'limit': '50',
            'offset': str(offset),
            'order': 'startTime',
            'ascending': 'true',
            'start_time_min': iso(start),
            'start_time_max': iso(end),
            # Card keeps the download smaller. Descriptions are read from each moneyline afterward.
            'market_projection': 'card',
        }, timeout=60)
        hashes.append(sha256_bytes(response.content))
        if len(response.content) > 8_000_000:
            raise RuntimeError('Polymarket events response was too large to trust')
        page = response.json()
        if not isinstance(page, list):
            raise RuntimeError('Polymarket events response was not a list')
        events.extend(item for item in page if isinstance(item, dict))
        if len(page) < 50:
            break
        offset += 50
    return events, hashes


def polymarket_candidates(client: Client, events):
    candidates = []
    details = []
    skipped = Counter()
    for event in events:
        slug = str(event.get('slug') or '')
        event_title = str(event.get('title') or '')
        start = parse_time(event.get('startTime') or event.get('startDate'))
        slug_date = None
        slug_match = re.search(r'(\d{4}-\d{2}-\d{2})$', slug)
        if slug_match:
            try:
                slug_date = date.fromisoformat(slug_match.group(1))
            except ValueError:
                slug_date = None
        for market in event.get('markets') or []:
            if not isinstance(market, dict):
                kind = ''
            else:
                kind = str(market.get('sportsMarketType') or '')
            if kind != 'moneyline':
                skipped[kind or 'unknown'] += 1
                continue
            market_id = str(market.get('id') or '')
            question = str(market.get('question') or event_title)
            description = str(market.get('description') or '')
            fee = {
                'venue': 'polymarket_intl',
                'fee_type': market.get('feeType'),
                'fee_schedule': market.get('feeSchedule'),
                'fees_enabled': market.get('feesEnabled'),
            }
            if not description and re.fullmatch(r'\d+', market_id):
                detail_response = client.get_bytes(f'{GAMMA_API}/markets/{market_id}')
                detail = detail_response.json()
                if isinstance(detail, dict):
                    description = str(detail.get('description') or '')
                    fee = {
                        'venue': 'polymarket_intl',
                        'fee_type': detail.get('feeType'),
                        'fee_schedule': detail.get('feeSchedule'),
                        'fees_enabled': detail.get('feesEnabled'),
                    }
                    details.append({
                        'id': market_id,
                        'question': detail.get('question'),
                        'description': description,
                        'fee_type': detail.get('feeType'),
                        'gameStartTime': detail.get('gameStartTime'),
                    })
            outcomes = [str(item).strip() for item in json_list(market.get('outcomes')) if str(item).strip()]
            tokens = [str(item).strip() for item in json_list(market.get('clobTokenIds'))]
            reason = classify_full_game(
                title=event_title, question=question, market_type='moneyline', slug=slug,
            )
            ot_status, ot_reason = overtime_check(description, series_is_full_game=False)
            if reason is None and ot_status != 'explicit':
                reason = ot_reason
            if reason is None and (len(outcomes) != 2 or len(tokens) != 2):
                reason = 'moneyline did not have two outcome tokens'
            if reason is None and any(normalize(item) in {'yes', 'no', 'over', 'under'} for item in outcomes):
                reason = 'moneyline outcomes were not two teams'
            teams = outcomes if reason is None or len(outcomes) == 2 else split_matchup(event_title)
            if not teams:
                teams = split_matchup(question) or split_matchup(event_title)
            candidates.append({
                'venue': 'polymarket_intl',
                'market_id': market_id,
                'event_id': str(event.get('id') or slug),
                'title': question,
                'teams': teams,
                'outcomes': list(zip(outcomes, tokens)) if len(outcomes) == len(tokens) else [(name, None) for name in outcomes],
                'start': start or parse_time(market.get('gameStartTime')),
                'listed_date': slug_date,
                'reject_reason': reason,
                'fee': fee,
                'ot_check': ot_status if reason is None else ot_status,
                'slug': slug,
                'accepting': market.get('acceptingOrders') is True and market.get('closed') is False,
            })
    return candidates, details, skipped


def attach_candidates(slate, candidates):
    matched = []
    unmatched = []
    for candidate in candidates:
        base = {
            'venue': candidate['venue'],
            'venue_market_id': candidate.get('market_id'),
            'title': candidate.get('title'),
            'teams': candidate.get('teams'),
            'listed_date': candidate.get('listed_date').isoformat() if candidate.get('listed_date') else None,
            'start': iso(candidate['start']) if candidate.get('start') else None,
        }
        if candidate.get('reject_reason'):
            unmatched.append({**base, 'reason': candidate['reject_reason']})
            continue
        game, reason = match_to_slate(
            [item for item in slate if item.get('home_id') and item.get('away_id')],
            candidate.get('teams') or [],
            candidate.get('start'),
            candidate.get('listed_date'),
        )
        if reason:
            unmatched.append({**base, 'reason': reason})
            continue
        matched.append({**candidate, 'game': game})
    return matched, unmatched


def kalshi_rows(client: Client, matched, capture_clock, fee):
    rows = []
    errors = []
    books = {}
    for candidate in matched:
        if str(candidate.get('status') or '').lower() not in {'', 'active'}:
            errors.append(f"{candidate['market_id']}: market status {candidate.get('status')} so no book was read")
            continue
        game = candidate['game']
        side, reason = outcome_side(game, candidate.get('outcome'), candidate.get('code'))
        if reason:
            candidate['reject_reason'] = reason
            continue
        try:
            response = client.get_bytes(f'{KALSHI_API}/markets/{candidate["market_id"]}/orderbook')
            payload = response.json()
        except RuntimeError as exc:
            errors.append(f"{candidate['market_id']}: {exc}")
            payload = None
        captured = capture_clock()
        book = payload.get('orderbook_fp') if isinstance(payload, dict) else None
        if not isinstance(book, dict):
            book = payload.get('orderbook') if isinstance(payload, dict) else None
        yes_levels = no_levels = None
        if isinstance(book, dict):
            yes_levels = book.get('yes_dollars') or book.get('yes')
            no_levels = book.get('no_dollars') or book.get('no')
            books[candidate['market_id']] = {'sha256': sha256_bytes(response.content), 'bytes': len(response.content)}
        yes_bid = best_level(yes_levels, 'bid')
        no_bid = best_level(no_levels, 'bid')
        yes_ask = derive_yes_ask(no_bid[0]) if no_bid else None
        missing = None
        if payload is None:
            missing = 'order book request failed'
        elif not yes_bid and not no_bid:
            missing = 'order book had no bids inside (0, 1)'
        elif yes_ask is None:
            missing = 'no opposing bid, so the ask was not derived'
        side_name, team_name = side
        rows.append(blank_quote(
            capture_utc=iso(captured),
            provider_timestamp=None,
            game_id=game['game_id'],
            scheduled_start_utc=iso(game['start']),
            home=game['home'],
            away=game['away'],
            venue='kalshi',
            venue_market_id=candidate['market_id'],
            outcome=team_name,
            side=side_name,
            raw_price=yes_ask,
            price_format='probability' if yes_ask is not None else None,
            implied_prob=probability_number(yes_ask),
            best_bid=yes_bid[0] if yes_bid else None,
            best_ask=yes_ask,
            bid_size=yes_bid[1] if yes_bid else None,
            ask_size=no_bid[1] if no_bid and yes_ask is not None else None,
            minutes_to_start=minutes_to_start(game['start'], captured),
            game_status=status_at(game['in_play'], game['start'], captured),
            source='kalshi',
            observation='live',
            ask_derived=yes_ask is not None,
            price_note='yes ask = 1 - best no bid; ask size is that no bid size' if yes_ask is not None else None,
            price_missing_reason=missing,
            fee_schedule=fee,
            ot_check='series',
        ))
    return rows, errors, books


def polymarket_rows(client: Client, matched, capture_clock):
    rows = []
    errors = []
    books = {}
    for candidate in matched:
        game = candidate['game']
        if candidate.get('accepting') is not True:
            errors.append(f"{candidate['market_id']}: moneyline was not accepting orders")
        for name, token in candidate.get('outcomes') or []:
            side, reason = outcome_side(game, name)
            if reason:
                errors.append(f"{candidate['market_id']}: {reason}")
                continue
            payload = None
            response = None
            if not token or not re.fullmatch(r'\d{1,80}', token):
                errors.append(f"{candidate['market_id']}: missing token for {name}")
            else:
                try:
                    response = client.get_bytes(CLOB_BOOK, params={'token_id': token})
                    payload = response.json()
                except RuntimeError as exc:
                    errors.append(f"{candidate['market_id']} {name}: {exc}")
            captured = capture_clock()
            bids = asks = None
            provider_time = None
            if isinstance(payload, dict):
                bids = best_level(payload.get('bids'), 'bid')
                asks = best_level(payload.get('asks'), 'ask')
                provider_time = provider_stamp(payload.get('timestamp'))
                if response is not None:
                    books[token] = {'sha256': sha256_bytes(response.content), 'bytes': len(response.content)}
            missing = None
            if payload is None:
                missing = 'order book request failed' if token else 'missing token'
            elif not bids and not asks:
                missing = 'order book had no bids or asks inside (0, 1)'
            elif not asks:
                missing = 'order book had no ask'
            side_name, team_name = side
            rows.append(blank_quote(
                capture_utc=iso(captured),
                provider_timestamp=provider_time,
                game_id=game['game_id'],
                scheduled_start_utc=iso(game['start']),
                home=game['home'],
                away=game['away'],
                venue='polymarket_intl',
                venue_market_id=f'{candidate["market_id"]}:{token}' if token else candidate['market_id'],
                outcome=team_name,
                side=side_name,
                raw_price=asks[0] if asks else None,
                price_format='probability' if asks else None,
                implied_prob=probability_number(asks[0]) if asks else None,
                best_bid=bids[0] if bids else None,
                best_ask=asks[0] if asks else None,
                bid_size=bids[1] if bids else None,
                ask_size=asks[1] if asks else None,
                minutes_to_start=minutes_to_start(game['start'], captured),
                game_status=status_at(game['in_play'], game['start'], captured),
                source='polymarket_intl',
                observation='live',
                venue_note=POLYMARKET_INTL_NOTE,
                price_missing_reason=missing,
                fee_schedule=candidate.get('fee'),
                ot_check=candidate.get('ot_check'),
            ))
    return rows, errors, books


def nba_league_from_sports(payload):
    """Pick the operational league whose name is exactly NBA. Summer League and WNBA are different."""
    sports = payload.get('sports') if isinstance(payload, dict) else None
    if not isinstance(sports, list):
        raise RuntimeError('Polymarket US sports list was unreadable')
    basketball = [sport for sport in sports if str(sport.get('name') or '').strip() == 'Basketball']
    if len(basketball) != 1:
        raise RuntimeError(f'expected one sport named Basketball, found {len(basketball)}')
    leagues = [league for league in (basketball[0].get('leagues') or []) if isinstance(league, dict)]
    nba = [
        league for league in leagues
        if str(league.get('name') or '').strip() == 'NBA' and league.get('isOperational') is not False
    ]
    if len(nba) != 1:
        found = [str(league.get('slug')) for league in nba] or ['none']
        raise RuntimeError(f'expected one operational league named NBA, found {found}')
    slug = str(nba[0].get('slug') or '')
    if not re.fullmatch(r'[a-z0-9-]{2,32}', slug):
        raise RuntimeError('Polymarket US NBA league slug was unusable')
    return nba[0]


def us_team_pair(market):
    """The long side is YES and the short side is NO. Names come from the market payload."""
    sides = [side for side in (market.get('marketSides') or []) if isinstance(side, dict)]
    long_sides = [side for side in sides if side.get('long') is True]
    short_sides = [side for side in sides if side.get('long') is False]
    if len(long_sides) != 1 or len(short_sides) != 1:
        return None, 'market did not have one long side and one short side'

    def team_name(side):
        team = side.get('team') if isinstance(side.get('team'), dict) else {}
        return str(team.get('name') or side.get('description') or '').strip()

    yes_name, no_name = team_name(long_sides[0]), team_name(short_sides[0])
    if not yes_name or not no_name or normalize(yes_name) == normalize(no_name):
        return None, 'market side was missing a team name'
    return (yes_name, no_name), None


def us_full_game_reason(market):
    kind = str(market.get('sportsMarketType') or '')
    if kind != US_FULL_GAME:
        return f'not a full-game winner ({kind or "unknown type"})'
    text_reason = classify_full_game(
        title=str(market.get('title') or ''),
        slug=str(market.get('slug') or ''),
        market_type='moneyline',
    )
    if text_reason:
        return text_reason
    status, reason = overtime_check(str(market.get('description') or ''), series_is_full_game=False)
    if status != 'explicit':
        return reason
    if market.get('status') not in (None, '', 'MARKET_STATUS_OPEN'):
        return f"market status {market.get('status')} is not open"
    return None


def book_levels(entries):
    levels = []
    for entry in entries or []:
        if not isinstance(entry, dict):
            continue
        price = entry.get('px')
        value = price.get('value') if isinstance(price, dict) else price
        levels.append([value, entry.get('qty')])
    return levels


def short_side_quote(yes_bid, yes_ask):
    """NO bid = 1 - YES ask, and NO ask = 1 - YES bid. Sizes stay with the price they came from."""
    no_bid = (derive_yes_ask(yes_ask[0]), yes_ask[1]) if yes_ask else None
    no_ask = (derive_yes_ask(yes_bid[0]), yes_bid[1]) if yes_bid else None
    if no_bid and no_bid[0] is None:
        no_bid = None
    if no_ask and no_ask[0] is None:
        no_ask = None
    return no_bid, no_ask


def polymarket_us_rows(client: Client, matched, capture_clock):
    rows = []
    errors = []
    books = {}
    for candidate in matched:
        game = candidate['game']
        slug = str(candidate.get('market_id') or '')
        if not re.fullmatch(r'[A-Za-z0-9-]{4,96}', slug):
            errors.append('Polymarket US market slug was unusable')
            continue
        payload = None
        response = None
        try:
            response = client.get_bytes(f'{US_GATEWAY}/v1/markets/{slug}/book')
            payload = response.json()
        except RuntimeError as exc:
            errors.append(f'{slug}: {exc}')
        captured = capture_clock()
        book = payload.get('marketData') if isinstance(payload, dict) else None
        yes_bid = yes_ask = None
        provider_time = None
        state = None
        if isinstance(book, dict):
            yes_bid = best_level(book_levels(book.get('bids')), 'bid')
            yes_ask = best_level(book_levels(book.get('offers')), 'ask')
            provider_time = provider_stamp(book.get('transactTime'))
            state = book.get('state')
            if response is not None:
                books[slug] = {'sha256': sha256_bytes(response.content), 'bytes': len(response.content), 'state': state}
        no_bid, no_ask = short_side_quote(yes_bid, yes_ask)
        if payload is None:
            missing = 'order book request failed'
        elif not isinstance(book, dict):
            missing = 'order book response had no marketData'
        elif not yes_bid and not yes_ask:
            missing = 'order book had no bids or offers inside (0, 1)'
        else:
            missing = None
        sides = (
            (candidate.get('yes_name'), 'yes', yes_bid, yes_ask, False, None),
            (candidate.get('no_name'), 'no', no_bid, no_ask, True,
             'short-side bid and ask are 1 minus the other side of the yes book'),
        )
        for outcome, book_side, bid, ask, derived, note in sides:
            side, reason = outcome_side(game, outcome)
            if reason:
                errors.append(f'{slug}: {reason}')
                continue
            side_name, team_name = side
            ask_price = ask[0] if ask else None
            row_missing = missing if missing else (None if ask_price else 'no ask on this side')
            rows.append(blank_quote(
                capture_utc=iso(captured),
                provider_timestamp=provider_time,
                game_id=game['game_id'],
                scheduled_start_utc=iso(game['start']),
                home=game['home'],
                away=game['away'],
                venue='polymarket_us',
                venue_market_id=f'{slug}:{book_side}',
                outcome=team_name,
                side=side_name,
                raw_price=ask_price,
                price_format='probability' if ask_price else None,
                implied_prob=probability_number(ask_price),
                best_bid=bid[0] if bid else None,
                best_ask=ask_price,
                bid_size=bid[1] if bid else None,
                ask_size=ask[1] if ask else None,
                minutes_to_start=minutes_to_start(game['start'], captured),
                game_status=status_at(game['in_play'], game['start'], captured),
                source='polymarket_us',
                observation='live',
                venue_note=POLYMARKET_US_NOTE,
                ask_derived=derived,
                price_note=note,
                price_missing_reason=row_missing,
                fee_schedule=candidate.get('fee'),
                ot_check='explicit',
                book_state=state,
            ))
    return rows, errors, books


def collect_polymarket_us(client: Client, slate, now: datetime):
    sports_response = client.get_bytes(f'{US_GATEWAY}/v2/sports', timeout=60)
    league = nba_league_from_sports(sports_response.json())
    window_start, window_end = slate_bounds(now)
    events = []
    event_blobs = []
    offset = 0
    stopped = False
    while offset <= 400:
        page_response = client.get_bytes(
            f'{US_GATEWAY}/v2/leagues/{league["slug"]}/events',
            params={'limit': '50', 'offset': str(offset), 'type': 'sport'},
            timeout=60,
        )
        event_blobs.append(page_response.content)
        payload = page_response.json()
        page = payload.get('events') if isinstance(payload, dict) else None
        if not isinstance(page, list):
            raise RuntimeError('Polymarket US league events were unreadable')
        starts = [parse_time(event.get('startTime')) for event in page if isinstance(event, dict)]
        starts = [item for item in starts if item]
        if starts and min(starts) >= window_end + timedelta(hours=12):
            stopped = True
            break
        events.extend(event for event in page if isinstance(event, dict))
        if len(page) < 50:
            break
        offset += 50
    candidates = []
    outside = 0
    for event in events:
        start = parse_time(event.get('startTime') or event.get('startDate'))
        if start and (start < window_start - timedelta(hours=8) or start >= window_end + timedelta(hours=8)):
            outside += 1
            continue
        markets = [market for market in (event.get('markets') or []) if isinstance(market, dict)]
        if not markets:
            candidates.append({
                'venue': 'polymarket_us', 'market_id': event.get('slug'), 'title': event.get('title'),
                'teams': [], 'start': start, 'listed_date': None,
                'reject_reason': 'event listed no markets',
            })
            continue
        for market in markets:
            reason = us_full_game_reason(market)
            names, name_reason = us_team_pair(market)
            if reason is None and name_reason:
                reason = name_reason
            slug = str(market.get('slug') or '')
            listed = None
            found = re.search(r'(20\d{2}-\d{2}-\d{2})$', slug) or re.search(
                r'(20\d{2}-\d{2}-\d{2})$', str(event.get('slug') or ''),
            )
            if found:
                try:
                    listed = date.fromisoformat(found.group(1))
                except ValueError:
                    listed = None
            candidates.append({
                'venue': 'polymarket_us',
                'market_id': slug or event.get('slug'),
                'title': market.get('title') or event.get('title'),
                'teams': list(names) if names else [],
                'yes_name': names[0] if names else None,
                'no_name': names[1] if names else None,
                'start': start or parse_time(market.get('gameStartTime')),
                'listed_date': listed,
                'reject_reason': reason,
                'fee': {
                    'venue': 'polymarket_us',
                    'fee_coefficient': market.get('feeCoefficient'),
                    'schedule_url': US_FEE_URL,
                    'schedule_note': (
                        'feeCoefficient is the number on this market. '
                        'The published schedule is fee = coefficient * contracts * price * (1 - price). '
                        'This collector does not turn that into a dollar fee.'
                    ),
                },
            })
    matched, missed = attach_candidates(slate, candidates)
    rows, errors, books = polymarket_us_rows(client, matched, utcnow)
    return {
        'rows': rows, 'unmatched': missed, 'errors': errors, 'books': books,
        'league': league.get('slug'), 'outside': outside, 'stopped_after_window': stopped,
        'sports_bytes': sports_response.content, 'event_bytes': b''.join(event_blobs),
    }


def provider_stamp(value):
    if isinstance(value, str) and value.isdigit():
        value = int(value)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        seconds = float(value)
        if seconds > 10_000_000_000:
            seconds /= 1000
        if seconds <= 0:
            return None
        try:
            return iso(datetime.fromtimestamp(seconds, timezone.utc))
        except (OverflowError, OSError, ValueError):
            return None
    parsed = parse_time(value) if isinstance(value, str) else None
    return iso(parsed) if parsed else None


def pregame(row) -> bool:
    try:
        minutes = float(row.get('minutes_to_start'))
    except (TypeError, ValueError):
        return False
    return row.get('game_status') == 'pre' and minutes > 0


def observed_lines(rows):
    """First quote we saw, and the last quote still before the scheduled tip."""
    groups = {}
    for row in rows:
        if not pregame(row):
            continue
        if row.get('raw_price') is None and row.get('best_bid') is None and row.get('best_ask') is None:
            continue
        key = (row.get('game_id'), row.get('venue'), row.get('venue_market_id'), row.get('outcome'))
        groups.setdefault(key, []).append(row)
    summary = []
    for grouped in groups.values():
        grouped.sort(key=lambda item: (item.get('capture_utc') or '', item.get('provider_timestamp') or ''))
        first, last = grouped[0], grouped[-1]
        summary.append({
            'sport': first.get('sport'),
            'game_id': first.get('game_id'),
            'scheduled_start_utc': first.get('scheduled_start_utc'),
            'home': first.get('home'),
            'away': first.get('away'),
            'venue': first.get('venue'),
            'venue_market_id': first.get('venue_market_id'),
            'outcome': first.get('outcome'),
            'side': first.get('side'),
            'label': OBSERVED_LABEL,
            'quote_count': len(grouped),
            'first_observed_utc': first.get('capture_utc'),
            'first_minutes_to_start': first.get('minutes_to_start'),
            'first_raw_price': first.get('raw_price'),
            'first_price_format': first.get('price_format'),
            'first_implied_prob': first.get('implied_prob'),
            'first_best_bid': first.get('best_bid'),
            'first_best_ask': first.get('best_ask'),
            'last_pregame_observed_utc': last.get('capture_utc'),
            'last_minutes_before_tip': last.get('minutes_to_start'),
            'last_raw_price': last.get('raw_price'),
            'last_price_format': last.get('price_format'),
            'last_implied_prob': last.get('implied_prob'),
            'last_best_bid': last.get('best_bid'),
            'last_best_ask': last.get('best_ask'),
        })
    summary.sort(key=lambda item: (
        item.get('scheduled_start_utc') or '', item.get('game_id') or '',
        item.get('venue') or '', item.get('outcome') or '',
    ))
    return summary


def read_jsonl_gz(path: Path):
    """Read a gzipped JSONL file. New snapshots are extra gzip members appended to the same file."""
    if not path.exists():
        return []
    with gzip.open(path, 'rb') as handle:
        payload = handle.read()
    rows = []
    for line in payload.decode('utf-8').splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return rows


def append_jsonl_gz(path: Path, rows):
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    text = ''.join(json.dumps(row, sort_keys=True, separators=(',', ':')) + '\n' for row in rows)
    buffer = io.BytesIO()
    with gzip.GzipFile(fileobj=buffer, mode='wb', mtime=0) as handle:
        handle.write(text.encode('utf-8'))
    with path.open('ab') as handle:
        handle.write(buffer.getvalue())


def write_gzip_json(path: Path, obj):
    raw = json.dumps(obj, sort_keys=True).encode('utf-8')
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.GzipFile(path, mode='wb', mtime=0) as handle:
        handle.write(raw)
    return path.stat().st_size


def store_bytes(directory: Path, name: str, payload: bytes, key_fields=None):
    directory.mkdir(parents=True, exist_ok=True)
    compressed = io.BytesIO()
    with gzip.GzipFile(fileobj=compressed, mode='wb', mtime=0) as handle:
        handle.write(payload)
    blob = compressed.getvalue()
    info = {'sha256': sha256_bytes(payload), 'bytes': len(payload)}
    if len(blob) <= RAW_GZIP_LIMIT:
        (directory / f'{name}.json.gz').write_bytes(blob)
        info['stored'] = f'{name}.json.gz'
    else:
        info['stored'] = None
        info['reason'] = 'gzipped response exceeded the audit size cap; key fields were kept'
        if key_fields is not None:
            write_gzip_json(directory / f'{name}.keys.json.gz', key_fields)
            info['key_fields'] = f'{name}.keys.json.gz'
    return info


def write_closing(history: Path):
    quote_root = history / 'odds' / 'nba' / 'quotes'
    per_day = {}
    if quote_root.exists():
        for path in sorted(quote_root.glob('*.jsonl.gz')):
            day_rows = observed_lines(read_jsonl_gz(path))
            per_day[path.stem.replace('.jsonl', '')] = day_rows
    closing_root = history / 'odds' / 'nba' / 'closing'
    closing_root.mkdir(parents=True, exist_ok=True)
    combined = []
    for day, day_rows in per_day.items():
        day_path = closing_root / f'{day}.csv'
        with day_path.open('w', encoding='utf-8', newline='') as handle:
            writer = csv.DictWriter(handle, fieldnames=CLOSING_COLUMNS, extrasaction='ignore')
            writer.writeheader()
            writer.writerows(day_rows)
        combined.extend(day_rows)
    combined_path = history / 'odds' / 'nba' / 'closing_lines.csv'
    with combined_path.open('w', encoding='utf-8', newline='') as handle:
        writer = csv.DictWriter(handle, fieldnames=CLOSING_COLUMNS, extrasaction='ignore')
        writer.writeheader()
        writer.writerows(combined)
    return combined


def games_with(rows, venue):
    return {row['game_id'] for row in rows if row.get('venue') == venue and row.get('raw_price') is not None}


def build_report(slate, rows, unmatched, errors, outside, extra):
    by_venue = Counter(row['venue'] for row in rows if row.get('raw_price') is not None)
    slate_ids = [game['game_id'] for game in slate]
    coverage = []
    for game in slate:
        matched_rows = [row for row in rows if row['game_id'] == game['game_id'] and row.get('raw_price') is not None]
        venues = sorted({row['venue'] for row in matched_rows})
        coverage.append({
            'game_id': game['game_id'],
            'away': game['away'],
            'home': game['home'],
            'scheduled_start_utc': iso(game['start']),
            'draftkings': 'draftkings' in venues,
            'kalshi': 'kalshi' in venues,
            'polymarket_us': 'polymarket_us' in venues,
            'polymarket_intl': 'polymarket_intl' in venues,
            'venues': venues,
        })
    samples = {}
    for venue in ('draftkings', 'kalshi', 'polymarket_us', 'polymarket_intl'):
        picked = [row for row in rows if row.get('venue') == venue][:2]
        samples[venue] = picked
    return {
        'sport': 'nba',
        'slate_games': len(slate),
        'slate': coverage,
        'board_games_outside_today_tomorrow': outside,
        'priced_rows': len([row for row in rows if row.get('raw_price') is not None]),
        'rows_with_missing_price': len([row for row in rows if row.get('raw_price') is None]),
        'venues': dict(by_venue),
        'draftkings_games': len(games_with(rows, 'draftkings')),
        'kalshi_games': len(games_with(rows, 'kalshi')),
        'polymarket_us_games': len(games_with(rows, 'polymarket_us')),
        'polymarket_intl_games': len(games_with(rows, 'polymarket_intl')),
        'unmatched_count': len(unmatched),
        'unmatched_reasons': dict(Counter(item.get('reason') for item in unmatched)),
        'unmatched': unmatched,
        'errors': errors,
        'samples': samples,
        'slate_game_ids': slate_ids,
        **extra,
    }


def render_report(report) -> str:
    lines = [
        f"NBA slate (today and tomorrow, Eastern): {report['slate_games']} games",
        f"DraftKings prices: {report['draftkings_games']} of {report['slate_games']} games",
        f"Kalshi order books matched: {report['kalshi_games']} of {report['slate_games']} games",
        f"Polymarket US order books matched: {report.get('polymarket_us_games', 0)} of {report['slate_games']} games",
        f"Polymarket international order books matched: {report.get('polymarket_intl_games', 0)} of {report['slate_games']} games",
        f"Priced quote rows: {report['priced_rows']}",
        f"Quote rows with a missing price: {report['rows_with_missing_price']}",
        f"Unmatched markets: {report['unmatched_count']}",
        f"Errors: {len(report['errors'])}",
    ]
    if report.get('board_games_outside_today_tomorrow'):
        lines.append('Board games outside today/tomorrow were not stored: '
                     + ', '.join(report['board_games_outside_today_tomorrow']))
    lines.append('Games:')
    for game in report['slate']:
        flags = []
        flags.append('DK' if game['draftkings'] else 'no DK')
        flags.append('Kalshi' if game['kalshi'] else 'no Kalshi')
        flags.append('Polymarket US' if game.get('polymarket_us') else 'no Polymarket US')
        flags.append('Polymarket intl' if game.get('polymarket_intl') else 'no Polymarket intl')
        lines.append(f"  {game['away']} at {game['home']}  {game['scheduled_start_utc']}  {', '.join(flags)}")
    if report['venues']:
        others = ', '.join(f'{name} {count}' for name, count in sorted(report['venues'].items()))
        lines.append('Priced rows by venue: ' + others)
    if report['unmatched_reasons']:
        lines.append('Unmatched reasons:')
        for reason, count in sorted(report['unmatched_reasons'].items(), key=lambda item: (-item[1], item[0] or '')):
            lines.append(f'  {count}  {reason}')
    for item in report['unmatched'][:25]:
        lines.append(f"  - {item.get('venue')} {item.get('title')}: {item.get('reason')}")
    if len(report['unmatched']) > 25:
        lines.append(f"  - … {len(report['unmatched']) - 25} more unmatched markets are in the saved report")
    if report['errors']:
        lines.append('Errors:')
        for error in report['errors'][:25]:
            lines.append(f'  - {error}')
    if report.get('polymarket_skipped'):
        skipped = ', '.join(f'{name} {count}' for name, count in sorted(report['polymarket_skipped'].items()))
        lines.append('Polymarket markets skipped as not moneylines: ' + skipped)
    if report.get('note'):
        lines.append(report['note'])
    return '\n'.join(lines)


def markdown_report(report) -> str:
    text = ['## NBA odds snapshot', '', render_report(report), '']
    text.append('First and last prices in `closing_lines.csv` are the first and last pregame quotes this collector saw. They are not an official open or close.')
    text.append('')
    return '\n'.join(text) + '\n'


def write_step_summary(report):
    path = os.environ.get('GITHUB_STEP_SUMMARY')
    if not path:
        return
    with open(path, 'a', encoding='utf-8') as handle:
        handle.write(markdown_report(report))


def save_snapshot(history: Path, capture: datetime, rows, unmatched, report, raw_parts):
    history.mkdir(parents=True, exist_ok=True)
    by_day = {}
    for row in rows:
        day = eastern_date(row.get('scheduled_start_utc')) or capture.astimezone(EASTERN).date()
        by_day.setdefault(day.isoformat(), []).append(row)
    for day, day_rows in by_day.items():
        append_jsonl_gz(history / 'odds' / 'nba' / 'quotes' / f'{day}.jsonl.gz', day_rows)
    if unmatched:
        day = capture.astimezone(EASTERN).date().isoformat()
        append_jsonl_gz(history / 'odds' / 'nba' / 'unmatched' / f'{day}.jsonl.gz', unmatched)
    write_closing(history)
    stamp = capture.astimezone(timezone.utc).strftime('%Y-%m-%dT%H%M%SZ')
    raw_dir = history / 'odds' / 'nba' / 'raw' / stamp
    manifest = {'capture_utc': iso(capture), 'files': {}}
    for name, payload, key_fields in raw_parts:
        if payload is None:
            continue
        manifest['files'][name] = store_bytes(raw_dir, name, payload, key_fields)
    raw_dir.mkdir(parents=True, exist_ok=True)
    (raw_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    report_path = history / 'odds' / 'nba' / 'reports' / f'{stamp}.json'
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    return report_path


def espn_games(payload):
    games = []
    for event in (payload or {}).get('events') or []:
        if not isinstance(event, dict) or not re.fullmatch(r'\d{1,12}', str(event.get('id') or '')):
            continue
        competition = None
        for row in event.get('competitions') or []:
            if str(row.get('id')) == str(event.get('id')):
                competition = row
                break
        if competition is None and event.get('competitions'):
            competition = event['competitions'][0]
        if not isinstance(competition, dict):
            continue
        start = parse_time(competition.get('date') or event.get('date'))
        competitors = competition.get('competitors') or []
        away = next((row for row in competitors if row.get('homeAway') == 'away'), None)
        home = next((row for row in competitors if row.get('homeAway') == 'home'), None)
        away_name = str(((away or {}).get('team') or {}).get('displayName') or '').strip()
        home_name = str(((home or {}).get('team') or {}).get('displayName') or '').strip()
        if not start or not away_name or not home_name:
            continue
        state = (competition.get('status') or {}).get('type') or {}
        shell = game_shell({
            'id': f'espn:nba:{event["id"]}',
            'away_team': away_name,
            'home_team': home_name,
            'commence_time': iso(start),
            'in_play': state.get('state') == 'in',
        }, start)
        if shell:
            games.append(shell)
    return games


def historical_rows(payload, slate, snapshot_time: datetime):
    rows = []
    unmatched = []
    data = payload.get('data') if isinstance(payload, dict) else None
    if not isinstance(data, list):
        raise RuntimeError('Odds API historical payload had no data list')
    usable = [game for game in slate if game.get('home_id') and game.get('away_id')]
    for event in data:
        if not isinstance(event, dict):
            continue
        start = parse_time(event.get('commence_time'))
        away = str(event.get('away_team') or '').strip()
        home = str(event.get('home_team') or '').strip()
        title = f'{away} at {home}'
        game, reason = match_to_slate(usable, [away, home], start, eastern_date(start) if start else None)
        if reason or game is None:
            unmatched.append({
                'venue': 'draftkings',
                'venue_market_id': event.get('id'),
                'title': title,
                'teams': [away, home],
                'listed_date': eastern_date(start).isoformat() if start else None,
                'start': iso(start) if start else None,
                'reason': reason or 'no slate game',
                'source': 'the_odds_api',
            })
            continue
        for book in event.get('bookmakers') or []:
            if str(book.get('key') or '') != 'draftkings':
                continue
            updated = parse_time(book.get('last_update')) or snapshot_time
            for market in book.get('markets') or []:
                if market.get('key') != 'h2h':
                    continue
                for outcome in market.get('outcomes') or []:
                    label = str(outcome.get('name') or '').strip()
                    price = american_price(outcome.get('price'))
                    side, side_reason = outcome_side(game, label)
                    if price is None or side is None:
                        unmatched.append({
                            'venue': 'draftkings',
                            'venue_market_id': event.get('id'),
                            'title': title,
                            'reason': side_reason or f'unusable historical price for {label}',
                            'source': 'the_odds_api',
                        })
                        continue
                    side_name, team_name = side
                    rows.append(blank_quote(
                        capture_utc=iso(snapshot_time),
                        provider_timestamp=iso(updated),
                        provider_timestamp_source='book_last_update' if book.get('last_update') else 'odds_api_snapshot',
                        game_id=game['game_id'],
                        scheduled_start_utc=iso(game['start']),
                        home=game['home'],
                        away=game['away'],
                        venue='draftkings',
                        venue_market_id=f'draftkings:{game["game_id"]}:h2h',
                        outcome=team_name,
                        side=side_name,
                        raw_price=price,
                        price_format='american',
                        implied_prob=american_implied(price),
                        minutes_to_start=minutes_to_start(game['start'], snapshot_time),
                        game_status=status_at(False, game['start'], snapshot_time),
                        source='the_odds_api',
                        observation='historical',
                    ))
    return rows, unmatched


def run_live(args, client=None, now=None):
    client = client or Client()
    now = now or datetime.now(timezone.utc)
    history = Path(args.history_dir)
    print(f'Collecting the NBA board at {iso(now)}', flush=True)
    board_response = client.get_bytes(args.board_url)
    board_captured = datetime.now(timezone.utc)
    board = board_response.json()
    slate, rows, errors, outside = quotes_from_board(board, board_captured)
    raw_parts = [(
        'verdict',
        board_response.content,
        {'fixture_ids': [game['game_id'] for game in slate], 'generated_at': board.get('generated_at')},
    )]
    unmatched = []
    extra = {'capture_utc': iso(now), 'polymarket_us_note': POLYMARKET_US_NOTE, 'polymarket_intl_note': POLYMARKET_INTL_NOTE}
    series_cache_path = history / 'odds' / 'nba' / 'kalshi_series.json'

    try:
        series, cache, series_bytes = discover_kalshi_series(client, series_cache_path, now)
        series_cache_path.parent.mkdir(parents=True, exist_ok=True)
        series_cache_path.write_text(json.dumps(cache, indent=2, sort_keys=True) + '\n', encoding='utf-8')
        events = []
        event_blobs = []
        cursor = None
        seen_cursors = set()
        pages = 0
        while pages < 10:
            params = {
                'series_ticker': series.get('ticker'),
                'status': 'open',
                'with_nested_markets': 'true',
                'limit': '100',
            }
            if cursor:
                params['cursor'] = cursor
            response = client.get_bytes(f'{KALSHI_API}/events', params=params)
            event_blobs.append(response.content)
            payload = response.json()
            page = payload.get('events') if isinstance(payload, dict) else None
            if not isinstance(page, list):
                raise RuntimeError('Kalshi events response was unreadable')
            events.extend(page)
            cursor = payload.get('cursor') or ''
            pages += 1
            if not cursor or cursor in seen_cursors:
                break
            seen_cursors.add(cursor)
        candidates = kalshi_candidates(events)
        matched, missed = attach_candidates(slate, candidates)
        # Candidates rejected inside kalshi_rows (outcome conflicts) are added after the book call.
        book_rows, book_errors, book_index = kalshi_rows(client, matched, utcnow, cache.get('fee'))
        rows.extend(book_rows)
        errors.extend(book_errors)
        for candidate in matched:
            if candidate.get('reject_reason'):
                missed.append({
                    'venue': 'kalshi',
                    'venue_market_id': candidate.get('market_id'),
                    'title': candidate.get('title'),
                    'reason': candidate['reject_reason'],
                })
        unmatched.extend(missed)
        raw_parts.append(('kalshi_series', series_bytes, {'ticker': series.get('ticker'), 'title': series.get('title')}))
        raw_parts.append(('kalshi_events', b''.join(event_blobs), {
            'event_tickers': [event.get('event_ticker') for event in events if isinstance(event, dict)],
            'books': book_index,
        }))
        extra['kalshi_series'] = series.get('ticker')
    except Exception as exc:
        errors.append(f'Kalshi: {type(exc).__name__}: {exc}')

    try:
        us = collect_polymarket_us(client, slate, now)
        rows.extend(us['rows'])
        unmatched.extend(us['unmatched'])
        errors.extend(us['errors'])
        raw_parts.append(('polymarket_us_sports', us['sports_bytes'], {'league': us['league']}))
        raw_parts.append(('polymarket_us_events', us['event_bytes'], {
            'books': us['books'], 'events_outside_window': us['outside'],
        }))
        extra['polymarket_us_league'] = us['league']
        extra['polymarket_us_events_outside_window'] = us['outside']
        if us['stopped_after_window']:
            extra['polymarket_us_paging'] = 'Stopped requesting later league events after the slate window.'
    except Exception as exc:
        errors.append(f'Polymarket US: {type(exc).__name__}: {exc}')

    try:
        sport, sports_bytes = discover_polymarket_nba(client)
        window_start, window_end = slate_bounds(now)
        fetch_start = window_start - timedelta(hours=8)
        fetch_end = window_end + timedelta(hours=8)
        events, hashes = polymarket_events(client, sport['series'], fetch_start, fetch_end)
        candidates, details, skipped = polymarket_candidates(client, events)
        matched, missed = attach_candidates(slate, candidates)
        book_rows, book_errors, book_index = polymarket_rows(client, matched, utcnow)
        rows.extend(book_rows)
        errors.extend(book_errors)
        unmatched.extend(missed)
        moneyline_keys = [{
            'id': item.get('market_id'),
            'title': item.get('title'),
            'slug': item.get('slug'),
            'start': iso(item['start']) if item.get('start') else None,
            'reject_reason': item.get('reject_reason'),
        } for item in candidates]
        raw_parts.append(('polymarket_sports', sports_bytes, {'sport': 'nba', 'series': sport.get('series')}))
        # The events payload is mostly props. Keep its hash and the moneyline fields.
        raw_parts.append(('polymarket_events', None, None))
        extra['polymarket_event_sha256'] = hashes
        extra['polymarket_series'] = sport.get('series')
        extra['polymarket_skipped'] = dict(skipped)
        raw_dir_note = {
            'sha256': hashes,
            'stored': None,
            'reason': 'full events payload includes spreads, totals, and props; moneyline key fields are stored',
            'key_fields': 'polymarket_moneylines.json.gz',
        }
        extra['polymarket_raw'] = raw_dir_note
        extra['polymarket_moneyline_keys'] = moneyline_keys
        extra['polymarket_books'] = book_index
        extra['polymarket_details'] = details
    except Exception as exc:
        errors.append(f'Polymarket international: {type(exc).__name__}: {exc}')

    report = build_report(slate, rows, unmatched, errors, outside, extra)
    text = render_report(report)
    print(text, flush=True)
    write_step_summary(report)
    # Polymarket's fat body is not stored. Write the moneyline key fields beside the other raw files.
    report_path = save_snapshot(history, now, rows, unmatched, report, [
        part for part in raw_parts if part[1] is not None
    ])
    if extra.get('polymarket_moneyline_keys') is not None:
        stamp = now.astimezone(timezone.utc).strftime('%Y-%m-%dT%H%M%SZ')
        raw_dir = history / 'odds' / 'nba' / 'raw' / stamp
        write_gzip_json(raw_dir / 'polymarket_moneylines.json.gz', {
            'sha256': extra.get('polymarket_event_sha256'),
            'moneylines': extra.get('polymarket_moneyline_keys'),
            'books': extra.get('polymarket_books'),
            'details': extra.get('polymarket_details'),
        })
        manifest_path = raw_dir / 'manifest.json'
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
        manifest['files']['polymarket_events'] = extra.get('polymarket_raw')
        manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    print(f'Saved under {history} ({report_path.name})', flush=True)
    return 0


def run_historical(args, client=None):
    when = parse_time(args.history)
    if when is None:
        print('The history time was not a valid ISO timestamp. Nothing was stored.', file=sys.stderr)
        return 1
    key = os.environ.get('ODDS_API_KEY', '').strip()
    if not key:
        print('ODDS_API_KEY is not set. Historical Odds API snapshot skipped.')
        report = {
            'sport': 'nba', 'slate_games': 0, 'slate': [], 'priced_rows': 0,
            'rows_with_missing_price': 0, 'venues': {}, 'draftkings_games': 0,
            'kalshi_games': 0, 'polymarket_us_games': 0, 'polymarket_intl_games': 0, 'unmatched_count': 0,
            'unmatched_reasons': {}, 'unmatched': [], 'errors': [], 'samples': {},
            'board_games_outside_today_tomorrow': [],
            'note': 'ODDS_API_KEY is not set. Historical DraftKings snapshot skipped.',
        }
        print(render_report(report))
        write_step_summary(report)
        return 0
    client = client or Client()
    now = datetime.now(timezone.utc)
    # The key stays in the request parameters and is never printed.
    response = client.get_bytes(ODDS_API_HISTORICAL, params={
        'apiKey': key,
        'regions': 'us',
        'markets': 'h2h',
        'oddsFormat': 'american',
        'bookmakers': 'draftkings',
        'date': iso(when),
    })
    payload = response.json()
    snapshot_time = parse_time(payload.get('timestamp')) if isinstance(payload, dict) else None
    snapshot_time = snapshot_time or when
    slate = []
    try:
        board = client.get_bytes(args.board_url).json()
        live_slate, _, board_errors, _ = quotes_from_board(board, snapshot_time)
        slate.extend(live_slate)
    except RuntimeError as exc:
        board_errors = [f'Verdict board: {exc}']
    dates = set()
    for event in (payload.get('data') or []) if isinstance(payload, dict) else []:
        day = eastern_date(event.get('commence_time')) if isinstance(event, dict) else None
        if day:
            dates.add(day)
    dates.add(when.astimezone(EASTERN).date())
    for day in sorted(dates):
        try:
            espn = client.get_bytes(ESPN_SCOREBOARD, params={'dates': day.strftime('%Y%m%d'), 'limit': '100'}).json()
        except RuntimeError as exc:
            board_errors.append(f'ESPN {day.isoformat()}: {exc}')
            continue
        for game in espn_games(espn):
            if any(existing['game_id'] == game['game_id'] for existing in slate):
                continue
            if any(
                existing.get('home_id') and existing['home_id'] == game['home_id']
                and existing.get('away_id') == game['away_id']
                and existing['eastern_date'] == game['eastern_date']
                for existing in slate
            ):
                continue
            slate.append(game)
    rows, unmatched = historical_rows(payload, slate, snapshot_time)
    history = Path(args.history_dir)
    report = build_report(slate, rows, unmatched, board_errors, [], {
        'capture_utc': iso(snapshot_time),
        'observation': 'historical',
        'requested_timestamp': iso(when),
        'note': 'Historical DraftKings snapshot from The Odds API. This is not a live Kalshi or Polymarket capture.',
    })
    print(render_report(report), flush=True)
    write_step_summary(report)
    save_snapshot(history, snapshot_time, rows, unmatched, report, [(
        'odds_api_historical',
        response.content,
        {'timestamp': payload.get('timestamp') if isinstance(payload, dict) else None, 'events': len(rows)},
    )])
    return 0


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Take one NBA moneyline snapshot and exit.')
    parser.add_argument('--history-dir', default='odds-history-out', help='Folder or odds-history checkout to update')
    parser.add_argument('--board-url', default=VERDICT_BOARD)
    parser.add_argument('--history', metavar='ISO', help='Past DraftKings snapshot time from The Odds API')
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    try:
        if args.history:
            return run_historical(args)
        return run_live(args)
    except RuntimeError as exc:
        print(f'collector failed: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
