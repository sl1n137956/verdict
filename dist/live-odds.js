import { attachEspnScoreboard, ESPN_SLATE_SPORTS } from './espn-board.js';
import { chooseMainLine, pairBalance } from './model/odds.js';

export const LIVE_SPORTS = [
  { id: 'nba', label: 'NBA' },
  { id: 'nfl', label: 'NFL' },
  { id: 'mlb', label: 'MLB' },
  { id: 'nhl', label: 'NHL' },
  { id: 'soccer', label: 'Soccer' },
  { id: 'ncaaf', label: 'College football' },
  { id: 'ncaab', label: 'College basketball' },
  { id: 'wnba', label: 'WNBA' },
  { id: 'mma', label: 'MMA' },
  { id: 'tennis', label: 'Tennis' },
];
export const ESPORTS = [
  { id: 'cs2', label: 'Counter-Strike 2' },
  { id: 'lol', label: 'League of Legends' },
  { id: 'dota2', label: 'Dota 2' },
  { id: 'valorant', label: 'Valorant' },
];
const supportedSports = [...LIVE_SPORTS, ...ESPORTS];
const sportIds = new Set(supportedSports.map(({ id }) => id));
const preferredBooks = [
  'fanduel', 'draftkings', 'betmgm', 'caesars', 'fanatics', 'bet365',
  'hardrock', 'betrivers', 'circa', 'thescore', 'pinnacle',
];
const marketKeys = { h2h: 'moneyline', spreads: 'spread', totals: 'total' };
const propKeys = {
  player_points: 'points', player_rebounds: 'rebounds', player_assists: 'assists',
  player_threes: 'threes', player_threes_made: 'threes', player_made_threes: 'threes',
  player_blocks: 'blocks', player_steals: 'steals', player_turnovers: 'turnovers',
  player_points_rebounds_assists: 'pra', player_points_rebounds: 'points_rebounds',
  player_points_assists: 'points_assists', player_rebounds_assists: 'rebounds_assists',
  player_pass_yds: 'passing_yards', player_pass_yards: 'passing_yards',
  player_rush_yds: 'rushing_yards', player_rush_yards: 'rushing_yards',
  player_reception_yds: 'receiving_yards', player_receiving_yards: 'receiving_yards',
  player_receptions: 'receptions', player_shots_on_goal: 'shots_on_goal',
  player_goals: 'goals', player_saves: 'saves',
};
// Keep source quotes within ±10000 American odds (about 0.99¢–99.01¢
// for an exchange contract). A book contributes only complete markets.
const MAX_AMERICAN_ODDS = 10_000;
const predictionVenues = {
  kalshi: { label: 'Kalshi', host: 'kalshi.com' },
  polymarket: { label: 'Polymarket', host: 'polymarket.com' },
};
const easternDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const easternTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

function list(value) {
  return Array.isArray(value) ? value : [];
}
function dateString(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}
function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}
function canonical(value) {
  return clean(value).normalize('NFKC').toLowerCase();
}
function bookRank(id) {
  const rank = preferredBooks.indexOf(id);
  return rank === -1 ? preferredBooks.length : rank;
}
function bookOrder(left, right) {
  return bookRank(left.id) - bookRank(right.id) || left.name.localeCompare(right.name);
}
function team(name) {
  const parts = name.split(/\s+/);
  const code = parts.length > 2
    ? parts.slice(0, 3).map((part) => part[0]).join('')
    : name.slice(0, 3);
  return { name, shortName: name, code: code.toUpperCase() };
}
function validQuote(outcome) {
  const price = outcome?.price;
  return Number.isInteger(price) && Math.abs(price) >= 100 && Math.abs(price) <= MAX_AMERICAN_ODDS;
}
function signed(line) {
  if (line === 0) return 'PK';
  return line > 0 ? `+${line}` : String(line);
}
function outcome(selection, label, quote, details = {}) {
  return { id: selection, label, price: quote.price, ...details };
}

