/** Super picky strict gates, one pick per game, and the overpay guard. */

import { imp, dec } from './odds.js';
import { estimate } from './estimate.js';

export const SUPER_PICKY = {
  strictMode: true,
  sMarkets: ['ml'],
  sNoModelSports: true,
  sMaxAdvPct: 1,
  sFavMin: -150,
  sDogMax: 150,
  sExclude: ['ncaab', 'mls', 'epl', 'ucl', 'laliga', 'seriea', 'bund'],
};

export function strictGates(p, settings = SUPER_PICKY, learn = {}) {
  const fails = [];
  if (p.started || p.base === 'started') fails.push('game started');
  if (!settings.sMarkets.includes(p.mk)) fails.push('market');
  if (p.side === 'draw') fails.push('draw');
  const off = learn.autoOff || {};
  if (off[`${p.sport}|${p.mk}`]) fails.push('learner turned off');
  if (settings.sExclude.includes(p.sport) || settings.sExclude.includes(p.league)) fails.push('excluded sport');
  if (!Number.isFinite(p.price) || p.price < settings.sFavMin || p.price > settings.sDogMax) fails.push('price');
  if ((p.mk === 'spread' || p.mk === 'total') && p.price < -130) fails.push('juice');
  // The edge is the sharp no-vig line beating the best US sportsbook price (applySharpGate). These checks only screen out bad spots.
  const est = estimate(p, { cal: learn.cal });
  if (settings.sNoModelSports && !p.hasPredictor) fails.push('no predictor');
  if ((p.impDelta || 0) * 100 < -settings.sMaxAdvPct || (p.ptAdv || 0) > 0.25 || p.adverse) fails.push('steam');
  if (p.strongAgainst) fails.push('factor against');
  if (p.injuryMissing) fails.push('injury report');
  if (p.keyGtd) fails.push('key player questionable');
  if (p.starterUnconfirmed) fails.push('starter unconfirmed');
  if (p.keyNewlyOut) fails.push('key player ruled out');
  p._estNoBonus = est;
  return fails;
}

export function noOverpayGuard(play) {
  if (play.verdict !== 'good') return play;
  const cost = play.cost ?? imp(play.price);
  const estP = play.est ?? play._estNoBonus?.final;
  if (cost != null && estP != null && estP - cost <= 0) {
    return { ...play, verdict: 'watch', reason: "Not a Bet: you'd overpay" };
  }
  return play;
}

export function onePickPerGame(plays) {
  const goods = plays.filter(play => play.verdict === 'good' && !play.pulled);
  const byGame = new Map();
  for (const play of goods) {
    const list = byGame.get(play.ev) || [];
    list.push(play);
    byGame.set(play.ev, list);
  }
  const keep = new Set();
  for (const list of byGame.values()) {
    list.sort((a, b) => (b.est ?? 0) - (a.est ?? 0) || ((b.score || 0) + (b.conf || 0) / 50) - ((a.score || 0) + (a.conf || 0) / 50));
    keep.add(list[0].id);
  }
  return plays.map(play => {
    if (play.verdict !== 'good' || keep.has(play.id) || play.pulled) return play;
    return { ...play, verdict: 'watch', reason: 'Another Picks play is already in this game' };
  });
}

export function evaluateAll(plays, settings = SUPER_PICKY, learn = {}) {
  if (!settings.strictMode) return onePickPerGame(plays.map(noOverpayGuard));
  const gated = plays.map(play => {
    if (play.pulled) return { ...play, verdict: 'watch', reason: 'Pulled' };
    if (play.base === 'avoid' || play.started) return play;
    const fails = strictGates(play, settings, learn);
    if (!fails.length) {
      return { ...play, verdict: 'good', reason: 'Passed every strict check', fails, est: play._estNoBonus.final, strictClean: true };
    }
    if (play.base === 'good' || play.verdict === 'good') {
      return { ...play, verdict: 'watch', reason: `Strict mode: missed ${fails[0]}`, fails, est: play._estNoBonus?.final ?? play.est };
    }
    return { ...play, fails, est: play._estNoBonus?.final ?? play.est };
  });
  return onePickPerGame(gated.map(noOverpayGuard));
}

export function decimalOf(price) {
  return dec(price);
}
