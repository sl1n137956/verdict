/** Consensus no-vig fair line. Pinnacle overrides when it prices every side. */

import { imp, noVig, priceOk, sharpWeight, isPinnacle, isPredictionBook } from './odds.js';

export const SIDES = {
  ml: ['home', 'away', 'draw'],
  spread: ['home', 'away'],
  total: ['over', 'under'],
};

const ADV_PCT = 3;
const ADV_PTS = 0.5;
const HEAVY_PCT = 7;
const HEAVY_PTS = 1.5;
const WATCH_MOVE_PCT = 5;
const WATCH_MOVE_PTS = -1.5;

function mode(values) {
  const counts = new Map();
  for (const value of values) {
    const key = String(value);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let best = null;
  let n = 0;
  for (const [key, count] of counts) {
    if (count > n) {
      best = Number(key);
      n = count;
    }
  }
  return best;
}

function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * @param {object} g game with quotes[mk][side] = [{bk, book, price, point, openPrice, openPoint, openIsFirstSeen}]
 * @param {'ml'|'spread'|'total'} mk
 */
export function analyzeMarket(g, mk) {
  const book = g?.quotes?.[mk] || {};
  const catalog = SIDES[mk];
  const present = catalog.filter(side => (book[side] || []).some(q => priceOk(q.price) && !isPredictionBook(q.bk || q.book)));
  if (mk === 'ml') {
    if (!present.includes('home') || !present.includes('away')) return null;
  } else if (present.length < 2) return null;
  const sides = mk === 'ml' ? present : catalog.filter(side => present.includes(side));

  let refPt = null;
  if (mk === 'spread') {
    refPt = mode((book.home || []).filter(q => priceOk(q.price) && q.point != null).map(q => +q.point));
    if (refPt == null) return null;
  } else if (mk === 'total') {
    const pts = [];
    for (const side of ['over', 'under']) {
      for (const q of book[side] || []) if (priceOk(q.price) && q.point != null) pts.push(+q.point);
    }
    refPt = mode(pts);
    if (refPt == null) return null;
  }

  const onPoint = (side, q) => {
    if (!priceOk(q.price) || isPredictionBook(q.bk || q.book)) return false;
    if (refPt == null) return true;
    if (mk === 'total') return +q.point === refPt;
    if (side === 'home') return +q.point === refPt;
    if (side === 'away') return +q.point === -refPt;
    return false;
  };

  const byBook = new Map();
  for (const side of sides) {
    for (const q of book[side] || []) {
      if (!onPoint(side, q)) continue;
      const id = String(q.bk || q.book || '');
      if (!id) continue;
      const row = byBook.get(id) || { book: q.book || id, quotes: {} };
      if (!row.quotes[side]) row.quotes[side] = q;
      byBook.set(id, row);
    }
  }
  const full = [...byBook.entries()].filter(([, row]) => sides.every(side => row.quotes[side]));
  if (!full.length) return null;

  const nvAcc = Object.fromEntries(sides.map(side => [side, 0]));
  let wSum = 0;
  let holdAcc = 0;
  let pinnacle = null;
  for (const [, row] of full) {
    const prices = sides.map(side => row.quotes[side].price);
    const nv = noVig(prices);
    if (!nv) continue;
    const w = sharpWeight(row.book);
    sides.forEach((side, index) => { nvAcc[side] += nv[index] * w; });
    wSum += w;
    holdAcc += prices.reduce((sum, price) => sum + (imp(price) || 0), 0) - 1;
    if (isPinnacle(row.book) || isPinnacle(row.quotes[sides[0]].bk)) pinnacle = nv;
  }
  if (!(wSum > 0)) return null;
  const nFull = full.length;
  let truth = nFull >= 2 ? 'consensus' : 'single';
  const nv = {};
  if (pinnacle) {
    sides.forEach((side, index) => { nv[side] = pinnacle[index]; });
    truth = 'Pinnacle';
  } else {
    for (const side of sides) nv[side] = nvAcc[side] / wSum;
  }

  const outSides = {};
  for (const side of sides) {
    const pool = full.filter(([id, row]) => !isPinnacle(row.book) && !isPinnacle(id));
    const choices = (pool.length ? pool : full).map(([, row]) => row.quotes[side]);
    const best = choices.reduce((win, q) => {
      const a = imp(q.price);
      const b = imp(win.price);
      return a != null && b != null && a < b ? q : win;
    });
    const moves = [];
    const pointMoves = [];
    for (const [, row] of full) {
      const q = row.quotes[side];
      if (!q || q.openIsFirstSeen || q.openPrice == null || imp(q.openPrice) == null) continue;
      moves.push(imp(q.price) - imp(q.openPrice));
      if (q.openPoint == null || q.point == null) continue;
      if (mk === 'spread' || side === 'under') pointMoves.push(+q.point - +q.openPoint);
      else if (side === 'over') pointMoves.push(+q.openPoint - +q.point);
    }
    const impDelta = mean(moves);
    const ptAdv = mean(pointMoves);
    const advPct = Math.max(0, -(impDelta || 0) * 100);
    const supPct = Math.max(0, (impDelta || 0) * 100);
    const adverse = advPct >= ADV_PCT || (ptAdv || 0) >= ADV_PTS;
    const heavy = advPct >= HEAVY_PCT || (ptAdv || 0) >= HEAVY_PTS;
    const support = supPct >= WATCH_MOVE_PCT || (ptAdv != null && ptAdv <= WATCH_MOVE_PTS);
    outSides[side] = {
      side,
      best: { bk: best.bk, book: best.book, price: +best.price, point: best.point ?? refPt },
      nv: nv[side],
      edge: nFull >= 2 ? nv[side] - imp(best.price) : null,
      impBest: imp(best.price),
      impDelta: impDelta || 0,
      ptAdv: ptAdv || 0,
      adverse, heavy, support,
      point: best.point ?? refPt,
      openAm: best.openPrice ?? null,
      openPt: best.openPoint ?? null,
      refNow: nv[side],
      refPt,
    };
  }
  return { mk, truth, nFull, sides: outSides, hold: nFull ? holdAcc / nFull : 0, refPt };
}
