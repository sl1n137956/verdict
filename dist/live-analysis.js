import { americanToDecimal, impliedProbability, formatOdds, isPlayableOdds } from './engine.js';

const percent = (value) => `${(value * 100).toFixed(1)}%`;
const clean = (value) => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (value) => clean(value).replace(/[^a-z0-9]+/g, ' ').trim();
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const includes = (query, value) => {
  const phrase = words(value);
  return Boolean(phrase) && ` ${query} `.includes(` ${phrase} `);
};

export function liveBestPrice(option, books = []) {
  let best = null;
  for (const book of books) {
    const odds = Number(option.odds?.[book.id]);
    const decimal = americanToDecimal(odds);
    if (Number.isFinite(decimal) && (!best || decimal > best.decimal)) best = { book, odds, decimal };
  }
  return best;
}

function expectedOutcomes(market, game) {
  if (Number.isInteger(market.outcomeCount)) return market.outcomeCount;
  return market.type === 'moneyline' && (game?.sport === 'soccer' || market.options.some(({ id, label }) => id === 'draw' || words(label) === 'draw')) ? 3 : 2;
}

export function liveConsensus(market, optionId, books = [], game) {
  const index = market.options.findIndex(({ id }) => id === optionId);
  if (index < 0 || market.options.length !== expectedOutcomes(market, game)) return null;
  const probabilities = books.flatMap((book) => {
    const implied = market.options.map((option) => impliedProbability(option.odds?.[book.id]));
    if (implied.some((probability) => !Number.isFinite(probability))) return [];
    return [implied[index] / implied.reduce((total, probability) => total + probability, 0)];
  });
  return probabilities.length ? probabilities.reduce((total, probability) => total + probability, 0) / probabilities.length : null;
}

export function matchupWinSignal(game, books, { context, exchange } = {}) {
  const market = game.markets?.find(({ type }) => type === 'moneyline');
  const primary = Object.fromEntries((market?.options ?? []).flatMap(option => {
    const price = liveBestPrice(option, books);
    return price ? [[option.id, { odds: price.odds, book: price.book.name }]] : [];
  }));
  const espn = game.inPlay ? null : context?.espnMoneyline ?? game.espnMoneyline;
  const backup = Object.fromEntries(Object.entries(espn?.prices ?? {}).map(([side, odds]) =>
    [side, { odds, book: espn.book + ' via ESPN' }]));
  const prices = { ...backup, ...primary };
  const chances = market?.options.map(({ id }) => [id, liveConsensus(market, id, books, game)]) ?? [];
  if (chances.length && chances.every(([, chance]) => Number.isFinite(chance))) {
    return { chances: Object.fromEntries(chances), prices, source: 'Sportsbook consensus' };
  }
  const implied = Object.entries(backup).map(([side, { odds }]) => [side, impliedProbability(odds)]);
  if (implied.length && implied.every(([, chance]) => Number.isFinite(chance))) {
    const sum = implied.reduce((total, [, chance]) => total + chance, 0);
    return { chances: Object.fromEntries(implied.map(([side, chance]) => [side, chance / sum])), prices, source: espn.book + ' via ESPN' };
  }
  if (exchange) return { ...exchange, prices };
  if (!game.inPlay && context?.prediction && game.sport !== 'soccer') {
    return { chances: context.prediction, prices, source: 'ESPN model' };
  }
  const quoted = Object.entries(primary).filter(([, { odds }]) => Number.isFinite(impliedProbability(odds)));
  if (quoted.length === 1) {
    const [[side, quote]] = quoted;
    return { chances: { [side]: impliedProbability(quote.odds) }, prices, source: quote.book + ' implied', impliedOnly: true };
  }
  return { chances: {}, prices, source: '' };
}

