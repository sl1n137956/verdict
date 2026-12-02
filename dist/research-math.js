import { americanToDecimal, expectedValue, formatOdds, impliedProbability } from './engine.js';

const AMOUNT = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const STAKE_WITH_CURRENCY = new RegExp(String.raw`(?:\$\s*(${AMOUNT})|\b(${AMOUNT})\s*(?:dollars?|usd)\b)`, 'i');
const STAKE_WITH_CONTEXT = new RegExp(String.raw`\b(?:bet|wager|stake|risk|put)\s+(?:of\s+)?(${AMOUNT})(?!\d|[.,]\d|\s*%)`, 'i');
const AMERICAN_PRICE = /(?<![\w.,])([+-])\s*(\d{1,3}(?:,\d{3})+|\d+)(?!\d|[.,]\d)/g;
const PROBABILITY = /(?<![\d.])([+-]?\d+(?:\.\d+)?)\s*%/g;
const MONEY = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const showsPayout = /\b(?:pay|pays|payout|pay\s*out|return|returns|to win|to profit|profit|win amount|winnings)\b/;
const showsProbability = /\b(?:break[\s-]*even|implied|probability|win\s+rate|chance)\b/;
const showsExpectedValue = /\b(?:expected\s+(?:value|return|profit)|ev|roi|worth\s+it)\b/;
const describesQuote = /\b(?:explain|means?|convert|decimal|american\s+odds)\b/;
const refersToPrior = /\b(?:that|this|it|same|previous|the parlay|the ticket)\b/;
const buildsTicket = /\b(?:build|make|create|find|give|suggest|pick|recommend|choose)\s+(?:(?:me|us|a|an|the|new|another|safer|safe|high|payout|nba|nfl|nhl|mlb|\d+[- ]leg)\s+){0,6}(?:parlay|combo|ticket)\b/;

const percent = (probability) => `${(probability * 100).toFixed(1)}%`;
const number = (value) => Number(value.replaceAll(',', ''));
const answer = (title, summary, points = []) => ({ title, summary, points, related: [] });
const signedPercent = (value) => value > 0 ? `+${percent(value)}` : percent(value);

function readStake(query) {
  const currency = query.match(STAKE_WITH_CURRENCY);
  const amount = currency?.[1] ?? currency?.[2] ?? query.match(STAKE_WITH_CONTEXT)?.[1];
  return amount === undefined ? null : number(amount);
}

function describePayout(stake, decimal, oddsLabel = '') {
  const payout = stake * decimal;
  return `A winning ${MONEY.format(stake)} stake${oddsLabel ? ` at ${oddsLabel}` : ''} returns ${MONEY.format(payout)} including your stake. The profit is ${MONEY.format(payout - stake)}.`;
}

export function researchMath(question, { previousAnswer } = {}) {
  const query = String(question ?? '').normalize('NFKC').replace(/[−–—]/g, '-').toLowerCase();
  const payoutRequested = showsPayout.test(query);
  const probabilityRequested = showsProbability.test(query);
  const evRequested = showsExpectedValue.test(query);
  const explained = describesQuote.test(query);
  const parlay = /\b(?:parlay|ticket|combo)\b/.test(query);
  const stake = readStake(query);
  const prior = previousAnswer?.ticket;
  const oddsMatches = [...query.matchAll(AMERICAN_PRICE)];
  const shortStakeFollowUp = stake !== null && /^(?:(?:and|what|how)\s+(?:about\s+)?|(?:what\s+)?if i (?:bet|stake|risk|put)\s+)?\s*\$\s*[\d,.]+[\s?!.]*$/.test(query.trim());
  const stakeAndQuote = stake !== null && oddsMatches.length === 1
    && /\bat\s*[+-]\s*\d/.test(query) && query.trim().split(/\s+/).length <= 5;
  const anchoredPayout = prior && (shortStakeFollowUp || ((payoutRequested || evRequested) && refersToPrior.test(query)));
  if ((parlay && buildsTicket.test(query)) || (!payoutRequested && !probabilityRequested && !evRequested && !explained && !shortStakeFollowUp && !stakeAndQuote)) return null;
  if (!oddsMatches.length && !anchoredPayout) return null;
  if (oddsMatches.length > 1) return null;

  const explicit = oddsMatches[0];
  const odds = explicit ? Number(explicit[1] + explicit[2].replaceAll(',', '')) : prior.odds;
  const decimal = explicit ? americanToDecimal(odds) : prior.decimal;
  if (!Number.isFinite(decimal) || decimal <= 1) {
    return answer('Check the odds', 'Enter American odds of +100 or higher, or −100 or lower.');
  }

  const amount = stake ?? (!explicit ? prior.stake : null);
  if (amount !== null && amount !== undefined && (!(amount > 0) || !Number.isFinite(amount * decimal))) {
    return answer('Check the stake', 'Enter a positive dollar amount to calculate the return.');
  }
  const priced = explicit ? formatOdds(odds) : `estimated ${formatOdds(odds)} combined odds`;
  const breakEven = explicit ? impliedProbability(odds) : 1 / decimal;
  const using = explicit ? `At ${priced}` : `Using the previous parlay’s ${priced}`;
  const breakEvenText = `${using}, the break-even win rate is ${percent(breakEven)}.`;

  if (evRequested) {
    const percentages = [...query.matchAll(PROBABILITY)];
    if (!percentages.length) {
      return answer('Expected value needs a win estimate', breakEvenText, [
        'Give me your own win probability, such as “EV at +120 if I win 50% of the time.”',
      ]);
    }
    const probability = Number(percentages[0][1]) / 100;
    if (percentages.length !== 1 || probability < 0 || probability > 1) {
      return answer('Check the win estimate', 'Enter one win probability between 0% and 100%.');
    }
    const value = explicit ? expectedValue(probability, odds) : probability * decimal - 1;
    return answer('Expected value', `Using your ${percent(probability)} win estimate and ${priced}, the expected net return is ${signedPercent(value)} per dollar staked.`, [
      breakEvenText,
      ...(amount ? [`The average net result on a ${MONEY.format(amount)} stake would be ${MONEY.format(value * amount)} under your assumption.`] : []),
    ]);
  }

  if ((payoutRequested || shortStakeFollowUp || stakeAndQuote) && amount) {
    return answer(explicit ? 'Payout estimate' : 'Parlay payout estimate', describePayout(amount, decimal, priced), [
      breakEvenText,
      ...(!explicit ? ['The sportsbook may quote a different combined price for the ticket.'] : []),
    ]);
  }

  return answer(explicit ? `${priced} odds explained` : 'Parlay odds explained', breakEvenText, [
    `The price is ${decimal.toFixed(2)} in decimal odds.`,
    describePayout(amount ?? 100, decimal),
  ]);
}
