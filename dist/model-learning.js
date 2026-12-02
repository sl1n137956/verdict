import { liveBestPrice } from './live-analysis.js';
import { americanToDecimal, isPlayableOdds } from './engine.js';
import { loadNbaModelResults, loadNflModelResults, sameScheduledMatchup, sameScheduledTeams } from './matchup-context.js';

export const TEAM_MODELS = {
  nba: { label: 'NBA', homeAdvantage: 65, updateRate: 22, testDays: 21, fetchResults: loadNbaModelResults },
  nfl: { label: 'NFL', homeAdvantage: 48, updateRate: 24, testDays: 56, fetchResults: loadNflModelResults },
};
const dayMilliseconds = 86_400_000;
const storageKey = 'verdict.model-picks.v1';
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

function dailyCandidates(games, books, model, now, sport) {
  const day = dateKey(now);
  return games.flatMap(game => {
    const start = Date.parse(game.startsAt);
    if (game.sport !== sport || game.inPlay || !Number.isFinite(start) || start <= now || dateKey(start) !== day) return [];
    const find = team => model.teams.find(candidate => sameScheduledTeams(team, candidate, sport));
    const home = model.ratings.get(find(game.home)?.id);
    const away = model.ratings.get(find(game.away)?.id);
    if (home?.played < 3 || away?.played < 3 || !home || !away) return [];
    const chance = homeProbability(home.rating, away.rating, TEAM_MODELS[sport].homeAdvantage);
    return game.markets.filter(market => market.type === 'moneyline' && market.options.length === 2).flatMap(market =>
      market.options.flatMap(option => {
        if (!['home', 'away'].includes(option.id)) return [];
        const best = liveBestPrice(option, books);
        if (!best || !isPlayableOdds(best.odds)) return [];
        const probability = option.id === 'home' ? chance : 1 - chance;
        const expectedReturn = probability * best.decimal - 1;
        return expectedReturn > 0 ? [{ game, market, option, best, modelProbability: probability, expectedReturn }] : [];
      }));
  }).sort((left, right) => right.expectedReturn - left.expectedReturn
    || right.modelProbability - left.modelProbability || left.game.id.localeCompare(right.game.id));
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
  let results = [];
  let evaluated = null;
  let lastLoaded = 0;
  let request = null;
  let error = '';
  let picks = loadPicks(storage, sport);

  function persist(entries) {
    picks = entries;
    try { (storage ?? globalThis.localStorage).setItem(storageKey, JSON.stringify([...picks, ...loadPicks(storage, sport === 'nba' ? 'nfl' : 'nba')])); } catch { /* Keep this session available. */ }
  }

  function settle() {
    let changed = false;
    const next = picks.map(pick => {
      if (pick.result) return pick;
      const matches = results.filter(result => sameScheduledMatchup(pick, result))
        .sort((a, b) => Math.abs(Date.parse(a.startsAt) - Date.parse(pick.startsAt)) - Math.abs(Date.parse(b.startsAt) - Date.parse(pick.startsAt)));
      const exact = matches[0];
      if (!exact || (matches[1] && exact.startsAt === matches[1].startsAt)) return pick;
      const won = sameScheduledTeams(exact[exact.winner], pick.selection, sport);
      changed = true;
      return { ...pick, result: won ? 'Won' : 'Lost', source: exact.source };
    });
    if (changed) persist(next);
  }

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
    const choice = dailyCandidates(games, books, model, now, sport)[0];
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

  function snapshot() {
    const graded = picks.filter(pick => pick.result);
    const won = graded.filter(pick => pick.result === 'Won').length;
    const profit = graded.reduce((net, pick) => net + (pick.result === 'Won' ? americanToDecimal(pick.odds) - 1 : 0), 0);
    const loss = graded.length - won;
    return { evaluated, picks, won, graded: graded.length, units: profit - loss, profit, loss, lastLoaded, error, pending: Boolean(request) };
  }

  return { refresh, dailyPlay, snapshot };
}
