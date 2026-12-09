import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { acceptPaperSummary, formatPaperScore, formatPaperTime, renderPaperTesting } from '../dist/paper-testing.js';

function summary(extra = {}) {
  return {
    record: 'paper_testing_public_summary',
    sport: 'nba',
    paper_only: true,
    places_bet: false,
    live_recommendation: false,
    sizing_active: false,
    auto_promote: false,
    integrity: {
      status: 'running',
      reason: null,
      reasons: [],
      last_report_run_id: '48277858279.1',
      last_report_at_utc: '2026-12-09T10:07:44Z',
      feature_freshness: {
        built_at_utc: '2026-12-08T22:36:14Z',
        age_hours: '11.5250',
        stale: false,
        stale_after_hours: 30,
      },
      quote_rows: 144,
      forecast_rows: 30,
      missing_forecast_information_time: 30,
    },
    decisions_status: 'ok',
    locked_decisions: [
      {
        game_id: 'espn:nba:401937079',
        away_name: 'Boston Celtics',
        home_name: 'Atlanta Hawks',
        starts_at_utc: '2026-12-09T00:00:00Z',
        snapshot_run_id: '48178362339.1',
        pick_or_pass: 'pass',
        ungradable: true,
        probability_status: 'insufficient',
        probability_low: null,
        probability_high: null,
        settlement_count: 1,
        settlement: {
          result: 'pass',
          winner: 'away',
          away_score: 111,
          home_score: 97,
          result_available_utc: '2026-12-09T02:37:41Z',
          clv_per_unit: null,
          clv_reason: 'no_pick',
        },
      },
      {
        game_id: 'espn:nba:401937080',
        away_name: 'San Antonio Spurs',
        home_name: 'Memphis Grizzlies',
        starts_at_utc: '2026-12-09T02:30:00Z',
        snapshot_run_id: '48202089997.1',
        pick_or_pass: 'pass',
        ungradable: true,
        probability_status: 'insufficient',
        settlement_count: 1,
        settlement: {
          result: 'pass',
          winner: 'away',
          away_score: 109,
          home_score: 91,
          result_available_utc: '2026-12-09T05:37:43Z',
          clv_per_unit: null,
          clv_reason: 'no_pick',
        },
      },
    ],
    provisional_decisions: [],
    forecast: {
      source: 'phase8_bet_log_summary',
      status: 'scored',
      games: 2,
      includes_passes: true,
      brier: '0.2448765922961273',
      log_loss: '0.6826814043568415',
      buckets: [],
      buckets_status: 'not_on_file',
    },
    betting: {
      status: 'insufficient',
      settled_picks: 0,
      roi: null,
      net_units: null,
      drawdown_on_file: false,
      by_venue: {},
    },
    review: {
      count_status: 'counted',
      review_floor_settled_picks_with_close: 200,
      review_floor_nba_weeks: 20,
      settled_with_close: 0,
      nba_weeks_with_close: 0,
      review_earned: false,
    },
    venues: {
      daily_status: 'not_on_file',
      daily: null,
      gap_status: 'on_file',
      gap: {
        snapshots: 24,
        venues: {
          draftkings: {
            platform: 'DraftKings',
            rows: 96,
            sides: 96,
            missing_size_or_depth: 96,
            insufficient_size_or_depth: 0,
            missing_settlement_or_postponement: 96,
            missing_fee_tier: null,
            blocked_grading: {
              rows: 96,
              missing_or_insufficient_depth: 96,
              missing_or_unknown_fees: 0,
              unknown_or_mismatched_settlement: 96,
            },
            snapshots_blocking_grade: 18,
          },
          kalshi: {
            platform: 'Kalshi',
            rows: 136,
            missing_fee_tier: null,
            blocked_grading: { rows: 136, missing_or_unknown_fees: 0, unknown_or_mismatched_settlement: 136 },
            snapshots_blocking_grade: 24,
          },
          polymarket_us: {
            platform: 'Polymarket US',
            rows: 136,
            missing_fee_tier: 136,
            blocked_grading: { rows: 136, missing_or_unknown_fees: 136 },
            snapshots_blocking_grade: 24,
          },
        },
      },
    },
    ...extra,
  };
}