function pointKey(point) {
  const n = Number(point);
  if (!Number.isFinite(n)) return '';
  const rounded = Math.round((Object.is(n, -0) ? 0 : n) * 1000) / 1000;
  return String(rounded);
}

/** Alternate, milestone, and yes-only feeds are never a main line. */
function rejectMarketKey(key) {
  const text = String(key || '').toLowerCase();
  if (!text) return false;
  return text.includes('alternate') || text.includes('milestone') || text.includes('yes_only') || text.includes('yesonly')
    || text.includes('anytime') || text.includes('first_td') || text.includes('last_td')
    || text.includes('double_double') || text.includes('triple_double')
    || text.includes('player_to_') || text.includes('method_of');
}

function labeledDrop(quote) {
  const name = canonical(quote?.name);
  if (name === 'yes' || name === 'no') return true;
  const text = `${quote?.market || ''} ${quote?.label || ''} ${quote?.selection || ''} ${quote?.type || ''}`;
  if (/alternate|\balt\b|milestone|yes[-_ ]?only/i.test(text)) return true;
  const description = String(quote?.description || '').trim();
  return /^(?:alternate|alt|milestone|yes|no)\b/i.test(description);
}

function propStatFor(key) {
  if (rejectMarketKey(key)) return null;
  if (Object.hasOwn(propKeys, key)) return propKeys[key];
  if (/^player_[a-z0-9_]+$/.test(key)) return key.slice('player_'.length);
  return null;
}

function totalPairs(entries) {
  const quotes = list(entries).filter(validQuote).filter(quote => !labeledDrop(quote));
  const unders = new Map();
  for (const quote of quotes) {
    if (canonical(quote.name) !== 'under' || !Number.isFinite(quote.point)) continue;
    const key = pointKey(quote.point);
    if (!unders.has(key)) unders.set(key, quote);
  }
  const seen = new Set();
  const pairs = [];
  for (const over of quotes) {
    if (canonical(over.name) !== 'over' || !Number.isFinite(over.point)) continue;
    const key = pointKey(over.point);
    if (seen.has(key)) continue;
    const under = unders.get(key);
    if (!under) continue;
    seen.add(key);
    pairs.push({ line: over.point, balance: pairBalance(over.price, under.price), over, under });
  }
  return pairs;
}

function spreadPairs(entries, away, home) {
  const quotes = list(entries).filter(validQuote).filter(quote => !labeledDrop(quote));
  const homes = new Map();
  for (const quote of quotes) {
    if (canonical(quote.name) !== canonical(home) || !Number.isFinite(quote.point)) continue;
    const key = pointKey(quote.point);
    if (!homes.has(key)) homes.set(key, quote);
  }
  const seen = new Set();
  const pairs = [];
  for (const awayQuote of quotes) {
    if (canonical(awayQuote.name) !== canonical(away) || !Number.isFinite(awayQuote.point)) continue;
    const key = pointKey(awayQuote.point);
    if (seen.has(key)) continue;
    const homeQuote = homes.get(pointKey(-awayQuote.point));
    if (!homeQuote) continue;
    seen.add(key);
    pairs.push({
      line: awayQuote.point,
      balance: pairBalance(awayQuote.price, homeQuote.price),
      away: awayQuote,
      home: homeQuote,
    });
  }
  return pairs;
}

function totalMarket(pair) {
  const line = pair.line;
  return {
    id: `total:${line}`, label: `Game total ${line}`, line,
    options: [
      outcome('over', `Over ${line}`, pair.over, { side: 'over', line }),
      outcome('under', `Under ${line}`, pair.under, { side: 'under', line }),
    ],
  };
}

function spreadMarket(pair, away, home) {
  const line = pair.line;
  return {
    id: `spread:${line}`, label: `Spread ${Math.abs(line)}`, line,
    options: [
      outcome('away', `${away} ${signed(line)}`, pair.away, { line }),
      outcome('home', `${home} ${signed(pair.home.point)}`, pair.home, { line: pair.home.point }),
    ],
  };
}

