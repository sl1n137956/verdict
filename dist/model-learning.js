import { liveBestPrice } from './live-analysis.js';
import { americanToDecimal, isPlayableOdds } from './engine.js';
import { loadNbaModelResults, loadNflModelResults, sameScheduledMatchup, sameScheduledTeams } from './matchup-context.js';

export const TEAM_MODELS = {
  nba: { label: 'NBA', homeAdvantage: 65, updateRate: 22, testDays: 21, fetchResults: loadNbaModelResults },
  nfl: { label: 'NFL', homeAdvantage: 48, updateRate: 24, testDays: 56, fetchResults: loadNflModelResults },
};
const dayMilliseconds = 86_400_000;
const storageKey = 'verdict.model-picks.v1';
const evaluationKeyFor = sport => `verdict.model-evaluations.${sport}.v1`;
const coverageKeyFor = sport => `verdict.model-coverage.${sport}.v1`;
const easternDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const dateKey = time => easternDate.format(new Date(time)).replaceAll('-', '');
const percent = value => (value * 100).toFixed(1) + '%';

function homeProbability(home, away, homeAdvantage) {
  return 1 / (1 + 10 ** ((away - home - homeAdvantage) / 400));
}

function evaluateTeamModel(games, now, config) {
  const { homeAdvantage, updateRate, testDays } = config;
  const day = dateKey(now);
  const testStart = dateKey(now - testDays * dayMilliseconds);
  const teams = new Map();
  const ratings = new Map();
  const get = id => ratings.get(id) ?? { rating: 1500, played: 0 };
  const past = [...new Map(games.filter(game => game.day < day).map(game => [game.id, game])).values()]
    .sort((left, right) => left.day.localeCompare(right.day) || left.startsAt.localeCompare(right.startsAt));
  const days = Map.groupBy(past, game => game.day);
  const backtest = [];
  for (const [date, slate] of days) {
    const updates = new Map();
    const add = (team, change) => {
      teams.set(team.id, team);
      const previous = updates.get(team.id) ?? { change: 0, games: 0 };
      updates.set(team.id, { change: previous.change + change, games: previous.games + 1 });
    };
    for (const game of slate) {
      const home = get(game.home.id);
      const away = get(game.away.id);
      const probability = homeProbability(home.rating, away.rating, homeAdvantage);
      const outcome = Number(game.winner === 'home');
      const change = updateRate * (outcome - probability);
      if (date >= testStart && home.played >= 3 && away.played >= 3) {
        backtest.push({ ...game, probability, prediction: probability >= .5 ? 'home' : 'away' });
      }
      add(game.home, change);
      add(game.away, -change);
    }
    for (const [id, update] of updates) {
      const old = get(id);
      ratings.set(id, { played: old.played + update.games, rating: old.rating + update.change });
    }
  }
  return { teams: [...teams.values()], ratings, backtest, trained: past.length };
}

export function evaluateNbaModel(games, now = Date.now()) {
  return evaluateTeamModel(games, now, TEAM_MODELS.nba);
}

function rateSlate(games, books, model, now, sport) {
  const day = dateKey(now);
  return games.flatMap(game => {
    const start = Date.parse(game.startsAt);
    if (game.sport !== sport || game.inPlay || !Number.isFinite(start) || start <= now || dateKey(start) !== day) return [];
    const find = team => model.teams.find(candidate => sameScheduledTeams(team, candidate, sport));
    const home = model.ratings.get(find(game.home)?.id);
    const away = model.ratings.get(find(game.away)?.id);
    if (!home || !away) return [];
    const chance = homeProbability(home.rating, away.rating, TEAM_MODELS[sport].homeAdvantage);
    const sample = home.played >= 3 && away.played >= 3;
    return game.markets.filter(market => market.type === 'moneyline' && market.options.length === 2).flatMap(market =>
      market.options.flatMap(option => {
        if (!['home', 'away'].includes(option.id)) return [];
        const best = liveBestPrice(option, books);
        if (!best || !Number.isFinite(best.decimal)) return [];
        const probability = option.id === 'home' ? chance : 1 - chance;
        const expectedReturn = probability * best.decimal - 1;
        const playable = isPlayableOdds(best.odds);
        const qualified = sample && expectedReturn > 0 && playable;
        const reason = qualified ? '' : !sample ? 'sample' : !playable ? 'price' : 'value';
        return [{ game, market, option, best, modelProbability: probability, expectedReturn, verdict: qualified ? 'qualified' : 'pass', reason }];
      }));
  });
}

