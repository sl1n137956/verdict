import { americanToDecimal, isPlayableOdds } from './engine.js';
import { estimateProp as estimateCase, propFeatures } from './model/props.js';

export const PROP_STATS = {
  points: 'Points', totalRebounds: 'Rebounds', assists: 'Assists', threes: 'Made threes',
};
const storageKey = 'verdict.prop-picks.v1';
const minimum = 5;
const windowSize = 8;

export function estimateProp(rows, line) {
  const sample = rows.filter(row => row.minutes == null || row.minutes >= 8);
  if (sample.length < minimum) return null;
  const recent = sample.slice(-windowSize);
  const feat = propFeatures(recent.map(row => ({ ...row, minutes: row.minutes ?? null })), 'pts', line, true);
  const over = estimateCase(feat);
  if (over == null) return null;
  return { over, side: over >= .5 ? 'Over' : 'Under', sample: recent.length,
    average: feat.l10avg ?? recent.reduce((total, row) => total + row.value, 0) / recent.length };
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

function countableProp(row) {
  return row && !row.alt && !row.yes && !row.milestone && row.main !== false;
}

export function savedPropPicks() {
  try {
    const values = JSON.parse(localStorage.getItem(storageKey));
    return Array.isArray(values) ? values.filter(row => /^\d+$/.test(row?.event) && /^\d+$/.test(row.player)
      && Object.hasOwn(PROP_STATS, row.stat) && ['Over','Under'].includes(row.side) && Number.isFinite(row.line)
      && countableProp(row)) : [];
  } catch { return []; }
}
function savePicks(picks) {
  try { localStorage.setItem(storageKey, JSON.stringify(picks)); } catch { /* Storage may be unavailable. */ }
}
export function summarizeUnits(picks) {
  const priced = picks.filter(row => countableProp(row) && (row.result === 'Won' || row.result === 'Lost') && isPlayableOdds(row.odds));
  const profit = priced.reduce((sum, row) => sum + (row.result === 'Won' ? americanToDecimal(row.odds) - 1 : 0), 0);
  const loss = priced.filter(row => row.result === 'Lost').length;
  return { profit, loss, net: profit - loss };
}

export async function evaluatePlayerProp({ player, stat, line, track, odds, alt, yes, milestone, main }, now = Date.now()) {
  player = String(player).trim();
  const espn = player.match(/^https:\/\/(?:www\.)?espn\.com\/nba\/player\/(?:gamelog\/)?_\/id\/(\d{1,10})(?:\/[^?#]*)?(?:[?#].*)?$/i);
  const id = espn?.[1] ?? (/^\d{1,10}$/.test(player) ? player : '');
  if (!id) throw new Error('Enter an ESPN NBA player URL or numeric player ID.');
  if (!Object.hasOwn(PROP_STATS, stat) || !Number.isFinite(line) || line < .5 || line > 200 || line % 1 !== .5) {
    throw new Error('Enter a half-point line, such as 24.5.');
  }
  if (odds !== null && !isPlayableOdds(odds)) throw new Error('Use American odds of −150 or better.');
  if (alt || yes || milestone || main === false) {
    return {
      id, stat, line, estimate: null, backtest: [], picks: [],
      tracking: 'Alternate, milestone, and yes-only props are excluded from backtests and forward tests.',
    };
  }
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
  savePicks(picks);
  const tracking = track || stat === 'points'
    ? 'Props are in shadow mode, so this read is not a live pick. NBA points are never published as picks.'
    : 'Props are in shadow mode. This calculator does not publish a pick.';
  return { id, stat, line, estimate, backtest, picks, tracking };
}