function readMarket(key, entries, away, home) {
  if (rejectMarketKey(key)) return null;
  if (key === 'totals') {
    const main = chooseMainLine(totalPairs(entries).map(pair => ({ ...pair, book: 'book' })));
    return main ? totalMarket(main.pairs[0]) : null;
  }
  if (key === 'spreads') {
    const main = chooseMainLine(spreadPairs(entries, away, home).map(pair => ({ ...pair, book: 'book' })));
    return main ? spreadMarket(main.pairs[0], away, home) : null;
  }

  const raw = list(entries).filter(quote => !labeledDrop(quote));
  const quotes = raw.filter(validQuote);
  const awayQuote = quotes.find(({ name }) => canonical(name) === canonical(away));
  const homeQuote = quotes.find(({ name }) => canonical(name) === canonical(home));
  if (!awayQuote || !homeQuote) return null;

  const draw = quotes.find(({ name }) => ['draw', 'tie', 'x'].includes(canonical(name)));
  const options = [outcome('away', away, awayQuote)];
  if (draw) options.push(outcome('draw', 'Draw', draw));
  options.push(outcome('home', home, homeQuote));
  // An incomplete three-way offer must never be compared with a two-way moneyline.
  if (raw.length !== options.length || quotes.length !== options.length) return null;
  return {
    id: draw ? 'moneyline:3' : 'moneyline:2',
    label: draw ? 'Three-way moneyline' : 'Moneyline',
    options,
  };
}

function readPropQuote(quote, stat) {
  if (!validQuote(quote) || labeledDrop(quote)) return null;
  const player = clean(quote.description || quote.player || quote.participant);
  const side = canonical(quote.name);
  if (!player || !Number.isFinite(quote.point) || (side !== 'over' && side !== 'under')) return null;
  return { player, side, line: quote.point, price: quote.price, stat };
}

function propPairs(outcomes, stat) {
  const byPlayer = new Map();
  for (const quote of list(outcomes)) {
    const parsed = readPropQuote(quote, stat);
    if (!parsed) continue;
    const key = canonical(parsed.player);
    const row = byPlayer.get(key) || { player: parsed.player, sides: [] };
    row.sides.push(parsed);
    byPlayer.set(key, row);
  }
  const pairs = [];
  for (const row of byPlayer.values()) {
    const unders = new Map();
    for (const side of row.sides) {
      if (side.side !== 'under') continue;
      const key = pointKey(side.line);
      if (!unders.has(key)) unders.set(key, side);
    }
    const seen = new Set();
    for (const over of row.sides) {
      if (over.side !== 'over') continue;
      const key = pointKey(over.line);
      if (seen.has(key)) continue;
      const under = unders.get(key);
      if (!under) continue;
      seen.add(key);
      pairs.push({
        player: row.player, stat, line: over.line,
        balance: pairBalance(over.price, under.price), over, under,
      });
    }
  }
  return pairs;
}

function fixtureDetails(fixture, sport) {
  const upstreamId = clean(fixture?.id);
  const away = clean(fixture?.away_team);
  const home = clean(fixture?.home_team);
  const startsAt = dateString(fixture?.commence_time);
  if (!upstreamId || !away || !home || !startsAt) return null;
  return {
    id: upstreamId.replace(/\|/g, '%7C'),
    sport,
    league: clean(fixture.sport_title) || supportedSports.find(({ id }) => id === sport).label,
    away,
    home,
    startsAt,
    inPlay: fixture.in_play === true,
  };
}

