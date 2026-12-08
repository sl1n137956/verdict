"""Matcher tests. Prices in here are fixtures for the logic, not live odds."""

import io
import json
import os
import tempfile
import unittest
from unittest.mock import patch
from datetime import datetime, timedelta, timezone
from pathlib import Path

import collect_odds as odds


TIP = datetime(2026, 12, 6, 0, 30, tzinfo=timezone.utc)


def slate_game(game_id='nba:bos-det:2026-12-05', away='Boston Celtics', home='Detroit Pistons', start=TIP):
    game = odds.game_shell({
        'id': game_id,
        'away_team': away,
        'home_team': home,
        'commence_time': odds.iso(start),
        'in_play': False,
    }, start)
    if game['home_id'] is None or game['away_id'] is None:
        raise AssertionError(f'fixture teams did not resolve: {away} at {home}')
    return game


class TeamResolveTest(unittest.TestCase):
    def test_aliases_cover_all_thirty_teams(self):
        self.assertEqual(len(odds.TEAMS), 30)

    def test_los_angeles_is_not_guessed(self):
        self.assertEqual(odds.resolve_team('Los Angeles'), 'ambiguous')
        self.assertEqual(odds.resolve_team('LA'), 'ambiguous')
        self.assertEqual(odds.resolve_team('Los Angeles L'), 'lal')
        self.assertEqual(odds.resolve_team('Los Angeles C'), 'lac')
        self.assertEqual(odds.resolve_team('Lakers'), 'lal')
        self.assertEqual(odds.resolve_team('Clippers'), 'lac')

    def test_nicknames_and_cities(self):
        self.assertEqual(odds.resolve_team('Celtics'), 'bos')
        self.assertEqual(odds.resolve_team('Trail Blazers'), 'por')
        self.assertEqual(odds.resolve_team('76ers'), 'phi')
        self.assertEqual(odds.resolve_team('NYK'), 'nyk')


class ClassifyTest(unittest.TestCase):
    def test_kalshi_game_rules_are_a_full_game(self):
        rules = (
            'If Boston wins the Boston vs Detroit Pro Basketball game originally '
            'scheduled for Dec 5, 2026, then the market resolves to Yes.'
        )
        self.assertIsNone(odds.classify_full_game(title='Boston wins', rules=rules, market_type='binary'))

    def test_partial_and_other_markets_are_rejected(self):
        self.assertIn('half', odds.classify_full_game(title='Boston wins the 1st half', rules='1st half winner'))
        self.assertIn('spread', odds.classify_full_game(question='Spread: Hornets (-2.5)', market_type='spreads'))
        self.assertIn('series', odds.classify_full_game(title='Boston to win the series', rules='series winner'))
        self.assertIn('regulation', odds.classify_full_game(title='Boston wins', rules='regulation only, excluding overtime'))
        self.assertIn('not a full-game', odds.classify_full_game(market_type='points', title='Player points'))

    def test_polymarket_moneyline_needs_overtime_words(self):
        description = 'The result will be determined based on the final score including any overtime periods.'
        status, _reason = odds.overtime_check(description, series_is_full_game=False)
        self.assertEqual(status, 'explicit')
        status, reason = odds.overtime_check('If Boston wins the game.', series_is_full_game=False)
        self.assertEqual(status, 'unconfirmed')
        self.assertIn('overtime', reason)


