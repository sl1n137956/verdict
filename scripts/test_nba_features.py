"""Feature-builder tests. Scores and prices here are fixtures, not real results or odds."""

import math
import unittest
from datetime import datetime, timedelta, timezone

import pandas as pd

import build_nba_features as feat


UTC = timezone.utc
# JavaScript port of specialists.js addGame for a 1500-vs-1500 home win, 110-100, home court 100.
JS_SITE_HOME_WIN_DELTA = 16.51121876584481


def at(year, month, day, hour=18):
    return datetime(year, month, day, hour, tzinfo=UTC)


def game(game_id, season, start, home, away, home_score=None, away_score=None,
         neutral=0, local=None, available=None):
    if local is None:
        local = start.date()
    if available is None and home_score is not None and away_score is not None:
        available = start + feat.RESULT_LAG
    return {
        'game_id': game_id,
        'season': season,
        'starts_at': start,
        'available_at': available,
        'local_date': local,
        'home': home,
        'away': away,
        'home_score': home_score,
        'away_score': away_score,
        'neutral': neutral,
    }


def row(frame, game_id, kind='schedule'):
    matched = frame[(frame['game_id'] == game_id) & (frame['row_kind'] == kind)]
    if len(matched) != 1:
        raise AssertionError(f'{kind} {game_id}: expected 1 row, found {len(matched)}')
    return matched.iloc[0]


def quote(capture, start, side, prob, game_id='espn:nba:b', venue='draftkings', home='Boston Celtics', away='New York Knicks'):
    return {
        'capture_utc': feat.odds.iso(capture),
        'scheduled_start_utc': feat.odds.iso(start),
        'game_id': game_id,
        'home': home,
        'away': away,
        'venue': venue,
        'side': side,
        'implied_prob': prob,
        'price_format': 'probability',
    }


class FormulaTest(unittest.TestCase):
    def test_blowout_moves_more_than_a_one_point_win(self):
        close = feat.research_delta(1500, 1500, 101, 100, 1)
        blowout = feat.research_delta(1500, 1500, 130, 100, 1)
        self.assertGreater(blowout, close)
        self.assertGreater(close, 0)

    def test_underdog_win_moves_more_than_the_same_blowout_by_a_favorite(self):
        favorite = feat.mov_multiplier(15, 200)
        underdog = feat.mov_multiplier(15, -200)
        self.assertGreater(underdog, favorite)

    def test_neutral_win_moves_more_than_a_home_win(self):
        # Home court makes the home win less of a surprise, so the rating moves less.
        home = feat.research_delta(1500, 1500, 110, 100, 0)
        neutral = feat.research_delta(1500, 1500, 110, 100, 1)
        self.assertGreater(neutral, home)

    def test_site_delta_matches_the_javascript_formula(self):
        delta = feat.site_delta(1500, 1500, 110, 100, 0)
        self.assertAlmostEqual(delta, JS_SITE_HOME_WIN_DELTA, places=9)

    def test_season_window_covers_three_complete_seasons_plus_current(self):
        self.assertEqual(feat.season_years(feat.date(2026, 12, 5)), [2024, 2025, 2026, 2027])


