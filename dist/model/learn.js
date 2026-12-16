/** Auto-learner decisions: games ridge gate, v131 tuner, segments, band, props, tracks. */

import { units, priceBand, juiceDistance, HARD_FLOOR, imp } from './odds.js';
import { CAL, LEARN_SIGN } from './estimate.js';
import { anomalyCheck, THRESHOLD_STEPS } from './props.js';
import { BAND_LO, BAND_HI } from './gates.js';

export const PRIOR_STAKE = 3000;
export const GAIN = 0.03;

export function shrunk(profit, stake, prior = PRIOR_STAKE) {
  return profit / (stake + prior);
}

export function segmentKey(board, dim, value) {
  return `${board}|${dim}|${value}`;
}

/** Demote a losing pick segment. Promote a proven watch segment. v226 guards included. */
export function segmentDecision(seg, { activeDays = 0 } = {}) {
  if (activeDays < 10) return null;
  const good = seg.good || { n: 0, shr: 0 };
  const watch = seg.watch || { n: 0, roi: 0, shr: 0 };
  if (good.n >= 40 && good.shr <= -0.05) return { move: 'demote', why: 'This kind of Pick has been losing' };
  if (watch.n >= 80 && watch.roi >= 0.06 && watch.shr >= 0.08 && good.n >= 10 && good.shr >= 0) {
    if (anomalyCheck({ n: watch.n, roi: watch.roi, hit: watch.hit, kind: seg.kind })) return { move: 'blocked', why: 'Anomaly guard' };
    return { move: 'promote', why: 'Watch segment has earned a look' };
  }
  return null;
}

export function applySegmentMove(play, move) {
  if (!move) return play;
  if (move === 'demote' && play.verdict === 'good') return { ...play, verdict: 'watch', reason: 'This kind of Pick has been losing' };
  if (move === 'promote' && play.verdict === 'watch' && play.base !== 'avoid' && (play.valueEdge || 0) > (play.mk ? 0 : 0.02) && (play.fails?.length || 0) <= 2 && play.price >= HARD_FLOOR && play.onlyInGame) {
    return { ...play, verdict: 'good', reason: 'Promoted from a proven watch segment' };
  }
  return play;
}

export function bandScore(rows, lo, hi) {
  const kept = rows.filter(row => row.pr >= lo && (hi == null || row.pr <= hi));
  const u = kept.reduce((sum, row) => sum + units(row.res, row.lpr ?? row.pr), 0);
  return { n: kept.length, u, s: u / (kept.length + 30) };
}

export function learnBand(rows, saved = { lo: HARD_FLOOR, hi: null }) {
  // Saved states from before the −150 floor may still carry −250. Nothing below the floor can be bet.
  const current = { ...saved, lo: Math.max(saved.lo ?? HARD_FLOOR, HARD_FLOOR) };
  if (rows.length < 80) return { ...current, adopted: false };
  const base = bandScore(rows, current.lo, current.hi);
  let best = { ...current, s: base.s, adopted: false };
  for (const lo of BAND_LO) {
    if (lo < HARD_FLOOR) continue;
    for (const hi of BAND_HI) {
      const scored = bandScore(rows, lo, hi);
      if (scored.n < Math.max(50, rows.length * 0.5)) continue;
      if (scored.s - base.s >= 0.01 && (best.adopted === false || scored.s > best.s)) {
        best = { lo, hi, s: scored.s, adopted: true };
      }
    }
  }
  return best;
}

