const ESPN_API = 'https://site.api.espn.com/apis/site/v2/sports';
const ESPN_WEB = 'https://www.espn.com';
const SUPPORTED_CONTEXT = {
  nba: { path: 'basketball/nba', web: 'nba', labels: ['NBA', 'National Basketball Association'] },
  nfl: { path: 'football/nfl', web: 'nfl', labels: ['NFL', 'National Football League'] },
  mlb: { path: 'baseball/mlb', web: 'mlb', labels: ['MLB', 'Major League Baseball'] },
  nhl: { path: 'hockey/nhl', web: 'nhl', labels: ['NHL', 'National Hockey League'] },
  wnba: { path: 'basketball/wnba', web: 'wnba', labels: ['WNBA', "Women's National Basketball Association"] },
  ncaab: { path: 'basketball/mens-college-basketball', web: 'mens-college-basketball', labels: ['NCAAM', 'NCAAB', "Men’s College Basketball", 'NCAA Division I'], groups: 50 },
  ncaaf: { path: 'football/college-football', web: 'college-football', labels: ['NCAAF', 'College Football', 'NCAA Football'], groups: 80 },
  soccer: { path: 'soccer/all', web: 'soccer', labels: [] },
};
const EASTERN_CONTEXT_DAY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const EASTERN_SCHEDULE_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const SOCCER_SCHEDULE_LEAGUES = {
  'eng.1': 'Premier League', 'eng.2': 'Championship', 'esp.1': 'La Liga', 'ger.1': 'Bundesliga',
  'fra.1': 'Ligue 1', 'ita.1': 'Serie A', 'usa.1': 'MLS', 'mex.1': 'Liga MX',
  'uefa.champions': 'UEFA Champions League', 'uefa.europa': 'UEFA Europa League',
};
const CONTEXT_TIMEOUT = 4_500;
const CONTEXT_MAX_BYTES = 3 * 1024 * 1024;
const MAX_TIME_DIFFERENCE = 90 * 60 * 1000;
const contextBoards = new Map();
const contextDetails = new Map();
const contextTeamSchedules = new Map();
const contextBoardMetadata = new WeakMap();

