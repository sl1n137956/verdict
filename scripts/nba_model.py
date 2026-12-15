#!/usr/bin/env python3
"""NBA game model: ESPN box scores -> pregame features -> walk-forward backtest.

  python scripts/nba_model.py fetch 2009 2027   # download seasons (end year), cached per game
  python scripts/nba_model.py backtest          # features, train on past seasons, test on the next
  python scripts/nba_model.py predict [out.json] # refresh this season, predict the next 3 days with ESPN's injury report

Every feature for a game uses only games that finished before it. Who is out comes
from the box score (a rotation player missing or DNP); in live use that is the
pregame injury report, known before tip.
Python 3.11+, numpy, requests.
"""
from __future__ import annotations

import gzip
import json
import math
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import requests

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / 'data' / 'nba' / 'espn'
BASE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba'
S = requests.Session()
S.headers['User-Agent'] = 'verdict-research'


def get(url, tries=4):
    for i in range(tries):
        try:
            r = S.get(url, timeout=30)
            if r.status_code == 200:
                return r.json()
            if r.status_code == 404:
                return None
        except (requests.RequestException, ValueError):
            pass
        time.sleep(2 ** i)
    return None


def season_dates(end_year):
    d, stop = date(end_year - 1, 10, 1), date(end_year, 6, 30)
    while d <= stop:
        yield d
        d += timedelta(days=1)


def list_games(end_year):
    def day(d):
        js = get(f'{BASE}/scoreboard?dates={d:%Y%m%d}&limit=100') or {}
        return [e for e in js.get('events', []) if e.get('season', {}).get('type') in (2, 3)
                and e.get('status', {}).get('type', {}).get('completed')]
    with ThreadPoolExecutor(8) as ex:
        events = [e for day_events in ex.map(day, season_dates(end_year)) for e in day_events]
    return {e['id']: e for e in events}


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def att(made_att):
    parts = str(made_att or '').split('-')
    return num(parts[1]) or 0 if len(parts) == 2 else 0


def compact(event, summary):
    comp = event['competitions'][0]
    teams = {c['homeAway']: c for c in comp['competitors']}
    game = {
        'id': event['id'], 'date': event['date'], 'type': event['season']['type'],
        'neutral': bool(comp.get('neutralSite')),
        'home': teams['home']['team']['abbreviation'], 'away': teams['away']['team']['abbreviation'],
        'hs': int(teams['home']['score']), 'as': int(teams['away']['score']),
        'players': [], 'line': None,
    }
    for side in (summary or {}).get('boxscore', {}).get('players', []):
        abbr = side['team']['abbreviation']
        stat = (side.get('statistics') or [{}])[0]
        labels = stat.get('labels') or []
        for a in stat.get('athletes') or []:
            if not (a.get('athlete') or {}).get('id'):
                continue  # a few old box scores carry an unnamed row
            row = dict(zip(labels, a.get('stats') or []))
            mins = num(str(row.get('MIN', '')).split(':')[0]) or 0.0
            game['players'].append({
                'id': a['athlete']['id'], 'name': a['athlete'].get('shortName'), 'team': abbr,
                'min': mins if not a.get('didNotPlay') else 0.0,
                'pts': num(row.get('PTS')) or 0, 'reb': num(row.get('REB')) or 0, 'ast': num(row.get('AST')) or 0,
                'stl': num(row.get('STL')) or 0, 'blk': num(row.get('BLK')) or 0, 'to': num(row.get('TO')) or 0,
                'pm': num(row.get('+/-')) or 0,
                'fga': att(row.get('FG')), 'fta': att(row.get('FT')),
            })
    for pc in (summary or {}).get('pickcenter') or []:
        spread = num(pc.get('spread'))
        if spread is not None:
            game['line'] = {'book': pc['provider']['name'], 'spread': spread, 'total': num(pc.get('overUnder')),
                            'hml': num((pc.get('homeTeamOdds') or {}).get('moneyLine')),
                            'aml': num((pc.get('awayTeamOdds') or {}).get('moneyLine'))}
            break
    return game


