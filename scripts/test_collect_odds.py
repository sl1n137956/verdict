"""Matcher tests. Prices in here are fixtures for the logic, not live odds."""

import io
import json
import tempfile
import unittest
from datetime import datetime, timezone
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
                'draftkings': True, 'kalshi': False, 'polymarket_us': False, 'polymarket_intl': False,
            'venues': ['draftkings'],
            }],
        }
        text = odds.render_report(report)
        self.assertIn('1 games', text)
        self.assertIn('no Kalshi', text)
        self.assertIn('Miami vs Indiana', text)


if __name__ == '__main__':
    unittest.main()
