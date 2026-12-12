/** Full board pipeline: fair line → factors → gates → model picks → specialists. */

import { imp, dec, priceOk, pacificDayKey, HARD_FLOOR, chooseMainLine, pairBalance, BET_BOOKS, EXCHANGE_FEES, afterFees } from './odds.js';
import { analyzeMarket } from './fair.js';
import { buildFactors, sportOf, SPORT, injBurden } from './factors.js';
import { judgeSide, chooseSide, factorScore } from './verdict.js';
import { featVals, estimate } from './estimate.js';
import { evaluateAll, SUPER_PICKY } from './strict.js';
import { applyPriceFloor, applySharpGate, v212ApplyBoard, applyDailyPicks, sportHasPredictor } from './gates.js';
import { applySegmentMove } from './learn.js';
import { gameStrength, starsFromEdge, gamePlayable, playableText } from './strength.js';
import { preFeatures, marketFeatures, v213EvalGameSpecialist, v213CoordinateGame, v214Merge, teamAbbr, matchupStrength } from './specialists.js';

/**
 * Season stored on the specialist pack from specialists_v1.json.
 * loadPack uses this. Do not replace it with the NBA season here.
 */
export function specialistPackSeason(specialists) {
  return specialists?.nfl_static?.season || 2026;
}

/**
 * Season argument specialistPass passes to preFeatures.
 * Change SPECIALIST_SEASON_RULE in the same edit that changes this argument.
 */
export const SPECIALIST_SEASON_RULE = 'specialist_passes_nfl_season_v1';

export function specialistPreFeaturesSeason(pack) {
  return pack?.season || 2026;
}

function marketOffMain(market) {
  if (!market || market.alt || market.yes || market.milestone || market.main === false) return true;
  return /alternate|milestone|yes[-_ ]?only/i.test(`${market.id || ''} ${market.label || ''} ${market.key || ''}`);
}

