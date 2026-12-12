import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { attachEspnScoreboard } from '../dist/espn-board.js';
import { normalizeOddsBoard } from '../dist/live-odds.js';
import { loadNbaModelResults, loadNflModelResults, loadModelScoreboardResults, sameScheduledMatchup, sameScheduledTeams } from '../dist/matchup-context.js';
import { quotesFromGame, bestBetPrice } from '../dist/model/pipeline.js';
import { createModelLearning as createVerdict } from '../dist/model/store.js';
import { americanToDecimal, impliedProbability, isPlayableOdds } from '../dist/engine.js';

const sports = { nba: { results: loadNbaModelResults, advantage: 65, rate: 22 }, nfl: { results: loadNflModelResults, advantage: 48, rate: 24 } };
const STALE_MS = 10 * 60_000;
const originalFetch = globalThis.fetch;
function modelFetch(url, opts) {
  return typeof url === 'string' && /^\/models\/[a-z_0-9]+\.json$/.test(url)
    ? readFile(new URL('../dist/' + url.slice(1), import.meta.url)).then(bytes => new Response(bytes))
    : originalFetch(url, opts);
}
const day = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric',month:'2-digit',day:'2-digit'});
const probability = (home, away, advantage) => 1 / (1 + 10 ** ((away - home - advantage) / 400));

function earlierElo(history, slate, now, config) {
  const ratings = new Map();
  const get = id => ratings.get(id) ?? {rating:1500, played:0};
  const past = [...new Map(history.filter(game => day.format(new Date(game.startsAt)) < day.format(new Date(now)))
    .map(game => [game.id, game])).values()].sort((a,b)=>a.startsAt.localeCompare(b.startsAt));
  for (const games of Map.groupBy(past, game => day.format(new Date(game.startsAt))).values()) {
    const updates = new Map();
    for (const game of games) {
      const chance = probability(get(game.home.id).rating,get(game.away.id).rating,config.advantage);
      const change = config.rate * (Number(game.winner === 'home') - chance);
      for (const [id, delta] of [[game.home.id,change],[game.away.id,-change]]) {
        const update = updates.get(id) ?? {rating:0,played:0};
        update.rating += delta; update.played++; updates.set(id,update);
      }
    }
    for (const [id, update] of updates) ratings.set(id, {rating:get(id).rating+update.rating,played:get(id).played+update.played});
  }
  const teams = [...new Map(past.flatMap(game=>[game.home,game.away]).map(team=>[team.id,team])).values()];
  return slate.flatMap(game => {
    const rating = side => get(teams.find(team => sameScheduledTeams(game[side],team,game.sport))?.id);
    const home = rating('home'), away = rating('away');
    if (home.played < 3 || away.played < 3) return [];
    const chance = probability(home.rating, away.rating, config.advantage);
    return game.markets.flatMap(({options}) => options.flatMap(option => {
      const odds = option.odds.draftkings;
      const margin = (option.id==='home' ? chance : 1-chance)*americanToDecimal(odds)-1;
      return [{gameId:game.id,side:option.id,odds,margin, probability: (option.id==='home' ? chance : 1-chance), decision:isPlayableOdds(odds) && margin > 0 ? 'Bet' : 'Pass'}];
    }));
  }).sort((a,b)=>b.margin-a.margin);
}

function pinnacleChance(market, side, books) {
  const pinnacle = books.find(book => book.id === 'pinnacle' || /^pinnacle$/i.test(book.name));
  if (!pinnacle || market.options.length !== 2) return null;
  const values = market.options.map(option => impliedProbability(option.odds?.[pinnacle.id]));
  const index = market.options.findIndex(option=>option.id===side);
  return index >= 0 && values.every(Number.isFinite) ? values[index] / (values[0] + values[1]) : null;
}