function venueLink(link, allowedHost) {
  if (!link) return undefined;
  try {
    const url = new URL(link);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password
      && (url.hostname === allowedHost || url.hostname === `www.${allowedHost}`)
      ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function askFromOdds(price) {
  return price > 0 ? 100 / (price + 100) : -price / (100 - price);
}

function readPredictions(fixture, sport, fetchedAt) {
  const details = fixtureDetails(fixture, sport);
  if (!details) return [];
  const { id: gameId, league, away, home, startsAt, inPlay } = details;
  const markets = [];
  for (const entry of list(fixture.bookmakers)) {
    const venueId = clean(entry?.key);
    if (entry?.kind !== 'prediction_market' || !Object.hasOwn(predictionVenues, venueId)) continue;
    const { label: venue, host } = predictionVenues[venueId];
    const quotedAt = dateString(entry.last_update);
    const url = venueLink(entry.link, host);
    for (const [key, type] of Object.entries(marketKeys)) {
      const current = readMarket(key, entry.markets?.[key], away, home);
      if (!current) continue;
      const label = key === 'h2h' ? (current.options.length === 3 ? 'Three-way match result' : 'Game winner') : current.label;
      markets.push({
        id: `${venueId}:${gameId}:${current.id}`,
        gameId, sport, league, startsAt, inPlay, fetchedAt, label, marketId: current.id,
        teams: [away, home], type, venue, venueId, source: venue, provider: 'OddsLink',
        url,
        outcomes: current.options.map(({ id, label, price }) => ({ id, label, ask: askFromOdds(price), price, quotedAt })),
      });
    }
  }
  return markets;
}

function normalizeFixture(fixture, sport, snapshotTimestamp, globalBooks) {
  const details = fixtureDetails(fixture, sport);
  if (!details) return null;
  const { id, league, away, home, startsAt, inPlay } = details;
  const bookmakerUpdates = Object.create(null);
  const quoteSources = Object.create(null);
  const markets = new Map();
  const books = new Map();
  const spreadPool = [];
  const totalPool = [];
  const propPool = new Map();
  const bookMeta = new Map();
  const touch = (bookId) => {
    const meta = bookMeta.get(bookId);
    if (!meta) return;
    const book = { id: bookId, name: meta.name, kind: meta.kind };
    books.set(bookId, book);
    globalBooks.set(bookId, book);
    quoteSources[bookId] = meta.quoteSource;
    if (meta.updatedAt) bookmakerUpdates[bookId] = meta.updatedAt;
  };
  for (const entry of list(fixture.bookmakers)) {
    const bookId = clean(entry?.key);
    const name = clean(entry?.title);
    if (!['sportsbook', 'exchange', 'prediction_market'].includes(entry?.kind) || !/^[a-z0-9_-]+$/i.test(bookId) || !name) continue;
    const updatedAt = entry?.quote_source === 'board' ? null : dateString(entry.last_update);
    bookMeta.set(bookId, { name, kind: entry.kind, updatedAt, quoteSource: updatedAt ? 'book' : 'board' });
    const money = readMarket('h2h', entry.markets?.h2h, away, home);
    if (money && !markets.has(money.id)) {
      markets.set(money.id, {
        id: money.id, label: money.label, type: 'moneyline', line: money.line,
        options: money.options.map(({ price, ...selection }) => ({ ...selection, odds: Object.create(null) })),
        bookIds: [],
      });
    }
    const merged = money && markets.get(money.id);
    if (merged && !merged.bookIds.includes(bookId)) {
      merged.bookIds.push(bookId);
      money.options.forEach(({ price }, index) => { merged.options[index].odds[bookId] = price; });
      touch(bookId);
    }
    for (const pair of spreadPairs(entry.markets?.spreads, away, home)) spreadPool.push({ ...pair, book: bookId });
    for (const pair of totalPairs(entry.markets?.totals)) totalPool.push({ ...pair, book: bookId });
    const source = entry.markets && typeof entry.markets === 'object' ? entry.markets : {};
    for (const key of Object.keys(source)) {
      const stat = propStatFor(key);
      if (!stat) continue;
      for (const pair of propPairs(source[key], stat)) {
        const groupKey = `${stat}|${canonical(pair.player)}`;
        const rows = propPool.get(groupKey) || [];
        rows.push({ ...pair, book: bookId });
        propPool.set(groupKey, rows);
      }
    }
  }
  const publish = (main, market, price) => {
    for (const pair of main.pairs) {
      if (market.bookIds.includes(pair.book)) continue;
      market.bookIds.push(pair.book);
      price(pair);
      touch(pair.book);
    }
    markets.set(market.id, market);
  };
  const spreadMain = chooseMainLine(spreadPool);
  if (spreadMain) {
    const line = spreadMain.line;
    const homePoint = spreadMain.pairs[0].home.point;
    const market = {
      id: `spread:${line}`, label: `Spread ${Math.abs(line)}`, type: 'spread', line, main: true,
      options: [
        { id: 'away', label: `${away} ${signed(line)}`, line, odds: Object.create(null) },
        { id: 'home', label: `${home} ${signed(homePoint)}`, line: homePoint, odds: Object.create(null) },
      ],
      bookIds: [],
    };
    publish(spreadMain, market, (pair) => {
      market.options[0].odds[pair.book] = pair.away.price;
      market.options[1].odds[pair.book] = pair.home.price;
    });
  }
  const totalMain = chooseMainLine(totalPool);
  if (totalMain) {
    const line = totalMain.line;
    const market = {
      id: `total:${line}`, label: `Game total ${line}`, type: 'total', line, main: true,
      options: [
        { id: 'over', label: `Over ${line}`, side: 'over', line, odds: Object.create(null) },
        { id: 'under', label: `Under ${line}`, side: 'under', line, odds: Object.create(null) },
      ],
      bookIds: [],
    };
    publish(totalMain, market, (pair) => {
      market.options[0].odds[pair.book] = pair.over.price;
      market.options[1].odds[pair.book] = pair.under.price;
    });
  }
  for (const rows of propPool.values()) {
    const main = chooseMainLine(rows);
    if (!main) continue;
    const { player, stat } = main.pairs[0];
    const line = main.line;
    const market = {
      id: `prop:${stat}:${canonical(player)}:${line}`, type: 'player-prop', stat, player, line,
      main: true, alt: 0, yes: 0,
      label: `${player} ${stat} ${line}`,
      options: [
        { id: 'over', label: `Over ${line}`, line, odds: Object.create(null) },
        { id: 'under', label: `Under ${line}`, line, odds: Object.create(null) },
      ],
      bookIds: [],
    };
    publish(main, market, (pair) => {
      market.options[0].odds[pair.book] = pair.over.price;
      market.options[1].odds[pair.book] = pair.under.price;
    });
  }

  if (!markets.size) return null;
  const kickoff = new Date(startsAt);
  const localDate = Object.fromEntries(easternDate.formatToParts(kickoff).map(({ type, value }) => [type, value]));
  const marketOrder = Object.values(marketKeys);
  const sortedMarkets = [...markets.values()].sort((left, right) =>
    marketOrder.indexOf(left.type) - marketOrder.indexOf(right.type)
    || right.bookIds.length - left.bookIds.length
    || (left.line ?? 0) - (right.line ?? 0));
  return {
    id, sport, league,
    away: team(away), home: team(home),
    date: `${localDate.year}-${localDate.month}-${localDate.day}`,
    time: easternTime.format(kickoff),
    startsAt,
    inPlay,
    status: inPlay ? 'In play' : startsAt > snapshotTimestamp ? 'Upcoming' : 'Started',
    markets: sortedMarkets,
    bookIds: [...books.values()].sort(bookOrder).map(({ id }) => id),
    bookmakerUpdates,
    quoteSources,
    fetchedAt: snapshotTimestamp,
  };
}

// Tennis feeds can list the same fixture under full names and initials.
function mergeTennisFixtures(fixtures) {
  const nameParts = name => canonical(name).normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}]+/gu) ?? [];
  const samePlayer = (a, b) => {
    const [firstA, ...lastA] = nameParts(a);
    const [firstB, ...lastB] = nameParts(b);
    return Boolean(firstA && firstB && lastA.length && lastA.join(' ') === lastB.join(' ')
      && (firstA === firstB || (Math.min(firstA.length, firstB.length) === 1 && firstA[0] === firstB[0])));
  };
  const merged = [];
  for (const row of [...fixtures].sort((a, b) =>
    (clean(b?.away_team).length + clean(b?.home_team).length) - (clean(a?.away_team).length + clean(a?.home_team).length)
    || list(b?.bookmakers).length - list(a?.bookmakers).length)) {
    const kickoff = dateString(row?.commence_time);
    const match = kickoff && merged.find(first => dateString(first.commence_time) === kickoff
      && [[first.away_team, first.home_team], [first.home_team, first.away_team]]
        .some(([away, home]) => samePlayer(row.away_team, away) && samePlayer(row.home_team, home)));
    if (!match) {
      if (row) merged.push({ ...row, bookmakers: [...list(row.bookmakers)] });
      continue;
    }
    match.in_play ||= row.in_play === true;
    const seen = new Set(match.bookmakers.map(book => book?.key));
    for (const book of list(row.bookmakers)) {
      if (!book?.key || seen.has(book.key)) continue;
      const markets = Object.fromEntries(Object.entries(book.markets ?? {}).map(([key, quotes]) => [
        key, Array.isArray(quotes) ? quotes.map(quote => {
          const player = [match.away_team, match.home_team].find(name => samePlayer(name, quote?.name));
          return player ? { ...quote, name: player } : quote;
        }) : quotes,
      ]));
      match.bookmakers.push({ ...book, markets });
      seen.add(book.key);
    }
  }
  return merged;
}

