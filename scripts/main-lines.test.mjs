import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { normalizeOddsBoard } from '../dist/live-odds.js';
import { quotesFromGame } from '../dist/model/pipeline.js';
import { analyzeMarket } from '../dist/model/fair.js';
import { mapPropKind, decideProp } from '../dist/model/props.js';
import { mainLineRows, propsRetune } from '../dist/model/learn.js';
import { createModelLearning, shadowProp } from '../dist/model/store.js';
import { answerModelQuestion } from '../dist/model/ask.js';
import { evaluatePlayerProp, summarizeUnits } from '../dist/prop-model.js';
import { summarizeModelPlays, summarizeTickets } from '../dist/model-calendar.js';

const away = 'Dallas Mavericks';
const home = 'Boston Celtics';

function board(bookmakers) {
  return normalizeOddsBoard({
    sport_key: 'nba',
    generated_at: '2026-12-02T18:00:00.000Z',
    fixtures: [{
      id: 'game-1',
      away_team: away,
      home_team: home,
      commence_time: '2026-12-03T00:00:00.000Z',
      bookmakers,
    }],
  }, 'nba');
}

function book(key, title, markets) {
  return { key, title, kind: 'sportsbook', last_update: '2026-12-02T18:00:00.000Z', markets };
}

function twoWay(name, point, price, otherName, otherPoint, otherPrice) {
  return [
    { name, point, price },
    { name: otherName, point: otherPoint, price: otherPrice },
  ];
}

test('game spreads and totals collapse to one main line and ignore alternate markets', () => {
  const parsed = board([
    book('draftkings', 'DraftKings', {
      h2h: [{ name: away, price: 140 }, { name: home, price: -160 }],
      spreads: [
        ...twoWay(away, -7.5, -150, home, 7.5, 130),
        ...twoWay(away, -3.5, -115, home, 3.5, -105),
      ],
      alternate_spreads: twoWay(away, -10.5, -110, home, 10.5, -110),
      totals: [
        ...twoWay('Over', 230.5, -150, 'Under', 230.5, 130),
        ...twoWay('Over', 220.5, -115, 'Under', 220.5, -105),
      ],
      alternate_totals: twoWay('Over', 210.5, -110, 'Under', 210.5, -110),
    }),
    book('fanduel', 'FanDuel', {
      spreads: twoWay(away, -4.5, -112, home, 4.5, -108),
      totals: twoWay('Over', 221.5, -110, 'Under', 221.5, -110),
    }),
    book('pinnacle', 'Pinnacle', {
      spreads: twoWay(away, -4.5, -111, home, 4.5, -109),
    }),
  ]);
  const game = parsed.games[0];
  const spreads = game.markets.filter(market => market.type === 'spread');
  const totals = game.markets.filter(market => market.type === 'total');
  assert.equal(spreads.length, 1);
  assert.equal(spreads[0].line, -4.5);
  assert.deepEqual(spreads[0].bookIds.sort(), ['fanduel', 'pinnacle']);
  assert.equal(spreads[0].options[0].odds.draftkings, undefined);
  assert.equal(totals.length, 1);
  assert.equal(totals[0].line, 221.5);
  assert.deepEqual(Object.keys(totals[0].options[0].odds), ['fanduel']);
  assert.equal(game.markets.some(market => String(market.line) === '-10.5' || String(market.line) === '210.5'), false);
  assert.equal(game.markets.some(market => market.type === 'moneyline'), true);
});

test('a single book keeps the spread and total closest to -110', () => {
  const parsed = board([
    book('draftkings', 'DraftKings', {
      h2h: [{ name: away, price: -130 }, { name: home, price: 110 }],
      spreads: [
        ...twoWay(away, -7.5, -160, home, 7.5, 140),
        ...twoWay(away, -3.5, -110, home, 3.5, -110),
      ],
      totals: [
        ...twoWay('Over', 230.5, -180, 'Under', 230.5, 150),
        ...twoWay('Over', 220.5, -110, 'Under', 220.5, -110),
      ],
    }),
  ]);
  const game = parsed.games[0];
  assert.equal(game.markets.find(market => market.type === 'spread').line, -3.5);
  assert.equal(game.markets.find(market => market.type === 'total').line, 220.5);
});