export function propsRetune(rows, current = 0.60, { signature = '', prevSignature = '', lastAt = 0, now = 0, force = false } = {}) {
  const clean = mainLineRows(rows).filter(row => row.s === 'sb' && !row.bad && row.res && row.p != null);
  const sig = signature || `${clean.length}|${clean.filter(r => r.res === 'win').length}|${Math.max(0, ...clean.map(r => r.g || 0))}`;
  if (!force && sig === prevSignature) return { thr: current, skipped: true, signature: sig, why: 'debounce' };
  if (!force && now - lastAt < 4 * 3600 * 1000) return { thr: current, skipped: true, signature: sig, why: 'cooldown' };
  if (clean.length < 150) return { thr: current, skipped: true, signature: sig, why: 'min rows' };
  const holdN = Math.max(20, Math.ceil(clean.length * 0.3));
  const ordered = [...clean].sort((a, b) => (a.g || 0) - (b.g || 0));
  const hold = ordered.slice(-holdN);
  const train = ordered.slice(0, -holdN);
  if (hold.length < 15) return { thr: current, skipped: true, signature: sig, why: 'hold' };
  const stats = (list, t) => {
    const plays = list.filter(row => row.p >= t);
    const n = plays.length;
    const wins = plays.filter(row => row.res === 'win').length;
    const profit = plays.reduce((sum, row) => sum + units(row.res, row.pr), 0);
    return { n, hit: n ? wins / n : 0, roi: n ? profit / n : 0 };
  };
  const curHold = stats(hold, current);
  let thr = current;
  for (const step of THRESHOLD_STEPS) {
    const h = stats(hold, step);
    if (h.hit >= curHold.hit + 0.01 && h.roi >= curHold.roi && h.n >= 12) thr = step;
  }
  return { thr, skipped: false, signature: sig, train: train.length, hold: hold.length, adopted: thr !== current };
}

export function wilsonLower(wins, n, z = 1.96) {
  if (!n) return 0;
  const p = wins / n;
  const denom = 1 + z * z / n;
  const centre = p + z * z / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n);
  return (centre - margin) / denom;
}

export function adoptPreset(train, hold, current) {
  if (train.n < 25 || train.roi < 0) return false;
  if (hold.n < 40 || hold.roi < 0) return false;
  if (hold.hit < current.hit + 0.01) return false;
  const band = current.perDay || 1;
  if (hold.perDay < band * 0.5 || hold.perDay > band * 1.5) return false;
  return true;
}

export function adoptGamesCoef({ holdLogLoss, currentLogLoss, holdN, holdWin, currentWin }) {
  if (holdN < 300) return false;
  if (!(currentLogLoss - holdLogLoss > 0.0002)) return false;
  if (holdWin < currentWin - 0.01) return false;
  return true;
}

export function shrinkCoef(coef, t, prev, key) {
  let next = coef * (t * t) / (1 + t * t);
  const sign = LEARN_SIGN[key];
  if (sign && Math.sign(next) && Math.sign(next) !== sign) next = 0;
  if (prev != null) next = Math.max(prev - 0.05, Math.min(prev + 0.05, next));
  return next;
}

export function autoOffDecision(live, expected) {
  if (live.n >= 40 && live.roi < 0 && live.hit < expected) return 'off';
  return null;
}

export function autoOffRecover(window) {
  return window.n >= 15 && window.roi > 0 && window.hit >= window.expected;
}

/** v131: move one step only when shrunk ROI improves by at least 0.03. */
export function v131Step(current, candidate, train) {
  if ((train.n || 0) < 30) return { value: current, moved: false };
  const from = shrunk(train.profit, train.stake);
  const to = shrunk(train.altProfit, train.altStake);
  if (to - from >= GAIN) return { value: candidate, moved: true };
  return { value: current, moved: false };
}

export function trackShouldSuspend(track) {
  if ((track.u || 0) <= -10) return 'units';
  const weeks = track.weeks || [];
  const last = weeks.slice(-4);
  if (last.length === 4 && last.every(week => week < 0)) return 'weeks';
  return '';
}

export function brier(rows, pick) {
  const graded = rows.filter(row => row.y === 0 || row.y === 1);
  if (!graded.length) return null;
  return graded.reduce((sum, row) => sum + (pick(row) - row.y) ** 2, 0) / graded.length;
}

