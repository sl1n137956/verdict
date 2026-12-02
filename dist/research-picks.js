import { formatOdds, impliedProbability, isPlayableOdds } from './engine.js';
import { liveBookRequest, liveGamePhase, liveRequestedDay, liveRequestedPhase } from './live-analysis.js';

const easternDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const numbers = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const sportNames = {
  ncaaf: ['ncaaf', 'college football'], ncaab: ['ncaab', 'college basketball', 'college hoops', 'march madness'],
  wnba: ['wnba'], mma: ['mma', 'ufc'], tennis: ['tennis', 'atp', 'wta'],
  nba: ['nba', 'basketball'], nfl: ['nfl'], mlb: ['mlb', 'baseball'], nhl: ['nhl', 'hockey'],
  soccer: ['soccer', 'epl', 'premier league', 'mls', 'la liga', 'bundesliga', 'serie a', 'ligue 1', 'champions league'],
};
const popularBooks = ['DraftKings', 'FanDuel', 'BetMGM', 'Caesars', 'bet365', 'Fanatics', 'Pinnacle', 'BetRivers'];
const normalize = (value) => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (value) => normalize(value).replace(/[^a-z0-9]+/g, ' ').trim();
const hasPhrase = (query, phrase) => Boolean(phrase) && ` ${query} `.includes(` ${words(phrase)} `);
const percent = (value) => `${(value * 100).toFixed(1)}%`;

function requestType(query) {
  if (/\b(?:arbitrage|arb|surebet)\b/.test(query)) return null;
  if (/\b(?:value|expected value|positive ev|edge over|mispriced)\b/.test(query)) return 'value';
  if (/\b(?:upsets?|underdogs?|long ?shots?)\b/.test(query)) return 'underdog';
  if (/\b(?:locks?|favou?rites?|safest|most likely|most confident|high(?:est)? confidence|highest (?:win )?(?:probability|chance)|guaranteed (?:pick|bet|winner))\b/.test(query)
    || /\bwho(?: s| is| will)? (?:going to |most likely to )?(?:win|wins|favou?red)\b/.test(query)
    || /\b(?:what (?:should|can) i (?:bet|take|play)|who should i (?:bet on|take|play))\b/.test(query)
    || /\b(?:best|top|strongest)\b.*\b(?:picks?|bets?|plays?|winners?)\b/.test(query)
    || /\b(?:find|show|give)(?: me)?(?: (?:a|some|any))?(?: (?:good|live|in play))? (?:picks?|bets?|plays?)\b/.test(query)
    || /\b(?:any (?:good )?(?:picks?|bets?|plays?)|(?:who|what) do you like)\b/.test(query)
    || /\b(?:what (?:looks|sounds) good|what (?:is|s) (?:good|looking good)|anything (?:good|to play|to bet)|find me something good|give me something to bet)\b/.test(query)) return 'favorite';
  return null;
}

function requestedCount(query) {
  const countPattern = `(\\d{1,2}|${Object.keys(numbers).join('|')})`;
  const match = query.match(new RegExp(`\\b(?:top|give me|show me|find me|list) ${countPattern}\\b`))
    ?? query.match(new RegExp(`\\b${countPattern} (?:\\w+ ){0,2}(?:picks?|bets?|plays?|locks?|underdogs?|favorites?)\\b`));
  if (match) return Math.min(8, Math.max(1, numbers[match[1]] ?? Number(match[1])));
  return /\b(?:lock(?: of the (?:day|night))?|best bet|top pick)\b/.test(query) ? 1 : 3;
}

function chanceFilter(raw) {
  const pattern = /(?:(?:at least|minimum|above|over|greater than|at most|maximum|below|under|less than|no more than)\s+)?(\d{1,3}(?:\.\d+)?)\s*(?:%|percent(?:age)?\b)/g;
  const matches = [...raw.matchAll(pattern)];
  return matches.flatMap((match) => {
    const value = Number(match[1]) / 100;
    if (value < 0 || value > 1) return [];
    const maximum = /^(?:at most|maximum|below|under|less than|no more than)/.test(match[0]);
    const exclusive = /^(?:above|over|greater than|below|under|less than)/.test(match[0]);
    return [{ value, maximum, exclusive }];
  });
}

