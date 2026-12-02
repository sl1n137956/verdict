const GAMMA_EVENTS = 'https://gamma-api.polymarket.com/events';
const GAMMA_SEARCH = 'https://gamma-api.polymarket.com/public-search';
const CLOB_BOOKS = 'https://clob.polymarket.com/books';
const SOURCE = 'Polymarket';
const GAME_TAG = '100639';
const LOOKBACK_HOURS = 8;
const DAY = 86_400_000;
const MAX_MARKETS = 60;
const BOOK_BATCH_SIZE = 40;
const GAMMA_BODY_SIZE = 12 * 1024 * 1024;
const CLOB_BODY_SIZE = 4 * 1024 * 1024;
const START_TOLERANCE = 2 * 3_600_000;
const MIN_ASK = 1 / 101;
const MAX_ASK = 100 / 101;

// Series IDs come from Polymarket's public GET /sports metadata.
const LEAGUES = {
  nba: [['10345', 'NBA']],
  nfl: [['12185', 'NFL']],
  mlb: [['3', 'MLB']],
  nhl: [['10346', 'NHL']],
  ncaaf: [['12756', 'College Football']],
  ncaab: [['10470', 'College Basketball'], ['39', 'March Madness']],
  wnba: [['10105', 'WNBA']],
  soccer: [
    ['10188', 'Premier League'], ['10193', 'LaLiga'], ['10194', 'Bundesliga'],
    ['10195', 'Ligue 1'], ['10203', 'Serie A'], ['10204', 'UEFA Champions League'], ['10189', 'MLS'],
  ],
  mma: [['38', 'UFC']],
  tennis: [['10365', 'ATP Tour'], ['10366', 'WTA Tour']],
};

export const POLYMARKET_SPORTS = ['all', ...Object.keys(LEAGUES)];

const domestic = ['nba', 'nfl', 'mlb', 'nhl', 'ncaaf', 'ncaab', 'wnba'];
const shortTeamLeagues = new Set(['all', 'nba', 'nfl', 'mlb', 'nhl', 'wnba']);
const compoundNicknames = /\b(?:red sox|white sox|blue jays|blue jackets|maple leafs|red wings|golden knights|trail blazers)$/i;
const marketTypes = new Map([
  ['moneyline', 'moneyline'],
  ['spreads', 'spread'], ['spread', 'spread'],
  ['totals', 'total'], ['total', 'total'],
]);
const order = { moneyline: 0, spread: 1, total: 2 };
const leagueById = new Map(Object.entries(LEAGUES).flatMap(([sport, leagues]) =>
  leagues.map(([id, league]) => [id, { sport, league }])));

const clean = (value) => typeof value === 'string' ? value.trim() : '';
const key = (value) => clean(value).normalize('NFKC').toLowerCase();
const list = (value) => Array.isArray(value) ? value : [];
const points = (value) => value > 0 ? `+${value}` : String(value);
const comparableTeam = (value) => clean(value).normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function eventTeams(title) {
  const sides = clean(title).split(/\s+(?:vs\.?|at|@)\s+/i).map(clean);
  return sides.length === 2 && sides.every(Boolean) ? sides : [];
}

function matchesTeam(requested, listed) {
  const withoutClubAffix = (value) => comparableTeam(value).replace(/^(?:afc|fc|cf|sc)\s+|\s+(?:afc|fc|cf|sc)$/g, '');
  const first = withoutClubAffix(requested);
  const second = withoutClubAffix(listed);
  if (!first || !second) return false;
  return first === second || (Math.min(first.length, second.length) > 3
    && (first.endsWith(` ${second}`) || second.endsWith(` ${first}`)));
}

function matchesMatchup(teams, sides) {
  if (sides.length !== 2) return false;
  const oneSide = matchesTeam(teams[0], sides[0]) && (teams.length === 1 || matchesTeam(teams[1], sides[1]));
  const otherSide = matchesTeam(teams[0], sides[1]) && (teams.length === 1 || matchesTeam(teams[1], sides[0]));
  return oneSide || otherSide;
}

function teamSearches(teams, sport) {
  const concise = shortTeamLeagues.has(sport) ? teams.map((team) => {
    const tokens = team.split(/\s+/);
    return compoundNicknames.test(team) ? tokens.slice(-2).join(' ') : tokens.at(-1);
  }) : teams;
  return [...new Set([concise.join(' '), teams.join(' '), ...concise])].slice(0, 3);
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    return list(JSON.parse(value));
  } catch {
    return [];
  }
}