def fetch(first, last):
    RAW.mkdir(parents=True, exist_ok=True)
    for year in range(first, last + 1):
        path = RAW / f'{year}.jsonl.gz'
        have = {}
        if path.exists():
            with gzip.open(path, 'rt') as f:
                have = {g['id']: g for g in map(json.loads, f)}
        events = list_games(year)
        todo = [e for i, e in events.items() if i not in have or not have[i]['players'] or 'fga' not in have[i]['players'][0]]
        print(f'{year}: {len(events)} finished games, {len(todo)} to download', flush=True)
        with ThreadPoolExecutor(16) as ex:
            for g in ex.map(lambda e: compact(e, get(f'{BASE}/summary?event={e["id"]}')), todo):
                have[g['id']] = g
        with gzip.open(path, 'wt') as f:
            for g in sorted(have.values(), key=lambda g: g['date']):
                f.write(json.dumps(g, separators=(',', ':')) + '\n')
        print(f'{year}: saved {len(have)} games, {sum(1 for g in have.values() if g["players"])} with box scores, '
              f'{sum(1 for g in have.values() if g["line"])} with a line', flush=True)



# ---------------------------------------------------------------- features

# NBA franchise codes ESPN has used since 2004; anything else (All-Star, exhibitions) is dropped.
TEAMS = {'ATL', 'BOS', 'BKN', 'NJ', 'CHA', 'CHI', 'CLE', 'DAL', 'DEN', 'DET', 'GS', 'HOU', 'IND', 'LAC', 'LAL', 'MEM', 'MIA', 'MIL', 'MIN', 'NO', 'NOH', 'NOK', 'NY', 'OKC', 'SEA', 'ORL', 'PHI', 'PHX', 'POR', 'SAC', 'SA', 'TOR', 'UTAH', 'UTA', 'WSH'}


def box_value(p):
    """Game Score style production, with shooting cost so volume without efficiency is not rewarded."""
    return p['pts'] - 0.45 * p['fga'] - 0.2 * p['fta'] + 0.45 * p['reb'] + 0.7 * p['ast'] + p['stl'] + 0.7 * p['blk'] - p['to']


def load_games():
    games = []
    for path in sorted(RAW.glob('*.jsonl.gz')):
        season = int(path.name[:4])
        with gzip.open(path, 'rt') as f:
            for g in map(json.loads, f):
                g['season'] = season
                if g['home'] in TEAMS and g['away'] in TEAMS:  # drops All-Star and exhibition teams
                    games.append(g)
    games.sort(key=lambda g: g['date'])
    return games


# Travel, time zones and altitude were tested and dropped: they did not improve the walk-forward backtest.
FEATURES = ['home', 'elo', 'form', 'roster', 'roster_pm', 'missing', 'missing_pm', 'out_min', 'rest', 'b2b', 'three_in_four', 'playoff']
GROUPS = {
    'team rating (Elo)': ['elo'], 'recent form': ['form'],
    'player ratings (roster)': ['roster', 'roster_pm'],
    'injuries / who is out': ['missing', 'missing_pm', 'out_min'],
    'rest and schedule': ['rest', 'b2b', 'three_in_four'],
}
LABELS = {'Team rating': ['elo'], 'Recent form': ['form'], 'Player quality': ['roster', 'roster_pm'],
          'Injuries': ['missing', 'missing_pm', 'out_min'], 'Rest': ['rest', 'b2b', 'three_in_four'], 'Home court': ['home', 'playoff']}
REPL = -0.05  # box value per minute of a replacement-level player


