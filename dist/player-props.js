/** Live player props for the Odds Board. Main two-way lines only, sportsbooks only. */

import { chooseMainLine, imp, pairBalance } from './model/odds.js';
import { decideProp, propFeatures } from './model/props.js';
import { starsFromEdge } from './model/strength.js';

export const PROP_BOARD_SPORTS = ['nba', 'nfl', 'nhl', 'ncaab'];
export const PROP_FETCH_BUDGET = 35;
const PROP_PAGE_LIMIT = 500;
const PROP_MAX_PAGES = 4;
const PROP_HORIZON_HOURS = 96;

const FEEDS = {
  nba: { label: 'NBA', site: 'basketball/nba', core: 'basketball/leagues/nba', log: 'basketball/nba' },
  nfl: { label: 'NFL', site: 'football/nfl', core: 'football/leagues/nfl', log: 'football/nfl' },
  nhl: { label: 'NHL', site: 'hockey/nhl', core: 'hockey/leagues/nhl', log: 'hockey/nhl' },
  ncaab: {
    label: 'College basketball',
    site: 'basketball/mens-college-basketball',
    core: 'basketball/leagues/mens-college-basketball',
    log: 'basketball/mens-college-basketball',
    groups: 50,
  },
};

const TOTAL_MARKETS = [
  ['Total Points, Rebounds, and Assists', 'pra', 'Pts + Reb + Ast', 'points_rebounds_assists', 'pra'],
  ['Total Points and Rebounds', 'points_rebounds', 'Points + Rebounds', 'points_rebounds', 'pr'],
  ['Total Points and Assists', 'points_assists', 'Points + Assists', 'points_assists', 'pa'],
  ['Total Rebounds and Assists', 'rebounds_assists', 'Rebounds + Assists', 'rebounds_assists', 'ar'],
  ['Total Assists and Rebounds', 'rebounds_assists', 'Rebounds + Assists', 'rebounds_assists', 'ar'],
  ['Total 3-Point Field Goals', 'threes', 'Made threes', 'threes', 'threes'],
  ['Total Passing Touchdowns', 'passing_touchdowns', 'Passing touchdowns', 'passing_touchdowns', 'pass_td'],
  ['Total Passing Yards', 'passing_yards', 'Passing yards', 'passing_yards', 'pass_yds'],
  ['Total Rushing Yards', 'rushing_yards', 'Rushing yards', 'rushing_yards', 'rush_yds'],
  ['Total Receiving Yards', 'receiving_yards', 'Receiving yards', 'receiving_yards', 'rec_yds'],
  ['Total Receptions', 'receptions', 'Receptions', 'receptions', 'rec'],
  ['Total Carries', 'carries', 'Carries', 'carries', 'carries'],
  ['Total Pass Completions', 'completions', 'Completions', 'completions', 'completions'],
  ['Total Shots on Goal', 'shots_on_goal', 'Shots on goal', 'shots_on_goal', 'sog'],
  ['Total Rebounds', 'rebounds', 'Rebounds', 'rebounds', 'reb'],
  ['Total Assists', 'assists', 'Assists', 'assists', 'ast'],
  ['Total Points', 'points', 'Points', 'points', 'pts'],
  ['Total Steals', 'steals', 'Steals', 'steals', 'stl'],
  ['Total Blocks', 'blocks', 'Blocks', 'blocks', 'blk'],
  ['Total Turnovers', 'turnovers', 'Turnovers', 'turnovers', 'tov'],
  ['Total Saves', 'saves', 'Saves', 'saves', 'saves'],
  ['Total Goals', 'goals', 'Goals', 'goals', 'goals'],
];

const MILESTONE_FAMILY = [
  [/points\s*\+\s*rebounds\s*\+\s*assists|points\s*,\s*rebounds\s*,\s*and\s*assists/i, 'points_rebounds_assists'],
  [/points\s*\+\s*rebounds|points\s+and\s+rebounds/i, 'points_rebounds'],
  [/points\s*\+\s*assists|points\s+and\s+assists/i, 'points_assists'],
  [/rebounds\s*\+\s*assists|assists\s*\+\s*rebounds|assists\s+and\s+rebounds|rebounds\s+and\s+assists/i, 'rebounds_assists'],
  [/3-point|three point|made threes/i, 'threes'],
  [/passing yards/i, 'passing_yards'],
  [/rushing yards/i, 'rushing_yards'],
  [/receiving yards/i, 'receiving_yards'],
  [/receptions/i, 'receptions'],
  [/shots on goal/i, 'shots_on_goal'],
  [/rebounds/i, 'rebounds'],
  [/assists/i, 'assists'],
  [/steals/i, 'steals'],
  [/blocks/i, 'blocks'],
  [/turnovers/i, 'turnovers'],
  [/saves/i, 'saves'],
  [/goals/i, 'goals'],
  [/points/i, 'points'],
];

const STAT_COLUMNS = {
  points: ['points'],
  rebounds: ['totalRebounds', 'rebounds'],
  assists: ['assists'],
  threes: ['threePointFieldGoalsMade-threePointFieldGoalsAttempted'],
  pra: ['points', 'totalRebounds', 'assists'],
  points_rebounds: ['points', 'totalRebounds'],
  points_assists: ['points', 'assists'],
  rebounds_assists: ['totalRebounds', 'assists'],
  steals: ['steals'],
  blocks: ['blocks'],
  turnovers: ['turnovers'],
  passing_yards: ['passingYards'],
  rushing_yards: ['rushingYards'],
  receiving_yards: ['receivingYards'],
  receptions: ['receptions'],
  shots_on_goal: ['shotsOnGoal', 'shots'],
  saves: ['saves'],
  goals: ['goals'],
};

const EASTERN_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

const BANNED_RESEARCH = /posted a better price|sportsbooks quote|after margin is removed|market estimates reflect sportsbook prices|polymarket|kalshi|no-vig|vig |sportsbook/i;

