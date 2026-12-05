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
    """available is an observed result_available_utc. It is not inferred from the tip."""
    if local is None:
        local = start.date()
    return {
        'game_id': game_id,
        'season': season,
        'starts_at': start,
        'result_available_utc': available,
        'result_available_source': 'test_fixture' if available is not None else None,
        'local_date': local,
        'home': home,
        'away': away,
        'home_score': home_score,
        'away_score': away_score,
        'neutral': neutral,
    }


def build(games, quotes=None, **kwargs):
    kwargs.setdefault('dataset', feat.VERIFIED)
    return feat.build_feature_frame(games, quotes, **kwargs)


def canonical(frame, game_id, kind='schedule'):
    record = row(frame, game_id, kind)
    parts = []
    for column in frame.columns:
        value = record[column]
        if pd.isna(value):
            parts.append(f'{column}=')
        elif isinstance(value, float):
            parts.append(f'{column}={value:.8f}')
        else:
            parts.append(f'{column}={value}')
    return '|'.join(parts)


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
        features, quotes, _stats = build([early, late, target])
        self.assertTrue(quotes.empty)
        got = row(features, 'target')
        self.assertLess(float(got.home_elo), 1500)  # Detroit's earlier loss counts
        self.assertAlmostEqual(float(got.away_elo), 1500)  # Milwaukee's result is not in yet

        without_early, _, _ = build([late, target])
        self.assertAlmostEqual(float(row(without_early, 'target').home_elo), 1500)

        late_visible = dict(late)
        late_visible['result_available_utc'] = cutoff - timedelta(seconds=1)
        with_late, _, _ = build([early, late_visible, target])
        self.assertGreater(float(row(with_late, 'target').away_elo), 1500)

    def test_a_games_own_score_is_not_in_its_pregame_row(self):
        tip = at(2024, 1, 3)
        played = game('played', 2024, tip, 'bos', 'det', 130, 90, neutral=1, available=tip + timedelta(hours=2))
        nxt = game('next', 2024, tip + timedelta(days=2), 'bos', 'nyk', 100, 110, neutral=1)
        features, _, _ = build([played, nxt])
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
        features, quote_frame, _stats = build([earlier, current], quotes)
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
        _features, quote_frame, _stats = build([current], quotes)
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
        features, quote_frame, _stats = build([current], quotes)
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
        features, quote_frame, _stats = build([current], quotes)
        self.assertEqual(set(quote_frame['venue']), {'draftkings', 'kalshi'})
        self.assertEqual(len(quote_frame), 4)
        self.assertEqual(row(features, 'espn:nba:b', 'market').snapshot_at_utc, feat.odds.iso(start + timedelta(seconds=6)))
        self.assertTrue((quote_frame['snapshot_at_utc'] == feat.odds.iso(start + timedelta(seconds=6))).all())


class SeasonAndScheduleTest(unittest.TestCase):
    def test_new_season_regresses_a_quarter_of_the_way_to_1500(self):
        first = game('s1', 2024, at(2024, 1, 2), 'bos', 'det', 110, 100, neutral=1)
        opener = game('s2', 2025, at(2024, 10, 22), 'bos', 'nyk', 100, 99, neutral=1)
        features, _, _ = build([
            game('s1', 2024, at(2024, 1, 2), 'bos', 'det', 110, 100, neutral=1, available=at(2024, 1, 2, 22)),
            opener,
        ])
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
            game('n28', 2024, at(2023, 11, 28), 'nyk', 'chi', 100, 90, available=at(2023, 11, 28, 22)),
            game('d1', 2024, at(2023, 12, 1), 'bos', 'det', 100, 90, available=at(2023, 12, 1, 22)),
            game('d2', 2024, at(2023, 12, 2), 'bos', 'nyk', 100, 90, available=at(2023, 12, 2, 22)),
            game('d4', 2024, at(2023, 12, 4), 'mil', 'phi', 100, 90, available=at(2023, 12, 4, 22)),
            game('d5', 2024, at(2023, 12, 5), 'bos', 'mil', 100, 90),
        ]
        features, _, _ = build(games)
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
        neutral = game('n', 2024, tip, 'bos', 'det', 110, 100, neutral=1, available=tip + timedelta(hours=4))
        home = game('h', 2024, tip, 'bos', 'det', 110, 100, neutral=0, available=tip + timedelta(hours=4))
        nxt_n = game('nn', 2024, tip + timedelta(days=3), 'bos', 'nyk', neutral=1)
        nxt_h = game('nh', 2024, tip + timedelta(days=3), 'bos', 'nyk', neutral=1)
        neutral_rows, _, _ = build([neutral, nxt_n])
        home_rows, _, _ = build([home, nxt_h])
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


