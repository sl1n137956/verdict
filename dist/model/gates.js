/** Price floor, sharp edge, and v212 model-driven game picks. */

import { clamp, imp, HARD_FLOOR, DOG_MAX, G_EDGE, MODEL_MIN_EDGE, MODEL_MIN_CONF, DAILY_CAP, LEAN_EDGE, DAILY_PICKS, pacificDayKey } from './odds.js';
import { estimate } from './estimate.js';
import { sportOf, SPORT } from './factors.js';

export const BAND_DEFAULT = { lo: HARD_FLOOR, hi: null };

const BAND_LO = [-400, -350, -300, -250, -200, -175, -150, -130];
const BAND_HI = [150, 200, 250, 300, 400, 600, null];
export { BAND_LO, BAND_HI };

export function applyPriceFloor(play, band = BAND_DEFAULT) {
  if (play.started || play.verdict !== 'good') return play;
  const lo = Math.max(band.lo ?? HARD_FLOOR, HARD_FLOOR);
  const hi = band.hi ?? null;
  if (play.price < HARD_FLOOR) return { ...play, verdict: 'watch', reason: '−150 floor' };
  if (play.price < lo) return { ...play, verdict: 'watch', reason: 'Too little to win for the risk' };
  if (hi != null && play.price > hi) return { ...play, verdict: 'watch', reason: 'Longer shot than this model makes money on' };
  return play;
}

export function edgeSharp(play) {
  if (play.nv == null || play.price == null) return null;
  return play.nv - imp(play.price);
}

/** v160 + v212 single-book fix. Single-book games are not judged with the sharp rule. */
export function applySharpGate(plays) {
  return plays.map(play => {
    if (play.verdict !== 'good' || play.started) return play;
    if (play.truth === 'single') return { ...play, sharpSkip: true };
    const edge = edgeSharp(play);
    if (edge != null && edge >= G_EDGE && play.price >= HARD_FLOOR && play.base !== 'avoid') {
      return { ...play, ms: 'sharp', _v212Src: 'sharp', edgeSharp: edge };
    }
    return { ...play, verdict: 'watch', edgeSharp: edge, reason: edge == null ? 'The price does not beat the fair chance by enough' : 'The price is worse than the fair chance' };
  });
}

function pureFactors(play) {
  return (play.F || []).filter(row => row.key !== 'price' && row.key !== 'edge');
}

export function v212EvalModelPlay(play, band = BAND_DEFAULT) {
  const fails = [];
  if (play.price == null) fails.push('no odds');
  if (play.started) fails.push('started');
  if (play.pulled) fails.push('pulled');
  if (play.mk === 'total') fails.push('total');
  if (play.side !== 'home' && play.side !== 'away') fails.push('side');
  if (sportOf(play.sport) === 'soccer' || sportOf(play.league) === 'soccer') fails.push('soccer');
  if (play.mk !== 'ml' && play.mk !== 'spread') fails.push('market');
  const lo = Math.max(band.lo ?? HARD_FLOOR, HARD_FLOOR);
  if (play.price < HARD_FLOOR || play.price < lo) fails.push('floor');
  if (band.hi != null && play.price > band.hi) fails.push('band');
  if (play.nv == null) fails.push('fair');
  if (!play.fxLoaded) fails.push('context');
  if ((play.conf || 0) < MODEL_MIN_CONF) fails.push('confidence');
  if (play.adverse || play.heavy) fails.push('steam');
  const pure = pureFactors(play);
  const pureScore = pure.reduce((sum, row) => sum + row.pts, 0);
  const posNoPx = pure.filter(row => row.pts >= 0.5).length;
  const strongAg = pure.some(row => row.pts <= -0.75);
  const hasPredMl = play.mk === 'ml' && play.pred != null;
  const reqScore = hasPredMl ? 2.5 : 3;
  const reqPos = hasPredMl ? 2 : 3;
  if (pureScore < reqScore || posNoPx < reqPos) fails.push('score');
  if (strongAg) fails.push('against');
  if (play.price > 0 && (play.price > DOG_MAX || pureScore < 3.5 || posNoPx < 3)) fails.push('dog');
  if (play.mk === 'ml' && play.price > DOG_MAX) fails.push('dog');
  const E0 = estimate(play);
  const eDelta = E0.final - play.nv;
  let modelP = play.nv;
  if (hasPredMl) modelP = 0.5 * play.nv + 0.5 * play.pred;
  // pureScore is not added: it re-counts the same factors already in eDelta.
  modelP = clamp(modelP + eDelta, 0.02, 0.98);
  const modelEdge = modelP - imp(play.price);
  if (!(modelEdge >= MODEL_MIN_EDGE)) fails.push('edge');
  const pinEdge = play.truth !== 'single' ? play.nv - imp(play.price) : null;
  return { ok: !fails.length, fails, modelP, modelEdge, pureScore, pinEdge, posNoPx };
}

/**
 * Keep legit sharp picks. Fill remaining games from model candidates, 8 per Pacific day
 * including sharp picks already counted.
 */