function propText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function propAmerican(value) {
  const text = typeof value === 'number' ? String(value) : propText(value).replace('−', '-').replace(/^\+/, '');
  if (!/^[+-]?\d+$/.test(text)) return null;
  const price = Number(text);
  return Number.isInteger(price) && Math.abs(price) >= 100 && Math.abs(price) <= 10_000 ? price : null;
}

function propLine(value) {
  const text = propText(value == null ? '' : String(value)).replace('−', '-').replace(/[+ou]/gi, '');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text)) return null;
  const line = Number(text);
  return Number.isFinite(line) ? line : null;
}

function propStamp(value) {
  const time = Date.parse(value ?? '');
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function dayKey(time) {
  return EASTERN_DAY.format(new Date(time)).replace(/-/g, '');
}

function propDays(now, hours = PROP_HORIZON_HOURS) {
  const start = dayKey(now);
  const end = dayKey(now + hours * 60 * 60 * 1000);
  const cursor = new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(4, 6)) - 1, Number(start.slice(6, 8))));
  const days = [];
  for (let count = 0; count < 6; count += 1) {
    const key = cursor.toISOString().slice(0, 10).replace(/-/g, '');
    if (key > end) break;
    days.push(key);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

export function propScoreboardUrl(sport, day) {
  const feed = FEEDS[sport];
  if (!feed) return '';
  if (day != null && !/^\d{8}$/.test(day)) return '';
  const url = new URL(`https://site.api.espn.com/apis/site/v2/sports/${feed.site}/scoreboard`);
  if (day) url.searchParams.set('dates', day);
  url.searchParams.set('limit', feed.groups ? '300' : '100');
  if (feed.groups) url.searchParams.set('groups', String(feed.groups));
  return url.href;
}

function canonicalMarketName(name) {
  return propText(name).replace(/\s*\([^)]*incl\.?\s*overtime[^)]*\)/ig, '').replace(/\s+/g, ' ').trim();
}

function marketSpec(name) {
  const text = canonicalMarketName(name);
  if (!text || /milestone|alternate|\balt\b|\byes\b|first basket|double double|triple double|anytime|team total|\b1st\b|first half|quarter|\bperiod\b|inning/i.test(text)) {
    return null;
  }
  if (/^overtime\b|will there be overtime/i.test(text)) return null;
  return TOTAL_MARKETS.find(([label]) => text === label) || null;
}

function milestoneFamily(name) {
  const text = propText(name);
  if (!/milestone/i.test(text)) return '';
  return MILESTONE_FAMILY.find(([pattern]) => pattern.test(text))?.[1] || '';
}

function athleteIdFrom(item) {
  const ref = propText(item?.athlete?.$ref || item?.athlete?.id);
  const match = ref.match(/athletes\/(\d{1,12})/);
  if (match) return match[1];
  return /^\d{1,12}$/.test(ref) ? ref : '';
}

function readQuote(item) {
  const name = propText(item?.type?.name);
  const athleteId = athleteIdFrom(item);
  const line = propLine(item?.current?.target?.value ?? item?.odds?.total?.value);
  const price = propAmerican(item?.odds?.american?.value);
  if (!athleteId || line == null) return null;
  const family = milestoneFamily(name);
  if (family) {
    if (price == null) return null;
    return { milestone: true, athleteId, family, line, price };
  }
  const spec = marketSpec(name);
  if (!spec) return null;
  const [, stat, label, statFamily, kind] = spec;
  return {
    milestone: false,
    athleteId,
    stat,
    label,
    statFamily,
    kind,
    line,
    price,
    quotedAt: propStamp(item?.lastUpdated),
  };
}

function assignSides(first, second, milestones) {
  const priced = first.price != null && second.price != null;
  if (!priced && (first.price != null || second.price != null)) return null;
  const above = (milestones || []).find(row => row.athleteId === first.athleteId && row.family === first.statFamily
    && Math.abs(row.line - (first.line + 0.5)) < 0.051);
  let over = first;
  let under = second;
  if (priced && above && imp(above.price) != null && imp(first.price) != null && imp(second.price) != null) {
    const target = imp(above.price);
    const firstGap = Math.abs(imp(first.price) - target);
    const secondGap = Math.abs(imp(second.price) - target);
    if (secondGap + 0.04 < firstGap) {
      over = second;
      under = first;
    }
  }
  return {
    athleteId: first.athleteId,
    stat: first.stat,
    label: first.label,
    kind: first.kind,
    line: first.line,
    over: priced ? over.price : null,
    under: priced ? under.price : null,
    quotedAt: over.quotedAt || under.quotedAt || first.quotedAt || second.quotedAt || null,
    balance: priced ? pairBalance(over.price, under.price) : 0,
    book: 'draftkings',
  };
}

/** Collapse one event's prop feed to two-way main lines. Milestones and one-way markets are dropped. */
export function mainLinesFromPropItems(items) {
  const quotes = [];
  const milestones = [];
  for (const item of Array.isArray(items) ? items : []) {
    const row = readQuote(item);
    if (!row) continue;
    if (row.milestone) milestones.push(row);
    else quotes.push(row);
  }
  const grouped = new Map();
  for (const row of quotes) {
    const key = `${row.athleteId}|${row.stat}|${row.line}`;
    const bucket = grouped.get(key) || [];
    bucket.push(row);
    grouped.set(key, bucket);
  }
  const pairs = [];
  for (const bucket of grouped.values()) {
    if (bucket.length !== 2) continue;
    const pair = assignSides(bucket[0], bucket[1], milestones);
    if (!pair || !Number.isFinite(pair.balance)) continue;
    pairs.push(pair);
  }
  const byPlayerStat = new Map();
  for (const pair of pairs) {
    const key = `${pair.athleteId}|${pair.stat}`;
    const bucket = byPlayerStat.get(key) || [];
    bucket.push(pair);
    byPlayerStat.set(key, bucket);
  }
  const mains = [];
  for (const bucket of byPlayerStat.values()) {
    const priced = bucket.filter(pair => pair.over != null && pair.under != null);
    const pool = priced.length ? priced : (bucket.length === 1 ? bucket : []);
    const chosen = chooseMainLine(pool);
    if (!chosen?.pairs?.length) continue;
    const best = chosen.pairs.slice().sort((left, right) => left.balance - right.balance)[0];
    mains.push({
      ...best,
      line: chosen.line,
      main: true,
      alt: 0,
      yes: 0,
      milestone: 0,
    });
  }
  return mains;
}