class TimingDatasetTest(unittest.TestCase):
    def test_missing_timestamp_contributes_nothing(self):
        tip = at(2024, 1, 1)
        scored = game('scored', 2024, tip, 'bos', 'det', 140, 80, neutral=1)
        nxt = game('next', 2024, tip + timedelta(days=2), 'bos', 'nyk', neutral=1)
        features, _, _ = build([scored, nxt])
        self.assertAlmostEqual(float(row(features, 'next').home_elo), 1500)
        self.assertEqual(int(row(features, 'next').home_elo_games), 0)
        self.assertTrue(math.isnan(float(row(features, 'next').home_form)))
        self.assertTrue(pd.isna(row(features, 'next').home_b2b))
        self.assertEqual(features['dataset'].iloc[0], feat.VERIFIED)
        self.assertEqual(features['timing_basis'].iloc[0], feat.OBSERVED)
        self.assertTrue(features['assumed_lag_hours'].isna().all())

    def test_verified_result_before_cutoff_counts_and_at_cutoff_does_not(self):
        target_start = at(2024, 2, 2, 1)
        cutoff = target_start - timedelta(minutes=60)
        before = game('before', 2024, at(2024, 2, 1, 12), 'bos', 'det', 130, 90, neutral=1,
                      available=at(2024, 2, 1, 20))
        at_cut = game('atcut', 2024, at(2024, 2, 1, 18), 'mil', 'nyk', 150, 80, neutral=1, available=cutoff)
        target = game('target', 2024, target_start, 'det', 'mil', neutral=1)
        features, _, _ = build([before, at_cut, target])
        got = row(features, 'target')
        self.assertLess(float(got.home_elo), 1500)
        self.assertAlmostEqual(float(got.away_elo), 1500)

        changed = dict(at_cut)
        changed['home_score'] = 80
        changed['away_score'] = 150
        perturbed, _, _ = build([before, changed, target])
        self.assertEqual(canonical(features, 'target'), canonical(perturbed, 'target'))

    def test_verified_perturbation_after_cutoff_is_byte_identical(self):
        tip = at(2024, 3, 1)
        prior = game('prior', 2024, tip, 'bos', 'det', 120, 100, neutral=1, available=tip + timedelta(hours=2))
        later = game('later', 2024, tip + timedelta(days=3), 'nyk', 'mil', 90, 130, neutral=1,
                     available=tip + timedelta(days=3, hours=5))
        target = game('target', 2024, tip + timedelta(days=1), 'bos', 'nyk', neutral=1)
        base, _, _ = build([prior, later, target])
        wiped = dict(later)
        wiped['home_score'] = None
        wiped['away_score'] = None
        wiped['result_available_utc'] = None
        changed, _, _ = build([prior, wiped, target])
        self.assertEqual(canonical(base, 'target'), canonical(changed, 'target'))

    def test_same_day_result_is_excluded_until_its_observed_time(self):
        early = game('early', 2024, at(2024, 4, 1, 18), 'bos', 'det', 130, 100, neutral=1,
                     available=at(2024, 4, 1, 23))
        late = game('late', 2024, at(2024, 4, 1, 22), 'bos', 'nyk', neutral=1)
        features, _, _ = build([early, late])
        self.assertEqual(int(row(features, 'late').home_elo_games), 0)
        self.assertAlmostEqual(float(row(features, 'late').home_elo), 1500)
        # The next day's cutoff is after the observed final, so the result counts.
        nxt = game('next', 2024, at(2024, 4, 2, 18), 'bos', 'chi', neutral=1)
        later, _, _ = build([early, late, nxt])
        self.assertGreater(float(row(later, 'next').home_elo), 1500)

    def test_season_reset_ignores_a_prior_result_that_is_not_yet_observed(self):
        visible = game('visible', 2024, at(2024, 1, 2), 'bos', 'det', 110, 100, neutral=1,
                       available=at(2024, 1, 2, 22))
        hidden = game('hidden', 2024, at(2024, 6, 1), 'bos', 'nyk', 150, 90, neutral=1,
                      available=at(2024, 10, 23))
        opener = game('opener', 2025, at(2024, 10, 22), 'bos', 'phi', neutral=1)
        features, _, _ = build([visible, hidden, opener])
        delta = feat.research_delta(1500, 1500, 110, 100, 1)
        expected = 1500 + (1500 + delta - 1500) * feat.SEASON_KEEP
        self.assertAlmostEqual(float(row(features, 'opener').home_elo), expected, places=6)

    def test_historical_lag_is_labeled_and_not_stored_as_observed(self):
        tip = at(2024, 5, 1, 18)
        played = game('played', 2024, tip, 'bos', 'det', 110, 100, neutral=1)
        nxt = game('next', 2024, tip + timedelta(days=2), 'bos', 'nyk', neutral=1)
        features, _, _ = build([played, nxt], dataset=feat.HISTORICAL, assumed_lag_hours=6)
        self.assertEqual(features['dataset'].iloc[0], feat.HISTORICAL)
        self.assertEqual(features['timing_basis'].iloc[0], feat.ASSUMED)
        self.assertTrue((features['assumed_lag_hours'] == 6).all())
        self.assertNotIn('result_available_utc', features.columns)
        self.assertGreater(float(row(features, 'next').home_elo), 1500)
        # Next-day noon is after a 6h assumption and before a 24h assumption, so only the shorter lag counts the result.
        second = game('second', 2024, tip + timedelta(hours=18), 'bos', 'nyk', neutral=1)
        short, _, _ = build([played, second], dataset=feat.HISTORICAL, assumed_lag_hours=6)
        long, _, _ = build([played, second], dataset=feat.HISTORICAL, assumed_lag_hours=24)
        self.assertGreater(float(row(short, 'second').home_elo), 1500)
        self.assertEqual(int(row(long, 'second').home_elo_games), 0)

    def test_historical_perturbation_after_the_assumed_gate_is_identical(self):
        tip = at(2024, 5, 2, 18)
        played = game('played', 2024, tip, 'bos', 'det', 120, 100, neutral=1)
        # Assumed available at tip+6h. A result whose tip+6h is after the target cutoff must not matter.
        late_tip = at(2024, 5, 3, 16)
        late = game('late', 2024, late_tip, 'nyk', 'mil', 80, 140, neutral=1)
        target = game('target', 2024, at(2024, 5, 3, 18), 'bos', 'chi', neutral=1)
        base, _, _ = build([played, late, target], dataset=feat.HISTORICAL, assumed_lag_hours=6)
        late_changed = dict(late, home_score=140, away_score=80)
        changed, _, _ = build([played, late_changed, target], dataset=feat.HISTORICAL, assumed_lag_hours=6)
        self.assertEqual(canonical(base, 'target'), canonical(changed, 'target'))

    def test_quotes_use_capture_utc_not_provider_timestamp(self):
        tip = at(2024, 6, 1, 23)
        current = game('espn:nba:b', 2024, tip, 'bos', 'nyk')
        too_late = quote(tip - timedelta(minutes=30), tip, 'home', 0.9)
        too_late['provider_timestamp'] = feat.odds.iso(tip - timedelta(hours=5))
        early = quote(tip - timedelta(hours=3), tip, 'home', 0.55)
        early['provider_timestamp'] = feat.odds.iso(tip - timedelta(minutes=10))
        early_away = quote(tip - timedelta(hours=3), tip, 'away', 0.50)
        features, quote_frame, _stats = build([current], [too_late, early, early_away])
        market = row(features, 'espn:nba:b', 'market')
        self.assertEqual(market.cutoff_at_utc, feat.odds.iso(tip - timedelta(hours=3)))
        self.assertTrue((quote_frame['capture_utc'] <= quote_frame['snapshot_at_utc']).all())
        self.assertTrue((quote_frame['capture_utc'] <= market.cutoff_at_utc).all())
        self.assertAlmostEqual(float(quote_frame[quote_frame.side == 'home'].iloc[0].vig_free_implied_prob), 0.55 / 1.05)

    def test_datasets_cannot_be_mixed(self):
        tip = at(2024, 7, 1)
        games = [
            game('a', 2024, tip, 'bos', 'det', 110, 100, neutral=1, available=tip + timedelta(hours=2)),
            game('b', 2024, tip + timedelta(days=2), 'bos', 'nyk'),
        ]
        verified, _, _ = build(games)
        historical, _, _ = build(games, dataset=feat.HISTORICAL, assumed_lag_hours=6)
        feat.require_single_dataset(verified)
        feat.require_single_dataset(historical)
        mixed = pd.concat([verified, historical], ignore_index=True)
        with self.assertRaises(RuntimeError):
            feat.require_single_dataset(mixed)

    def test_run_time_does_not_pull_later_results_into_a_past_row(self):
        tip = at(2024, 8, 1, 18)
        prior = game('prior', 2024, tip, 'bos', 'det', 130, 100, neutral=1, available=tip + timedelta(hours=3))
        target = game('target', 2024, tip + timedelta(days=1), 'bos', 'nyk')
        future_final = game('future', 2024, tip + timedelta(days=2), 'bos', 'mil', 150, 90, neutral=1,
                            available=tip + timedelta(days=2, hours=4))
        past_as_of = tip + timedelta(days=1, hours=12)
        early_run, _, _ = build([prior, target, future_final], as_of=past_as_of)
        late_run, _, _ = build([prior, target, future_final], as_of=tip + timedelta(days=5))
        self.assertEqual(canonical(early_run, 'target'), canonical(late_run, 'target'))
        # A row whose cutoff is still ahead of the run does not see a final first recorded after the run.
        upcoming = game('upcoming', 2024, tip + timedelta(days=4), 'bos', 'chi')
        held, _, _ = build([prior, future_final, upcoming], as_of=tip + timedelta(days=2))
        released, _, _ = build([prior, future_final, upcoming], as_of=tip + timedelta(days=3))
        self.assertEqual(int(row(held, 'upcoming').home_elo_games), 1)
        self.assertEqual(int(row(released, 'upcoming').home_elo_games), 2)