function collapsePointMarket(quotes, mk) {
  const leftSide = mk === 'total' ? 'over' : 'home';
  const rightSide = mk === 'total' ? 'under' : 'away';
  const lefts = quotes[leftSide] || [];
  const rights = quotes[rightSide] || [];
  const pairs = [];
  const seen = new Set();
  for (const left of lefts) {
    const book = left.bk || left.book;
    if (left.point == null || !Number.isFinite(Number(left.point))) continue;
    const opposite = mk === 'spread' ? -Number(left.point) : Number(left.point);
    const right = rights.find(quote => (quote.bk || quote.book) === book && quote.point != null && Number(quote.point) === opposite);
    if (!right) continue;
    const key = `${book}|${left.point}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({
      line: Number(left.point), balance: pairBalance(left.price, right.price), book, left, right,
    });
  }
  if (!pairs.length) {
    if (!lefts.length && !rights.length) return quotes;
    return { ...quotes, [leftSide]: [], [rightSide]: [] };
  }
  const main = chooseMainLine(pairs);
  if (!main) return { ...quotes, [leftSide]: [], [rightSide]: [] };
  return {
    ...quotes,
    [leftSide]: main.pairs.map(pair => pair.left),
    [rightSide]: main.pairs.map(pair => pair.right),
  };
}

export function quotesFromGame(game, books = []) {
  const quotes = { ml: {}, spread: {}, total: {} };
  const names = new Map(books.map(book => [book.id, book.name]));
  for (const market of game.markets || []) {
    if (marketOffMain(market)) continue;
    const mk = market.type === 'moneyline' ? 'ml' : market.type;
    if (!quotes[mk]) continue;
    for (const option of market.options || []) {
      const side = option.id;
      if (!['home', 'away', 'draw', 'over', 'under'].includes(side)) continue;
      for (const [bk, price] of Object.entries(option.odds || {})) {
        // Exchange prices are kept for betting; analyzeMarket leaves them out of the fair line.
        if (!priceOk(price)) continue;
        const bookName = names.get(bk) || bk;
        (quotes[mk][side] ||= []).push({
          bk, book: bookName, price: +price,
          point: option.line ?? market.line ?? null,
          openPrice: option.open?.[bk] ?? null,
          openPoint: option.openPoint ?? null,
          openIsFirstSeen: Boolean(option.openIsFirstSeen),
        });
      }
    }
  }
  quotes.spread = collapsePointMarket(quotes.spread, 'spread');
  quotes.total = collapsePointMarket(quotes.total, 'total');
  return quotes;
}

function betBookRank(q) {
  return BET_BOOKS.indexOf(String(q.bk || '').toLowerCase());
}

/** Best price for this side at the owner's books, after exchange fees. `posted` keeps the listed price. */
export function bestBetPrice(quotes, mk, side, point) {
  const list = (quotes?.[mk]?.[side] || []).filter(q => betBookRank(q) >= 0 && (point == null || q.point == null
    || +q.point === +point || (mk === 'spread' && side === 'away' && +q.point === -point)))
    .map(q => EXCHANGE_FEES[q.bk] ? { ...q, posted: q.price, price: afterFees(q.bk, q.price), book: `${q.book} after fees` } : q);
  return list.sort((a, b) => dec(b.price) - dec(a.price) || betBookRank(a) - betBookRank(b))[0] || null;
}

function decorate(g, mk, A, sd, base, settings) {
  const sport = sportOf(g.league || g.sport);
  const dk = bestBetPrice(g.quotes, mk, sd.side, sd.point ?? A.refPt);
  const price = dk ? +dk.price : null;
  const F = base.F || [];
  const pure = F.filter(row => row.key !== 'price');
  const X = featVals(g, sd.side);
  const pred = g.fx?.pred;
  const play = {
    id: `${g.id}|${mk}|${sd.side}`,
    ev: String(g.id),
    g: g.id,
    sport: g.sport || sport,
    league: g.league || g.sport,
    mk, side: sd.side,
    t: Date.parse(g.startsAt),
    price,
    bk: dk?.bk ?? null,
    book: dk?.book ?? null,
    nv: sd.nv,
    truth: A.truth,
    edge: sd.edge,
    impDelta: sd.impDelta,
    ptAdv: sd.ptAdv,
    adverse: sd.adverse,
    heavy: sd.heavy,
    point: sd.point ?? A.refPt,
    F, score: base.score, pos: base.pos, strong: base.strong,
    posNoPrice: pure.filter(row => row.pts >= 0.5).length,
    strongAgainst: F.some(row => row.pts <= -0.75),
    conf: base.conf?.v ?? 0,
    modelEdge: base.modelEdge,
    base: base.verdict,
    verdict: base.verdict,
    reason: base.reason,
    started: Boolean(g.started || g.inPlay),
    X,
    game: g,
    fxLoaded: Boolean(g.fx?.loaded),
    hasPredictor: Boolean(SPORT[sport]?.pred),
    pred: pred?.[sd.side] ?? null,
    mlNv: g.mlNv?.[sd.side] ?? null,
    predWinner: pred ? (pred.home >= pred.away ? 'home' : 'away') : null,
    cost: price != null ? imp(price) : null,
    decimal: price != null ? dec(price) : null,
    home: g.home, away: g.away,
    live: !g.started,
    injuryMissing: Boolean(g.fx?.loaded && SPORT[sport]?.inj && !g.fx?.inj),
    keyGtd: (g.fx?.inj?.[sd.side] || []).some(row => row.key && row.gtd),
    starterUnconfirmed: Boolean(SPORT[sport]?.goalie || SPORT[sport]?.pitcher) && g.fx?.loaded && !g.fx?.probableConfirmed,
    noDk: !dk,
  };
  if (!dk && play.verdict !== 'avoid' && play.verdict !== 'started') {
    play.verdict = 'watch';
    play.reason = "None of your books offer this line";
  }
  const est = estimate(play, { cal: settings.cal });
  play.est = est.final;
  play.evNum = est.ev;
  return play;
}

function withPoint(game, mk, side, point) {
  if (point == null || !Number.isFinite(+point) || !game?.quotes?.[mk]) return game;
  const target = +point;
  const book = {};
  for (const [key, quotes] of Object.entries(game.quotes[mk])) {
    book[key] = (quotes || []).filter(quote => {
      if (quote.point == null) return false;
      if (mk === 'total') return +quote.point === target;
      if (key === side) return +quote.point === target;
      return +quote.point === -target;
    });
  }
  return { ...game, quotes: { ...game.quotes, [mk]: book } };
}

/** Grade one posted side on its own, including a spread or total that is not the slate's top pick. */
export function gradeSelection(game, mk, side, point, ctx = {}) {
  const scoped = withPoint(game, mk, side, point);
  const analyzed = {};
  for (const key of ['ml', 'spread', 'total']) {
    const row = analyzeMarket(scoped, key);
    if (row) analyzed[key] = row;
  }
  if (analyzed.ml) {
    scoped.mlNv = Object.fromEntries(Object.entries(analyzed.ml.sides).map(([name, sd]) => [name, sd.nv]));
  }
  const A = analyzed[mk];
  const sd = A?.sides?.[side];
  if (!sd) return null;
  const built = buildFactors(scoped, mk, A, sd, analyzed.ml);
  const judged = judgeSide(scoped, mk, sd, built);
  let play = decorate(scoped, mk, A, sd, { ...built, ...judged }, ctx);
  const learn = ctx.learn || {};
  play = applyPriceFloor(play, learn.band);
  play = evaluateAll([play], { ...SUPER_PICKY, ...(ctx.settings || {}) }, learn)[0];
  play = applySharpGate([play])[0];
  if (play.price != null && play.price < HARD_FLOOR && play.verdict === 'good') {
    play = { ...play, verdict: 'watch', reason: '−150 floor' };
  }
  const done = finish(play);
  const sportKey = sportOf(game.league || game.sport);
  const elo = matchupStrength(ctx.specialists?.states?.[sportKey], sportKey, game);
  const modelChances = Number.isFinite(done.est) ? { [done.side]: done.est } : null;
  return { ...done, ...(elo ? { elo } : {}), ...(modelChances ? { modelChances: { ...(done.modelChances || {}), ...modelChances } } : {}) };
}

export function evaluateGame(g, ctx = {}) {
  const markets = ['ml', 'spread', 'total'];
  const analyzed = {};
  for (const mk of markets) {
    const A = analyzeMarket(g, mk);
    if (A) analyzed[mk] = A;
  }
  if (analyzed.ml) g.mlNv = Object.fromEntries(Object.entries(analyzed.ml.sides).map(([side, sd]) => [side, sd.nv]));
  const chosen = [];
  for (const mk of markets) {
    const A = analyzed[mk];
    if (!A) continue;
    const sides = Object.values(A.sides).map(sd => {
      const built = buildFactors(g, mk, A, sd, analyzed.ml);
      const judged = judgeSide(g, mk, sd, built);
      return decorate(g, mk, A, sd, { ...built, ...judged }, ctx);
    });
    const modelChances = {};
    for (const row of sides) if (Number.isFinite(row.est)) modelChances[row.side] = row.est;
    for (const row of sides) row.modelChances = { ...modelChances };
    if (ctx.allSides) chosen.push(...sides);
    else {
      const pick = chooseSide(sides);
      if (pick) chosen.push(pick);
    }
  }
  return chosen;
}

export function evaluateSlate(games, ctx = {}) {
  const settings = { ...SUPER_PICKY, ...(ctx.settings || {}) };
  const learn = ctx.learn || {};
  let plays = games.flatMap(game => evaluateGame(game, { cal: learn.cal, allSides: true }));
  plays = plays.map(play => applyPriceFloor(play, learn.band));
  plays = evaluateAll(plays, settings, learn);
  plays = applySharpGate(plays);
  plays = plays.map(play => {
    const seg = learn.moves?.[segmentOf(play)];
    return applySegmentMove({ ...play, valueEdge: (play.est ?? 0) - (play.cost ?? 1), onlyInGame: true }, seg);
  });
  plays = plays.map(play => applyPriceFloor(play, learn.band));
  plays = v212ApplyBoard(plays, ctx.now);
  const coordByGame = specialistPass(plays, games, ctx);
  plays = v214Merge(plays, coordByGame, ctx.now);
  plays = plays.map(play => {
    if (play.price != null && play.price < HARD_FLOOR && play.verdict === 'good') {
      return { ...play, verdict: 'watch', reason: '−150 floor' };
    }
    return play;
  });
  plays = applyDailyPicks(plays, ctx.now);
  return plays.map(finish);
}

function segmentOf(play) {
  return `games|mk|${play.mk}`;
}

function specialistPass(plays, games, ctx) {
  const out = new Map();
  const pack = ctx.specialists;
  if (!pack?.models || !pack.states) return out;
  const byId = new Map(games.map(game => [String(game.id), game]));
  const gameIds = [...new Set(plays.map(play => play.ev))];
  for (const id of gameIds) {
    const game = byId.get(id);
    if (!game) continue;
    const sport = sportOf(game.league || game.sport);
    const st = pack.states[sport];
    const models = Object.values(pack.models).filter(model => model.sport === sport);
    if (!st) continue;
    const elo = matchupStrength(st, sport, game);
    if (elo) {
      for (const play of plays) if (String(play.ev) === String(id)) play.elo = elo;
    }
    if (!models.length) continue;
    const home = teamAbbr(sport, game.home);
    const away = teamAbbr(sport, game.away);
    if (!home || !away) continue;
    const day = Math.floor(Date.parse(game.startsAt) / 86400000);
    const base = preFeatures(st, { h: home, a: away, day, season: specialistPreFeaturesSeason(pack), neutral: game.neutral ? 1 : 0 });
    if (sport === 'nfl' && pack.nfl) {
      base.dome = pack.nfl.dome?.[home] || 0;
      base.div = pack.nfl.div?.[home] && pack.nfl.div[home] === pack.nfl.div?.[away] ? 1 : 0;
    }
    const specs = {};
    for (const model of models) {
      const mk = model.market;
      const homeSide = mk === 'total' ? 'over' : 'home';
      const awaySide = mk === 'total' ? 'under' : 'away';
      const a = plays.find(play => play.ev === id && play.mk === mk && play.side === homeSide);
      const b = plays.find(play => play.ev === id && play.mk === mk && play.side === awaySide);
      const pa = a?.price;
      const pb = b?.price;
      if (pa == null || pb == null) continue;
      const line = mk === 'ml' ? 0 : (a?.point ?? 0);
      const nv = a?.nv ?? 0.5;
      const feat = marketFeatures(model, base, { line, nv });
      const suspended = Boolean(ctx.suspended?.[model.specialist]);
      const row = v213EvalGameSpecialist(model, feat, pa, pb, line, { suspended });
      if (row) specs[mk] = row;
    }
    const coord = v213CoordinateGame(specs);
    coord.suspended = Boolean(ctx.suspended?.coord);
    if (coord.suspended) coord.pick = null;
    out.set(id, coord);
  }
  return out;
}

function playEdge(play) {
  if (play.ms === 'model') return play.modelEdge ?? play.edge ?? 0;
  if (play.edgeSharp != null) return play.edgeSharp;
  if (play.est != null && play.cost != null) return play.est - play.cost;
  return play.edge ?? 0;
}

function finish(play) {
  const edge = playEdge(play);
  const str = gameStrength({ ...play, edge });
  const am = play.nv != null ? gamePlayable(play.nv) : null;
  return {
    ...play,
    str,
    edge: play.edge ?? edge,
    stars: starsFromEdge(edge),
    playable: am,
    playableText: playableText(am),
    fairPct: play.nv,
    game: undefined,
  };
}

export function noModelSports(sport) {
  return sport === 'mma' || sport === 'tennis' || !sportOf(sport);
}

export { injBurden, factorScore, sportHasPredictor, pacificDayKey };