function inactiveStatus(status) {
  return /^(?:out|ir|injured reserve|suspended|suspension)$/i.test(propText(status));
}

function injuryFromAthlete(athlete) {
  const statusName = propText(athlete?.status?.name || athlete?.status?.type);
  const rows = Array.isArray(athlete?.injuries) ? athlete.injuries : [];
  const row = rows.find(item => item && (item.status || item.shortComment || item.longComment)) || null;
  const status = propText(row?.status || (statusName && !/^active$/i.test(statusName) ? statusName : ''));
  if (!status) return null;
  const detail = propText(row?.shortComment || row?.details?.detail || row?.longComment).replace(/\s+/g, ' ').slice(0, 280);
  return { status, detail };
}

function rosterIndex(roster) {
  const map = new Map();
  for (const athlete of Array.isArray(roster?.athletes) ? roster.athletes : []) {
    const id = propText(athlete?.id);
    const name = propText(athlete?.displayName || athlete?.fullName);
    if (!/^\d{1,12}$/.test(id) || !name) continue;
    map.set(id, {
      id,
      name,
      position: propText(athlete?.position?.displayName || athlete?.position?.abbreviation),
      injury: injuryFromAthlete(athlete),
    });
  }
  return map;
}

function eventSpread(competition) {
  const row = (Array.isArray(competition?.odds) ? competition.odds : [])
    .find(item => /draft\s*kings/i.test(item?.provider?.name || item?.provider?.displayName || ''));
  if (!row) return { providerId: '', spread: null };
  const providerId = propText(row.provider?.id);
  const home = propLine(row?.pointSpread?.home?.close?.line ?? row?.pointSpread?.home?.line ?? row?.spread);
  return { providerId: /^\d+$/.test(providerId) ? providerId : '100', spread: home };
}

export function eventsFromScoreboard(payload, sport, now = Date.now(), hours = PROP_HORIZON_HOURS) {
  const feed = FEEDS[sport];
  if (!feed || !Array.isArray(payload?.events)) return [];
  const games = [];
  for (const event of payload.events) {
    const eventId = propText(event?.id);
    if (!/^\d{1,12}$/.test(eventId)) continue;
    const competition = (Array.isArray(event.competitions) ? event.competitions : [])
      .find(row => propText(row?.id) === eventId) || event.competitions?.[0];
    const startsAt = propStamp(competition?.date || event?.date);
    const competitors = Array.isArray(competition?.competitors) ? competition.competitors : [];
    const away = competitors.find(row => row?.homeAway === 'away');
    const home = competitors.find(row => row?.homeAway === 'home');
    const awayName = propText(away?.team?.displayName);
    const homeName = propText(home?.team?.displayName);
    const state = competition?.status?.type || event?.status?.type || {};
    const statusText = `${state?.name || ''} ${state?.description || ''}`;
    if (!startsAt || !awayName || !homeName) continue;
    if (state?.state === 'post' || state?.completed === true || /final|cancel|postpon|forfeit|abandon|suspend/i.test(statusText)) continue;
    const start = Date.parse(startsAt);
    const inPlay = state?.state === 'in';
    if (!Number.isFinite(start) || start > now + hours * 60 * 60 * 1000) continue;
    if (!inPlay && start < now - 3 * 60 * 60 * 1000) continue;
    const { providerId, spread } = eventSpread(competition);
    if (!providerId) continue;
    const record = (row) => {
      const summary = propText(row?.record?.summary || row?.records?.find(item => item?.type === 'total')?.summary || row?.record);
      return /^\d{1,3}-\d{1,3}(?:-\d{1,3})?$/.test(summary) ? summary : '';
    };
    games.push({
      eventId,
      sport,
      league: feed.label,
      startsAt,
      inPlay,
      providerId,
      spread,
      away: {
        id: propText(away?.team?.id),
        name: awayName,
        code: propText(away?.team?.abbreviation).slice(0, 5).toUpperCase(),
        record: record(away),
      },
      home: {
        id: propText(home?.team?.id),
        name: homeName,
        code: propText(home?.team?.abbreviation).slice(0, 5).toUpperCase(),
        record: record(home),
      },
    });
  }
  return games.sort((left, right) => Number(right.inPlay) - Number(left.inPlay) || left.startsAt.localeCompare(right.startsAt)).slice(0, 8);
}

export function shapePropBoard({ sport, events, propsByEvent, rosters, athletes, fetchedAt }) {
  const feed = FEEDS[sport];
  const props = [];
  const games = [];
  for (const event of events || []) {
    const lines = mainLinesFromPropItems(propsByEvent?.[event.eventId] || []);
    const awayRoster = rosterIndex(rosters?.[event.away.id]);
    const homeRoster = rosterIndex(rosters?.[event.home.id]);
    const kept = [];
    for (const line of lines) {
      const listed = athleteById(athletes, line.athleteId);
      const listedHome = listed && String(listed.teamId) === String(event.home.id);
      const listedAway = listed && String(listed.teamId) === String(event.away.id);
      const homePlayer = listedHome ? listed : homeRoster.get(line.athleteId);
      const awayPlayer = listedAway ? listed : (!listed ? awayRoster.get(line.athleteId) : null);
      const player = homePlayer || awayPlayer;
      if (!player || inactiveStatus(player.injury?.status)) continue;
      const team = homePlayer ? event.home : event.away;
      const opponent = homePlayer ? event.away : event.home;
      kept.push({
        key: `${sport}:${event.eventId}:${player.id}:${line.stat}:${line.line}`,
        sport,
        eventId: event.eventId,
        athleteId: player.id,
        player: player.name,
        position: player.position,
        injury: player.injury,
        team: team.name,
        teamId: team.id,
        teamCode: team.code,
        teamRecord: team.record,
        opponent: opponent.name,
        opponentCode: opponent.code,
        home: Boolean(homePlayer),
        stat: line.stat,
        statLabel: line.label,
        kind: line.kind,
        line: line.line,
        over: line.over,
        under: line.under,
        quotedAt: line.quotedAt,
        boardFetchedAt: fetchedAt,
        spread: event.spread,
        startsAt: event.startsAt,
        inPlay: event.inPlay,
        league: event.league,
        away: event.away.name,
        homeName: event.home.name,
        main: true,
        alt: 0,
        yes: 0,
        milestone: 0,
        book: { id: 'draftkings', name: 'DraftKings' },
      });
    }
    if (!kept.length) continue;
    games.push({
      eventId: event.eventId,
      sport,
      league: event.league,
      startsAt: event.startsAt,
      inPlay: event.inPlay,
      away: event.away.name,
      home: event.home.name,
    });
    props.push(...kept);
  }
  props.sort((left, right) => left.startsAt.localeCompare(right.startsAt) || left.player.localeCompare(right.player) || left.stat.localeCompare(right.stat));
  return {
    sport,
    source: 'ESPN',
    book: 'DraftKings',
    league: feed?.label || sport,
    fetchedAt: fetchedAt || new Date().toISOString(),
    games,
    props,
    note: props.length ? '' : 'No live main-line props are currently posted.',
  };
}

