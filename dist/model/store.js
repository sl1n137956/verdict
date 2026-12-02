/** Shared model log. My Board storage is never read or written here. */

import { loadModelScoreboardResults, sameScheduledTeams } from '../matchup-context.js';
import { liveBestPrice, liveConsensus } from '../live-analysis.js';
import { quotesFromGame, evaluateSlate } from './pipeline.js';
import { pacificDayKey, units, dec, PROPS_PAUSE_AT, HARD_FLOOR } from './odds.js';
import { starsFromEdge } from './strength.js';
import { defaultLearnState, summarizeRows, mainRows, mainLineRows, onePerBet, calibrationBuckets, trackShouldSuspend, proofChecklist, propsRetune, learnBand, segmentDecision, shrunk } from './learn.js';
import { seedHistoryAsync } from './specialists.js';
import { answerModelQuestion } from './ask.js';
import { boardPickAtLock, cooled, applyLock, lockWindow, qualifiesGame, podUpdate, POD_PRIOR } from './locks.js';
import { decideProp } from './props.js';

export const MODEL_SPORTS = ['nba', 'wnba', 'ncaab', 'nfl', 'ncaaf', 'nhl', 'mlb', 'soccer'];
const STORAGE_KEY = 'verdict.verdict-model.v226';
const sessions = new WeakMap();

export const TEAM_MODELS = Object.fromEntries(MODEL_SPORTS.map(sport => [sport, {
  label: sport.toUpperCase() === 'NCAAB' ? 'NCAAB' : sport.toUpperCase() === 'NCAAF' ? 'NCAAF' : sport.toUpperCase(),
  testDays: sport === 'nfl' ? 56 : 21,
  fetchResults: now => loadModelScoreboardResults(sport, now),
}]));
TEAM_MODELS.nba.label = 'NBA';
TEAM_MODELS.nfl.label = 'NFL';
TEAM_MODELS.nhl.label = 'NHL';
TEAM_MODELS.mlb.label = 'MLB';
TEAM_MODELS.wnba.label = 'WNBA';
TEAM_MODELS.ncaab.label = 'College basketball';
TEAM_MODELS.ncaaf.label = 'College football';
TEAM_MODELS.soccer.label = 'Soccer';

function emptyTracks() {
  return {
    sharp: { name: 'Main Game Picks', suspended: false, w: 0, l: 0, u: 0, clvSum: 0, clvN: 0 },
    model: { name: 'Model-only games', suspended: false, w: 0, l: 0, u: 0, clvSum: 0, clvN: 0, prior: '9–10, −4.81u in v226' },
    coord: { name: 'Coordinator', suspended: true, why: 'Auto-suspended at −10u. A new version does not auto-unsuspend.', w: 0, l: 0, u: 0, clvSum: 0, clvN: 0, prior: '22–35, −14.77u' },
    ml: { name: 'Moneyline specialist', suspended: false, w: 0, l: 0, u: 0, clvSum: 0, clvN: 0 },
    spread: { name: 'Spread specialist', suspended: false, w: 0, l: 0, u: 0, clvSum: 0, clvN: 0, prior: '1–4, −3.09u' },
    total: { name: 'Totals specialist', suspended: true, why: 'Auto-suspended at −10u. A new version does not auto-unsuspend.', w: 0, l: 0, u: 0, clvSum: 0, clvN: 0, prior: '21–31, −11.68u' },
    props: { name: 'Props shadow', suspended: true, shadow: true, why: 'Paused since Nov 25, 2026, 4:00 PM PT. Tracking only.', w: 0, l: 0, u: 0, clvSum: 0, clvN: 0, prior: '193–139, +29.39u' },
  };
}

function fresh() {
  return {
    rows: [],
    shadow: [],
    learn: defaultLearnState(),
    tracks: emptyTracks(),
    coverage: {},
    pod: { history: {}, named: [] },
    propsPaused: true,
    pauseAt: PROPS_PAUSE_AT,
    artifacts: false,
  };
}

function load(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return fresh();
    const parsed = JSON.parse(raw);
    const base = fresh();
    return {
      ...base,
      ...parsed,
      learn: { ...base.learn, ...(parsed.learn || {}) },
      tracks: { ...base.tracks, ...(parsed.tracks || {}) },
      coverage: parsed.coverage || {},
      rows: Array.isArray(parsed.rows) ? parsed.rows : [],
      shadow: Array.isArray(parsed.shadow) ? parsed.shadow : [],
    };
  } catch {
    return fresh();
  }
}

