import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { finish, runComparison, alertFor } from './compare-models.mjs';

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

test('the forward ledger bets the best price at the owner\'s books and saves the fair chance near the start', async () => {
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
          book('draftkings', 'DraftKings', 160, -165), book('bovada', 'Bovada', 140, -175), book('novig', 'Novig', fanduelAway, -170),
          book('pinnacle', 'Pinnacle', pinnacleAway, pinnacleHome)] }],
    });
    const dir = await mkdtemp(join(tmpdir(), 'verdict-ledger-'));
    const output = join(dir, 'ledger.json');
    const first = join(dir, 'a.json');
    const second = join(dir, 'b.json');
    await writeFile(first, JSON.stringify(snapshot('2026-12-02T15:00:00.000Z', 155, 140, -150)));
    await writeFile(second, JSON.stringify(snapshot('2026-12-02T22:00:00.000Z', 155, 120, -130)));
    const options = { mode: 'forward', output, loadResults: async () => [], clock: () => new Date('2026-12-02T23:30:00.000Z') };
    await run({ ...options, inputs: [first] });
    await run({ ...options, inputs: [second] });
    const file = JSON.parse(await readFile(output, 'utf8'));
    const away = file.runs[0].picks.find(pick => pick.model === 'Current Verdict' && pick.side === 'away');
    // Novig +155 after the 0.03 fee pays +150, ahead of Bovada +140. DraftKings +160 is not the owner's book.
    assert.equal(away.odds, 150);
    assert.equal(away.book, 'Novig after fees');
    assert.ok(away.closingFair > 0.43 && away.closingFair < 0.45, String(away.closingFair));
    assert.equal(file.runs.flatMap(r => r.picks).some(pick => pick.model === 'Earlier Elo' && pick.recordedAt >= '2026-12-02T15:00'), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a new pick becomes a short alert with the price, book and edge', () => {
  const alert = alertFor({ model: 'Current Verdict', decision: 'Bet', mk: 'spread', point: 4.5, side: 'away', odds: 105,
    book: 'Novig after fees', fair: 0.5, sport: 'nba', home: 'Boston Celtics', away: 'New York Knicks',
    startsAt: '2026-12-13T00:30:00.000Z', reason: 'Price beats the fair chance by 1.2%' });
  assert.equal(alert.title, 'Pick: New York Knicks spread +4.5 +105 at Novig after fees');
  assert.match(alert.body, /Sat 7:30 PM ET/);
  assert.match(alert.body, /fair chance 50\.0% · edge 1\.2%/);
  const under = alertFor({ mk: 'total', point: 37.5, side: 'under', odds: 102, book: 'Novig after fees', fair: 0.5, sport: 'nfl',
    home: 'Jacksonville Jaguars', away: 'Pittsburgh Steelers', startsAt: '2026-12-15T01:15:00.000Z' });
  assert.equal(under.title, 'Pick: Pittsburgh Steelers @ Jacksonville Jaguars Under 37.5 +102 at Novig after fees');
});

test('games older than the 8-day window are still graded after an outage, but not after 60 days', async () => {
  const realFetch = globalThis.fetch;
  const asked = [];
  const team = (homeAway, name, abbreviation, score, winner) => ({
    homeAway, score: String(score), winner, team: { id: String(score), displayName: name, shortDisplayName: name.split(' ').at(-1), abbreviation },
  });
  globalThis.fetch = async url => {
    const day = new URL(url).searchParams.get('dates');
    asked.push(day);
    const status = { type: { state: 'post', completed: true, name: 'STATUS_FINAL' } };
    return new Response(JSON.stringify({ events: day !== '20261215' ? [] : [{
      id: '1', date: '2026-12-16T01:00:00Z', status,
      competitions: [{ id: '1', date: '2026-12-16T01:00:00Z', status, competitors: [
        team('home', 'Cleveland Cavaliers', 'CLE', 113, false), team('away', 'San Antonio Spurs', 'SA', 117, true)] }],
    }] }));
  };
  try {
    const pick = { sport: 'nba', mk: 'total', side: 'over', point: 224.5, home: 'Cleveland Cavaliers', away: 'San Antonio Spurs' };
    const picks = [{ ...pick, startsAt: '2026-12-16T01:00:00.000Z' }, { ...pick, startsAt: '2026-10-01T01:00:00.000Z' }];
    await finish(picks, undefined, () => new Date('2026-12-30T12:00:00.000Z'));
    assert.deepEqual(picks.map(row => row.result), ['Won', undefined]);
    assert.equal(asked.length, 9);
    assert.ok(!asked.includes('20260930'));
  } finally {
    globalThis.fetch = realFetch;
  }
});