async function readJson(url, fetchImpl, timeout) {
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error(`ESPN ${response.status}`);
  }
  const text = await response.text();
  if (text.length > 3_500_000) throw new Error('ESPN response was too large.');
  return JSON.parse(text);
}

function athleteById(athletes, athleteId) {
  if (!athletes) return null;
  const record = athletes instanceof Map ? athletes.get(String(athleteId)) : athletes[athleteId];
  return record?.name ? record : null;
}

function secureHref(value) {
  const text = propText(value);
  if (!text) return '';
  try {
    const url = new URL(text.replace(/^http:/, 'https:'));
    if (url.protocol !== 'https:' || url.hostname !== 'sports.core.api.espn.com') return '';
    return url.href;
  } catch {
    return '';
  }
}

/** Follow the DraftKings odds item to its propBets href. */
export async function propBetsHref(event, fetchImpl) {
  const feed = FEEDS[event.sport];
  if (!feed) return '';
  const root = `https://sports.core.api.espn.com/v2/sports/${feed.core}/events/${event.eventId}/competitions/${event.eventId}/odds?lang=en&region=us`;
  const payload = await readJson(root, fetchImpl, 8_000);
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const draft = items.find(item => /draft\s*kings/i.test(item?.provider?.name || '') || String(item?.provider?.id) === '100')
    || items.find(item => item?.propBets?.$ref);
  let href = secureHref(draft?.propBets?.$ref);
  if (!href && draft?.$ref) {
    const detail = await readJson(secureHref(draft.$ref), fetchImpl, 8_000);
    href = secureHref(detail?.propBets?.$ref);
  }
  if (!href) return '';
  const url = new URL(href);
  url.searchParams.set('limit', String(PROP_PAGE_LIMIT));
  url.searchParams.delete('page');
  return url.href;
}

function propBetsPageUrl(event, page) {
  const feed = FEEDS[event.sport];
  if (!feed || !/^\d{1,12}$/.test(String(event.eventId || ''))) return '';
  const provider = /^\d+$/.test(String(event.providerId || '')) ? String(event.providerId) : '100';
  const url = new URL(`https://sports.core.api.espn.com/v2/sports/${feed.core}/events/${event.eventId}/competitions/${event.eventId}/odds/${provider}/propBets`);
  url.searchParams.set('lang', 'en');
  url.searchParams.set('region', 'us');
  url.searchParams.set('limit', String(PROP_PAGE_LIMIT));
  url.searchParams.set('page', String(page));
  return url.href;
}

function rosterUrl(sport, teamId) {
  const feed = FEEDS[sport];
  if (!feed || !/^\d{1,12}$/.test(String(teamId || ''))) return '';
  return `https://site.api.espn.com/apis/site/v2/sports/${feed.site}/teams/${teamId}/roster`;
}

const athleteCache = new Map();
const rosterCache = new Map();

export function clearPlayerPropCache() {
  athleteCache.clear();
  rosterCache.clear();
}

function rememberRoster(sport, teamId, roster) {
  rosterCache.set(`${sport}:${teamId}`, { at: Date.now(), roster });
  for (const athlete of Array.isArray(roster?.athletes) ? roster.athletes : []) {
    const id = propText(athlete?.id);
    const name = propText(athlete?.displayName || athlete?.fullName);
    if (!/^\d{1,12}$/.test(id) || !name) continue;
    athleteCache.set(`${sport}:${id}`, {
      id,
      name,
      position: propText(athlete?.position?.displayName || athlete?.position?.abbreviation),
      teamId: String(teamId),
      injury: injuryFromAthlete(athlete),
      at: Date.now(),
    });
  }
}

async function loadAthlete(sport, athleteId, pull) {
  const key = `${sport}:${athleteId}`;
  const cached = athleteCache.get(key);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) return cached;
  const feed = FEEDS[sport];
  const payload = await pull(
    `https://sports.core.api.espn.com/v2/sports/${feed.core}/athletes/${athleteId}?lang=en&region=us`,
  );
  const teamRef = propText(payload?.team?.$ref);
  const teamId = teamRef.match(/teams\/(\d{1,12})/)?.[1] || '';
  const athlete = {
    id: String(payload?.id || athleteId),
    name: propText(payload?.displayName || payload?.fullName),
    position: propText(payload?.position?.displayName || payload?.position?.abbreviation),
    teamId,
    injury: injuryFromAthlete(payload),
    at: Date.now(),
  };
  if (athlete.name) athleteCache.set(key, athlete);
  return athlete.name ? athlete : null;
}