def build_rows(games):
    elo = defaultdict(lambda: 1500.0)
    elo_season = {}
    form = defaultdict(float)
    last = {}            # team -> last game time
    names = {}
    recent = defaultdict(list)  # team -> recent game dates
    pval = {}            # player id -> [minutes seen, value per min, pm per min]
    pmin = defaultdict(lambda: defaultdict(float))  # team -> player -> expected minutes
    rows = []
    for g in games:
        when = datetime.fromisoformat(g['date'].replace('Z', '+00:00'))
        h, a = g['home'], g['away']
        for t in (h, a):
            if elo_season.get(t) != g['season']:
                elo[t] = 1500 + 0.75 * (elo[t] - 1500)
                elo_season[t] = g['season']
                form[t] *= 0.5
        played = defaultdict(set)
        for p in g['players']:
            if p['min'] > 0:
                played[p['team']].add(p['id'])

        def side(t):
            exp = pmin[t]
            rot = sorted(exp.items(), key=lambda kv: -kv[1])[:13]
            def strength(col):
                tot = sum(m for _, m in rot)
                scale = min(1.0, 240 / tot) if tot else 0
                val = sum(m * scale * pval.get(pid, (0, REPL, 0))[col] for pid, m in rot)
                return val + max(0, 240 - tot * scale) * (REPL if col == 1 else 0)
            # Upcoming games have no box score: everyone in the rotation plays unless the injury report says Out.
            ids_today = {pid for pid, _ in rot if pid not in g['out']} if g.get('upcoming') else played.get(t, set())
            # Out tonight = a regular (12+ expected minutes) who did not play; value lost vs a replacement.
            out = [(pid, m) for pid, m in rot if m >= 12 and pid not in ids_today]
            def lost(col):
                return sum(m * (pval.get(pid, (0, REPL, 0))[col] - (REPL if col == 1 else 0)) for pid, m in out)
            prev = last.get(t)
            rest = min(3.0, (when - prev).total_seconds() / 86400 - 0.5) if prev else 3.0
            dates = [d for d in recent[t] if (when - d).days < 4]
            return dict(roster=strength(1) if rot else 0, roster_pm=strength(2) if rot else 0,
                        missing=lost(1), missing_pm=lost(2), out_min=sum(m for _, m in out) / 48,
                        rest=rest, b2b=float(rest < 1), three_in_four=float(len(dates) >= 2),
                        known=bool(rot) and bool(ids_today), out=[{'name': names.get(pid, pid), 'min': round(m)} for pid, m in out])
        H, A = side(h), side(a)
        x = dict(home=0.0 if g['neutral'] else 1.0, elo=(elo[h] - elo[a]) / 25, form=form[h] - form[a],
                 playoff=float(g['type'] == 3))
        for k in ('roster', 'roster_pm', 'missing', 'missing_pm', 'out_min', 'rest', 'b2b', 'three_in_four'):
            x[k] = H[k] - A[k]
        margin = g['hs'] - g['as']
        line = g.get('line') or {}
        rows.append(dict(id=g['id'], season=g['season'], date=g['date'][:10], home_team=h, away_team=a, x=x,
                         margin=margin, spread=line.get('spread'), book=line.get('book'), known=H['known'] and A['known'],
                         out={'home': H['out'], 'away': A['out']}, starts=g['date'], upcoming=bool(g.get('upcoming'))))
        if g.get('upcoming'):
            continue
        # ---- update state with the result (after the row is written)
        exp_margin = (elo[h] - elo[a] + (0 if g['neutral'] else 100)) / 28
        k = 20 * ((abs(margin) + 3) ** 0.8) / (7.5 + 0.006 * abs(elo[h] - elo[a]))
        win = 1.0 if margin > 0 else 0.0
        pwin = 1 / (1 + 10 ** (-(elo[h] - elo[a] + (0 if g['neutral'] else 100)) / 400))
        elo[h] += k * (win - pwin)
        elo[a] -= k * (win - pwin)
        form[h] = 0.85 * form[h] + 0.15 * (margin - exp_margin)
        form[a] = 0.85 * form[a] + 0.15 * (-margin + exp_margin)
        for t in (h, a):
            last[t] = when
            recent[t] = [d for d in recent[t] if (when - d).days < 4] + [when]
            for pid in list(pmin[t]):
                if pid not in played.get(t, set()):
                    pmin[t][pid] *= 0.9  # out tonight: slowly fades from the rotation
                    if pmin[t][pid] < 3:
                        del pmin[t][pid]
        has_pm = any(p['pm'] for p in g['players'])  # box scores before ~2008 have no +/-
        for p in g['players']:
            if p['min'] <= 0:
                continue
            t = p['team']
            names[p['id']] = p['name']
            pmin[t][p['id']] = 0.8 * pmin[t].get(p['id'], p['min']) + 0.2 * p['min']
            seen, v, pm = pval.get(p['id'], (0.0, REPL, 0.0))
            w = p['min'] / (seen + p['min'] + 150)  # 150 prior minutes at replacement keep small samples humble
            v += w * (box_value(p) / p['min'] - v)
            if has_pm:
                pm += w * (p['pm'] / p['min'] - pm)
            pval[p['id']] = (min(seen + p['min'], 3000), v, pm)
    return rows


