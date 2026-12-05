import { formatOdds, impliedProbability, isPlayableOdds, MINIMUM_PLAY_ODDS } from './engine.js';

export function comparePrice(entry, odds) {
  if (!Number.isInteger(odds) || Math.abs(odds) < 100 || Math.abs(odds) > 10_000) return null;
  const breakEven = impliedProbability(odds);
  const chance = entry?.modelProbability;
  const edge = Number.isFinite(chance) ? chance - breakEven : null;
  const threshold = String(entry?.playableText ?? '').match(/[+−-]\d{3,5}/);
  const playableAt = threshold ? Number(threshold[0].replace('−', '-')) : null;
  if (!isPlayableOdds(odds)) return { breakEven, edge, playableAt, label: 'Pass', reason: `Requires ${formatOdds(MINIMUM_PLAY_ODDS)} or better.` };
  if (edge !== null && edge <= 0) return { breakEven, edge, playableAt, label: 'Pass', reason: 'The price requires a higher win rate than the model projects.' };
  if (playableAt !== null && odds < playableAt) return { breakEven, edge, playableAt, label: 'Pass', reason: 'The quote is worse than the model’s playable price.' };
  return { breakEven, edge, playableAt, label: 'Recheck the model', reason: 'This price check uses the earlier estimate. Current matchup and model checks still apply.' };
}

export function previousMatchup(answer) {
  const quotes = (answer?.related ?? []).filter(entry => entry?.game?.id);
  const ids = new Set(quotes.map(entry => entry.game.id));
  return ids.size === 1 ? quotes[0] : null;
}

export function matchupFollowUp(question, interpreted, entry) {
  if (!entry?.game || interpreted?.ambiguity?.length || interpreted?.teams?.length) return null;
  if (/\b(?:parlays?|props?|payout|risk|stake|of the day|today's best)\b/i.test(question)) return null;
  const price = question.match(/\b(?:at|price|odds(?: of)?)\s*([+−-]\d{3,5})(?![\d.])/i);
  const market = /\b(?:spreads?|handicaps?|puck lines?|run lines?)\b/i.test(question) ? 'spread'
    : /\b(?:totals?|over[ /-]under)\b/i.test(question) ? 'total'
      : /\b(?:money\s*lines?|ml)\b/i.test(question) ? 'moneyline' : null;
  if (price && !market && /\b(?:still|play|bet|good|worth|what if|how about)\b/i.test(question)) {
    const odds = Number(price[1].replace('−', '-'));
    if (comparePrice(entry, odds)) return { entry, odds };
  }
  const spread = market === 'spread' ? question.match(/([+−-]\s*\d{1,2}(?:\.\d+)?)(?![\d.])/) : null;
  const line = spread ? Number(spread[1].replace('−', '-').replace(/\s/g, '')) : undefined;
  return market && /^(?:and\b|what about\b|how about\b|show\b|check\b|the\b|(?:spread|total|money\s*line)\b)/i.test(question.trim())
    ? { entry, market, ...(line === undefined ? {} : { line }) } : null;
}