function isoDate(value) {
  const raw = clean(value);
  if (!raw) return null;
  const utc = raw.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  const time = Date.parse(utc);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function quoteDate(value) {
  if (typeof value !== 'number' && !/^\d+$/.test(clean(value))) return isoDate(value);
  const time = Number(value);
  const date = new Date(time < 1e12 ? time * 1000 : time);
  return time > 0 && Number.isFinite(date.valueOf()) ? date.toISOString() : null;
}

async function readJson(url, options, maxBytes) {
  const result = await fetch(url, { redirect: 'manual', ...options });
  if (!result.ok || !result.body || Number(result.headers.get('content-length')) > maxBytes) {
    await result.body?.cancel().catch(() => {});
    const error = new Error(`Polymarket returned an unavailable or oversized response (${result.status}).`);
    error.status = result.status;
    throw error;
  }

  const reader = result.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('Polymarket response exceeded the supported size.');
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join(''));
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function individualMarket(raw, context) {
  const type = marketTypes.get(raw.sportsMarketType);
  if (!type || raw.active !== true || raw.closed !== false || raw.acceptingOrders !== true) return null;
  if (!/^\d+$/.test(String(raw.id))) return null;
  const labels = asArray(raw.outcomes).map(clean);
  const tokens = asArray(raw.clobTokenIds);
  if (labels.length < 2 || labels.length > 3 || labels.length !== tokens.length
    || labels.some((label) => !label)
    || tokens.some((token) => typeof token !== 'string' || !/^\d{1,78}$/.test(token))) return null;

  const id = `polymarket-${raw.id}`;
  const startsAt = context.startsAt ?? isoDate(raw.gameStartTime);
  const liquidity = Number(raw.liquidityClob ?? raw.liquidityNum ?? raw.liquidity) || 0;
  const outcomes = labels.map((label, index) => ({ label, token: tokens[index], condition: clean(raw.conditionId) }));
  if (type === 'moneyline') {
    const yes = outcomes.find(({ label }) => key(label) === 'yes');
    if (yes) {
      const group = clean(raw.groupItemTitle);
      const label = /^draw\b/i.test(group) ? 'Draw' : context.teams.find((team) => key(team) === key(group));
      return label ? { ...context, id, type, startsAt, outcomes: [{ ...yes, label }], liquidity } : null;
    }
    if (!context.teams.every((team) => outcomes.some(({ label }) => key(label) === key(team)))) return null;
    return { ...context, id, type, startsAt, outcomes, liquidity };
  }

  const line = raw.line;
  if (!Number.isFinite(line) || outcomes.length !== 2) return null;
  // Gamma orders spread outcomes starting with the side to which the signed line applies.
  const pricedOutcomes = outcomes.map((outcome, index) => ({
    ...outcome,
    label: `${outcome.label} ${type === 'spread' ? points(index === 0 ? line : -line) : line}`,
  }));
  if (type === 'total' && !['over', 'under'].every((side) => labels.some((label) => key(label) === side))) return null;
  return {
    ...context, id, type, startsAt, line, outcomes: pricedOutcomes, liquidity,
    label: clean(raw.question) || `${context.label} · ${type === 'spread' ? 'Spread' : 'Total'} ${Math.abs(line)}`,
  };
}

function summarizeEvent(event, allowed, cutoff, horizon) {
  if (!event || event.ended === true || event.closed === true || event.archived === true) return [];
  const slug = clean(event.slug);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || !slug) return [];
  const series = list(event.series).map(({ id }) => String(id)).find((id) => allowed.has(id));
  if (!series) return [];
  const league = leagueById.get(series);
  const label = clean(event.title);
  const teams = eventTeams(label);
  if (teams.length === 2 && ['mma', 'tennis'].includes(league.sport)) teams[0] = teams[0].replace(/^.+?:\s+/, '');
  if (teams.length !== 2 || teams.some((team) => !team)) return [];
  const startsAt = isoDate(event.startTime);
  const begins = Date.parse(startsAt);
  if (Number.isFinite(begins) && (begins > horizon || (!event.live && begins < cutoff))) return [];

  const context = {
    ...league, teams, label, startsAt,
    url: `https://polymarket.com/event/${slug}`,
    inPlay: event.live === true,
  };
  const parsed = list(event.markets).flatMap((market) => individualMarket(market, context) ?? []);
  const winnerMarkets = parsed.filter(({ type }) => type === 'moneyline');
  const direct = winnerMarkets.find(({ outcomes }) => outcomes.length >= 2);
  const separateOutcomes = [...new Map(winnerMarkets.filter(({ outcomes }) => outcomes.length === 1)
    .map(({ outcomes }) => [key(outcomes[0].label), outcomes[0]])).values()];
  const linked = separateOutcomes.length >= 2 ? {
    ...context, id: `polymarket-event-${event.id}-moneyline`, type: 'moneyline', outcomes: separateOutcomes,
  } : null;
  const mainLines = list(event.bestLines);
  const primary = ['spread', 'total'].flatMap((type) => {
    const candidates = parsed.filter((market) => market.type === type);
    const main = mainLines.find(({ lineType }) => type === 'spread' ? /^spreads-/.test(lineType ?? '') : lineType === 'totals');
    const exact = candidates.find(({ id }) => id === `polymarket-${main?.id}`);
    const matchingLine = main && candidates.find(({ line }) => type === 'spread' ? Math.abs(line) === Math.abs(main.line) : line === main.line);
    return exact ?? matchingLine ?? candidates.sort((left, right) => right.liquidity - left.liquidity)[0] ?? [];
  });
  return [direct ?? linked, ...primary].filter(Boolean);
}