# ---------------------------------------------------------------- model

def norm_cdf(z):
    return 0.5 * (1 + math.erf(z / math.sqrt(2)))


def fit(rows, feats, ridge=5.0):
    X = np.array([[r['x'][f] for f in feats] for r in rows])
    y = np.array([r['margin'] for r in rows], float)
    mu, sd = X.mean(0), X.std(0)
    sd[sd < 1e-6] = 1.0  # a constant column (no neutral games) must not blow up
    Z = np.c_[np.ones(len(X)), (X - mu) / sd]
    pen = ridge * np.eye(Z.shape[1]); pen[0, 0] = 0
    beta = np.linalg.solve(Z.T @ Z + pen, Z.T @ y)
    sigma = float(np.std(y - Z @ beta))
    return dict(feats=feats, mu=mu, sd=sd, beta=beta, sigma=sigma)


def predict_rows(m, rows):
    X = np.array([[r['x'][f] for f in m['feats']] for r in rows])
    return np.c_[np.ones(len(X)), (X - m['mu']) / m['sd']] @ m['beta']


def scores(p, win):
    p = np.clip(p, 1e-4, 1 - 1e-4)
    return dict(acc=float(np.mean((p > 0.5) == win)), brier=float(np.mean((p - win) ** 2)),
                logloss=float(-np.mean(win * np.log(p) + (1 - win) * np.log(1 - p))))


def walk_forward(rows, feats, first_test):
    out = []
    for season in sorted({r['season'] for r in rows}):
        if season < first_test:
            continue
        train = [r for r in rows if r['season'] < season]
        test = [r for r in rows if r['season'] == season and r['margin'] != 0]
        if not test:
            continue
        m = fit(train, feats)
        mar = predict_rows(m, test)
        for r, pm in zip(test, mar):
            out.append((r, float(pm), norm_cdf(pm / m['sigma'])))
    return out