export function normalizeOddsBoard(payload, sport = payload?.sport_key) {
  const fetchedAt = dateString(payload?.generated_at);
  if (!sportIds.has(sport) || payload?.sport_key !== sport || !fetchedAt || !Array.isArray(payload.fixtures)) {
    throw new Error('OddsLink returned a snapshot in an unexpected format.');
  }
  const bookMap = new Map();
  const fixtures = sport === 'tennis' ? mergeTennisFixtures(payload.fixtures) : payload.fixtures;
  const games = fixtures.map((fixture) => {
    const game = normalizeFixture(fixture, sport, fetchedAt, bookMap);
    if (game) game.venueQuotes = readPredictions(fixture, sport, fetchedAt);
    return game;
  })
    .filter(Boolean)
    .sort((left, right) => Number(right.inPlay) - Number(left.inPlay) || left.startsAt.localeCompare(right.startsAt));
  const predictions = { source: 'OddsLink', fetchedAt, markets: [] };
  return { sport, games, books: [...bookMap.values()].sort(bookOrder), fetchedAt, source: 'OddsLink', predictions };
}

export async function loadLiveOdds({ sport, signal } = {}) {
  if (!sportIds.has(sport)) throw new Error('Select a sport to load current odds.');
  const timeout = AbortSignal.timeout(12_000);
  let response;
  try {
    response = await fetch(`/api/odds?sport=${encodeURIComponent(sport)}`, {
      headers: { Accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(timeout.aborted ? 'The odds feed timed out. Try again shortly.' : 'Could not reach the odds feed. Try again shortly.');
  }
  if (!response.ok) {
    if (response.status === 429) throw new Error('The odds feed is busy. Try again in a few seconds.');
    throw new Error('The odds feed is temporarily unavailable. Try again shortly.');
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw new Error('The odds feed returned an unreadable response.');
  }
  if (ESPN_SLATE_SPORTS[sport] && payload?.espn?.status !== 'merged') {
    try {
      payload = await attachEspnScoreboard(payload, sport, { signal });
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return normalizeOddsBoard(payload, sport);
}