export function liveArbitrage(games = [], books = []) {
  if (books.length < 2) return [];
  return games.flatMap((game) => game.markets.flatMap((market) => {
    if (!['moneyline', 'spread', 'total', 'player-prop'].includes(market.type)) return [];
    if (market.options.length !== expectedOutcomes(market, game)) return [];
    // Quarter-lines settle in two pieces and are excluded from this simple two-way calculation.
    if (market.type !== 'moneyline' && [market.line, ...market.options.map(({ line }) => line)]
      .some((line) => line != null && Number.isFinite(Number(line)) && !Number.isInteger(Number(line) * 2))) return [];
    const prices = market.options.map((option) => ({ option, best: liveBestPrice(option, books) }));
    if (prices.some(({ best }) => !best || !isPlayableOdds(best.odds)) || new Set(prices.map(({ best }) => best.book.id)).size < 2) return [];
    const total = prices.reduce((sum, { best }) => sum + 1 / best.decimal, 0);
    if (total >= 1 - 1e-9) return [];
    return [{
      game, market, profit: 1 / total - 1,
      prices: prices.map(({ option, best }) => ({ option, best, stakeShare: 1 / (best.decimal * total) })),
    }];
  })).sort((first, second) => second.profit - first.profit);
}

const sportAliases = {
  ncaaf: ['ncaaf', 'college football'], ncaab: ['ncaab', 'college basketball', 'college hoops'], wnba: ['wnba'], mma: ['mma', 'ufc'], tennis: ['tennis', 'atp', 'wta'],
  nba: ['nba', 'basketball'], nfl: ['nfl'], mlb: ['mlb', 'baseball'],
  nhl: ['nhl', 'hockey'], soccer: ['soccer', 'premier league', 'epl', 'mls', 'la liga', 'bundesliga', 'serie a', 'ligue 1', 'champions league'],
};
const popularBooks = [
  'DraftKings', 'FanDuel', 'BetMGM', 'Caesars', 'bet365', 'ESPN BET', 'Fanatics', 'Pinnacle',
  'BetRivers', 'Hard Rock Bet', 'Circa', 'theScore Bet', 'PointsBet', 'Bovada', 'BetOnline', 'BetUS',
  'SuperBook', 'Betway', 'William Hill', 'Sports Interaction', 'Unibet',
];
const marketAliases = {
  'player-prop': ['player prop', 'player props', 'props', 'rebounds', 'assists', 'passing yards', 'rushing yards', 'receiving yards'],
  spread: ['spread', 'spreads', 'run line', 'puck line', 'handicap'],
  total: ['total', 'totals', 'over under', 'o u', 'over', 'under'],
  moneyline: ['moneyline', 'moneylines', 'money line', 'money lines', 'ml', '1x2', 'winner', 'to win'],
};
const response = (title, summary, points = [], related = []) => ({ title, summary, points, related });

export function liveGamePhase(game, now = Date.now()) {
  const status = words(game.status);
  if (['started', 'final', 'closed', 'ended', 'canceled', 'cancelled', 'postponed', 'completed'].includes(status)) {
    return 'closed';
  }
  if (game.inPlay || ['in play', 'live', 'in progress'].includes(status)) return 'in-play';
  const startsAt = Date.parse(game.startsAt);
  return Number.isFinite(startsAt) && startsAt < Number(now) ? 'closed' : 'upcoming';
}

export function liveRequestedPhase(query) {
  if (/\b(?:pre ?game|upcoming only|before (?:kickoff|tipoff|the game))\b/.test(query)) return 'upcoming';
  if (/\b(?:in play|in game|live|ongoing|currently playing)\b/.test(query)) return 'in-play';
  return null;
}

