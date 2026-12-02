/** Player-prop model, market anchor, pause, and shadow lock rules. */

import { clamp, imp, propsPairOk, priceOk, HARD_FLOOR, PROPS_PAUSE_AT } from './odds.js';

export const PROP_KINDS = ['pts', 'reb', 'ast', 'threes', 'pra', 'pr', 'pa', 'ar', 'stl', 'blk', 'tov', 'sog', 'saves', 'goals', 'hpts', 'pass_yds', 'rush_yds', 'rec_yds', 'rec'];
export const COMBO = new Set(['pra', 'pr', 'pa']);
export const PROP_V2_SKIP = { nba: ['pts'] };
export const PROP_BET_MIN = 0.60;
export const PROP_WATCH_MIN = 0.54;
export const THRESHOLD_STEPS = [0.56, 0.58, 0.60, 0.62, 0.64, 0.66];

const ESPN_KIND = [
  [/points\s*\+\s*rebounds\s*\+\s*assists/i, 'pra'],
  [/points\s*\+\s*rebounds/i, 'pr'],
  [/points\s*\+\s*assists/i, 'pa'],
  [/assists\s*\+\s*rebounds|rebounds\s*\+\s*assists/i, 'ar'],
  [/3-point|made threes|three point/i, 'threes'],
  [/rebounds/i, 'reb'],
  [/assists/i, 'ast'],
  [/steals/i, 'stl'],
  [/blocks/i, 'blk'],
  [/turnovers/i, 'tov'],
  [/shots on goal/i, 'sog'],
  [/saves/i, 'saves'],
  [/passing yards/i, 'pass_yds'],
  [/rushing yards/i, 'rush_yds'],
  [/receiving yards/i, 'rec_yds'],
  [/receptions/i, 'rec'],
  [/goals/i, 'goals'],
  [/points/i, 'pts'],
];

export function mapPropKind(name) {
  const text = String(name || '');
  const yes = /\byes\b/i.test(text) ? 1 : 0;
  if (/milestone/i.test(text) || yes) return { kind: null, alt: 1, yes };
  for (const [pattern, kind] of ESPN_KIND) {
    if (pattern.test(text)) return { kind, alt: /alt|milestone/i.test(text) ? 1 : 0, yes: 0 };
  }
  return { kind: null, alt: 0, yes: 0 };
}

export function propFeatures(rows, kind, line, home) {
  const usable = (rows || []).filter(row => row.minutes == null || row.minutes >= 8);
  const sorted = [...usable].sort((a, b) => b.starts - a.starts);
  const n = sorted.length;
  const l10 = sorted.slice(0, 10);
  const l5 = sorted.slice(0, 5);
  const avg = list => list.length ? list.reduce((sum, row) => sum + row.value, 0) / list.length : null;
  const hit = list => list.length ? list.filter(row => row.value > line).length / list.length : null;
  const l5vals = l5.map(row => row.value);
  const l5mean = avg(l5);
  const l5sd = l5vals.length > 1 && l5mean != null
    ? Math.sqrt(l5vals.reduce((sum, value) => sum + (value - l5mean) ** 2, 0) / (l5vals.length - 1))
    : 0;
  const minL5 = avg(l5.map(row => ({ value: row.minutes })).filter(row => row.value != null));
  const minSeason = avg(sorted.map(row => ({ value: row.minutes })).filter(row => row.value != null));
  const same = sorted.filter(row => row.home === home);
  const h2h = sorted.filter(row => row.h2h);
  return {
    n, kind, line,
    l10n: l10.length, l10hit: hit(l10), l10avg: avg(l10),
    l5n: l5.length, l5hit: hit(l5), l5avg: avg(l5), l5sd,
    seasonAvg: avg(sorted), seasonHit: hit(sorted),
    minL5, minSeason,
    minDeltaPct: minL5 != null && minSeason ? (minL5 - minSeason) / minSeason : 0,
    splitN: same.length, splitHit: same.length >= 4 ? hit(same) : null,
    h2hN: h2h.length, h2hHit: h2h.length >= 2 ? hit(h2h) : null,
    rest: sorted[0] ? (Date.now() - sorted[0].starts) / 86400000 : null,
  };
}

export function estimateProp(feat) {
  if (!feat) return null;
  let p = 0.5;
  if (feat.l10hit != null) p += clamp((feat.l10hit - 0.5) * 0.20, -0.08, 0.08);
  if (feat.l5avg != null) p += clamp((feat.l5avg - feat.line) / Math.max(8, feat.line) * 0.15, -0.06, 0.06);
  if (feat.minDeltaPct != null) p += clamp(feat.minDeltaPct * 0.12, -0.05, 0.05);
  if ((feat.splitN || 0) >= 4 && feat.splitHit != null) p += clamp((feat.splitHit - 0.5) * 0.10, -0.04, 0.04);
  if (feat.rest != null && feat.rest <= 1) p -= 0.025;
  if ((feat.h2hN || 0) >= 2 && feat.h2hHit != null) p += clamp((feat.h2hHit - 0.5) * 0.08, -0.03, 0.03);
  if (feat.l5sd > 0.45 * feat.line) p = 0.5 + (p - 0.5) * 0.7;
  return clamp(p, 0.35, 0.72);
}