test('the two settled passes render as paper records, not as a point probability', () => {
  const html = renderPaperTesting(summary());
  assert.match(html, /Paper only/);
  assert.match(html, /does not place a bet/);
  assert.match(html, /Running/);
  assert.match(html, /Pause reason/);
  assert.match(html, /none/);
  assert.match(html, /48277858279\.1/);
  assert.match(html, /11\.5250 hours at that report/);
  assert.match(html, /Boston Celtics at Atlanta Hawks/);
  assert.match(html, /espn:nba:401937079/);
  assert.match(html, /San Antonio Spurs at Memphis Grizzlies/);
  assert.match(html, /espn:nba:401937080/);
  assert.match(html, /48178362339\.1/);
  assert.match(html, /48202089997\.1/);
  assert.match(html, /Pass\. No venue could be graded\./);
  assert.match(html, /Range not available\./);
  assert.match(html, /Boston Celtics 111, Atlanta Hawks 97/);
  assert.match(html, /San Antonio Spurs 109, Memphis Grizzlies 91/);
  assert.match(html, /Missing\. no pick\./);
  assert.doesNotMatch(html, /0\.5531129007365984/);
  assert.doesNotMatch(html, /0\.428741534763079/);
  assert.match(html, /Log loss<\/dt><dd>0\.683<\/dd>/);
  assert.match(html, /Brier<\/dt><dd>0\.245<\/dd>/);
  assert.doesNotMatch(html, /0\.6826814043568415/);
  assert.doesNotMatch(html, /0\.2448765922961273/);
  assert.match(html, /Dec 9, 2:07 AM PT/);
  assert.match(html, /Dec 8, 2:36 PM PT/);
  assert.match(html, /Dec 8, 4:00 PM PT/);
  assert.match(html, /Dec 8, 6:30 PM PT/);
  assert.match(html, /Recorded Dec 8, 6:37 PM PT/);
  assert.match(html, /Recorded Dec 8, 9:37 PM PT/);
  assert.doesNotMatch(html, /\b(?:EST|EDT|PST|PDT)\b/);
  assert.doesNotMatch(html, /\bET\b/);
  assert.match(html, /Passes are included/);
  assert.match(html, /Calibration bands are not in this file/);
  assert.match(html, /No settled paper picks/);
  assert.match(html, /0 of 200 settled picks with a usable close/);
  assert.match(html, /0 of 20 NBA weeks/);
  assert.match(html, /does not make this rule live/);
  assert.match(html, /The floor is not reached/);
  assert.match(html, /The daily coverage file has not been written/);
  assert.match(html, /DraftKings/);
  assert.match(html, /Kalshi/);
  assert.match(html, /Polymarket US/);
  assert.match(html, /not in this tally/);
  assert.match(html, /18 of 24/);
  assert.doesNotMatch(html, /<button[^>]*>[^<]*(Bet|Stake|Recommend|Wager)/i);
  assert.doesNotMatch(html, /profit/i);
});

test('other sports say the feed is not live, and a bad summary is refused', () => {
  const nfl = renderPaperTesting(summary(), { sport: 'nfl' });
  assert.match(nfl, /Feed not live yet/);
  assert.doesNotMatch(nfl, /espn:nba:401937079/);
  assert.match(renderPaperTesting(null, { notice: 'The paper summary is not available.' }), /The paper summary is not available/);
  assert.match(renderPaperTesting(null, { loading: true }), /Loading the paper summary/);
  const accepted = summary();
  assert.equal(acceptPaperSummary(accepted), accepted);
  assert.equal(acceptPaperSummary({ ...summary(), places_bet: true }), null);
  assert.equal(acceptPaperSummary({ ...summary(), live_recommendation: true }), null);
  assert.equal(acceptPaperSummary({ ...summary(), sizing_active: true }), null);
  assert.equal(acceptPaperSummary({ ...summary(), auto_promote: true }), null);
});

test('a paused feed shows the reason, and a stored range is shown as a range', () => {
  const paused = renderPaperTesting(summary({
    integrity: {
      status: 'paused',
      reason: 'duplicate_lock',
      reasons: ['duplicate_lock', 'entry_changed_after_lock'],
      last_report_run_id: '1.1',
      last_report_at_utc: '2026-12-09T10:07:44Z',
      feature_freshness: { stale: null, age_hours: null, stale_after_hours: 30 },
    },
  }));
  assert.match(paused, /Paused/);
  assert.match(paused, /duplicate lock/);
  assert.doesNotMatch(paused, />Running</);
  const ranged = renderPaperTesting(summary({
    locked_decisions: [{
      game_id: 'g1',
      away_name: 'Away Team',
      home_name: 'Home Team',
      starts_at_utc: '2026-12-09T00:00:00Z',
      snapshot_run_id: '9.1',
      pick_or_pass: 'pick',
      pick_label: 'Home Team moneyline',
      probability_status: 'range',
      probability_low: '0.40',
      probability_high: '0.55',
      settlement: { result: 'win', winner: 'home', clv_per_unit: '0.0100', clv_reason: null, away_score: 90, home_score: 100 },
    }],
    forecast: { status: 'insufficient', games: 0, brier: null, log_loss: null, buckets_status: 'not_on_file' },
  }));
  assert.match(ranged, /0\.40 to 0\.55/);
  assert.match(ranged, /Pick\. Home Team moneyline/);
  assert.match(ranged, /0\.0100 per unit, fee-adjusted/);
  assert.match(ranged, /Not enough verified games to score the forecast/);
});

test('an empty decision log and a missing monitor stay empty', () => {
  const html = renderPaperTesting(summary({
    decisions_status: 'missing',
    locked_decisions: null,
    integrity: { status: 'missing' },
    review: {
      count_status: 'missing',
      settled_with_close: null,
      nba_weeks_with_close: null,
      review_floor_settled_picks_with_close: 200,
      review_floor_nba_weeks: 20,
    },
    venues: { daily_status: 'not_on_file', gap_status: 'missing', gap: null },
  }));
  assert.match(html, /does not call the feed running/);
  assert.match(html, /No decision log is on file/);
  assert.match(html, /The count toward that floor is not on file/);
  assert.match(html, /The venue tally is not on file/);
  assert.doesNotMatch(html, /0 of 200/);
});

