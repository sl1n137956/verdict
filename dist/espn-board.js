/** ESPN scoreboard + DraftKings lines, merged onto the OddsLink slate. */

export const ESPN_SLATE_SPORTS = {
  nba: { path: 'basketball/nba', label: 'NBA' },
  nfl: { path: 'football/nfl', label: 'NFL' },
  nhl: { path: 'hockey/nhl', label: 'NHL' },
  ncaab: { path: 'basketball/mens-college-basketball', label: 'College basketball', groups: 50 },
};

const ESPN_ORIGIN = 'https://site.api.espn.com/apis/site/v2/sports';
const EASTERN_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const MAX_BYTES = 3 * 1024 * 1024;

export function slateTeamKey(value) {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/^(?:l a|la) /, 'los angeles ')
    .replace(/^(?:n y|ny) /, 'new york ')
    .replace(/^saint louis /, 'st louis ');
}

export function sameSlateTeam(left, right) {
  const a = slateTeamKey(left);
  const b = slateTeamKey(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const nick = (name) => name.split(' ').at(-1) ?? '';
  return nick(a).length > 3 && nick(a) === nick(b);
}

export function espnDates(now = Date.now(), hours = 48) {
  const start = new Date(now).getTime();
  const end = start + hours * 60 * 60 * 1000;
  const dayKey = (time) => EASTERN_DAY.format(new Date(time)).replace(/-/g, '');
  const first = dayKey(start);
  const last = dayKey(end);
  const cursor = new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(4, 6)) - 1, Number(first.slice(6, 8))));
  const days = [];
  for (let count = 0; count < 4; count += 1) {
    const key = cursor.toISOString().slice(0, 10).replace(/-/g, '');
    if (key > last) break;
    days.push(key);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

export function espnScoreboardUrl(sport, day) {
  const config = ESPN_SLATE_SPORTS[sport];
  if (!config || !/^\d{8}$/.test(day)) return '';
  const url = new URL(`${ESPN_ORIGIN}/${config.path}/scoreboard`);
  url.searchParams.set('dates', day);
  url.searchParams.set('limit', config.groups ? '300' : '100');
  if (config.groups) url.searchParams.set('groups', String(config.groups));
  return url.href;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function american(value) {
  const text = typeof value === 'number' ? String(value) : String(value ?? '').trim().replace('−', '-');
  if (!/^[+-]?\d+$/.test(text)) return null;
  const price = Number(text);
  return Number.isInteger(price) && Math.abs(price) >= 100 && Math.abs(price) <= 10_000 ? price : null;
}

function lineNumber(value) {
  const text = String(value ?? '').trim().replace(/^[ou]/i, '').replace('−', '-');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text)) return null;
  const line = Number(text);
  return Number.isFinite(line) ? line : null;
}

function closeQuote(row) {
  return row?.close ?? row ?? null;
}

