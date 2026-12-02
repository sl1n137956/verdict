import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelLearning } from '../dist/model-learning.js';
import {
  easternDayKey, missedDays, monthCells, summarizeModelPlays, summarizeTickets, summaryLabel,
} from '../dist/model-calendar.js';
import { parsePlayerLog } from '../dist/prop-model.js';
import { createWorkspaces } from '../dist/workspaces.js';

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => {
      if (String(key).includes('workspace')) throw new Error(`model storage wrote ${key}`);
      data.set(key, String(value));
    },
  };
}

function past(id, day, home, away, winner) {
  return {
    id, day, sport: 'nba', winner,
    startsAt: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T18:00:00Z`,
    source: 'https://www.espn.com/nba/game/_/gameId/401000001',
    home: { id: home.id, name: home.name },
    away: { id: away.id, name: away.name },
  };
}

const boston = { id: 'bos', name: 'Boston Celtics' };
const knicks = { id: 'nyk', name: 'New York Knicks' };
const miami = { id: 'mia', name: 'Miami Heat' };

function trainingGames() {
  return [
    past('a', '20261120', boston, knicks, 'home'),
    past('b', '20261122', knicks, boston, 'away'),
    past('c', '20261124', boston, miami, 'home'),
    past('d', '20261126', miami, boston, 'away'),
    past('e', '20261128', knicks, miami, 'home'),
    past('f', '20261129', miami, knicks, 'away'),
  ];
}

function slate(homeOdds, awayOdds) {
  return {
    games: [{
      id: 'g-today', sport: 'nba', inPlay: false, startsAt: '2026-12-02T23:00:00Z',
      home: { name: 'Boston Celtics' }, away: { name: 'New York Knicks' },
      markets: [{
        id: 'moneyline:2', type: 'moneyline',
        options: [
          { id: 'away', label: 'New York Knicks', odds: { dk: awayOdds } },
          { id: 'home', label: 'Boston Celtics', odds: { dk: homeOdds } },
        ],
      }],
    }],
    books: [{ id: 'dk', name: 'DraftKings' }],
  };
}

test('parsePlayerLog stores the ESPN team id, not the team object', () => {
  const payload = {
    names: ['minutes', 'points'],
    seasonTypes: [{
      displayName: 'Regular Season',
      categories: [{ events: [{ eventId: '100', stats: ['32', '20'] }] }],
    }],
    events: {
      100: {
        gameDate: '2026-11-01T00:00:00Z', gameResult: 'W',
        team: { id: '9', abbreviation: 'GS' },
        opponent: { displayName: 'Boston Celtics' },
      },
    },
  };
  const [row] = parsePlayerLog(payload, 'points', Date.parse('2026-12-02T00:00:00Z'));
  assert.equal(row.team, '9');
  assert.notEqual(row.team, '[object Object]');
  assert.equal(String(payload.events[100].team), '[object Object]');
});

test('the model records qualified and pass plays once, then grades them without touching My Board', async () => {
  const storage = memoryStorage();
  let now = Date.parse('2026-12-02T20:00:00Z');
  let results = trainingGames();
  const model = createModelLearning({
    sport: 'nba', storage, clock: () => now, fetchResults: async () => results,
  });
  const board = [];
  await model.recordSlate(slate(150, -200));
  await model.recordSlate(slate(180, -110));
  let snap = model.snapshot();
  assert.equal(snap.evaluations.length, 2);
  const home = snap.evaluations.find(play => play.side === 'home');
  const away = snap.evaluations.find(play => play.side === 'away');
  assert.equal(home.verdict, 'qualified');
  assert.equal(home.odds, 150);
  assert.equal(away.verdict, 'pass');
  assert.equal(away.reason, 'price');
  assert.equal(away.odds, -200);
  assert.equal(snap.coverage['2026-12-02'] ? 'stamped' : '', 'stamped');
  assert.deepEqual(board, []);

  now = Date.parse('2026-12-03T05:00:00Z');
  results = [...trainingGames(), {
    id: 'final', day: '20261202', startsAt: '2026-12-02T23:00:00Z', winner: 'home', sport: 'nba',
    source: 'https://www.espn.com/nba/game/_/gameId/401999999',
    home: { id: 'bos', name: 'Boston Celtics' }, away: { id: 'nyk', name: 'New York Knicks' },
  }];
  await model.refresh(true);
  snap = model.snapshot();
  assert.equal(snap.evaluations.find(play => play.side === 'home').result, 'Won');
  assert.equal(snap.evaluations.find(play => play.side === 'away').result, 'Lost');
  assert.equal([...storage.data.keys()].some(key => String(key).includes('workspace')), false);

  const day = '2026-12-02';
  const all = snap.evaluations.filter(play => easternDayKey(play.startsAt) === day);
  const qualified = all.filter(play => play.verdict === 'qualified');
  const passes = all.filter(play => play.verdict === 'pass');
  for (const [plays, summary] of [
    [all, summarizeModelPlays(all)],
    [qualified, summarizeModelPlays(qualified)],
    [passes, summarizeModelPlays(passes)],
  ]) {
    assert.equal(summary.count, plays.length);
    assert.equal(summary.wins, plays.filter(play => play.result === 'Won').length);
    assert.equal(summary.losses, plays.filter(play => play.result === 'Lost').length);
    assert.equal(summary.pending, plays.filter(play => !play.result).length);
    assert.equal(summaryLabel(summary).line.includes(`${summary.wins}–${summary.losses}`), true);
  }
  assert.equal(summarizeModelPlays(qualified).wins, 1);
  assert.equal(summarizeModelPlays(passes).losses, 1);
});

test('missed days are the gaps after the app first loaded a board', () => {
  assert.equal(monthCells('2026-12')[2], '2026-12-01');
  const coverage = { '2026-12-01': '2026-12-01T18:00:00.000Z' };
  const missed = missedDays('2026-12', coverage, new Set(['2026-12-03']), '2026-12-05');
  assert.deepEqual(missed, ['2026-12-02', '2026-12-04']);
});

test('tailing writes only My Board and untailing leaves the model play in place', () => {
  const saved = new Map();
  globalThis.localStorage = {
    getItem: key => saved.has(key) ? saved.get(key) : null,
    setItem: (key, value) => {
      if (String(key).includes('model-')) throw new Error(`board wrote ${key}`);
      saved.set(key, String(value));
    },
    removeItem: key => saved.delete(key),
  };
  const board = createWorkspaces({ onChange: () => {} });
  const play = {
    id: '["g-today","home"]', selection: 'Boston Celtics', away: 'New York Knicks', home: 'Boston Celtics',
    odds: 150, book: 'DraftKings', gameId: 'g-today', verdict: 'qualified', result: 'Won',
  };
  const before = JSON.stringify(play);
  const ticket = board.tailPlay(play);
  assert.equal(JSON.stringify(play), before);
  assert.equal(board.entries().length, 1);
  assert.equal(ticket.tailOf, play.id);
  assert.equal(board.tailPlay(play), null);
  assert.equal(board.entries().length, 1);
  const summary = summarizeTickets(board.entries());
  assert.equal(summary.count, 1);
  assert.equal(summary.pending, 1);
  assert.equal(summaryLabel(summary).line, summaryLabel(summarizeTickets(board.entries().filter(entry => entry.tailOf === play.id))).line);
  board.untail(play.id);
  assert.equal(board.entries().length, 0);
  assert.equal(JSON.stringify(play), before);
  assert.equal(play.result, 'Won');
});
