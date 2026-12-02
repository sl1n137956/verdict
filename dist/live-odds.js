import { attachEspnScoreboard, ESPN_SLATE_SPORTS } from './espn-board.js';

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
const sportIds = new Set(LIVE_SPORTS.map(({ id }) => id));
const preferredBooks = [
  'fanduel', 'draftkings', 'betmgm', 'caesars', 'fanatics', 'bet365',
  'hardrock', 'betrivers', 'circa', 'thescore', 'pinnacle',
];
const marketKeys = { h2h: 'moneyline', spreads: 'spread', totals: 'total' };
const propKeys = {
  player_points: 'points', player_rebounds: 'rebounds', player_assists: 'assists',
  player_threes: 'threes', player_threes_made: 'threes', player_made_threes: 'threes',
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

function readMarket(key, entries, away, home) {
  const quotes = list(entries).filter(validQuote);
  if (key === 'totals') {
    const over = quotes.find(({ name }) => canonical(name) === 'over');
    const under = quotes.find(({ name }) => canonical(name) === 'under');
    if (!over || !under || !Number.isFinite(over.point) || over.point !== under.point) return null;
    const line = over.point;
    return {
      id: `total:${line}`, label: `Game total ${line}`, line,
      options: [
        outcome('over', `Over ${line}`, over, { side: 'over', line }),
        outcome('under', `Under ${line}`, under, { side: 'under', line }),
      ],
    };
  }

  const awayQuote = quotes.find(({ name }) => canonical(name) === canonical(away));
  const homeQuote = quotes.find(({ name }) => canonical(name) === canonical(home));
  if (!awayQuote || !homeQuote) return null;

  if (key === 'spreads') {
    if (!Number.isFinite(awayQuote.point) || awayQuote.point !== -homeQuote.point) return null;
    const line = awayQuote.point;
    return {
      id: `spread:${line}`, label: `Spread ${Math.abs(line)}`, line,
      options: [
        outcome('away', `${away} ${signed(line)}`, awayQuote, { line }),
        outcome('home', `${home} ${signed(homeQuote.point)}`, homeQuote, { line: homeQuote.point }),
      ],
    };
  }

  const draw = quotes.find(({ name }) => ['draw', 'tie', 'x'].includes(canonical(name)));
  const options = [outcome('away', away, awayQuote)];
  if (draw) options.push(outcome('draw', 'Draw', draw));
  options.push(outcome('home', home, homeQuote));
  // An incomplete three-way offer must never be compared with a two-way moneyline.
  if (list(entries).length !== options.length || quotes.length !== options.length) return null;
  return {
    id: draw ? 'moneyline:3' : 'moneyline:2',
    label: draw ? 'Three-way moneyline' : 'Moneyline',
    options,
  };
}

function readPropQuote(quote, stat) {
  if (!validQuote(quote)) return null;
  const player = clean(quote.description || quote.player || quote.participant);
  const side = canonical(quote.name);
  if (!player || !Number.isFinite(quote.point) || (side !== 'over' && side !== 'under')) return null;
  return { player, side, line: quote.point, price: quote.price, stat };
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
    league: clean(fixture.sport_title) || LIVE_SPORTS.find(({ id }) => id === sport).label,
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
        gameId, sport, league, startsAt, inPlay, fetchedAt, label,
        teams: [away, home], type, venue, venueId, source: venue, provider: 'OddsLink',
        url,
        outcomes: current.options.map(({ label, price }) => ({ label, ask: askFromOdds(price), price, quotedAt })),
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
  const markets = new Map();
  const books = new Map();
  for (const entry of list(fixture.bookmakers)) {
    const id = clean(entry?.key);
    const name = clean(entry?.title);
    if (entry?.kind !== 'sportsbook' || !/^[a-z0-9_-]+$/i.test(id) || !name) continue;

    for (const [key, type] of Object.entries(marketKeys)) {
      const current = readMarket(key, entry.markets?.[key], away, home);
      if (!current) continue;
      if (!markets.has(current.id)) {
        markets.set(current.id, {
          id: current.id, label: current.label, type, line: current.line,
          options: current.options.map(({ price, ...selection }) => ({ ...selection, odds: Object.create(null) })),
          bookIds: [],
        });
      }
      const merged = markets.get(current.id);
      if (merged.bookIds.includes(id)) continue;
      merged.bookIds.push(id);
      current.options.forEach(({ price }, index) => { merged.options[index].odds[id] = price; });
      const book = { id, name, kind: 'sportsbook' };
      books.set(id, book);
      globalBooks.set(id, book);
      const updatedAt = dateString(entry.last_update);
      if (updatedAt) bookmakerUpdates[id] = updatedAt;
    }
    let addedProp = false;
    for (const [key, stat] of Object.entries(propKeys)) {
      for (const quote of list(entry.markets?.[key])) {
        const prop = readPropQuote(quote, stat);
        if (!prop) continue;
        const propId = `prop:${stat}:${canonical(prop.player)}:${prop.line}`;
        if (!markets.has(propId)) {
          markets.set(propId, {
            id: propId, type: 'player-prop', stat, player: prop.player, line: prop.line,
            label: `${prop.player} ${stat} ${prop.line}`,
            options: [
              { id: 'over', label: `Over ${prop.line}`, line: prop.line, odds: Object.create(null) },
              { id: 'under', label: `Under ${prop.line}`, line: prop.line, odds: Object.create(null) },
            ],
            bookIds: [],
          });
        }
        const row = markets.get(propId);
        if (!row.bookIds.includes(id)) row.bookIds.push(id);
        const option = row.options.find(item => item.id === prop.side);
        if (option) option.odds[id] = prop.price;
        addedProp = true;
      }
    }
    if (addedProp) {
      const book = { id, name, kind: 'sportsbook' };
      books.set(id, book);
      globalBooks.set(id, book);
    }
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
  };
}

export function normalizeOddsBoard(payload, sport = payload?.sport_key) {
  const fetchedAt = dateString(payload?.generated_at);
  if (!sportIds.has(sport) || payload?.sport_key !== sport || !fetchedAt || !Array.isArray(payload.fixtures)) {
    throw new Error('OddsLink returned a snapshot in an unexpected format.');
  }
  const bookMap = new Map();
  const games = payload.fixtures.map((fixture) => normalizeFixture(fixture, sport, fetchedAt, bookMap))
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
