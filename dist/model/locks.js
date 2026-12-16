/** T-30 locks and Pick of the Day naming. */

import { HARD_FLOOR, DOG_MAX, pacificDayKey } from './odds.js';

export const LOCK_LEAD = 30;
export const POD_PRIOR = {
  G: { p: 0.58, lo: HARD_FLOOR, hi: 150 },
  P: { kinds: ['ast', 'threes'], edge: 0.12, lo: -140, hi: 150 },
  capG: 4,
  capP: 4,
};

export function lockWindow(mins) {
  return mins >= -2 && mins <= LOCK_LEAD + 2;
}

export function earlyLock(mins) {
  return mins > 45;
}

/** Results count the board call at lock. A pick that is no longer good at lock has cooled. */
export function boardPickAtLock(row) {
  if (row.sv) return row.sv === 'good';
  return row.v === 'good';
}

export function cooled(row) {
  return row.v === 'good' && row.sv && row.sv !== 'good' && !row.pod;
}

export function applyLock(row, { mins, price, call, at, nv }) {
  if (!lockWindow(mins) || row.lkd) return row;
  const next = { ...row, sv: call, lv: call, lmn: mins, lat: at, lkd: 1 };
  if (nv != null) next.lnv = nv;
  if (price != null && price !== row.pr) next.lpr = price;
  if (earlyLock(mins)) next.earlyLock = 1;
  return next;
}

export function qualifiesGame(play, pod = POD_PRIOR) {
  if (play.verdict !== 'good' || play.started) return false;
  if (play.ms === 'model' || play.ms === 'coord') return false;
  if ((play.est ?? 0) < pod.G.p) return false;
  // Inclusive at the floor: a −150 Pick has always qualified. Saved states may still carry the old −250.
  const lo = Math.max(pod.G.lo ?? HARD_FLOOR, HARD_FLOOR);
  if (!(play.price >= lo && play.price <= pod.G.hi)) return false;
  return play.ms === 'sharp' || play.strictClean;
}

export function qualifiesProp(play, pod = POD_PRIOR, paused = true) {
  if (paused || play.verdict !== 'good') return false;
  if (!pod.P.kinds.includes(play.kind)) return false;
  if ((play.edge || 0) < pod.P.edge) return false;
  return play.price >= pod.P.lo && play.price <= pod.P.hi;
}

/**
 * A qualifying pick is named POD after 20 continuous minutes inside the 75→15 window.
 * Gaps of 5 minutes or less are tolerated. Once named it stays a bet.
 */
export function podUpdate(history, samples, { now, cap = 4, margin = 0.01, bar = 0 }) {
  const next = { ...history };
  const named = [];
  for (const sample of samples) {
    const prev = next[sample.id] || { hits: [], named: false };
    if (sample.ok) prev.hits = [...prev.hits, now];
    const mins = sample.mins;
    const window = mins <= 75 && mins >= 15;
    const recent = prev.hits.filter(t => now - t <= 25 * 60 * 1000).sort((a, b) => a - b);
    let continuous = false;
    if (recent.length) {
      let spanStart = recent[0];
      let last = recent[0];
      let ok = true;
      for (const t of recent) {
        if (t - last > 5 * 60 * 1000) {
          spanStart = t;
          ok = false;
        }
        last = t;
        if (t - spanStart >= 20 * 60 * 1000) ok = true;
      }
      continuous = ok && recent.at(-1) - spanStart >= 20 * 60 * 1000;
    }
    const clears = sample.score != null && sample.score >= bar + margin;
    if (!prev.named && window && continuous && clears && sample.ok) {
      prev.named = true;
      prev.namedAt = now;
    }
    next[sample.id] = prev;
    if (prev.named) named.push(sample);
  }
  named.sort((a, b) => b.score - a.score);
  const day = pacificDayKey(now);
  const kept = [];
  const count = {};
  for (const sample of named) {
    const key = `${sample.board}|${day}`;
    count[key] = count[key] || 0;
    if (count[key] >= cap) {
      if (next[sample.id]?.namedAt === now) next[sample.id].named = false;
      continue;
    }
    count[key] += 1;
    kept.push(sample.id);
  }
  return { history: next, named: new Set(kept) };
}

export function gradePrice(row) {
  return row.lpr ?? row.pr;
}

export { HARD_FLOOR, DOG_MAX };