export function proofChecklist(track) {
  const n = (track.w || 0) + (track.l || 0);
  const roi = n ? (track.u || 0) / n : 0;
  const clv = track.clvN ? track.clvSum / track.clvN : 0;
  const halves = track.halves || {};
  const brierBeats = halves.h1 && halves.h2 && halves.h1.brier < halves.h1.brierNv && halves.h2.brier < halves.h2.brierNv;
  return {
    n, roi, clv, brierBeats,
    ready: n >= 300 && roi > 0 && clv > 0 && Boolean(brierBeats),
  };
}

export function clvGame(row, close) {
  if (!close) return null;
  if (row.mk === 'ml') {
    const nv = close.nv;
    const price = row.lpr ?? row.pr;
    if (nv == null || price == null) return null;
    const decimal = price > 0 ? 1 + price / 100 : 1 + 100 / (-price);
    return nv * decimal - 1;
  }
  if (row.mk === 'spread') {
    if (close.line == null || row.pt == null) return null;
    return row.sd === 'home' || row.side === 'home' ? row.pt - close.line : close.line - row.pt;
  }
  if (row.mk === 'total') {
    if (close.line == null || row.pt == null) return null;
    return (row.sd || row.side) === 'over' ? close.line - row.pt : row.pt - close.line;
  }
  return null;
}

export function summarizeRows(rows) {
  let w = 0; let l = 0; let push = 0; let u = 0;
  for (const row of rows) {
    if (row.res === 'win') { w += 1; u += units('win', row.lpr ?? row.pr); }
    else if (row.res === 'loss') { l += 1; u += -1; }
    else if (row.res === 'push') push += 1;
  }
  const n = w + l;
  return { w, l, push, n, u, roi: n ? u / n : 0, hit: n ? w / n : 0 };
}

function offMain(row) {
  return Boolean(row && (row.alt || row.yes || row.milestone || row.main === false));
}

function rowLineKey(point) {
  const n = Number(point);
  if (!Number.isFinite(n)) return '';
  const rounded = Math.round((Object.is(n, -0) ? 0 : n) * 1000) / 1000;
  return String(rounded);
}

function propRow(row) {
  return row.b === 'props' || row.pid != null || (row.k && !row.mk);
}

/** Drop alt, yes, milestone, and every non-main spread, total, or prop rung. */
export function mainLineRows(rows) {
  const kept = [];
  const groups = new Map();
  for (const row of rows || []) {
    if (!row || offMain(row)) continue;
    const point = Number(row.pt ?? row.point ?? row.line);
    const market = propRow(row) ? 'prop' : (row.mk || '');
    const rungMarket = market === 'prop' || market === 'spread' || market === 'sp' || market === 'total';
    if (!rungMarket || !Number.isFinite(point)) {
      kept.push(row);
      continue;
    }
    const rung = market === 'spread' || market === 'sp' ? rowLineKey(Math.abs(point)) : rowLineKey(point);
    const key = market === 'prop'
      ? `p|${row.ev ?? ''}|${row.pid || row.pn || row.player || ''}|${row.k || row.stat || ''}`
      : `g|${row.ev ?? row.gameId ?? ''}|${market}`;
    const group = groups.get(key) || new Map();
    const cell = group.get(rung) || { point, rows: [], balance: 0, n: 0 };
    const distance = juiceDistance(row.pr ?? row.price ?? row.lpr ?? row.odds);
    if (Number.isFinite(distance)) {
      cell.balance += distance;
      cell.n += 1;
    }
    cell.rows.push(row);
    group.set(rung, cell);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    let best = null;
    for (const cell of group.values()) {
      const balance = cell.n ? cell.balance / cell.n : Infinity;
      const nearer = !best || balance < best.balance - 1e-9
        || (Math.abs(balance - best.balance) <= 1e-9 && Math.abs(cell.point) < Math.abs(best.point));
      if (nearer) best = { balance, point: cell.point, rows: cell.rows };
    }
    if (best) kept.push(...best.rows);
  }
  return kept;
}

