import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { SPECIALIST_SEASON_RULE, specialistPackSeason, specialistPreFeaturesSeason } from '../dist/model/pipeline.js';
import { eloPre, matchupStrength, preFeatures, seedHistory, seedHistoryAsync } from '../dist/model/specialists.js';
import {
  PICK_ENGINE_MODEL,
  PAGE_MODEL,
  PAGE_SEASON_RULE,
  forecastSlate,
  modelVersion,
  pageProbability,
  pickEngineProbability,
  pickEngineSeason,
  siteGame,
  siteTeam,
} from './live_elo_forecast.mjs';

const histPath = new URL('../dist/models/hist_nba.json', import.meta.url);
const specialistsPath = new URL('../dist/model/specialists.js', import.meta.url);
const hist = JSON.parse(readFileSync(histPath, 'utf8'));

const SLATE = [
  ['Boston Celtics', 'Detroit Pistons', 'BOS', 'DET'],
  ['Los Angeles Lakers', 'Oklahoma City Thunder', 'LAL', 'OKC'],
  ['LA Clippers', 'Minnesota Timberwolves', 'LAC', 'MIN'],
  ['Golden State Warriors', 'Utah Jazz', 'GS', 'UTAH'],
  ['New Orleans Pelicans', 'San Antonio Spurs', 'NO', 'SA'],
  ['Washington Wizards', 'New York Knicks', 'WSH', 'NY'],
  ['Phoenix Suns', 'Houston Rockets', 'PHX', 'HOU'],
  ['Milwaukee Bucks', 'Utah Jazz', 'MIL', 'UTAH'],
  ['Memphis Grizzlies', 'Portland Trail Blazers', 'MEM', 'POR'],
  ['Orlando Magic', 'Cleveland Cavaliers', 'ORL', 'CLE'],
  ['Sacramento Kings', 'Denver Nuggets', 'SAC', 'DEN'],
];

function input(away, home, extra = {}) {
  return {
    game_id: `nba:${away}-${home}`,
    away,
    home,
    scheduled_start_utc: '2026-12-06T00:30:00Z',
    neutral: false,
    ...extra,
  };
}

function liveFeatures(state, game) {
  const shown = matchupStrength(state, 'nba', game);
  const day = Math.floor(Date.parse(game.startsAt) / 86400000);
  const features = preFeatures(state, {
    h: shown.home,
    a: shown.away,
    day,
    season: state.ls[shown.home],
    neutral: game.neutral ? 1 : 0,
  });
  return { shown, features };
}

test('pick-engine season is the function specialistPass calls', () => {
  assert.equal(specialistPackSeason({ nfl_static: { season: 2031 } }), 2031);
  assert.equal(specialistPackSeason({}), 2026);
  assert.equal(specialistPreFeaturesSeason({ season: 2031 }), 2031);
  assert.equal(specialistPreFeaturesSeason({ season: 0 }), 2026);
  assert.equal(specialistPreFeaturesSeason({}), 2026);
  assert.equal(SPECIALIST_SEASON_RULE, 'specialist_passes_nfl_season_v1');
});

test('seedHistoryAsync matches seedHistory on the shipped NBA file', async () => {
  const synced = seedHistory('nba', hist);
  const asyncState = await seedHistoryAsync('nba', hist, async () => {});
  assert.equal(asyncState.K, 20);
  assert.equal(asyncState.H, 100);
  assert.equal(synced.K, asyncState.K);
  assert.equal(synced.H, asyncState.H);
  assert.deepEqual(synced.R, asyncState.R);
  assert.deepEqual(synced.ls, asyncState.ls);
});