export function v212ApplyBoard(plays, now = Date.now()) {
  const next = plays.map(play => ({ ...play }));
  const sharpGames = new Set();
  for (const play of next) {
    if (play.verdict === 'good' && play.ms === 'sharp' && play.truth !== 'single' && (play.edgeSharp ?? edgeSharp(play)) >= G_EDGE && play.price >= HARD_FLOOR && play.base !== 'avoid') {
      sharpGames.add(play.ev);
    }
  }
  const candidates = [];
  const bestByGame = new Map();
  for (const play of next) {
    if (play.started || play.base === 'avoid' || sharpGames.has(play.ev) || play.verdict === 'good') continue;
    const evaled = v212EvalModelPlay(play);
    if (!evaled.ok) continue;
    const prev = bestByGame.get(play.ev);
    if (!prev || evaled.modelP > prev.evaled.modelP || (evaled.modelP === prev.evaled.modelP && evaled.pureScore > prev.evaled.pureScore)) {
      bestByGame.set(play.ev, { play, evaled });
    }
  }
  for (const row of bestByGame.values()) candidates.push(row);
  const byDay = new Map();
  for (const row of candidates) {
    const day = pacificDayKey(row.play.t || now);
    const list = byDay.get(day) || [];
    list.push(row);
    byDay.set(day, list);
  }
  const taken = new Map();
  for (const play of next) {
    if (play.verdict === 'good' && play.ms === 'sharp') {
      const day = pacificDayKey(play.t || now);
      taken.set(day, (taken.get(day) || 0) + 1);
    }
  }
  const promoted = new Set();
  for (const [day, list] of byDay) {
    list.sort((a, b) => (b.evaled.modelEdge * 100 + b.evaled.pureScore * 0.5) - (a.evaled.modelEdge * 100 + a.evaled.pureScore * 0.5) || b.evaled.modelP - a.evaled.modelP);
    let slots = DAILY_CAP - (taken.get(day) || 0);
    for (const row of list) {
      if (slots > 0) {
        promoted.add(row.play.id);
        // Shadow only: this path blends ESPN's chance with untested nudges and has no proven edge.
        row.play.verdict = 'watch';
        row.play.ms = 'model';
        row.play.est = row.evaled.modelP;
        row.play.modelP = row.evaled.modelP;
        row.play.modelEdge = row.evaled.modelEdge;
        row.play.pureScore = row.evaled.pureScore;
        row.play.reason = 'Model-only pick: tracked, not a Bet';
        slots -= 1;
      } else {
        row.play.verdict = 'watch';
        row.play.ms = 'model';
        row.play.reason = 'Daily cap of 8 model game picks reached';
        row.play.modelP = row.evaled.modelP;
        row.play.modelEdge = row.evaled.modelEdge;
        promoted.add(row.play.id);
      }
    }
  }
  return next.map(play => {
    const hit = [...byDay.values()].flat().find(row => row.play.id === play.id);
    return hit ? { ...play, ...hit.play } : play;
  });
}

/**
 * Daily picks: up to DAILY_PICKS per Pacific day across moneylines, spreads and totals.
 * A side qualifies when the best US-book price beats the fair chance by LEAN_EDGE and no safety flag is up.
 * Bets that already cleared the 2.5% bar take slots first. One pick per game, largest edge first.
 */
export function applyDailyPicks(plays, now = Date.now()) {
  const next = plays.map(play => ({ ...play }));
  const day = play => pacificDayKey(play.t || now);
  const used = new Map();
  const pickedGames = new Set();
  for (const play of next) {
    if (play.verdict !== 'good' || play.started) continue;
    used.set(day(play), (used.get(day(play)) || 0) + 1);
    pickedGames.add(play.ev);
  }
  const best = new Map();
  for (const play of next) {
    if (play.verdict === 'good' || play.started || play.pulled || pickedGames.has(play.ev)) continue;
    if (play.side === 'draw' || play.truth === 'single' || play.price == null || play.nv == null) continue;
    if (play.price < HARD_FLOOR || play.price > DOG_MAX || (play.mk !== 'ml' && play.price < -130)) continue;
    if (play.adverse || play.heavy || play.injuryMissing || play.keyGtd || play.starterUnconfirmed || play.keyNewlyOut) continue;
    const edge = play.nv - imp(play.price);
    if (!(edge >= LEAN_EDGE)) continue;
    const prev = best.get(play.ev);
    if (!prev || edge > prev.edge) best.set(play.ev, { play, edge });
  }
  const ranked = [...best.values()].sort((a, b) => b.edge - a.edge);
  for (const { play, edge } of ranked) {
    const key = day(play);
    const left = DAILY_PICKS - (used.get(key) || 0);
    if (left > 0) {
      used.set(key, (used.get(key) || 0) + 1);
      Object.assign(play, { verdict: 'good', ms: 'lean', edgeSharp: edge, est: play.nv,
        reason: `Price beats the fair chance by ${(edge * 100).toFixed(1)}%` });
    } else {
      Object.assign(play, { verdict: 'watch', edgeSharp: edge, reason: `Daily limit of ${DAILY_PICKS} picks reached` });
    }
  }
  return next;
}

export function sportHasPredictor(sport) {
  return Boolean(SPORT[sportOf(sport)]?.pred);
}