def backtest(first_test=2012):
    games = load_games()
    rows = [r for r in build_rows(games) if r['season'] >= 2005]  # 2004 only warms up ratings
    rows = [r for r in rows if r['known']]
    print(f'{len(rows)} games with box scores, seasons {rows[0]["season"]}-{rows[-1]["season"]}')
    res = walk_forward(rows, FEATURES, first_test)
    win = np.array([r['margin'] > 0 for r, _, _ in res], float)
    p = np.array([q for _, _, q in res])
    report = {'tested_games': len(res), 'seasons': f'{first_test}-{rows[-1]["season"]}', 'model': scores(p, win)}
    report['home_team_always'] = scores(np.full(len(win), 0.6), win)
    elo_only = walk_forward(rows, ['home', 'elo'], first_test)
    report['elo_only'] = scores(np.array([q for _, _, q in elo_only]), win)
    # Market: spread -> win chance with the usual NBA 12-point spread of outcomes.
    with_line = [(r, pm, q) for r, pm, q in res if r['spread'] is not None]
    wl = np.array([r['margin'] > 0 for r, _, _ in with_line], float)
    report['games_with_line'] = len(with_line)
    report['model_on_line_games'] = scores(np.array([q for _, _, q in with_line]), wl)
    report['market_on_line_games'] = scores(np.array([norm_cdf(-r['spread'] / 12) for r, _, _ in with_line]), wl)
    # Against the spread: when the model disagrees with the line by N points, does its side cover?
    ats = {}
    for edge in (0, 1, 2, 3, 4, 6):
        picks = [(r, pm) for r, pm, _ in with_line if abs(pm + r['spread']) >= edge and r['margin'] + r['spread'] != 0]
        hits = sum(1 for r, pm in picks if (pm + r['spread'] > 0) == (r['margin'] + r['spread'] > 0))
        ats[f'{edge}+ pts'] = dict(picks=len(picks), per_season=round(len(picks) / max(1, len({r['season'] for r, _ in picks})), 0),
                                   cover=round(hits / max(1, len(picks)), 4))
    report['against_spread'] = ats
    base = report['model']['logloss']
    report['feature_groups'] = {}
    for name, fs in GROUPS.items():
        drop = walk_forward(rows, [f for f in FEATURES if f not in fs], first_test)
        ll = scores(np.array([q for _, _, q in drop]), win)['logloss']
        report['feature_groups'][name] = round(ll - base, 5)  # > 0: removing it hurts, so it helps
    m = fit(rows, FEATURES)
    report['weights_per_sd'] = {f: round(float(b), 3) for f, b in zip(FEATURES, m['beta'][1:])}
    report['sigma'] = round(m['sigma'], 2)
    per = defaultdict(list)
    for (r, _, q), w in zip(res, win):
        per[r['season']].append((q, w))
    report['by_season'] = {s: {'games': len(v), **{k: round(x, 4) for k, x in scores(np.array([q for q, _ in v]), np.array([w for _, w in v])).items()}} for s, v in sorted(per.items())}
    out = ROOT / 'data' / 'nba' / 'model_backtest.json'
    out.write_text(json.dumps(report, indent=2))
    print(json.dumps({k: v for k, v in report.items() if k != 'by_season'}, indent=2))


# ---------------------------------------------------------------- live predictions

def injured_out():
    """Team code -> athlete ids ESPN lists as Out right now."""
    out = defaultdict(set)
    for team in (get(f'{BASE}/injuries') or {}).get('injuries', []):
        for item in team.get('injuries', []):
            athlete = item.get('athlete') or {}
            href = ((athlete.get('links') or [{}])[0]).get('href', '')
            pid = athlete.get('id') or (href.split('/id/')[1].split('/')[0] if '/id/' in href else None)
            code = (athlete.get('team') or {}).get('abbreviation')
            if pid and code and item.get('status') == 'Out':
                out[code].add(str(pid))
    return out


def upcoming_games(days=3):
    out = injured_out()
    today = datetime.now(ZoneInfo('America/New_York')).date()
    games = []
    for d in (today + timedelta(days=i) for i in range(days)):
        for e in (get(f'{BASE}/scoreboard?dates={d:%Y%m%d}&limit=100') or {}).get('events', []):
            comp = e['competitions'][0]
            teams = {c['homeAway']: c['team']['abbreviation'] for c in comp['competitors']}
            if e.get('status', {}).get('type', {}).get('state') != 'pre' or not set(teams.values()) <= TEAMS:
                continue
            odds = (comp.get('odds') or [{}])[0]
            games.append({'id': e['id'], 'date': e['date'], 'type': e['season']['type'], 'neutral': bool(comp.get('neutralSite')),
                          'home': teams['home'], 'away': teams['away'], 'hs': 0, 'as': 0, 'players': [], 'upcoming': True,
                          'season': e['season']['year'], 'out': out[teams['home']] | out[teams['away']],
                          'line': {'spread': num(odds.get('spread')), 'book': (odds.get('provider') or {}).get('name'),
                                   'details': odds.get('details')} if odds.get('details') else None})
    return games


def explain(m, row):
    z = {f: (row['x'][f] - mu) / sd for f, mu, sd in zip(m['feats'], m['mu'], m['sd'])}
    beta = dict(zip(m['feats'], m['beta'][1:]))
    parts = {label: sum(beta[f] * z[f] for f in fs) for label, fs in LABELS.items()}
    parts['Home court'] += m['beta'][0]
    return {k: round(float(v), 1) for k, v in sorted(parts.items(), key=lambda kv: -abs(kv[1]))}


