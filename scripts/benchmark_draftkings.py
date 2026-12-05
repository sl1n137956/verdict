#!/usr/bin/env python3
"""DraftKings two-sided moneyline, with the vig removed.

A game counts only when both sides were captured, and each side's capture_utc
is at least 60 minutes before the listed tip. provider_timestamp is not read.
closing_lines.csv is not read.

The printed sample is not large enough to decide that DraftKings, or any
model, has a pricing edge.

Usage:
    python scripts/benchmark_draftkings.py --history-dir /path/to/odds-history
"""

from __future__ import annotations

import argparse
import sys
from collections import defaultdict
from datetime import timedelta
from pathlib import Path

import build_nba_features as feat
import collect_odds as odds
import compare_nba_models as comparison
import nba_seed_elo as seeds


SMALL_SAMPLE_SENTENCE = (
    'A small sample cannot show a pricing edge. '
    'These counts do not say whether DraftKings is mispriced, or whether any model beats it.'
)


def _implied(row: dict):
    """Price captured on the row. provider_timestamp is not consulted."""
    value = row.get('implied_prob')
    try:
        number = float(value)
    except (TypeError, ValueError):
        number = None
    if number is not None and number > 0:
        return number
    if str(row.get('price_format') or '') == 'american' and row.get('raw_price') is not None:
        try:
            parsed = odds.american_implied(int(row['raw_price']))
        except (TypeError, ValueError):
            return None
        return parsed if parsed and parsed > 0 else None
    return None


def _latest_before(quotes: list[dict], cutoff):
    """Latest capture at or before cutoff. Conflicting prices at that capture are dropped."""
    eligible = []
    for quote in quotes:
        capture = odds.parse_time(quote.get('capture_utc'))
        if capture is None or capture > cutoff:
            continue
        implied = _implied(quote)
        if implied is None:
            continue
        eligible.append((capture, implied, quote))
    if not eligible:
        return None
    eligible.sort(key=lambda item: item[0])
    latest = eligible[-1][0]
    at_latest = [item for item in eligible if item[0] == latest]
    prices = {round(item[1], 6) for item in at_latest}
    if len(prices) != 1:
        return 'conflict'
    return at_latest[-1]


def evaluate(quote_rows: list[dict], games: list[dict], frozen_utc=None) -> dict:
    """Coverage and, where a final exists after the freeze, log loss and Brier."""
    grouped = defaultdict(list)
    dk_rows = 0
    for row in quote_rows:
        if str(row.get('venue') or '').strip().lower() != 'draftkings':
            continue
        dk_rows += 1
        game_id = str(row.get('game_id') or '')
        if game_id:
            grouped[game_id].append(row)

    both_any = 0
    both_before = 0
    one_side_before = 0
    start_conflicts = 0
    price_conflicts = 0
    matched_finals_before_cutoff = 0
    scored = []
    pre_freeze_finals = 0
    frozen = None if frozen_utc is None else seeds.as_utc(frozen_utc)
    by_id = {game['game_id']: game for game in games}
    by_pair = defaultdict(list)
    for game in games:
        by_pair[(game['home'], game['away'])].append(game)

    for quotes in grouped.values():
        sides_seen = {str(quote.get('side') or '').lower() for quote in quotes}
        if 'home' in sides_seen and 'away' in sides_seen:
            both_any += 1
        starts = []
        for quote in quotes:
            listed = odds.parse_time(quote.get('scheduled_start_utc'))
            if listed is not None:
                starts.append(listed)
        if not starts:
            continue
        if max(starts) - min(starts) > timedelta(seconds=1):
            start_conflicts += 1
            continue
        listed = starts[-1]
        cutoff = listed - timedelta(minutes=feat.CUTOFF_MINUTES)
        chosen = {}
        conflict = False
        for side in ('home', 'away'):
            side_quotes = [quote for quote in quotes if str(quote.get('side') or '').lower() == side]
            picked = _latest_before(side_quotes, cutoff)
            if picked == 'conflict':
                conflict = True
                break
            if picked is not None:
                chosen[side] = picked
        if conflict:
            price_conflicts += 1
            continue
        if len(chosen) == 1:
            one_side_before += 1
            continue
        if len(chosen) < 2:
            continue
        both_before += 1
        home_p = chosen['home'][1]
        away_p = chosen['away'][1]
        total = home_p + away_p
        if total <= 0:
            continue
        quote_home_prob = home_p / total
        sample = quotes[0]
        matched, _reason = feat._match_quote(sample, by_id, by_pair)
        if matched is None:
            continue
        home_score = matched.get('home_score')
        away_score = matched.get('away_score')
        if home_score is None or away_score is None or home_score == away_score:
            continue
        matched_finals_before_cutoff += 1
        if frozen is not None and seeds.as_utc(matched['starts_at']) <= frozen:
            pre_freeze_finals += 1
            continue
        if frozen is None:
            continue
        quote_home = feat._team_name(sample.get('home'))
        quote_away = feat._team_name(sample.get('away'))
        if quote_home == matched['away'] and quote_away == matched['home']:
            home_prob = 1.0 - quote_home_prob
        elif quote_home == matched['home'] and quote_away == matched['away']:
            home_prob = quote_home_prob
        else:
            continue
        scored.append({
            'game_id': matched['game_id'],
            'label': 1 if home_score > away_score else 0,
            'probability': home_prob,
            'home_capture_utc': odds.iso(chosen['home'][0]),
            'away_capture_utc': odds.iso(chosen['away'][0]),
        })

    labels = [item['label'] for item in scored]
    probabilities = [item['probability'] for item in scored]
    return {
        'draftkings_rows': dk_rows,
        'draftkings_games': len(grouped),
        'both_sides_any_capture': both_any,
        'both_sides_before_cutoff': both_before,
        'one_side_before_cutoff': one_side_before,
        'start_disagreements': start_conflicts,
        'price_conflicts': price_conflicts,
        'matched_finals_with_both_sides_before_cutoff': matched_finals_before_cutoff,
        'finals_before_freeze_not_scored': pre_freeze_finals,
        'scored_games': len(scored),
        'log_loss': comparison.log_loss(labels, probabilities),
        'brier': comparison.brier(labels, probabilities),
        'seed_frozen_utc': None if frozen is None else odds.iso(frozen),
        'small_sample_sentence': SMALL_SAMPLE_SENTENCE,
    }