export function mainRows(rows) {
  const source = mainLineRows(rows);
  const cm = new Set(source.filter(row => row.ms === 'model' || row.ms === 'coord').map(row => `${row.ev}|${row.mk}|${row.sd || row.side}`));
  return source.filter(row => {
    if (row.ms === 'model' || row.ms === 'coord') return false;
    const key = `${row.ev}|${row.mk}|${row.sd || row.side}`;
    if (cm.has(key) && row.ms !== 'sharp') return false;
    if (row.b === 'props' && row.paused) return false;
    return true;
  });
}

export function betKey(row) {
  const point = row.mk === 'spread' || row.mk === 'sp' || row.mk === 'total' ? `|${row.pt ?? row.point ?? ''}` : '';
  return row.b === 'props' ? `p|${row.ev}|${row.pid}|${row.k}|${row.sd}|${row.pt}` : `g|${row.ev}|${row.mk}|${row.sd || row.side}${point}`;
}

/** Closing line value: the fair chance near the start minus the chance the recorded price paid for. Positive is good. */
export function clvOf(row) {
  const cost = imp(row?.pr);
  return row?.lnv != null && cost != null ? row.lnv - cost : null;
}

export function clvSummary(rows) {
  const list = rows.map(clvOf).filter(Number.isFinite);
  return { clvN: list.length, clv: list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null };
}

export function onePerBet(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = betKey(row);
    const prev = map.get(key);
    if (!prev) map.set(key, row);
    else if (row.v === 'good' && prev.v !== 'good') map.set(key, row);
    else if (row.v !== 'good' && prev.v !== 'good' && (row.at || 0) < (prev.at || 0)) map.set(key, row);
  }
  return mainLineRows([...map.values()]);
}

export function calibrationBuckets(rows) {
  const bins = [
    [0.50, 0.55], [0.55, 0.60], [0.60, 0.65], [0.65, 0.70], [0.70, 1.01],
  ];
  return bins.map(([lo, hi]) => {
    const list = rows.filter(row => row.p >= lo && row.p < hi && (row.y === 0 || row.y === 1));
    const hit = list.length ? list.filter(row => row.y === 1).length / list.length : null;
    const mean = list.length ? list.reduce((sum, row) => sum + row.p, 0) / list.length : null;
    return { lo, hi: hi > 1 ? null : hi, n: list.length, mean, hit, label: hi > 1 ? '70%+' : `${Math.round(lo * 100)}–${Math.round(hi * 100)}%` };
  });
}

export function aggregateDims(rows) {
  const dims = {};
  const add = (dim, value, row) => {
    const key = `${dim}|${value}`;
    const cell = dims[key] || { w: 0, l: 0, push: 0, void: 0, profit: 0, staked: 0 };
    if (row.res === 'win' || row.res === 'loss' || row.res === 'push') cell.staked += 100;
    if (row.res === 'win') { cell.w += 1; cell.profit += units('win', row.lpr ?? row.pr) * 100; }
    else if (row.res === 'loss') { cell.l += 1; cell.profit -= 100; }
    else if (row.res === 'push') cell.push += 1;
    else if (row.res === 'void') cell.void += 1;
    dims[key] = cell;
  };
  for (const row of rows) {
    add('league', row.l, row);
    add('market', row.mk || row.k, row);
    add('band', priceBand(row.lpr ?? row.pr), row);
    add('side', row.sd || row.side, row);
    if (row.v) add('verdict', row.v, row);
  }
  return dims;
}

export function defaultLearnState() {
  return {
    cal: structuredClone(CAL),
    autoOff: {},
    moves: {},
    band: { lo: HARD_FLOOR, hi: null, at: 0 },
    pod: structuredClone({ G: { p: 0.58, lo: HARD_FLOOR, hi: 150 }, P: { kinds: ['ast', 'threes'], edge: 0.12, lo: -140, hi: 150 }, capG: 4, capP: 4 }),
    props: { thr: 0.60, sig: '', at: 0 },
    log: [],
    prev: null,
  };
}

export { CAL };