class MatchTest(unittest.TestCase):
    def setUp(self):
        self.slate = [
            slate_game(),
            slate_game(
                'nba:lal-okc:2026-12-06',
                'Los Angeles Lakers',
                'Oklahoma City Thunder',
                datetime(2026, 12, 7, 0, 0, tzinfo=timezone.utc),
            ),
        ]

    def test_kalshi_city_names_match_the_eastern_date(self):
        game, reason = odds.match_to_slate(self.slate, ['Boston', 'Detroit'], None, odds.date(2026, 12, 5))
        self.assertIsNone(reason)
        self.assertEqual(game['game_id'], 'nba:bos-det:2026-12-05')
        side, side_reason = odds.outcome_side(game, 'Boston', 'BOS')
        self.assertIsNone(side_reason)
        self.assertEqual(side, ('away', 'Boston Celtics'))

    def test_polymarket_nicknames_match_the_tip_time(self):
        game, reason = odds.match_to_slate(
            self.slate, ['Celtics', 'Pistons'], TIP, odds.date(2026, 12, 5),
        )
        self.assertIsNone(reason)
        self.assertEqual(game['home'], 'Detroit Pistons')

    def test_wrong_date_is_not_forced(self):
        game, reason = odds.match_to_slate(self.slate, ['Boston', 'Detroit'], None, odds.date(2026, 12, 7))
        self.assertIsNone(game)
        self.assertIn('outside the window', reason)

    def test_missing_time_is_not_matched_on_names_alone(self):
        game, reason = odds.match_to_slate(self.slate, ['Boston', 'Detroit'], None, None)
        self.assertIsNone(game)
        self.assertIn('no scheduled time', reason)

    def test_ambiguous_name_and_two_games(self):
        game, reason = odds.match_to_slate(self.slate, ['Los Angeles', 'Oklahoma City Thunder'], None, odds.date(2026, 12, 6))
        self.assertIsNone(game)
        self.assertIn('ambiguous team name', reason)

        second = slate_game(
            'nba:bos-det:later',
            'Boston Celtics',
            'Detroit Pistons',
            datetime(2026, 12, 6, 2, 0, tzinfo=timezone.utc),
        )
        # Same Eastern date and a start inside the window of both tips would be ambiguous.
        game, reason = odds.match_to_slate(
            [self.slate[0], second],
            ['Celtics', 'Pistons'],
            datetime(2026, 12, 6, 1, 0, tzinfo=timezone.utc),
            odds.date(2026, 12, 5),
        )
        self.assertIsNone(game)
        self.assertIn('ambiguous', reason)

    def test_lakers_are_not_the_clippers(self):
        game, reason = odds.match_to_slate(
            self.slate, ['Los Angeles L', 'Oklahoma City'], None, odds.date(2026, 12, 6),
        )
        self.assertIsNone(reason)
        self.assertEqual(game['away'], 'Los Angeles Lakers')


class PriceShapeTest(unittest.TestCase):
    def test_yes_ask_is_one_minus_the_no_bid(self):
        self.assertEqual(odds.derive_yes_ask('0.3500'), '0.6500')
        self.assertIsNone(odds.derive_yes_ask(None))

    def test_best_prices_do_not_trust_sort_order(self):
        asks = [{'price': '0.99', 'size': '10'}, {'price': '0.66', 'size': '5'}]
        bids = [{'price': '0.01', 'size': '10'}, {'price': '0.65', 'size': '3'}]
        self.assertEqual(odds.best_level(asks, 'ask'), ('0.66', '5'))
        self.assertEqual(odds.best_level(bids, 'bid'), ('0.65', '3'))

    def test_american_implied_is_only_the_posted_price(self):
        self.assertEqual(odds.american_implied(100), 0.5)
        self.assertEqual(odds.american_implied(-100), 0.5)
        self.assertIsNone(odds.american_price(50))
        self.assertIsNone(odds.american_price(-110.5))


