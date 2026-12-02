const numberLabel = (value) => value > 0 ? `+${value}` : String(value);

export const MINIMUM_PLAY_ODDS = -150;

export function isPlayableOdds(odds) {
  return Number.isInteger(odds) && (odds >= MINIMUM_PLAY_ODDS && odds <= -100 || odds >= 100 && odds <= 10_000);
}

export function americanToDecimal(odds) {
  const price = Number(odds);
  if (!Number.isFinite(price) || Math.abs(price) < 100) return NaN;
  return price > 0 ? 1 + price / 100 : 1 + 100 / Math.abs(price);
}

export function decimalToAmerican(decimal) {
  const price = Number(decimal);
  if (!Number.isFinite(price) || price <= 1) return NaN;
  return Math.round(price >= 2 ? (price - 1) * 100 : -100 / (price - 1));
}

export function impliedProbability(odds) {
  return 1 / americanToDecimal(odds);
}

export function expectedValue(probability, odds) {
  if (typeof probability !== 'number' || probability < 0 || probability > 1) return NaN;
  return probability * americanToDecimal(odds) - 1;
}

export function formatOdds(odds) {
  const price = Number(odds);
  return Number.isFinite(price) && Math.abs(price) >= 100 ? numberLabel(price) : '–';
}

export function ticketMath(legs, stake = 0) {
  const amount = Number(stake);
  const prices = legs.map((leg) => americanToDecimal(leg.odds));
  const combined = prices.reduce((product, price) => product * price, 1);
  const valid = prices.length > 0 && Number.isFinite(combined) && Number.isFinite(amount * combined) && amount >= 0;
  const gameIds = legs.map((leg) => leg.gameId ?? leg.eventId).filter(Boolean);
  const marketKeys = legs.flatMap((leg) => {
    const gameId = leg.gameId ?? leg.eventId;
    return gameId && leg.marketId ? [`${gameId}/${leg.marketId}`] : [];
  });
  const correlated = new Set(gameIds).size !== gameIds.length;
  const hasConflicts = new Set(marketKeys).size !== marketKeys.length;
  const hasProbabilities = legs.every(({ probability }) => typeof probability === 'number' && probability >= 0 && probability <= 1);
  const decimal = valid ? combined : 1;
  const payout = valid ? amount * decimal : 0;
  const probability = valid && hasProbabilities ? legs.reduce((product, leg) => product * leg.probability, 1) : null;
  return {
    decimal, odds: valid ? decimalToAmerican(decimal) : null, implied: valid ? 1 / decimal : null,
    probability, payout, profit: valid ? payout - amount : 0, correlated, hasConflicts, valid,
    expectedValue: probability !== null && !correlated ? probability * decimal - 1 : null,
    legs: legs.length,
  };
}