test('prop rungs collapse to one main line and drop alternate, milestone, and yes markets', () => {
  const parsed = board([
    book('draftkings', 'DraftKings', {
      h2h: [{ name: away, price: 140 }, { name: home, price: -160 }],
      player_points: [
        { name: 'Over', description: 'Nikola Jokic', price: -115, point: 27.5 },
        { name: 'Under', description: 'Nikola Jokic', price: -105, point: 27.5 },
        { name: 'Over', description: 'Nikola Jokic', price: -180, point: 35.5 },
        { name: 'Under', description: 'Nikola Jokic', price: 150, point: 35.5 },
      ],
      player_points_alternate: [
        { name: 'Over', description: 'Nikola Jokic', price: -110, point: 40.5 },
        { name: 'Under', description: 'Nikola Jokic', price: -110, point: 40.5 },
      ],
      player_points_milestones: [
        { name: 'Yes', description: 'Nikola Jokic', price: -140, point: 20 },
      ],
      player_anytime_td: [
        { name: 'Yes', description: 'Nikola Jokic', price: -120, point: 0.5 },
      ],
      player_rebounds: [
        { name: 'Over', description: 'Nikola Jokic', price: -140, point: 10.5 },
        { name: 'Under', description: 'Nikola Jokic', price: 120, point: 10.5 },
        { name: 'Over', description: 'Nikola Jokic', price: -110, point: 8.5 },
        { name: 'Under', description: 'Nikola Jokic', price: -110, point: 8.5 },
      ],
      player_pass_yds: [
        { name: 'Over', description: 'Patrick Mahomes', price: -110, point: 275.5 },
        { name: 'Under', description: 'Patrick Mahomes', price: -110, point: 275.5 },
      ],
    }),
    book('fanduel', 'FanDuel', {
      player_points: [
        { name: 'Over', description: 'Nikola Jokic', price: -110, point: 27.5 },
        { name: 'Under', description: 'Nikola Jokic', price: -110, point: 27.5 },
        { name: 'Over', description: 'Nikola Jokic', price: -110, point: 22.5 },
        { name: 'Under', description: 'Nikola Jokic', price: -110, point: 22.5 },
      ],
    }),
  ]);
  const props = parsed.games[0].markets.filter(market => market.type === 'player-prop');
  const points = props.filter(market => market.stat === 'points');
  const rebounds = props.filter(market => market.stat === 'rebounds');
  const passing = props.filter(market => market.stat === 'passing_yards');
  assert.equal(points.length, 1);
  assert.equal(points[0].line, 27.5);
  assert.equal(points[0].main, true);
  assert.equal(points[0].alt, 0);
  assert.deepEqual(points[0].bookIds.sort(), ['draftkings', 'fanduel']);
  assert.equal(rebounds.length, 1);
  assert.equal(rebounds[0].line, 8.5);
  assert.equal(passing.length, 1);
  assert.equal(passing[0].line, 275.5);
  assert.equal(props.some(market => market.line === 40.5 || market.line === 35.5 || market.line === 22.5 || market.line === 20), false);
  assert.equal(props.some(market => market.yes || /yes/i.test(market.label)), false);
});

test('model quotes keep one main spread and total even when the board lists every rung', () => {
  const game = {
    id: 'g',
    markets: [
      {
        id: 'spread:-7.5', type: 'spread', line: -7.5,
        options: [
          { id: 'away', line: -7.5, odds: { draftkings: -160 } },
          { id: 'home', line: 7.5, odds: { draftkings: 140 } },
        ],
      },
      {
        id: 'spread:-3.5', type: 'spread', line: -3.5,
        options: [
          { id: 'away', line: -3.5, odds: { draftkings: -110, pinnacle: -110 } },
          { id: 'home', line: 3.5, odds: { draftkings: -110, pinnacle: -110 } },
        ],
      },
      {
        id: 'alternate-total', type: 'total', label: 'Alternate total 240.5', line: 240.5,
        options: [
          { id: 'over', line: 240.5, odds: { draftkings: -110 } },
          { id: 'under', line: 240.5, odds: { draftkings: -110 } },
        ],
      },
      {
        id: 'total:221.5', type: 'total', line: 221.5,
        options: [
          { id: 'over', line: 221.5, odds: { draftkings: -108 } },
          { id: 'under', line: 221.5, odds: { draftkings: -112 } },
        ],
      },
    ],
  };
  const books = [{ id: 'draftkings', name: 'DraftKings' }, { id: 'pinnacle', name: 'Pinnacle' }];
  const quotes = quotesFromGame(game, books);
  assert.deepEqual(quotes.spread.away.map(quote => quote.point), [-3.5, -3.5]);
  assert.deepEqual(quotes.total.over.map(quote => quote.point), [221.5]);
  assert.equal(analyzeMarket({ quotes }, 'spread').refPt, 3.5);
  assert.equal(analyzeMarket({ quotes }, 'total').refPt, 221.5);
});

