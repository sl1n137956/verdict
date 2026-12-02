import { americanToDecimal, formatOdds } from './engine.js';

const MONEY = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const NUMERIC = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?|\.\d{1,2}`;
const WORD_VALUES = new Map([
  ...'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
    .split(' ').map((word, index) => [word, index]),
  ...'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((word, index) => [word, 20 + index * 10]),
]);
const AMOUNT_WORD = ['a', 'and', 'half', 'quarter', 'hundred', 'thousand', ...WORD_VALUES.keys()].join('|');
const WORD_NUMBER = `(?:(?:${AMOUNT_WORD})[\\s-]+){0,7}(?:${AMOUNT_WORD})`;
const DOLLAR_PREFIX = new RegExp(String.raw`(?:\$\s*|\busd\s+)(${NUMERIC})(?!\d|[.,]\d)`, 'g');
const MONEY_WORDS = new RegExp(String.raw`(?<![\w.,+-])(${NUMERIC}|${WORD_NUMBER})\s+(?:dollars?|bucks?|usd)\b(?:\s+and\s+(${NUMERIC}|${WORD_NUMBER})\s+cents?\b)?`, 'g');
const STAKE_WITH_VERB = new RegExp(String.raw`\b(?:bet(?:ting)?|wager(?:ing)?|risk(?:ing)?|stak(?:e|ing)|put(?:ting)?)\s+(?:of\s+)?(${NUMERIC}|(?:${WORD_NUMBER}))\s+on\b`, 'g');
const BET_VERB = /\b(?:bet(?:ting)?|wager(?:ing)?|risk(?:ing)?|stak(?:e|ing)|put(?:ting)?|back(?:ing)?|lay(?:ing)?)\b/;
const PAYOUT_WORDS = /\b(?:pay(?:s|out)?|paid|cash out|pays? back|return(?:s|ed)?|winnings|profit|to win|win for|would i win|do i win|i get back|how much (?:would|could|do) i (?:get|win|make))\b/;
const PARLAY_OR_EV = /\b(?:parlays?|sgp|combo|teaser|round robin|hedg(?:e|ing)|expected value|roi|ev)\b/;
const AMERICAN_QUOTE = /(?<![\w.,])[+\-]\s*(?:[1-9]\d{2,}|[1-9]\d{0,2}(?:,\d{3})+)(?!\d|[.,]\d)/;
const EXPLICIT_MARKET = /\b(?:moneylines?|money lines?|ml|spread|handicap|run line|puck line|total|over|under|props?|rebounds|assists|passing yards|rushing yards|receiving yards)\b/;
const WIN_MARKET = /\b(?:to (?:win|beat|take the game)|win outright|straight up|who (?:wins|takes it|comes out on top)|chances? (?:of|to) win(?:ning)?|odds (?:of|on) (?:winning|a win))\b/;
const SPREAD_MARKET = /\b(?:spread|run line|puck line|handicap|cover(?:s|ing)?|giving|laying|getting)\b/;
const TOTAL_MARKET = /\b(?:totals?|over|under|combined (?:score|points|goals|runs)|(?:score|points|goals|runs) combined)\b/;
const BOTH_OUTCOMES = /\b(?:both (?:sides|teams)|either (?:side|team)|each (?:outcome|selection|side|team)|compare (?:the )?payouts)\b/;
const GENERIC_TEAM_WORDS = new Set(['city', 'united', 'club', 'town', 'state', 'academy', 'team', 'women', 'country']);

function inputText(value) {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[−–—]/g, '-').toLowerCase();
}

function words(value) {
  return inputText(value).replace(/[^a-z0-9]+/g, ' ').trim();
}

function includes(query, phrase) {
  return Boolean(phrase) && ` ${query} `.includes(` ${phrase} `);
}

function parseAmount(value) {
  if (/^[\d.,]+$/.test(value)) return Number(value.replaceAll(',', ''));
  let amount = 0;
  let group = 0;
  const parts = value.split(/[\s-]+/).filter(part => part !== 'and');
  const last = parts.at(-1);
  const fraction = last === 'half' ? 0.5 : last === 'quarter' ? 0.25 : 0;
  if (fraction) {
    parts.pop();
    if (parts.at(-1) === 'a') parts.pop();
  }
  for (const part of parts) {
    if (part === 'hundred') group = (group || 1) * 100;
    else if (part === 'thousand') {
      amount += (group || 1) * 1_000;
      group = 0;
    } else if (part !== 'a') group += WORD_VALUES.get(part);
  }
  return amount + group + fraction;
}

function readStake(query) {
  const matches = [
    ...query.matchAll(DOLLAR_PREFIX),
    ...query.matchAll(MONEY_WORDS),
    ...query.matchAll(STAKE_WITH_VERB),
  ];
  if (!matches.length) return null;
  const amounts = new Map();
  for (const match of matches) {
    const before = query.slice(0, match.index);
    if (/(?:^|\s)(?:negative|minus)\s*$|[-+]\s*$/.test(before)) continue;
    const value = parseAmount(match[1]) + (match[2] ? parseAmount(match[2]) / 100 : 0);
    const previous = amounts.get(value);
    if (!previous || previous[0].length < match[0].length) amounts.set(value, match);
  }
  if (amounts.size !== 1) return null;
  const [[amount, match]] = amounts;
  const cents = Math.round(amount * 100);
  return amount > 0 && Number.isSafeInteger(cents) ? { amount: cents / 100, match } : null;
}

function spreadLine(query) {
  const line = query.match(/\b(?:plus|minus|getting|giving|laying)\s+(\d{1,2}(?:\.\d+)?)(?!\d|[.,]\d|\s*%)/)
    ?? query.match(/(?<![\w.])([+-]\s*\d{1,2}(?:\.\d+)?)(?!\d|[.,]\d|\s*%)/)
    ?? query.match(/\bspread\s+(?:of\s+)?([+-]?\d{1,2}(?:\.\d+)?)(?!\d|[.,]\d|\s*%)/);
  if (!line) return null;
  const number = Number(line[1].replace(/\s+/g, ''));
  return /^(?:minus|giving|laying)\b/.test(line[0]) ? -number : number;
}

function totalLine(query) {
  const line = query.match(/\b(over|under)\s+(\d+(?:\.\d+)?)(?!\d|[.,]\d)/);
  return line ? { side: line[1], value: Number(line[2]) } : null;
}

function shortPayoutQuestion(query, stake) {
  const start = stake.match.index;
  const remaining = words(query.slice(0, start) + ' ' + query.slice(start + stake.match[0].length));
  const shortFollowUp = /^(?:and(?: for| with)?|what about|how about|(?:what )?if i (?:put|bet|stake|risk)|with|for)?(?: on (?:it|that|this))?(?: (?:instead|now))?$/;
  const payoutFollowUp = /^(?:so )?(?:what (?:would|does|do|will) (?:it|that|i) (?:pay(?: out)?|win|get(?: back)?|make)|how much (?:would|does|do|will) (?:it|that|i) (?:pay(?: out)?|win|get(?: back)?|make)|what (?:is|s) (?:the|my) (?:payout|return|profit))(?: (?:on|for|with|at|if i put|if i bet|if i stake|if i risk))?(?: on (?:it|that|this)| if (?:it|that) (?:wins|hits))?(?: (?:instead|now))?$/;
  return shortFollowUp.test(remaining) || payoutFollowUp.test(remaining);
}

function exactMarketLookup({ game, market, option }) {
  if (market.type === 'total' && /^(?:over|under)$/.test(option.side ?? option.id) && Number.isFinite(option.line ?? market.line)) {
    return `${game.away.name} vs ${game.home.name} total ${option.side ?? option.id} ${option.line ?? market.line}`;
  }
  const team = game[option.id]?.name;
  if (market.type === 'spread' && team && Number.isFinite(option.line)) return `${team} spread ${option.line}`;
  if (market.type === 'moneyline' && team) return `${team} to win moneyline`;
  if (market.type === 'moneyline' && option.id === 'draw') return `${game.away.name} vs ${game.home.name} to draw moneyline`;
  return '';
}

export function priorPayoutQuote(question, previousAnswer) {
  const query = inputText(question);
  if (PARLAY_OR_EV.test(query) || AMERICAN_QUOTE.test(query) || previousAnswer?.ticket || previousAnswer?.related?.length !== 1) return null;
  const stake = readStake(query);
  const entry = previousAnswer.related[0];
  const lookup = exactMarketLookup(entry);
  if (!stake || !lookup || !shortPayoutQuestion(query, stake)) return null;
  return { stake: stake.amount, lookup, entry };
}

export function inferResearchQuestion(question, { previousAnswer } = {}) {
  const query = inputText(question);
  if (PARLAY_OR_EV.test(query) || AMERICAN_QUOTE.test(query)) return question;
  const prior = priorPayoutQuote(question, previousAnswer);
  if (prior) {
    const book = prior.entry.best?.book?.name;
    return `If I put ${MONEY.format(prior.stake)} on ${prior.lookup}${book ? ` at ${book}` : ''}, what would it pay?`;
  }

  const combinedGame = /\b(?:both teams|combined|the game)\b/.test(query);
  const spokenTotal = query.match(/\b(more|less|higher|lower|fewer|greater)\s+than\s+(\d+(?:\.\d+)?)(?:\s+combined)?(?:\s+(?:points|runs|goals))?(?:\s+combined)?\b/);
  if (combinedGame && spokenTotal) {
    const direction = ['more', 'higher', 'greater'].includes(spokenTotal[1]) ? 'over' : 'under';
    return query.replace(spokenTotal[0], `${direction} ${spokenTotal[2]}`);
  }

  const spread = spreadLine(query);
  if (!TOTAL_MARKET.test(query) && spread !== null && !/\bspread\s+(?:of\s+)?[+-]?\d/i.test(query)) {
    return `${question} spread ${spread}`;
  }
  if (!EXPLICIT_MARKET.test(query)) {
    if (SPREAD_MARKET.test(query)) return `${question} spread`;
    if (WIN_MARKET.test(query)) return `${question} moneyline`;
  }
  return question;
}

function teamTerms(team) {
  const names = [words(team?.name), words(team?.shortName)];
  const last = names[0].split(' ').at(-1);
  if (last.length >= 4 && !GENERIC_TEAM_WORDS.has(last)) names.push(last);
  return [...new Set(names.filter(Boolean))];
}

function wantsOption(query, text, { game, market, option }) {
  if (market.type === 'total') {
    const line = totalLine(query);
    const side = line?.side ?? text.match(/\b(over|under)\b/)?.[1];
    const namesGame = [game.away, game.home].some(team => teamTerms(team).some(term => includes(text, term)));
    return namesGame && side === (option.side ?? option.id)
      && (!line || line.value === (option.line ?? market.line));
  }
  if (option.id === 'draw') return /\b(?:to draw|on (?:the )?draw|on (?:the )?tie)\b/.test(text)
    && [game.away, game.home].some(team => teamTerms(team).some(term => includes(text, term)));
  const terms = teamTerms(game[option.id]);
  const opponent = option.id === 'away' ? game.home : game.away;
  if (!terms.some(term => includes(text, term))) return false;
  if (market.type === 'spread') {
    const line = spreadLine(query);
    if (line !== null && option.line !== line) return false;
  }
  if (!teamTerms(opponent).some(term => includes(text, term))) return true;
  return terms.some(term => includes(text, `on ${term}`) || includes(text, `on the ${term}`)
    || includes(text, `${term} to win`) || includes(text, `${term} to beat`) || includes(text, `${term} to cover`));
}

function describePayout({ market, option, best }, stake) {
  const decimal = americanToDecimal(best.odds);
  if (!Number.isFinite(decimal * stake)) return null;
  const total = MONEY.format(stake * decimal);
  const profit = MONEY.format(stake * (decimal - 1));
  const line = market.type === 'moneyline' ? ` (${market.label})` : '';
  return `A winning ${MONEY.format(stake)} stake on ${option.label}${line} at ${formatOdds(best.odds)} with ${best.book.name} returns ${total} including your stake, for ${profit} profit.`;
}

export function includeQuotedStake(question, answer) {
  if (answer?.ticket || !answer?.related?.length) return answer;
  const query = inputText(question);
  if (PARLAY_OR_EV.test(query) || AMERICAN_QUOTE.test(query) || !(PAYOUT_WORDS.test(query) || BET_VERB.test(query))) return answer;
  const stake = readStake(query);
  if (!stake) return answer;
  const text = words(query);
  const type = TOTAL_MARKET.test(query) ? 'total' : SPREAD_MARKET.test(query) || spreadLine(query) !== null ? 'spread' : 'moneyline';
  const entries = answer.related.filter(({ market, best, option }) => market.type === type && best?.book?.name && Number.isFinite(americanToDecimal(best.odds))
    && option?.label);
  const selection = entries.filter(entry => wantsOption(query, text, entry));
  if (selection.length === 1) {
    const summary = describePayout(selection[0], stake.amount);
    if (summary) return { ...answer, summary, related: selection, quotedPayout: true };
  }

  const bothSides = BOTH_OUTCOMES.test(query) && entries.length > 1 && entries.length <= 3
    && entries.every(entry => entry.game.id === entries[0].game.id && entry.market.id === entries[0].market.id)
    && [entries[0].game.away, entries[0].game.home].some(team => teamTerms(team).some(term => includes(text, term)));
  const candidates = bothSides ? entries : selection.length > 1 && selection.length <= 3
    && selection.every(entry => entry.game.id === selection[0].game.id) ? selection : [];
  if (!candidates.length || new Set(candidates.map(({ market, option }) => `${market.id}|${option.id}`)).size !== candidates.length) return answer;
  const payouts = candidates.map(entry => describePayout(entry, stake.amount)).filter(Boolean);
  return payouts.length === candidates.length ? {
    ...answer,
    summary: `Here’s what a ${MONEY.format(stake.amount)} stake would return if each listed selection won.`,
    points: [...payouts, ...(answer.points ?? [])],
    related: candidates,
    quotedPayout: true,
  } : answer;
}