function sessionFor(storage) {
  const store = storage || globalThis.localStorage;
  if (!store) return { state: fresh(), persist() {} };
  let bag = sessions.get(store);
  if (!bag) {
    bag = { state: load(store) };
    bag.persist = () => {
      try { store.setItem(STORAGE_KEY, JSON.stringify(bag.state)); } catch { /* keep this session */ }
    };
    sessions.set(store, bag);
  }
  return bag;
}

const HISTORY_FILES = { nba: 'hist_nba.json', nhl: 'hist_nhl.json', nfl: 'hist_nfl.json', ncaab: 'hist_ncaab.json' };
const fileCache = new Map();
let pauseCheck = () => false;

/** The page sets this so history parsing waits while someone is typing or scrolling. */
export function setModelPause(check) {
  pauseCheck = typeof check === 'function' ? check : () => false;
}

async function yieldMain() {
  do {
    await new Promise(resolve => setTimeout(resolve, pauseCheck() ? 140 : 0));
  } while (pauseCheck());
}

async function readModelFile(name) {
  const response = await fetch('/models/' + name, { credentials: 'omit' });
  if (!response.ok) throw new Error(name);
  await yieldMain();
  const text = await response.text();
  await yieldMain();
  return JSON.parse(text);
}

function cachedModelFile(name) {
  if (!fileCache.has(name)) {
    const pending = readModelFile(name).catch(error => {
      fileCache.delete(name);
      throw error;
    });
    fileCache.set(name, pending);
  }
  return fileCache.get(name);
}

/** Specialists load once. Each sport's history loads only when that sport is graded. paper_v1.json stays unread until something asks for it. */
export function filesForSports(sports) {
  const files = ['specialists_v1.json'];
  for (const sport of sports || []) {
    const name = HISTORY_FILES[sport];
    if (name && !files.includes(name)) files.push(name);
  }
  return files;
}

const historyCache = new Map();
async function historyFor(sport) {
  const name = HISTORY_FILES[sport];
  if (!name) return null;
  if (!historyCache.has(sport)) {
    historyCache.set(sport, cachedModelFile(name)
      .then(hist => seedHistoryAsync(sport, hist, yieldMain))
      .catch(error => {
        historyCache.delete(sport);
        throw error;
      }));
  }
  return historyCache.get(sport);
}

async function loadPack(sports) {
  const wanted = [...new Set((sports || []).filter(sport => HISTORY_FILES[sport]))];
  let specialists = null;
  try {
    specialists = await cachedModelFile('specialists_v1.json');
  } catch {
    return null;
  }
  await yieldMain();
  const states = {};
  for (const sport of wanted) {
    try {
      states[sport] = await historyFor(sport);
    } catch {
      states[sport] = null;
    }
    await yieldMain();
  }
  return {
    models: specialists.models,
    nfl: specialists.nfl_static,
    season: specialists.nfl_static?.season || 2026,
    states,
  };
}

function slateSignature(games) {
  let hash = 2166136261;
  for (const game of games || []) {
    hash = Math.imul(hash ^ String(game?.id || '').length, 16777619);
    for (const market of game?.markets || []) {
      for (const option of market.options || []) {
        const price = option.odds?.draftkings ?? option.odds?.dk;
        hash = Math.imul(hash ^ (Number(price) || 0), 16777619);
        hash = Math.imul(hash ^ (Number(option.line) || 0), 16777619);
      }
    }
  }
  return hash >>> 0;
}

function gradeRows(rows, results) {
  for (const row of rows) {
    if (row.b === 'props' || row.res === 'void') continue;
    const candidates = results.flatMap(result => {
      if (result.sport && result.sport !== row.sport) return [];
      const gap = Math.abs(Date.parse(result.startsAt) - row.t);
      if (!(gap <= 90 * 60_000)) return [];
      const same = (side, other) => sameScheduledTeams(result[side], row[other], row.sport);
      if (same('home', 'home') && same('away', 'away')) return [{ result, gap, reversed: false }];
      if (same('home', 'away') && same('away', 'home')) return [{ result, gap, reversed: true }];
      return [];
    }).sort((a, b) => a.gap - b.gap);
    const [match, other] = candidates;
    if (!match || other && other.gap - match.gap < 5 * 60_000) continue;
    const { result, reversed } = match;
    if (row.sport === 'soccer' && result.regulation === false) continue;
    const side = row.side ?? row.sd;
    const actualSide = reversed && ['home', 'away'].includes(side) ? (side === 'home' ? 'away' : 'home') : side;
    const { home, away } = result.scores ?? {};
    const scored = Number.isFinite(home) && Number.isFinite(away);
    let delta;
    if (row.mk === 'ml' && ['home', 'away', 'draw'].includes(side)) {
      if (result.winner) delta = Number(actualSide === result.winner) * 2 - 1;
      else if (scored && home === away) delta = row.sport === 'soccer' ? actualSide === 'draw' ? 1 : -1 : 0;
    } else if (scored && Number.isFinite(row.pt) && Number.isInteger(row.pt * 2)) {
      if (row.mk === 'total' && ['under', 'over'].includes(side)) {
        delta = (home + away - row.pt) * (side === 'over' ? 1 : -1);
      } else if (['sp', 'spread'].includes(row.mk) && ['home', 'away'].includes(side)) {
        delta = (home - away) * (actualSide === 'home' ? 1 : -1) + row.pt;
      }
    }
    if (!Number.isFinite(delta)) continue;
    row.res = delta > 0 ? 'win' : delta < 0 ? 'loss' : 'push';
    row.y = delta === 0 ? null : Number(delta > 0);
    row.g ||= Date.now();
    row.act = result.winner;
  }
}