class LeakageTest(unittest.TestCase):
    def test_result_at_the_cutoff_does_not_change_the_row(self):
        target_start = at(2024, 1, 2, 1)
        cutoff = target_start - timedelta(minutes=60)
        early = game('early', 2024, at(2024, 1, 1, 12), 'bos', 'det', 140, 90, neutral=1,
                     available=at(2024, 1, 1, 18))
        # Available at the exact cutoff. "Before" does not include that instant.
        late = game('late', 2024, at(2024, 1, 1, 20), 'mil', 'nyk', 150, 80, neutral=1,
                    available=cutoff)
        target = game('target', 2024, target_start, 'det', 'mil', 100, 99, neutral=1)
        features, quotes, _stats = feat.build_feature_frame([early, late, target])
        self.assertTrue(quotes.empty)
        got = row(features, 'target')
        self.assertLess(float(got.home_elo), 1500)  # Detroit's earlier loss counts
        self.assertAlmostEqual(float(got.away_elo), 1500)  # Milwaukee's result is not in yet

        without_early, _, _ = feat.build_feature_frame([late, target])
        self.assertAlmostEqual(float(row(without_early, 'target').home_elo), 1500)

        late_visible = dict(late)
        late_visible['available_at'] = cutoff - timedelta(seconds=1)
        with_late, _, _ = feat.build_feature_frame([early, late_visible, target])
        self.assertGreater(float(row(with_late, 'target').away_elo), 1500)

    def test_a_games_own_score_is_not_in_its_pregame_row(self):
        tip = at(2024, 1, 3)
        played = game('played', 2024, tip, 'bos', 'det', 130, 90, neutral=1)
        nxt = game('next', 2024, tip + timedelta(days=2), 'bos', 'nyk', 100, 110, neutral=1)
        features, _, _ = feat.build_feature_frame([played, nxt])
        self.assertAlmostEqual(float(row(features, 'played').home_elo), 1500)
        self.assertGreater(float(row(features, 'next').home_elo), 1500)
        banned = feat.forbidden_feature_columns(features)
        self.assertEqual(banned, [])

    def test_market_row_ignores_a_result_that_lands_before_tip(self):
        # Result becomes available after the saved snapshot and before tip minus 60 minutes.
        result_ready = at(2024, 1, 5, 21)
        tip = at(2024, 1, 6, 2)
        snapshot = at(2024, 1, 5, 12)
        earlier = game('earlier', 2024, at(2024, 1, 5, 18), 'bos', 'det', 130, 100, neutral=1,
                       available=result_ready)
        current = game('espn:nba:b', 2024, tip, 'bos', 'nyk', 110, 108, neutral=1)
        quotes = [
            quote(snapshot, tip, 'home', 0.60),
            quote(snapshot, tip, 'away', 0.50),
            # Inside the last hour. Must not replace the earlier snapshot.
            quote(tip - timedelta(minutes=30), tip, 'home', 0.90),
            quote(tip - timedelta(minutes=30), tip, 'away', 0.20),
        ]
        features, quote_frame, _stats = feat.build_feature_frame([earlier, current], quotes)
        market = row(features, 'espn:nba:b', 'market')
        schedule = row(features, 'espn:nba:b', 'schedule')
        self.assertAlmostEqual(float(market.home_elo), 1500)
        self.assertGreater(float(schedule.home_elo), 1500)
        self.assertEqual(market.snapshot_at_utc, feat.odds.iso(snapshot))
        self.assertTrue(all(stamp == feat.odds.iso(snapshot) for stamp in quote_frame['snapshot_at_utc']))
        home = quote_frame[quote_frame['side'] == 'home'].iloc[0]
        away = quote_frame[quote_frame['side'] == 'away'].iloc[0]
        self.assertAlmostEqual(float(home.vig_free_implied_prob), 0.60 / 1.10)
        self.assertAlmostEqual(float(away.vig_free_implied_prob), 0.50 / 1.10)

    def test_one_sided_quote_has_no_vig_free_price(self):
        tip = at(2024, 2, 2)
        current = game('espn:nba:b', 2024, tip, 'bos', 'nyk')
        quotes = [quote(tip - timedelta(minutes=90), tip, 'home', 0.55)]
        _features, quote_frame, _stats = feat.build_feature_frame([current], quotes)
        self.assertEqual(len(quote_frame), 1)
        self.assertTrue(math.isnan(float(quote_frame.iloc[0].vig_free_implied_prob)))

    def test_latest_qualifying_snapshot_wins_and_the_last_hour_does_not(self):
        tip = at(2024, 2, 3)
        current = game('espn:nba:b', 2024, tip, 'bos', 'nyk')
        early = tip - timedelta(minutes=180)
        later = tip - timedelta(minutes=90)
        quotes = [
            quote(early, tip, 'home', 0.70),
            quote(early, tip, 'away', 0.40),
            quote(later, tip, 'home', 0.55),
            quote(later, tip, 'away', 0.55),
            quote(tip - timedelta(minutes=59), tip, 'home', 0.99),
            quote(tip - timedelta(minutes=59), tip, 'away', 0.99),
        ]
        features, quote_frame, _stats = feat.build_feature_frame([current], quotes)
        self.assertEqual(row(features, 'espn:nba:b', 'market').snapshot_at_utc, feat.odds.iso(later))
        self.assertAlmostEqual(float(quote_frame.iloc[0].vig_free_implied_prob), 0.5)

    def test_captures_a_few_seconds_apart_stay_one_snapshot(self):
        tip = at(2024, 2, 4)
        current = game('espn:nba:b', 2024, tip, 'bos', 'nyk')
        start = tip - timedelta(hours=5)
        quotes = [
            quote(start, tip, 'home', 0.62, venue='draftkings'),
            quote(start, tip, 'away', 0.42, venue='draftkings'),
            quote(start + timedelta(seconds=6), tip, 'home', 0.40, venue='kalshi'),
            quote(start + timedelta(seconds=6), tip, 'away', 0.64, venue='kalshi'),
        ]
        features, quote_frame, _stats = feat.build_feature_frame([current], quotes)
        self.assertEqual(set(quote_frame['venue']), {'draftkings', 'kalshi'})
        self.assertEqual(len(quote_frame), 4)
        self.assertEqual(row(features, 'espn:nba:b', 'market').snapshot_at_utc, feat.odds.iso(start + timedelta(seconds=6)))
        self.assertTrue((quote_frame['snapshot_at_utc'] == feat.odds.iso(start + timedelta(seconds=6))).all())


