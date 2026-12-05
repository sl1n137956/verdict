/**
 * Home-win probabilities from Verdict's live NBA Elo.
 *
 * This runs the site code. It does not reimplement Elo.
 *
 * The page builds ratings in dist/model/store.js historyFor('nba'):
 *   seedHistoryAsync('nba', hist_nba.json)
 * and shows them with matchupStrength (dist/model/pipeline.js). That call
 * reads each team's pregame rating with eloPre(state, team, state.ls[team]).
 * Season regression (keep 2/3 of the gap to 1500) already happened inside
 * addGame when the history was replayed. Home court is state.H, which the
 * NBA settings in specialists.js set to 100, and 0 when the game is neutral.
 *
 * The home-win probability is preFeatures(...).elo_p. That is the same
 * expression addGame uses for the expected home win: 1 / (1 + 10 ** (-eloDiff / 400)),
 * with home court included in the difference. preFeatures is called with the
 * season matchupStrength already used, so the probability is the one those
 * displayed ratings produce.
 *
 * The moneyline specialist is a different model. It also calls preFeatures,
 * but it passes pack.season from the NFL static file (2026 in specialists_v1.json).
 * The current NBA history is season 2027, so that extra argument pulls every
 * team toward 1500 again. The page does not show those ratings. This script
 * follows the ratings the page shows.
 *
 * Team objects match team() in dist/live-odds.js: { name, shortName: name, code }.
 * teamAbbr then resolves the name, which is how the page reaches GS, NO, NY,
 * SA, UTAH, and WSH.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { matchupStrength, preFeatures, seedHistoryAsync, teamAbbr } from '../dist/model/specialists.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const specialistsPath = path.join(root, 'dist/model/specialists.js');
const histPath = path.join(root, 'dist/models/hist_nba.json');

export const MODEL_NAME = 'verdict_live_elo';

let cached = null;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function gitText(args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/** Commit that last changed the model file, or HEAD when that history is not in this checkout. */
export function modelFileCommit() {
  const touched = gitText(['log', '-1', '--format=%H', '--', 'dist/model/specialists.js']);
  if (/^[0-9a-f]{40}$/.test(touched)) return touched;
  const head = gitText(['rev-parse', 'HEAD']);
  if (/^[0-9a-f]{40}$/.test(head)) return head;
  return 'unknown';
}

function canonicalRatings(state) {
  const teams = Object.keys(state?.R || {}).sort();
  const ratings = {};
  const seasons = {};
  for (const team of teams) {
    ratings[team] = state.R[team];
    if (state.ls && Object.prototype.hasOwnProperty.call(state.ls, team)) seasons[team] = state.ls[team];
  }
  return JSON.stringify({ K: state?.K, H: state?.H, R: ratings, ls: seasons });
}

export function modelVersion(state) {
  const specialists = sha256(readFileSync(specialistsPath));
  const hist = sha256(readFileSync(histPath));
  const ratings = sha256(Buffer.from(canonicalRatings(state)));
  return `${modelFileCommit()}+specialists:${specialists}+hist:${hist}+ratings:${ratings}`;
}

/** Same shape as team() in dist/live-odds.js. */
export function siteTeam(name) {
  const text = String(name ?? '');
  const parts = text.split(/\s+/);
  const code = parts.length > 2
    ? parts.slice(0, 3).map((part) => part[0]).join('')
    : text.slice(0, 3);
  return { name: text, shortName: text, code: code.toUpperCase() };
}

export function siteGame(game) {
  return {
    home: siteTeam(game?.home),
    away: siteTeam(game?.away),
    startsAt: game?.scheduled_start_utc || game?.startsAt || '',
    neutral: Boolean(game?.neutral),
  };
}

function missingReason(state, game) {
  if (!game?.home?.name || !game?.away?.name) return 'game is missing a team name';
  const home = teamAbbr('nba', game.home);
  const away = teamAbbr('nba', game.away);
  if (!home || !away) return 'team name did not match a live Elo abbreviation';
  if (state?.R?.[home] == null || state?.R?.[away] == null) return 'history has no Elo rating for one of these teams';
  return 'model produced no forecast';
}

function blank(game, reason) {
  return {
    status: 'missing',
    reason,
    home_win_prob: null,
    home_abbr: null,
    away_abbr: null,
    home_elo: null,
    away_elo: null,
    home_court: null,
    neutral: Boolean(game?.neutral),
  };
}

/**
 * Home-win probability for one game.
 * Returns the raw elo_p from preFeatures. Does not round and does not fill a gap.
 */
export function eloProbability(state, game) {
  const shown = matchupStrength(state, 'nba', game);
  if (!shown) return blank(game, missingReason(state, game));
  const homeSeason = state.ls?.[shown.home];
  const awaySeason = state.ls?.[shown.away];
  let rated = state;
  if (homeSeason !== awaySeason) {
    // preFeatures takes one season. Put the ratings matchupStrength already
    // resolved into that call so elo_p still uses the page's formula.
    rated = {
      K: state.K,
      H: state.H,
      R: { ...state.R, [shown.home]: shown.homeElo, [shown.away]: shown.awayElo },
      ls: { ...(state.ls || {}), [shown.home]: homeSeason, [shown.away]: homeSeason },
      tm: state.tm,
    };
  }
  const day = Math.floor(Date.parse(game.startsAt) / 86400000);
  const features = preFeatures(rated, {
    h: shown.home,
    a: shown.away,
    day,
    season: homeSeason,
    neutral: game.neutral ? 1 : 0,
  });
  if (!Number.isFinite(features.elo_p)) {
    return {
      ...blank(game, 'Elo probability was not a finite number'),
      home_abbr: shown.home,
      away_abbr: shown.away,
    };
  }
  return {
    status: 'ok',
    reason: null,
    home_win_prob: features.elo_p,
    home_abbr: shown.home,
    away_abbr: shown.away,
    home_elo: shown.homeElo,
    away_elo: shown.awayElo,
    home_court: shown.homeCourt,
    neutral: shown.neutral,
  };
}

export async function loadLiveElo() {
  if (!cached) {
    const hist = JSON.parse(readFileSync(histPath, 'utf8'));
    const state = await seedHistoryAsync('nba', hist, async () => {});
    cached = { state, model_version: modelVersion(state) };
  }
  return cached;
}

export async function forecastSlate(games) {
  const { state, model_version: version } = await loadLiveElo();
  const rows = (Array.isArray(games) ? games : []).map((game) => {
    const id = game?.game_id ?? null;
    try {
      return { game_id: id, ...eloProbability(state, siteGame(game)) };
    } catch (error) {
      return { game_id: id, ...blank(siteGame(game), error?.message || String(error)) };
    }
  });
  return { model_name: MODEL_NAME, model_version: version, rows };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) throw new Error('forecast script expected a JSON list of games on stdin');
  const games = JSON.parse(text);
  if (!Array.isArray(games)) throw new Error('forecast script expected a JSON list of games');
  return games;
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invoked) {
  readStdin()
    .then(forecastSlate)
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch((error) => {
      console.error(error?.message || error);
      process.exit(1);
    });
}