test('team names resolve the way the live page resolves them', () => {
  const expected = {
    'Boston Celtics': 'BOS',
    'Detroit Pistons': 'DET',
    'Los Angeles Lakers': 'LAL',
    'LA Clippers': 'LAC',
    'Los Angeles Clippers': 'LAC',
    'Golden State Warriors': 'GS',
    'Utah Jazz': 'UTAH',
    'New Orleans Pelicans': 'NO',
    'San Antonio Spurs': 'SA',
    'New York Knicks': 'NY',
    'Washington Wizards': 'WSH',
    'Oklahoma City Thunder': 'OKC',
    'Philadelphia 76ers': 'PHI',
    'Portland Trail Blazers': 'POR',
  };
  for (const [name, abbr] of Object.entries(expected)) {
    const game = siteGame({ away: 'Boston Celtics', home: name, scheduled_start_utc: '2026-12-06T00:30:00Z' });
    assert.equal(game.home.shortName, name);
    assert.equal(game.home.name, name);
    const state = { R: { [abbr]: 1500, BOS: 1500 }, ls: { [abbr]: 2027, BOS: 2027 }, H: 100 };
    if (abbr === 'BOS') continue;
    const shown = matchupStrength(state, 'nba', game);
    assert.equal(shown?.home, abbr, name);
  }
  assert.equal(siteTeam('Golden State Warriors').code, 'GSW');
  assert.equal(siteTeam('Boston Celtics').code, 'BOS');
});

test('captured probability equals the ratings and elo_p the live page computes', async () => {
  const state = await seedHistoryAsync('nba', hist, async () => {});
  assert.equal(state.H, 100);
  assert.equal(state.K, 20);
  const games = SLATE.map(([away, home]) => input(away, home));
  const captured = await forecastSlate(games);
  assert.equal(captured.primary_model, PICK_ENGINE_MODEL);
  assert.equal(captured.engine_season_rule, SPECIALIST_SEASON_RULE);
  assert.equal(captured.rows.length, games.length * 2);
  const specialistsFile = JSON.parse(readFileSync(new URL('../dist/models/specialists_v1.json', import.meta.url), 'utf8'));
  const engineSeason = pickEngineSeason(specialistsFile);
  assert.equal(engineSeason, specialistPreFeaturesSeason({ season: specialistPackSeason(specialistsFile) }));
  const specialistsHash = createHash('sha256').update(readFileSync(specialistsPath)).digest('hex');
  const histHash = createHash('sha256').update(readFileSync(histPath)).digest('hex');
  const engineRule = `engine_season_rule=${SPECIALIST_SEASON_RULE}`;
  const pageRule = `page_season_rule=${PAGE_SEASON_RULE}`;
  assert.equal(modelVersion(state, engineRule).endsWith(engineRule), true);
  assert.match(modelVersion(state, engineRule), new RegExp(`^[0-9a-f]{40}\\+specialists:${specialistsHash}\\+hist:${histHash}\\+ratings:[0-9a-f]{64}\\+${engineRule}$`));
  const pipelineSource = readFileSync(new URL('../dist/model/pipeline.js', import.meta.url), 'utf8');
  const storeSource = readFileSync(new URL('../dist/model/store.js', import.meta.url), 'utf8');
  assert.match(pipelineSource, /season:\s*specialistPreFeaturesSeason\(pack\)/);
  assert.match(storeSource, /season:\s*specialistPackSeason\(specialists\)/);

  const samples = [];
  for (let i = 0; i < games.length; i += 1) {
    const game = siteGame(games[i]);
    const { shown, features } = liveFeatures(state, game);
    const [, , awayAbbr, homeAbbr] = SLATE[i];
    const engine = captured.rows[i * 2];
    const page = captured.rows[i * 2 + 1];
    assert.equal(engine.model_name, PICK_ENGINE_MODEL);
    assert.equal(page.model_name, PAGE_MODEL);
    assert.equal(engine.model_version, modelVersion(state, engineRule));
    assert.equal(page.model_version, modelVersion(state, pageRule));
    assert.equal(engine.status, 'ok', games[i].game_id);
    assert.equal(page.status, 'ok', games[i].game_id);
    assert.equal(page.reason, null);
    assert.equal(engine.reason, null);
    assert.equal(page.home_abbr, homeAbbr);
    assert.equal(page.away_abbr, awayAbbr);
    assert.equal(page.home_elo, shown.homeElo);
    assert.equal(page.away_elo, shown.awayElo);
    assert.equal(page.home_court, 100);
    assert.equal(page.season_arg, state.ls[shown.home]);
    assert.equal(page.home_win_prob, features.elo_p);
    assert.equal(page.home_win_prob, pageProbability(state, game).home_win_prob);
    const day = Math.floor(Date.parse(game.startsAt) / 86400000);
    const engineFeatures = preFeatures(state, {
      h: shown.home, a: shown.away, day, season: engineSeason, neutral: 0,
    });
    assert.equal(engine.season_arg, engineSeason);
    assert.equal(engine.home_win_prob, engineFeatures.elo_p);
    assert.equal(engine.home_win_prob, pickEngineProbability(state, game, engineSeason).home_win_prob);
    assert.equal(engine.home_elo, eloPre(state, shown.home, engineSeason));
    assert.equal(engine.away_elo, eloPre(state, shown.away, engineSeason));
    assert.equal(engine.home_court, 100);
    assert.ok(engine.home_win_prob > 0 && engine.home_win_prob < 1);
    assert.ok(page.home_win_prob > 0 && page.home_win_prob < 1);
    const otherCourt = preFeatures({ ...state, H: 55 }, {
      h: shown.home, a: shown.away, day, season: state.ls[shown.home], neutral: 0,
    });
    assert.notEqual(page.home_win_prob, otherCourt.elo_p);
    samples.push({
      away: games[i].away,
      home: games[i].home,
      page_elos: [Math.round(page.away_elo), Math.round(page.home_elo)],
      page_season_arg: page.season_arg,
      page_home_win_prob: page.home_win_prob,
      engine_season_arg: engine.season_arg,
      engine_home_win_prob: engine.home_win_prob,
    });
  }
  console.log(JSON.stringify(samples, null, 2));
});

