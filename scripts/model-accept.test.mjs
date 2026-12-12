import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { imp, noVig, probToAm, playable, units, isPredictionBook, afterFees } from '../dist/model/odds.js';
import { analyzeMarket } from '../dist/model/fair.js';
import { applyPriceFloor, applySharpGate, v212ApplyBoard, v212EvalModelPlay, applyDailyPicks } from '../dist/model/gates.js';
import { onePickPerGame, evaluateAll } from '../dist/model/strict.js';
import { v213CoordinateGame } from '../dist/model/specialists.js';
import { decideProp, rejectPropQuote, anomalyCheck } from '../dist/model/props.js';
import { applyLock, boardPickAtLock, cooled, podUpdate } from '../dist/model/locks.js';
import { segmentDecision, propsRetune, v131Step, trackShouldSuspend, mainRows, onePerBet } from '../dist/model/learn.js';
import { quotesFromGame, bestBetPrice } from '../dist/model/pipeline.js';
import { starsFromEdge } from '../dist/model/strength.js';
import { chooseResearchCard, createModelLearning } from '../dist/model/store.js';

test('odds primitives match the v226 reference values', () => {
  assert.ok(Math.abs(imp(-110) - 0.5238095) < 1e-4);
  const fair = noVig([-110, -110]);
  assert.ok(Math.abs(fair[0] - 0.5) < 1e-9 && Math.abs(fair[1] - 0.5) < 1e-9);
  assert.equal(Math.round(probToAm(0.6)), -150);
  assert.equal(playable(0.60, 0.025), -135);
  assert.equal(playable(0.75, 0.025), -150);
  assert.ok(Math.abs(units('win', -150) - 2 / 3) < 1e-4);
});

test('analyzeMarket prefers Pinnacle, then consensus, then a single book', () => {
  const pinnacle = analyzeMarket({ quotes: { ml: {
    home: [{ bk: 'pinnacle', book: 'Pinnacle', price: -120 }, { bk: 'draftkings', book: 'DraftKings', price: -115 }],
    away: [{ bk: 'pinnacle', book: 'Pinnacle', price: 100 }, { bk: 'draftkings', book: 'DraftKings', price: -105 }],
  } } }, 'ml');
  assert.equal(pinnacle.truth, 'Pinnacle');

  const consensus = analyzeMarket({ quotes: { ml: {
    home: [{ bk: 'draftkings', book: 'DraftKings', price: -110 }, { bk: 'fanduel', book: 'FanDuel', price: -108 }],
    away: [{ bk: 'draftkings', book: 'DraftKings', price: -110 }, { bk: 'fanduel', book: 'FanDuel', price: -112 }],
  } } }, 'ml');
  assert.equal(consensus.truth, 'consensus');
  assert.ok(consensus.sides.home.edge != null);

  const single = analyzeMarket({ quotes: { ml: {
    home: [{ bk: 'draftkings', book: 'DraftKings', price: -110 }],
    away: [{ bk: 'draftkings', book: 'DraftKings', price: -110 }],
  } } }, 'ml');
  assert.equal(single.truth, 'single');
  assert.equal(single.sides.home.edge, null);
});

test('the -150 floor and +250 dog cap block prices that are too short or too long', () => {
  const floored = applyPriceFloor({ verdict: 'good', price: -260, started: false });
  assert.equal(floored.verdict, 'watch');
  assert.match(floored.reason, /−150 floor/);
  const dog = v212EvalModelPlay({
    price: 260, started: false, mk: 'ml', side: 'home', sport: 'nba', nv: 0.42, fxLoaded: true,
    conf: 90, F: [{ key: 'stats', pts: 1 }, { key: 'form', pts: 1 }, { key: 'rest', pts: 1 }, { key: 'model', pts: 1 }],
    pred: 0.48,
  });
  assert.equal(dog.ok, false);
  assert.ok(dog.fails.includes('dog'));
});

test('sharp edge needs 2.5 points and a single book does not use that rule', () => {
  const price = -110;
  const cost = imp(price);
  const short = applySharpGate([{ verdict: 'good', truth: 'consensus', nv: cost + 0.024, price, base: 'good', started: false }])[0];
  const clear = applySharpGate([{ verdict: 'good', truth: 'consensus', nv: cost + 0.025, price, base: 'good', started: false }])[0];
  const single = applySharpGate([{ verdict: 'good', truth: 'single', nv: cost, price, base: 'good', started: false }])[0];
  assert.equal(short.verdict, 'watch');
  assert.equal(clear.verdict, 'good');
  assert.equal(clear.ms, 'sharp');
  assert.equal(single.verdict, 'good');
  assert.equal(single.sharpSkip, true);
});