async function compare(payload, loadHistory, now) {
  const board = normalizeOddsBoard(payload);
  const games = board.games.filter(game => !game.inPlay && Date.parse(game.startsAt) > now
    && day.format(new Date(game.startsAt)) === day.format(new Date(now)));
  if (!games.length) return {sport:board.sport, quoted:0, picks:[]};
  const cache = new Map();
  const model = createVerdict({sport:board.sport,fetchResults:async()=>[],clock:()=>now,
    storage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)}});
  const current = (await model.recordSlate({games,books:board.books})).evaluations;
  const legacyGames = games.map(game => ({ ...game, markets: game.markets.filter(market => market.type === 'moneyline'
    && market.options.length === 2 && market.options.every(option => Number.isFinite(americanToDecimal(option.odds.draftkings)))) }))
    .filter(game => game.markets.length);
  const old = legacyGames.length ? earlierElo(await loadHistory(), legacyGames, now, sports[board.sport]) : [];
  const picks = [];
  for (const game of games) {
    const moneyline = legacyGames.find(item => item.id === game.id)?.markets[0];
    const quotes = quotesFromGame(game, board.books);
    const selections = current.filter(row => String(row.gameId) === String(game.id));
    for (const [mk, sides] of Object.entries(quotes)) for (const [side, prices] of Object.entries(sides)) {
      const dk = prices.find(price => price.bk === 'draftkings' || price.bk === 'dk');
      // Current Verdict bets the best price at a major US book. Earlier Elo stays on DraftKings so its record stays comparable.
      const offer = bestBetPrice(quotes, mk, side);
      if (!offer) continue;
      const { price: odds, point } = offer;
      const verdict = selections.find(row => row.mk === mk && row.side === side
        && (mk === 'ml' || row.point === point) && row.odds === odds);
      const earlier = mk === 'ml' && moneyline && dk && old.find(row => row.gameId === game.id && row.side === side);
      const base = { side, mk, point, odds, sport:game.sport, home:game.home.name, away:game.away.name,
        startsAt:game.startsAt, gameId:game.id, recordedAt:board.fetchedAt,
        pinnacle: mk === 'ml' && moneyline ? pinnacleChance(moneyline, side, board.books) : null };
      if (mk === 'ml' && moneyline && dk) picks.push({ ...base, odds: dk.price, model:'Earlier Elo', modelVersion:'elo-original',
        decision:earlier?.decision ?? 'Unavailable', reason:earlier ? '' : 'Insufficient team history', probability:earlier?.probability });
      const decision = verdict?.verdict === 'good' && isPlayableOdds(odds)
        ? 'Bet' : verdict?.verdict === 'watch' ? 'Watch' : verdict?.verdict === 'avoid' ? 'Avoid' : 'Pass';
      picks.push({ ...base, model:'Current Verdict', modelVersion:process.env.GITHUB_SHA || 'verdict-full-market',
        decision, reason:verdict?.reason ?? 'No model evaluation for the posted line', probability:verdict?.probability,
        stars:verdict?.stars, ms:verdict?.ms, book: offer.book, fair: verdict?.fair ?? null });
    }
  }
  return {sport:board.sport,quoted:games.length,picks};
}