test('paper times use Pacific time, including the daylight-saving boundary', () => {
  assert.equal(formatPaperTime('2026-03-08T09:59:00Z'), 'Mar 8, 1:59 AM PT');
  assert.equal(formatPaperTime('2026-03-08T10:00:00Z'), 'Mar 8, 3:00 AM PT');
  assert.equal(formatPaperTime('2026-01-15T08:00:00Z'), 'Jan 15, 12:00 AM PT');
  assert.equal(formatPaperTime('2026-07-15T08:00:00Z'), 'Jul 15, 1:00 AM PT');
  assert.equal(formatPaperTime('not-a-time'), null);
  const boundary = renderPaperTesting(summary({
    integrity: {
      status: 'running',
      reason: null,
      reasons: [],
      last_report_run_id: '1.1',
      last_report_at_utc: '2026-03-08T10:00:00Z',
      feature_freshness: { built_at_utc: '2026-03-08T09:59:00Z', age_hours: '1.0000', stale: false, stale_after_hours: 30 },
    },
    locked_decisions: [{
      game_id: 'g-dst',
      away_name: 'Away Team',
      home_name: 'Home Team',
      starts_at_utc: '2026-07-15T08:00:00Z',
      snapshot_run_id: '2.1',
      pick_or_pass: 'pass',
      probability_status: 'insufficient',
      settlement: { result: 'pass', result_available_utc: '2026-01-15T08:00:00Z', clv_reason: 'no_pick' },
    }],
  }));
  assert.match(boundary, /<time datetime="2026-03-08T10:00:00Z">Mar 8, 3:00 AM PT<\/time>/);
  assert.match(boundary, /<time datetime="2026-03-08T09:59:00Z">Mar 8, 1:59 AM PT<\/time>/);
  assert.match(boundary, /<time datetime="2026-07-15T08:00:00Z">Jul 15, 1:00 AM PT<\/time>/);
  assert.match(boundary, /Recorded Jan 15, 12:00 AM PT/);
  assert.doesNotMatch(boundary, /America\/New_York|EST|EDT/);
  const source = readFileSync(new URL('../dist/paper-testing.js', import.meta.url), 'utf8');
  assert.match(source, /timeZone: PAPER_TIME_ZONE/);
  assert.match(source, /PAPER_TIME_ZONE = 'America\/Los_Angeles'/);
  assert.doesNotMatch(source, /timeZone:\s*'America\/New_York'/);
});

test('log loss and Brier render to three decimals without changing the stored score', () => {
  assert.equal(formatPaperScore('0.6826814043568415'), '0.683');
  assert.equal(formatPaperScore('0.2448765922961273'), '0.245');
  assert.equal(formatPaperScore('0.9995'), '1.000');
  assert.equal(formatPaperScore('0.2444'), '0.244');
  assert.equal(formatPaperScore('1.2345'), '1.235');
  assert.equal(formatPaperScore('0.2000000000000000'), '0.200');
  assert.equal(formatPaperScore('not a score'), null);
  const html = renderPaperTesting(summary());
  assert.match(html, /<dt>Log loss<\/dt><dd>0\.683<\/dd>/);
  assert.match(html, /<dt>Brier<\/dt><dd>0\.245<\/dd>/);
  assert.equal(summary().forecast.log_loss, '0.6826814043568415');
  assert.equal(summary().forecast.brier, '0.2448765922961273');
  const pipeline = readFileSync(new URL('./nba_paper_public_summary.py', import.meta.url), 'utf8');
  assert.match(pipeline, /Keep a stored decimal string\. Do not reformat a number\./);
});

test('the page, the worker, and the local server expose only the summary route', async () => {
  const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const page = app.slice(app.indexOf('function modelPage'), app.indexOf('const scoreLeagues'));
  assert.match(page, /const paper = renderPaperTesting/);
  assert.equal((page.match(/\$\{paper\}/g) || []).length, 2);
  assert.match(app, /\/api\/paper-testing/);
  const workerSource = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  assert.match(workerSource, /\/api\/paper-testing/);
  assert.match(workerSource, /ref=odds-history/);
  assert.match(workerSource, /public-summary\.json/);
  assert.match(workerSource, /VERDICT_LEDGER_GITHUB_TOKEN/);
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  assert.match(build, /\/api\/paper-testing/);
  assert.match(build, /PAPER_SUMMARY_PATH/);
  const worker = (await import('../worker/index.js')).default;
  const denied = await worker.fetch(new Request('http://127.0.0.1/api/paper-testing', { method: 'POST' }), {});
  assert.equal(denied.status, 405);
  const missing = await worker.fetch(new Request('http://127.0.0.1/api/paper-testing'), {});
  assert.equal(missing.status, 503);
  const body = await missing.json();
  assert.equal(body.error, 'Paper testing sync is not configured.');
  assert.equal(JSON.stringify(body).includes('Bearer'), false);
});