async function discoverMarkets(sports, signal, now) {
  const allowed = new Set(sports.flatMap((sport) => LEAGUES[sport].map(([id]) => id)));
  const cutoff = now - LOOKBACK_HOURS * 3_600_000;
  const horizon = now + 14 * DAY;
  const url = new URL(GAMMA_EVENTS);
  url.search = new URLSearchParams({
    closed: 'false', tag_id: GAME_TAG, top_level: 'true',
    market_projection: 'card', include_best_lines: 'true',
    order: 'startTime', ascending: 'true', limit: '12',
    start_time_min: new Date(cutoff).toISOString(),
    start_time_max: new Date(horizon).toISOString(),
  });
  for (const id of allowed) url.searchParams.append('series_id', id);
  const answer = await readJson(url, { signal, headers: { accept: 'application/json' } }, GAMMA_BODY_SIZE);
  if (!Array.isArray(answer)) throw new Error('Polymarket returned an unexpected events response.');
  return answer.flatMap((event) => summarizeEvent(event, allowed, cutoff, horizon));
}

async function discoverMatchup(sport, teams, startsAt, signal, now) {
  const leagues = sport === 'all' ? Object.keys(LEAGUES) : [sport];
  const allowed = new Set(leagues.flatMap((key) => LEAGUES[key].map(([id]) => id)));
  const cutoff = now - LOOKBACK_HOURS * 3_600_000;
  const horizon = now + 14 * DAY;

  for (const query of teamSearches(teams, sport)) {
    const search = new URL(GAMMA_SEARCH);
    search.search = new URLSearchParams({
      q: query, events_status: 'active', limit_per_type: '10', optimized: 'true',
      keep_closed_markets: '0', search_tags: 'false', search_profiles: 'false',
    });
    const hits = await readJson(search, { signal, headers: { accept: 'application/json' } }, GAMMA_BODY_SIZE);
    if (hits?.events != null && !Array.isArray(hits.events)) throw new Error('Polymarket returned an unexpected search response.');
    const slugs = [...new Set(list(hits?.events).filter(({ slug, title }) =>
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(clean(slug)) && matchesMatchup(teams, eventTeams(title)))
      .map(({ slug }) => slug))].slice(0, 6);
    if (!slugs.length) continue;

    const detail = new URL(GAMMA_EVENTS);
    detail.search = new URLSearchParams({
      closed: 'false', top_level: 'true', market_projection: 'card', include_best_lines: 'true',
      start_time_min: new Date(cutoff).toISOString(), start_time_max: new Date(horizon).toISOString(),
    });
    for (const slug of slugs) detail.searchParams.append('slug', slug);
    const events = await readJson(detail, { signal, headers: { accept: 'application/json' } }, GAMMA_BODY_SIZE);
    if (!Array.isArray(events)) throw new Error('Polymarket returned an unexpected events response.');
    const matches = events.flatMap((event) => summarizeEvent(event, allowed, cutoff, horizon)).filter((market) => {
      const begin = Date.parse(market.startsAt);
      return Number.isFinite(begin) && matchesMatchup(teams, market.teams)
        && (startsAt === null || Math.abs(begin - startsAt) <= START_TOLERANCE);
    });
    if (matches.length) return matches;
  }
  return [];
}