class BoardAndClosingTest(unittest.TestCase):
    def test_board_keeps_real_prices_and_leaves_books_without_sizes(self):
        capture = datetime(2026, 12, 5, 15, 0, tzinfo=timezone.utc)
        payload = {
            'generated_at': '2026-12-05T15:00:00Z',
            'fixtures': [{
                'id': 'nba:bos-det:2026-12-05',
                'away_team': 'Boston Celtics',
                'home_team': 'Detroit Pistons',
                'commence_time': '2026-12-06T00:30:00Z',
                'in_play': False,
                'bookmakers': [
                    {
                        'key': 'draftkings',
                        'kind': 'sportsbook',
                        'last_update': '2026-12-05T14:59:00Z',
                        'markets': {'h2h': [
                            {'name': 'Boston Celtics', 'price': -110},
                            {'name': 'Detroit Pistons', 'price': -110},
                        ]},
                    },
                    {
                        'key': 'kalshi',
                        'kind': 'prediction_market',
                        'markets': {'h2h': [{'name': 'Boston Celtics', 'price': -120}]},
                    },
                ],
            }],
        }
        slate, rows, errors, outside = odds.quotes_from_board(payload, capture)
        self.assertEqual(len(slate), 1)
        self.assertEqual(outside, [])
        self.assertEqual(errors, [])
        self.assertEqual([row['venue'] for row in rows], ['draftkings', 'draftkings'])
        self.assertIsNone(rows[0]['best_bid'])
        self.assertIsNone(rows[0]['ask_size'])
        self.assertEqual(rows[0]['raw_price'], -110)
        self.assertEqual(rows[0]['price_format'], 'american')
        self.assertEqual(rows[0]['game_status'], 'pre')
        self.assertGreater(rows[0]['minutes_to_start'], 0)

    def test_first_and_last_pregame_ignore_the_tip_and_later(self):
        start = '2026-12-06T00:30:00Z'
        def row(capture, minutes, price, status='pre'):
            return {
                'sport': 'nba', 'game_id': 'g', 'scheduled_start_utc': start,
                'home': 'Detroit Pistons', 'away': 'Boston Celtics',
                'venue': 'draftkings', 'venue_market_id': 'draftkings:g:h2h',
                'outcome': 'Boston Celtics', 'side': 'away',
                'capture_utc': capture, 'raw_price': price, 'price_format': 'american',
                'implied_prob': 0.5, 'best_bid': None, 'best_ask': None,
                'minutes_to_start': minutes, 'game_status': status,
            }
        rows = [
            row('2026-12-05T18:00:00Z', 390, -105),
            row('2026-12-05T23:50:00Z', 40, -130),
            row('2026-12-06T00:30:00Z', 0, -140),
            row('2026-12-06T01:00:00Z', -30, -150, status='live'),
            row('2026-12-05T20:00:00Z', 270, None),
        ]
        summary = odds.observed_lines(rows)
        self.assertEqual(len(summary), 1)
        line = summary[0]
        self.assertEqual(line['label'], odds.OBSERVED_LABEL)
        self.assertEqual(line['quote_count'], 2)
        self.assertEqual(line['first_raw_price'], -105)
        self.assertEqual(line['first_minutes_to_start'], 390)
        self.assertEqual(line['last_raw_price'], -130)
        self.assertEqual(line['last_minutes_before_tip'], 40)
        self.assertNotIn('official', line['label'])

    def test_gzip_jsonl_appends_a_new_member(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'day.jsonl.gz'
            odds.append_jsonl_gz(path, [{'n': 1}])
            odds.append_jsonl_gz(path, [{'n': 2}, {'n': 3}])
            self.assertEqual(odds.read_jsonl_gz(path), [{'n': 1}, {'n': 2}, {'n': 3}])
            # Two gzip headers means the first snapshot was not rewritten.
            raw = path.read_bytes()
            self.assertGreaterEqual(raw.count(b'\x1f\x8b'), 2)


class PolymarketUsTest(unittest.TestCase):
    def test_league_name_must_be_exactly_nba(self):
        payload = {'sports': [{'name': 'Basketball', 'leagues': [
            {'name': 'WNBA', 'slug': 'wnba', 'isOperational': True},
            {'name': 'NBA Summer League', 'slug': 'nbasl', 'isOperational': True},
            {'name': 'NBA', 'slug': 'nba', 'isOperational': True},
        ]}]}
        self.assertEqual(odds.nba_league_from_sports(payload)['slug'], 'nba')

    def test_full_game_winner_requires_overtime_in_the_rules(self):
        rules = (
            'This market will settle to the winner of the BOS Celtics vs DET Pistons professional basketball game. '
            'Overtime is included if played.'
        )
        self.assertIsNone(odds.us_full_game_reason({
            'sportsMarketType': 'basketball_team_full_game_winner',
            'title': 'Boston Celtics vs Detroit Pistons',
            'slug': 'aec-nba-bos-det-2026-12-05',
            'description': rules,
            'status': 'MARKET_STATUS_OPEN',
        }))
        self.assertIn('not a full-game', odds.us_full_game_reason({
            'sportsMarketType': 'basketball_team_first_half_winner',
            'title': 'Boston Celtics wins 1st half',
            'description': 'First half only.',
            'status': 'MARKET_STATUS_OPEN',
        }))

    def test_short_side_is_the_complement_of_the_yes_book(self):
        no_bid, no_ask = odds.short_side_quote(('0.6500', '10'), ('0.6600', '20'))
        self.assertEqual(no_bid, ('0.3400', '20'))
        self.assertEqual(no_ask, ('0.3500', '10'))

    def test_long_and_short_team_names(self):
        market = {'marketSides': [
            {'long': True, 'team': {'name': 'Boston Celtics'}},
            {'long': False, 'team': {'name': 'Detroit Pistons'}},
        ]}
        self.assertEqual(odds.us_team_pair(market), (('Boston Celtics', 'Detroit Pistons'), None))


class ReportTest(unittest.TestCase):
    def test_summary_counts_are_plain(self):
        report = {
            'slate_games': 1,
            'draftkings_games': 1,
            'kalshi_games': 0,
            'polymarket_games': 0,
            'priced_rows': 2,
            'rows_with_missing_price': 0,
            'unmatched_count': 1,
            'unmatched_reasons': {'no slate game with these teams': 1},
            'unmatched': [{'venue': 'kalshi', 'title': 'Miami vs Indiana', 'reason': 'no slate game with these teams'}],
            'errors': [],
            'venues': {'draftkings': 2},
            'board_games_outside_today_tomorrow': [],
            'slate': [{
                'away': 'Boston Celtics', 'home': 'Detroit Pistons',
                'scheduled_start_utc': '2026-12-06T00:30:00Z',
                'draftkings': True, 'kalshi': False, 'polymarket_us': False,
            'venues': ['draftkings'],
            }],
        }
        text = odds.render_report(report)
        self.assertIn('1 games', text)
        self.assertIn('no Kalshi', text)
        self.assertIn('Miami vs Indiana', text)
        self.assertNotIn('Live Elo', text)

    def test_forecast_line_names_saved_and_failed_runs(self):
        base = {
            'slate_games': 0, 'draftkings_games': 0, 'kalshi_games': 0, 'priced_rows': 0,
            'rows_with_missing_price': 0, 'unmatched_count': 0, 'unmatched_reasons': {},
            'unmatched': [], 'errors': [], 'venues': {}, 'board_games_outside_today_tomorrow': [],
            'slate': [],
        }
        saved = odds.render_report({**base, 'live_elo_forecasts': {'ok': 2, 'missing': 1, 'eligible_pregame': 2}})
        self.assertIn('Live Elo forecasts: 2 saved, 1 missing, 2 at least 60 minutes before tip', saved)
        self.assertIn('verdict_live_elo_pick_engine', saved)
        failed = odds.render_report({**base, 'live_elo_forecasts': {
            'ok': 0, 'missing': 0, 'eligible_pregame': 0,
            'error': 'Live Elo forecast: RuntimeError: node missing',
        }})
        self.assertIn('Live Elo forecasts were not saved: Live Elo forecast: RuntimeError: node missing', failed)


class FirstSeenFinalTest(unittest.TestCase):
    def test_first_stamp_is_kept_when_the_game_is_seen_again(self):
        with tempfile.TemporaryDirectory() as tmp:
            history = Path(tmp)
            first = datetime(2026, 12, 5, 3, 0, tzinfo=timezone.utc)
            second = datetime(2026, 12, 5, 4, 0, tzinfo=timezone.utc)
            record = {'game_id': 'espn:nba:401', 'home_score': 110, 'away_score': 99}
            self.assertEqual(odds.record_first_seen_finals(history, first, [record]), 1)
            self.assertEqual(odds.record_first_seen_finals(history, second, [record, {
                'game_id': 'espn:nba:402', 'home_score': 101, 'away_score': 98,
            }]), 1)
            text = (history / 'odds/nba/finals_first_seen.csv').read_text(encoding='utf-8')
            self.assertIn('espn:nba:401,2026-12-05T03:00:00Z,odds_collector_first_seen,110,99', text)
            self.assertIn('espn:nba:402,2026-12-05T04:00:00Z,odds_collector_first_seen,101,98', text)
            self.assertNotIn('espn:nba:401,2026-12-05T04:00:00Z', text)


class LiveEloForecastTest(unittest.TestCase):
    def test_sixty_minutes_is_eligible_and_a_later_row_is_kept(self):
        capture = datetime(2026, 12, 5, 16, 0, tzinfo=timezone.utc)
        early = slate_game(start=capture + timedelta(minutes=60))
        late = slate_game(
            'nba:lal-okc:late', 'Los Angeles Lakers', 'Oklahoma City Thunder',
            capture + timedelta(minutes=30),
        )
        prob = 0.5829147736625512

        def pair(game_id, status, probability, reason=None):
            return [
                {
                    'game_id': game_id, 'model_name': 'verdict_live_elo_pick_engine',
                    'model_version': 'engine+engine_season_rule=specialist_passes_nfl_season_v1',
                    'season_arg': 2026, 'status': status, 'reason': reason, 'home_win_prob': probability,
                    'home_abbr': 'DET', 'away_abbr': 'BOS', 'home_elo': 1600.25, 'away_elo': 1510.5, 'home_court': 100,
                },
                {
                    'game_id': game_id, 'model_name': 'verdict_live_elo_page',
                    'model_version': 'page+page_season_rule=matchup_strength_stored_season_v1',
                    'season_arg': 2027, 'status': status, 'reason': reason, 'home_win_prob': probability,
                    'home_abbr': 'DET', 'away_abbr': 'BOS', 'home_elo': 1600.25, 'away_elo': 1510.5, 'home_court': 100,
                },
            ]

        def runner(games):
            self.assertEqual([game['game_id'] for game in games], [early['game_id'], late['game_id']])
            return pair(early['game_id'], 'ok', prob) + pair(
                late['game_id'], 'missing', 0.5, 'history has no Elo rating for one of these teams',
            )

        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {}, clear=False):
            os.environ.pop('GITHUB_RUN_ID', None)
            os.environ.pop('GITHUB_RUN_ATTEMPT', None)
            os.environ.pop('GITHUB_SHA', None)
            os.environ.pop('FORECAST_RUN_KIND', None)
            history = Path(tmp)
            errors = []
            rows = odds.record_live_elo_forecasts(history, [early, late], errors, runner=runner, clock=capture)
            self.assertEqual(errors, [])
            self.assertEqual(rows[0]['status'], 'ok')
            self.assertEqual(rows[0]['home_win_prob'], prob)
            self.assertEqual(rows[0]['minutes_to_start'], 60)
            self.assertTrue(rows[0]['eligible_pregame'])
            self.assertEqual(rows[0]['model_name'], 'verdict_live_elo_pick_engine')
            self.assertEqual(rows[1]['model_name'], 'verdict_live_elo_page')
            self.assertEqual(rows[0]['season_arg'], 2026)
            self.assertEqual(rows[1]['season_arg'], 2027)
            self.assertEqual(rows[0]['run_kind'], 'manual')
            self.assertEqual(rows[0]['run_id'], odds.new_snapshot_run_id())
            self.assertEqual(rows[1]['run_id'], rows[0]['run_id'])
            self.assertTrue(rows[0]['run_id'])
            self.assertIsNone(rows[0]['code_commit'])
            self.assertIn('engine_season_rule=specialist_passes_nfl_season_v1', rows[0]['model_version'])
            self.assertEqual(rows[0]['forecast_captured_utc'], '2026-12-05T16:00:00Z')
            self.assertEqual(rows[0]['game_id'], early['game_id'])
            self.assertEqual(rows[0]['home_court'], 100)
            late_engine = rows[2]
            self.assertEqual(late_engine['status'], 'missing')
            self.assertIsNone(late_engine['home_win_prob'])
            self.assertIsNone(late_engine['home_elo'])
            self.assertFalse(late_engine['eligible_pregame'])
            self.assertIn('no Elo rating', late_engine['reason'])
            self.assertEqual(late_engine['season_arg'], 2026)
            saved = odds.read_jsonl_gz(history / 'odds/nba/forecasts/2026-12-05.jsonl.gz')
            self.assertEqual(saved[0]['home_win_prob'], prob)
            self.assertIsNone(saved[2]['home_win_prob'])
            self.assertEqual(len(saved), 4)

    def test_non_finite_probability_is_not_stored(self):
        capture = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)
        game = slate_game()
        base = {
            'model_name': 'verdict_live_elo_pick_engine',
            'model_version': 'engine+engine_season_rule=specialist_passes_nfl_season_v1',
            'season_arg': 2026,
        }
        row = odds.forecast_record(game, capture, {'status': 'ok', 'home_win_prob': float('nan'), **base})
        self.assertEqual(row['status'], 'missing')
        self.assertIsNone(row['home_win_prob'])
        self.assertEqual(row['season_arg'], 2026)
        flagged = odds.forecast_record(game, capture, {'status': 'ok', 'home_win_prob': True, **base})
        self.assertIsNone(flagged['home_win_prob'])

    def test_forecast_failure_leaves_first_seen_and_quotes_alone(self):
        capture = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory() as tmp:
            history = Path(tmp)
            self.assertEqual(odds.record_first_seen_finals(history, capture, [{
                'game_id': 'espn:nba:401', 'home_score': 110, 'away_score': 99,
            }]), 1)
            errors = []

            def boom(games):
                raise RuntimeError('node missing')

            rows = odds.record_live_elo_forecasts(history, [slate_game()], errors, runner=boom, clock=capture)
            self.assertEqual(rows, [])
            self.assertEqual(errors, ['Live Elo forecast: RuntimeError: node missing'])
            self.assertFalse((history / 'odds/nba/forecasts').exists())
            finals = (history / 'odds/nba/finals_first_seen.csv').read_text(encoding='utf-8')
            self.assertIn('espn:nba:401,2026-12-05T12:00:00Z,odds_collector_first_seen,110,99', finals)
            odds.append_jsonl_gz(history / 'odds/nba/quotes/2026-12-05.jsonl.gz', [{
                'game_id': 'nba:bos-det:2026-12-05', 'raw_price': -110,
            }])
            self.assertEqual(odds.read_jsonl_gz(history / 'odds/nba/quotes/2026-12-05.jsonl.gz'), [{
                'game_id': 'nba:bos-det:2026-12-05', 'raw_price': -110,
            }])
            # A later successful first-seen append still does not move the original stamp.
            self.assertEqual(odds.record_first_seen_finals(history, capture + timedelta(hours=2), [{
                'game_id': 'espn:nba:401', 'home_score': 110, 'away_score': 99,
            }]), 0)
            finals = (history / 'odds/nba/finals_first_seen.csv').read_text(encoding='utf-8')
            self.assertIn('2026-12-05T12:00:00Z', finals)
            self.assertNotIn('2026-12-05T14:00:00Z', finals)

    def test_live_script_uses_site_abbreviations_and_leaves_unknown_teams_empty(self):
        capture = datetime(2026, 12, 5, 16, 0, tzinfo=timezone.utc)
        tip = datetime(2026, 12, 6, 0, 30, tzinfo=timezone.utc)
        celtics = slate_game('nba:bostonceltics-detroitpistons:2026-12-06', 'Boston Celtics', 'Detroit Pistons', tip)
        warriors = slate_game('nba:warriors-jazz:2026-12-06', 'Golden State Warriors', 'Utah Jazz', tip)
        neutral = slate_game('nba:bostonceltics-detroitpistons:neutral', 'Boston Celtics', 'Detroit Pistons', tip)
        neutral['neutral'] = True
        unknown = odds.game_shell({
            'id': 'nba:celtics-globetrotters:2026-12-06',
            'away_team': 'Boston Celtics',
            'home_team': 'Globetrotters',
            'commence_time': odds.iso(tip),
        }, tip)
        self.assertIsNone(unknown['home_id'])
        with tempfile.TemporaryDirectory() as tmp:
            errors = []
            rows = odds.record_live_elo_forecasts(
                Path(tmp), [celtics, warriors, neutral, unknown], errors, clock=capture,
            )
        self.assertEqual(errors, [])
        self.assertEqual(len(rows), 8)
        by_key = {(row['game_id'], row['model_name']): row for row in rows}
        engine = by_key[(celtics['game_id'], 'verdict_live_elo_pick_engine')]
        page = by_key[(celtics['game_id'], 'verdict_live_elo_page')]
        self.assertEqual(engine['status'], 'ok')
        self.assertEqual(page['status'], 'ok')
        self.assertIsNone(engine['reason'])
        self.assertEqual(engine['away_abbr'], 'BOS')
        self.assertEqual(engine['home_abbr'], 'DET')
        self.assertEqual(page['home_abbr'], 'DET')
        self.assertEqual(page['home_court'], 100)
        self.assertGreater(engine['home_win_prob'], 0)
        self.assertLess(engine['home_win_prob'], 1)
        self.assertGreater(page['home_win_prob'], 0)
        self.assertLess(page['home_win_prob'], 1)
        self.assertNotEqual(engine['home_win_prob'], page['home_win_prob'])
        self.assertNotEqual(engine['season_arg'], page['season_arg'])
        self.assertTrue(engine['eligible_pregame'])
        self.assertIn('engine_season_rule=specialist_passes_nfl_season_v1', engine['model_version'])
        self.assertIn('page_season_rule=matchup_strength_stored_season_v1', page['model_version'])
        self.assertIn('+specialists:', engine['model_version'])
        self.assertIn('+hist:', engine['model_version'])
        self.assertIn('+ratings:', engine['model_version'])
        self.assertEqual(engine['run_kind'], 'manual')
        self.assertEqual(engine['game_id'], celtics['game_id'])
        self.assertEqual(engine['forecast_captured_utc'], '2026-12-05T16:00:00Z')
        jazz = by_key[(warriors['game_id'], 'verdict_live_elo_page')]
        self.assertEqual(jazz['status'], 'ok')
        self.assertEqual(jazz['away_abbr'], 'GS')
        self.assertEqual(jazz['home_abbr'], 'UTAH')
        self.assertEqual(jazz['home_court'], 100)
        courtless = by_key[(neutral['game_id'], 'verdict_live_elo_page')]
        self.assertEqual(courtless['status'], 'ok')
        self.assertEqual(courtless['home_court'], 0)
        self.assertTrue(courtless['neutral'])
        self.assertNotEqual(courtless['home_win_prob'], page['home_win_prob'])
        gap = by_key[(unknown['game_id'], 'verdict_live_elo_pick_engine')]
        page_gap = by_key[(unknown['game_id'], 'verdict_live_elo_page')]
        self.assertEqual(gap['status'], 'missing')
        self.assertEqual(page_gap['status'], 'missing')
        self.assertIsNone(gap['home_win_prob'])
        self.assertIsNone(page_gap['home_win_prob'])
        self.assertIsNone(gap['home_elo'])
        self.assertTrue(gap['reason'])
        self.assertIsNotNone(gap['season_arg'])
        self.assertTrue(gap['eligible_pregame'])

    def test_run_provenance_comes_from_the_workflow_environment(self):
        capture = datetime(2026, 12, 5, 16, 0, tzinfo=timezone.utc)
        game = slate_game()
        result = {
            'game_id': game['game_id'],
            'model_name': 'verdict_live_elo_pick_engine',
            'model_version': 'engine+engine_season_rule=specialist_passes_nfl_season_v1',
            'season_arg': 2026,
            'status': 'ok',
            'home_win_prob': 0.5,
        }
        env = {'FORECAST_RUN_KIND': 'cron', 'GITHUB_RUN_ID': '47513469931', 'GITHUB_SHA': 'abc123'}
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, env, clear=False):
            os.environ.pop('GITHUB_RUN_ATTEMPT', None)
            rows = odds.record_live_elo_forecasts(Path(tmp), [game], [], runner=lambda games: [
                result,
                {**result, 'model_name': 'verdict_live_elo_page', 'model_version': 'page+page_season_rule=matchup_strength_stored_season_v1', 'season_arg': 2027},
            ], clock=capture)
        self.assertEqual(rows[0]['run_kind'], 'cron')
        self.assertEqual(rows[0]['run_id'], '47513469931')
        self.assertEqual(rows[0]['code_commit'], 'abc123')
        self.assertEqual(rows[1]['run_kind'], 'cron')
        self.assertEqual(rows[1]['code_commit'], 'abc123')

    def test_odds_workflow_dispatch_writes_the_selected_branch_to_odds_history(self):
        root = Path(__file__).resolve().parents[1]
        text = (root / '.github/workflows/record-model-comparison.yml').read_text(encoding='utf-8')
        script = (root / 'scripts/publish_git_changes.sh').read_text(encoding='utf-8')
        self.assertIn('workflow_dispatch:', text)
        self.assertIn('ref: ${{ github.sha }}', text)
        self.assertIn('bash scripts/publish_git_changes.sh --repo "$STAGE" odds-history "Record NBA odds snapshot and live Elo forecasts"', text)
        self.assertNotIn('push origin HEAD:odds-history', text)
        self.assertIn('git push origin "HEAD:${branch}"', script)
        self.assertNotIn('--force', script)
        self.assertIn('FORECAST_RUN_KIND:', text)
        self.assertIn('run_kind:', text)