class SeasonAndScheduleTest(unittest.TestCase):
    def test_new_season_regresses_a_quarter_of_the_way_to_1500(self):
        first = game('s1', 2024, at(2024, 1, 2), 'bos', 'det', 110, 100, neutral=1)
        opener = game('s2', 2025, at(2024, 10, 22), 'bos', 'nyk', 100, 99, neutral=1)
        features, _, _ = feat.build_feature_frame([first, opener])
        delta = feat.research_delta(1500, 1500, 110, 100, 1)
        after = 1500 + delta
        expected = 1500 + (after - 1500) * feat.SEASON_KEEP
        site_style = 1500 + (after - 1500) * (2.0 / 3.0)
        got = float(row(features, 's2').home_elo)
        self.assertAlmostEqual(got, expected, places=6)
        self.assertGreater(abs(got - site_style), 0.5)
        self.assertAlmostEqual(float(row(features, 's1').home_elo), 1500)

    def test_replay_reset_matches_each_formula(self):
        games = [
            game('a', 2024, at(2024, 1, 2), 'bos', 'det', 120, 100, neutral=1),
            game('b', 2025, at(2024, 10, 22), 'bos', 'nyk', 100, 110, neutral=1),
        ]
        research = feat.replay_pregame(games, 'research')
        site = feat.replay_pregame(games, 'site')
        research_after = 1500 + feat.research_delta(1500, 1500, 120, 100, 1)
        site_after = 1500 + feat.site_delta(1500, 1500, 120, 100, 1)
        self.assertAlmostEqual(research[1]['home_elo'], 1500 + (research_after - 1500) * feat.SEASON_KEEP)
        self.assertAlmostEqual(site[1]['home_elo'], 1500 + (site_after - 1500) * feat.SITE_SEASON_KEEP)

    def test_back_to_back_uses_local_dates(self):
        games = [
            game('n28', 2024, at(2023, 11, 28), 'nyk', 'chi', 100, 90),
            game('d1', 2024, at(2023, 12, 1), 'bos', 'det', 100, 90),
            game('d2', 2024, at(2023, 12, 2), 'bos', 'nyk', 100, 90),
            game('d4', 2024, at(2023, 12, 4), 'mil', 'phi', 100, 90),
            game('d5', 2024, at(2023, 12, 5), 'bos', 'mil', 100, 90),
        ]
        features, _, _ = feat.build_feature_frame(games)
        first = row(features, 'd1')
        self.assertTrue(pd.isna(first.home_rest_days))
        self.assertTrue(pd.isna(first.home_b2b))
        second = row(features, 'd2')
        self.assertEqual(int(second.home_rest_days), 1)
        self.assertEqual(int(second.home_b2b), 1)
        self.assertEqual(int(second.away_rest_days), 4)
        self.assertEqual(int(second.away_b2b), 0)
        self.assertEqual(int(second.b2b_diff), 1)
        self.assertEqual(int(second.rest_diff), 1 - 4)
        third = row(features, 'd5')
        self.assertEqual(int(third.home_rest_days), 3)
        self.assertEqual(int(third.home_b2b), 0)
        self.assertEqual(int(third.away_b2b), 1)

    def test_neutral_form_does_not_subtract_home_court(self):
        tip = at(2024, 3, 1)
        neutral = game('n', 2024, tip, 'bos', 'det', 110, 100, neutral=1)
        home = game('h', 2024, tip, 'bos', 'det', 110, 100, neutral=0)
        nxt_n = game('nn', 2024, tip + timedelta(days=3), 'bos', 'nyk', neutral=1)
        nxt_h = game('nh', 2024, tip + timedelta(days=3), 'bos', 'nyk', neutral=1)
        neutral_rows, _, _ = feat.build_feature_frame([neutral, nxt_n])
        home_rows, _, _ = feat.build_feature_frame([home, nxt_h])
        self.assertAlmostEqual(float(row(neutral_rows, 'nn').home_form), 10)
        self.assertAlmostEqual(float(row(neutral_rows, 'nn').home_sos), 1500)
        self.assertAlmostEqual(float(row(home_rows, 'nh').home_form), 10 - feat.POINTS_PER_ELO * feat.HOME_ADV)
        self.assertTrue(math.isnan(float(row(neutral_rows, 'nn').away_form)))
        self.assertEqual(int(row(neutral_rows, 'nn').away_form_games), 0)

    def test_recent_residual_outweighs_an_older_one_and_sos_is_a_plain_mean(self):
        cutoff = at(2024, 2, 1)
        records = [
            {'starts_at': cutoff - timedelta(days=14), 'residual': 10.0, 'opp_elo': 1400.0},
            {'starts_at': cutoff - timedelta(hours=12), 'residual': -10.0, 'opp_elo': 1600.0},
        ]
        form, count, sos, sos_count = feat.form_and_sos(records, cutoff)
        self.assertLess(form, 0)
        self.assertEqual(count, 2)
        self.assertEqual(sos_count, 2)
        self.assertAlmostEqual(sos, 1500.0)
        older = [
            {'starts_at': cutoff - timedelta(days=index), 'residual': float(index), 'opp_elo': 1500.0 + index}
            for index in range(1, 13)
        ]
        _form, count, sos, _sos_count = feat.form_and_sos(older, cutoff)
        self.assertEqual(count, 10)
        self.assertAlmostEqual(sos, sum(1500.0 + index for index in range(1, 11)) / 10)


if __name__ == '__main__':
    unittest.main()