function passesChanceFilters(probability, filters) {
  return filters.every(({ value, maximum, exclusive }) => maximum
    ? (exclusive ? probability < value : probability <= value)
    : (exclusive ? probability > value : probability >= value));
}

function dayKey(date) {
  const parts = Object.fromEntries(easternDate.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function marketType(query) {
  if (/\b(?:player props?|props?)\b/.test(query)) return 'player-prop';
  if (/\b(?:spreads?|handicaps?|run lines?|puck lines?)\b/.test(query)) return 'spread';
  if (/\b(?:game totals?|totals?|over under)\b/.test(query)) return 'total';
  return /\b(?:moneylines?|money lines?|ml)\b/.test(query) ? 'moneyline' : null;
}

function eligibleGames(query, games, books, now, focusedGame) {
  const day = liveRequestedDay(query, now);
  const sports = Object.entries(sportNames).filter(([, names]) => names.some((name) => hasPhrase(query, name))).map(([sport]) => sport);
  const eligible = games.filter((game) => {
    if (sports.length && !sports.includes(game.sport)) return false;
    if (focusedGame && game.id !== focusedGame) return false;
    if (liveGamePhase(game, now) === 'closed') return false;
    const start = Date.parse(game.startsAt);
    return !day || (game.date ?? (Number.isFinite(start) ? dayKey(new Date(start)) : null)) === day;
  });
  const matchingNames = (game) => [game.away, game.home].filter((team) => {
    const nickname = game.sport === 'soccer' ? '' : words(team?.name).split(' ').at(-1);
    return [team?.name, team?.shortName, nickname].some((name) => hasPhrase(query, name));
  }).length;
  if (/\b(?:vs|versus|against)\b/.test(query)) return eligible.filter((game) => matchingNames(game) === 2);
  const namedMatches = games.filter((game) => matchingNames(game));
  if (!namedMatches.length) {
    const namedTeam = query.match(/\b(?:picks?|bets?|locks?|favorites?|underdogs?|value) (?:on|for) (?:the )?([a-z]+)\b/)?.[1];
    const generalTargets = ['day', 'night', 'slate', 'board', 'week', 'game', 'games', 'market', 'moneyline', 'spread', 'total', 'today', 'tonight', 'tomorrow', 'any', 'all'];
    const recognized = [...generalTargets, ...Object.values(sportNames).flat(), ...popularBooks, ...books.map(book => book.name)];
    if (namedTeam && !recognized.some(target => words(target).split(' ')[0] === namedTeam)) return [];
    return eligible;
  }
  const highest = Math.max(...namedMatches.map(matchingNames));
  return eligible.filter((game) => matchingNames(game) === highest);
}

function formatQuote({ game, market, option, best, probability, breakEven, gap }, type) {
  const matchup = [game.away?.shortName ?? game.away?.name, game.home?.shortName ?? game.home?.name].filter(Boolean).join(' vs ');
  const estimate = type === 'value' ? 'Other books estimate' : 'The market estimates';
  const difference = type === 'value' ? ` Gap of +${(gap * 100).toFixed(1)} percentage points.` : '';
  const status = liveGamePhase(game) === 'in-play' ? ' · In play' : '';
  return `${option.label} · ${matchup} · ${market.label}${status}. ${formatOdds(best.odds)} at ${best.book.name}. ${estimate} ${percent(probability)} after removing margin. Break-even probability is ${percent(breakEven)}.${difference}`;
}

export function researchPicks(question, { games = [], books = [], now = new Date(), gameId } = {}, { liveBestPrice, liveConsensus }) {
  const raw = normalize(question);
  const query = words(raw);
  const type = requestType(query);
  if (!type) return null;

  const titles = { favorite: 'Highest market probabilities', underdog: 'Underdogs ranked by market probability', value: 'Price versus market' };
  const requestedMarket = marketType(query);
  const count = requestedCount(query);
  const filters = chanceFilter(raw);
  const date = now instanceof Date ? now : new Date(now);
  const active = eligibleGames(query, games, books, date, gameId);
  const wantedPhase = liveRequestedPhase(query);
  const pregame = active.filter((game) => liveGamePhase(game, date) === 'upcoming');
  const inPlay = active.filter((game) => liveGamePhase(game, date) === 'in-play');
  const useLive = wantedPhase === 'in-play' || (!wantedPhase && !pregame.length && inPlay.length > 0);
  const selected = useLive ? inPlay : pregame;
  const title = useLive
    ? (type === 'favorite' ? 'In-play market favorites' : type === 'underdog' ? 'In-play underdogs' : 'In-play price comparisons')
    : (type === 'favorite' && count === 1 ? 'Top market favorite' : titles[type]);
  const { book, books: requestedBooks, missing: unavailableBook, missingBooks } = liveBookRequest(question, books);
  if (unavailableBook) {
    return { title: `${unavailableBook} odds unavailable`, summary: `The latest OddsLink snapshot has no quotes from ${unavailableBook}.`, points: [], related: [] };
  }
  const offerBooks = book ? requestedBooks : books;
  const candidates = selected.flatMap((game) => game.markets.flatMap((market) => {
    if (requestedMarket ? market.type !== requestedMarket : !['moneyline', 'spread', 'total'].includes(market.type)) return [];
    // A quarter-line settles in two pieces and has no single break-even probability.
    if (market.type !== 'moneyline' && Number.isFinite(market.line) && !Number.isInteger(market.line * 2)) return [];
    return market.options.flatMap((option) => {
      const best = liveBestPrice(option, offerBooks);
      if (!best || !isPlayableOdds(best.odds)) return [];
      const comparable = books.filter((book) =>
        (type !== 'value' || best.book.id !== book.id)
        && market.options.every((selection) => Number.isFinite(impliedProbability(selection.odds?.[book.id]))));
      if (comparable.length < (type === 'value' ? 2 : 1)) return [];
      const probability = liveConsensus(market, option.id, comparable, game);
      if (!Number.isFinite(probability) || !passesChanceFilters(probability, filters)) return [];
      const breakEven = impliedProbability(best.odds);
      const gap = probability - breakEven;
      if (type === 'favorite' && probability <= 0.5) return [];
      if (type === 'underdog' && (probability >= 0.5 || option.id === 'draw' || best.odds < 100)) return [];
      if (type === 'value' && gap < 0.0005) return [];
      return [{ game, market, option, best, probability, breakEven, gap }];
    });
  })).sort((a, b) => type === 'value' ? b.gap - a.gap : b.probability - a.probability);
  const seen = new Set();
  const related = candidates.filter(({ game }) => {
    if (seen.has(game.id)) return false;
    seen.add(game.id);
    return true;
  }).slice(0, count);

  const limit = related.length < count ? ` Only ${related.length} met the current filters.` : '';
  const timing = !useLive ? '' : wantedPhase === 'in-play'
    ? ' These games are in play, and prices can change quickly.'
    : ' Matching pregame fixtures are unavailable, so these quotes are from games in play. Prices can change quickly.';
  const summaries = {
    favorite: 'Ranked by sportsbook probabilities after removing the margin. These are market estimates and every outcome can lose.',
    underdog: 'Ranked by market-estimated chance among eligible plus-price selections below 50%. These are market estimates and every outcome can lose.',
    value: 'Ranked by the gap between a listed offer’s break-even probability and the no-vig estimate from at least two other books. The gap is a pricing comparison and can change with the quotes.',
  };
  const empty = !selected.length
    ? `The latest OddsLink snapshot has no ${useLive ? 'in-play' : 'pregame'} fixtures matching your request.`
    : book && !selected.some((game) => game.markets.some((market) => (!requestedMarket || market.type === requestedMarket)
      && market.options.some((option) => offerBooks.some((offer) => Number.isFinite(impliedProbability(option.odds?.[offer.id]))))))
      ? `The latest OddsLink snapshot has no matching prices from ${requestedBooks.map(({ name }) => name).join(' or ')} for these fixtures.`
    : type === 'value'
      ? 'No offer at −150 or better cleared the other-book benchmark. The comparison requires two other books quoting every outcome in the same market.'
      : 'No play priced at −150 or better matched the requested market and probability filters.';
  return {
    title,
    summary: related.length ? summaries[type] + timing + limit : empty,
    points: [...related.map((candidate) => formatQuote(candidate, type)),
      ...(missingBooks.length ? [`The snapshot has no quotes from ${missingBooks.join(', ')}.`] : [])],
    related,
  };
}
