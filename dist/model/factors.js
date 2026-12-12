/** 12-factor games model. Missing ESPN context lowers confidence and skips that factor. */

import { clamp } from './odds.js';

export const SPORT = {
  nba: { margin: 8, tot: 8, hadv: 2.0, b2b: true, pred: true, inj: true },
  wnba: { margin: 8, tot: 8, hadv: 2.0, b2b: true, pred: true, inj: true },
  ncaab: { margin: 10, tot: 9, hadv: 3.0, b2b: false, pred: true, inj: false },
  nfl: { margin: 7, tot: 6, hadv: 1.5, pred: true, inj: true, football: true },
  ncaaf: { margin: 10, tot: 8, hadv: 2.5, pred: true, inj: false, football: true },
  nhl: { margin: 0.6, tot: 0.7, hadv: 0.15, b2b: true, inj: true, goalie: true },
  mlb: { margin: 1, tot: 1.2, hadv: 0.2, inj: true, pitcher: true },
  soccer: { margin: 0.8, hadv: 0.3, inj: false },
};

export const SIGMA = { nba: 12, wnba: 11, ncaab: 11, nfl: 13.5, ncaaf: 16, nhl: 2.4, mlb: 4.2, soccer: 1.8 };

export const SOCCER = new Set(['soccer', 'mls', 'epl', 'ucl', 'laliga', 'seriea', 'bund']);

export function sportOf(league) {
  const key = String(league || '').toLowerCase();
  if (SPORT[key]) return key;
  if (SOCCER.has(key)) return 'soccer';
  return key;
}

export const WEIGHTS = {
  wPrice: 1, wModel: 1, wEdge: 1, wMove: 0.75, wInj: 1, wForm: 0.75, wSplit: 0.5,
  wRest: 0.75, wH2H: 0.4, wStats: 1, wGoalie: 0.75, wWeather: 1, wRecord: 0.5,
};

export function pfpa(stats = {}) {
  const pf = first(stats, ['avgPoints', 'totalPointsPerGame', 'avgGoals', 'avgRuns', 'runsPerGame']);
  const pa = first(stats, ['avgPointsAgainst', 'totalPointsPerGameAllowed', 'avgGoalsAgainst', 'runsAllowedPerGame']);
  return { pf, pa };
}

