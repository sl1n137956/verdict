import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelLearning } from '../dist/model-learning.js';
import {
  aggregateLedgerDays, dayDrillDown, easternDayKey, mergeModelPlays, missedDays, monthCells,
  summarizeModelPlays, summarizeTickets, summaryLabel, renderLedgerCalendar,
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
  assert.deepEqual(snap.evaluations.map(row => row.side).sort(), ['away', 'home']);
  assert.ok(snap.picks.length <= 1);
  const play = snap.evaluations[0];
  assert.ok(['good', 'watch', 'avoid', 'none'].includes(play.verdict));
  assert.equal(play.book, 'DraftKings');
  assert.equal(snap.coverage['2026-12-02'] ? 'stamped' : '', 'stamped');
  assert.equal(snap.learning.tracks.coord.suspended, true);
  assert.equal(snap.learning.tracks.lean.name, 'Daily picks (1%+ edge)');
  assert.equal(snap.learning.tracks.sharp.name, 'Main Game Picks (2.5%+ edge)');
  assert.equal(snap.learning.tracks.total.suspended, true);
  assert.equal(snap.learning.propsPaused, true);
  assert.deepEqual(board, []);

  now = Date.parse('2026-12-03T05:00:00Z');
  results = [...trainingGames(), {
    id: 'final', day: '20261202', startsAt: '2026-12-02T23:00:00Z', winner: 'away', sport: 'nba',
    source: 'https://www.espn.com/nba/game/_/gameId/401999999',
    home: { id: 'bos', name: 'Boston Celtics' }, away: { id: 'nyk', name: 'New York Knicks' },
  }];
  await model.refresh(true);
  snap = model.snapshot();
  for (const graded of snap.evaluations) assert.equal(graded.result, graded.side === 'away' ? 'Won' : 'Lost');
  assert.equal([...storage.data.keys()].some(key => String(key).includes('workspace')), false);

  const day = '2026-12-02';
  const all = snap.evaluations.filter(play => easternDayKey(play.startsAt) === day);
  const bets = all.filter(play => play.verdict === 'good');
  const passes = all.filter(play => play.verdict !== 'good');
  for (const plays of [all, bets, passes]) {
    const summary = summarizeModelPlays(plays);
    assert.equal(summary.count, plays.length);
    assert.equal(summary.wins, plays.filter(row => row.result === 'Won').length);
    assert.equal(summary.losses, plays.filter(row => row.result === 'Lost').length);
    assert.equal(summary.pending, plays.filter(row => !row.result).length);
    assert.equal(summaryLabel(summary).record, summary.wins + summary.losses ? [summary.wins, summary.losses].join('–') : 'Awaiting results');
  }
  assert.equal(summarizeModelPlays(all).wins + summarizeModelPlays(all).losses, 2);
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

test('synced ledger picks land on the Pacific game date without double-counting local rows', () => {
  const startsAt = '2026-12-03T05:30:00.000Z';
  const ledgerPick = {
    model: 'Current Verdict', decision: 'Bet', side: 'away', odds: 105, sport: 'nba',
    home: 'Boston Celtics', away: 'Los Angeles Lakers', startsAt, result: 'Won',
    probability: 0.61, stars: 4,
  };
  const localDuplicate = {
    sport: 'nba', side: 'away', home: 'Boston Celtics', away: 'Los Angeles Lakers',
    startsAt, odds: 110, verdict: 'good', result: '', probability: 0.61, stars: 4, mk: 'ml',
  };
  const plays = mergeModelPlays([localDuplicate], [ledgerPick]);
  assert.equal(plays.length, 1);
  assert.equal(plays[0].odds, 105);
  assert.equal(plays[0].result, 'Won');
  const days = aggregateLedgerDays(plays);
  assert.equal(Object.keys(days).join(','), '2026-12-02');
  assert.equal(days['2026-12-02'].wins, 1);
  assert.equal(days['2026-12-02'].losses, 0);
  assert.ok(Math.abs(days['2026-12-02'].units - 1.05) < 1e-9);
  const [row] = dayDrillDown(plays, '2026-12-02');
  assert.equal(row.line, 'Lakers ML +105');
  assert.equal(row.decision, 'Bet');
  assert.equal(row.model, 'Current Verdict');
  assert.equal(row.result, 'Won');
  assert.equal(row.unitsText, '+1.05u');
  assert.equal(row.stars, 4);
  assert.equal(row.probability, 0.61);

  const legacy = dayDrillDown(mergeModelPlays([], [{
    model: 'Earlier Elo', decision: 'Pass', side: 'home', odds: -326, sport: 'nba',
    home: 'Los Angeles Lakers', away: 'Boston Celtics', startsAt, result: 'Lost',
  }]), '2026-12-02');
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].line, 'Lakers ML -326');
  assert.equal(legacy[0].probability, null);
  assert.equal(legacy[0].stars, null);
  assert.equal(legacy[0].decision, 'Pass');
  assert.equal(legacy[0].model, 'Earlier Elo');
  assert.equal(legacy[0].result, 'Lost');
  assert.equal(legacy[0].unitsText, '-1.00u');
  const push = dayDrillDown(mergeModelPlays([], [{
    model: 'Current Verdict', decision: 'Bet', side: 'home', odds: -110, sport: 'nba',
    home: 'Los Angeles Lakers', away: 'Boston Celtics', startsAt, result: 'Push',
  }]), '2026-12-02');
  assert.equal(push[0].result, 'Push');
  assert.equal(push[0].unitsText, '0.00u');
});

test('calendar cells show pick and simulated records with units before opening a day', () => {
  const won = summarizeModelPlays([{ result: 'Won', odds: 120 }]);
  const lost = summarizeModelPlays([{ result: 'Lost', odds: -110 }]);
  const html = renderLedgerCalendar({
    scope: 'model', title: 'Picks calendar', note: '', monthKey: '2026-12',
    days: { '2026-12-02': { summary: won }, '2026-12-03': { reviewSummary: lost } },
  });
  assert.match(html, /ledger-record model-won">1–0/);
  assert.match(html, /ledger-units">\+1.20u/);
  assert.match(html, /ledger-record model-lost">0–1/);
  assert.match(html, /ledger-units">[−-]1.00u/);
  assert.match(html, /ledger-extra">Simulated/);
});

test('the 30-minute lock sticks to the saved pick and records how it did against the close', async () => {
  let now = Date.parse('2026-12-02T20:00:00Z');
  const model = createModelLearning({ sport: 'nba', storage: memoryStorage(), clock: () => now, fetchResults: async () => trainingGames() });
  const bovada = (home, away) => {
    const s = slate(home, away);
    for (const option of s.games[0].markets[0].options) option.odds = { bovada: option.odds.dk };
    return { ...s, books: [{ id: 'bovada', name: 'Bovada' }] };
  };
  await model.recordSlate(bovada(150, -170));
  now = Date.parse('2026-12-02T22:40:00Z');
  await model.recordSlate(bovada(130, -150), true);
  const home = model.snapshot().evaluations.find(play => play.side === 'home');
  assert.equal(home.lock.mins, 20);
  assert.equal(home.lock.price, 130);
  // Recorded at +150 (40%); fair chance near the start is about 42%, so the price beat the close.
  assert.ok(home.lock.clv > 0.015 && home.lock.clv < 0.03, String(home.lock.clv));
});