async function propItemsForEvent(event, pull, room) {
  const items = [];
  let sawTwoWay = false;
  for (let page = 1; page <= PROP_MAX_PAGES; page += 1) {
    if (!room()) break;
    const payload = await pull(propBetsPageUrl(event, page));
    if (!payload) break;
    const pageItems = Array.isArray(payload.items) ? payload.items : [];
    items.push(...pageItems);
    const twoWay = pageItems.some(item => marketSpec(item?.type?.name));
    if (twoWay) sawTwoWay = true;
    const pageCount = Number(payload.pageCount);
    if (!pageItems.length || (Number.isFinite(pageCount) && page >= pageCount)) break;
    if (sawTwoWay && !twoWay) break;
  }
  return items;
}

export async function loadPlayerProps({ sport, fetch: fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const feed = FEEDS[sport];
  if (!feed) {
    return {
      sport,
      source: 'ESPN',
      book: 'DraftKings',
      fetchedAt: new Date(now).toISOString(),
      games: [],
      props: [],
      note: 'No live main-line props are currently posted.',
    };
  }
  let fetches = 0;
  const pull = async (url) => {
    if (!url || fetches >= PROP_FETCH_BUDGET) return null;
    fetches += 1;
    try {
      return await readJson(url, fetchImpl, 8_000);
    } catch {
      return null;
    }
  };
  const seen = new Set();
  const events = [];
  const addBoard = (board) => {
    for (const event of eventsFromScoreboard(board, sport, now)) {
      if (seen.has(event.eventId)) continue;
      seen.add(event.eventId);
      events.push(event);
    }
  };
  addBoard(await pull(propScoreboardUrl(sport)));
  if (events.length < 4) {
    for (const day of propDays(now)) {
      if (events.length >= 4 || fetches >= PROP_FETCH_BUDGET - 8) break;
      addBoard(await pull(propScoreboardUrl(sport, day)));
    }
  }
  events.sort((left, right) => Number(right.inPlay) - Number(left.inPlay) || left.startsAt.localeCompare(right.startsAt));
  const slate = events.slice(0, 4);
  const propsByEvent = {};
  for (let index = 0; index < slate.length; index += 1) {
    const event = slate[index];
    const rosterReserve = (slate.length - index) * 2;
    propsByEvent[event.eventId] = await propItemsForEvent(
      event,
      pull,
      () => fetches < PROP_FETCH_BUDGET - rosterReserve,
    );
  }
  const active = slate.filter(event => mainLinesFromPropItems(propsByEvent[event.eventId] || []).length);
  const rosters = {};
  for (const event of active) {
    for (const teamId of [event.away.id, event.home.id]) {
      if (!teamId || rosters[teamId]) continue;
      const cached = rosterCache.get(`${sport}:${teamId}`);
      if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) {
        rosters[teamId] = cached.roster;
        continue;
      }
      const roster = await pull(rosterUrl(sport, teamId));
      if (!roster) continue;
      rosters[teamId] = roster;
      rememberRoster(sport, teamId, roster);
    }
  }
  const athleteIds = [...new Set(active.flatMap(event => mainLinesFromPropItems(propsByEvent[event.eventId] || []).map(line => line.athleteId)))];
  const athletes = new Map();
  for (const athleteId of athleteIds) {
    const cached = athleteCache.get(`${sport}:${athleteId}`);
    if (cached?.name && Date.now() - cached.at < 6 * 60 * 60 * 1000) athletes.set(String(athleteId), cached);
  }
  for (const athleteId of athleteIds) {
    if (athletes.has(String(athleteId)) || fetches >= PROP_FETCH_BUDGET) continue;
    try {
      const athlete = await loadAthlete(sport, athleteId, pull);
      if (athlete?.name) athletes.set(String(athleteId), athlete);
    } catch {
      // A missing name drops that player. It does not invent one.
    }
  }
  return shapePropBoard({
    sport,
    events: active,
    propsByEvent,
    rosters,
    athletes,
    fetchedAt: new Date(now).toISOString(),
  });
}

export function researchPropSports(intent = {}) {
  const named = intent.sport && FEEDS[intent.sport] ? [intent.sport] : [];
  if (intent.mode === 'props') return named.length ? named : ['nba', 'nfl'];
  if (named.length) return named;
  const stat = intent.stat;
  const slate = (sports) => [...new Set([...sports, 'nba', 'nfl'])].filter(sport => FEEDS[sport]);
  if (['rushing_yards', 'receiving_yards', 'passing_yards', 'passing_touchdowns', 'receptions', 'carries', 'completions'].includes(stat)) {
    return slate(['nfl']);
  }
  if (['shots_on_goal', 'saves', 'goals'].includes(stat)) return slate(['nhl']);
  if (intent.player) return slate(['nba', 'ncaab', 'nhl']);
  return ['nba', 'ncaab'];
}

function mainProp(prop) {
  return Boolean(prop) && prop.main !== false && !prop.alt && !prop.yes && !prop.milestone;
}