export async function finish(rows, loadResults = loadModelScoreboardResults, clock = () => new Date()) {
  const pending = rows.filter(row => row && !row.result && row.sport);
  const sportsToGrade = [...new Set(pending.map(row => row.sport))];
  if (!sportsToGrade.length) return true;
  let clean = true;
  for (const sport of sportsToGrade) {
    let finals;
    try {
      finals = await loadResults(sport);
      if (!Array.isArray(finals)) throw new Error('unreadable scoreboard');
    } catch (error) {
      clean = false;
      console.warn(sport + ' results unavailable: ' + error.message);
      continue;
    }
    for (const row of pending.filter(row => row.sport === sport)) {
      const matches = finals.filter(game => sameScheduledMatchup(game, row));
      const game = matches.length === 1 ? matches[0] : null;
      if (!game) continue;
      const actualSide = ['home', 'away'].find(side => sameScheduledTeams(game[side], row[row.side], sport));
      const { home, away } = game.scores ?? {};
      let delta;
      if ((!row.mk || row.mk === 'ml') && actualSide) {
        if (game.winner) delta = actualSide === game.winner ? 1 : -1;
        else if (Number.isFinite(home) && home === away) delta = 0;
      } else if (Number.isFinite(home) && Number.isFinite(away) && Number.isFinite(row.point)) {
        if (row.mk === 'total' && ['over', 'under'].includes(row.side)) delta = (home + away - row.point) * (row.side === 'over' ? 1 : -1);
        if (row.mk === 'spread' && actualSide) delta = (home - away) * (actualSide === 'home' ? 1 : -1) + row.point;
      }
      if (Number.isFinite(delta)) row.result = delta > 0 ? 'Won' : delta < 0 ? 'Lost' : 'Push';
      if (row.result && !row.settledAt) row.settledAt = clock().toISOString();
    }
  }
  return clean;
}

function snapshotIsStale(generatedAt, mode, live, clock) {
  const now = Date.parse(generatedAt);
  const current = clock().getTime();
  if (!Number.isFinite(now)) return 'missing';
  if (mode === 'forward' && now > current) return 'future';
  if (live && current - now > STALE_MS) return 'stale';
  return '';
}

async function captureSnapshots(ledger, { mode, inputs, fetchImpl, clock, output }) {
  const live = mode === 'forward' && !inputs.length;
  const payloads = [];
  if (!live) {
    for (const path of inputs) payloads.push(JSON.parse(await readFile(path, 'utf8')));
  } else {
    for (const sport of Object.keys(sports)) {
      try {
        const response = await fetchImpl('https://oddslink.app/v1/public/board/' + sport, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) throw new Error(sport + ' odds HTTP ' + response.status);
        const payload = await response.json();
        const stale = snapshotIsStale(payload?.generated_at, mode, true, clock);
        if (stale) {
          console.warn(sport + ' odds snapshot is ' + stale + '. Grading will still run.');
          continue;
        }
        payloads.push(await attachEspnScoreboard(payload, sport));
      } catch (error) {
        console.warn(sport + ' odds capture failed: ' + error.message + '. Grading will still run.');
      }
    }
  }
  let captured = false;
  for (const payload of payloads.filter(Boolean)) {
    try {
      const config = sports[payload.sport_key];
      if (!config) continue;
      const stale = snapshotIsStale(payload.generated_at, mode, live, clock);
      if (stale) {
        console.warn((payload.sport_key || 'snapshot') + ' timestamp is ' + stale + '. Grading will still run.');
        continue;
      }
      const now = Date.parse(payload.generated_at);
      const key = [mode, payload.sport_key, day.format(new Date(now))].join('|');
      const previous = ledger.runs.filter(run => run.key === key);
      if (mode === 'backtest' && previous.length) continue;
      const comparison = await compare(payload, async () => {
        try { return await config.results(now); }
        catch { return config.results(now); }
      }, now);
      const identity = pick => [pick.model, pick.sport, pick.startsAt, pick.home, pick.away, pick.side, pick.mk || 'ml', pick.point ?? ''].join('|');
      const latest = new Map(comparison.picks.map(pick => [identity(pick), pick]));
      if (mode === 'forward') {
        for (const pick of previous.flatMap(run => run.picks)) {
          const quote = latest.get(identity(pick));
          const minutes = (Date.parse(pick.startsAt) - now) / 60_000;
          if (!quote || minutes <= 0 || minutes > 90 || now <= Date.parse(pick.recordedAt) || now <= (Date.parse(pick.closingAt) || 0)) continue;
          pick.closingOdds = quote.odds;
          if (Number.isFinite(quote.fair)) pick.closingFair = quote.fair;
          pick.closingAt = payload.generated_at;
        }
      }
      const seen = new Map(previous.flatMap(run => run.picks.map(pick => [identity(pick), pick])));
      const wagered = new Set([...seen.values()].filter(pick => pick.model === 'Current Verdict' && pick.decision === 'Bet')
        .map(pick => [pick.startsAt, pick.home, pick.away].join('|')));
      comparison.picks = comparison.picks.filter(pick => {
        const existing = seen.get(identity(pick));
        if (pick.model === 'Earlier Elo' || pick.decision !== 'Bet') return !existing;
        const game = [pick.startsAt, pick.home, pick.away].join('|');
        if (wagered.has(game)) return false;
        wagered.add(game);
        return true;
      });
      if (!previous.length || comparison.picks.length) {
        ledger.runs.push({ key, mode, time: payload.generated_at, ...comparison });
      }
      if (live) {
        ledger.lastCaptureAt = clock().toISOString();
        captured = true;
      }
      if (output) await writeFile(output, JSON.stringify(ledger, null, 2) + '\n');
    } catch (error) {
      console.warn('Odds snapshot skipped: ' + error.message + '. Grading will still run.');
    }
  }
  return captured;
}