function validEvaluation(entry) {
  if (!entry || typeof entry.id !== 'string' || (entry.sport !== 'nba' && entry.sport !== 'nfl')) return false;
  if (!['home', 'away'].includes(entry.side) || !['qualified', 'pass'].includes(entry.verdict)) return false;
  if (entry.reason && !['sample', 'price', 'value'].includes(entry.reason)) return false;
  if (!['home', 'away', 'selection', 'book'].every(field => typeof entry[field] === 'string' && entry[field])) return false;
  if (typeof entry.gameId !== 'string') return false;
  if (!Number.isFinite(Date.parse(entry.recordedAt)) || !Number.isFinite(Date.parse(entry.startsAt))) return false;
  if (!Number.isInteger(entry.odds) || Math.abs(entry.odds) < 100 || Math.abs(entry.odds) > 10_000) return false;
  if (!Number.isFinite(entry.probability) || entry.probability < 0 || entry.probability > 1) return false;
  if (entry.expectedReturn != null && !Number.isFinite(entry.expectedReturn)) return false;
  if (entry.result && !['Won', 'Lost'].includes(entry.result)) return false;
  if (entry.source != null && typeof entry.source !== 'string') return false;
  return true;
}

function loadAllEvaluations(storage, sport) {
  try {
    const entries = JSON.parse((storage ?? globalThis.localStorage).getItem(evaluationKeyFor(sport)));
    return Array.isArray(entries) ? entries.filter(entry => validEvaluation(entry) && entry.sport === sport) : [];
  } catch {
    return [];
  }
}

function fromLegacyPick(pick) {
  let gameId = '';
  let side = '';
  try {
    const parsed = JSON.parse(pick.id);
    if (Array.isArray(parsed)) {
      gameId = String(parsed[0] ?? '');
      side = parsed[1] === 'home' || parsed[1] === 'away' ? parsed[1] : '';
    }
  } catch { /* Older ids still carry the team names. */ }
  if (!side) side = pick.selection === pick.home ? 'home' : pick.selection === pick.away ? 'away' : '';
  if (!side) return null;
  return {
    id: pick.id, sport: pick.sport, gameId, side, home: pick.home, away: pick.away, selection: pick.selection,
    startsAt: pick.startsAt, odds: pick.odds, book: pick.book, probability: pick.probability,
    verdict: 'qualified', reason: '', recordedAt: pick.recordedAt,
    ...(pick.result ? { result: pick.result } : {}),
    ...(typeof pick.source === 'string' ? { source: pick.source } : {}),
  };
}

function loadEvaluations(storage, sport) {
  const stored = loadAllEvaluations(storage, sport);
  const ids = new Set(stored.map(entry => entry.id));
  let added = false;
  for (const pick of loadPicks(storage, sport)) {
    if (ids.has(pick.id)) continue;
    const legacy = fromLegacyPick(pick);
    if (!legacy || !validEvaluation(legacy)) continue;
    stored.push(legacy);
    ids.add(legacy.id);
    added = true;
  }
  return { entries: stored, added };
}

function loadCoverage(storage, sport) {
  try {
    const days = JSON.parse((storage ?? globalThis.localStorage).getItem(coverageKeyFor(sport)));
    if (!days || typeof days !== 'object') return {};
    return Object.fromEntries(Object.entries(days).filter(([day, at]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(at))));
  } catch {
    return {};
  }
}