function dateKey(date) {
  const parts = Object.fromEntries(dateFormat.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function liveRequestedDay(query, now = Date.now()) {
  const today = dateKey(now);
  if (/\btomorrow\b/.test(query)) {
    const tomorrow = new Date(`${today}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    return tomorrow.toISOString().slice(0, 10);
  }
  return /\b(?:today|tonight|this evening|of the day|of the night)\b/.test(query) ? today : null;
}

export function liveBookRequest(question, books) {
  const query = words(question);
  const matched = books.filter(({ name }) => includes(query, name));
  const missingBooks = [];
  for (const name of popularBooks.filter((entry) => includes(query, entry))) {
    if (matched.some((book) => includes(words(book.name), name))) continue;
    const equivalent = books.filter((book) => includes(words(book.name), name));
    if (equivalent.length === 1) matched.push(equivalent[0]);
    else if (!equivalent.length) missingBooks.push(name);
  }
  const explicit = String(question).match(/\b(?:sportsbook|bookmaker) (?:called |named )?([A-Z][\p{L}\p{N}.-]*(?: [A-Z][\p{L}\p{N}.-]*){0,2})(?:[?!,]|$)/u)?.[1]
    ?? String(question).match(/\b(?:at|from|with) (?:the )?(?:sportsbook|bookmaker) (?:called |named )?([\p{L}\p{N}.-]+)(?:[?!,]|$)/iu)?.[1];
  if (!matched.length && !missingBooks.length && explicit) missingBooks.push(explicit);
  return { book: matched[0] ?? null, books: matched, missing: matched.length ? null : missingBooks[0] ?? null, missingBooks };
}

function summarizeGame(game) {
  return `${game.away.shortName ?? game.away.name} vs ${game.home.shortName ?? game.home.name}`;
}

function availableBookNames(games, books, requestedType) {
  const names = books.filter((book) => games.some((game) => game.markets.some((market) =>
    (!requestedType || requestedType === market.type) && market.options.some((option) =>
      Number.isFinite(americanToDecimal(option.odds?.[book.id])))))).slice(0, 5).map(({ name }) => name);
  return names.length ? [`Books posting prices in this scope include ${names.join(', ')}.`] : [];
}

function teamMatch(query, team) {
  const suffix = words(team.name).split(' ').at(-1);
  const nickname = suffix?.length > 3 && !['city', 'united', 'club', 'town', 'state', 'academy'].includes(suffix) ? suffix : '';
  const names = [team.name, team.shortName, team.code, nickname];
  return names.reduce((best, name) => {
    if (!includes(query, name)) return best;
    return Math.max(best, words(name).split(' ').length);
  }, 0);
}

function describePrice({ game, market, option, best }, books, compare, quoteBooks = books) {
  const probability = impliedProbability(best.odds);
  const consensus = liveConsensus(market, option.id, books, game);
  const fair = consensus === null ? '' : ` Market no-vig estimate: ${percent(consensus)}.`;
  const comparisons = compare ? quoteBooks
    .filter((book) => book.id !== best.book.id && Number.isFinite(americanToDecimal(option.odds?.[book.id])))
    .slice(0, 6).map((book) => `${book.name} ${formatOdds(option.odds[book.id])}`) : [];
  return `${option.label} (${summarizeGame(game)} · ${market.label}): ${formatOdds(best.odds)} at ${best.book.name}, requiring ${percent(probability)} to break even.${fair}${comparisons.length ? ` Also quoted: ${comparisons.join(', ')}.` : ''}`;
}

function onlyOneMatchupPerGame(entries, count) {
  const gameIds = new Set();
  return entries.filter(({ game }) => {
    if (gameIds.has(game.id)) return false;
    gameIds.add(game.id);
    return true;
  }).slice(0, count);
}

function collectHighlightedQuotes(games, books, benchmarkBooks, marketNames, now) {
  const groups = marketNames.map((type) => []);
  for (const game of games) {
    for (const [index, type] of marketNames.entries()) {
      const markets = game.markets.filter((market) => market.type === type)
        .sort((first, second) => (second.bookIds?.length ?? 0) - (first.bookIds?.length ?? 0));
      for (const market of markets) {
        const quotes = market.options.flatMap((option) => {
          if (option.id === 'draw') return [];
          const best = liveBestPrice(option, books);
          if (!best) return [];
          const marketChance = liveConsensus(market, option.id, benchmarkBooks, game);
          return [{ game, market, option, best, marketChance }];
        }).sort((first, second) => (second.marketChance ?? impliedProbability(second.best.odds))
          - (first.marketChance ?? impliedProbability(first.best.odds)));
        if (quotes.length) {
          groups[index].push(quotes[0]);
          break;
        }
      }
    }
  }
  const related = [];
  const fixtures = new Set();
  const leagues = new Set();
  const represented = groups.flat();
  while (related.length < 6 && groups.some((group) => group.length)) {
    for (const group of groups) {
      if (!group.length || related.length === 6) continue;
      const newLeague = group.findIndex(({ game }) => !leagues.has(game.league ?? game.sport) && !fixtures.has(game.id));
      const newFixture = group.findIndex(({ game }) => !fixtures.has(game.id));
      const pick = newLeague >= 0 ? newLeague : newFixture >= 0 ? newFixture : 0;
      const [quote] = group.splice(pick, 1);
      related.push(quote);
      fixtures.add(quote.game.id);
      leagues.add(quote.game.league ?? quote.game.sport);
    }
  }
  const active = related.filter(({ game }) => liveGamePhase(game, now) === 'in-play').length;
  return {
    related, active,
    fixtureCount: new Set(represented.map(({ game }) => game.id)).size,
    leagueCount: new Set(represented.map(({ game }) => game.league ?? game.sport)).size,
  };
}

export function liveBoardHighlights(question, { games = [], books = [], now = Date.now() } = {}) {
  const query = words(question);
  const { book, books: requestedBooks, missing, missingBooks } = liveBookRequest(question, books);
  const sports = Object.entries(sportAliases).filter(([, aliases]) => aliases.some((alias) => includes(query, alias))).map(([sport]) => sport);
  const types = Object.entries(marketAliases).filter(([, aliases]) => aliases.some((alias) => includes(query, alias))).map(([type]) => type);
  const requestedMarket = types.length ? types : ['moneyline', 'spread', 'total'];
  const phase = liveRequestedPhase(query);
  const day = liveRequestedDay(query, now);
  const eligible = games.filter((game) => {
    if (sports.length && !sports.includes(game.sport)) return false;
    const status = liveGamePhase(game, now);
    if (status === 'closed' || (phase && phase !== status)) return false;
    const time = Date.parse(game.startsAt);
    return !day || (game.date ?? (Number.isFinite(time) ? dateKey(time) : null)) === day;
  });
  if (missing) return response(`${missing} odds unavailable`, `The current OddsLink snapshot has no quotes from ${missing}.`,
    availableBookNames(eligible, books, types.length === 1 ? types[0] : null));
  const { related, active, fixtureCount, leagueCount } = collectHighlightedQuotes(eligible, book ? requestedBooks : books, books, requestedMarket, now);
  const requestNames = requestedBooks.map(({ name }) => name).join(' and ');
  if (!related.length) {
    const scope = [phase === 'in-play' ? 'in-play' : phase === 'upcoming' ? 'pregame' : '', types.length === 1 ? types[0].replace('-', ' ') : 'game'].filter(Boolean).join(' ');
    return book
      ? response('Requested sportsbook odds unavailable', `The latest snapshot has no matching ${scope} price from ${requestNames}.`,
        availableBookNames(eligible, books, types.length === 1 ? types[0] : null))
      : response('No matching odds on the board', `The latest snapshot has no matching ${scope} prices for the requested slate.`);
  }
  const location = requestedBooks.length === 1 ? ` from ${book.name}` : '';
  const title = phase === 'in-play' ? 'In-play odds' : requestedBooks.length === 1 ? `${book.name} odds board` : 'Available sportsbook odds';
  const searched = requestedBooks.length > 1 ? `I checked ${requestNames}. ` : '';
  const summary = `${searched}I found prices${location} for ${fixtureCount} ${fixtureCount === 1 ? 'matchup' : 'matchups'} across ${leagueCount} ${leagueCount === 1 ? 'league' : 'leagues'} in the current OddsLink snapshot.${active ? ' In-play odds can change quickly.' : ''}`;
  const points = related.map((entry) => {
    const { game, market, option, best } = entry;
    const phaseLabel = liveGamePhase(game, now) === 'in-play' ? 'In play' : [game.date, game.time].filter(Boolean).join(', ');
    const compared = requestedBooks.length > 1 ? requestedBooks.map(({ id, name }) => {
      const price = option.odds?.[id];
      return Number.isFinite(americanToDecimal(price)) ? `${formatOdds(price)} at ${name}` : `no quote at ${name}`;
    }).join(', ') : `${formatOdds(best.odds)} at ${best.book.name}`;
    return `${game.league ?? game.sport.toUpperCase()} · ${summarizeGame(game)} · ${phaseLabel || 'Upcoming'}. ${option.label} (${market.label}) has ${compared}.`;
  });
  if (missingBooks.length) points.push(`The snapshot has no quotes from ${missingBooks.join(', ')}.`);
  return response(title, summary, points, related);
}

function explainOdds(raw) {
  const match = raw.match(/(?:^|\D)([+\-−]\d{3,})(?!\d)/);
  const odds = Number(match?.[1]?.replace('−', '-'));
  const decimal = americanToDecimal(odds);
  return Number.isFinite(decimal) ? response(
    `${formatOdds(odds)} odds explained`,
    `The price converts to ${decimal.toFixed(2)} decimal odds. A bettor would need to win ${percent(1 / decimal)} of comparable bets to break even.`,
    [`On a $100 practice stake, a win returns $${(100 * decimal).toFixed(2)} including the stake.`],
  ) : null;
}

function explainArbitrage(games, books) {
  const results = liveArbitrage(games, books).slice(0, 3);
  return response(
    'Arbitrage scan',
    results.length
      ? 'These exact markets have a combined implied probability under 100% at the best listed prices. The calculation assumes matching settlement rules, full acceptance at those prices, and no fees.'
      : 'The current feed has no arbitrage markets with every leg at −150 or better.',
    results.map(({ game, market, prices, profit }) => {
      const stakes = prices.map(({ option, best, stakeShare }) => `${percent(stakeShare)} on ${option.label} at ${best.book.name} (${formatOdds(best.odds)})`);
      return `${summarizeGame(game)} · ${market.label}. ${stakes.join(', ')}. Calculated return ${percent(profit)} if the market settles without a push.`;
    }),
  );
}

export function analyzeLive(question, { games = [], books = [], now = Date.now() } = {}, focus = {}) {
  const raw = clean(question);
  const query = words(raw);
  const noVig = ['no vig', 'de vig', 'devig', 'vigorish', 'overround'].some((term) => includes(query, term));
  if (noVig && !games.some(game => teamMatch(query, game.away) || teamMatch(query, game.home))) {
    return response('No-vig probabilities',
      'Verdict divides each implied probability by the sum of probabilities for the same exact market, then averages across books with all outcomes quoted.',
      ['Two prices of −110 each imply a 52.4% break-even probability for each outcome. Once normalized, each gets 50%.',
        'Market estimates do not provide an independent prediction. Book odds can include fees or different settlement rules.']);
  }

  const sport = Object.entries(sportAliases).find(([, aliases]) => aliases.some((alias) => includes(query, alias)))?.[0];
  const sportGames = games.filter((game) => !sport || game.sport === sport);
  const ranked = sportGames.filter((game) => !focus.gameId || game.id === focus.gameId).map((game) => {
    const sides = focus.gameId ? [0, 0] : [game.away, game.home].map((team) => teamMatch(query, team));
    const score = sides[0] + sides[1] + (sides.every(Boolean) ? 10 : 0);
    return { game, score: focus.gameId ? score + 1 : score, sides };
  }).sort((first, second) => second.score - first.score);
  const topScore = ranked[0]?.score ?? 0;
  const matching = topScore ? ranked.filter(({ score }) => score === topScore) : [];
  const { book: requestedBook, books: requestedBooks, missing: missingBook, missingBooks } = liveBookRequest(question, books);
  const filteredBooks = requestedBook ? requestedBooks : books;
  const requestNames = requestedBooks.map(({ name }) => name).join(' and ');
  const requestedType = Object.entries(marketAliases)
    .find(([, aliases]) => aliases.some((alias) => includes(query, alias)))?.[0] ?? focus.marketType;
  const phase = liveRequestedPhase(query);
  const selectedGames = (matching.length ? matching.map(({ game }) => game) : sportGames)
    .filter((game) => !phase || liveGamePhase(game, now) === phase);
  const priceMath = explainOdds(raw);
  const isArbitrage = /\b(?:arbitrage|arb|surebet)\b/.test(query);
  const marketQuestion = /\b(?:odds|lines|markets|prices|spreads?|moneylines?|totals?|books|matchups|slate)\b/.test(query);
  const browseQuestion = /\b(?:what looks good|what (?:is|s) good|what do you like|got anything|find me (?:something|anything)|show me what|look around|scan the board|any ideas|anything to play)\b/.test(query);
  const compare = requestedBooks.length > 1 || (!requestedBook && /\b(?:compare|book|books|price|prices|shop|shopping|where)\b/.test(query));
  const expectationQuestion = /\b(?:model probability|expected value|positive ev|guaranteed)\b/.test(query);
  const unavailableQuestion = /\b(?:injury|injuries|weather|line movement|predictions|lineup|starting lineup|score prediction|live scores?|final scores?|what(?: s| is) the score|why did)\b/.test(query);
  if (priceMath && !matching.length && !requestedBook && !missingBook && !sport) return priceMath;
  if (unavailableQuestion || expectationQuestion) {
    return response('Market prices are available', 'This feed supplies sportsbook quotes and available game details. Independent projections, live injury analysis, and historical movement are unavailable here.');
  }
  if (missingBook) return response(`${missingBook} odds unavailable`, `The latest OddsLink snapshot has no quotes from ${missingBook}.`,
    availableBookNames(selectedGames, books, requestedType));
  if (isArbitrage) return explainArbitrage(selectedGames, filteredBooks);
  if (requestedType === 'player-prop' && !selectedGames.some((game) => game.markets.some(({ type }) => type === requestedType))) {
    return response('Player prop prices are unavailable', 'This feed currently lists matchup markets such as moneylines, spreads, and totals. Try one of those markets.');
  }

  if (/\b(?:vs|versus|against)\b/.test(query) && !matching.some(({ sides }) => sides.every(Boolean))) {
    return response('Matchup odds unavailable', 'I found no priced fixture for both teams together in the latest OddsLink snapshot.');
  }
  if (!matching.length && !sport && !marketQuestion && !requestedType && !requestedBook && !browseQuestion) {
    return response('Choose a matchup or market', 'Tell me which team or matchup you have in mind, or ask me to find a favorite, compare books, or build a practice parlay.');
  }

  const side = /\bunder\b/.test(query) && !/\bover\b/.test(query) ? 'under'
    : /\bover\b/.test(query) && !/\bunder\b/.test(query) ? 'over' : null;
  const lineMatch = raw.match(/\b(?:over|under|total|spread)\s+(?:of\s+)?([+\-−]?\d+(?:\.\d+)?)/);
  const requestedLine = lineMatch && Number(lineMatch[1].replace('−', '-'));
  if (!matching.length && !focus.gameId && !lineMatch && !side) {
    return liveBoardHighlights(question, { games, books, now });
  }
  const entries = selectedGames.flatMap((game) => {
    const match = matching.find((entry) => entry.game.id === game.id);
    const namedTeam = match?.sides.filter(Boolean).length === 1
      ? (match.sides[0] ? game.away : game.home) : null;
    return game.markets.flatMap((market) => {
      if (focus.marketId && focus.marketId !== market.id) return [];
      if (requestedType && market.type !== requestedType) return [];
      return market.options.flatMap((option) => {
        if (focus.optionId && focus.optionId !== option.id) return [];
        if (side && !includes(words(option.label), side)) return [];
        const quotedLine = option.line ?? market.line ?? option.label.match(/(?:^|\s)([+\-−]?\d+(?:\.\d+)?)(?:\s|$)/)?.[1];
        if (lineMatch && Number(String(quotedLine).replace('−', '-')) !== requestedLine) return [];
        if (namedTeam && ['moneyline', 'spread'].includes(requestedType) && !teamMatch(words(option.label), namedTeam)) return [];
        const best = liveBestPrice(option, filteredBooks);
        return best ? [{ game, market, option, best }] : [];
      });
    });
  });
  if (!entries.length) {
    const matchup = matching.length === 1 ? ` for ${summarizeGame(matching[0].game)}` : '';
    const quoteScope = [phase === 'in-play' ? 'in-play' : phase === 'upcoming' ? 'pregame' : '', requestedType?.replace('-', ' ')].filter(Boolean).join(' ');
    const quote = quoteScope ? `${quoteScope} quote` : 'quote';
    const source = requestedBook ? ` from ${requestNames}` : '';
    return response(requestedBooks.length === 1 ? `${requestedBook.name} odds unavailable` : 'No matching quote',
      `The latest OddsLink snapshot has no matching ${quote}${source}${matchup}.`,
      requestedBook ? availableBookNames(selectedGames.filter((game) => matching.some((entry) => entry.game.id === game.id)), books, requestedType) : []);
  }

  const related = matching.length ? entries.slice(0, 5) : onlyOneMatchupPerGame(entries, 4);
  if (related.length === 1 && matching.length === 1) {
    const { game, market, option, best } = related[0];
    const price = formatOdds(best.odds);
    const label = market.type === 'moneyline' ? `${option.label} moneyline` : option.label;
    const fair = liveConsensus(market, option.id, books, game);
    const points = [
      `${summarizeGame(game)} · ${game.inPlay ? 'In play' : game.time}`,
      `The price breaks even at ${percent(impliedProbability(best.odds))}.${fair === null ? '' : ` The no-vig market estimate is ${percent(fair)}.`}`,
    ];
    if (compare) {
      const otherBooks = filteredBooks.filter(book => book.id !== best.book.id).slice(0, 6)
        .flatMap((book) => Number.isFinite(americanToDecimal(option.odds?.[book.id]))
          ? [`${book.name} ${formatOdds(option.odds[book.id])}`]
          : requestedBook ? [`${book.name} has no quote`] : []);
      if (otherBooks.length) points.push(`Other books for this selection include ${otherBooks.join(', ')}.`);
    }
    if (missingBooks.length) points.push(`The snapshot has no quotes from ${missingBooks.join(', ')}.`);
    const summary = requestedBook
      ? `${best.book.name} has ${label} at ${price}.`
      : `The best price I found for ${label} is ${price} at ${best.book.name}.`;
    return response(label, summary, points, related);
  }
  const heading = matching.length === 1 ? summarizeGame(matching[0].game) : 'Current market prices';
  const status = matching.length === 1
    ? [matching[0].game.league, matching[0].game.time, matching[0].game.status].filter(Boolean).join(' · ') : '';
  const points = related.map((entry) => describePrice(entry, books, compare, filteredBooks));
  if (missingBooks.length) points.push(`The snapshot has no quotes from ${missingBooks.join(', ')}.`);
  return response(heading,
    [status, requestedBooks.length > 1 ? `Comparing prices from ${requestNames}.`
      : requestedBook ? `Latest loaded quotes from ${requestNames}.` : 'Best prices among the latest loaded sportsbook quotes for these selections.'].filter(Boolean).join('. '),
    points, related);
}

const followUpWords = new Set([
  'and', 'about', 'are', 'at', 'can', 'for', 'how', 'is', 'instead', 'it', 'its',
  'line', 'lines', 'me', 'now', 'odds', 'on', 'price', 'prices', 's', 'same', 'show',
  'that', 'the', 'this', 'what', 'with', 'you',
]);

export function analyzeFollowUp(question, { games = [], books = [], previousAnswer, now = Date.now() } = {}) {
  const previous = previousAnswer?.related ?? [];
  const lastGameId = previous[0]?.game.id;
  const standalone = () => analyzeLive(question, { games, books, now });
  if (!lastGameId || previous.some(({ game }) => game.id !== lastGameId)
    || !games.some(({ id }) => id === lastGameId)) return standalone();

  const query = words(question);
  const marketTerms = Object.values(marketAliases).flat().filter((term) => includes(query, term));
  const bookTerms = [...books.map(({ name }) => name), ...popularBooks].filter((term) => includes(query, term));
  if (!marketTerms.length && !bookTerms.length) return standalone();
  const recognized = new Set([...marketTerms, ...bookTerms].flatMap((term) => words(term).split(' ')));
  const contextReference = /\b(?:that (?:game|matchup|price)|the same (?:game|matchup)|their|them|that one)\b/.test(query)
    && !/\b(?:vs|versus|against)\b/.test(query)
    && !games.some(game => teamMatch(query, game.away) || teamMatch(query, game.home))
    && !Object.values(sportAliases).flat().some(sport => includes(query, sport));
  if (!contextReference && query.split(' ').some((word) => !followUpWords.has(word) && !recognized.has(word) && !/^\d+$/.test(word))) {
    return standalone();
  }

  const focus = { gameId: lastGameId };
  if (!marketTerms.length) {
    const market = previous[0].market;
    if (previous.every((entry) => entry.market.type === market.type)) focus.marketType = market.type;
    if (previous.every((entry) => entry.market.id === market.id)) focus.marketId = market.id;
    if (previous.length === 1) focus.optionId = previous[0].option.id;
  }
  return analyzeLive(question, { games, books, now }, focus);
}
