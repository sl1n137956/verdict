import { americanToDecimal, isPlayableOdds } from './engine.js';
import { loadMatchupSchedule } from './matchup-context.js';

export const PROP_STATS = {
  points: 'Points', totalRebounds: 'Rebounds', assists: 'Assists', threes: 'Made threes',
};
const storageKey = 'verdict.prop-picks.v1';
const minimum = 5;
const windowSize = 8;

export function estimateProp(rows, line) {
  const sample = rows.slice(-windowSize);
  if (sample.length < minimum) return null;
  const overs = sample.filter(row => row.value > line).length;
  const over = (overs + 1) / (sample.length + 2);
  return { over, side: over >= .5 ? 'Over' : 'Under', sample: sample.length,
    average: sample.reduce((total, row) => total + row.value, 0) / sample.length };
}

function espnTeamId(team) {
  const id = team && typeof team === 'object' ? team.id : team;
  const text = String(id ?? '');
  return /^\d+$/.test(text) ? text : '';
}

export function parsePlayerLog(payload, stat, now = Date.now()) {
  if (!Object.hasOwn(PROP_STATS, stat)) return [];
  const column = payload.names?.indexOf(stat === 'threes' ? 'threePointFieldGoalsMade-threePointFieldGoalsAttempted' : stat) ?? -1;
  const minutesColumn = payload.names?.indexOf('minutes') ?? -1;
  if (column < 0 || minutesColumn < 0) return [];
  const games = new Map();
  for (const season of payload.seasonTypes ?? []) {
    if (!/regular season|postseason|playoffs/i.test(season.displayName ?? '')) continue;
    for (const group of season.categories ?? []) {
      for (const row of group.events ?? []) {
        const id = String(row.eventId ?? '');
        const event = payload.events?.[id];
        const starts = Date.parse(event?.gameDate);
        const raw = row.stats?.[column];
        const value = Number(stat === 'threes' ? String(raw).split('-')[0] : raw);
        const minutes = Number.parseFloat(row.stats?.[minutesColumn]);
        if (!/^\d+$/.test(id) || !Number.isFinite(starts) || starts >= now || !['W','L','T'].includes(event?.gameResult)
          || raw === null || raw === undefined || raw === '' || !Number.isInteger(value) || value < 0 || !(minutes > 0)) continue;
        games.set(id, { id, starts, value, team: espnTeamId(event?.team), opponent: event.opponent?.displayName ?? '' });
      }
    }
  }
  return [...games.values()].sort((left, right) => left.starts - right.starts);
}

export function savedPropPicks() {
  try {
    const values = JSON.parse(localStorage.getItem(storageKey));
    return Array.isArray(values) ? values.filter(row => /^\d+$/.test(row?.event) && /^\d+$/.test(row.player)
      && Object.hasOwn(PROP_STATS, row.stat) && ['Over','Under'].includes(row.side) && Number.isFinite(row.line)) : [];
  } catch { return []; }
}
function savePicks(picks) {
  try { localStorage.setItem(storageKey, JSON.stringify(picks)); } catch { /* Storage may be unavailable. */ }
}
export function summarizeUnits(picks) {
  const priced = picks.filter(row => (row.result === 'Won' || row.result === 'Lost') && isPlayableOdds(row.odds));
  const profit = priced.reduce((sum, row) => sum + (row.result === 'Won' ? americanToDecimal(row.odds) - 1 : 0), 0);
  const loss = priced.filter(row => row.result === 'Lost').length;
  return { profit, loss, net: profit - loss };
}

export async function evaluatePlayerProp({ player, stat, line, track, odds }, now = Date.now()) {
  player = String(player).trim();
  const espn = player.match(/^https:\/\/(?:www\.)?espn\.com\/nba\/player\/(?:gamelog\/)?_\/id\/(\d{1,10})(?:\/[^?#]*)?(?:[?#].*)?$/i);
  const id = espn?.[1] ?? (/^\d{1,10}$/.test(player) ? player : '');
  if (!id) throw new Error('Enter an ESPN NBA player URL or numeric player ID.');
  if (!Object.hasOwn(PROP_STATS, stat) || !Number.isFinite(line) || line < .5 || line > 200 || line % 1 !== .5) {
    throw new Error('Enter a half-point line, such as 24.5.');
  }
  if (odds !== null && !isPlayableOdds(odds)) throw new Error('Use American odds of −150 or better.');
  const response = await fetch(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${id}/gamelog`, {
    credentials: 'omit', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error('ESPN player results are unavailable.');
  const payload = await response.json();
  const logs = parsePlayerLog(payload, stat, now);
  const estimate = estimateProp(logs, line);
  if (!estimate) throw new Error('At least five completed games with this stat are required.');
  const backtest = logs.flatMap((row, index) => {
    const previous = estimateProp(logs.slice(0, index).filter(game => game.starts < row.starts), line);
    return previous ? [{ ...row, side: previous.side, probability: previous.side === 'Over' ? previous.over : 1 - previous.over,
      result: (row.value > line) === (previous.side === 'Over') ? 'Won' : 'Lost' }] : [];
  });
  const logsByStat = new Map(Object.keys(PROP_STATS).map(key => [key, key === stat ? logs : parsePlayerLog(payload, key, now)]));
  let picks = savedPropPicks().map(pick => {
    if (pick.player !== id || pick.result) return pick;
    const actual = logsByStat.get(pick.stat)?.find(row => row.id === pick.event);
    return actual ? { ...pick, actual: actual.value, result: (actual.value > pick.line) === (pick.side === 'Over') ? 'Won' : 'Lost' } : pick;
  });
  let tracking = '';
  if (track) {
    if (estimate.over === .5) {
      savePicks(picks);
      return { id, stat, line, estimate, backtest, picks, tracking: 'The model is even on this line, so it did not record a side.' };
    }
    const team = logs.at(-1).team;
    const schedule = await loadMatchupSchedule('nba', { now, hours: 48 });
    const game = schedule.games.find(item => team && [item.home.espnId, item.away.espnId].includes(team) && Date.parse(item.startsAt) > Date.now());
    if (!game) tracking = 'No upcoming game matched the player’s latest ESPN team within 48 hours.';
    else {
      const probability = estimate.side === 'Over' ? estimate.over : 1 - estimate.over;
      if (!picks.some(row => row.player === id && row.event === game.espnId && row.stat === stat && row.line === line)) {
        picks = [{ player: id, event: game.espnId, date: game.startsAt, stat, line, side: estimate.side, probability, odds }, ...picks].slice(0, 250);
      }
      tracking = `Forward pick recorded for ${game.away.name} vs ${game.home.name}.`;
    }
  }
  savePicks(picks);
  return { id, stat, line, estimate, backtest, picks, tracking };
}