test('only the higher estimate stays a pick in the same game', () => {
  const plays = onePickPerGame([
    { id: 'a', ev: 'g', verdict: 'good', est: 0.61, score: 3, conf: 80 },
    { id: 'b', ev: 'g', verdict: 'good', est: 0.57, score: 4, conf: 90 },
  ]);
  assert.equal(plays.find(play => play.id === 'a').verdict, 'good');
  assert.equal(plays.find(play => play.id === 'b').verdict, 'watch');
  assert.match(plays.find(play => play.id === 'b').reason, /another Picks play/i);
});

test('nine model candidates leave one behind the daily cap', () => {
  const plays = Array.from({ length: 9 }, (_, index) => ({
    id: `p${index}`, ev: `g${index}`, verdict: 'watch', base: 'watch', started: false, pulled: false,
    mk: 'spread', side: 'home', sport: 'nba', league: 'nba', price: -110, nv: 0.62, truth: 'consensus',
    fxLoaded: true, conf: 80, t: Date.parse('2026-12-02T20:00:00Z'),
    F: [{ key: 'stats', pts: 1.2 }, { key: 'form', pts: 1 }, { key: 'rest', pts: 1 }],
  }));
  const out = v212ApplyBoard(plays, Date.parse('2026-12-02T18:00:00Z'));
  const bets = out.filter(play => play.verdict === 'good');
  const tracked = out.filter(play => play.reason === 'Model-only pick: tracked, not a Bet');
  const capped = out.filter(play => play.reason === 'Daily cap of 8 model game picks reached');
  assert.equal(bets.length, 0);
  assert.equal(tracked.length, 8);
  assert.equal(capped.length, 1);
});

test('a moneyline dog and a spread favorite block each other', () => {
  const coord = v213CoordinateGame({
    ml: { bet: true, side: 'away', price: 180, e: 0.08, market: 'ml' },
    spread: { bet: true, side: 'home', price: -110, e: 0.04, market: 'spread' },
  });
  assert.equal(coord.blocked, true);
  assert.equal(coord.ml.bet, false);
  assert.equal(coord.spread.bet, false);
  assert.equal(coord.pick, null);
});

test('prop guards reject NBA points, alt lines, and corrupt rebound milestones', () => {
  const early = Date.parse('2026-11-01T00:00:00Z');
  const feat = { n: 12, l10n: 8, minL5: 36, l10hit: 0.7, l5avg: 28, l5sd: 3, line: 22, minDeltaPct: 0.02, rest: 3 };
  const points = decideProp({ sport: 'nba', kind: 'pts', overPrice: -110, underPrice: -110, feat, line: 22, lineOpen: 22 }, { paused: false, now: early });
  assert.notEqual(points.verdict, 'good');
  assert.match(points.reason, /points/i);
  const alt = decideProp({ alt: 1, sport: 'nba', kind: 'reb', overPrice: -110, underPrice: -110, feat, line: 8.5, lineOpen: 8.5 }, { paused: false, now: early });
  assert.equal(alt.verdict, 'none');
  assert.match(rejectPropQuote({ kind: 'reb', side: 'over', line: 3.5, price: 110 }), /rebound/i);
  const paused = decideProp({ sport: 'nba', kind: 'ast', overPrice: -150, underPrice: 130, feat: { ...feat, l10hit: 0.9, l5avg: 12, line: 6 }, line: 6, lineOpen: 6, bestPrice: 140 }, { paused: true, now: early });
  if (paused.shadow) assert.equal(paused.verdict, 'watch');
});

test('a lock that is no longer a bet is cooled and stays out of results', () => {
  const row = applyLock({ v: 'good', pr: -120 }, { mins: 28, price: -125, call: 'watch', at: 10 });
  assert.equal(row.sv, 'watch');
  assert.equal(row.lpr, -125);
  assert.equal(boardPickAtLock(row), false);
  assert.equal(cooled(row), true);
});