def backfill(rows, season):
    """This season's finished games, called by a model fit only on earlier seasons (the backtest's rule)."""
    m = fit([r for r in rows if not r['upcoming'] and 2005 <= r['season'] < season and r['known']], FEATURES)
    done = [r for r in rows if not r['upcoming'] and r['season'] == season and r['known']]
    return [{'id': r['id'], 'startsAt': r['starts'], 'home': r['home_team'], 'away': r['away_team'], 'backtest': True,
             'homeWin': round(norm_cdf(mar / m['sigma']), 3), 'margin': round(float(mar), 1)}
            for r, mar in zip(done, predict_rows(m, done) if done else [])]


def grade_history(path, picks, games, seed=()):
    """Keep the last pre-tip call for every game and grade it once the final is in."""
    try:
        history = {h['id']: h for h in json.loads(Path(path).read_text()).get('history', [])}
    except (OSError, ValueError):
        history = {}
    for h in seed:  # live calls already saved win over the backtest
        history.setdefault(h['id'], h)
    for p in picks:  # runs before tip overwrite earlier calls, so the saved one is the latest
        history[p['id']] = {k: p[k] for k in ('id', 'startsAt', 'home', 'away', 'homeWin', 'margin')}
    finals = {g['id']: g for g in games}
    for h in history.values():
        g = finals.get(h['id'])
        if not g or g['hs'] == g['as']:
            continue
        home = h['homeWin'] >= 0.5
        h['result'] = 'Won' if (g['hs'] > g['as']) == home else 'Lost'
        line = g.get('line') or {}
        # Priced at the DraftKings moneyline ESPN keeps for the game, so the calendar can show profit at one unit.
        h['odds'] = line.get('hml' if home else 'aml')
    keep = sorted(history.values(), key=lambda h: h['startsAt'])
    return keep[-2000:]  # about a season and a half


def predict(path):
    season = datetime.now(ZoneInfo('America/New_York')).year + (1 if datetime.now().month >= 8 else 0)
    fetch(season, season)  # shortcut: re-downloads this season's new box scores each run (about a minute by April); cache it on the ledger branch if runs get slow
    games = load_games()
    upcoming = upcoming_games()
    rows = build_rows(games + sorted(upcoming, key=lambda g: g['date']))
    train = [r for r in rows if not r['upcoming'] and r['season'] >= 2005 and r['known']]
    m = fit(train, FEATURES)
    lines = {g['id']: g['line'] for g in upcoming}
    report = json.loads((ROOT / 'data' / 'nba' / 'model_backtest.json').read_text())
    picks = []
    for r in (r for r in rows if r['upcoming']):
        margin = float(predict_rows(m, [r])[0])
        line = lines.get(r['id'])
        picks.append({'id': r['id'], 'startsAt': r['starts'], 'home': r['home_team'], 'away': r['away_team'],
                      'homeWin': round(norm_cdf(margin / m['sigma']), 3), 'margin': round(margin, 1),
                      'why': explain(m, r), 'out': r['out'], 'line': line,
                      # Points the model differs from the posted spread, home side; > 0 means it likes the home team more.
                      'vsLine': round(margin + line['spread'], 1) if line and line.get('spread') is not None else None})
    body = {'record': 'nba_model', 'generatedAt': datetime.now(ZoneInfo('UTC')).isoformat(timespec='seconds'),
            'trainedGames': len(train), 'backtest': {k: report[k] for k in ('tested_games', 'seasons', 'model', 'market_on_line_games', 'against_spread')},
            'games': picks, 'history': grade_history(path, picks, games, backfill(rows, season))}
    Path(path).write_text(json.dumps(body, indent=1))
    print(f'{len(picks)} upcoming games written to {path}')


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'fetch':
        fetch(int(sys.argv[2]), int(sys.argv[3]))
    elif cmd == 'backtest':
        backtest()
    elif cmd == 'predict':
        predict(sys.argv[2] if len(sys.argv) > 2 else ROOT / 'data' / 'nba-model.json')
    else:
        sys.exit(__doc__)