function loadPicks(storage, sport) {
  try {
    const entries = JSON.parse((storage ?? globalThis.localStorage).getItem(storageKey));
    return Array.isArray(entries) ? entries.filter(entry => typeof entry?.id === 'string' && entry.sport === sport
      && ['home', 'away', 'selection', 'book'].every(field => typeof entry[field] === 'string')
      && Number.isFinite(Date.parse(entry.recordedAt)) && Number.isFinite(Date.parse(entry.startsAt))
      && isPlayableOdds(entry.odds) && Number.isFinite(entry.probability)
      && entry.probability >= 0 && entry.probability <= 1
      && (!entry.result || ['Won', 'Lost'].includes(entry.result))) : [];
  } catch {
    return [];
  }
}

export function createModelLearning({ sport = 'nba', fetchResults = TEAM_MODELS[sport].fetchResults, clock = Date.now, storage } = {}) {
  const config = TEAM_MODELS[sport];
  const store = () => storage ?? globalThis.localStorage;
  let results = [];
  let evaluated = null;
  let lastLoaded = 0;
  let request = null;
  let error = '';
  let picks = loadPicks(storage, sport);
  const loadedEvaluations = loadEvaluations(storage, sport);
  let evaluations = loadedEvaluations.entries;
  let coverage = loadCoverage(storage, sport);

  function trim(entries) {
    return [...entries].sort((left, right) => Date.parse(right.recordedAt) - Date.parse(left.recordedAt) || left.id.localeCompare(right.id)).slice(0, 2000);
  }

  function persist(entries) {
    picks = entries;
    try { store().setItem(storageKey, JSON.stringify([...picks, ...loadPicks(storage, sport === 'nba' ? 'nfl' : 'nba')])); } catch { /* Keep this session available. */ }
  }

  function persistEvaluations(entries) {
    evaluations = trim(entries);
    try { store().setItem(evaluationKeyFor(sport), JSON.stringify(evaluations)); } catch { /* Keep this session available. */ }
  }

  function gradeEntry(entry) {
    if (entry.result) return entry;
    const matches = results.filter(result => sameScheduledMatchup(entry.sport ? entry : { ...entry, sport }, result))
      .sort((a, b) => Math.abs(Date.parse(a.startsAt) - Date.parse(entry.startsAt)) - Math.abs(Date.parse(b.startsAt) - Date.parse(entry.startsAt)));
    const exact = matches[0];
    if (!exact || (matches[1] && exact.startsAt === matches[1].startsAt)) return entry;
    const won = sameScheduledTeams(exact[exact.winner], entry.selection, sport);
    return { ...entry, result: won ? 'Won' : 'Lost', source: exact.source };
  }

  function settle() {
    const nextPicks = picks.map(gradeEntry);
    if (nextPicks.some((pick, index) => pick !== picks[index])) persist(nextPicks);
    const nextEvaluations = evaluations.map(gradeEntry);
    if (nextEvaluations.some((play, index) => play !== evaluations[index])) persistEvaluations(nextEvaluations);
  }

  function toEvaluation(side, now) {
    const { game, option, best, modelProbability, expectedReturn, verdict, reason } = side;
    return {
      id: JSON.stringify([game.id, option.id]), sport, gameId: String(game.id), side: option.id,
      home: game.home.name, away: game.away.name, selection: game[option.id].name,
      startsAt: game.startsAt, odds: best.odds, book: best.book.name, probability: modelProbability,
      expectedReturn, verdict, reason, recordedAt: new Date(now).toISOString(),
    };
  }

  function remember(rated, now) {
    const ids = new Set(evaluations.map(item => item.id));
    const added = [];
    for (const side of rated) {
      const play = toEvaluation(side, now);
      if (!validEvaluation(play) || ids.has(play.id)) continue;
      ids.add(play.id);
      added.push(play);
    }
    if (!added.length) return;
    persistEvaluations([...evaluations, ...added]);
    settle();
  }

  function stampCoverage() {
    const day = easternDate.format(new Date(clock()));
    coverage = { ...coverage, [day]: new Date(clock()).toISOString() };
    try { store().setItem(coverageKeyFor(sport), JSON.stringify(coverage)); } catch { /* Keep this session available. */ }
  }

  if (loadedEvaluations.added) persistEvaluations(evaluations);

  async function refresh(force = false) {
    const now = clock();
    if (request) return request;
    if (!force && evaluated && now - lastLoaded < 600_000 && dateKey(lastLoaded) === dateKey(now)) return evaluated;
    request = (async () => {
      try {
        results = await fetchResults(now);
        evaluated = evaluateTeamModel(results, now, config);
        lastLoaded = now;
        error = '';
        settle();
        return evaluated;
      } catch {
        error = 'ESPN results are temporarily unavailable. Refresh to try again.';
        return null;
      } finally {
        request = null;
      }
    })();
    return request;
  }

  async function dailyPlay({ games, books }) {
    const model = await refresh();
    if (!model) return { title: 'Model unavailable', summary: error, related: [] };
    const now = clock();
    const rated = rateSlate(games, books, model, now, sport);
    remember(rated, now);
    const choice = rated.filter(side => side.verdict === 'qualified')
      .sort((left, right) => right.expectedReturn - left.expectedReturn
        || right.modelProbability - left.modelProbability || left.game.id.localeCompare(right.game.id))[0];
    if (!choice) return { title: 'No model play today',
      summary: `The ${config.label} model found no upcoming moneyline with enough results, positive estimated value, and odds of −150 or better.`, related: [] };
    const { game, option, best, modelProbability, expectedReturn } = choice;
    const id = JSON.stringify([game.id, option.id]);
    if (!picks.some(pick => pick.id === id)) {
      persist([{ id, sport, home: game.home.name, away: game.away.name, selection: game[option.id].name,
        startsAt: game.startsAt, odds: best.odds, book: best.book.name, probability: modelProbability,
        recordedAt: new Date(now).toISOString() }, ...picks].slice(0, 300));
    }
    return {
      title: 'Model play of the day', summary: `${config.label} Elo ranked this as the strongest eligible play at the posted price.`, modelLabel: `${config.label} Elo`,
      modelProbability, related: [choice],
      points: [
        `Model win estimate ${percent(modelProbability)}. Break-even at the recorded price is ${percent(1 / best.decimal)}.`,
        `Estimated return per unit ${percent(expectedReturn)} under the model. The model updates team ratings from completed ESPN games.`,
      ],
    };
  }

  async function recordSlate({ games, books } = {}, force = false) {
    if (!Array.isArray(games) || !Array.isArray(books)) return snapshot();
    const model = await refresh(force) ?? evaluated;
    if (!model) return snapshot();
    remember(rateSlate(games, books, model, clock(), sport), clock());
    stampCoverage();
    return snapshot();
  }

  function snapshot() {
    const graded = picks.filter(pick => pick.result);
    const won = graded.filter(pick => pick.result === 'Won').length;
    const profit = graded.reduce((net, pick) => net + (pick.result === 'Won' ? americanToDecimal(pick.odds) - 1 : 0), 0);
    const loss = graded.length - won;
    const ordered = [...evaluations].sort((left, right) => left.startsAt.localeCompare(right.startsAt) || left.selection.localeCompare(right.selection));
    return {
      evaluated, picks, won, graded: graded.length, units: profit - loss, profit, loss, lastLoaded, error, pending: Boolean(request),
      evaluations: ordered, coverage: { ...coverage },
    };
  }

  return { refresh, dailyPlay, recordSlate, snapshot };
}