function contextList(value) {
  return Array.isArray(value) ? value : [];
}
function contextText(value, maximum = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, maximum);
}
function contextId(value) {
  const id = typeof value === 'number' || typeof value === 'string' ? String(value) : '';
  return /^\d{1,12}$/.test(id) ? id : '';
}
function contextDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
function contextKey(value) {
  return contextText(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function contextNameKey(value, sport) {
  const name = contextKey(value).replace(/^(?:l a|la) /, 'los angeles ')
    .replace(/^(?:n y|ny) /, 'new york ').replace(/^saint louis /, 'st louis ');
  if (sport === 'soccer') {
    if (name === 'lafc') return 'los angeles';
    return name.replace(/^(?:(?:fc|cf|sc|afc) )+/, '').replace(/ (?:fc|cf|sc|afc)$/, '');
  }
  if (sport === 'mlb' && /^(?:oakland|sacramento) athletics$/.test(name)) return 'athletics';
  if (sport === 'ncaab' || sport === 'ncaaf') return name.replace(/^connecticut huskies$/, 'uconn huskies');
  return name;
}
function contextURL(value, asset = false) {
  try {
    const url = new URL(value);
    const hosts = asset ? ['a.espncdn.com', 'a1.espncdn.com', 'secure.espncdn.com'] : ['espn.com', 'www.espn.com'];
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password || url.port) return null;
    if (asset && !/^\/i\/teamlogos\//.test(url.pathname)) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function contextLinks(value) {
  return contextList(value).map((link) => contextURL(link?.href)).filter(Boolean);
}

function contextGameLink(links, id) {
  return links.find((link) => new URL(link).pathname.match(/\/gameId\/(\d+)(?:\/|$)/)?.[1] === id);
}

function teamRecords(records) {
  const labels = { total: 'Overall', home: 'Home', road: 'Away', away: 'Away', vsconf: 'Conference', vsdiv: 'Division' };
  const unique = new Map();
  for (const entry of contextList(records)) {
    const label = labels[entry?.type] ?? contextText(entry?.name, 35);
    const summary = contextText(entry?.summary, 18);
    if (label && /^\d{1,3}-\d{1,3}(?:-\d{1,3})?$/.test(summary)) unique.set(label, { label, summary });
  }
  return [...unique.values()].slice(0, 5);
}

function contextTeam(competitor, sport) {
  const team = competitor?.team;
  const id = contextId(team?.id ?? competitor?.id);
  const name = contextText(team?.displayName, 100);
  const side = competitor?.homeAway;
  if (!id || !name || !['home', 'away'].includes(side)) return null;
  const rank = Number(competitor?.curatedRank?.current);
  const logo = contextURL(team?.logo, true) ?? contextList(team?.logos).map((entry) => contextURL(entry?.href, true)).find(Boolean) ?? null;
  return {
    id, side, name, logo, shortName: contextText(team?.shortDisplayName, 60) || name,
    abbreviation: contextText(team?.abbreviation, 14) || null,
    records: teamRecords(competitor?.records),
    rank: Number.isInteger(rank) && rank > 0 && rank <= 25 ? rank : null,
    aliases: [...new Set([name, [team?.location, team?.name].filter(Boolean).join(' ')]
      .map((value) => contextNameKey(value, sport)).filter((value) => value.length > 3))],
  };
}

function espnMoneyline(odds, sport) {
  for (const row of contextList(odds)) {
    const book = contextText(row?.provider?.displayName ?? row?.provider?.name, 42);
    if (!book) continue;
    const sides = sport === 'soccer' ? ['away', 'home', 'draw'] : ['away', 'home'];
    const prices = Object.fromEntries(sides.flatMap(side => {
      const raw = row.moneyline?.[side]?.close?.odds ?? row[side + 'TeamOdds']?.moneyLine
        ?? (side === 'draw' ? row.drawOdds?.moneyLine : undefined);
      const price = typeof raw === 'number' || typeof raw === 'string' && /^[+-]?\d+$/.test(raw) ? Number(raw) : NaN;
      return Number.isInteger(price) && Math.abs(price) >= 100 && Math.abs(price) <= 10_000 ? [[side, price]] : [];
    }));
    if (Object.keys(prices).length === sides.length) return { book, prices };
  }
  return null;
}

function normalizeContextEvent(event, sport, config) {
  const id = contextId(event?.id);
  const competition = contextList(event?.competitions).find((candidate) => contextId(candidate?.id) === id);
  const startsAt = contextDate(competition?.date ?? event?.date);
  const teams = contextList(competition?.competitors).map((entry) => contextTeam(entry, sport)).filter(Boolean);
  if (!id || !startsAt || teams.length !== 2 || new Set(teams.map(({ side }) => side)).size !== 2) return null;
  const links = contextLinks(event?.links);
  const source = contextGameLink(links, id)
    ?? `${ESPN_WEB}/${config.web}/${sport === 'soccer' ? 'match' : 'game'}/_/gameId/${id}`;
  const gameStatus = competition?.status ?? event?.status;
  const state = gameStatus?.type;
  const status = contextText(state?.description, 60) || null;
  const venue = contextText(competition?.venue?.fullName ?? event?.venue?.fullName, 120) || null;
  const leagueCode = sport === 'soccer'
    ? links.map((link) => new URL(link).pathname.match(/\/league\/([a-z0-9]+(?:[._-][a-z0-9]+){0,4})(?:\/|$)/)?.[1]).find(Boolean)
    : null;
  const leagueTitle = contextText(event?.season?.slug).replace(/^\d{4}(?:-\d{2,4})?-/, '');
  const leagueLabels = sport === 'soccer'
    ? [leagueCode, leagueTitle].map(contextKey).filter(Boolean)
    : config.labels.map(contextKey);
  const scheduled = state?.state === 'pre' && state.completed !== true && competition?.timeValid !== false
    && !/tbd|postpon|cancel|suspend|delay/i.test([state?.name, status].join(' '));
  const completed = state?.completed === true && state.state === 'post'
    && !/postpon|cancel|suspend|forfeit/i.test(status ?? '');
  const scores = Object.fromEntries(competition.competitors.map(team =>
    [team.homeAway, finiteContextScore(team.score?.value ?? team.score)]));
  const regulation = !/aet|extra time|penalt/i.test([state?.description, state?.detail, state?.shortDetail].join(' '));
  const winner = state?.completed === true && state.state === 'post' && !/postpon|cancel|suspend|forfeit/i.test(status ?? '')
    ? competition.competitors.find(team => team.winner === true)?.homeAway : null;
  return {
    id, startsAt, status, scheduled, winner, completed, scores, regulation, venue, source, teams, leagueLabels, leagueCode, leagueTitle,
    live: state?.state === 'in', scoreDetail: contextText(state?.shortDetail, 60),
    period: Number.isInteger(gameStatus?.period) ? gameStatus.period : null,
    clock: contextText(gameStatus?.displayClock, 20),
    moneyline: scheduled ? espnMoneyline(competition.odds, sport) : null,
    summaryPath: leagueCode ? `soccer/${leagueCode}` : config.path,
  };
}

async function contextJSON(url) {
  // Pages rejects redirect "error" unless fetch_redirect_error is on, and site.web.api.espn.com
  // answers Workers with 403. This is the same ESPN host the odds board already fetches.
  const response = await fetch(url, {
    headers: { accept: 'application/json' }, credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(CONTEXT_TIMEOUT),
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > CONTEXT_MAX_BYTES) {
    throw new Error('ESPN response unavailable.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > CONTEXT_MAX_BYTES) throw new Error('ESPN response too large.');
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  chunks.push(decoder.decode());
  return JSON.parse(chunks.join(''));
}

function contextCache(cache, key, keepMilliseconds, limit, get) {
  const existing = cache.get(key);
  const now = Date.now();
  if (existing?.expires > now) return existing.value;
  if (cache.size >= limit && !existing) cache.delete(cache.keys().next().value);
  const entry = { expires: now + keepMilliseconds };
  entry.value = Promise.resolve().then(get).catch((error) => {
    if (cache.get(key) === entry) cache.delete(key);
    throw error;
  });
  cache.set(key, entry);
  return entry.value;
}

function easternContextDay(time) {
  const date = Object.fromEntries(EASTERN_CONTEXT_DAY.formatToParts(time).map(({ type, value }) => [type, value]));
  return `${date.year}${date.month}${date.day}`;
}

function contextBoard(sport, config, day, ttl = 60_000) {
  const url = new URL(`${ESPN_API}/${config.path}/scoreboard`);
  const limit = config.groups ? 240 : 150;
  url.searchParams.set('dates', day);
  url.searchParams.set('limit', limit);
  if (config.groups) url.searchParams.set('groups', config.groups);
  return contextCache(contextBoards, url.href, ttl, 64, async () => {
    const payload = await contextJSON(url);
    if (!Array.isArray(payload?.events)) throw new Error('Unexpected ESPN scoreboard format.');
    const events = payload.events.map((event) => normalizeContextEvent(event, sport, config)).filter(Boolean);
    contextBoardMetadata.set(events, { fetchedAt: new Date().toISOString(), capped: payload.events.length >= limit });
    return events;
  });
}

function scheduleDates(start, end) {
  const day = easternContextDay(start);
  const last = easternContextDay(end);
  const date = new Date(0);
  date.setUTCFullYear(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)));
  const days = [];
  for (let count = 0; count < 4; count += 1) {
    const key = date.toISOString().slice(0, 10).replace(/-/g, '');
    if (key > last) break;
    days.push(key);
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return days;
}

function scheduleLeague(event, sport, config) {
  if (sport === 'ncaab') return 'College basketball';
  if (sport === 'ncaaf') return 'College football';
  if (sport !== 'soccer') return config.labels[0];
  return SOCCER_SCHEDULE_LEAGUES[event.leagueCode]
    ?? (event.leagueTitle ? event.leagueTitle.split('-').map((part) => part ? part[0].toUpperCase() + part.slice(1) : '').filter(Boolean).join(' ') : 'Soccer');
}

function scheduleTeam(team) {
  const { id, name, shortName, abbreviation, logo, records, rank, aliases } = team;
  return {
    espnId: id, name, shortName, code: abbreviation || name.slice(0, 3).toUpperCase(),
    logo, record: (records.find(({ label }) => label === 'Overall') ?? records[0])?.summary ?? null, rank, aliases,
  };
}

function scheduleGame(event, sport, config) {
  const day = easternContextDay(Date.parse(event.startsAt));
  return {
    id: `espn:${sport}:${event.id}`, espnId: event.id, sport, league: scheduleLeague(event, sport, config),
    away: scheduleTeam(event.teams.find(({ side }) => side === 'away')),
    home: scheduleTeam(event.teams.find(({ side }) => side === 'home')),
    date: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`,
    time: EASTERN_SCHEDULE_TIME.format(Date.parse(event.startsAt)),
    startsAt: event.startsAt, inPlay: false, status: 'Upcoming', scheduleOnly: true,
    markets: [], bookIds: [], bookmakerUpdates: {}, espnMoneyline: event.moneyline,
    source: { name: 'ESPN', url: event.source },
  };
}

function withScheduleCancellation(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Schedule request aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    if (signal.aborted) onAbort();
  });
}

export async function loadMatchupSchedule(sport, { now = Date.now(), hours = 48, signal } = {}) {
  signal?.throwIfAborted();
  const config = Object.hasOwn(SUPPORTED_CONTEXT, sport) ? SUPPORTED_CONTEXT[sport] : null;
  const source = { name: 'ESPN', url: config ? `${ESPN_WEB}/${config.web}/scoreboard` : ESPN_WEB };
  if (!config) return { sport, games: [], source, fetchedAt: null, supported: false, partial: false, status: 'unsupported' };
  const start = new Date(now).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(hours) || hours <= 0 || hours > 48) {
    throw new TypeError('Choose a schedule window of up to 48 hours.');
  }
  const end = start + hours * 60 * 60 * 1000;
  const days = scheduleDates(start, end);
  const results = await withScheduleCancellation(Promise.allSettled(days.map((day) => contextBoard(sport, config, day))), signal);
  const boards = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const metadata = boards.map((board) => contextBoardMetadata.get(board));
  const partial = boards.length > 0 && (boards.length < days.length || metadata.some((entry) => entry?.capped));
  const games = [...new Map(boards.flat().filter((event) => {
    const kickoff = Date.parse(event.startsAt);
    return event.scheduled && kickoff >= start && kickoff <= end;
  }).map((event) => [event.id, scheduleGame(event, sport, config)])).values()]
    .sort((left, right) => left.startsAt.localeCompare(right.startsAt) || left.id.localeCompare(right.id));
  return {
    sport, games, source, supported: true, partial,
    fetchedAt: metadata.map((entry) => entry?.fetchedAt).filter(Boolean).sort()[0] ?? null,
    status: !boards.length ? 'unavailable' : partial ? 'partial' : 'available',
  };
}

function scoreboardStatus(event, sport) {
  const detail = event.scoreDetail || event.status || '';
  if (!event.live || (detail && !/^in progress$|^live$/i.test(detail))) return detail;
  const period = event.period;
  const quarterSport = ['nba', 'wnba', 'nfl', 'ncaaf'].includes(sport);
  const periodLabel = !period ? '' : sport === 'ncaab' ? (period <= 2 ? `Half ${period}` : `OT ${period - 2}`)
    : quarterSport ? (period <= 4 ? `Q${period}` : `OT ${period - 4}`)
    : sport === 'nhl' ? (period <= 3 ? `P${period}` : 'OT')
    : sport === 'mlb' ? `Inning ${period}` : '';
  return [periodLabel, event.clock].filter(Boolean).join(' · ') || 'Live';
}

export async function loadScoresDay(sport, day, end = day) {
  const config = Object.hasOwn(SUPPORTED_CONTEXT, sport) ? SUPPORTED_CONTEXT[sport] : null;
  const startTime = Date.parse(day);
  const endTime = Date.parse(end);
  if (!config || ![day, end].every(value => /^\d{4}-\d{2}-\d{2}$/.test(value))
    || !(endTime >= startTime && endTime - startTime <= 6 * 86_400_000)) {
    throw new TypeError('Choose a league and a range of up to seven days.');
  }
  const today = easternContextDay(Date.now());
  const days = Array.from({length: (endTime - startTime) / 86_400_000 + 1}, (_, index) =>
    new Date(startTime + index * 86_400_000).toISOString().slice(0, 10));
  const results = await Promise.allSettled(days.map(date => {
    const compact = date.replaceAll('-', '');
    return contextBoard(sport, config, compact, compact === today ? 30_000 : 300_000);
  }));
  const unavailableDays = days.filter((_, index) => results[index].status === 'rejected');
  if (unavailableDays.length === days.length) throw new Error('ESPN scores unavailable.');
  const events = new Map();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const event of result.value) events.set(event.id, event);
  }
  const games = Array.from(events.values(), event => ({
    ...scheduleGame(event, sport, config),
    phase: event.live ? 'live' : event.completed ? 'final' : event.scheduled ? 'upcoming' : 'other',
    status: scoreboardStatus(event, sport),
    scores: event.scores,
  })).filter(game => game.date >= day && game.date <= end)
    .sort((left, right) => left.startsAt.localeCompare(right.startsAt));
  return { games, unavailableDays };
}

// The last 8 days, plus the day of each older start time in `starts`, so ungraded games are still found after an outage.
export async function loadModelScoreboardResults(sport, now = Date.now(), starts = []) {
  const config = SUPPORTED_CONTEXT[sport];
  const days = Array.from(new Set([
    ...Array.from({ length: 8 }, (_, index) => now - index * 86_400_000),
    ...starts.filter(start => start < now),
  ].map(easternContextDay)));
  const batches = await Promise.allSettled(days.map((day, index) =>
    contextBoard(sport, config, day, index < 2 ? 60_000 : 900_000)));
  if (batches.every(batch => batch.status === 'rejected')) throw new Error('ESPN results unavailable.');
  return [...new Map(batches.flatMap(batch => batch.status === 'fulfilled' ? batch.value : [])
    .filter(event => event.completed && Date.parse(event.startsAt) < now)
    .map(event => [event.id, {
      id: event.id, sport, startsAt: event.startsAt, winner: event.winner, scores: event.scores, regulation: event.regulation,
      home: event.teams.find(team => team.side === 'home'), away: event.teams.find(team => team.side === 'away'),
    }])).values()];
}

export async function loadNbaModelResults(now = Date.now()) {
  const today = easternContextDay(now);
  const noon = Date.parse(`${today.slice(0, 4)}-${today.slice(4, 6)}-${today.slice(6)}T12:00:00Z`);
  const days = Array.from({ length: 36 }, (_, index) => easternContextDay(noon - index * 86_400_000));
  const boards = [];
  for (let index = 0; index < days.length; index += 6) {
    const batch = await Promise.all(days.slice(index, index + 6).map((day, offset) =>
      contextBoard('nba', SUPPORTED_CONTEXT.nba, day, index + offset < 2 ? 60_000 : 3_600_000)));
    boards.push(...batch);
  }
  if (boards.some(board => contextBoardMetadata.get(board)?.capped)) throw new Error('NBA results were incomplete.');
  return [...new Map(boards.flat().filter(event => ['home', 'away'].includes(event.winner) && Date.parse(event.startsAt) < now)
    .map(event => [event.id, {
      id: event.id, startsAt: event.startsAt, day: easternContextDay(Date.parse(event.startsAt)), source: event.source,
      home: event.teams.find(team => team.side === 'home'), away: event.teams.find(team => team.side === 'away'),
      winner: event.winner, sport: 'nba',
    }])).values()];
}

export async function loadNflModelResults(now = Date.now()) {
  const config = SUPPORTED_CONTEXT.nfl;
  const base = `${ESPN_API}/${config.path}/scoreboard`;
  const current = await contextJSON(base);
  const season = Number(current.season?.year);
  const phase = Number(current.season?.type);
  const week = Number(current.week?.number);
  if (!Number.isInteger(season) || season < 2000 || season > 2100) throw new Error('NFL season unavailable.');
  if (phase === 1) return [];
  const regular = phase === 2 && week > 0 ? Math.min(18, week) : 18;
  const requests = Array.from({ length: regular }, (_, index) => [2, index + 1]);
  if (phase === 3 && week > 0) {
    for (let index = 1; index <= Math.min(5, week); index++) requests.push([3, index]);
  }
  const events = [];
  for (let index = 0; index < requests.length; index += 5) {
    const batch = await Promise.all(requests.slice(index, index + 5).map(([type, number]) => {
      const url = `${base}?dates=${season}&seasontype=${type}&week=${number}&limit=150`;
      return contextCache(contextBoards, url, 300_000, 64, async () => {
        const payload = await contextJSON(url);
        if (!Array.isArray(payload.events)) throw new Error('NFL results unavailable.');
        return payload.events.map(event => normalizeContextEvent(event, 'nfl', config)).filter(Boolean);
      });
    }));
    events.push(...batch.flat());
  }
  return [...new Map(events.filter(event => ['home', 'away'].includes(event.winner) && Date.parse(event.startsAt) < now)
    .map(event => [event.id, {
      id: event.id, startsAt: event.startsAt, day: easternContextDay(Date.parse(event.startsAt)), source: event.source,
      home: event.teams.find(team => team.side === 'home'), away: event.teams.find(team => team.side === 'away'),
      winner: event.winner, sport: 'nfl',
    }])).values()];
}

export function sameScheduledTeams(first, second, sport) {
  const aliases = (team) => [team?.name ?? team, ...contextList(team?.aliases)]
    .map((name) => contextNameKey(name, sport)).filter((key) => key.length > 3);
  const names = aliases(second);
  return aliases(first).some((key) => names.includes(key));
}

export function sameScheduledMatchup(left, right) {
  if (!left?.sport || left.sport !== right?.sport
    || !(Math.abs(Date.parse(left.startsAt) - Date.parse(right.startsAt)) <= MAX_TIME_DIFFERENCE)) return false;
  const sport = left.sport;
  return (sameScheduledTeams(left.away, right.away, sport) && sameScheduledTeams(left.home, right.home, sport))
    || (sameScheduledTeams(left.away, right.home, sport) && sameScheduledTeams(left.home, right.away, sport));
}

function findContextEvent(events, away, home, time, sport) {
  const matches = events.flatMap((event) => {
    const [first, second] = event.teams;
    const score = (team, name) => {
      if (team.aliases.includes(name)) return 2;
      return [team.shortName, team.abbreviation].some(label => contextNameKey(label, sport) === name) ? 1 : 0;
    };
    const [firstAway, firstHome, secondAway, secondHome] = [score(first, away), score(first, home), score(second, away), score(second, home)];
    const direct = firstAway && secondHome ? firstAway + secondHome : 0;
    const reversed = firstHome && secondAway ? firstHome + secondAway : 0;
    const quality = Math.max(direct, reversed);
    const difference = Math.abs(Date.parse(event.startsAt) - time);
    return quality && direct !== reversed && difference <= MAX_TIME_DIFFERENCE
      ? [{ event, difference, quality, awayId: direct > reversed ? first.id : second.id }]
      : [];
  }).sort((left, right) => right.quality - left.quality || left.difference - right.difference);
  const [best, next] = matches;
  if (next && next.quality === best.quality && next.difference - best.difference < 5 * 60 * 1000) return null;
  return best ?? null;
}

function finiteContextScore(value) {
  if (typeof value === 'string' && !/^\d{1,3}$/.test(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const score = Number(value);
  return Number.isInteger(score) && score >= 0 && score <= 400 ? score : null;
}

function recentContextGames(summary, event, team, sport) {
  const teamResults = contextList(summary.lastFiveGames).find((group) => contextId(group?.team?.id) === team.id);
  const before = Math.min(Date.parse(event.startsAt), Date.now());
  const recent = new Map();
  for (const row of contextList(teamResults?.events)) {
    const id = contextId(row?.id);
    const date = contextDate(row?.gameDate);
    const home = contextId(row?.homeTeamId);
    const away = contextId(row?.awayTeamId);
    const side = home === team.id ? 'home' : away === team.id ? 'away' : null;
    const opponent = contextText(row?.opponent?.displayName, 100);
    const opponentId = contextId(row?.opponent?.id);
    const scoreFor = finiteContextScore(side === 'home' ? row?.homeTeamScore : row?.awayTeamScore);
    const scoreAgainst = finiteContextScore(side === 'home' ? row?.awayTeamScore : row?.homeTeamScore);
    const result = row?.gameResult === 'D' ? 'T' : row?.gameResult;
    const reported = [row?.leagueName, row?.leagueAbbreviation].map(contextKey).filter(Boolean);
    if (!id || id === event.id || !date || Date.parse(date) >= before || !side || !opponent || !opponentId
      || opponentId !== (side === 'home' ? away : home) || scoreFor === null || scoreAgainst === null || !['W', 'L', 'T'].includes(result)) continue;
    if ((reported.length || sport === 'soccer') && !reported.some((label) => event.leagueLabels.includes(label))) continue;
    const url = contextGameLink(contextLinks(row?.links), id) ?? null;
    recent.set(id, { id, opponent, date, side, scoreFor, scoreAgainst, result, url });
  }
  return [...recent.values()].sort((left, right) => right.date.localeCompare(left.date)).slice(0, 5);
}

function injuryContextNotes(summary, event, team) {
  const report = contextList(summary.injuries).find((group) => contextId(group?.team?.id) === team.id);
  const notes = [];
  for (const injury of contextList(report?.injuries).slice(0, 20)) {
    const athlete = contextText(injury?.athlete?.displayName ?? injury?.athlete?.fullName, 90);
    const status = contextText(injury?.status, 35);
    if (!athlete || !status) continue;
    const reason = contextText(injury?.details?.type, 55);
    notes.push({
      type: 'injury', title: `${athlete} · ${status}`, team: team.name,
      detail: reason || null, date: contextDate(injury?.date),
      url: contextLinks(injury?.athlete?.links)[0] ?? event.source,
    });
  }
  return notes.sort((left, right) => (right.date ?? '').localeCompare(left.date ?? '')).slice(0, 3);
}

function lineupContextNote(summary, event, team) {
  const roster = contextList(summary.rosters).find((group) => contextId(group?.team?.id) === team.id);
  const starters = contextList(roster?.roster)
    .filter((entry) => entry?.starter === true && entry?.active !== false)
    .map((entry) => contextText(entry?.athlete?.displayName ?? entry?.athlete?.fullName, 80)).filter(Boolean);
  if (starters.length < 2) return [];
  return [{
    type: 'lineup', title: 'ESPN-listed starters', team: team.name,
    detail: starters.slice(0, 12).join(', '), date: null, url: event.source,
  }];
}

function newsContextNotes(summary, event) {
  const notes = new Map();
  for (const article of [summary.article, ...contextList(summary.news?.articles).slice(0, 12)]) {
    const exact = contextId(article?.gameId) === event.id;
    const categoryTeams = contextList(article?.categories).filter((entry) => entry?.type === 'team')
      .map((entry) => contextId(entry?.teamId ?? entry?.team?.id));
    if (!exact && !event.teams.every((team) => categoryTeams.includes(team.id))) continue;
    const title = contextText(article?.headline ?? article?.title, 150);
    const url = contextURL(article?.links?.web?.href) ?? contextURL(article?.links?.mobile?.href);
    if (!title || !url) continue;
    notes.set(title, { type: 'news', title, team: null, detail: null, date: contextDate(article?.published), url });
  }
  return [...notes.values()].sort((left, right) => (right.date ?? '').localeCompare(left.date ?? '')).slice(0, 2);
}

function verifiedContextSummary(payload, event, sport) {
  const competition = contextList(payload?.header?.competitions).find((candidate) => contextId(candidate?.id) === event.id);
  const participants = contextList(competition?.competitors).map((entry) => contextId(entry?.team?.id ?? entry?.id));
  if (contextId(payload?.header?.id) !== event.id || !event.teams.every(({ id }) => participants.includes(id))) {
    throw new Error('ESPN summary did not match this event.');
  }
  const predictions = Object.fromEntries(event.teams.flatMap(team => {
    const value = payload.predictor?.[team.side + 'Team'];
    const chance = value?.gameProjection == null || value.gameProjection === '' ? NaN : Number(value.gameProjection);
    return contextId(value?.id) === team.id && Number.isFinite(chance) && chance > 0 && chance < 100 ? [[team.side, chance / 100]] : [];
  }));
  return {
    moneyline: event.scheduled ? espnMoneyline(payload.pickcenter, sport) : null,
    prediction: Math.abs(predictions.home + predictions.away - 1) <= .005 ? predictions : null,
    recent: Object.fromEntries(event.teams.map((team) => [team.id, recentContextGames(payload, event, team, sport)])),
    notes: [
      ...event.teams.flatMap((team) => injuryContextNotes(payload, event, team)),
      ...event.teams.flatMap((team) => lineupContextNote(payload, event, team)),
      ...newsContextNotes(payload, event),
    ],
  };
}

function contextSummary(event, sport) {
  const url = new URL(`${ESPN_API}/${event.summaryPath}/summary`);
  url.searchParams.set('event', event.id);
  return contextCache(contextDetails, url.href, 90_000, 64,
    async () => verifiedContextSummary(await contextJSON(url), event, sport));
}

function teamSchedule(event, team) {
  const url = `${ESPN_API}/${event.summaryPath}/teams/${team.id}/schedule`;
  return contextCache(contextTeamSchedules, url, 300_000, 64, async () => {
    const payload = await contextJSON(url);
    if (contextId(payload?.team?.id) !== team.id || !Array.isArray(payload.events)) {
      throw new Error('ESPN schedule did not match this team.');
    }
    return payload.events;
  });
}

async function fillRecentGames(event, team, fromSummary) {
  if (fromSummary.length >= 5) return fromSummary;
  const schedule = await teamSchedule(event, team).catch(() => []);
  const recent = new Map(fromSummary.map(game => [game.id, game]));
  const before = Math.min(Date.parse(event.startsAt), Date.now());
  for (const row of schedule) {
    const id = contextId(row?.id);
    const competition = contextList(row?.competitions).find(entry => contextId(entry?.id) === id);
    const date = contextDate(competition?.date ?? row?.date);
    const state = competition?.status?.type;
    if (!id || id === event.id || recent.has(id) || !date || Date.parse(date) >= before
      || state?.state !== 'post' || state.completed !== true
      || /postpon|cancel|suspend|forfeit|abandon/i.test([state.name, state.description].join(' '))) continue;
    const entries = contextList(competition.competitors);
    if (entries.length !== 2) continue;
    const own = entries.find(entry => contextId(entry.team?.id) === team.id);
    const opponent = entries.find(entry => entry !== own);
    const name = contextText(opponent?.team?.displayName, 100);
    const opponentId = contextId(opponent?.team?.id);
    const scores = [own, opponent].map(entry => finiteContextScore(entry?.score?.value ?? entry?.score));
    const [scoreFor, scoreAgainst] = scores;
    const side = own?.homeAway;
    if (!name || !opponentId || opponentId === team.id || !['home', 'away'].includes(side) || scores.includes(null)) continue;
    const result = scoreFor === scoreAgainst ? 'T' : scoreFor > scoreAgainst ? 'W' : 'L';
    const url = contextGameLink(contextLinks(row?.links), id);
    recent.set(id, { id, opponent: name, date, side, scoreFor, scoreAgainst, result, url: url ?? null });
  }
  return [...recent.values()].sort((left, right) => right.date.localeCompare(left.date)).slice(0, 5);
}

function contextResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': status === 200 ? 'private, max-age=30' : 'private, no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

export async function handleMatchupContext(request) {
  if (request.method !== 'GET') return contextResponse({ error: 'Use GET for matchup context.' }, 405, { Allow: 'GET' });
  const params = new URL(request.url).searchParams;
  const sport = params.get('sport');
  const awayName = params.get('away');
  const homeName = params.get('home');
  const eventId = contextId(params.get('eventId'));
  const startsAt = contextDate(params.get('startsAt'));
  const fields = ['sport', 'away', 'home', 'startsAt'];
  if (fields.some((field) => params.getAll(field).length !== 1) || !/^[a-z]{2,12}$/.test(sport ?? '')
    || (params.has('eventId') && (!eventId || params.getAll('eventId').length !== 1))
    || !startsAt || [awayName, homeName].some((name) => !name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name))) {
    return contextResponse({ error: 'Enter one supported sport, both team names, and an ISO start time.' }, 400);
  }
  const names = [awayName, homeName].map((name) => contextNameKey(name, sport));
  if (names.some((name) => name.length < 2) || names[0] === names[1]) {
    return contextResponse({ error: 'Enter two distinct team names or abbreviations.' }, 400);
  }
  const config = Object.hasOwn(SUPPORTED_CONTEXT, sport) ? SUPPORTED_CONTEXT[sport] : null;
  const source = { name: 'ESPN', url: config ? `${ESPN_WEB}/${config.web}/scoreboard` : ESPN_WEB };
  const unavailable = (reason, status = 200) => contextResponse({ source, matched: false, reason, teams: [], notes: [] }, status);
  if (!config) return unavailable('unsupported_sport');
  const time = Date.parse(startsAt);
  const days = scheduleDates(time - MAX_TIME_DIFFERENCE, time + MAX_TIME_DIFFERENCE);
  const boards = await Promise.allSettled(days.map(day => contextBoard(sport, config, day)));
  const events = [...new Map(boards.flatMap(board => board.status === 'fulfilled' ? board.value : [])
    .map(event => [event.id, event])).values()];
  const hint = eventId ? events.find(event => event.id === eventId) : null;
  const match = (hint && findContextEvent([hint], ...names, time, sport)) ?? findContextEvent(events, ...names, time, sport);
  if (!match) return boards.some(board => board.status === 'rejected')
    ? unavailable('source_unavailable', 503) : unavailable('no_matching_event');
  const { event, awayId } = match;

  let details = null;
  try {
    details = await contextSummary(event, sport);
  } catch {
    // The exact scoreboard match still supplies records when the ESPN summary is missing.
  }
  const oddsOnly = params.get('view') === 'odds';
  const teams = await Promise.all(event.teams.toSorted((left, right) => left.side.localeCompare(right.side))
    .map(async ({ aliases, ...team }) => ({
      ...team, requestedSide: team.id === awayId ? 'away' : 'home',
      recent: oddsOnly ? [] : await fillRecentGames(event, team, details?.recent[team.id] ?? []),
    })));
  const reversed = event.teams.find(team => team.side === 'away')?.id !== awayId;
  const orient = sides => !sides || !reversed ? sides : { ...sides, home: sides.away, away: sides.home };
  const moneyline = details?.moneyline ?? event.moneyline;
  return contextResponse({
    source: { name: 'ESPN', url: event.source }, matched: true, detailsAvailable: Boolean(details),
    event: { id: event.id, startsAt: event.startsAt, status: event.status, venue: event.venue },
    teams, notes: oddsOnly ? [] : details?.notes ?? [],
    espnMoneyline: moneyline ? { ...moneyline, prices: orient(moneyline.prices) } : null,
    prediction: orient(details?.prediction) ?? null,
  });
}