test('POD needs 20 continuous minutes inside the naming window', () => {
  const start = Date.parse('2026-12-02T18:00:00Z');
  let history = {};
  let named = new Set();
  for (const minutes of [0, 4, 8, 12, 16, 20]) {
    const step = podUpdate(history, [{ id: 'pod', ok: true, mins: 40, score: 0.7, board: 'G' }], { now: start + minutes * 60000, cap: 4, bar: 0.58 });
    history = step.history;
    named = step.named;
  }
  assert.equal(named.has('pod'), true);
  const early = podUpdate({}, [{ id: 'soon', ok: true, mins: 40, score: 0.7, board: 'G' }], { now: start, cap: 4, bar: 0.58 });
  assert.equal(early.named.has('soon'), false);
});

test('learners reject thin samples, identical retunes, and anomalous segments', () => {
  assert.equal(v131Step(0.58, 0.59, { n: 10, profit: 1, stake: 10, altProfit: 5, altStake: 10 }).moved, false);
  assert.equal(v131Step(0.58, 0.59, { n: 40, profit: 0, stake: 100, altProfit: 400, altStake: 100 }).moved, true);
  const same = propsRetune([], 0.6, { signature: '10|4|5', prevSignature: '10|4|5', now: 10, lastAt: 0 });
  assert.equal(same.skipped, true);
  const hot = segmentDecision({
    kind: 'reb',
    good: { n: 12, shr: 0.01 },
    watch: { n: 90, roi: 0.4, shr: 0.1, hit: 0.8 },
  }, { activeDays: 12 });
  assert.equal(hot.move, 'blocked');
  assert.equal(anomalyCheck({ n: 15, roi: 0.36, hit: 0.6 }), true);
});

test('a track at -10 units suspends and main results drop model siblings', () => {
  assert.equal(trackShouldSuspend({ u: -10, weeks: [] }), 'units');
  assert.equal(trackShouldSuspend({ u: -9.9, weeks: [] }), '');
  const rows = [
    { ev: '1', mk: 'ml', sd: 'home', ms: 'sharp', v: 'good' },
    { ev: '1', mk: 'ml', sd: 'away', ms: 'model', v: 'good' },
    { ev: '1', mk: 'ml', sd: 'away', v: 'good' },
    { ev: '2', mk: 'ml', sd: 'home', ms: 'coord', v: 'good' },
  ];
  const main = mainRows(rows);
  assert.deepEqual(main.map(row => row.ms), ['sharp']);
  const once = onePerBet([
    { b: 'games', ev: '1', mk: 'ml', sd: 'home', v: 'watch', at: 2 },
    { b: 'games', ev: '1', mk: 'ml', sd: 'home', v: 'good', at: 3 },
    { b: 'games', ev: '1', mk: 'ml', sd: 'home', v: 'watch', at: 1 },
  ]);
  assert.equal(once.length, 1);
  assert.equal(once[0].v, 'good');
});

