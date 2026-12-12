import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { finish, runComparison } from './compare-models.mjs';

const clock = () => new Date('2026-12-03T12:00:00.000Z');

function ledger() {
  return {
    runs: [{
      key: 'forward|nba|2026-12-01',
      mode: 'forward',
      time: '2026-12-01T18:00:00.000Z',
      sport: 'nba',
      quoted: 1,
      picks: [
        {
          model: 'Current Verdict', decision: 'Bet', side: 'home', odds: -148, sport: 'nba',
          home: 'Charlotte Hornets', away: 'Washington Wizards',
          startsAt: '2026-12-02T00:00:00.000Z', gameId: 'open-game',
          recordedAt: '2026-12-01T18:00:00.000Z',
        },
        {
          model: 'Earlier Elo', decision: 'Bet', side: 'away', odds: 125, sport: 'nba',
          home: 'Miami Heat', away: 'Atlanta Hawks',
          startsAt: '2026-12-02T00:30:00.000Z', gameId: 'already-graded',
          recordedAt: '2026-12-01T18:00:00.000Z',
          result: 'Lost', settledAt: '2026-12-02T05:00:00.000Z',
        },
      ],
    }],
  };
}

async function gradeWith(fetchImpl) {
  const dir = await mkdtemp(join(tmpdir(), 'verdict-ledger-'));
  const output = join(dir, 'ledger.json');
  await writeFile(output, JSON.stringify(ledger()));
  const saved = await runComparison({
    mode: 'forward',
    output,
    fetchImpl,
    loadResults: async () => [{
      id: 'final', sport: 'nba', startsAt: '2026-12-02T00:00:00.000Z', winner: 'home',
      scores: { home: 110, away: 99 },
      home: { id: 'cha', name: 'Charlotte Hornets' },
      away: { id: 'wsh', name: 'Washington Wizards' },
    }],
    clock,
  });
  const file = JSON.parse(await readFile(output, 'utf8'));
  return { saved, file };
}

test('grading still settles completed games when live odds fetch throws', async () => {
  const { saved, file } = await gradeWith(async () => {
    throw new Error('OddsLink down');
  });
  const [open, kept] = file.runs[0].picks;
  assert.equal(open.result, 'Won');
  assert.equal(open.settledAt, '2026-12-03T12:00:00.000Z');
  assert.equal(kept.result, 'Lost');
  assert.equal(kept.settledAt, '2026-12-02T05:00:00.000Z');
  assert.equal(file.lastGradingAt, '2026-12-03T12:00:00.000Z');
  assert.equal(file.lastCaptureAt, undefined);
  assert.equal(saved.lastGradingAt, file.lastGradingAt);
  assert.deepEqual(file.lastGradingRun, { at: file.lastGradingAt, successful: true, settled: 1 });
});

test('grading still settles completed games when the live odds snapshot is stale', async () => {
  const { file } = await gradeWith(async () => ({
    ok: true,
    json: async () => ({ sport_key: 'nba', generated_at: '2020-01-01T00:00:00.000Z', fixtures: [] }),
  }));
  assert.equal(file.runs[0].picks[0].result, 'Won');
  assert.equal(file.runs[0].picks[0].settledAt, '2026-12-03T12:00:00.000Z');
  assert.equal(file.lastGradingAt, '2026-12-03T12:00:00.000Z');
  assert.equal(file.lastCaptureAt, undefined);
});

test('forward ledger grades the recorded spread and total, including pushes', async () => {
  const base = ledger().runs[0].picks[0];
  const picks = [
    { ...base, mk: 'spread', side: 'home', point: -11 },
    { ...base, mk: 'spread', side: 'away', point: 10 },
    { ...base, mk: 'total', side: 'over', point: 208.5 },
    { ...base, mk: 'total', side: 'under', point: 208.5 },
  ];
  await finish(picks, async () => [{
    sport: 'nba', startsAt: base.startsAt, winner: 'away',
    home: { name: base.away }, away: { name: base.home },
    scores: { home: 99, away: 110 },
  }], clock);
  assert.deepEqual(picks.map(pick => pick.result), ['Push', 'Lost', 'Won', 'Lost']);
});

test('the forward ledger bets the best US-book price and saves the fair chance near the start', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => new Response(JSON.stringify(String(url).includes('espn') ? { events: [] } : {}));
  try {
    // A fresh copy of the module so its fallback fetch is the stub, not the network.
    const { runComparison: run } = await import('./compare-models.mjs?ledger-books');
    const book = (key, title, away, home) => ({ key, title, kind: 'sportsbook', markets: { h2h: [
      { name: 'Milwaukee Bucks', price: away }, { name: 'Memphis Grizzlies', price: home }] } });
    const snapshot = (at, fanduelAway, pinnacleAway, pinnacleHome) => ({
      sport_key: 'nba', generated_at: at,
      fixtures: [{ id: 'g1', sport_key: 'nba', commence_time: '2026-12-02T23:00:00.000Z',
        home_team: 'Memphis Grizzlies', away_team: 'Milwaukee Bucks', in_play: false, bookmakers: [
          book('draftkings', 'DraftKings', 140, -165), book('fanduel', 'FanDuel', fanduelAway, -170),
          book('pinnacle', 'Pinnacle', pinnacleAway, pinnacleHome)] }],
    });
    const dir = await mkdtemp(join(tmpdir(), 'verdict-ledger-'));
    const output = join(dir, 'ledger.json');
    const first = join(dir, 'a.json');
    const second = join(dir, 'b.json');
    await writeFile(first, JSON.stringify(snapshot('2026-12-02T15:00:00.000Z', 150, 140, -150)));
    await writeFile(second, JSON.stringify(snapshot('2026-12-02T22:00:00.000Z', 150, 120, -130)));
    const options = { mode: 'forward', output, loadResults: async () => [], clock: () => new Date('2026-12-02T23:30:00.000Z') };
    await run({ ...options, inputs: [first] });
    await run({ ...options, inputs: [second] });
    const file = JSON.parse(await readFile(output, 'utf8'));
    const away = file.runs[0].picks.find(pick => pick.model === 'Current Verdict' && pick.side === 'away');
    assert.equal(away.odds, 150);
    assert.equal(away.book, 'FanDuel');
    assert.ok(away.closingFair > 0.43 && away.closingFair < 0.45, String(away.closingFair));
    assert.equal(file.runs.flatMap(r => r.picks).some(pick => pick.model === 'Earlier Elo' && pick.recordedAt >= '2026-12-02T15:00'), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});