class SnapshotRunId(unittest.TestCase):
    def _rows(self):
        listed = '2026-12-06T18:00:00Z'
        return [
            odds.blank_quote(
                venue='draftkings', raw_price=-110, price_format='american',
                scheduled_start_utc=listed, game_id='g', side='home', outcome='Detroit Pistons',
            ),
            odds.blank_quote(
                venue='kalshi', raw_price=0.42, price_format='probability',
                scheduled_start_utc=listed, game_id='g', side='home', outcome='Detroit Pistons',
            ),
            odds.blank_quote(
                venue='polymarket_us', raw_price=0.41, price_format='probability',
                scheduled_start_utc=listed, game_id='g', side='away', outcome='Boston Celtics',
            ),
        ]

    def _save(self, history, rows):
        capture = datetime(2026, 12, 6, 16, tzinfo=timezone.utc)
        odds.save_snapshot(history, capture, rows, [], {'note': 'test'}, [])
        return odds.read_jsonl_gz(history / 'odds' / 'nba' / 'quotes' / '2026-12-06.jsonl.gz')

    def test_one_run_shares_one_id_and_two_runs_differ(self):
        first_rows = self._rows()
        prices = [row['raw_price'] for row in first_rows]
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {'GITHUB_RUN_ID': '47514430570', 'GITHUB_RUN_ATTEMPT': '1'},
        ):
            saved = self._save(Path(tmp), first_rows)
        self.assertEqual([row['raw_price'] for row in saved], prices)
        self.assertEqual({row['run_id'] for row in saved}, {'47514430570.1'})
        self.assertEqual(len(saved), 3)
        second_rows = self._rows()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, {'GITHUB_RUN_ID': '47515416041', 'GITHUB_RUN_ATTEMPT': '2'},
        ):
            other = self._save(Path(tmp), second_rows)
        self.assertEqual({row['run_id'] for row in other}, {'47515416041.2'})
        self.assertNotEqual(saved[0]['run_id'], other[0]['run_id'])
        self.assertEqual([row['venue'] for row in saved], ['draftkings', 'kalshi', 'polymarket_us'])

    def test_quotes_forecasts_and_manifest_share_attempt_two(self):
        listed = datetime(2026, 12, 8, 0, 30, tzinfo=timezone.utc)
        capture = datetime(2026, 12, 8, 7, 25, 56, tzinfo=timezone.utc)
        game = slate_game('nba:bos-det:2026-12-08', start=listed)
        result = {
            'game_id': game['game_id'],
            'model_name': 'verdict_live_elo_pick_engine',
            'model_version': 'engine+engine_season_rule=specialist_passes_nfl_season_v1',
            'season_arg': 2026,
            'status': 'ok',
            'home_win_prob': 0.5,
        }
        page = {
            **result,
            'model_name': 'verdict_live_elo_page',
            'model_version': 'page+page_season_rule=matchup_strength_stored_season_v1',
            'season_arg': 2027,
        }
        env = {
            'FORECAST_RUN_KIND': 'cron',
            'GITHUB_RUN_ID': '48010528630',
            'GITHUB_RUN_ATTEMPT': '2',
            'GITHUB_SHA': 'abc123',
        }
        prices = [row['raw_price'] for row in self._rows()]
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, env, clear=False):
            history = Path(tmp)
            forecast_rows = odds.record_live_elo_forecasts(
                history, [game], [], runner=lambda games: [result, page],
                clock=capture + timedelta(seconds=1),
            )
            quote_rows = self._rows()
            odds.save_snapshot(
                history, capture, quote_rows, [{'venue': 'kalshi', 'reason': 'left unmatched'}],
                {'note': 'test'}, [('verdict', b'{}', {'fixture_ids': [game['game_id']]})],
            )
            saved_quotes = odds.read_jsonl_gz(history / 'odds' / 'nba' / 'quotes' / '2026-12-06.jsonl.gz')
            saved_forecasts = odds.read_jsonl_gz(history / 'odds' / 'nba' / 'forecasts' / '2026-12-07.jsonl.gz')
            unmatched = odds.read_jsonl_gz(history / 'odds' / 'nba' / 'unmatched' / '2026-12-08.jsonl.gz')
            manifest = json.loads(
                (history / 'odds' / 'nba' / 'raw' / '2026-12-08T072556Z' / 'manifest.json').read_text(encoding='utf-8'),
            )
            report = json.loads(
                (history / 'odds' / 'nba' / 'reports' / '2026-12-08T072556Z.json').read_text(encoding='utf-8'),
            )
        expected = '48010528630.2'
        self.assertEqual([row['raw_price'] for row in saved_quotes], prices)
        self.assertEqual({row['run_id'] for row in saved_quotes}, {expected})
        self.assertEqual({row['run_id'] for row in forecast_rows}, {expected})
        self.assertEqual({row['run_id'] for row in saved_forecasts}, {expected})
        self.assertEqual(unmatched[0]['run_id'], expected)
        self.assertEqual(unmatched[0]['reason'], 'left unmatched')
        self.assertEqual(manifest['run_id'], expected)
        self.assertEqual(report['run_id'], expected)
        self.assertEqual(forecast_rows[0]['code_commit'], 'abc123')


if __name__ == '__main__':
    unittest.main()
