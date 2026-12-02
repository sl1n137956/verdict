const leagues = {
  nba: 'NBA', nfl: 'NFL', mlb: 'MLB', nhl: 'NHL', ncaaf: 'College football',
  wnba: 'WNBA', ncaab: 'College basketball', soccer: 'Soccer',
};
const origin = 'https://betbetter.world';
const snapshotCache = new Map();
const cacheDuration = 15 * 60 * 1000;
const dateEastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  timeZoneName: 'short',
});
const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

function normalize(value) {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function includes(query, phrase) {
  return Boolean(phrase) && ` ${query} `.includes(` ${phrase} `);
}

export function isForecastQuestion(question) {
  const query = normalize(question);
  return /\b(?:predict(?:s|ed|ing|ion|ions)?|forecast(?:s|ed|ing)?|projection(?:s)?|project(?:ed)? (?:the )?(?:(?:nba|nfl|nhl|mlb|wnba|ncaaf|ncaab|soccer|game|matchup|final) ){0,2}(?:scores?|winner|margin|total|win chance|win probability))\b/.test(query)
    && !/\b(?:define|how do.*work|what (?:is|are) (?:a )?projection(?:s)?|parlays?)\b/.test(query);
}

function fixtureTime(row) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row?.date_utc ?? '') || !/^\d{2}:\d{2}(?::\d{2})?$/.test(row?.time_utc ?? '')) return NaN;
  return Date.parse(`${row.date_utc}T${row.time_utc}Z`);
}
function pairKey(left, right) {
  return [normalize(left), normalize(right)].sort().join('|');
}
function forecastKey(left, right, time) {
  return `${pairKey(left, right)}|${Math.floor(time / 60000)}`;
}

function nameScore(query, name) {
  const phrase = normalize(name);
  if (includes(query, phrase)) return 3;
  const words = phrase.split(' ');
  const nickname = words.at(-1);
  return words.length > 1 && nickname.length >= 4 && includes(query, nickname) ? 1 : 0;
}
function matchScore(query, away, home, requirePair) {
  const scores = [nameScore(query, away), nameScore(query, home)];
  if (requirePair && !scores.every(Boolean)) return 0;
  return scores[0] + scores[1] + (scores.every(Boolean) ? 4 : 0);
}

function readForecasts(payload, sport) {
  if (payload?.sport !== sport || !Array.isArray(payload.games)) throw new Error('Invalid forecast response.');
  const records = new Map();
  for (const row of payload.games) {
    const away = typeof row?.away_team === 'string' ? row.away_team.trim() : '';
    const home = typeof row?.home_team === 'string' ? row.home_team.trim() : '';
    const time = fixtureTime(row);
    if (!away || !home || !Number.isFinite(time)) continue;
    const score = [row.pred_away_score, row.pred_home_score].every((value) => Number.isFinite(value) && value >= 0)
      ? [row.pred_away_score, row.pred_home_score] : null;
    const chance = Number.isFinite(row.home_win_prob) && row.home_win_prob > 0 && row.home_win_prob < 1
      ? row.home_win_prob : null;
    if (score || chance !== null) records.set(forecastKey(away, home, time), { away, home, time, score, chance });
  }
  return records;
}

async function fetchForecasts(sport, signal) {
  signal?.throwIfAborted();
  const cached = snapshotCache.get(sport);
  if (cached && Date.now() - cached.readAt < cacheDuration) return cached.records;
  const timeout = AbortSignal.timeout(8_000);
  const result = await fetch(`${origin}/predicted-scores/${sport}?format=json`, {
    headers: { Accept: 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!result.ok) throw new Error('Forecast unavailable.');
  const records = readForecasts(await result.json(), sport);
  snapshotCache.set(sport, { readAt: Date.now(), records });
  return records;
}

function asPoint(record) {
  const details = [dateEastern.format(record.time)];
  if (record.score) details.push(`Projected score: ${record.away} ${record.score[0].toFixed(1)}, ${record.home} ${record.score[1].toFixed(1)}`);
  if (record.chance !== null) details.push(`${record.home} win probability: ${(record.chance * 100).toFixed(1)}%`);
  return `${record.away} vs ${record.home} · ${details.join(' · ')}`;
}

function requestedDay(query, now) {
  if (/\btomorrow\b/.test(query)) {
    const parts = Object.fromEntries(localDay.formatToParts(now).map(({ type, value }) => [type, value]));
    return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1)).toISOString().slice(0, 10);
  }
  return /\b(?:today|tonight)\b/.test(query) ? localDay.format(now) : null;
}
function answer(title, summary, points = [], sources = []) {
  return { title, summary, points, related: [], sources, snapshotAt: null };
}

export async function answerForecast(question, { games = [], sport, signal, now = Date.now() } = {}) {
  if (!isForecastQuestion(question)) return null;
  const query = normalize(question);
  const title = 'Matchup projections';
  const namedPair = /\b(?:vs|versus|against|between)\b/.test(query);
  if (!Object.hasOwn(leagues, sport)) {
    return answer(title, 'The projection source does not cover the selected sport.');
  }
  if (/\b(?:player (?:props?|stats?|points|projections?)|prop(?:s)?)\b/.test(query)) {
    return answer(title, 'The connected forecast covers team matchups. A player forecast is unavailable.');
  }
  const sources = [{ label: 'Bet Better projections · CC BY 4.0', url: `${origin}/predicted-scores/${sport}` }];
  try {
    const records = await fetchForecasts(sport, signal);
    const day = requestedDay(query, now);
    const onDay = ({ time }) => !day || localDay.format(time) === day;
    const scopedGames = games.filter((game) => game.sport === sport);
    const matches = scopedGames.map((game) => ({
      score: matchScore(query, game.away.name, game.home.name, namedPair),
      key: forecastKey(game.away.name, game.home.name, Date.parse(game.startsAt)),
    })).filter(({ score }) => score > 0).sort((left, right) => right.score - left.score);
    const current = [...records.values()].filter((record) => record.time >= now && onDay(record))
      .sort((left, right) => left.time - right.time);
    const direct = current.map((record) => ({ record, score: matchScore(query, record.away, record.home, namedPair) }))
      .filter(({ score }) => score > 0).sort((left, right) => right.score - left.score);
    let selected;
    if (matches.length) {
      selected = matches.filter(({ score }) => score === matches[0].score)
        .map(({ key }) => records.get(key)).filter((record) => record && onDay(record));
    } else if (direct.length) {
      selected = direct.filter(({ score }) => score === direct[0].score).map(({ record }) => record);
    } else {
      selected = namedPair ? [] : current.slice(0, 3);
    }
    if (!selected.length) return answer(title, `Bet Better has no matching ${leagues[sport]} projection for this request.`, [], sources);
    return answer(title, 'These are Bet Better model estimates for the named matchups.', selected.slice(0, 3).map(asPoint), sources);
  } catch (error) {
    if (signal?.aborted) throw error;
    return answer(title, 'The forecast source is temporarily unavailable. Try again shortly.', [], sources);
  }
}