test('ask does not grade a non-main or yes prop as a main line', async () => {
  const source = readFileSync(new URL('../dist/model/ask.js', import.meta.url), 'utf8');
  assert.equal(/alt:\s*0/.test(source), false);
  const game = {
    id: 'g', sport: 'nba', inPlay: false,
    startsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    away: { name: away }, home: { name: home },
    markets: [
      {
        id: 'prop:points:jokic:27.5', type: 'player-prop', stat: 'points', player: 'Nikola Jokic', line: 27.5, main: true,
        options: [
          { id: 'over', line: 27.5, odds: { draftkings: -110 } },
          { id: 'under', line: 27.5, odds: { draftkings: -110 } },
        ],
      },
      {
        id: 'prop:points:jokic:40.5', type: 'player-prop', stat: 'points', player: 'Nikola Jokic', line: 40.5,
        options: [
          { id: 'over', line: 40.5, odds: { draftkings: -180 } },
          { id: 'under', line: 40.5, odds: { draftkings: 150 } },
        ],
      },
      {
        id: 'prop:points:jokic:yes', type: 'player-prop', stat: 'points', player: 'Nikola Jokic', line: 20, yes: 1, alt: 1,
        options: [
          { id: 'over', line: 20, odds: { draftkings: -140 } },
          { id: 'under', line: 20, odds: { draftkings: 120 } },
        ],
      },
    ],
  };
  const books = [{ id: 'draftkings', name: 'DraftKings', kind: 'sportsbook' }];
  const alt = await answerModelQuestion('jokic over 40.5 points', { games: [game], books, loadPack: async () => null });
  const yes = await answerModelQuestion('jokic over 20 points', { games: [game], books, loadPack: async () => null });
  const main = await answerModelQuestion('jokic over 27.5 points', { games: [game], books, loadPack: async () => null });
  assert.match(alt.summary, /alt and milestone/i);
  assert.match(yes.summary, /alt and milestone/i);
  assert.doesNotMatch(main.summary, /alt and milestone/i);
  assert.equal(mapPropKind('Alternate rebounds').alt, 1);
  assert.equal(mapPropKind('Milestone points').kind, null);
  assert.equal(mapPropKind('Yes points').yes, 1);
  const flagged = decideProp({ alt: 1, yes: 1, sport: 'nba', kind: 'reb', overPrice: -110, underPrice: -110, line: 8.5 }, { paused: true });
  assert.equal(flagged.shadow, false);
  assert.equal(shadowProp({ yes: 1, sport: 'nba', kind: 'ast', overPrice: -110, underPrice: -110, line: 6.5 }).shadow, false);
});