def render(report: dict) -> str:
    lines = [
        'DraftKings moneyline, both sides, vig removed',
        '',
        'A side counts only when its capture_utc is at least 60 minutes before the listed tip.',
        'provider_timestamp is not used. Closing lines are not used.',
        '',
        f"DraftKings quote rows: {report['draftkings_rows']}",
        f"Games with a DraftKings quote: {report['draftkings_games']}",
        f"Games with both sides at any capture: {report['both_sides_any_capture']}",
        f"Games with both sides captured before the cutoff: {report['both_sides_before_cutoff']}",
        f"Games with only one side before the cutoff: {report['one_side_before_cutoff']}",
        f"Games dropped because the snapshot disagreed about the tip: {report['start_disagreements']}",
        f"Games dropped because the two prices at the last capture disagreed: {report['price_conflicts']}",
        f"Matched finals with both sides before the cutoff: {report['matched_finals_with_both_sides_before_cutoff']}",
        f"Of those, tipped at or before the seed freeze and not scored: {report['finals_before_freeze_not_scored']}",
        f"Scored games (tipped after the freeze): {report['scored_games']}",
    ]
    if report['scored_games']:
        lines.append(f"Log loss: {report['log_loss']:.4f}")
        lines.append(f"Brier: {report['brier']:.4f}")
    else:
        lines.append('Log loss and Brier are not computed. There is no scored game after the freeze.')
    lines.append('')
    lines.append(report['small_sample_sentence'])
    lines.append('')
    return '\n'.join(lines)


def load_quotes(history: Path) -> list[dict]:
    """Collector quote files only. closing_lines.csv is not opened."""
    directory = Path(history) / 'odds' / 'nba' / 'quotes'
    rows, _files = feat.read_quote_rows(Path(history) if directory.exists() else Path(history))
    if directory.exists():
        return rows
    # A tests directory may already be the quotes folder's parent.
    return rows


def parse_args(argv):
    parser = argparse.ArgumentParser(description='DraftKings two-sided moneyline benchmark.')
    parser.add_argument('--history-dir', required=True, type=Path)
    parser.add_argument('--games', type=Path, default=None)
    parser.add_argument('--seed', type=Path, default=None)
    parser.add_argument('--out', type=Path, default=None)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    root = seeds.repo_root()
    games = feat.load_games(args.games or (root / 'data' / 'nba' / 'games.csv'))
    seed_path = args.seed or (root / 'data' / 'nba' / 'seeds' / 'new_elo_seed24.json')
    frozen = None
    if seed_path.exists():
        frozen = odds.parse_time(seeds.load_seed(seed_path)['seed_frozen_utc'])
    report = evaluate(load_quotes(args.history_dir), games, frozen)
    text = render(report)
    print(text, end='')
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())