function bestLevel(entries, choose, start) {
  return list(entries).reduce((selected, level) => {
    const price = Number(level?.price);
    return Number.isFinite(price) && price > 0 && price < 1 && Number(level?.size) > 0
      ? choose(selected, price)
      : selected;
  }, start);
}

async function readBooks(tokens, signal) {
  const snapshots = await readJson(CLOB_BOOKS, {
    method: 'POST',
    signal,
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(tokens.map((token_id) => ({ token_id }))),
  }, CLOB_BODY_SIZE);
  if (!Array.isArray(snapshots)) throw new Error('Polymarket returned an unexpected order book response.');
  return snapshots.flatMap((book) => {
    const token = clean(book?.asset_id);
    const ask = bestLevel(book?.asks, Math.min, Infinity);
    if (!tokens.includes(token) || ask < MIN_ASK || ask > MAX_ASK) return [];
    const bid = bestLevel(book.bids, Math.max, -Infinity);
    const quotedAt = quoteDate(book.timestamp);
    return [[token, {
      ask, ...(Number.isFinite(bid) ? { bid } : {}),
      ...(quotedAt ? { quotedAt } : {}),
      condition: clean(book.market),
    }]];
  });
}

export async function fetchPolymarket(sport = 'all', { signal, now = Date.now(), teams, startsAt } = {}) {
  if (!POLYMARKET_SPORTS.includes(sport)) throw new RangeError('Choose a supported Polymarket sport.');
  const clock = new Date(now).valueOf();
  if (!Number.isFinite(clock)) throw new RangeError('Invalid Polymarket snapshot time.');
  const target = teams === undefined ? null : list(teams).map(clean);
  if (target && (target.length < 1 || target.length > 2 || new Set(target.map(comparableTeam)).size !== target.length
    || target.some((team) => !/^[\p{L}\p{M}\p{N}.'’&()/ -]{2,64}$/u.test(team) || !comparableTeam(team)))) {
    throw new RangeError('Choose one or two valid team names.');
  }
  const kickoff = startsAt === undefined ? null : Date.parse(isoDate(startsAt));
  if (kickoff !== null && (!target || !Number.isFinite(kickoff))) throw new RangeError('Choose a valid matchup start time.');
  const timeout = AbortSignal.timeout(10_000);
  const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const groups = sport === 'all' ? [[domestic, 30], [['soccer'], 15], [['mma', 'tennis'], 15]] : [[[sport], MAX_MARKETS]];
  const requests = target ? [discoverMatchup(sport, target, kickoff, abort, clock)]
    : groups.map(async ([sports, limit]) => (await discoverMarkets(sports, abort, clock)).slice(0, limit));
  const discovery = await Promise.allSettled(requests);
  const discovered = discovery.filter(({ status }) => status === 'fulfilled').flatMap(({ value }) => value);
  if (!discovery.some(({ status }) => status === 'fulfilled')) throw discovery[0].reason;
  abort.throwIfAborted();
  const partial = discovery.some(({ status }) => status === 'rejected');
  const byId = new Map(discovered.map((market) => [market.id, market]));
  const selected = [...byId.values()].sort((left, right) => Number(right.inPlay) - Number(left.inPlay)
    || (left.startsAt ?? '').localeCompare(right.startsAt ?? '')
    || order[left.type] - order[right.type]).slice(0, MAX_MARKETS);

  const tokens = [...new Set(selected.flatMap(({ outcomes }) => outcomes.map(({ token }) => token)))];
  const batches = [];
  for (let index = 0; index < tokens.length; index += BOOK_BATCH_SIZE) {
    batches.push(readBooks(tokens.slice(index, index + BOOK_BATCH_SIZE), abort));
  }
  const quotes = new Map((await Promise.all(batches)).flat());
  const markets = selected.flatMap(({ outcomes, liquidity, ...market }) => {
    const priced = outcomes.flatMap(({ token, label, condition }) => {
      if (!quotes.has(token)) return [];
      const { condition: orderCondition, ...quote } = quotes.get(token);
      if (condition && orderCondition && key(condition) !== key(orderCondition)) return [];
      return [{ label, ...quote }];
    });
    return priced.length ? [{ ...market, outcomes: priced }] : [];
  });

  return { source: SOURCE, fetchedAt: new Date(Date.now()).toISOString(), markets, ...(partial ? { partial } : {}) };
}