class CollectorFinalsTest(unittest.TestCase):
    def test_first_seen_uses_the_collector_clock_and_does_not_rewrite(self):
        import tempfile
        from pathlib import Path
        import collect_odds as odds
        payload = {'events': [{
            'id': '401',
            'competitions': [{
                'id': '401',
                'date': '2026-12-05T00:00:00Z',
                'status': {'type': {'name': 'STATUS_FINAL', 'completed': True}},
                'competitors': [
                    {'homeAway': 'home', 'score': '110'},
                    {'homeAway': 'away', 'score': '99'},
                ],
            }],
        }, {
            'id': '402',
            'competitions': [{
                'id': '402',
                'date': '2026-12-05T02:00:00Z',
                'status': {'type': {'name': 'STATUS_SCHEDULED', 'completed': False}},
                'competitors': [
                    {'homeAway': 'home', 'score': None},
                    {'homeAway': 'away', 'score': None},
                ],
            }],
        }]}
        finals = odds.finals_from_espn(payload)
        self.assertEqual(len(finals), 1)
        self.assertEqual(finals[0]['game_id'], 'espn:nba:401')
        with tempfile.TemporaryDirectory() as folder:
            history = Path(folder)
            first = at(2026, 12, 5, 6)
            self.assertEqual(odds.record_first_seen_finals(history, first, finals), 1)
            later = odds.record_first_seen_finals(history, first + timedelta(days=1), finals)
            self.assertEqual(later, 0)
            text = (history / 'odds' / 'nba' / 'finals_first_seen.csv').read_text()
            self.assertIn('2026-12-05T06:00:00Z', text)
            self.assertIn('odds_collector_first_seen', text)
            self.assertNotIn('2026-12-06', text)


if __name__ == '__main__':
    unittest.main()
