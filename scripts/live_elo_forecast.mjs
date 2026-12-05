/**
 * Two home-win probabilities from Verdict's live NBA Elo, per game.
 *
 * This runs the site code. It does not reimplement Elo, and it does not
 * change the season the pick engine passes to preFeatures.
 *
 * Both rows use seedHistoryAsync('nba', hist_nba.json), the seeding in
 * dist/model/store.js historyFor('nba'), and preFeatures().elo_p from
 * dist/model/specialists.js. Team objects match team() in dist/live-odds.js.
 *
 * verdict_live_elo_pick_engine is the primary baseline for betting decisions.
 * Its season is specialistPreFeaturesSeason(pack), and pack.season is
 * specialistPackSeason(specialists_v1.json). Those are the functions
 * loadPack and specialistPass call. The marker on model_version is
 * SPECIALIST_SEASON_RULE from pipeline.js. Bump that constant in the same
 * edit that changes the season argument.
 *
 * verdict_live_elo_page is the benchmark for the ratings the page shows.
 * matchupStrength reads eloPre(state, team, state.ls[team]). preFeatures
 * is called with that stored season. Home court is state.H (100, or 0 when
 * the game is neutral).
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SPECIALIST_SEASON_RULE, specialistPackSeason, specialistPreFeaturesSeason } from '../dist/model/pipeline.js';
import { eloPre, matchupStrength, preFeatures, seedHistoryAsync, teamAbbr } from '../dist/model/specialists.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const specialistsPath = path.join(root, 'dist/model/specialists.js');
const specialistsJsonPath = path.join(root, 'dist/models/specialists_v1.json');
const histPath = path.join(root, 'dist/models/hist_nba.json');

export const PICK_ENGINE_MODEL = 'verdict_live_elo_pick_engine';
export const PAGE_MODEL = 'verdict_live_elo_page';
export const PAGE_SEASON_RULE = 'matchup_strength_stored_season_v1';
export { SPECIALIST_SEASON_RULE };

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

export function modelVersion(state, rule) {
  const specialists = sha256(readFileSync(specialistsPath));
  const hist = sha256(readFileSync(histPath));
  const ratings = sha256(Buffer.from(canonicalRatings(state)));
  return `${modelFileCommit()}+specialists:${specialists}+hist:${hist}+ratings:${ratings}+${rule}`;
}

/** Same season argument specialistPass passes to preFeatures. */
export function pickEngineSeason(specialists) {
  return specialistPreFeaturesSeason({ season: specialistPackSeason(specialists) });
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

function blank(game, reason, seasonArg = null) {
  return {
    status: 'missing',
    reason,
    season_arg: seasonArg ?? null,
    home_win_prob: null,
    home_abbr: null,
    away_abbr: null,
    home_elo: null,
    away_elo: null,
    home_court: null,
    neutral: Boolean(game?.neutral),
  };
}

function featureDay(game) {
  return Math.floor(Date.parse(game.startsAt) / 86400000);
}

function withProbability(game, features, extra) {
  if (!Number.isFinite(features?.elo_p)) {
    return {
      ...blank(game, 'Elo probability was not a finite number', extra.season_arg),
      home_abbr: extra.home_abbr ?? null,
      away_abbr: extra.away_abbr ?? null,
    };
  }
  return {
    status: 'ok',
    reason: null,
    season_arg: extra.season_arg,
    home_win_prob: features.elo_p,
    home_abbr: extra.home_abbr,
    away_abbr: extra.away_abbr,
    home_elo: extra.home_elo,
    away_elo: extra.away_elo,
    home_court: extra.home_court,
    neutral: extra.neutral,
  };
}

/**
 * Page benchmark. preFeatures is called with the season matchupStrength uses.
 * Returns the raw elo_p. Does not round and does not fill a gap.
 */
export function pageProbability(state, game) {
  const shown = matchupStrength(state, 'nba', game);
  if (!shown) return blank(game, missingReason(state, game));
  const homeSeason = state.ls?.[shown.home];
  const awaySeason = state.ls?.[shown.away];
  let rated = state;
  if (homeSeason !== awaySeason) {
    rated = {
      K: state.K,
      H: state.H,
      R: { ...state.R, [shown.home]: shown.homeElo, [shown.away]: shown.awayElo },
      ls: { ...(state.ls || {}), [shown.home]: homeSeason, [shown.away]: homeSeason },
      tm: state.tm,
    };
  }
  const features = preFeatures(rated, {
    h: shown.home,
    a: shown.away,
    day: featureDay(game),
    season: homeSeason,
    neutral: game.neutral ? 1 : 0,
  });
  return withProbability(game, features, {
    season_arg: homeSeason ?? null,
    home_abbr: shown.home,
    away_abbr: shown.away,
    home_elo: shown.homeElo,
    away_elo: shown.awayElo,
    home_court: shown.homeCourt,
    neutral: shown.neutral,
  });
}

/**
 * Pick-engine baseline. Same preFeatures call specialistPass makes, including
 * its season argument. Ratings are eloPre at that season, which is what elo_p uses.
 */
export function pickEngineProbability(state, game, seasonArg) {
  const home = teamAbbr('nba', game?.home);
  const away = teamAbbr('nba', game?.away);
  if (!home || !away) return blank(game, missingReason(state, game), seasonArg);
  const neutral = game.neutral ? 1 : 0;
  const features = preFeatures(state, {
    h: home,
    a: away,
    day: featureDay(game),
    season: seasonArg,
    neutral,
  });
  const homeCourt = neutral ? 0 : Number(state.H);
  return withProbability(game, features, {
    season_arg: seasonArg,
    home_abbr: home,
    away_abbr: away,
    home_elo: eloPre(state, home, seasonArg),
    away_elo: eloPre(state, away, seasonArg),
    home_court: Number.isFinite(homeCourt) ? homeCourt : 0,
    neutral: Boolean(game.neutral),
  });
}

export async function loadLiveElo() {
  if (!cached) {
    const hist = JSON.parse(readFileSync(histPath, 'utf8'));
    const specialists = JSON.parse(readFileSync(specialistsJsonPath, 'utf8'));
    const state = await seedHistoryAsync('nba', hist, async () => {});
    const engineSeason = pickEngineSeason(specialists);
    cached = {
      state,
      specialists,
      engineSeason,
      engineVersion: modelVersion(state, `engine_season_rule=${SPECIALIST_SEASON_RULE}`),
      pageVersion: modelVersion(state, `page_season_rule=${PAGE_SEASON_RULE}`),
    };
  }
  return cached;
}

function forecastPair(state, game, versions) {
  const id = game?.game_id ?? null;
  const site = siteGame(game);
  let engine;
  let page;
  try {
    engine = pickEngineProbability(state, site, versions.engineSeason);
  } catch (error) {
    engine = blank(site, error?.message || String(error), versions.engineSeason);
  }
  try {
    page = pageProbability(state, site);
  } catch (error) {
    page = blank(site, error?.message || String(error));
  }
  return [
    { game_id: id, model_name: PICK_ENGINE_MODEL, model_version: versions.engineVersion, ...engine },
    { game_id: id, model_name: PAGE_MODEL, model_version: versions.pageVersion, ...page },
  ];
}

export async function forecastSlate(games) {
  const loaded = await loadLiveElo();
  const rows = (Array.isArray(games) ? games : []).flatMap((game) => forecastPair(loaded.state, game, loaded));
  return {
    primary_model: PICK_ENGINE_MODEL,
    engine_season_rule: SPECIALIST_SEASON_RULE,
    rows,
  };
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