function isoTime(value) {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function easternDate(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? EASTERN_DAY.format(new Date(time)) : '';
}

function draftKingsRow(odds) {
  return list(odds).find((row) => /draft\s*kings/i.test(row?.provider?.displayName || row?.provider?.name || '')) ?? null;
}

function draftKingsMarkets(row, away, home) {
  const markets = {};
  const moneyline = row?.moneyline ?? {};
  const awayMoney = american(closeQuote(moneyline.away)?.odds ?? row?.awayTeamOdds?.moneyLine);
  const homeMoney = american(closeQuote(moneyline.home)?.odds ?? row?.homeTeamOdds?.moneyLine);
  if (awayMoney != null && homeMoney != null) {
    markets.h2h = [{ name: away, price: awayMoney }, { name: home, price: homeMoney }];
  }

  const spread = row?.pointSpread ?? {};
  const awaySpread = closeQuote(spread.away);
  const homeSpread = closeQuote(spread.home);
  const awayLine = lineNumber(awaySpread?.line);
  const homeLine = lineNumber(homeSpread?.line);
  const awayJuice = american(awaySpread?.odds ?? row?.awayTeamOdds?.spreadOdds);
  const homeJuice = american(homeSpread?.odds ?? row?.homeTeamOdds?.spreadOdds);
  if (awayLine != null && homeLine != null && awayLine === -homeLine && awayJuice != null && homeJuice != null) {
    markets.spreads = [
      { name: away, price: awayJuice, point: awayLine },
      { name: home, price: homeJuice, point: homeLine },
    ];
  }

  const total = row?.total ?? {};
  const over = closeQuote(total.over);
  const under = closeQuote(total.under);
  const totalLine = lineNumber(over?.line ?? row?.overUnder);
  const underLine = lineNumber(under?.line ?? row?.overUnder);
  const overJuice = american(over?.odds ?? row?.overOdds);
  const underJuice = american(under?.odds ?? row?.underOdds);
  if (totalLine != null && underLine === totalLine && overJuice != null && underJuice != null) {
    markets.totals = [
      { name: 'Over', price: overJuice, point: totalLine },
      { name: 'Under', price: underJuice, point: totalLine },
    ];
  }
  return markets;
}

export function fixturesFromEspnPayload(payload, sport) {
  const config = ESPN_SLATE_SPORTS[sport];
  if (!config || !Array.isArray(payload?.events)) return [];
  const games = [];
  for (const event of payload.events) {
    const id = String(event?.id ?? '');
    if (!/^\d{1,12}$/.test(id)) continue;
    const competition = list(event.competitions).find((row) => String(row?.id) === id) ?? event.competitions?.[0];
    const startsAt = isoTime(competition?.date ?? event?.date);
    const competitors = list(competition?.competitors);
    const away = competitors.find((row) => row?.homeAway === 'away');
    const home = competitors.find((row) => row?.homeAway === 'home');
    const awayName = String(away?.team?.displayName ?? '').trim();
    const homeName = String(home?.team?.displayName ?? '').trim();
    const state = competition?.status?.type ?? event?.status?.type;
    const statusText = `${state?.name ?? ''} ${state?.description ?? ''}`;
    if (!startsAt || !awayName || !homeName || awayName.toLowerCase() === homeName.toLowerCase()) continue;
    if (state?.state === 'post' || state?.completed === true || /final|cancel|postpon|forfeit|abandon|suspend/i.test(statusText)) continue;
    const book = draftKingsRow(competition?.odds);
    const markets = book ? draftKingsMarkets(book, awayName, homeName) : {};
    if (!Object.keys(markets).length) continue;
    games.push({
      id: `espn:${sport}:${id}`,
      away_team: awayName,
      home_team: homeName,
      commence_time: startsAt,
      in_play: state?.state === 'in',
      sport_title: config.label,
      bookmakers: [{
        key: 'draftkings',
        title: 'DraftKings',
        kind: 'sportsbook',
        last_update: new Date().toISOString(),
        markets,
      }],
    });
  }
  return games;
}

function sameFixture(left, right) {
  if (!left?.commence_time || !right?.commence_time) return false;
  if (easternDate(left.commence_time) !== easternDate(right.commence_time)) return false;
  const direct = sameSlateTeam(left.away_team, right.away_team) && sameSlateTeam(left.home_team, right.home_team);
  const flipped = sameSlateTeam(left.away_team, right.home_team) && sameSlateTeam(left.home_team, right.away_team);
  return direct || flipped;
}

function marketReady(key, outcomes) {
  const rows = list(outcomes).filter((row) => row && typeof row.name === 'string' && Number.isInteger(row.price));
  if (key === 'totals') {
    return rows.some((row) => /^over$/i.test(row.name)) && rows.some((row) => /^under$/i.test(row.name));
  }
  return rows.length >= 2;
}

function renamedBook(book, source, target) {
  const direct = sameSlateTeam(source.away_team, target.away_team);
  const awayName = direct ? target.away_team : target.home_team;
  const homeName = direct ? target.home_team : target.away_team;
  const names = new Map([
    [slateTeamKey(source.away_team), awayName],
    [slateTeamKey(source.home_team), homeName],
  ]);
  const markets = {};
  for (const [key, outcomes] of Object.entries(book.markets ?? {})) {
    markets[key] = list(outcomes).map((outcome) => {
      const name = names.get(slateTeamKey(outcome?.name));
      return name ? { ...outcome, name } : { ...outcome };
    });
  }
  return { ...book, markets };
}

function fillDraftKings(target, source) {
  const incoming = list(source.bookmakers).find((book) => book?.key === 'draftkings');
  if (!incoming) return;
  const aligned = renamedBook(incoming, source, target);
  const books = list(target.bookmakers);
  const existing = books.find((book) => book?.key === 'draftkings' || /draft\s*kings/i.test(book?.title || ''));
  if (!existing) {
    target.bookmakers = [...books, aligned];
    return;
  }
  existing.kind = existing.kind || 'sportsbook';
  existing.markets = existing.markets && typeof existing.markets === 'object' ? existing.markets : {};
  for (const [key, outcomes] of Object.entries(aligned.markets ?? {})) {
    if (!marketReady(key, existing.markets[key]) && marketReady(key, outcomes)) existing.markets[key] = outcomes;
  }
}

export function mergeOddsLinkWithEspn(payload, espnFixtures = []) {
  const fixtures = list(payload?.fixtures).map((fixture) => ({
    ...fixture,
    bookmakers: list(fixture?.bookmakers).map((book) => ({
      ...book,
      markets: book?.markets && typeof book.markets === 'object' ? { ...book.markets } : {},
    })),
  }));
  const used = new Set();
  for (const extra of list(espnFixtures)) {
    const match = fixtures.find((fixture) => !used.has(fixture) && sameFixture(fixture, extra));
    if (match) {
      used.add(match);
      fillDraftKings(match, extra);
    }
  }
  for (const extra of list(espnFixtures)) {
    if (fixtures.some((fixture) => sameFixture(fixture, extra))) continue;
    fixtures.push(extra);
  }
  return { ...payload, fixtures };
}

async function readLimitedJson(response, maxBytes = MAX_BYTES) {
  if (!response?.ok || !response.body) throw new Error('ESPN scoreboard was unavailable.');
  if (Number(response.headers?.get?.('content-length')) > maxBytes) throw new Error('ESPN scoreboard was too large.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('ESPN scoreboard was too large.');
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

export async function attachEspnScoreboard(payload, sport, { fetch: fetchImpl = globalThis.fetch, now = Date.now(), signal, timeout = 8_000 } = {}) {
  const base = payload && typeof payload === 'object'
    ? { ...payload, fixtures: list(payload.fixtures) }
    : { fixtures: [] };
  if (!ESPN_SLATE_SPORTS[sport]) return { ...base, espn: { status: 'unsupported' } };
  const signals = [AbortSignal.timeout(timeout), signal].filter(Boolean);
  const requestSignal = signals.length > 1 && typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : signals[0];
  const days = espnDates(now, 48);
  const results = await Promise.allSettled(days.map(async (day) => {
    const response = await fetchImpl(espnScoreboardUrl(sport, day), {
      headers: { accept: 'application/json' },
      signal: requestSignal,
    });
    const data = await readLimitedJson(response);
    if (!Array.isArray(data?.events)) throw new Error('Unexpected ESPN scoreboard.');
    return fixturesFromEspnPayload(data, sport);
  }));
  const loaded = results.filter((result) => result.status === 'fulfilled');
  if (!loaded.length) return { ...base, espn: { status: 'unavailable' } };
  const merged = mergeOddsLinkWithEspn(base, loaded.flatMap((result) => result.value));
  if (!merged.sport_key) merged.sport_key = sport;
  if (!merged.generated_at) merged.generated_at = new Date(now).toISOString();
  merged.espn = { status: 'merged', games: loaded.reduce((sum, result) => sum + result.value.length, 0) };
  return merged;
}