export function anomalyCheck(segment) {
  const n = segment.n || 0;
  if (n < 15) return false;
  const roi = segment.roi || 0;
  const wr = segment.hit || 0;
  if (roi > 0.35 || wr > 0.72) return true;
  if (segment.kind === 'reb' && roi > 0.25) return true;
  return false;
}

export function rejectPropQuote(row, main) {
  if (row?.alt || row?.yes || row?.milestone || row?.main === false) return row?.yes ? 'yes' : 'alt';
  if (!priceOk(row.price)) return 'invalid price';
  if (row.alt && row.price > 2500) return 'alt price';
  if (row.kind === 'reb' && row.side === 'over' && row.line <= 3.5 && row.price > -200) return 'corrupt rebound milestone';
  if (row.alt && row.side === 'over' && row.open != null && row.open >= row.line + 2 && row.price > -180) return 'milestone open vs line';
  if (main && row.line !== main.line) {
    const mip = imp(main.over);
    const ip = imp(row.price);
    if (mip == null || ip == null) return 'ladder';
    if (row.side === 'over') {
      if (row.line < main.line && ip < mip - 0.02) return 'ladder';
      if (row.line <= main.line - 1.5 && ip < Math.min(0.85, mip + 0.05)) return 'ladder';
      if (row.line > main.line && ip > mip + 0.02) return 'ladder';
    } else {
      const mipU = imp(main.under);
      if (mipU == null) return 'ladder';
      if (row.line > main.line && ip < mipU - 0.02) return 'ladder';
      if (row.line < main.line && ip > mipU + 0.02) return 'ladder';
    }
  }
  return '';
}

/**
 * v160 market-anchored prop decision. Returns a watch while props are paused.
 */
export function decideProp(input, { paused = true, now = Date.now() } = {}) {
  const { overPrice, underPrice, feat, sport, kind, spreadRisk, b2b, lineOpen, line } = input;
  if (input.alt || input.yes || input.milestone || input.main === false) {
    return { verdict: 'none', reason: 'Alt and milestone lines are not picks', alt: 1, yes: input.yes ? 1 : 0, shadow: false };
  }
  if (!propsPairOk(overPrice, underPrice)) return { verdict: 'none', reason: 'No two-way DraftKings price' };
  const fairOver = imp(overPrice) / (imp(overPrice) + imp(underPrice));
  const estOver = estimateProp(feat);
  const inPocket = (feat?.minL5 >= 34 || (underPrice >= -130 && underPrice <= -120))
    && lineOpen != null && line === lineOpen
    && !b2b;
  const lean = COMBO.has(kind) ? (inPocket ? 0.040 : 0.028) : 0;
  let pOver = clamp(fairOver + clamp(((estOver ?? 0.5) - 0.5) * 0.25, -0.04, 0.04) - lean, 0.02, 0.98);
  if (spreadRisk === 'high') pOver -= 0.02;
  else if (spreadRisk === 'medium') pOver -= 0.01;
  pOver = clamp(pOver, 0.02, 0.98);
  const side = pOver >= 0.5 ? 'over' : 'under';
  const pSide = side === 'over' ? pOver : 1 - pOver;
  const fairSide = side === 'over' ? fairOver : 1 - fairOver;
  const dk = side === 'over' ? overPrice : underPrice;
  const best = input.bestPrice ?? dk;
  const xb = fairSide - imp(best);
  const playerLeansOther = estOver != null && ((side === 'over' && estOver < 0.48) || (side === 'under' && estOver > 0.52));
  const dataOk = (feat?.n || 0) >= 8 && (feat?.l10n || 0) >= 5 && priceOk(dk) && dk >= HARD_FLOOR;
  const skipped = (PROP_V2_SKIP[sport] || []).includes(kind);
  let verdict = 'none';
  let reason = 'No edge';
  const marketPick = (side === 'over' ? xb >= 0.03 : xb >= 0.02) && !playerLeansOther;
  const pocketPick = COMBO.has(kind) && side === 'under' && inPocket && pSide - imp(dk) > 0;
  if (!dataOk) reason = 'Not enough games';
  else if (skipped) reason = 'NBA points are not a pick';
  else if (marketPick || pocketPick) {
    verdict = 'good';
    reason = pocketPick ? 'Combo under in the pocket' : 'Price beats the fair chance';
  } else if (pSide >= PROP_WATCH_MIN) {
    verdict = 'watch';
    reason = 'Close, not a bet';
  }
  if (verdict === 'good' && pSide - imp(dk) <= 0) {
    verdict = 'watch';
    reason = "Not a Bet: you'd overpay";
  }
  const pausedNow = paused || now >= PROPS_PAUSE_AT;
  if (verdict === 'good' && pausedNow) {
    verdict = 'watch';
    reason = 'Props paused — tracking in shadow';
  }
  return {
    verdict, reason, side, pOver, pSide, fairOver, fairSide, dk, xb, estOver, inPocket,
    shadow: pausedNow && (marketPick || pocketPick) && dataOk && !skipped,
    kind, alt: input.alt ? 1 : 0, yes: input.yes ? 1 : 0,
  };
}

export function shadowLockEligible(mins) {
  return mins >= -1 && mins <= 30;
}

export { PROPS_PAUSE_AT };