/** One group per player, with every posted main line and no alt or milestone rows. */
export function groupPlayerProps(props) {
  const groups = new Map();
  for (const prop of props || []) {
    if (!mainProp(prop) || !prop.player) continue;
    const key = `${prop.sport || ''}:${prop.athleteId || prop.player}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        player: prop.player,
        position: prop.position || '',
        team: prop.team || '',
        teamCode: prop.teamCode || '',
        opponent: prop.opponent || '',
        opponentCode: prop.opponentCode || '',
        home: Boolean(prop.home),
        away: prop.away || '',
        homeName: prop.homeName || '',
        startsAt: prop.startsAt || '',
        injury: prop.injury || null,
        sport: prop.sport || '',
        athleteId: prop.athleteId || '',
        lines: [],
      };
      groups.set(key, group);
    }
    group.lines.push(prop);
    if (!group.injury && prop.injury?.status) group.injury = prop.injury;
  }
  for (const group of groups.values()) {
    group.lines.sort((left, right) => String(left.statLabel || left.stat).localeCompare(String(right.statLabel || right.stat)));
  }
  return [...groups.values()].sort((left, right) => String(left.startsAt).localeCompare(String(right.startsAt)) || left.player.localeCompare(right.player));
}

/** Strongest main lines first. The list is the Prop Picks strip, capped so the board stays readable. */
export function propPickList(props, read = () => ({}), limit = 8) {
  return (props || [])
    .filter(mainProp)
    .map(prop => ({ prop, read: read(prop) || {} }))
    .sort((left, right) => (right.read.stars ?? 0) - (left.read.stars ?? 0)
      || (right.read.pSide ?? -1) - (left.read.pSide ?? -1)
      || String(left.prop.player).localeCompare(String(right.prop.player)))
    .slice(0, limit)
    .map(item => item.prop);
}

export function gamesFromPropBoard(board) {
  const byEvent = new Map();
  for (const prop of board?.props || []) {
    if (!prop?.main || prop.alt || prop.yes || prop.milestone) continue;
    let game = byEvent.get(prop.eventId);
    if (!game) {
      const awayCode = prop.home ? prop.opponentCode : prop.teamCode;
      const homeCode = prop.home ? prop.teamCode : prop.opponentCode;
      game = {
        id: `espn:${prop.sport}:${prop.eventId}`,
        sport: prop.sport,
        league: prop.league,
        startsAt: prop.startsAt,
        inPlay: Boolean(prop.inPlay),
        away: { name: prop.away, code: awayCode || '' },
        home: { name: prop.homeName, code: homeCode || '' },
        fetchedAt: prop.boardFetchedAt || prop.quotedAt,
        quoteSources: { draftkings: prop.quotedAt ? 'book' : 'board' },
        bookmakerUpdates: prop.quotedAt ? { draftkings: prop.quotedAt } : {},
        markets: [],
      };
      byEvent.set(prop.eventId, game);
    }
    game.markets.push({
      id: `prop:${prop.stat}:${prop.athleteId}:${prop.line}`,
      type: 'player-prop',
      stat: prop.stat,
      kind: prop.kind,
      player: prop.player,
      athleteId: prop.athleteId,
      position: prop.position || '',
      team: prop.team,
      teamCode: prop.teamCode,
      opponent: prop.opponent,
      opponentCode: prop.opponentCode,
      home: Boolean(prop.home),
      spread: prop.spread,
      injury: prop.injury || null,
      line: prop.line,
      label: `${prop.player} ${prop.statLabel}`,
      statLabel: prop.statLabel,
      main: true,
      alt: 0,
      yes: 0,
      milestone: 0,
      options: [
        { id: 'over', label: `Over ${prop.line}`, line: prop.line, odds: { draftkings: prop.over } },
        { id: 'under', label: `Under ${prop.line}`, line: prop.line, odds: { draftkings: prop.under } },
      ],
    });
  }
  return [...byEvent.values()];
}

function columnValue(names, stats, column) {
  const index = names.indexOf(column);
  if (index < 0) return null;
  const raw = stats?.[index];
  if (raw == null || raw === '') return null;
  if (String(column).includes('-')) {
    const made = Number(String(raw).split('-')[0]);
    const attempts = Number(String(raw).split('-')[1]);
    return {
      value: Number.isFinite(made) ? made : null,
      attempts: Number.isFinite(attempts) ? attempts : null,
    };
  }
  const value = Number(raw);
  return Number.isFinite(value) ? { value, attempts: null } : null;
}

function parseMinutes(names, stats) {
  const index = names.indexOf('minutes');
  if (index < 0) return null;
  const raw = propText(stats?.[index]);
  const clock = raw.match(/^(\d{1,3})(?::(\d{1,2}))?$/);
  if (!clock) return null;
  const minutes = Number(clock[1]) + (clock[2] ? Number(clock[2]) / 60 : 0);
  return minutes > 0 ? minutes : null;
}

export function parsePropLog(payload, stat, { opponent = '', now = Date.now() } = {}) {
  const columns = STAT_COLUMNS[stat];
  const names = Array.isArray(payload?.names) ? payload.names : [];
  if (!columns || columns.some(column => !names.includes(column))) return [];
  const games = new Map();
  for (const season of payload?.seasonTypes || []) {
    if (!/regular season|postseason|playoffs/i.test(season?.displayName || '')) continue;
    for (const group of season?.categories || []) {
      for (const row of group?.events || []) {
        const id = propText(row?.eventId);
        const event = payload?.events?.[id];
        const starts = Date.parse(event?.gameDate);
        if (!/^\d+$/.test(id) || !Number.isFinite(starts) || starts >= now) continue;
        if (!['W', 'L', 'T'].includes(event?.gameResult)) continue;
        const parts = columns.map(column => columnValue(names, row.stats, column));
        if (parts.some(part => part?.value == null)) continue;
        const value = parts.reduce((sum, part) => sum + part.value, 0);
        const attempts = columns.length === 1 ? parts[0].attempts : parts.find(part => part.attempts != null)?.attempts ?? null;
        const minutes = parseMinutes(names, row.stats);
        const carries = columnValue(names, row.stats, 'rushingAttempts')?.value
          ?? columnValue(names, row.stats, 'carries')?.value;
        const opponentName = propText(event?.opponent?.displayName);
        games.set(id, {
          id,
          starts,
          value,
          minutes,
          fga: attempts,
          carries: Number.isFinite(carries) ? carries : null,
          home: event?.atVs === 'vs',
          h2h: Boolean(opponent) && opponentName.toLowerCase() === opponent.toLowerCase(),
          opponent: opponentName,
          result: event.gameResult,
        });
      }
    }
  }
  return [...games.values()].sort((left, right) => left.starts - right.starts);
}

export function playerResearchNotes({ prop, rows = [], logLoaded = false } = {}) {
  const support = [];
  const risks = [];
  const player = prop?.player;
  const line = prop?.line;
  const statLabel = prop?.statLabel || 'stat';
  if (!player || !Number.isFinite(line)) return { support, risks, log: [] };
  if (prop.position) support.push(`${player} is listed as ${prop.position} for ${prop.team}.`);
  if (prop.teamRecord) support.push(`${prop.team} is ${prop.teamRecord} on the season.`);
  const place = prop.home ? 'Home' : 'Away';
  if (prop.opponent) support.push(`${place} against ${prop.opponent}.`);
  const usable = rows.filter(row => row.minutes == null || row.minutes >= 8);
  const recent = usable.slice(-5);
  const average = (list, key) => list.length ? list.reduce((sum, row) => sum + row[key], 0) / list.length : null;
  const minutesRecent = average(recent.filter(row => row.minutes != null), 'minutes');
  const minutesSeason = average(usable.filter(row => row.minutes != null), 'minutes');
  if (minutesRecent != null) {
    const season = minutesSeason != null ? ` Season average in this log is ${minutesSeason.toFixed(1)} minutes.` : '';
    support.push(`Averaged ${minutesRecent.toFixed(1)} minutes over the last ${recent.filter(row => row.minutes != null).length} games.${season}`);
  }
  const attempts = recent.filter(row => row.fga != null);
  if (attempts.length) {
    const mean = average(attempts, 'fga');
    support.push(`Averaged ${mean.toFixed(1)} field-goal attempts over the last ${attempts.length} games.`);
  }
  const carries = recent.filter(row => row.carries != null);
  if (carries.length) {
    const mean = average(carries, 'carries');
    support.push(`Averaged ${mean.toFixed(1)} carries over the last ${carries.length} games.`);
  }
  if (recent.length) {
    const hits = recent.filter(row => row.value > line).length;
    const marks = recent.map(row => row.value).join(', ');
    const sentence = `${hits} of the last ${recent.length} games finished above ${line} ${statLabel.toLowerCase()}. Recent marks: ${marks}.`;
    const side = prop.side === 'under' ? 'under' : 'over';
    const agrees = side === 'over' ? hits > recent.length / 2 : hits < recent.length / 2;
    (agrees ? support : risks).push(sentence);
  } else if (logLoaded) {
    risks.push('No completed games with this stat are in the ESPN log yet, so the sample is empty.');
  }
  if (usable.length > 0 && usable.length < 8) {
    risks.push(`The log has ${usable.length} completed ${usable.length === 1 ? 'game' : 'games'} with this stat, a small sample.`);
  }
  const last = usable.at(-1);
  if (last && (Date.now() - last.starts) / 36e5 <= 30) {
    risks.push('The last logged game was within the past day, so minutes can be managed on a short turnaround.');
  }
  if (prop.injury?.status) {
    const detail = prop.injury.detail ? ` ${prop.injury.detail}` : '';
    risks.push(`${player} is listed ${prop.injury.status}.${detail}`.replace(/\s+/g, ' ').trim());
  }
  const spread = Number(prop.spread);
  if (Number.isFinite(spread) && Math.abs(spread) >= 9.5) {
    const favorite = spread < 0 ? prop.homeName : prop.away;
    risks.push(`The game spread is ${Math.abs(spread)} points toward ${favorite}. A margin that large can cut minutes if the game gets away.`);
  }
  if (Number.isInteger(line)) risks.push(`The line is a whole number, so the stat can land exactly on ${line}.`);
  const log = recent.slice().reverse().map(row => ({
    opponent: row.opponent,
    starts: new Date(row.starts).toISOString(),
    minutes: row.minutes,
    value: row.value,
    result: row.result,
  }));
  const notes = { support, risks, log };
  const blob = [...support, ...risks].join(' ');
  if (BANNED_RESEARCH.test(blob)) {
    return {
      support: support.filter(note => !BANNED_RESEARCH.test(note)),
      risks: risks.filter(note => !BANNED_RESEARCH.test(note)),
      log,
    };
  }
  return notes;
}

export function ratePropPick(prop, rows) {
  const usable = (rows || []).filter(row => row && Number.isFinite(row.value));
  const feat = usable.length ? propFeatures(usable.map(row => ({
    starts: row.starts,
    value: row.value,
    minutes: row.minutes ?? null,
    home: row.home,
    h2h: row.h2h,
  })), prop.kind, prop.line, Boolean(prop.home)) : null;
  const margin = Math.abs(Number(prop?.spread));
  const decision = decideProp({
    overPrice: prop.over,
    underPrice: prop.under,
    feat,
    sport: prop.sport,
    kind: prop.kind,
    line: prop.line,
    lineOpen: prop.line,
    alt: 0,
    yes: 0,
    milestone: 0,
    main: true,
    spreadRisk: margin >= 12 ? 'high' : margin >= 8 ? 'medium' : '',
  }, { paused: true });
  const price = decision.side === 'under' ? prop.under : prop.over;
  const implied = imp(price);
  const priced = prop.over != null && prop.under != null && Number.isFinite(Number(prop.over)) && Number.isFinite(Number(prop.under));
  const edge = priced && Number.isFinite(decision.pSide) && implied != null ? decision.pSide - implied : null;
  let stars = priced ? starsFromEdge(edge ?? 0) : null;
  if (priced && feat && feat.n > 0 && feat.n < 8) stars = Math.min(stars, 2);
  if (priced && /questionable|doubtful|day[\s-]?to[\s-]?day|gtd/i.test(prop?.injury?.status || '')) stars = Math.min(stars, 3);
  return {
    side: decision.side === 'under' ? 'under' : 'over',
    pSide: priced ? decision.pSide : undefined,
    edge,
    stars,
    reason: decision.reason,
  };
}

const PROP_CLIENT_TTL = 60_000;
const propClientCache = new Map();
const gameLogClientCache = new Map();

export function clearPlayerPropClientCache() {
  propClientCache.clear();
  gameLogClientCache.clear();
}

function emptyPropBoard(sport, now) {
  return {
    sport,
    source: 'ESPN',
    book: 'DraftKings',
    fetchedAt: new Date(now).toISOString(),
    games: [],
    props: [],
    note: 'No live main-line props are currently posted.',
  };
}

async function readClientJson(response) {
  try {
    return await response.json();
  } catch {
    await response.body?.cancel?.().catch(() => {});
    return null;
  }
}

/** Odds Board and Verdict chat. The worker is tried first; an empty or failed board loads ESPN in the browser. */
export async function fetchPlayerProps(sport, { fetch: fetchImpl = globalThis.fetch, now = Date.now(), signal, force = false } = {}) {
  if (!PROP_BOARD_SPORTS.includes(sport)) return emptyPropBoard(sport, now);
  const cached = propClientCache.get(sport);
  if (!force && cached && now - cached.at < PROP_CLIENT_TTL && cached.board?.props?.length) return cached.board;
  let board = null;
  const timeout = AbortSignal.timeout(12_000);
  try {
    const response = await fetchImpl(`/api/props?sport=${encodeURIComponent(sport)}`, {
      headers: { accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response?.ok) {
      const payload = await readClientJson(response);
      if (payload && Array.isArray(payload.props) && payload.props.length) board = payload;
    } else {
      await response?.body?.cancel?.().catch(() => {});
    }
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  if (!board) board = await loadPlayerProps({ sport, fetch: fetchImpl, now });
  if (board?.props?.length) propClientCache.set(sport, { at: now, board });
  return board || emptyPropBoard(sport, now);
}

export function fetchPropBoard(sport, options) {
  return fetchPlayerProps(sport, options);
}

function gameLogUrl(sport, athleteId) {
  const feed = FEEDS[sport];
  if (!feed || !/^\d{1,12}$/.test(String(athleteId || ''))) return '';
  return `https://site.web.api.espn.com/apis/common/v3/sports/${feed.log}/athletes/${athleteId}/gamelog`;
}

/** Direct ESPN game log. `games` is the parsed log when `stat` is set, otherwise the raw event list. */
export async function loadPlayerGameLog({ sport, athleteId, fetch: fetchImpl = globalThis.fetch, stat, opponent = '', now = Date.now() } = {}) {
  const id = String(athleteId || '');
  const url = gameLogUrl(sport, id);
  if (!url) return { sport, athleteId: id, games: [] };
  let payload = null;
  try {
    payload = await readJson(url, fetchImpl, 8_000);
  } catch {
    return { sport, athleteId: id, games: [] };
  }
  const events = payload?.events && typeof payload.events === 'object' ? Object.values(payload.events) : [];
  const games = stat ? parsePropLog(payload, stat, { opponent, now }) : events;
  return { sport, athleteId: id, games, payload };
}

/** Worker game log first. An empty or failed response loads ESPN in the browser. */
export async function fetchPlayerGameLog(sport, athleteId, { fetch: fetchImpl = globalThis.fetch, now = Date.now(), signal, stat, opponent = '', force = false } = {}) {
  const id = String(athleteId || '');
  const key = `${sport}:${id}:${stat || ''}`;
  const cached = gameLogClientCache.get(key);
  if (!force && cached && now - cached.at < PROP_CLIENT_TTL && cached.log?.games?.length) return cached.log;
  let log = null;
  const timeout = AbortSignal.timeout(8_000);
  try {
    const response = await fetchImpl(`/api/prop-gamelog?sport=${encodeURIComponent(sport)}&athlete=${encodeURIComponent(id)}`, {
      headers: { accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response?.ok) {
      const payload = await readClientJson(response);
      if (payload && Array.isArray(payload.games) && payload.games.length) log = payload;
    } else {
      await response?.body?.cancel?.().catch(() => {});
    }
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  if (!log?.games?.length) log = await loadPlayerGameLog({ sport, athleteId: id, fetch: fetchImpl, stat, opponent, now });
  if (log?.games?.length) gameLogClientCache.set(key, { at: now, log });
  return log || { sport, athleteId: id, games: [] };
}

export function toPropEntry(prop, read, research = {}) {
  const side = read?.side === 'under' ? 'under' : 'over';
  const odds = side === 'under' ? prop.under : prop.over;
  const quotedAt = prop.quotedAt || prop.startsAt;
  const game = {
    id: `espn:${prop.sport}:${prop.eventId}`,
    sport: prop.sport,
    league: prop.league,
    startsAt: prop.startsAt,
    inPlay: Boolean(prop.inPlay),
    away: { name: prop.away, code: prop.home ? prop.opponentCode : prop.teamCode },
    home: { name: prop.homeName, code: prop.home ? prop.teamCode : prop.opponentCode },
    fetchedAt: prop.boardFetchedAt || quotedAt,
    quoteSources: { draftkings: quotedAt ? 'book' : 'board' },
    bookmakerUpdates: quotedAt ? { draftkings: quotedAt } : {},
  };
  const market = {
    id: `prop:${prop.stat}:${prop.athleteId}:${prop.line}`,
    type: 'player-prop',
    stat: prop.stat,
    player: prop.player,
    athleteId: prop.athleteId,
    line: prop.line,
    label: `${prop.player} ${prop.statLabel}`,
    main: true,
    alt: 0,
    yes: 0,
    milestone: 0,
    options: [
      { id: 'over', label: `Over ${prop.line}`, line: prop.line, odds: { draftkings: prop.over } },
      { id: 'under', label: `Under ${prop.line}`, line: prop.line, odds: { draftkings: prop.under } },
    ],
  };
  const option = market.options.find(item => item.id === side);
  return {
    playerProp: true,
    pickKey: prop.key,
    playerName: prop.player,
    teamName: prop.team,
    teamCode: prop.teamCode,
    position: prop.position || '',
    opponent: prop.opponent,
    statLabel: prop.statLabel,
    side,
    game,
    market,
    option,
    best: { book: { id: 'draftkings', name: 'DraftKings', kind: 'sportsbook' }, odds },
    modelProbability: read?.pSide,
    stars: read?.stars,
    edge: read?.edge,
    playerCase: research.notes || { support: [], risks: [], log: [] },
    researchStatus: research.status || '',
  };
}

export const playerProps = {
  loadPlayerProps,
  loadPlayerGameLog,
  shapePropBoard,
  mainLinesFromPropItems,
  playerResearchNotes,
  ratePropPick,
  toPropEntry,
  parsePropLog,
  eventsFromScoreboard,
  gamesFromPropBoard,
  researchPropSports,
  propBetsHref,
};
