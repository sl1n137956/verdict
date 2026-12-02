import { sameScheduledMatchup, sameScheduledTeams } from './matchup-context.js';

const hour = 60 * 60 * 1000;
const list = (value) => Array.isArray(value) ? value : [];

function startTime(game) {
  const value = game?.startsAt;
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : NaN;
}

function gameKey(game) {
  const id = typeof game?.id === 'string' || Number.isSafeInteger(game?.id) ? String(game.id).trim() : '';
  const sport = typeof game?.sport === 'string' ? game.sport.trim() : '';
  return sport && id ? `${sport}|${id}` : null;
}

function uniqueGames(games) {
  const byKey = new Map();
  for (const game of list(games)) {
    const key = gameKey(game);
    if (!key) continue;
    const existing = byKey.get(key);
    if (!existing || list(game.markets).length > list(existing.markets).length) byKey.set(key, game);
  }
  return [...byKey.values()];
}

function isClosed(game) {
  const status = String(game.status ?? '').toLowerCase().replaceAll('_', ' ');
  return game.closed === true || game.completed === true
    || /\b(?:final|closed|completed|ended|canceled|cancelled|postponed|abandoned|forfeit(?:ed)?|suspended)\b/.test(status);
}

function withScheduleTeam(team, context) {
  if (!team || typeof team !== 'object' || !context || typeof context !== 'object') return team;
  return {
    ...team,
    logo: context.logo ?? team.logo,
    record: context.record ?? team.record,
    rank: context.rank ?? team.rank,
    ...(context.records ? { records: context.records } : {}),
  };
}

function matchedGame(odds, scheduled) {
  const reversed = sameScheduledTeams(odds.away, scheduled.home, odds.sport)
    && sameScheduledTeams(odds.home, scheduled.away, odds.sport);
  const direct = sameScheduledTeams(odds.away, scheduled.away, odds.sport)
    && sameScheduledTeams(odds.home, scheduled.home, odds.sport);
  const pairs = !direct && reversed ? [scheduled.home, scheduled.away] : [scheduled.away, scheduled.home];
  let moneyline = scheduled.espnMoneyline;
  if (moneyline && !direct && reversed) {
    const { away, home } = moneyline.prices;
    moneyline = { ...moneyline, prices: { ...moneyline.prices, away: home, home: away } };
  }
  const closed = isClosed(odds) ? odds : isClosed(scheduled) ? scheduled : null;
  const inPlay = !closed && (odds.inPlay === true || scheduled.inPlay === true);
  return {
    ...odds,
    away: withScheduleTeam(odds.away, pairs[0]),
    home: withScheduleTeam(odds.home, pairs[1]),
    inPlay,
    status: closed ? closed.status ?? 'Closed' : inPlay ? 'In play' : odds.status,
    scheduleOnly: false,
    ...(closed ? { closed: true } : {}),
    ...(scheduled.espnId ? { espnId: scheduled.espnId } : {}),
    espnMoneyline: moneyline ?? null,
    ...(scheduled.source ? { scheduleSource: scheduled.source } : {}),
  };
}

export function mergeSlateGames(oddsGames = [], scheduledGames = []) {
  const odds = uniqueGames(oddsGames);
  const scheduled = uniqueGames(scheduledGames);
  const pairs = [];
  for (const game of odds) {
    const kickoff = startTime(game);
    if (!Number.isFinite(kickoff)) continue;
    for (const fixture of scheduled) {
      const scheduledKickoff = startTime(fixture);
      if (Number.isFinite(scheduledKickoff) && sameScheduledMatchup(game, fixture)) {
        pairs.push({ game, fixture, distance: Math.abs(kickoff - scheduledKickoff) });
      }
    }
  }
  pairs.sort((left, right) => left.distance - right.distance);

  const matched = new Map();
  const used = new Set();
  for (const { game, fixture } of pairs) {
    if (matched.has(game) || used.has(fixture)) continue;
    matched.set(game, fixture);
    used.add(fixture);
  }

  const oddsKeys = new Set(odds.map(gameKey));
  return [
    ...odds.map((game) => matched.has(game) ? matchedGame(game, matched.get(game)) : game),
    ...scheduled.filter((game) => !used.has(game) && !oddsKeys.has(gameKey(game)))
      .map((game) => ({ ...game, scheduleOnly: true, markets: [], bookIds: [], bookmakerUpdates: {} })),
  ];
}

export function filterSlateGames(games, { now = Date.now(), hours = 24 } = {}) {
  if (!(typeof now === 'number' || typeof now === 'string' || now instanceof Date) || !Number.isFinite(hours) || hours <= 0) return [];
  const start = new Date(now).getTime();
  const end = start + hours * hour;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  return list(games).flatMap((game) => {
    const begins = startTime(game);
    if (!Number.isFinite(begins) || begins > end || isClosed(game)) return [];
    const live = game.inPlay === true;
    if (!live && (begins < start || /\b(?:started|in play|live|in progress)\b/i.test(String(game.status ?? '').replaceAll('_', ' ')))) return [];
    return [{ game, begins, live }];
  }).sort((left, right) => Number(right.live) - Number(left.live) || left.begins - right.begins)
    .map(({ game }) => game);
}