function rollTracks(state) {
  const groups = {
    sharp: mainRows(state.rows).filter(row => boardPickAtLock(row) && !cooled(row) && row.b !== 'props'),
    model: state.rows.filter(row => row.ms === 'model'),
    coord: state.rows.filter(row => row.ms === 'coord'),
    props: mainLineRows(state.shadow),
  };
  for (const [key, list] of Object.entries(groups)) {
    const sum = summarizeRows(list);
    const track = state.tracks[key];
    track.w = sum.w;
    track.l = sum.l;
    track.u = Math.round(sum.u * 100) / 100;
    track.n = sum.n;
    const reason = trackShouldSuspend(track);
    if (reason && !track.ownerUnlock) {
      track.suspended = true;
      track.why = reason === 'units' ? 'Auto-suspended at −10u' : 'Auto-suspended after 4 losing weeks';
    }
    track.proof = proofChecklist(track);
  }
  for (const key of ['ml', 'spread', 'total']) {
    const list = state.rows.filter(row => row.ms === 'coord' && row.sp === key);
    const sum = summarizeRows(list);
    Object.assign(state.tracks[key], { w: sum.w, l: sum.l, u: Math.round(sum.u * 100) / 100, n: sum.n, proof: proofChecklist({ ...state.tracks[key], ...sum }) });
    const reason = trackShouldSuspend(state.tracks[key]);
    if (reason && !state.tracks[key].ownerUnlock) state.tracks[key].suspended = true;
  }
}

function runLearners(state, now) {
  const graded = mainLineRows(state.rows).filter(row => row.res === 'win' || row.res === 'loss');
  const days = new Set(graded.map(row => pacificDayKey(row.t))).size;
  const band = learnBand(graded.filter(row => row.v === 'good'), state.learn.band);
  if (band.adopted) {
    state.learn.log.unshift({ at: now, what: 'band', from: `${state.learn.band.lo}/${state.learn.band.hi}`, to: `${band.lo}/${band.hi}`, why: '60-day band improved' });
    state.learn.prev = { ...(state.learn.prev || {}), band: { ...state.learn.band } };
    state.learn.band = { lo: band.lo, hi: band.hi, at: now };
  }
  const props = propsRetune(mainLineRows(state.shadow).map(row => ({ ...row, s: 'sb', p: row.p, res: row.res, pr: row.pr, g: row.g, alt: row.alt, yes: row.yes })), state.learn.props.thr, {
    prevSignature: state.learn.props.sig, lastAt: state.learn.props.at, now,
  });
  if (!props.skipped && props.adopted) {
    state.learn.log.unshift({ at: now, what: 'props threshold', from: state.learn.props.thr, to: props.thr, why: 'Hold-out hit rate and ROI improved' });
    state.learn.props = { thr: props.thr, sig: props.signature, at: now };
  } else if (props.signature) state.learn.props.sig = props.signature;
  const seg = segmentDecision({
    good: { n: graded.filter(row => row.v === 'good').length, shr: shrunk(summarizeRows(graded.filter(row => row.v === 'good')).u, graded.length) },
    watch: { n: 0, roi: 0, shr: 0 },
  }, { activeDays: days });
  if (seg?.move === 'demote') state.learn.moves = { ...state.learn.moves };
  state.learn.log = state.learn.log.slice(0, 40);
}

function toRow(play, now) {
  return {
    b: 'games', s: 'sb', l: play.league, ev: play.ev, t: play.t, at: now,
    v: play.verdict, mk: play.mk, sd: play.side, side: play.side, pt: play.point,
    pr: play.price, p: play.est != null ? Math.round(play.est * 10000) / 10000 : null,
    nv: play.nv, mp: play.modelP ?? null, e: play.edgeSharp ?? play.modelEdge ?? play.edge,
    str: play.str, ms: play.ms || (play.verdict === 'good' ? 'sharp' : ''),
    sp: play.sp || '',
    home: play.home?.name, away: play.away?.name,
    reason: play.reason, stars: play.stars, playableText: play.playableText,
    fair: play.nv, sport: play.sport,
  };
}

