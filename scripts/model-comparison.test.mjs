import assert from 'node:assert/strict';
import test from 'node:test';
import {
  comparisonFreshness, cumulativeUnits, matchedComparison, readComparison, renderComparison,
} from '../dist/model-comparison.js';

import { mergeModelPlays, playUnits } from '../dist/model-calendar.js';

const recordedAt = '2026-12-02T18:00:00.000Z';
const startsAt = '2026-12-03T03:00:00.000Z';

function side(model, sideName, odds, probability, pinnacle, decision, result, when = recordedAt) {
  return {
    model, side: sideName, odds, probability, pinnacle, decision, result,
    sport: 'nba', home: 'Los Angeles Lakers', away: 'Boston Celtics',
    startsAt, recordedAt: when,
  };
}

test('matched comparison keeps only the same game, sides, and pregame time', () => {
  const matched = [
    side('Earlier Elo', 'home', 150, 0.4, 0.42, 'Pass', 'Lost'),
    side('Current Verdict', 'home', 150, 0.62, 0.42, 'Bet', 'Lost'),
    side('Earlier Elo', 'away', -170, 0.6, 0.58, 'Bet', 'Won'),
    side('Current Verdict', 'away', -170, 0.38, 0.58, 'Pass', 'Won'),
  ];
  const later = matched.map(pick => ({ ...pick, recordedAt: '2026-12-02T20:00:00.000Z', probability: pick.model === 'Pinnacle' ? pick.probability : 0.9 }));
  const decoys = [
    { ...side('Earlier Elo', 'home', 120, 0.55, 0.5, 'Bet', 'Won'), home: 'Miami Heat', away: 'Atlanta Hawks' },
    { ...side('Current Verdict', 'home', 120, 0.55, 0.5, 'Bet', 'Won', '2026-12-02T21:00:00.000Z'), home: 'Miami Heat', away: 'Atlanta Hawks' },
    { ...side('Earlier Elo', 'home', -110, 0.52, null, 'Pass', 'Won'), home: 'Phoenix Suns', away: 'Sacramento Kings', probability: 0.52 },
    { ...side('Current Verdict', 'home', -110, 0.52, null, 'Pass', 'Won'), home: 'Phoenix Suns', away: 'Sacramento Kings', probability: 0.52 },
    { ...side('Earlier Elo', 'away', -110, 0.48, null, 'Pass', 'Lost'), home: 'Phoenix Suns', away: 'Sacramento Kings', probability: 0.48 },
    { ...side('Current Verdict', 'away', -110, 0.48, null, 'Pass', 'Lost'), home: 'Phoenix Suns', away: 'Sacramento Kings', probability: 0.48 },
  ];
  const sample = matchedComparison([...matched, ...later, ...decoys]);
  assert.equal(sample.n, 1);
  const [elo, verdict, pinnacle] = sample.rows;
  assert.equal(elo.n, 1);
  assert.equal(verdict.n, 1);
  assert.equal(pinnacle.n, 1);
  assert.ok(Math.abs(elo.brier - 0.16) < 1e-9);
  assert.ok(Math.abs(verdict.brier - 0.3844) < 1e-9);
  assert.ok(Math.abs(pinnacle.brier - 0.1764) < 1e-9);
  assert.equal(elo.winRate, 1);
  assert.equal(verdict.winRate, 0);
  assert.equal(pinnacle.winRate, 1);
  assert.ok(elo.roi > 0);
  assert.equal(verdict.roi, -1);
  const html = renderComparison(readComparison({
    runs: [{ mode: 'forward', sport: 'nba', time: recordedAt, quoted: 1, picks: [...matched, ...decoys] }],
  }), 'forward', 'all', 'nba', '');
  assert.match(html, /n = 1 settled game/);
  assert.match(html, /Matched same-game comparison/);
  assert.equal(matchedComparison([]).n, 0);
  assert.match(renderComparison([], 'forward', 'bets', 'all', ''), /n = 0 settled games/);
  assert.match(renderComparison([], 'forward', 'bets', 'all', ''), /No settled bets yet/);
  assert.equal(cumulativeUnits([]).settled, 0);
  const series = cumulativeUnits([
    { result: 'Won', odds: 105, startsAt, settledAt: '2026-12-03T06:00:00.000Z' },
    { result: 'Lost', odds: -110, startsAt, settledAt: '2026-12-03T07:00:00.000Z' },
  ]);
  assert.equal(series.settled, 2);
  assert.ok(Math.abs(series.points.at(-1).units - 0.05) < 1e-9);
});

test('freshness keeps capture and grading apart and lists quoted-zero coverage', () => {
  const runs = readComparison({
    lastCaptureAt: '2026-12-02T19:14:21.103Z',
    lastGradingAt: '2026-12-03T12:00:00.000Z',
    runs: [
      { mode: 'forward', sport: 'nba', time: '2026-12-02T19:14:21.103Z', quoted: 3, picks: [] },
      { mode: 'forward', sport: 'nfl', time: '2026-12-02T19:14:23.279Z', quoted: 0, picks: [] },
    ],
  });
  const fresh = comparisonFreshness(runs, 'forward', Date.parse('2026-12-03T12:00:00Z'));
  assert.equal(fresh.capture, '2026-12-02T19:14:21.103Z');
  assert.equal(fresh.grading, '2026-12-03T12:00:00.000Z');
  assert.deepEqual(fresh.missing, [{ sport: 'nfl', day: '2026-12-02' }]);
  const html = renderComparison(runs, 'forward', 'bets', 'all', 'Synced');
  assert.match(html, /Last odds capture/);
  assert.match(html, /Last successful grading/);
  assert.match(html, /NFL 2026-12-02 \(quoted 0\)/);
});


test('calendar merges event aliases and preserves the original ledger price and forecast', () => {
  const pick = { model: 'Current Verdict', decision: 'Bet', sport: 'nba', side: 'away',
    home: 'Boston Celtics', away: 'Denver Nuggets', startsAt, gameId: 'ledger-id',
    odds: 120, probability: .48, recordedAt, result: 'Won' };
  const local = { ...pick, away: 'DEN', home: 'BOS', gameId: 'browser-id',
    odds: 110, probability: .52, recordedAt: startsAt, result: '' };
  const plays = mergeModelPlays([local], [pick]);
  assert.equal(plays.length, 1);
  assert.equal(plays[0].odds, 120);
  assert.equal(plays[0].probability, .48);
  assert.equal(plays[0].recordedAt, recordedAt);
  assert.equal(plays[0].result, 'Won');
  assert.equal(playUnits(plays[0]).toFixed(2), '1.20');
  assert.equal(mergeModelPlays([local], [{ ...pick, mk: 'spread', point: 2.5 }]).length, 2);
  assert.equal(mergeModelPlays([local], [{ ...pick, startsAt: '2026-12-03T05:00:00Z' }]).length, 2);
});