test('a neutral site uses home court 0 and a different probability', async () => {
  const state = await seedHistoryAsync('nba', hist, async () => {});
  const game = siteGame(input('Boston Celtics', 'Detroit Pistons', { neutral: true }));
  const row = pageProbability(state, game);
  const { shown, features } = liveFeatures(state, game);
  assert.equal(shown.neutral, true);
  assert.equal(shown.homeCourt, 0);
  assert.equal(row.home_court, 0);
  assert.equal(row.home_win_prob, features.elo_p);
  const atHome = pageProbability(state, siteGame(input('Boston Celtics', 'Detroit Pistons')));
  assert.equal(atHome.home_court, 100);
  assert.notEqual(row.home_win_prob, atHome.home_win_prob);
});

test('an unknown team is missing and the probability stays empty', async () => {
  const captured = await forecastSlate([
    input('Boston Celtics', 'Globetrotters'),
    { game_id: 'nba:blank', away: '', home: 'Detroit Pistons', scheduled_start_utc: '2026-12-06T00:30:00Z' },
  ]);
  assert.equal(captured.rows.length, 4);
  for (const row of captured.rows) {
    assert.equal(row.status, 'missing');
    assert.equal(row.home_win_prob, null);
    assert.equal(row.home_elo, null);
    assert.ok(row.reason);
    assert.ok(row.model_version);
    assert.ok('season_arg' in row);
  }
  assert.match(captured.rows[0].reason, /did not match/);
  assert.equal(captured.rows[0].model_name, PICK_ENGINE_MODEL);
  assert.equal(captured.rows[0].season_arg, pickEngineSeason(JSON.parse(readFileSync(new URL('../dist/models/specialists_v1.json', import.meta.url), 'utf8'))));
  assert.match(captured.rows[1].reason, /did not match/);
  assert.equal(captured.rows[2].model_name, PICK_ENGINE_MODEL);
  assert.match(captured.rows[2].reason, /missing a team name/);
});

test('teams already in different seasons still use the ratings the page shows', () => {
  const state = {
    K: 20,
    H: 100,
    R: { BOS: 1700, MIA: 1400 },
    ls: { BOS: 2027, MIA: 2026 },
    tm: {},
  };
  const game = siteGame(input('Miami Heat', 'Boston Celtics'));
  const shown = matchupStrength(state, 'nba', game);
  assert.equal(shown.homeElo, 1700);
  assert.equal(shown.awayElo, 1400);
  assert.equal(shown.homeCourt, 100);
  const row = pageProbability(state, game);
  const aligned = {
    K: 20,
    H: 100,
    R: { BOS: shown.homeElo, MIA: shown.awayElo },
    ls: { BOS: 2027, MIA: 2027 },
    tm: {},
  };
  const features = preFeatures(aligned, {
    h: 'BOS',
    a: 'MIA',
    day: Math.floor(Date.parse(game.startsAt) / 86400000),
    season: 2027,
    neutral: 0,
  });
  assert.equal(row.status, 'ok');
  assert.equal(row.home_win_prob, features.elo_p);
  assert.equal(row.home_elo, 1700);
  assert.equal(row.away_elo, 1400);
});