const RESEARCH_MARKETS = { ml: 'moneyline', sp: 'spread', spread: 'spread', total: 'total', moneyline: 'moneyline' };
const LONGSHOT_ABOVE = 200;
const FALLBACK_NOTE = "This play didn't clear the model's strict top-tier bar, but right now it's the best available lock of the day based on the model.";

function researchRank(plays) {
  return [...plays].sort((a, b) =>
    Number(Boolean(a.cooled)) - Number(Boolean(b.cooled))
    || (b.stars || 0) - (a.stars || 0)
    || (b.expectedReturn ?? -Infinity) - (a.expectedReturn ?? -Infinity)
    || (b.probability || 0) - (a.probability || 0)
    || String(a.gameId).localeCompare(String(b.gameId))
    || String(a.side).localeCompare(String(b.side)));
}

function marketForPlay(game, play) {
  const type = RESEARCH_MARKETS[play.mk] || play.mk;
  const matching = market => (market.options || []).filter(option => option.id === play.side);
  const markets = (game?.markets || []).filter(market => market.type === type && matching(market).length);
  if (!markets.length) return null;
  const point = Number(play.point);
  const sameLine = option => Number.isFinite(point) && (Number(option.line) === point || Number(option.line) === -point);
  const market = Number.isFinite(point)
    ? markets.find(item => matching(item).some(sameLine)) || markets[0]
    : markets[0];
  const option = matching(market).find(sameLine) || matching(market)[0];
  return { market, option };
}

function postedBest(option, books, odds) {
  const list = Array.isArray(books) ? books : [];
  const dk = list.find(book => book?.id === 'draftkings' || /draft\s*kings/i.test(book?.name || ''));
  const fromOption = dk ? Number(option?.odds?.[dk.id]) : NaN;
  const price = Number.isFinite(Number(odds)) ? Number(odds) : fromOption;
  const decimal = dec(price);
  if (dk && Number.isFinite(decimal)) return { book: dk, odds: price, decimal };
  return liveBestPrice(option, list.filter(book => !book?.kind || book.kind === 'sportsbook'));
}

function edgeOf(play) {
  const edge = play?.edge ?? play?.expectedReturn ?? play?.modelEdge;
  return Number.isFinite(Number(edge)) ? Number(edge) : null;
}

function priceOf(play) {
  const odds = Number(play?.odds);
  return Number.isFinite(odds) ? odds : null;
}

function isLongshot(play) {
  const price = priceOf(play);
  return price != null && price > LONGSHOT_ABOVE;
}

function respectsFloor(play) {
  const price = priceOf(play);
  return price == null || price >= HARD_FLOOR;
}

function isDraftKingsBook(book) {
  return book?.id === 'draftkings' || book?.id === 'dk' || /draft\s*kings/i.test(book?.name || '');
}

function quoteForPlay(play, games, books, lean) {
  const game = (games || []).find(item => item && String(item.id) === String(play.gameId));
  const found = marketForPlay(game, play);
  if (!found) return null;
  const best = postedBest(found.option, books, play.odds);
  if (!best?.book?.id || !best.book.name || !Number.isFinite(best.decimal) || !isDraftKingsBook(best.book)) return null;
  const edge = edgeOf(play);
  return {
    game, market: found.market, option: found.option, best,
    modelProbability: play.probability,
    expectedReturn: play.expectedReturn,
    edge,
    stars: starsFromEdge(edge),
    reason: play.reason || '',
    playableText: play.playableText || '',
    ...(lean || {}),
  };
}

function quotesForPlays(plays, games, books, lean) {
  return plays.map(play => quoteForPlay(play, games, books, lean)).filter(Boolean);
}

function lockRank(plays) {
  const probability = play => Number.isFinite(play.probability) ? play.probability : -Infinity;
  return [...plays].sort((a, b) =>
    probability(b) - probability(a)
    || (edgeOf(b) ?? -Infinity) - (edgeOf(a) ?? -Infinity)
    || String(a.gameId).localeCompare(String(b.gameId))
    || String(a.side).localeCompare(String(b.side)));
}

/** Prefer a high-probability DraftKings price at or above −250. Never promote a longshot flyer when a shorter price exists. */
function fallbackLocks(plays) {
  let pool = plays.filter(play => priceOf(play) != null);
  if (!pool.length) pool = plays;
  const priced = pool.filter(play => !isLongshot(play));
  if (!priced.length) return [];
  const floored = priced.filter(respectsFloor);
  return lockRank(floored.length ? floored : priced);
}

