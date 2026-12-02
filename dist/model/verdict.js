/** Base verdict from factor score. Settings are the v226 defaults. */

export const SETTINGS = {
  goodFavMin: -250, goodFavMax: -110, avoidFavBelow: -300,
  closeLow: -101, closeHigh: 130, longshotAbove: 200,
  dogMinEdge: 3, neutralTol: 1, avoidJuice: -150, maxJuice: -130,
  goodScore: 3, watchScore: 1.5, dogGoodScore: 5, dogMinFactors: 3, minConfGood: 60,
};

const RANK = { good: 4, watch: 3, none: 2, avoid: 1, started: 0 };

export function factorScore(F) {
  const score = F.reduce((sum, row) => sum + row.pts, 0);
  const pos = F.filter(row => row.pts >= 0.5).length;
  const strong = F.filter(row => row.key !== 'price' && row.pts >= 0.75).length;
  return { score, pos, strong };
}

function call(verdict, reason) {
  return { verdict, reason };
}

export function judgeSide(g, mk, sd, built, settings = SETTINGS) {
  if (g.started) return call('started', 'Game started');
  const { F, conf, modelEdge } = built;
  const { score, pos, strong } = factorScore(F);
  const p = +sd.best.price;
  const edgeOk = (modelEdge == null || modelEdge * 100 >= -1) && (sd.edge == null || sd.edge * 100 >= -1);
  const dogEdge = (modelEdge != null && modelEdge * 100 >= settings.dogMinEdge) || (sd.edge != null && sd.edge * 100 >= settings.dogMinEdge);
  let out;
  if (mk === 'ml') {
    if (p < settings.avoidFavBelow) out = call('avoid', 'Extreme favorite');
    else if (sd.heavy) out = call('avoid', 'The line moved hard against this side');
    else if (p > settings.longshotAbove && !dogEdge) out = call('avoid', 'Longshot without enough edge');
    else if (p >= settings.goodFavMin && p <= settings.goodFavMax) {
      if (score >= settings.goodScore && pos >= 2 && !sd.adverse && edgeOk && conf.v >= settings.minConfGood) out = call('good', 'Favorite in range with support');
      else if (score >= settings.watchScore) out = call('watch', 'Favorite is close, not clear');
      else out = call('none', 'No edge');
    } else if (p > 0 || sd.side === 'draw') {
      if (sd.side !== 'draw' && score >= settings.dogGoodScore && strong >= settings.dogMinFactors && dogEdge && !sd.adverse && conf.v >= 70) out = call('good', 'Underdog clears the bar');
      else if (score >= settings.watchScore) out = call('watch', 'Underdog is only a watch');
      else out = call('none', 'No edge');
    } else if (score >= settings.watchScore) out = call('watch', 'Price is outside the preferred range');
    else out = call('none', 'No edge');
  } else {
    if (p < settings.avoidJuice) out = call('avoid', 'Juice is past −150');
    else if (sd.heavy) out = call('avoid', 'The line moved hard against this side');
    else if (score >= settings.goodScore && pos >= 2 && !sd.adverse && p >= settings.maxJuice && conf.v >= settings.minConfGood && (sd.edge == null || sd.edge * 100 >= -1)) out = call('good', 'Spread or total clears the bar');
    else if (score >= settings.watchScore) out = call('watch', 'Not enough to bet');
    else out = call('none', 'No edge');
  }
  if (out.verdict !== 'avoid' && score <= -2.5) out = call('avoid', 'Factors strongly against');
  return { ...out, score, pos, strong, modelEdge, conf };
}

export function rankPlay(play) {
  return RANK[play.verdict] ?? 0;
}

/** Highest rank, then score, becomes the play for that market. */
export function chooseSide(plays) {
  return [...plays].sort((a, b) => rankPlay(b) - rankPlay(a) || (b.score || 0) - (a.score || 0))[0] || null;
}