export async function runComparison({
  mode, output, inputs = [], fetchImpl = modelFetch, loadResults = loadModelScoreboardResults, clock = () => new Date(),
} = {}) {
  if (!['backtest', 'forward', 'settle'].includes(mode) || !output) {
    throw new Error('Usage: node scripts/compare-models.mjs backtest|forward|settle ledger.json [odds snapshots]');
  }
  const ledger = JSON.parse(await readFile(output, 'utf8').catch(error => error.code === 'ENOENT' ? '{"runs":[]}' : Promise.reject(error)));
  if (!Array.isArray(ledger.runs)) ledger.runs = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = modelFetch;
  try {
    if (mode !== 'settle') await captureSnapshots(ledger, { mode, inputs, fetchImpl, clock, output });
    const picks = ledger.runs.flatMap(run => run.picks);
    const pendingForward = ledger.runs.filter(run => run.mode === 'forward')
      .flatMap(run => run.picks.filter(pick => pick.decision === 'Bet' && !pick.result));
    const graded = await finish(picks, loadResults, clock);
    ledger.lastGradingRun = {
      at: clock().toISOString(),
      successful: graded,
      settled: pendingForward.filter(pick => pick.result).length,
    };
    if (graded) ledger.lastGradingAt = ledger.lastGradingRun.at;
    await writeFile(output, JSON.stringify(ledger, null, 2) + '\n');
  } finally {
    globalThis.fetch = previousFetch;
  }
  for (const kind of ['backtest', 'forward']) for (const model of ['Earlier Elo', 'Current Verdict']) {
    const runs = ledger.runs.filter(run => run.mode === kind);
    const picks = runs.flatMap(run => run.picks.filter(pick => pick.model === model));
    const bets = picks.filter(pick => pick.decision === 'Bet' || pick.decision === undefined);
    const settled = bets.filter(pick => pick.result);
    const pnl = settled.reduce((sum, pick) => sum + (pick.result === 'Won' ? americanToDecimal(pick.odds) - 1 : pick.result === 'Lost' ? -1 : 0), 0);
    console.log(JSON.stringify({ kind, model, quoted: new Set(picks.map(pick => [pick.sport, pick.startsAt, pick.home, pick.away].join('|'))).size, decisions: picks.length, bets: bets.length, wins: settled.filter(pick => pick.result === 'Won').length, losses: settled.filter(pick => pick.result === 'Lost').length, settled: settled.length, units: settled.length ? pnl : null, roi: settled.length ? pnl / settled.length : null }));
  }
  return ledger;
}

function isDirectRun() {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(entry).href;
}

if (isDirectRun()) {
  const [mode, output, ...inputs] = process.argv.slice(2);
  await runComparison({ mode, output, inputs });
}
