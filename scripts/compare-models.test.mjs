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