function first(obj, keys) {
  for (const key of keys) {
    const value = Number(obj?.[key]);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

export function injSeverity(status) {
  const s = String(status || '').toLowerCase();
  if (/injured reserve|\bir\b|season|pup/.test(s)) return { w: 0, gtd: false, skip: true };
  if (/out|suspend/.test(s)) return { w: 1, gtd: false };
  if (/doubt/.test(s)) return { w: 0.75, gtd: true };
  if (/question|day-to-day|day to day|\bgtd\b/.test(s)) return { w: 0.4, gtd: true };
  if (/probable/.test(s)) return { w: 0.15, gtd: false };
  return { w: 0.3, gtd: false };
}

export function injBurden(list = []) {
  return list.reduce((sum, row) => sum + (row.skip ? 0 : (row.w || 0) * (row.mult || 0)), 0);
}

function winPct(form) {
  if (!form) return null;
  const n = (form.w || 0) + (form.l || 0) + (form.d || 0) + (form.n || 0);
  if (!n) return null;
  return ((form.w || 0) + 0.5 * (form.d || 0)) / n;
}

function wlPct(text) {
  const match = String(text || '').match(/(\d+)\s*-\s*(\d+)/);
  if (!match) return null;
  const w = Number(match[1]);
  const l = Number(match[2]);
  const n = w + l;
  return n ? w / n : null;
}

function pricePoints(p, mk, draw) {
  if (mk !== 'ml') {
    if (p < -150) return -2;
    if (p < -130) return -0.5;
    if (p >= -105) return 0.25;
    return 0;
  }
  if (draw) return -0.5;
  if ((p >= -101 && p < 0) || p === 100) return 0;
  if (p < -300) return -2;
  if (p < -250) return -0.5;
  if (p <= -110) return 1;
  if (p < 0) return 0;
  if (p <= 130) return -0.25;
  if (p <= 200) return -0.75;
  return -1.5;
}

function add(F, key, label, pts, txt) {
  if (pts == null || !Number.isFinite(pts)) return;
  F.push({ key, label, pts, txt });
}

/**
 * @returns {{F: object[], conf: {v:number,label:string}, modelEdge: number|null}}
 */
export function buildFactors(g, mk, A, sd, mlA, weights = WEIGHTS) {
  const sport = sportOf(g.league || g.sport);
  const meta = SPORT[sport] || {};
  const F = [];
  const conf = { v: 100 };
  const side = sd.side;
  const opp = side === 'home' ? 'away' : side === 'away' ? 'home' : null;
  const p = +sd.best.price;
  const fx = g.fx || {};
  const own = fx.sides?.[side] || {};
  const other = opp ? fx.sides?.[opp] || {} : {};
  const teamSide = side === 'home' || side === 'away';
  let modelEdge = null;

  add(F, 'price', 'Price', pricePoints(p, mk, side === 'draw') * weights.wPrice, `Best US book ${p}`);

  const pred = fx.pred;
  const mlSd = mlA?.sides?.[side];
  if (teamSide && meta.pred) {
    if (pred && pred[side] != null && mlSd?.nv != null) {
      modelEdge = pred[side] - mlSd.nv;
      const pts = clamp(modelEdge * 100 / 5, -2, 2) * weights.wModel * (mk === 'ml' ? 1 : 0.6);
      add(F, 'model', 'ESPN predictor', pts, `Model edge ${(modelEdge * 100).toFixed(1)} pts`);
    } else conf.v -= 10;
  }

  if (sd.edge != null) add(F, 'edge', 'Fair edge', clamp(sd.edge * 100 / 2, -1.5, 1.5) * weights.wEdge, `Edge ${(sd.edge * 100).toFixed(1)} pts`);
  else conf.v -= 10;

  if (mk === 'ml') add(F, 'move', 'Line move', clamp((sd.impDelta || 0) * 100 / 3, -1.5, 1.5) * weights.wMove, 'Moneyline move');
  else add(F, 'move', 'Line move', clamp(-(sd.ptAdv || 0) / 1 + (sd.impDelta || 0) * 100 / 4, -1.5, 1.5) * weights.wMove, 'Spread or total move');

  if (!fx.loaded) conf.v -= 30;
  else if (teamSide && mk !== 'total') {
    if (meta.inj) {
      const ownB = injBurden(fx.inj?.[side] || []);
      const oppB = injBurden(fx.inj?.[opp] || []);
      add(F, 'inj', 'Injuries', clamp(oppB - ownB, -2.5, 2.5) * weights.wInj, 'Injury burden');
      const gtd = (fx.inj?.[side] || []).filter(row => row.gtd && row.key).length;
      if (gtd) conf.v -= Math.min(30, 12 * gtd);
      if (!(fx.inj && (fx.inj[side] || fx.inj[opp]))) conf.v -= 10;
    } else if (!meta.inj) conf.v -= 8;
  } else if (mk === 'total') {
    const tb = injBurden([...(fx.inj?.home || []), ...(fx.inj?.away || [])]);
    if (tb > 0.5) {
      const dir = side === 'over' ? 1 : -1;
      add(F, 'inj', 'Injuries', -dir * clamp(tb * 0.3, 0, 1) * weights.wInj, 'Total injury burden');
    }
  }

  if (teamSide && own.form && other.form) {
    const d = (winPct(own.form) ?? 0) - (winPct(other.form) ?? 0);
    add(F, 'form', 'Last 5', clamp(d * 2.5, -1.5, 1.5) * weights.wForm, 'Form');
  }

  if (teamSide && meta.b2b && own.restDays != null && other.restDays != null) {
    const ownB2 = own.restDays < 1.6;
    const oppB2 = other.restDays < 1.6;
    let pts = 0;
    if (ownB2 && !oppB2) pts = -1;
    else if (oppB2 && !ownB2) pts = 1;
    else pts = clamp((Math.min(own.restDays, 7) - Math.min(other.restDays, 7)) / (meta.football ? 4 : 3), -0.75, 0.75);
    if (meta.football && own.restDays < 5.5) pts -= 0.5;
    add(F, 'rest', 'Rest', pts * weights.wRest, 'Rest and back-to-back');
  }

  const h2h = fx.h2h;
  if (teamSide && h2h && h2h.n >= 2 && opp) {
    add(F, 'h2h', 'Head to head', clamp(((h2h[side] || 0) - (h2h[opp] || 0)) / h2h.n, -1, 1) * weights.wH2H, 'Recent meetings');
  }

  const ownS = pfpa(own.stats || {});
  const oppS = pfpa(other.stats || {});
  if (ownS.pf != null && ownS.pa != null && oppS.pf != null && oppS.pa != null && teamSide && mk !== 'total') {
    const net = (ownS.pf - ownS.pa) - (oppS.pf - oppS.pa);
    if (mk === 'ml') add(F, 'stats', 'Scoring', clamp(net / (2 * (meta.margin || 1)), -1.5, 1.5) * weights.wStats, 'Net rating');
    else {
      const proj = net / 2 + (g.neutral ? 0 : (side === 'home' ? 1 : -1) * (meta.hadv || 0));
      const cover = proj + (sd.point || 0);
      add(F, 'stats', 'Cover', clamp(cover / (meta.margin || 1), -1.5, 1.5) * weights.wStats, 'Projected cover');
    }
  } else if (sport === 'soccer' && mk === 'ml' && teamSide && fx.gd) {
    add(F, 'stats', 'Goal diff', clamp(((fx.gd[side] || 0) - (fx.gd[opp] || 0)) / 12, -1.5, 1.5) * weights.wStats, 'Goal difference');
  }

  if (mk === 'total' && ownS.pf != null && oppS.pf != null && ownS.pa != null && oppS.pa != null) {
    const home = pfpa(fx.sides?.home?.stats || {});
    const away = pfpa(fx.sides?.away?.stats || {});
    if (home.pf != null && away.pf != null && home.pa != null && away.pa != null) {
      const proj = (home.pf + away.pa) / 2 + (away.pf + home.pa) / 2;
      const d = proj - (sd.point || A.refPt || 0);
      const dir = side === 'over' ? 1 : -1;
      add(F, 'stats', 'Total', dir * clamp(d / (meta.tot || 1), -1.5, 1.5) * weights.wStats, 'Projected total');
    }
  }

  if (teamSide && !g.neutral) {
    const ownRec = side === 'home' ? wlPct(g.home?.homeRec) : wlPct(g.away?.roadRec);
    const oppRec = side === 'home' ? wlPct(g.away?.roadRec) : wlPct(g.home?.homeRec);
    if (ownRec != null && oppRec != null) add(F, 'split', 'Home and road', clamp((ownRec - oppRec) * 2, -1, 1) * weights.wSplit, 'Split record');
  }

  if (meta.goalie && fx.goalies) {
    const gH = fx.goalies.home;
    const gA = fx.goalies.away;
    if (gH?.gaa != null && gA?.gaa != null) {
      if (teamSide) {
        const ownG = side === 'home' ? gH.gaa : gA.gaa;
        const oppG = side === 'home' ? gA.gaa : gH.gaa;
        add(F, 'goalie', 'Goalie', clamp((oppG - ownG) / 0.5, -1, 1) * weights.wGoalie, 'Goals against');
      } else {
        const dir = side === 'over' ? 1 : -1;
        add(F, 'goalie', 'Goalies', dir * clamp(((gH.gaa + gA.gaa) / 2 - 3) / 0.5, -1, 1) * weights.wGoalie, 'Combined GAA');
      }
    } else if (meta.goalie) conf.v -= fx.probableAnnounced ? 8 : 10;
  }
  if (meta.pitcher && teamSide) conf.v -= fx.probableConfirmed ? 0 : fx.probableAnnounced ? 10 : 15;

  if (mk === 'total' && ['nfl', 'ncaaf', 'mlb', 'mls', 'epl', 'ucl', 'laliga', 'seriea', 'bund', 'soccer'].includes(sport) && !g.dome) {
    const wthr = fx.weather;
    if (!wthr) conf.v -= 10;
    else {
      const dir = side === 'over' ? 1 : -1;
      const u = clamp(((wthr.wind || 0) - 12) / 8, 0, 1.5) + ((wthr.pop || 0) >= 60 ? 0.5 : 0) + ((wthr.temp || 70) <= 25 ? 0.25 : 0);
      add(F, 'weather', 'Weather', -dir * u * weights.wWeather, 'Wind, rain, cold');
    }
  }

  conf.v = clamp(conf.v, 5, 100);
  conf.label = conf.v >= 75 ? 'High' : conf.v >= 50 ? 'Medium' : 'Low';
  return { F, conf, modelEdge };
}