test('backtests, forward tests, shadow, and retunes ignore alt, yes, and non-main rungs', () => {
  const main = Array.from({ length: 160 }, (_, index) => ({
    s: 'sb', res: index % 2 ? 'win' : 'loss', p: 0.62, pr: -110, g: index,
    b: 'props', ev: 'e', pid: 'j', k: 'pts', pt: 27.5,
  }));
  const noise = [
    ...Array.from({ length: 30 }, (_, index) => ({
      s: 'sb', alt: 1, res: 'win', p: 0.8, pr: -110, g: 1000 + index,
      b: 'props', ev: 'e', pid: 'j', k: 'pts', pt: 35.5,
    })),
    { s: 'sb', yes: 1, res: 'win', p: 0.9, pr: -150, g: 2000, b: 'props', ev: 'e', pid: 'j', k: 'pts', pt: 20 },
    ...Array.from({ length: 20 }, (_, index) => ({
      s: 'sb', res: 'win', p: 0.75, pr: -180, g: 3000 + index,
      b: 'props', ev: 'e', pid: 'j', k: 'pts', pt: 40.5,
    })),
  ];
  const kept = mainLineRows([...main, ...noise]);
  assert.equal(kept.length, 160);
  assert.equal(kept.every(row => row.pt === 27.5 && !row.alt && !row.yes), true);
  const withNoise = propsRetune([...main, ...noise], 0.6, { force: true, now: 10, lastAt: 0 });
  const clean = propsRetune(main, 0.6, { force: true, now: 10, lastAt: 0 });
  assert.equal(withNoise.signature, clean.signature);
  assert.equal(withNoise.thr, clean.thr);

  const games = mainLineRows([
    { ev: 'g', mk: 'spread', sd: 'away', pt: -7.5, pr: -160, res: 'win' },
    { ev: 'g', mk: 'spread', sd: 'home', pt: 7.5, pr: 140, res: 'loss' },
    { ev: 'g', mk: 'spread', sd: 'away', pt: -3.5, pr: -110, res: 'loss' },
    { ev: 'g', mk: 'spread', sd: 'home', pt: 3.5, pr: -110, res: 'win' },
    { ev: 'g', mk: 'total', sd: 'over', pt: 230.5, pr: -150, res: 'win' },
    { ev: 'g', mk: 'total', sd: 'under', pt: 230.5, pr: 130, res: 'loss' },
    { ev: 'g', mk: 'total', sd: 'over', pt: 220.5, pr: -110, res: 'loss' },
    { ev: 'g', mk: 'total', sd: 'under', pt: 220.5, pr: -110, res: 'win' },
    { ev: 'g', mk: 'ml', sd: 'home', pr: -150, res: 'win' },
    { ev: 'g', mk: 'spread', sd: 'home', pt: 3.5, pr: -110, res: 'win', alt: 1 },
  ]);
  assert.deepEqual(games.map(row => row.pt ?? row.mk).sort(), [-3.5, 3.5, 220.5, 220.5, 'ml'].sort());

  const forward = summarizeModelPlays([
    { ev: 'g', mk: 'spread', sd: 'home', pt: 3.5, odds: -110, result: 'Lost' },
    { ev: 'g', mk: 'spread', sd: 'away', pt: -3.5, odds: -110, result: 'Won' },
    { ev: 'g', mk: 'spread', sd: 'home', pt: 7.5, odds: -160, result: 'Won', alt: 1 },
    { ev: 'g', mk: 'ml', sd: 'home', odds: -150, result: 'Won' },
    { ev: 'g', mk: 'total', sd: 'over', pt: 230.5, odds: -150, result: 'Won' },
    { ev: 'g', mk: 'total', sd: 'over', pt: 220.5, odds: -110, result: 'Lost' },
  ]);
  assert.equal(forward.count, 4);
  assert.equal(forward.wins, 2);
  assert.equal(forward.losses, 2);
  const paper = summarizeUnits([
    { result: 'Won', odds: -110, alt: 1 },
    { result: 'Won', odds: -110 },
    { result: 'Lost', odds: -110, yes: 1 },
  ]);
  assert.equal(paper.loss, 0);
  assert.ok(paper.profit > 0);
  assert.equal(summarizeTickets([
    { status: 'won', decimal: 1.91, alt: 1 },
    { status: 'lost', decimal: 1.91 },
  ]).count, 1);
});

test('shadow tracking and prop backtests leave out alt and yes lines', async () => {
  const storage = {
    getItem(key) {
      if (key !== 'verdict.verdict-model.v226') return null;
      return JSON.stringify({
        shadow: [
          { ev: '1', pid: 'j', k: 'pts', pt: 27.5, pr: -110, res: 'win', p: 0.6, sd: 'over', b: 'props', s: 'sb' },
          { ev: '1', pid: 'j', k: 'pts', pt: 35.5, pr: -180, res: 'win', p: 0.7, sd: 'over', alt: 1, b: 'props', s: 'sb' },
          { ev: '1', pid: 'j', k: 'pts', pt: 20, pr: -150, res: 'win', p: 0.8, sd: 'over', yes: 1, b: 'props', s: 'sb' },
          { ev: '2', pid: 'a', k: 'reb', pt: 8.5, pr: -110, res: 'loss', p: 0.55, sd: 'over', b: 'props', s: 'sb' },
          { ev: '2', pid: 'a', k: 'reb', pt: 12.5, pr: -160, res: 'win', p: 0.66, sd: 'over', b: 'props', s: 'sb' },
        ],
      });
    },
    setItem() {},
  };
  const model = createModelLearning({ sport: 'props', storage, fetchResults: async () => [], clock: () => Date.now() });
  const snap = model.snapshot();
  assert.equal(snap.evaluations.length, 2);
  assert.equal(snap.learning.shadow.w, 1);
  assert.equal(snap.learning.shadow.l, 1);
  const backtest = await evaluatePlayerProp({ player: '2544', stat: 'points', line: 20.5, alt: 1, odds: -110 });
  assert.deepEqual(backtest.backtest, []);
  assert.deepEqual(backtest.picks, []);
});