test('exchange prices can be bet but never set the fair line', () => {
  assert.equal(isPredictionBook('polymarket'), true);
  assert.equal(isPredictionBook('kalshi'), true);
  assert.equal(isPredictionBook('novig'), true);
  const game = { markets: [{ type: 'moneyline', options: [
    { id: 'home', odds: { pinnacle: -120, polymarket: -200, kalshi: -130 } },
    { id: 'away', odds: { pinnacle: 100, polymarket: 300 } },
  ] }] };
  const quotes = quotesFromGame(game, [{ id: 'pinnacle', name: 'Pinnacle' }, { id: 'polymarket', name: 'Polymarket' }]);
  assert.deepEqual(quotes.ml.home.map(quote => quote.bk), ['pinnacle', 'polymarket', 'kalshi']);
  const fair = analyzeMarket({ quotes }, 'ml');
  assert.equal(fair.truth, 'Pinnacle');
  assert.ok(Math.abs(fair.sides.home.nv - imp(-120) / (imp(-120) + imp(100))) < 1e-9);
  const source = ['odds.js', 'fair.js', 'pipeline.js', 'props.js', 'store.js'].map(name => readFileSync(new URL(`../dist/model/${name}`, import.meta.url), 'utf8')).join('\n');
  assert.equal(/api[_-]?key\s*[:=]\s*['"][A-Za-z0-9]{12,}/i.test(source), false);
});

function memoryStore() {
  const data = new Map();
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
  };
}

function slateGame(id, awayPrice, homePrice) {
  return {
    id, sport: 'nba', league: 'NBA', inPlay: false,
    startsAt: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
    away: { name: `Away ${id}`, code: 'AWY' },
    home: { name: `Home ${id}`, code: 'HME' },
    markets: [{
      id: 'moneyline:2', type: 'moneyline', label: 'Moneyline',
      options: [
        { id: 'away', label: `Away ${id}`, odds: { draftkings: awayPrice, bovada: awayPrice, pinnacle: awayPrice } },
        { id: 'home', label: `Home ${id}`, odds: { draftkings: homePrice, bovada: homePrice, pinnacle: homePrice } },
      ],
    }],
  };
}

const slateBooks = [
  { id: 'draftkings', name: 'DraftKings', kind: 'sportsbook' },
  { id: 'bovada', name: 'Bovada', kind: 'sportsbook' },
  { id: 'pinnacle', name: 'Pinnacle', kind: 'sportsbook' },
];

test('star strength follows the fair-line gap: 5 at 4%+, 4 from 1.8%, 3 for a lean', () => {
  assert.equal(starsFromEdge(0.04), 5);
  assert.equal(starsFromEdge(0.041), 5);
  assert.equal(starsFromEdge(0.035), 4);
  assert.equal(starsFromEdge(0.018), 4);
  assert.equal(starsFromEdge(0.017), 3);
  assert.equal(starsFromEdge(-0.004), 3);
  assert.equal(starsFromEdge(null), 3);
});

test('research shows qualified bets before a lean, and a fallback skips longshot flyers', () => {
  const game = slateGame('g', 448, -145);
  const longshot = { gameId: 'g', mk: 'ml', side: 'away', verdict: 'watch', stars: 4, expectedReturn: 0.12, edge: 0.12, probability: 0.28, odds: 448, reason: 'Longshot' };
  const lock = { gameId: 'g', mk: 'ml', side: 'home', verdict: 'pass', stars: 1, expectedReturn: -0.004, edge: -0.004, probability: 0.66, odds: -145, reason: 'Best available lock' };
  const short = { gameId: 'g', mk: 'ml', side: 'home', verdict: 'watch', stars: 5, expectedReturn: 0.02, edge: 0.02, probability: 0.8, odds: -320, reason: '−150 floor' };
  const lean = chooseResearchCard([longshot, lock, short], [game], slateBooks);
  assert.equal(lean.lean, true);
  assert.equal(lean.badge, 'Best available lock');
  assert.equal(lean.related.length, 1);
  assert.equal(lean.related[0].option.id, 'home');
  assert.equal(lean.related[0].best.book.name, 'DraftKings');
  assert.equal(lean.related[0].best.odds, -145);
  assert.equal(lean.related[0].stars, 3);
  assert.match(lean.note, /didn't clear the model's strict top-tier bar/);
  assert.match(lean.note, /best available lock of the day/);
  assert.equal(longshot.verdict, 'watch');
  assert.equal(lock.verdict, 'pass');

  const bet = { gameId: 'g', mk: 'ml', side: 'away', verdict: 'good', stars: 3, expectedReturn: 0.045, edge: 0.045, probability: 0.42, odds: 140, reason: 'Cleared the fair line' };
  const qualified = chooseResearchCard([lock, bet], [slateGame('g', 140, -180)], slateBooks);
  assert.equal(qualified.lean, false);
  assert.equal(qualified.badge, '');
  assert.equal(qualified.related[0].option.id, 'away');
  assert.equal(qualified.related[0].stars, 5);
  assert.equal(qualified.related[0].slateBadge, undefined);
  assert.equal(bet.verdict, 'good');

  const onlyPass = chooseResearchCard([
    { gameId: 'g', mk: 'ml', side: 'home', verdict: 'pass', stars: 1, expectedReturn: -0.02, probability: 0.51, odds: -145 },
  ], [game], slateBooks);
  assert.equal(onlyPass.badge, 'Best available lock');
  assert.equal(onlyPass.lean, true);
  assert.equal(onlyPass.related.length, 1);
  assert.equal(onlyPass.related[0].modelProbability, 0.51);
  assert.equal(onlyPass.related[0].stars, 3);
  assert.equal(chooseResearchCard([lock], [slateGame('g', 448, -160)], slateBooks).related.length, 0);
});

test('a slate with no strict bet still returns a research card and does not rewrite grades', async () => {
  const games = [slateGame('thin', -400, -400)];
  const model = createModelLearning({
    sport: 'nba', fetchResults: async () => [], clock: () => Date.now(), storage: memoryStore(),
  });
  const answer = await model.dailyPlay({ games, books: slateBooks });
  assert.ok(answer.related?.length >= 1);
  assert.equal(answer.related[0].best.book.name, 'Bovada');
  assert.doesNotMatch(`${answer.title} ${answer.summary}`, /cleared the DraftKings price/);
  const snap = model.snapshot();
  const slate = snap.evaluations.filter(play => play.gameId === 'thin');
  assert.ok(slate.length > 0);
  const goods = slate.filter(play => play.verdict === 'good' || play.verdict === 'qualified');
  if (goods.length) {
    assert.equal(answer.lean, false);
  } else {
    assert.equal(answer.lean, true);
    assert.equal(answer.badge, 'Best available lock');
    assert.match(answer.note, /didn't clear the model's strict top-tier bar/);
    assert.ok(answer.related[0].best.odds <= 200);
    assert.ok(slate.every(play => play.verdict !== 'good'));
  }
  const verdicts = snap.evaluations.map(play => [play.id, play.verdict]);
  assert.deepEqual(model.snapshot().evaluations.map(play => [play.id, play.verdict]), verdicts);
});

test('strict mode bets a clean underdog with no predictor agreement, and blocks steam and missing injuries', () => {
  const base = {
    id: 'g|ml|away', ev: 'g', sport: 'nba', league: 'nba', mk: 'ml', side: 'away', price: 130, nv: 0.47,
    cost: imp(130), decimal: 2.3, hasPredictor: true, pred: 0.4, predWinner: 'home', posNoPrice: 0, conf: 10, live: true, X: {},
  };
  const [clean] = evaluateAll([base]);
  assert.equal(clean.verdict, 'good');
  assert.equal(clean.est, 0.47);
  assert.deepEqual(evaluateAll([{ ...base, adverse: true }])[0].fails, ['steam']);
  assert.equal(evaluateAll([{ ...base, injuryMissing: true }])[0].fails.includes('injury report'), true);
  assert.deepEqual(evaluateAll([{ ...base, price: null }])[0].fails, ['price']);
  assert.equal(applySharpGate([clean])[0].ms, 'sharp');
});

test('a pick takes the best price at the owner\'s books after exchange fees, never another book', () => {
  // Kalshi +110 is 47.6¢; the 0.07 fee adds 1.75¢, so it pays like +102. Bovada +105 is better.
  assert.equal(afterFees('kalshi', 110), 102);
  assert.equal(afterFees('bovada', 110), 110);
  const quotes = { ml: { home: [
    { bk: 'draftkings', book: 'DraftKings', price: 130 },
    { bk: 'kalshi', book: 'Kalshi', price: 110 },
    { bk: 'bovada', book: 'Bovada', price: 105 },
  ], away: [
    { bk: 'novig', book: 'Novig', price: -100 },
    { bk: 'bovada', book: 'Bovada', price: -115 },
  ] } };
  assert.equal(bestBetPrice(quotes, 'ml', 'home').bk, 'bovada');
  const away = bestBetPrice(quotes, 'ml', 'away');
  assert.deepEqual([away.bk, away.posted, away.price, away.book], ['novig', -100, afterFees('novig', -100), 'Novig after fees']);
  assert.equal(bestBetPrice({ ml: { home: [{ bk: 'draftkings', price: 140 }] } }, 'ml', 'home'), null);
});

test('daily picks: 1-point edges fill up to 5 a day after real Bets, one per game, never with a safety flag', () => {
  const t = Date.parse('2026-12-02T23:00:00Z');
  const side = (ev, edge, extra = {}) => ({ id: `${ev}|ml|home`, ev, mk: 'ml', side: 'home', t, price: 110, nv: imp(110) + edge, truth: 'Pinnacle', verdict: 'watch', ...extra });
  const out = applyDailyPicks([
    side('bet', 0.03, { verdict: 'good', ms: 'sharp' }),
    side('a', 0.020), { ...side('a', 0.015), id: 'a|spread|home', mk: 'spread' },
    side('b', 0.019), side('c', 0.018), side('d', 0.017), side('e', 0.016),
    side('small', 0.009), side('flag', 0.05, { injuryMissing: true }), side('long', 0.05, { price: 300, nv: imp(300) + 0.05 }),
  ], t);
  const picks = out.filter(play => play.verdict === 'good').map(play => play.id);
  assert.deepEqual(picks, ['bet|ml|home', 'a|ml|home', 'b|ml|home', 'c|ml|home', 'd|ml|home']);
  assert.equal(out.find(play => play.ev === 'e').reason, 'Daily limit of 5 picks reached');
  assert.match(out.find(play => play.ev === 'a' && play.mk === 'ml').reason, /beats the fair chance by 2\.0%/);
});