/** Rank today's slate for Verdict. Qualified bets stay bets. A thin slate still returns one full pick card. */
export function chooseResearchCard(evaluations, games, books) {
  const slateIds = new Set((games || []).filter(game => game && !game.inPlay).map(game => String(game.id)));
  const onSlate = (evaluations || []).filter(play => slateIds.has(String(play.gameId)));
  const isBet = play => play.verdict === 'good' || play.verdict === 'qualified';
  const bets = researchRank(onSlate.filter(isBet));
  const betQuotes = quotesForPlays(bets, games, books);
  if (betQuotes.length) {
    return { related: betQuotes, lean: false, badge: '', note: '', probability: betQuotes[0].modelProbability, reason: betQuotes[0].reason, playableText: betQuotes[0].playableText, stars: betQuotes[0].stars };
  }
  for (const play of fallbackLocks(onSlate.filter(play => !isBet(play)))) {
    const related = quotesForPlays([play], games, books, { slateBadge: 'Best available lock', slateNote: FALLBACK_NOTE });
    if (!related.length) continue;
    return {
      related, lean: true, badge: 'Best available lock', note: FALLBACK_NOTE,
      probability: related[0].modelProbability, reason: related[0].reason, playableText: related[0].playableText, stars: related[0].stars,
    };
  }
  return { related: [], lean: false, badge: '', note: '', probability: null, reason: '', playableText: '', stars: null };
}

function cardFromQuotes(quotes, lean) {
  const top = quotes[0];
  if (!top) return null;
  return {
    related: [top],
    lean,
    badge: lean ? 'Best available lock' : '',
    note: lean ? FALLBACK_NOTE : '',
    probability: top.modelProbability,
    reason: top.reason,
    playableText: top.playableText,
    stars: top.stars,
  };
}

/** One DraftKings card for a named game. A side that misses the strict Bet bar stays a lean. */
export function chooseTeamCard(evaluations, games, books, request = {}) {
  const slateIds = new Set((games || []).filter(game => game && !game.inPlay).map(game => String(game.id)));
  const onSlate = (evaluations || []).filter(play => slateIds.has(String(play.gameId)));
  const marketOf = play => RESEARCH_MARKETS[play.mk] || play.mk;
  let pool = onSlate;
  if (request.market) {
    const matched = pool.filter(play => marketOf(play) === request.market);
    if (matched.length) pool = matched;
  }
  if (request.side) {
    const matched = pool.filter(play => play.side === request.side);
    if (matched.length) pool = matched;
  }
  if (request.line != null && Number.isFinite(Number(request.line))) {
    const line = Number(request.line);
    const matched = pool.filter(play => {
      const point = Number(play.point);
      return point === line || (request.market === 'spread' && point === -line);
    });
    if (matched.length) pool = matched;
  }
  const isBet = play => play.verdict === 'good' || play.verdict === 'qualified';
  const bet = cardFromQuotes(quotesForPlays(researchRank(pool.filter(isBet)), games, books), false);
  if (bet) return bet;
  for (const play of fallbackLocks(pool.filter(play => !isBet(play)))) {
    const quote = quotesForPlays([play], games, books, { slateBadge: 'Best available lock', slateNote: FALLBACK_NOTE });
    const card = cardFromQuotes(quote, true);
    if (card) return card;
  }
  if (pool !== onSlate) return chooseTeamCard(evaluations, games, books, {});
  return { related: [], lean: false, badge: '', note: '', probability: null, reason: '', playableText: '', stars: null };
}

function requestedSideQuote(game, books, { market, side, line } = {}) {
  if (!game || !market) return null;
  const markets = (game.markets || []).filter(item => item.type === market);
  if (!markets.length) return null;
  const numericLine = Number(line);
  const exact = Number.isFinite(numericLine)
    ? markets.find(item => (item.options || []).some(option => (!side || option.id === side)
      && (Number(option.line) === numericLine || (market === 'spread' && Number(option.line) === -numericLine))))
    : null;
  const selectedMarket = exact || markets[0];
  const option = (selectedMarket.options || []).find(item => item.id === side) || selectedMarket.options?.[0];
  if (!option) return null;
  const best = postedBest(option, books, Number(option.odds?.draftkings));
  if (!best || !isDraftKingsBook(best.book)) return null;
  const comparable = (books || []).filter(book => selectedMarket.options.every(item => Number.isFinite(Number(item.odds?.[book.id]))));
  const probability = liveConsensus(selectedMarket, option.id, comparable.length ? comparable : [best.book], game);
  const edge = Number.isFinite(probability) && Number.isFinite(best.decimal) ? probability - (1 / best.decimal) : null;
  const stars = starsFromEdge(edge);
  return {
    related: [{
      game, market: selectedMarket, option, best,
      modelProbability: Number.isFinite(probability) ? probability : null,
      expectedReturn: edge,
      edge, stars,
      reason: 'Requested DraftKings side',
      playableText: '',
    }],
    lean: true,
    badge: 'Best available lock',
    note: FALLBACK_NOTE,
    probability: Number.isFinite(probability) ? probability : null,
    reason: 'Requested DraftKings side',
    playableText: '',
    stars,
  };
}

