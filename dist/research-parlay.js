import { americanToDecimal, formatOdds, isPlayableOdds, ticketMath } from './engine.js';

const counts = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const countWord = `(?:\\d+|${Object.keys(counts).join('|')})`;
const countPatterns = [
  new RegExp(`\\b(${countWord}) legs?\\b`),
  new RegExp(`\\b(${countWord}) (?:teams?|picks?|selections?) parlays?\\b`),
  new RegExp(`\\bparlay (?:with|of) (${countWord}) (?:teams?|picks?|selections?)\\b`),
];
const marketTerms = {
  moneyline: /\b(?:money ?lines?|ml|1x2|to win)\b/,
  spread: /\b(?:spreads?|run lines?|puck lines?|handicaps?)\b/,
  total: /\b(?:totals?|over|under|o u)\b/,
  'player-prop': /\b(?:props?|player points|rebounds|assists|passing yards|rushing yards|receiving yards|shots on goal|shots on target)\b/,
};
const commonBookNames = ['DraftKings', 'FanDuel', 'BetMGM', 'Caesars', 'bet365', 'Fanatics', 'Pinnacle', 'BetRivers', 'Hard Rock', 'ESPN BET', 'Circa', 'theScore', 'Bovada', 'PrizePicks', 'Underdog Fantasy'];
const bookAliases = { draftkings: ['draft kings'], fanduel: ['fan duel'], betmgm: ['bet mgm', 'mgm'], hardrock: ['hard rock'], bet365: ['bet 365'] };
const genericTeamWords = new Set(['afc', 'city', 'club', 'county', 'fc', 'sc', 'state', 'town', 'united']);
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const easternDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const normalize = (raw) => String(raw ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (raw) => normalize(raw).replace(/[^a-z0-9]+/g, ' ').trim();
const mentions = (query, phrase) => Boolean(phrase) && ` ${query} `.includes(` ${phrase} `);
const answer = (title, summary, points = [], related = [], ticket = null) => ({ title, summary, points, related, ticket });

function requestedLegCount(query, raw) {
  const fractional = raw.match(/\b(\d+\.\d+)\s*-?\s*legs?\b/)?.[1];
  const value = fractional ?? countPatterns.map((pattern) => query.match(pattern)?.[1]).find(Boolean);
  return value == null ? null : (counts[value] ?? Number(value));
}

function requestedStake(raw) {
  const dollarPattern = /\$\s*(-?(?:\d[\d,]*(?:\.\d+)?|\.\d+))(?!\d)/g;
  for (const match of raw.matchAll(dollarPattern)) {
    const before = raw.slice(0, match.index);
    const after = raw.slice(match.index + match[0].length);
    if (/\b(?:payout|return|profit|win)(?:\s+(?:of|me|about))?\s*$/i.test(before)
      || /^\s*(?:payout|return|profit|in profit)\b/i.test(after)) continue;
    const value = Number(match[1].replaceAll(',', ''));
    return /-\s*$/.test(before) ? -Math.abs(value) : value;
  }
  const figure = raw.match(/\b(?:stake|wager|risk|bet)\s+(?:of\s+)?(-?(?:\d[\d,]*(?:\.\d+)?|\.\d+))\b/i)?.[1]
    ?? raw.match(/(?:^|\s)(-?(?:\d[\d,]*(?:\.\d+)?|\.\d+))\s+(?:dollars?|usd)\b/i)?.[1];
  return figure == null ? null : Number(figure.replaceAll(',', ''));
}

function aliases(team) {
  const name = words(team?.name);
  const nickname = name.split(' ').at(-1);
  return Array.from(new Set([
    name,
    words(team?.shortName),
    words(team?.code),
    genericTeamWords.has(nickname) ? '' : nickname,
    /\b(?:red sox|white sox|maple leafs|blue jackets|golden knights|red wings|blue jays|trail blazers|red bulls|sporting kc)\b/.test(name)
      ? name.split(' ').slice(-2).join(' ') : '',
  ].filter(Boolean)));
}

function matchingTeamNames(query, games) {
  const candidates = new Map();
  for (const game of games) {
    for (const team of [game.away, game.home]) {
      const name = words(team?.name);
      if (!name) continue;
      for (const alias of aliases(team)) {
        if (!mentions(query, alias)) continue;
        if (!candidates.has(alias)) candidates.set(alias, new Set());
        candidates.get(alias).add(name);
      }
    }
  }
  // A full team name supplies more context than a suffix shared by several clubs.
  const unique = [...candidates].filter(([, names]) => names.size === 1).sort(([a], [b]) => b.length - a.length);
  const found = new Map();
  for (const [alias, names] of unique) {
    const name = [...names][0];
    if (!found.has(name) && ![...found.values()].some((longer) => mentions(longer, alias))) found.set(name, alias);
  }
  return found;
}

function scopeMatchup(query, game, named) {
  const away = named.get(words(game.away?.name));
  const home = named.get(words(game.home?.name));
  if (!away && !home) return null;
  if (!away || !home) return { selection: away ? 'away' : 'home' };
  const promotes = (alias) => ['moneyline', 'money line', 'ml', 'to win', 'spread'].some((market) => mentions(query, `${alias} ${market}`));
  const awayRequested = promotes(away);
  const homeRequested = promotes(home);
  if (awayRequested && homeRequested) return { conflicting: true };
  if (awayRequested || homeRequested) return { selection: awayRequested ? 'away' : 'home' };
  return { selection: null };
}

function inDateWindow(game, query, now) {
  if (/\b(?:in play|started|final|completed|canceled|cancelled|postponed)\b/i.test(game.status ?? '') || game.inPlay) return false;
  const starts = Date.parse(game.startsAt);
  if (Number.isFinite(starts) && starts <= now) return false;
  const isTomorrow = /\btomorrow\b/.test(query);
  if (!isTomorrow && !/\b(?:today|tonight)\b/.test(query)) return true;
  if (!game.date && !Number.isFinite(starts)) return false;
  const today = easternDate.format(new Date(now));
  const date = isTomorrow ? new Date(`${today}T12:00:00Z`) : null;
  if (date) date.setUTCDate(date.getUTCDate() + 1);
  const target = date ? easternDate.format(date) : today;
  return (game.date ?? easternDate.format(new Date(starts))) === target;
}

function modeFor(query) {
  if (/\b(?:conservative|lower risk|less risky|shorter|favorite|favorites|safer|safe)\b/.test(query)) return 'short';
  if (/\b(?:high payout|higher payout|high paying|big payout|biggest payout|best payout|big return|longshot|longshots|long shot|long shots|aggressive|underdog|underdogs|higher odds)\b/.test(query)) return 'long';
  return 'balanced';
}

function scorePrice(decimal, type, mode) {
  if (mode === 'short') return 1 / decimal + (type === 'moneyline' ? .025 : 0);
  if (mode === 'long') return Math.log(decimal);
  return -Math.abs(Math.log(decimal / 1.78)) + (type === 'moneyline' ? .24 : 0);
}

function choiceFor(game, book, { types, side, line, mode }, namedSelection) {
  let choice = null;
  for (const market of game.markets ?? []) {
    if (types.size && !types.has(market.type)) continue;
    if (!types.size && !['moneyline', 'spread', 'total'].includes(market.type)) continue;
    if (!types.size && namedSelection && !['moneyline', 'spread'].includes(market.type)) continue;
    for (const option of market.options ?? []) {
      if (side && ['total', 'player-prop'].includes(market.type) && option.side !== side) continue;
      if (line != null && ['total', 'player-prop'].includes(market.type) && Number(option.line ?? market.line) !== line) continue;
      if (namedSelection && ['moneyline', 'spread'].includes(market.type) && option.id !== namedSelection) continue;
      const odds = Number(option.odds?.[book.id]);
      if (!isPlayableOdds(odds)) continue;
      const decimal = americanToDecimal(odds);
      if (!Number.isFinite(decimal)) continue;
      const score = scorePrice(decimal, market.type, mode);
      if (!choice || score > choice.score) choice = { game, market, option, best: { book, odds, decimal }, score };
    }
  }
  return choice;
}

export function researchParlay(question, { games = [], books = [] } = {}, { sport, gameIds, marketTypes, bookId, now = Date.now() } = {}) {
  const raw = normalize(question);
  const query = words(raw);
  if (!/\b(?:parlays?|combos?|accumulators?)\b/.test(query)) return null;
  const asksForBasket = /\b(?:make|build|pick|suggest|find|create|give me)\b/.test(query)
    || /\b(?:best|good|safest|safer|suggested|conservative)(?: \w+){0,2} parlays?\b/.test(query);
  if (/\b(?:what is|what are|what does|why is|how do|how does|define|explain|calculate|convert|how much|what would)\b/.test(query)
    && !asksForBasket) return null;

  const size = requestedLegCount(query, raw);
  if (size !== null && (!Number.isInteger(size) || size < 2 || size > 8)) return answer('Choose a leg count', 'Enter a whole number from two to eight for a multi-game practice parlay.');
  const stake = requestedStake(raw);
  if (stake !== null && (!Number.isFinite(stake) || stake < .01 || stake > 1_000_000 || Math.abs(stake * 100 - Math.round(stake * 100)) > .000001)) {
    return answer('Check the stake', 'Enter a practice stake from $0.01 to $1,000,000, in dollars and cents.');
  }

  const requestedBook = books.find((book) => book.id === bookId)
    ?? [...books].sort((a, b) => b.name.length - a.name.length).find((book) =>
      [words(book.name), words(book.id), ...(bookAliases[book.id] ?? [])].some((alias) => mentions(query, alias)));
  const missingBook = !requestedBook && (bookId || commonBookNames.find((name) => mentions(query, words(name))));
  if (missingBook) return answer('Sportsbook unavailable', `The current board has no usable quotes from ${missingBook}. Choose another sportsbook on the board.`);
  const availableBooks = (requestedBook ? [requestedBook] : books).filter((book) => !book.kind || book.kind === 'sportsbook');

  const exactGames = new Set(typeof gameIds === 'string' ? [gameIds] : (gameIds ?? []));
  const scopedById = new Map();
  for (const game of games) {
    if (sport && sport !== 'all' && game.sport !== sport) continue;
    if (exactGames.size && !exactGames.has(game.id)) continue;
    if (!scopedById.has(game.id)) scopedById.set(game.id, game);
  }
  const scoped = [...scopedById.values()];
  const clock = new Date(now).valueOf();
  const upcoming = scoped.filter((game) => inDateWindow(game, query, Number.isFinite(clock) ? clock : Date.now()));
  const named = matchingTeamNames(query, scoped);
  if (/\b(?:vs|versus|against)\b/.test(query) && named.size < 2) {
    return answer('Matchup unavailable', 'The loaded board has no matching priced matchup for those teams.');
  }
  const required = new Map();
  for (const name of named.keys()) {
    const fixture = upcoming.find((game) => words(game.away?.name) === name || words(game.home?.name) === name);
    if (!fixture) return answer('No upcoming quote for that team', 'The selected slate has no upcoming priced matchup for one of the named teams in the requested window.');
    required.set(fixture.id, scopeMatchup(query, fixture, named));
  }
  const onlyNamedMatchup = required.size === 1 && named.size === 2 && /\b(?:vs|versus|against)\b/.test(query);
  if (onlyNamedMatchup || [...required.values()].some(({ conflicting }) => conflicting) || /\b(?:same game|sgp)\b/.test(query)) {
    return answer('Separate matchups required', 'This builder uses one selection per matchup. A sportsbook must supply a distinct price for a same-game parlay.');
  }
  const count = size ?? Math.max(2, required.size);
  if (count < required.size || count > 8) {
    return answer('Choose a leg count', `The requested teams span ${required.size} matchups. Choose a count from two to eight that includes those games.`);
  }

  const configuredTypes = marketTypes ? (Array.isArray(marketTypes) ? marketTypes : [marketTypes]) : [];
  const inferredTypes = Object.entries(marketTerms).filter(([, pattern]) => pattern.test(query)).map(([type]) => type);
  const types = new Set(configuredTypes.length ? configuredTypes : inferredTypes);
  const over = /\bover\b/.test(query);
  const under = /\bunder\b/.test(query);
  const side = over === under ? null : over ? 'over' : 'under';
  const exactLine = raw.match(/\b(?:over|under|total)\s+(?:of\s+)?(\d+(?:\.\d+)?)/)?.[1];
  const mode = modeFor(query);

  let basket = null;
  let coverage = 0;
  for (const book of availableBooks) {
    const selections = upcoming.map((game) => choiceFor(game, book, { types, side, line: exactLine == null ? null : Number(exactLine), mode }, required.get(game.id)?.selection))
      .filter(Boolean).sort((a, b) => b.score - a.score);
    const mandatory = selections.filter(({ game }) => required.has(game.id));
    if (mandatory.length !== required.size) continue;
    coverage = Math.max(coverage, selections.length);
    if (selections.length < count) continue;
    const selection = [...mandatory, ...selections.filter(({ game }) => !required.has(game.id)).slice(0, count - mandatory.length)];
    const score = selection.reduce((sum, entry) => sum + entry.score, 0);
    if (!basket || score > basket.score) basket = { book, selection, score };
  }

  if (!basket) {
    if (!availableBooks.length) return answer('Sportsbook prices unavailable', 'Refresh the odds board to load current sportsbook quotes.');
    const context = coverage
      ? `One sportsbook can cover at most ${coverage} matching upcoming ${coverage === 1 ? 'event' : 'events'} at −150 or better.`
      : 'No sportsbook has prices of −150 or better for the required upcoming selections.';
    return answer('Fewer matchups than requested', `${context} Try a smaller leg count or a broader slate.`);
  }

  const related = basket.selection.map(({ score, ...entry }) => entry);
  const totals = ticketMath(related.map(({ game, market, best }) => ({ gameId: game.id, marketId: market.id, odds: best.odds })), stake ?? 0);
  const priceDescription = mode === 'short' ? 'shorter quoted prices' : mode === 'long' ? 'longer quoted prices' : 'prices nearer to even money';
  const payout = stake === null ? '' : ` A ${money.format(stake)} paper stake would return ${money.format(totals.payout)} if every leg wins, including ${money.format(totals.profit)} in profit.`;
  const points = related.map(({ game, market, option, best }) => `${option.label} (${game.away.name} vs ${game.home.name}, ${market.label}) · ${formatOdds(best.odds)}`);
  return answer(
    `${count}-leg practice parlay at ${basket.book.name}`,
    `The latest board quotes every leg at ${basket.book.name}. The builder favored ${priceDescription} across separate matchups. Multiplying the prices gives ${formatOdds(totals.odds)} theoretical combined odds.${payout} Check the sportsbook for current eligibility and its final parlay price.`,
    points,
    related,
    { stake, book: basket.book, decimal: totals.decimal, odds: totals.odds, payout: stake === null ? null : totals.payout, profit: stake === null ? null : totals.profit },
  );
}
