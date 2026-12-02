/** Calibrated win probability. Market no-vig is the prior; CAL steps are logit offsets. */

import { clamp, inv, logit, Phi, PhiInv } from './odds.js';
import { SPORT, SIGMA, sportOf, pfpa } from './factors.js';

export const CAL = {
  b2b: { coef: -0.15 },
  margin: { coef: 0.028 },
  split: { coef: 0.011 },
  model: { coef: 0 },
  form: { coef: 0 },
  h2h: { coef: 0 },
  rest: { coef: 0 },
  totMove: { coef: -0.011 },
  inj: { coef: 0 },
  strictBonus: 0.032,
  strictObs: 0.161,
  strictN: 92,
};

export const LEARN_SIGN = {
  b2b: -1, margin: 1, split: 1, model: 1, form: 1, h2h: 1, rest: 1, totMove: -1, inj: 1,
};

function winPct(form) {
  if (!form) return null;
  const n = (form.w || 0) + (form.l || 0) + (form.d || 0);
  if (!n) return null;
  return ((form.w || 0) + 0.5 * (form.d || 0)) / n;
}

function wlPct(text) {
  const match = String(text || '').match(/(\d+)\s*-\s*(\d+)/);
  if (!match) return null;
  const w = +match[1];
  const l = +match[2];
  return w + l ? w / (w + l) : null;
}

export function featVals(g, side) {
  const sport = sportOf(g.league || g.sport);
  const meta = SPORT[sport] || {};
  const opp = side === 'home' ? 'away' : 'home';
  const fx = g.fx || {};
  const own = fx.sides?.[side] || {};
  const other = fx.sides?.[opp] || {};
  const X = {};
  if (meta.b2b && own.restDays != null && other.restDays != null) {
    X.b2b = (own.restDays < 1.6 ? 1 : 0) - (other.restDays < 1.6 ? 1 : 0);
  }
  if (own.restDays != null && other.restDays != null) X.rest = clamp(Math.min(own.restDays, 7) - Math.min(other.restDays, 7), -3, 3);
  const os = pfpa(own.stats || {});
  const ps = pfpa(other.stats || {});
  if (os.pf != null && os.pa != null && ps.pf != null && ps.pa != null && meta.margin) {
    X.margin = clamp(((os.pf - os.pa) - (ps.pf - ps.pa)) / (2 * meta.margin), -1.5, 1.5);
  }
  if (own.form && other.form && winPct(own.form) != null && winPct(other.form) != null) X.form = winPct(own.form) - winPct(other.form);
  if (!g.neutral) {
    const ownRec = side === 'home' ? wlPct(g.home?.homeRec) : wlPct(g.away?.roadRec);
    const oppRec = side === 'home' ? wlPct(g.away?.roadRec) : wlPct(g.home?.homeRec);
    if (ownRec != null && oppRec != null) X.split = clamp(ownRec - oppRec, -1, 1);
  }
  const h2h = fx.h2h;
  if (h2h?.n >= 2) X.h2h = ((h2h[side] || 0) - (h2h[opp] || 0)) / h2h.n;
  if (fx.pred?.[side] != null && g.mlNv?.[side] != null) {
    const p = clamp(fx.pred[side], 0.01, 0.99);
    const nv = clamp(g.mlNv[side], 0.01, 0.99);
    X.model = clamp(logit(p) - logit(nv), -2, 2);
  }
  return X;
}

export function marginToDp(p0, dm, lg) {
  const sigma = SIGMA[sportOf(lg)] || 12;
  const p = clamp(p0, 0.01, 0.99);
  return Phi(PhiInv(p) + dm / sigma) - p;
}

export function estimate(play, { noBonus = false, cal = CAL } = {}) {
  let pr = play.nv;
  if (!(pr > 0.01 && pr < 0.99)) pr = clamp(play.nv ?? 0.5, 0.01, 0.99);
  else pr = clamp(pr, 0.01, 0.99);
  const k = play.mk === 'ml' ? 1 : play.mk === 'spread' ? 0.6 : 0;
  const X = play.X || featVals(play.game || {}, play.side);
  if (k) {
    for (const key of ['b2b', 'margin', 'form', 'rest', 'split', 'model', 'h2h']) {
      if (X[key] == null || !cal[key]) continue;
      pr = inv(logit(clamp(pr, 0.01, 0.99)) + cal[key].coef * X[key] * k);
      pr = clamp(pr, 0.01, 0.99);
    }
  }
  if (play.mk === 'total' && Math.abs(play.ptAdv || 0) >= 0.5 && cal.totMove) {
    pr = inv(logit(clamp(pr, 0.01, 0.99)) + cal.totMove.coef * play.ptAdv);
    pr = clamp(pr, 0.01, 0.99);
  }
  if (cal.inj?.coef && play.injLogit) {
    pr = inv(logit(clamp(pr, 0.01, 0.99)) + cal.inj.coef * play.injLogit);
    pr = clamp(pr, 0.01, 0.99);
  }
  if (!noBonus && play.mk === 'ml' && play.strictClean) pr = clamp(pr + (cal.strictBonus || 0), 0.01, 0.99);
  const cost = play.cost;
  const decimal = play.decimal;
  const ev = decimal ? pr * (decimal - 1) - (1 - pr) : null;
  return { final: pr, ev, edge: cost != null ? pr - cost : null, X };
}