function toEvaluation(row) {
  const result = row.res === 'win' ? 'Won' : row.res === 'loss' ? 'Lost' : row.res === 'push' ? 'Push' : row.res === 'void' ? 'Void' : '';
  return {
    id: `g|${row.ev}|${row.mk}|${row.sd}`,
    sport: row.sport, gameId: String(row.ev), side: row.sd,
    home: row.home, away: row.away,
    selection: `${row.sd === 'home' ? row.home : row.sd === 'away' ? row.away : row.sd === 'over' ? 'Over' : row.sd === 'under' ? 'Under' : row.sd} · ${row.mk === 'ml' ? 'moneyline' : row.mk}`,
    startsAt: new Date(row.t || Date.now()).toISOString(),
    odds: row.lpr ?? row.pr, book: 'DraftKings',
    probability: row.p, expectedReturn: row.e, verdict: row.v, reason: row.reason || '',
    recordedAt: new Date(row.at || Date.now()).toISOString(),
    result, mk: row.mk, point: row.pt ?? null, fair: row.nv, edge: row.e, stars: row.stars,
    playableText: row.playableText, ms: row.ms, cooled: cooled(row),
    lock: row.lkd ? { price: row.lpr ?? row.pr, call: row.sv, mins: row.lmn } : null,
    day: pacificDayKey(row.t || row.at),
    label: `${row.away} at ${row.home} · ${row.mk} ${row.sd}`,
  };
}

