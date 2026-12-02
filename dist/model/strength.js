/** Strength 5/5–1/5 and "playable down to" prices. */

import { clamp, playable } from './odds.js';

export function starsFromStrength(str, verdict) {
  if (verdict === 'watch') return 2;
  if (verdict === 'avoid' || verdict === 'none') return 1;
  if (str >= 75) return 5;
  if (str >= 60) return 4;
  return 3;
}

/** Fair-line gap in probability points. 5 at about 4%+, 4 at about 1.8%+, 3 for a marginal or lean gap. */
export function starsFromEdge(edge) {
  const gap = Number(edge);
  if (!Number.isFinite(gap)) return 3;
  if (gap >= 0.04) return 5;
  if (gap >= 0.018) return 4;
  return 3;
}

export function gameStrength(play) {
  const comp = play.conf ?? 70;
  if (play.ms === 'coord') {
    const raw = 44 + Math.min(16, comp * 0.16) + Math.max(0, play.coordEv || play.edge || 0) * 320 + (play.agreeBoost ? 8 : 0);
    return clamp(raw, 35, Math.max(comp, 70));
  }
  const e = play.ms === 'model' ? (play.modelEdge || 0) : (play.edgeSharp ?? play.edge ?? 0);
  const pr = play.ms === 'model' ? (play.modelP ?? play.est ?? 0.5) : (play.est ?? 0.5);
  const raw = 42 + Math.min(18, comp * 0.18) + Math.max(0, e) * 420 + Math.max(0, pr - 0.54) * 90;
  return clamp(raw, 30, comp);
}

export function propStrength(prop) {
  const n = prop.n || 0;
  const l10n = prop.l10n || 0;
  const samp = Math.min(1, (n / 12) * 0.5 + (l10n / 10) * 0.5);
  let cal = 35 + samp * 15;
  if (prop.edge != null) cal += Math.max(0, prop.edge) * 500 + Math.max(0, (prop.pSide || 0) - 0.54) * 100;
  else cal += Math.max(0, (prop.pSide || 0) - 0.5) * 160;
  return clamp(cal, 30, 90);
}

export function playableText(am) {
  if (am == null) return 'Not playable at any price';
  const rounded = Math.round(am);
  const label = rounded > 0 ? `+${rounded}` : String(rounded);
  return `Playable down to ${label}`;
}

export function gamePlayable(nv) {
  return playable(nv, 0.025);
}

export function propPlayable(prop) {
  const over = prop.side === 'over';
  if (prop.comboUnder && prop.side === 'under') {
    let am = playable(prop.pSide, 0);
    if ((prop.minL5 || 0) < 34 && am != null && am < -130) am = -130;
    return am;
  }
  const fair = over ? prop.fairOver : 1 - (prop.fairOver ?? 0.5);
  return playable(fair, over ? 0.03 : 0.02);
}