export function createModelLearning({ sport = 'nba', fetchResults = TEAM_MODELS[sport]?.fetchResults, clock = Date.now, storage } = {}) {
  const config = TEAM_MODELS[sport] || { label: sport, testDays: 21 };
  const bag = sessionFor(storage);
  let results = [];
  let error = '';
  let pending = false;
  let lastLoaded = 0;

  function rowsForSport(state) {
    if (sport === 'props') return [];
    if (!sport || sport === 'all') return state.rows;
    return state.rows.filter(row => row.sport === sport);
  }

  function coverageView(state) {
    const days = {};
    for (const [key, value] of Object.entries(state.coverage || {})) {
      const [day, keySport] = String(key).split('|');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      if (sport && sport !== 'all' && keySport && keySport !== sport) continue;
      days[day] = value;
    }
    return days;
  }

  function learningView(state) {
    const rows = rowsForSport(state);
    const shadow = mainLineRows(!sport || sport === 'all' || sport === 'props'
      ? state.shadow
      : state.shadow.filter(row => row.sport === sport || row.l === sport));
    const groups = {
      sharp: mainRows(rows).filter(row => boardPickAtLock(row) && !cooled(row) && row.b !== 'props'),
      model: rows.filter(row => row.ms === 'model'),
      coord: rows.filter(row => row.ms === 'coord'),
      props: shadow,
      ml: rows.filter(row => row.ms === 'coord' && row.sp === 'ml'),
      spread: rows.filter(row => row.ms === 'coord' && row.sp === 'spread'),
      total: rows.filter(row => row.ms === 'coord' && row.sp === 'total'),
    };
    const tracks = {};
    for (const [key, track] of Object.entries(state.tracks)) {
      const sum = summarizeRows(groups[key] || []);
      tracks[key] = { ...track, w: sum.w, l: sum.l, u: Math.round(sum.u * 100) / 100, n: sum.n };
    }
    return {
      tracks,
      calibration: calibrationBuckets(rows.filter(row => row.y === 0 || row.y === 1).map(row => ({ p: row.p, y: row.y }))),
      params: state.learn,
      log: state.learn.log,
      band: state.learn.band,
      propsPaused: state.propsPaused,
      pauseAt: state.pauseAt,
      artifacts: state.artifacts,
      main: summarizeRows(mainRows(rows).filter(row => boardPickAtLock(row) && !cooled(row))),
      shadow: summarizeRows(shadow),
      pod: state.pod.named,
    };
  }

  function snapshot() {
    const state = bag.state;
    const sportRows = onePerBet(mainLineRows(rowsForSport(state)));
    const visibleShadow = mainLineRows(state.shadow);
    const visible = sport === 'props' ? visibleShadow : sportRows;
    const evaluations = (sport === 'props' ? visibleShadow.map(row => ({
      ...toEvaluation({ ...row, home: row.pn, away: row.k, sd: row.sd, mk: row.k, sport: row.l, v: 'watch', reason: 'Props paused — tracking in shadow' }),
      verdict: 'watch', selection: `${row.pn || 'Player'} ${row.k} ${row.sd} ${row.pt}`,
    })) : visible.map(toEvaluation));
    const graded = evaluations.filter(play => play.result === 'Won' || play.result === 'Lost');
    const won = graded.filter(play => play.result === 'Won').length;
    const profit = graded.reduce((sum, play) => sum + (play.result === 'Won' ? units('win', play.odds) : 0), 0);
    return {
      evaluated: { trained: results.length, backtest: [] },
      picks: evaluations.filter(play => play.verdict === 'good'),
      evaluations, won, graded: graded.length, units: profit - (graded.length - won),
      profit, loss: graded.length - won, lastLoaded, error, pending,
      coverage: coverageView(state),
      learning: learningView(state),
    };
  }

  async function refresh(force = false) {
    if (!fetchResults) return null;
    if (pending || !force && lastLoaded && clock() - lastLoaded < 90_000) return null;
    pending = true;
    try {
      results = await fetchResults(clock());
      gradeRows(bag.state.rows, results);
      rollTracks(bag.state);
      lastLoaded = clock();
      error = '';
      bag.persist();
      return { trained: results.length, backtest: [] };
    } catch {
      error = 'ESPN results are temporarily unavailable. Refresh to try again.';
      return null;
    } finally {
      pending = false;
    }
  }

  let recordQueue = Promise.resolve();
  async function recordSlate(input, force = false) {
    const run = recordQueue.then(() => recordSlateNow(input, force));
    recordQueue = run.then(() => {}, () => {});
    return run;
  }

  async function recordSlateNow({ games, books } = {}, force = false) {
    if (!Array.isArray(games) || !Array.isArray(books)) return snapshot();
    if (sport === 'mma' || sport === 'tennis') return snapshot();
    await refresh(force);
    const signature = slateSignature(games);
    bag.signatures ??= {};
    if (!force && bag.signatures[sport] === signature && bag.state.artifacts === true) return snapshot();
    const pack = await loadPack([sport]).catch(() => null);
    if (pack) {
      bag.state.pack = pack;
      bag.state.artifacts = true;
    } else if (bag.state.artifacts !== true) bag.state.artifacts = 'missing';
    const now = clock();
    const adapted = games.filter(game => game && !game.inPlay).map(game => ({
      ...game,
      quotes: quotesFromGame(game, books),
      started: game.inPlay || Date.parse(game.startsAt) <= now,
      league: game.league || game.sport,
    }));
    let plays = [];
    try {
      plays = evaluateSlate(adapted, {
        now,
        learn: bag.state.learn,
        specialists: pack,
        suspended: {
          coord: bag.state.tracks.coord.suspended,
          total: bag.state.tracks.total.suspended,
          spread: bag.state.tracks.spread.suspended,
          ml: bag.state.tracks.ml.suspended,
        },
      });
    } catch (cause) {
      error = 'The model could not read this board.';
      console.warn('Verdict model', cause);
      return snapshot();
    }
    const incoming = plays.map(play => toRow(play, now));
    const minsOf = play => (play.t - now) / 60000;
    for (const row of incoming) {
      const mins = (row.t - now) / 60000;
      if (lockWindow(mins) && row.pr != null) Object.assign(row, applyLock(row, { mins, price: row.pr, call: row.v, at: now }));
    }
    bag.state.rows = onePerBet([...bag.state.rows, ...incoming]);
    const samples = plays.filter(play => qualifiesGame(play, bag.state.learn.pod || POD_PRIOR)).map(play => ({
      id: `g|${play.ev}|${play.mk}|${play.side}`,
      ok: true,
      mins: minsOf(play),
      score: (play.est || 0) + (play.edgeSharp || 0),
      board: 'G',
    }));
    const pod = podUpdate(bag.state.pod.history, samples, { now, cap: bag.state.learn.pod?.capG || 4, bar: (bag.state.learn.pod || POD_PRIOR).G.p });
    bag.state.pod = { history: pod.history, named: [...pod.named] };
    for (const row of bag.state.rows) if (pod.named.has(`g|${row.ev}|${row.mk}|${row.sd}`)) row.pod = 1;
    const day = pacificDayKey(now);
    bag.state.coverage[`${day}|${sport}`] = new Date(now).toISOString();
    gradeRows(bag.state.rows, results);
    runLearners(bag.state, now);
    rollTracks(bag.state);
    if (pack) bag.signatures[sport] = signature;
    bag.persist();
    return snapshot();
  }

  async function dailyPlay({ games, books }) {
    const snap = await recordSlate({ games, books });
    const choice = chooseResearchCard(snap.evaluations, games, books);
    if (!choice.related.length) {
      return {
        title: 'Slate prices unavailable',
        summary: `${config.label} could not match a ranked side to a posted price on this slate.`,
        related: [],
      };
    }
    const best = choice.related[0].best;
    const breakEven = Number.isFinite(best?.decimal) ? 1 / best.decimal : null;
    const estimate = Number.isFinite(choice.probability) && Number.isFinite(breakEven)
      ? `Model win estimate ${(choice.probability * 100).toFixed(1)}%. Break-even at the recorded price is ${(breakEven * 100).toFixed(1)}%.`
      : '';
    return {
      title: choice.lean ? 'Best available lock' : 'Model play of the day',
      summary: choice.lean
        ? choice.note
        : `${config.label} rates this the strongest DraftKings price versus the no-vig fair line.`,
      modelLabel: `${config.label} games model`,
      modelProbability: choice.probability,
      lean: choice.lean,
      badge: choice.badge,
      note: choice.note,
      stars: choice.stars,
      related: choice.related,
      points: [choice.playableText, choice.reason, estimate].filter(Boolean),
    };
  }

  async function teamPlay({ games, boardGames, books, market, side, line }) {
    const slate = Array.isArray(boardGames) && boardGames.length ? boardGames : games;
    const snap = await recordSlate({ games: slate, books });
    const ranked = chooseTeamCard(snap.evaluations, games, books, { market, side, line });
    const requested = requestedSideQuote(games?.[0], books, { market, side, line });
    const rankedSide = ranked.related[0];
    const sameSide = rankedSide && (!market || rankedSide.market?.type === market) && (!side || rankedSide.option?.id === side);
    const choice = requested && !sameSide ? requested : ranked;
    if (!choice.related.length) {
      return {
        title: 'Slate prices unavailable',
        summary: `${config.label} has no DraftKings price for that matchup on the current slate.`,
        related: [],
        teamPick: true,
      };
    }
    const best = choice.related[0].best;
    const breakEven = Number.isFinite(best?.decimal) ? 1 / best.decimal : null;
    const estimate = Number.isFinite(choice.probability) && Number.isFinite(breakEven)
      ? `Model win estimate ${(choice.probability * 100).toFixed(1)}%. Break-even at the recorded price is ${(breakEven * 100).toFixed(1)}%.`
      : '';
    return {
      title: choice.lean ? 'Best available lock' : 'Verdict pick',
      summary: choice.lean ? choice.note : `${config.label} rates this DraftKings price against the no-vig fair line.`,
      modelLabel: `${config.label} games model`,
      modelProbability: choice.probability,
      lean: choice.lean,
      badge: choice.badge,
      note: choice.note,
      stars: choice.stars,
      teamPick: true,
      related: choice.related,
      points: [choice.playableText, choice.reason, estimate].filter(Boolean),
    };
  }

  async function ask(question, { games, books } = {}) {
    const suspended = {
      coord: bag.state.tracks.coord.suspended,
      total: bag.state.tracks.total.suspended,
      spread: bag.state.tracks.spread.suspended,
      ml: bag.state.tracks.ml.suspended,
    };
    return answerModelQuestion(question, {
      games, books, learn: bag.state.learn, suspended, loadPack,
    });
  }

  function rollback() {
    const prev = bag.state.learn.prev;
    if (!prev) return snapshot();
    bag.state.learn = { ...bag.state.learn, ...prev, prev: null };
    bag.state.learn.log.unshift({ at: clock(), what: 'rollback', from: '', to: 'previous', why: 'Restored the prior parameters' });
    bag.persist();
    return snapshot();
  }

  function unlock(track) {
    const row = bag.state.tracks[track];
    if (!row?.proof?.ready) return snapshot();
    row.ownerUnlock = true;
    row.suspended = false;
    row.why = 'Owner unlocked after the 300-bet checklist';
    bag.persist();
    return snapshot();
  }

  return { refresh, dailyPlay, teamPlay, recordSlate, snapshot, rollback, unlock, ask, sport };
}

export function shadowProp(input, now = Date.now()) {
  return decideProp(input, { paused: true, now });
}

export { units };
