import { matchesTeamSearch, updateQuoteMoves, pricesMoved } from './odds-board-tools.js';
import { loadOddsPreferences, saveOddsPreferences, orderPinnedSports } from './odds-preferences.js';
import { slateDecisions } from './model-board-plays.js';
import { readComparison, comparisonRows, comparisonCsv, renderComparison, renderStarPerformance } from './model-comparison.js';
import { comparePrice, matchupFollowUp, previousMatchup } from './price-check.js';
import { compareBooksAnswer, parseChipQuestion, sideThreshold } from './follow-ups.js';
import {
  buildConversationalReply, parseReplyFollowUp, renderConversationalReply, renderReplyPills, renderStatusBubble, replySuggestions,
} from './chat-reply.js';
import { gamesForQuestion, resolveQuestionDay } from './local-day.js';
import { quoteAgeForGame, quoteAgeHtml } from './quote-age.js';
import { formatOdds } from './engine.js';
import { LIVE_SPORTS as SPORTS, loadLiveOdds } from './live-odds.js';
import { liveBestPrice, liveConsensus, liveBookRequest, matchupWinSignal } from './live-analysis.js';
import { analyzeResearch, answerWithoutOdds, researchScope } from './research.js';
import { answerForecast, isForecastQuestion } from './research-forecast.js';
import { interpretResearch } from './research-language.js';
import { sameSlateTeam } from './espn-board.js';
import { matchupContextKey, matchupEntries, renderBoardMatchupCard, renderMatchupCards, setPickExpanded } from './matchup-cards.js';
import { loadMatchupSchedule, sameScheduledMatchup, sameScheduledTeams } from './matchup-context.js';
import { filterSlateGames, mergeSlateGames } from './odds-slate.js';
import { createModelLearning, MODEL_SPORTS, TEAM_MODELS, setModelPause } from './model-learning.js';
import { parseAsk } from './model/ask.js';
import { renderLearningPanels } from './model/view.js';
import { pacificDayKey } from './model/odds.js';
import { evaluatePlayerProp, PROP_STATS, savedPropPicks, summarizeUnits } from './prop-model.js';
import {
  PROP_BOARD_SPORTS, fetchPlayerGameLog, fetchPlayerProps, gamesFromPropBoard, groupPlayerProps, parsePropLog,
  playerResearchNotes, propPickList, ratePropPick, researchPropSports, toPropEntry,
} from './player-props.js';
import {
  createModelCalendar, dayTitle, missedDays, renderLedgerCalendar,
  renderModelCalendar, setModelCalendar, shiftMonth, summarizeModelPlays, summaryLabel,
  mergeModelPlays, ledgerDayKey, dayDrillDown, decisionOf,
} from './model-calendar.js';

const iconPaths = {
  odds: '<path d="M4 19V5m0 14h16M8 15l4-5 4 2 4-6"/><path d="M17 6h3v3"/>',
  chat: '<path d="M20 11a7 7 0 0 1-7 7H7l-4 3V11a7 7 0 0 1 7-7h3a7 7 0 0 1 7 7Z"/><path d="M8 9h7m-7 4h5"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  refresh: '<path d="M20 4v5h-5m5 0a8 8 0 1 0 .2 5"/>',
  star: '<path d="M12 2 9.5 9.5 2 12l7.5 2.5L12 22l2.5-7.5L22 12l-7.5-2.5L12 2Z"/>',
  ticket: '<path d="M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4V6Z"/><path d="M15 6v3m0 3v1m0 3v2"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  photo: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9" r="1"/><path d="m5 17 5-5 3 3 3-4 4 5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  basketball: '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12M18 6 6 18m-2-3a8 8 0 0 0 11-11m5 5A8 8 0 0 0 9 20"/>',
  ball: '<circle cx="12" cy="12" r="9"/><path d="m9 11 3-2 3 2-1 4h-4l-1-4Zm3-2V3m3 8 5-3m-6 7 3 4m-7-4-3 4m2-8L4 8"/>',
  football: '<path d="M4 20c9 2 18-7 16-16C11 2 2 11 4 20Zm5-5 6-6m-5 0 5 5m-7-2 4 4m1-10 4 4"/>',
  baseball: '<circle cx="12" cy="12" r="9"/><path d="M6 6c3 3 3 9 0 12m12-12c-3 3-3 9 0 12"/>',
  hockey: '<path d="m18 3-6 14H4v4h8c2 0 3-1 4-3l5-14M4 13h3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};
const icon = (key) => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${iconPaths[key] ?? iconPaths.ball}</svg>`;
const sportsIcons = { all: 'layers', nba: 'basketball', nfl: 'football', mlb: 'baseball', nhl: 'hockey', soccer: 'ball', ncaaf: 'football', ncaab: 'basketball', wnba: 'basketball', mma: 'star', tennis: 'ball' };
const navigation = [
  ['odds', 'Odds board', 'odds'], ['research', 'Verdict', 'chat'],
  ['models', 'Model Learning', 'layers'],
];
const pageLabels = Object.fromEntries(navigation.map(([id, name]) => [id, name]));
const allSports = SPORTS.map(({ id }) => id);
const oddsPreferences = loadOddsPreferences(allSports);
const state = {
  ...oddsPreferences, page: 'odds', sport: oddsPreferences.oddsSport === 'all' ? 'nba' : oddsPreferences.oddsSport, matchup: null,
  chat: [], draft: '', nextMessageId: 0, board: new Map(), errors: new Map(), loading: new Map(), lastRequested: new Map(),
  slateRequest: null, oddsQuery: '', oddsSort: 'start', oddsMoves: new Map(), oddsView: 'games',
  propStat: 'all', propSort: 'strength', propQuery: '', propBoard: 'picks', propBoards: new Map(), propErrors: new Map(),
  propLoading: new Map(), propRequested: new Map(), propOpen: new Set(), propResearch: new Map(), propLogs: new Map(),
  propSheet: null,
  schedules: new Map(), scheduleRequested: new Map(), scheduleLoading: new Set(),
  directPredictions: null, targetedPredictions: new Map(), predictionRequest: null, predictionRequestedAt: 0, researchRequest: null,
  matchupContexts: new Map(), winnerLookups: new Map(),
};
const dateLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const timeLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
const slateDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const REFRESH_MS = 90_000;
const IN_PLAY_REFRESH_MS = 30_000;
const $app = document.querySelector('#app');
const $dialog = document.querySelector('#dialog');
const $toast = document.querySelector('#toast');
const teamModels = Object.fromEntries(MODEL_SPORTS.map(sport => [sport, createModelLearning({ sport })]));
teamModels.all = createModelLearning({ sport: 'all', fetchResults: null });
let selectedModel = 'nba';
let modelWork = 0;
let lastInteraction = 0;
const modelCalendar = createModelCalendar();
const ledgerView = {
  model: { month: '', filter: 'good', track: 'all' },
  open: null,
};
let propStudy = { pending: false, data: null, error: '' };
let propInput = { player: '3975', stat: 'points', line: '24.5', odds: '' };
let winnerObserver;
let winnerLookupCount = 0;
let toastTimeout;

function e(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}
function asPercent(value, digits = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value) : '—';
}
function notify(message) {
  clearTimeout(toastTimeout);
  $toast.textContent = message;
  toastTimeout = setTimeout(() => { $toast.textContent = ''; }, 3000);
}

function navButtons() {
  return navigation.map(([id, name, key]) => `<button class="nav-button" aria-label="${name}" ${state.page === id ? 'aria-current="page"' : ''} data-page="${id}">${icon(key)}<span>${name}</span></button>`).join('');
}

function choosePage(page, options = {}) {
  if (!Object.hasOwn(pageLabels, page)) return;
  state.page = page;
  if (location.hash !== `#${page}`) history.pushState(null, '', `#${page}`);
  render();
  if (options.focus) $app.querySelector('#main')?.focus();
  if (page === 'research') {
    scrollChat();
    void refreshResearchSources();
  }
  if (page === 'odds') {
    refreshOddsPage();
    if (state.oddsView === 'props') refreshPropsPage();
  }
  if (page === 'models') refreshModelPage();
  window.scrollTo(0, 0);
}

function boardData() {
  return state.board.get(state.sport);
}
const slateSports = () => state.oddsSport === 'all' ? allSports : [state.oddsSport];

function slateFixtures(sports = slateSports()) {
  return mergeSlateGames(sports.flatMap(sport => state.board.get(sport)?.games ?? []),
    sports.flatMap(sport => state.schedules.get(sport)?.games ?? []));
}

function noteInteraction() {
  lastInteraction = Date.now();
}

function interactionBusy() {
  return Date.now() - lastInteraction < 220;
}

function refreshView(sport) {
  const focus = document.activeElement;
  if (state.page === 'research') {
    const note = $app.querySelector('.chat-note');
    const refresh = $app.querySelector('.chat-refresh');
    if (note) note.textContent = chatNote();
    if (refresh) refresh.disabled = Boolean(state.researchRequest);
    return;
  }
  if (state.page === 'odds') rankedSlate = null;
  if (focus?.id === 'odds-team-search' && state.page === 'odds') {
    clearTimeout(refreshOddsMatches.timer);
    const status = $app.querySelector('.feed-status');
    if (status) status.outerHTML = feedStatus(slateSports());
    refreshOddsMatches.timer = setTimeout(refreshOddsMatches, 95);
    return;
  }
  if (focus && $app.contains(focus) && focus.matches('input, textarea, select')) return;
  if (state.page === 'odds' && Date.now() - lastInteraction < 160) {
    clearTimeout(refreshView.timer);
    refreshView.timer = setTimeout(() => refreshView(sport), 180);
    return;
  }
  if ($dialog.open) {
    if (state.matchup && (!sport || state.matchup.game.sport === sport)) renderMatchupDialog();
    return;
  }
  const control = focus && $app.contains(focus) && focus.dataset
    ? Object.entries(focus.dataset).find(([key]) => ['sport', 'game', 'hours', 'price', 'action'].includes(key))
    : null;
  render();
  if (control) {
    const [key, value] = control;
    $app.querySelector(`[data-${key}="${CSS.escape(value)}"]`)?.focus({ preventScroll: true });
  }
}

async function refreshOdds(sport = state.sport) {
  if (state.loading.has(sport)) return state.loading.get(sport);
  state.lastRequested.set(sport, Date.now());
  const work = (async () => {
    try {
      const result = await loadLiveOdds({ sport });
      updateQuoteMoves(state.board.get(sport), result, state.oddsMoves);
      state.board.set(sport, result);
      state.errors.delete(sport);
      if (teamModels[sport]) scheduleModelRecord(sport, result.games, result.books);
    } catch {
      state.errors.set(sport, 'The odds feed is temporarily unavailable.');
    }
  })();
  state.loading.set(sport, work);
  if (sport === state.sport && state.page !== 'odds') refreshView();
  await work;
  state.loading.delete(sport);
  if (sport === state.sport && state.page !== 'odds') refreshView();
  if (state.page === 'odds' && slateSports().includes(sport)) refreshView(sport);
}

const modelQueue = [];
let modelPump = null;

function scheduleModelRecord(sport, games, books) {
  if (!teamModels[sport] || sport === 'all' || sport === 'props') return;
  const existing = modelQueue.find(job => job.sport === sport);
  if (existing) {
    existing.games = games;
    existing.books = books;
  } else modelQueue.push({ sport, games, books });
  if (modelPump) return;
  const start = () => { modelPump = pumpModelQueue(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(start));
  else setTimeout(start, 48);
}

async function pumpModelQueue() {
  while (modelQueue.length) {
    if (interactionBusy()) {
      await new Promise(resolve => setTimeout(resolve, 220));
      continue;
    }
    const job = modelQueue.shift();
    await teamModels[job.sport].recordSlate({ games: job.games, books: job.books }).catch(error => {
      console.warn('Verdict model', error);
    });
    if (state.page === 'models' && (selectedModel === job.sport || selectedModel === 'all')) syncLedger('model');
    if (state.page === 'odds' && slateSports().includes(job.sport)) refreshView(job.sport);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  modelPump = null;
  if (state.page === 'odds' && state.playsOnly) refreshView();
  if (modelQueue.length) modelPump = pumpModelQueue();
}

function feedStatus(sports) {
  const latest = sports.reduce((time, sport) => {
    const fetched = Date.parse(state.board.get(sport)?.fetchedAt);
    return Number.isFinite(fetched) ? Math.max(time, fetched) : time;
  }, -Infinity);
  const valid = Number.isFinite(latest);
  const delayed = valid && Date.now() - latest > 5 * 60_000;
  const failed = new Set(sports.filter(sport => state.errors.has(sport)));
  const pending = oddsRefreshPending();
  let label = valid ? delayed ? 'Odds delayed' : 'Odds feeds' : pending ? 'Loading odds' : 'Odds unavailable';
  if (failed.size === sports.length && failed.size) label = valid ? 'Showing saved odds' : 'Odds unavailable';
  else if (failed.size) label = 'Some odds feeds unavailable';

  const unavailable = SPORTS.filter(sport => failed.has(sport.id)).map(sport => sport.label).join(', ');
  const update = valid ? `${dateLabel.format(latest)}, ${timeLabel.format(latest)} ET` : '';
  return `<div class="feed-status"><span class="status ${valid && !delayed && !failed.size ? 'is-live' : ''}">${label}</span>
    ${update ? `<time datetime="${new Date(latest).toISOString()}">Latest board fetch ${e(update)}</time>` : ''}
    ${unavailable ? `<span>Couldn’t refresh ${e(unavailable)}</span>` : ''}
    <button class="button subtle compact" data-action="about">Sources</button></div>`;
}

function oddsRefreshPending() {
  return Boolean(state.slateRequest || state.predictionRequest)
    || slateSports().some(sport => state.loading.has(sport) || state.scheduleLoading.has(sport));
}

function sportFilters(sportsbook = false) {
  const selected = sportsbook ? state.oddsSport : state.sport;
  const sports = sportsbook ? [{ id: 'all', label: 'All sports' }, ...orderPinnedSports(SPORTS, state.pins)] : SPORTS;
  return `<div class="chips sport-filters" aria-label="Filter by sport">${sports.map(({ id, label }) => {
    const pinned = sportsbook && state.pins.includes(id);
    return `<button type="button" class="chip ${selected === id ? 'active' : ''}" aria-pressed="${selected === id}" data-sport="${e(id)}">${icon(sportsIcons[id])}${e(label)}${pinned ? '<span class="sport-pin-mark" aria-hidden="true">★</span><span class="chat-sr-only">, pinned</span>' : ''}</button>`;
  }).join('')}</div>`;
}

function pinSportsMenu() {
  const wasOpen = $app.querySelector('.odds-pins')?.open;
  return `<details class="odds-pins"${wasOpen ? ' open' : ''}>
    <summary class="chip">${icon('star')} Pin sports</summary>
    <div class="odds-pin-options">${SPORTS.map(({id,label}) =>
      `<label><input type="checkbox" data-sport-pin="${e(id)}"${state.pins.includes(id) ? ' checked' : ''}> ${e(label)}</label>`).join('')}</div>
  </details>`;
}

function matchLabel(game) {
  return `${game.away.code} vs ${game.home.code}`;
}

const slateGameKey = game => `${game.sport}/${game.id}`;

function teamMark(team) {
  let logo = '';
  if (team.logo) {
    try {
      const url = new URL(team.logo);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port
        && ['a.espncdn.com', 'a1.espncdn.com', 'secure.espncdn.com'].includes(url.hostname)) logo = url.href;
    } catch {
      // Keep the initials when a source has no usable logo.
    }
  }
  return `<span class="odds-team-mark">${logo ? `<img src="${e(logo)}" alt="" width="28" height="28" loading="lazy" referrerpolicy="no-referrer">` : e(team.code)}</span>`;
}

function oddsGameCard(game, play) {
  const books = state.board.get(game.sport)?.books ?? [];
  const lookup = state.winnerLookups.get(slateGameKey(game));
  const fresh = lookup?.expires > Date.now();
  const signal = matchupWinSignal(game, books, { context: fresh ? lookup.context : null });
  const partsFor = side => {
    const book = signal.prices[side];
    if (!book) return [];
    return [{ text: formatOdds(book.odds), label: `${book.book} ${formatOdds(book.odds)}` }];
  };
  const rows = ['away', 'home'].map(side => {
    const team = game[side];
    const parts = partsFor(side);
    const description = parts.map(({ label }) => label).join(' / ');
    const prices = parts.map((part) => `<span class="odds-price-wrap"><span class="odds-team-price${parts.length === 2 ? ' is-paired' : ''}">${e(part.text)}</span></span>`).join('');
    return `<span class="odds-game-team">${teamMark(team)}<strong>${e(team.name)}</strong>
      ${parts.length ? `<span class="odds-price-group" title="${e(description)}" aria-label="${e(description)}">${prices}</span>` : ''}</span>`;
  }).join('');
  const draw = partsFor('draw').map(({ text }) => text).join(' / ');
  const [favorite, chance] = Object.entries(signal.chances).sort((left, right) => right[1] - left[1])[0] ?? [];
  const label = game[favorite]?.code ?? (favorite === 'draw' ? 'Draw' : 'No line');
  const ring = oddsRing(chance, signal.impliedOnly ? 'Implied' : label, signal.source ? `${game[favorite]?.name ?? label} · ${signal.source}` : 'Win estimate unavailable');
  const count = game.bookIds?.length ?? 0;
  const coverage = draw ? `Draw ${draw} · ` : '';
  const marketLabel = coverage + (signal.source === 'Sportsbook consensus' || (!signal.source && count)
    ? `${count} ${count === 1 ? 'book' : 'books'}` : signal.source || (state.errors.has(game.sport) ? 'Odds feed unavailable' : 'Odds not posted'));
  const records = ['away', 'home'].flatMap(side => {
    const team = fresh ? lookup.context?.teams?.find(item => item.requestedSide === side) : null;
    const record = game[side].record ?? team?.records?.find(item => item.label === 'Overall')?.summary;
    return record ? [`<span>${e(game[side].code)} ${e(record)}</span>`] : [];
  }).join('');
  const lookupNeeded = !fresh && (!signal.source || signal.impliedOnly) && !game.inPlay && state.schedules.get(game.sport)?.supported;
  return renderSlateCard(game, rows, ring, marketLabel, { records, lookupNeeded, play });
}

function oddsRing(value, label, description) {
  return Number.isFinite(value) && value >= 0 && value <= 1 ? `<span class="odds-win-ring"
    role="img" aria-label="${e(description)} ${asPercent(value)}" title="${e(description)}" style="--chance:${(value * 100).toFixed(2)}%">
    <span><strong>${asPercent(value)}</strong><small>${e(label)}</small></span>
  </span>` : '<span class="odds-win-ring is-unpriced" role="img" aria-label="Win estimate unavailable"><span><strong>—</strong><small>No line</small></span></span>';
}

function renderSlateCard(game, rows, ring, marketLabel, { records, lookupNeeded, play }) {
  const move = pricesMoved(game, state.oddsMoves, play?.type === 'moneyline' ? play.side : undefined);
  const time = Date.parse(game.startsAt);
  const start = Number.isFinite(time) ? `${timeLabel.format(time)} ET` : '';
  return `<button type="button" class="odds-game-card" data-game="${e(slateGameKey(game))}"${lookupNeeded ? ' data-win-lookup' : ''} aria-haspopup="dialog">
    <span class="odds-game-top"><span>${icon(sportsIcons[game.sport])}${e(game.league)}</span>
      ${game.inPlay ? '<span class="status is-live">Live</span>' : `<time datetime="${e(game.startsAt)}">${e(start)}</time>`}</span>
    ${play ? `<span class="odds-model-call"><strong class="odds-model-status is-${play.label.toLowerCase()}">${play.label}</strong> ${e(play.option.label)} · ${e(formatOdds(play.odds))} <small>DraftKings</small></span>` : ''}
    <span class="odds-game-main${ring ? ' has-ring' : ''}"><span class="odds-game-teams">${rows}</span>${ring}</span>
    ${play?.reason || play?.playableText ? `<span class="odds-model-reason">${e([play.reason, play.playableText].filter(Boolean).join(' · '))}</span>` : ''}
    ${move ? `<span class="odds-price-move">DraftKings moved · ${e(move)}</span>` : ''}
    ${records ? `<span class="odds-team-records">${records}</span>` : ''}
    <span class="odds-game-footer"><span>${e(marketLabel)}</span><span>View matchup</span></span>
  </button>`;
}

let rankedSlate;

function prepareSlate(hours) {
  const games = filterSlateGames(slateFixtures(), { hours });
  const calls = slateDecisions(games, teamModels.all.snapshot().evaluations, sport => state.board.get(sport));
  if (state.oddsSort === 'edge') {
    const edge = game => calls.get(slateGameKey(game))?.edge ?? -Infinity;
    games.sort((a,b) => Number(b.inPlay) - Number(a.inPlay) || edge(b) - edge(a) || Date.parse(a.startsAt) - Date.parse(b.startsAt));
  }
  return { games, calls };
}

function closestPass(games, calls) {
  let closest;
  for (const game of games) {
    const call = calls.get(slateGameKey(game));
    if (!call?.reason || !Number.isFinite(call.expectedReturn)) continue;
    if (!closest || call.expectedReturn > closest.expectedReturn) closest = call;
  }
  return closest ? ` Closest evaluated pick: ${e(closest.option.label)} · ${e(closest.reason)}.` : '';
}

function slate(hours, reuse = false) {
  if (!reuse || !rankedSlate) rankedSlate = prepareSlate(hours);
  const { games, calls } = rankedSlate;
  const sports = slateSports();
  const loading = state.slateRequest || sports.some(sport => state.scheduleLoading.has(sport)) || modelPump || modelQueue.length;
  const failed = sports.length && sports.every(sport => state.errors.has(sport));
  const notice = message => `<p class="panel notice" role="status">${message}</p>`;
  if (!games.length) return notice(loading ? 'Checking schedules and sportsbooks…'
    : failed ? 'Odds feeds are unavailable. Try Refresh.' : 'The connected feeds have no matchups in this window.');
  const matches = games.filter(game => matchesTeamSearch(game,state.oddsQuery));
  if (!matches.length) return notice('No teams match your search in this window.');
  const total = matches.filter(game => calls.get(slateGameKey(game))?.label === 'Bet').length;
  const visible = state.playsOnly ? matches.filter(game => calls.get(slateGameKey(game))?.label === 'Bet') : matches;
  if (!visible.length) return notice(loading ? 'Checking the slate for qualifying plays…'
    : failed ? 'Odds feeds are unavailable. Try Refresh.' : `No qualifying plays in this window.${closestPass(matches, calls)}`);
  return `<p class="odds-filter-count" role="status">${visible.length} of ${games.length} matchups · ${total} qualifying ${total === 1 ? 'play' : 'plays'}</p>`
    + slateSections(visible, game => oddsGameCard(game, calls.get(slateGameKey(game))));
}

function refreshOddsMatches(reuse = false) {
  const container = $app.querySelector('#odds-matchups');
  if (!container) return;
  container.innerHTML = slate(state.oddsHours, reuse);
  watchWinnerLookups();
}

function watchWinnerLookups() {
  winnerObserver?.disconnect();
  if (typeof IntersectionObserver !== 'function' || state.page !== 'odds') return;
  const cards = $app.querySelectorAll('[data-win-lookup]');
  if (!cards.length) return;
  const games = new Map();
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || winnerObserver !== observer) continue;
      const key = target.dataset.game;
      const existing = state.winnerLookups.get(key);
      if (existing?.pending || existing?.expires > Date.now()) continue;
      if (winnerLookupCount >= 3) break;
      const game = games.get(key);
      if (!game) continue;
      observer.unobserve(target);
      winnerLookupCount++;
      state.winnerLookups.set(key, { pending: true });
      const params = matchupParams(game);
      params.set('view', 'odds');
      void requestMatchupData(`/api/matchup-context?${params}`).catch(() => null).then(context => {
        if (state.winnerLookups.size > 240) {
          const oldest = [...state.winnerLookups].find(([, value]) => !value.pending);
          if (oldest) state.winnerLookups.delete(oldest[0]);
        }
        state.winnerLookups.set(key, { context, expires: Date.now() + 5 * 60_000 });
      }).finally(() => {
        winnerLookupCount--;
        if (state.page === 'odds') refreshView();
      });
    }
  }, { rootMargin: '180px 0px' });
  winnerObserver = observer;
  for (const game of rankedSlate?.games ?? []) games.set(slateGameKey(game), game);
  for (const card of cards) observer.observe(card);
}

function slateSections(games, renderCard) {
  const sections = new Map();
  for (const game of games) {
    const time = Date.parse(game.startsAt);
    const day = game.inPlay ? 'Live now' : Number.isFinite(time) ? slateDay.format(time) : 'Start time unlisted';
    if (!sections.has(day)) sections.set(day, []);
    sections.get(day).push(game);
  }
  return `<div class="odds-slate">${[...sections].map(([day, fixtures]) => `<section class="odds-day">
    <h2>${e(day)}</h2><div class="odds-card-grid">${fixtures.map(renderCard).join('')}</div>
  </section>`).join('')}</div>`;
}

function quoteTime(game, book) {
  const badge = quoteAgeForGame(game, book);
  if (!badge) return 'Quote time unavailable';
  return `${badge.title}. ${badge.text}`;
}

const marketTypeNames = { moneyline: 'Moneyline', spread: 'Spread', total: 'Total', totals: 'Total', prop: 'Player props', props: 'Player props', 'player-prop': 'Player props' };

function marketBoard(game, markets, allBooks, showAllBooks) {
  if (!markets.length) return '';
  const rows = markets.flatMap((market) => market.options.map((option) => ({ market, option })));
  const books = allBooks.filter((book) => rows.some(({ option }) => Number.isFinite(option.odds[book.id])));
  const bestIds = [...new Set(rows.map(({ option }) => liveBestPrice(option, books)?.book.id).filter(Boolean))];
  const displayed = showAllBooks || books.length <= 7
    ? books
    : [...books.filter(({ id }) => bestIds.includes(id)), ...books.filter(({ id }) => !bestIds.includes(id))].slice(0, 7);
  const bookToggle = books.length > 7 ? `<button class="button subtle" data-action="books">${showAllBooks ? 'Show fewer books' : `Show all ${books.length} books`}</button>` : '';
  return `<div class="panel markets-panel">
    <div class="market-head"><h3>Sportsbook lines</h3>${bookToggle}</div>
    <div class="market-scroll" tabindex="0" aria-label="Scrollable price comparison">
      <table class="odds-table"><thead><tr><th scope="col">Selection</th>${displayed.map((book) => `<th scope="col">${e(book.name)}</th>`).join('')}<th scope="col">No-vig</th></tr></thead><tbody>
      ${rows.map(({ market, option }) => {
        const best = liveBestPrice(option, books);
        return `<tr><th scope="row">${e(option.label)}</th>${displayed.map((book) => {
          const odds = option.odds[book.id];
          if (!odds) return '<td>—</td>';
          return `<td><span class="price-stack"><span class="price-btn ${odds === best?.odds ? 'best' : ''}" title="${e(quoteTime(game, book))}">${e(formatOdds(odds))}</span>${quoteAgeHtml(quoteAgeForGame(game, book))}</span></td>`;
        }).join('')}<td>${asPercent(liveConsensus(market, option.id, books, game), 1)}</td></tr>`;
      }).join('')}
      </tbody></table>
    </div><p class="table-note">Highlights show the best observed price for each exact line.</p>
  </div>`;
}

function openBoardMatchup(id) {
  const game = slateFixtures().find(fixture => slateGameKey(fixture) === id);
  if (!game) return;
  const play = slateDecisions([game], teamModels.all.snapshot().evaluations, sport => state.board.get(sport)).get(id);
  const selected = { game, type: play?.type ?? 'moneyline',
    pick: play ? JSON.stringify([play.market.id,play.option.id]) : '', playBook: play?.book, showAllBooks: false };
  selected.boardScroll = window.scrollY;
  state.matchup = selected;
  renderMatchupDialog();
  void loadMatchupContext(game).then(context => {
    if (state.matchup !== selected || !$dialog.open) return;
    selected.context = context;
    renderMatchupDialog();
  });
}

function renderMatchupDialog(focusSelector) {
  const selected = state.matchup;
  if (!selected) return;
  const original = selected.game;
  const fixtures = slateFixtures([original.sport]);
  const game = fixtures.find(fixture => fixture.id === original.id)
    ?? fixtures.find(fixture => sameScheduledMatchup(fixture, original))
    ?? { ...original, markets: [], bookIds: [] };
  const books = state.board.get(game.sport)?.books ?? [];
  const types = [...new Set(game.markets.map(market => market.type))];
  const type = types.includes(selected.type) ? selected.type : types[0];
  const markets = game.markets.filter(market => market.type === type);
  const picks = markets.flatMap(market => market.options.flatMap(option => {
    const key = JSON.stringify([market.id, option.id]);
    const best = key === selected.pick && selected.playBook
      ? liveBestPrice(option, [selected.playBook]) ?? liveBestPrice(option, books) : liveBestPrice(option, books);
    return best ? [{ key, game, market, option, best }] : [];
  }));
  const entry = picks.find(pick => pick.key === selected.pick) ?? picks[0];
  const panels = new Set([...$dialog.querySelectorAll('[data-matchup-panel][open]')].map(panel => '0:' + panel.dataset.matchupPanel));
  const controls = entry ? `<div class="matchup-dialog-toolbar">
    <div class="chips market-tools" aria-label="Market type">${types.map(value =>
      `<button type="button" class="chip ${value === type ? 'active' : ''}" aria-pressed="${value === type}" data-market="${e(value)}">${e(marketTypeNames[value] ?? value)}</button>`).join('')}</div>
    <label for="board-matchup-pick">Selection<select id="board-matchup-pick">${picks.map(pick =>
      `<option value="${e(pick.key)}"${pick === entry ? ' selected' : ''}>${e(pick.option.label)}</option>`).join('')}</select></label>
  </div>` : '';
  const source = state.board.get(game.sport)?.fetchedAt;
  const timestamp = Date.parse(source);
  const quotes = entry ? `<p class="chat-source">OddsLink snapshot ${Number.isFinite(timestamp)
    ? `· <time datetime="${e(source)}">${e(dateLabel.format(timestamp))}, ${e(timeLabel.format(timestamp))} ET</time>` : ''}</p>` : '';
  const reversed = !sameScheduledTeams(game.away, original.away, game.sport)
    && sameScheduledTeams(game.away, original.home, game.sport);
  const context = reversed && selected.context?.teams ? {
    ...selected.context, teams: selected.context.teams.map(team => ({
      ...team, requestedSide: (team.requestedSide ?? team.side) === 'away' ? 'home' : 'away',
    })),
    prediction: selected.context.prediction && { home: selected.context.prediction.away, away: selected.context.prediction.home },
    espnMoneyline: selected.context.espnMoneyline && {
      ...selected.context.espnMoneyline, prices: { ...selected.context.espnMoneyline.prices,
        home: selected.context.espnMoneyline.prices.away, away: selected.context.espnMoneyline.prices.home },
    },
  } : selected.context;
  const lookup = state.winnerLookups.get(slateGameKey(game));
  const winSignal = matchupWinSignal(game, books, {
    context: context ?? (lookup?.expires > Date.now() ? lookup.context : null),
  });
  const ask = `<button type="button" class="button compact" data-ask="${e(`Break down ${game.away.name} vs ${game.home.name}`)}">${icon('chat')} Ask Verdict</button>`;
  const markup = renderBoardMatchupCard(game, {
    entry, books, context, action: matchupAction, panels, boardTake: true, ask, winSignal,
    details: entry ? `${controls}<div class="matchup-dialog-markets">${marketBoard(game, markets, books, selected.showAllBooks)}</div>${quotes}` : '',
  });
  const active = document.activeElement;
  const panel = active?.closest?.('[data-matchup-panel]');
  const focus = focusSelector || ($dialog.contains(active) && (
    active?.id === 'board-matchup-pick' ? '#board-matchup-pick'
      : panel ? `[data-matchup-panel="${e(panel.dataset.matchupPanel)}"] > summary`
      : active?.dataset?.market ? `[data-market="${CSS.escape(active.dataset.market)}"]`
      : active?.dataset?.price ? `[data-price="${CSS.escape(active.dataset.price)}"]`
      : active?.dataset?.action ? `[data-action="${CSS.escape(active.dataset.action)}"]`
      : active?.dataset?.ask ? '[data-ask]' : ''));
  const scroll = $dialog.open ? $dialog.scrollTop : 0;
  showDialog(`${game.away.name} vs ${game.home.name}`, markup, true);
  $dialog.scrollTop = scroll;
  if (focus) $dialog.querySelector(focus)?.focus({ preventScroll: true });
}

function pageTitle(title, text) {
  return `<header class="page-title"><h1>${title}</h1><p>${text}</p></header>`;
}

function oddsSectionSwitch() {
  return `<div class="chips" aria-label="Odds board section">${[['games', 'Games'], ['props', 'Player Props']].map(([id, label]) =>
    `<button type="button" class="chip${state.oddsView === id ? ' active' : ''}" data-odds-view="${id}" aria-pressed="${state.oddsView === id}">${label}</button>`).join('')}</div>`;
}

function propSports() {
  if (state.oddsSport === 'all') return PROP_BOARD_SPORTS;
  return PROP_BOARD_SPORTS.includes(state.oddsSport) ? [state.oddsSport] : [];
}

function propCatalog() {
  return propSports().flatMap(sport => state.propBoards.get(sport)?.props || []);
}

function propWithinWindow(prop) {
  const start = Date.parse(prop?.startsAt);
  if (!Number.isFinite(start)) return false;
  const hours = state.oddsHours === 48 ? 48 : 24;
  return prop.inPlay || (start >= Date.now() - 3 * 60 * 60 * 1000 && start <= Date.now() + hours * 60 * 60 * 1000);
}

function propMatchesQuery(prop, query) {
  const text = query.trim().toLowerCase();
  if (!text) return true;
  return [prop.player, prop.team, prop.teamCode, prop.opponent, prop.opponentCode, prop.away, prop.homeName, prop.statLabel]
    .some(value => String(value || '').toLowerCase().includes(text));
}

function propRows() {
  return propCatalog().filter(prop => prop.main !== false && !prop.alt && !prop.yes && !prop.milestone && propWithinWindow(prop));
}

function visibleProps() {
  const query = state.propQuery;
  const stat = state.propStat;
  const rows = propRows().filter(prop => (stat === 'all' || prop.stat === stat) && propMatchesQuery(prop, query));
  const read = prop => state.propResearch.get(prop.key)?.read || ratePropPick(prop, null);
  const byStart = (left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt) || left.player.localeCompare(right.player);
  if (state.propSort === 'win') {
    rows.sort((left, right) => (read(right).pSide ?? -1) - (read(left).pSide ?? -1) || byStart(left, right));
  } else if (state.propSort === 'start') {
    rows.sort(byStart);
  } else {
    rows.sort((left, right) => (read(right).stars ?? 0) - (read(left).stars ?? 0) || (read(right).pSide ?? -1) - (read(left).pSide ?? -1) || byStart(left, right));
  }
  return rows;
}

function propEntry(prop) {
  const saved = state.propResearch.get(prop.key) || {};
  const read = saved.read || ratePropPick(prop, null);
  const notes = playerResearchNotes({
    prop: { ...prop, side: read.side },
    rows: saved.rows || [],
    logLoaded: Boolean(saved.rows),
  });
  const status = saved.pending ? 'Checking the ESPN game log…' : saved.error || '';
  return toPropEntry(prop, read, { notes, status });
}

function propStatFilters(rows) {
  const labels = new Map();
  for (const prop of rows) labels.set(prop.stat, prop.statLabel);
  const stats = [...labels.entries()].sort((left, right) => left[1].localeCompare(right[1]));
  const selected = labels.has(state.propStat) || state.propStat === 'all' ? state.propStat : 'all';
  return `<div class="chips" aria-label="Filter by stat">${[['all', 'All stats'], ...stats].map(([id, label]) =>
    `<button type="button" class="chip${selected === id ? ' active' : ''}" data-prop-stat="${e(id)}" aria-pressed="${selected === id}">${e(label)}</button>`).join('')}</div>`;
}

function propModeSwitch() {
  return `<div class="chips" aria-label="Player prop view">${[['picks', 'Prop Picks'], ['all', 'All Props']].map(([id, label]) =>
    `<button type="button" class="chip${state.propBoard === id ? ' active' : ''}" data-prop-board="${id}" aria-pressed="${state.propBoard === id}">${label}</button>`).join('')}</div>`;
}

function propRead(prop) {
  return state.propResearch.get(prop.key)?.read || ratePropPick(prop, null);
}

function sortedPropGroups(rows) {
  const groups = groupPlayerProps(rows);
  const best = group => group.lines.slice().sort((left, right) => (propRead(right).stars ?? 0) - (propRead(left).stars ?? 0)
    || (propRead(right).pSide ?? -1) - (propRead(left).pSide ?? -1))[0];
  if (state.propSort === 'start') {
    groups.sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt) || left.player.localeCompare(right.player));
  } else if (state.propSort === 'win') {
    groups.sort((left, right) => (propRead(best(right)).pSide ?? -1) - (propRead(best(left)).pSide ?? -1) || left.player.localeCompare(right.player));
  } else {
    groups.sort((left, right) => (propRead(best(right)).stars ?? 0) - (propRead(best(left)).stars ?? 0)
      || (propRead(best(right)).pSide ?? -1) - (propRead(best(left)).pSide ?? -1)
      || left.player.localeCompare(right.player));
  }
  return groups.map(group => ({ ...group, lead: best(group) }));
}

function propPlayerCards(groups) {
  return `<div class="prop-player-grid">${groups.map(group => {
    const when = Number.isFinite(Date.parse(group.startsAt)) ? timeLabel.format(Date.parse(group.startsAt)) : '';
    const matchup = [group.away, group.homeName].filter(Boolean).join(' at ');
    const lead = group.lead || group.lines[0];
    const summary = lead ? `${lead.statLabel || lead.stat} ${lead.line}` : 'Main lines';
    const count = `${group.lines.length} main ${group.lines.length === 1 ? 'line' : 'lines'}`;
    const injury = group.injury?.status ? `<span class="prop-injury">${e(group.injury.status)}</span>` : '';
    return `<button type="button" class="prop-player-card" data-prop-player="${e(group.key)}">
      <span class="prop-player-name"><strong>${e(group.player)}</strong>${injury}</span>
      <small>${e([group.position, group.team].filter(Boolean).join(' · '))}</small>
      <small>${e([matchup, when].filter(Boolean).join(' · '))}</small>
      <span class="prop-player-summary">${e(summary)} · ${e(count)}</span>
    </button>`;
  }).join('')}</div>`;
}

function propListMarkup() {
  const sports = propSports();
  const notice = message => `<p class="panel notice" role="status">${message}</p>`;
  const mode = propModeSwitch();
  if (!sports.length) return mode + notice('No live main-line props are currently posted for this sport.');
  const loading = sports.some(sport => state.propLoading.has(sport));
  const failed = sports.length && sports.every(sport => state.propErrors.has(sport));
  const rows = visibleProps();
  const filters = propStatFilters(propCatalog());
  if (!rows.length) {
    if (loading && !propCatalog().length) return mode + filters + notice('Checking DraftKings main lines…');
    if (failed && !propCatalog().length) return mode + filters + notice('Player props are unavailable right now. Try Refresh.');
    if (state.propQuery.trim()) return mode + filters + notice('No players or teams match that search.');
    return mode + filters + notice('No live main-line props are currently posted.');
  }
  if (state.propBoard === 'all') {
    const groups = sortedPropGroups(rows);
    return `${mode}${filters}<p class="odds-filter-count" role="status">${groups.length} ${groups.length === 1 ? 'player' : 'players'}</p><div class="prop-board">${propPlayerCards(groups)}</div>`;
  }
  const picks = propPickList(rows, prop => state.propResearch.get(prop.key)?.read || ratePropPick(prop, null));
  const entries = picks.map(propEntry);
  const panels = new Set(entries.flatMap((entry, index) => state.propOpen.has(entry.pickKey) ? [`${index}:open`] : []));
  return `${mode}${filters}<p class="odds-filter-count" role="status">${entries.length} prop ${entries.length === 1 ? 'pick' : 'picks'}</p>`
    + `<div class="prop-board">${renderMatchupCards(entries, {
      books: [{ id: 'draftkings', name: 'DraftKings', kind: 'sportsbook' }],
      readContext: () => null,
      action: () => '',
      panels,
      followUps: true,
      disclose: (research) => research,
    })}</div>`;
}

function propGroupByKey(key) {
  return groupPlayerProps(propRows()).find(group => group.key === key) || null;
}

function propBarPath(x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height);
  const bottom = y + height;
  return `M ${x.toFixed(2)} ${bottom.toFixed(2)} V ${(y + r).toFixed(2)} Q ${x.toFixed(2)} ${y.toFixed(2)} ${(x + r).toFixed(2)} ${y.toFixed(2)} H ${(x + width - r).toFixed(2)} Q ${(x + width).toFixed(2)} ${y.toFixed(2)} ${(x + width).toFixed(2)} ${(y + r).toFixed(2)} V ${bottom.toFixed(2)} Z`;
}

function propSpark(rows, line) {
  const recent = (rows || []).filter(row => Number.isFinite(row?.value)).slice(-10);
  if (!recent.length || !Number.isFinite(Number(line))) return '<p class="prop-spark-empty">No completed games in the ESPN log yet.</p>';
  const values = recent.map(row => Number(row.value));
  const posted = Number(line);
  const peak = Math.max(posted, ...values, 1);
  const slots = 10;
  const width = 228;
  const height = 78;
  const padX = 4;
  const padTop = 8;
  const baseline = height - 8;
  const plot = baseline - padTop;
  const gap = 7;
  const barWidth = (width - padX * 2 - gap * (slots - 1)) / slots;
  const start = slots - values.length;
  const bars = values.map((value, index) => {
    const barHeight = Math.max(3, (value / peak) * plot);
    const x = padX + (start + index) * (barWidth + gap);
    const y = baseline - barHeight;
    const fill = value > posted ? '#3dbe9a' : '#6d7c93';
    return `<path d="${propBarPath(x, y, barWidth, barHeight, 3)}" fill="${fill}"></path>`;
  }).join('');
  const yLine = Math.min(baseline - 1, Math.max(padTop, baseline - (posted / peak) * plot));
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  const hits = values.filter(value => value > posted).length;
  const scale = peak >= 10 ? String(Math.round(peak)) : peak.toFixed(1);
  return `<figure class="prop-spark-wrap"><div class="prop-spark-plot"><div class="prop-spark-axis" aria-hidden="true"><span>${scale}</span><span>0</span></div><svg class="prop-spark" viewBox="0 0 ${width} ${height}" role="img" aria-label="Last ${values.length} games, ${hits} over the line">
      <line x1="${padX}" y1="${baseline}" x2="${width - padX}" y2="${baseline}" stroke="#2c4668" stroke-width="1"></line>
      ${bars}<line x1="${padX}" y1="${yLine.toFixed(1)}" x2="${width - padX}" y2="${yLine.toFixed(1)}" stroke="#d7e3f4" stroke-width="1"></line>
    </svg></div><figcaption>Avg ${average.toFixed(1)} · ${hits}/${values.length} over the line</figcaption></figure>`;
}

function propLogRows(group) {
  const saved = state.propLogs.get(`${group.sport}:${group.athleteId}`);
  if (!saved || saved.pending) return { status: 'Checking the ESPN game log…', rows: [] };
  if (saved.error) return { status: saved.error, rows: [] };
  if (!saved.payload) return { status: 'No completed games in the ESPN log yet.', rows: [] };
  return { status: '', payload: saved.payload };
}

function propSheetLines(group, payload) {
  return group.lines.map(line => {
    const rows = payload ? parsePropLog(payload, line.stat, { opponent: line.opponent }) : [];
    const read = state.propResearch.get(line.key)?.read || ratePropPick(line, null);
    const side = read.side === 'under' ? 'Under' : 'Over';
    const stars = Number.isInteger(read.stars) && read.stars > 0 ? `${read.stars}/5` : '';
    const chance = Number.isFinite(read.pSide) ? `${Math.round(read.pSide * 1000) / 10}%` : '';
    const overPrice = Number.isFinite(Number(line.over)) ? (line.over > 0 ? `+${line.over}` : String(line.over)) : '–';
    const underPrice = Number.isFinite(Number(line.under)) ? (line.under > 0 ? `+${line.under}` : String(line.under)) : '–';
    const quiet = value => `<b>${e(value)}</b>`;
    return `<article class="prop-line">
      ${propSpark(rows, line.line)}
      <div class="prop-line-copy"><h3>${e(line.statLabel || line.stat)}</h3><p class="prop-line-number">${e(line.line)}</p><p class="prop-line-meta">${e([side, stars, chance].filter(Boolean).join(' · '))}</p></div>
      <div class="prop-side-pills" aria-label="DraftKings main line">
        <span class="prop-pill${side === 'Over' ? ' is-lean' : ''}">Over ${quiet(overPrice)}</span>
        <span class="prop-pill${side === 'Under' ? ' is-lean' : ''}">Under ${quiet(underPrice)}</span>
      </div>
    </article>`;
  }).join('');
}

function propSheetLog(group, payload) {
  if (!payload) return '<p class="prop-spark-empty">No completed games in the ESPN log yet.</p>';
  const names = Array.isArray(payload.names) ? payload.names : [];
  const seen = new Map();
  for (const season of payload.seasonTypes || []) {
    if (!/regular season|postseason|playoffs/i.test(season?.displayName || '')) continue;
    for (const category of season.categories || []) {
      for (const row of category.events || []) {
        const event = payload.events?.[row.eventId];
        const starts = Date.parse(event?.gameDate);
        if (!event || !Number.isFinite(starts) || starts >= Date.now()) continue;
        if (!['W', 'L', 'T'].includes(event.gameResult)) continue;
        seen.set(String(row.eventId), { event, stats: row.stats, starts });
      }
    }
  }
  const recent = [...seen.values()].sort((left, right) => right.starts - left.starts).slice(0, 10);
  if (!recent.length) return '<p class="prop-spark-empty">No completed games in the ESPN log yet.</p>';
  const minuteIndex = names.indexOf('minutes');
  return `<ul class="prop-log-list">${recent.map(row => {
    const minutes = minuteIndex >= 0 ? row.stats?.[minuteIndex] : '';
    const marks = group.lines.map(line => {
      const parsed = parsePropLog({ ...payload, seasonTypes: [{ displayName: 'Regular Season', categories: [{ events: [{ eventId: '1', stats: row.stats }] }] }], events: { 1: row.event } }, line.stat, { opponent: line.opponent });
      const value = parsed[0]?.value;
      return Number.isFinite(value) ? `${line.statLabel || line.stat} ${value}` : '';
    }).filter(Boolean).join(' · ');
    const when = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(row.starts);
    const opponent = row.event?.opponent?.displayName || 'Opponent';
    return `<li><strong>${e(when)}</strong> <span>${e(opponent)}</span>${minutes ? ` <span>${e(minutes)} min</span>` : ''}${marks ? ` <span>${e(marks)}</span>` : ''}</li>`;
  }).join('')}</ul>`;
}

function propSheetResearch(group) {
  const line = group.lines.slice().sort((left, right) => {
    const read = prop => state.propResearch.get(prop.key)?.read || ratePropPick(prop, null);
    return (read(right).stars ?? 0) - (read(left).stars ?? 0);
  })[0];
  if (!line) return '<p>No main line is posted for this player.</p>';
  const saved = state.propLogs.get(`${group.sport}:${group.athleteId}`);
  const rows = saved?.payload ? parsePropLog(saved.payload, line.stat, { opponent: line.opponent }) : [];
  const read = state.propResearch.get(line.key)?.read || ratePropPick(line, null);
  const notes = playerResearchNotes({ prop: { ...line, side: read.side }, rows, logLoaded: Boolean(saved && !saved.pending) });
  const banned = /posted a better price|sportsbooks quote|after margin is removed|market estimates reflect|polymarket|kalshi|no-vig|value|implied/i;
  const items = [...notes.support, ...notes.risks].filter(note => note && !banned.test(note));
  const injury = group.injury?.status ? `<p>${e(group.player)} is listed ${e(group.injury.status)}.${group.injury.detail ? ` ${e(group.injury.detail)}` : ''}</p>` : '';
  return `${injury}${items.length ? `<ul class="prop-research-list">${items.map(note => `<li>${e(note)}</li>`).join('')}</ul>` : '<p>ESPN has not posted role, form, or matchup notes for this player yet.</p>'}`;
}

function propSheetMarkup(group) {
  const tab = state.propSheet?.tab || 'lines';
  const log = propLogRows(group);
  const tabs = [['lines', 'Lines'], ['log', 'Game Log'], ['research', 'Research']].map(([id, label]) =>
    `<button type="button" class="chip${tab === id ? ' active' : ''}" data-prop-tab="${id}" aria-pressed="${tab === id}">${label}</button>`).join('');
  const when = Number.isFinite(Date.parse(group.startsAt)) ? timeLabel.format(Date.parse(group.startsAt)) : '';
  const matchup = [group.away, group.homeName].filter(Boolean).join(' at ');
  const body = tab === 'log'
    ? (log.status && !log.payload ? `<p class="prop-spark-empty">${e(log.status)}</p>` : propSheetLog(group, log.payload))
    : tab === 'research'
      ? propSheetResearch(group)
      : `${log.status && !log.payload ? `<p class="prop-spark-empty">${e(log.status)}</p>` : ''}${propSheetLines(group, log.payload)}`;
  return `<div class="prop-sheet">
    <p class="prop-sheet-meta">${e([group.position, group.team].filter(Boolean).join(' · '))}${group.injury?.status ? ` · ${e(group.injury.status)}` : ''}</p>
    <p class="prop-sheet-meta">${e([matchup, when].filter(Boolean).join(' · '))}</p>
    <div class="chips prop-sheet-tabs" role="tablist" aria-label="Player view">${tabs}</div>
    <div class="prop-sheet-body">${body}</div>
  </div>`;
}

function renderPropSheet() {
  const group = state.propSheet ? propGroupByKey(state.propSheet.key) : null;
  if (!group) return;
  const scroll = $dialog.open ? $dialog.scrollTop : 0;
  showDialog(group.player, propSheetMarkup(group), false);
  $dialog.classList.add('prop-player-dialog');
  $dialog.scrollTop = scroll;
}

async function openPropPlayer(key) {
  const group = propGroupByKey(key);
  if (!group) return;
  state.propSheet = { key, tab: state.propSheet?.key === key ? state.propSheet.tab : 'lines' };
  const cacheKey = `${group.sport}:${group.athleteId}`;
  renderPropSheet();
  const saved = state.propLogs.get(cacheKey);
  if (saved?.payload || saved?.pending) return;
  state.propLogs.set(cacheKey, { pending: true });
  renderPropSheet();
  try {
    const log = await fetchPlayerGameLog(group.sport, group.athleteId);
    state.propLogs.set(cacheKey, { pending: false, payload: log?.payload || null, games: log?.games || [] });
  } catch (error) {
    state.propLogs.set(cacheKey, { pending: false, error: error?.message || 'ESPN game log is unavailable for this player.' });
  }
  if (state.propSheet?.key === key) renderPropSheet();
}

function refreshPropsBoard() {
  const container = $app.querySelector('#prop-board');
  if (!container || state.oddsView !== 'props') return;
  container.innerHTML = propListMarkup();
}

async function refreshProps(sport, force = false) {
  if (!PROP_BOARD_SPORTS.includes(sport)) return;
  if (state.propLoading.has(sport)) return state.propLoading.get(sport);
  const age = Date.now() - (state.propRequested.get(sport) ?? 0);
  if (!force && state.propBoards.has(sport) && age < 60_000) return;
  state.propRequested.set(sport, Date.now());
  const work = (async () => {
    try {
      const board = await fetchPlayerProps(sport, { force });
      state.propBoards.set(sport, board);
      state.propErrors.delete(sport);
    } catch (error) {
      state.propErrors.set(sport, error?.message || 'Player props are unavailable right now.');
    }
  })();
  state.propLoading.set(sport, work);
  try {
    await work;
  } finally {
    state.propLoading.delete(sport);
    if (state.page === 'odds' && state.oddsView === 'props') refreshPropsBoard();
  }
}

function refreshPropsPage(force = false) {
  const sports = propSports();
  if (!sports.length) {
    refreshPropsBoard();
    return;
  }
  for (const sport of sports) void refreshProps(sport, force);
}

async function loadPropCase(key) {
  const prop = propCatalog().find(item => item.key === key);
  if (!prop) return;
  const existing = state.propResearch.get(key);
  if (existing?.pending || existing?.rows) return;
  state.propResearch.set(key, { ...existing, pending: true, error: '' });
  if (state.propOpen.has(key)) refreshPropsBoard();
  try {
    const log = await fetchPlayerGameLog(prop.sport, prop.athleteId, { stat: prop.stat, opponent: prop.opponent });
    const rows = rowsFromPlayerLog(log, prop.stat, prop.opponent);
    const read = existing?.read || ratePropPick(prop, null);
    state.propResearch.set(key, { rows, read, pending: false, error: '' });
  } catch (error) {
    state.propResearch.set(key, { pending: false, error: error?.message || 'ESPN game log is unavailable for this player.' });
  }
  if (state.page === 'odds' && state.oddsView === 'props') refreshPropsBoard();
}

function rowsFromPlayerLog(log, stat, opponent) {
  if (log?.payload) return parsePropLog(log.payload, stat, { opponent });
  return Array.isArray(log?.games) ? log.games : [];
}

function propLogPath(sport) {
  return {
    nba: 'basketball/nba',
    nfl: 'football/nfl',
    nhl: 'hockey/nhl',
    ncaab: 'basketball/mens-college-basketball',
  }[sport] || '';
}

function oddsWindowMenu() {
  return `<label class="odds-window"><span>Time window</span>
    <select id="odds-time-window">${[24, 48].map(hours =>
      `<option value="${hours}"${state.oddsHours === hours ? ' selected' : ''}>Next ${hours}h</option>`).join('')}</select>
  </label>`;
}

function propsOdds() {
  return `${pageTitle('Odds board', 'Player props')}
    <div class="odds-toolbar"><div class="odds-toolbar-primary">${oddsSectionSwitch()}<div class="odds-toolbar-options">${oddsWindowMenu()}</div></div>${sportFilters(true)}</div>
    <div class="odds-search-tools"><label><span class="chat-sr-only">Search players or teams</span><input type="search" id="prop-search" maxlength="80" value="${e(state.propQuery)}" placeholder="Search players or teams"></label>
      <label class="odds-window"><span>Sort</span><select id="prop-sort">
        <option value="strength"${state.propSort === 'strength' ? ' selected' : ''}>Verdict strength</option>
        <option value="win"${state.propSort === 'win' ? ' selected' : ''}>Win estimate</option>
        <option value="start"${state.propSort === 'start' ? ' selected' : ''}>Game time</option>
      </select></label></div>
    <div id="prop-board">${propListMarkup()}</div>`;
}

function odds() {
  if (state.oddsView === 'props') return propsOdds();
  return `${pageTitle('Odds board', 'Sportsbook odds')}
    <div class="odds-toolbar"><div class="odds-toolbar-primary">${oddsSectionSwitch()}<div class="chips" aria-label="Filter by model call">
      <button type="button" class="chip${state.playsOnly ? '' : ' active'}" data-plays-filter="all" aria-pressed="${!state.playsOnly}">All games</button>
      <button type="button" class="chip${state.playsOnly ? ' active' : ''}" data-plays-filter="plays" aria-pressed="${state.playsOnly}">Plays only</button>
    </div><div class="odds-toolbar-options">${oddsWindowMenu()}${pinSportsMenu()}</div></div>${sportFilters(true)}</div>
    ${feedStatus(slateSports())}
    <div class="odds-search-tools"><label><span class="chat-sr-only">Search teams</span><input type="search" id="odds-team-search" maxlength="80" value="${e(state.oddsQuery)}" placeholder="Search teams"></label>
      <label class="odds-window"><span>Sort</span><select id="odds-sort"><option value="start"${state.oddsSort === 'start' ? ' selected' : ''}>Start time</option><option value="edge"${state.oddsSort === 'edge' ? ' selected' : ''}>Model edge</option></select></label></div>
    <div id="odds-matchups">${slate(state.oddsHours)}</div>`;
}

function prompts() {
  return ['Play of the day', 'Best underdog', 'Best spread', 'Best player prop'];}
function promptButtons(values = prompts()) {
  return values.map((prompt) => `<button class="prompt" data-ask="${e(prompt)}">${e(prompt)}</button>`).join('');
}

function currentReplyPills() {
  if (!state.chat.length) return replySuggestions({ empty: true });
  const latest = [...state.chat].reverse().find(turn => turn.answer);
  const entry = matchupEntries(latest?.answer?.related)[0] || null;
  return replySuggestions({ entry });
}

function updateReplyPills() {
  const host = $app.querySelector('#chat-suggestions');
  if (!host) return;
  const html = renderReplyPills(currentReplyPills());
  if (host.dataset.sig === html) return;
  host.dataset.sig = html;
  host.innerHTML = html;
}

function matchupAction() {
  return '';
}

async function requestMatchupData(path) {
  const response = await fetch(path, { signal: AbortSignal.timeout(16_000) }).catch(() => null);
  if (response && response.status < 500) return response.ok ? response.json() : null;
  // ESPN supports credential-free cross-origin requests when the hosted proxy is unreachable.
  const { handleMatchupContext } = await import('./matchup-context.js');
  const publicContext = await handleMatchupContext(new Request(new URL(path, location.origin)));
  return publicContext.ok ? publicContext.json() : null;
}

function matchupParams(game) {
  const params = new URLSearchParams({ sport: game.sport, away: game.away.name, home: game.home.name, startsAt: game.startsAt });
  if (game.espnId) params.set('eventId', game.espnId);
  return params;
}

async function loadMatchupContext(game) {
  if (!Number.isFinite(Date.parse(game.startsAt))) return null;
  const key = matchupContextKey(game);
  let record = state.matchupContexts.get(key);
  if (record?.expiresAt > Date.now()) return record.value;
  if (!record?.pending) {
    const params = matchupParams(game);
    record = { pending: (async () => {
      try {
        const data = await requestMatchupData(`/api/matchup-context?${params}`);
        return data?.matched === true && Array.isArray(data.teams) ? data : null;
      } catch {
        return null;
      }
    })() };
    if (state.matchupContexts.size >= 64) state.matchupContexts.delete(state.matchupContexts.keys().next().value);
    state.matchupContexts.set(key, record);
  }
  const data = await record.pending;
  if (record.pending && state.matchupContexts.get(key) === record) {
    record.value = data;
    record.expiresAt = Date.now() + (data ? 600_000 : 90_000);
    record.pending = null;
  }
  return data;
}

async function refreshMatchupContext(turn, game) {
  const key = matchupContextKey(game);
  turn.matchupContexts ??= new Map();
  if (turn.matchupContexts.has(key)) return;
  const data = await loadMatchupContext(game);
  if (turn.matchupContexts.has(key)) return;
  turn.matchupContexts.set(key, data);
  if (!turn.researchStage) updateChatReply(turn);
}

function chatReply(turn) {
  const { answer } = turn;
  if (turn.researchStage || !answer) return renderStatusBubble(turn.researchStage || 'Checking live prices…');
  const entries = matchupEntries(answer.related ?? []);
  const entry = entries[0] || null;
  const context = entry ? turn.matchupContexts?.get(matchupContextKey(entry.game)) : null;
  const reply = buildConversationalReply({ answer, entry, entries, context });
  const dayHeader = answer.dayLabel ? `<p class="chat-day-header">${e(answer.dayLabel)}</p>` : '';
  return `${dayHeader}${renderConversationalReply(reply, { open: Boolean(turn.detailsOpen), id: turn.id })}`;
}

function chatTurn(turn) {
  return `<article class="chat-turn">
    <div class="chat-outgoing"><span class="chat-sr-only">You</span><p>${e(turn.question)}</p></div>
    <div class="chat-incoming"><span class="chat-sr-only">Verdict</span><div id="chat-reply-${turn.id}">${chatReply(turn)}</div></div>
  </article>`;
}

function chatNote() {
  if (state.researchRequest) return 'Checking live prices…';
  const available = [...state.board.values()].filter(board => board.games.length).length;
  return available ? `Live prices in ${available} ${available === 1 ? 'sport' : 'sports'}` : 'Sportsbook odds';
}

function research() {
  return `<section class="panel chat-view" aria-labelledby="chat-title">
    <div class="chat-thread" id="chat-thread" tabindex="0" aria-label="Verdict conversation">
      ${state.chat.length ? '' : `<div class="chat-empty">
        <p class="chat-reply">What are we looking at today?</p>
      </div>`}
      <div class="chat-log" id="chat-log" role="log" aria-label="Messages" aria-live="polite" aria-relevant="additions text">${state.chat.map(chatTurn).join('')}</div>
    </div>
    <div class="chat-dock">
      <div class="chat-suggestions" id="chat-suggestions" role="group" aria-label="Reply suggestions">${renderReplyPills(currentReplyPills())}</div>
    <form class="chat-composer" id="research-form">
      <label class="chat-sr-only" for="research-question">Message Verdict</label>
      <div class="chat-input-row">
        <textarea id="research-question" name="question" rows="1" required maxlength="300" enterkeyhint="send" placeholder="Ask for a play, or type a bet…">${e(state.draft)}</textarea>
        <button class="button primary chat-send" type="submit" aria-label="Send message" title="Send message" ${state.draft.trim() ? '' : 'disabled'}>${icon('send')}</button>
      </div>
    </form>
    </div>
  </section>`;
}

function scrollChat() {
  const thread = $app.querySelector('#chat-thread');
  if (thread) thread.scrollTop = thread.scrollHeight;
}

function resizeComposer(input) {
  if (!input?.style || CSS.supports?.('field-sizing', 'content')) return;
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

function updateChatReply(turn) {
  const reply = $app.querySelector(`#chat-reply-${turn.id}`);
  const thread = $app.querySelector('#chat-thread');
  if (!reply || !thread) return;
  const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  const panels = Array.from(reply.querySelectorAll?.('[data-chat-details]') ?? [reply.querySelector?.('details')].filter(Boolean));
  const active = document.activeElement;
  let focusedControl;
  if (reply.contains?.(active)) {
    if (active.matches('summary')) {
      const panel = active.closest?.('[data-matchup-panel], [data-matchup-extra]');
      const card = panel?.closest('[data-matchup-index]');
      if (panel?.dataset.matchupExtra) focusedControl = `[data-matchup-extra="${CSS.escape(panel.dataset.matchupExtra)}"] > summary`;
      else if (panel?.dataset.matchupPanel && card) {
        focusedControl = `[data-matchup-index="${CSS.escape(card.dataset.matchupIndex)}"] [data-matchup-panel="${CSS.escape(panel.dataset.matchupPanel)}"] > summary`;
      } else if (panel?.dataset.matchupPanel) focusedControl = `[data-matchup-panel="${CSS.escape(panel.dataset.matchupPanel)}"] > summary`;
      else if (active.parentElement?.dataset.chatIndex) {
        focusedControl = `[data-chat-index="${CSS.escape(active.parentElement.dataset.chatIndex)}"] > summary`;
      } else focusedControl = 'summary';
    }
    else {
      const key = ['price', 'parlay'].find(name => active.dataset[name]);
      if (key) focusedControl = `[data-${key}="${CSS.escape(active.dataset[key])}"]`;
    }
  }
  for (const details of panels) rememberChatDisclosure(turn, details);
  reply.innerHTML = chatReply(turn);
  if (focusedControl) reply.querySelector(focusedControl)?.focus({ preventScroll: true });
  updateReplyPills();
  if (nearBottom && !panels.some(details => details.open)) scrollChat();
}

function rememberChatDisclosure(turn, details) {
  const index = Number(details.dataset?.chatIndex ?? 0);
  if (!index) {
    turn.detailsOpen = details.open;
    return;
  }
  turn.matchupPanels ??= new Set();
  const key = index + ':sources';
  if (details.open) turn.matchupPanels.add(key);
  else turn.matchupPanels.delete(key);
}

function onMatchupToggle({ target }) {
  if (!target.matches?.('details') || !target.isConnected) return;
  const parent = target.closest('[data-chat-details]');
  const reply = target.closest('[id^="chat-reply-"]');
  const turnId = Number(parent?.dataset.chatDetails ?? reply?.id.slice('chat-reply-'.length));
  const turn = state.chat.find(item => item.id === turnId);
  if (!turn) return;
  if (target === parent) rememberChatDisclosure(turn, parent);
  else {
    const { matchupPanel, matchupExtra } = target.dataset;
    if (!matchupPanel && !matchupExtra) return;
    const card = target.closest('[data-matchup-index]');
    const index = Number(matchupExtra ?? card?.dataset.matchupIndex ?? 0);
    const panel = matchupExtra ? 'extra:' + index : card ? index + ':' + matchupPanel : matchupPanel;
    turn.matchupPanels ??= new Set();
    if (target.open) turn.matchupPanels.add(panel);
    else turn.matchupPanels.delete(panel);
    if (matchupPanel && matchupPanel !== 'context' && matchupPanel !== 'research') return;
  }
  if (!target.open || !parent.open) return;
  const game = matchupEntries(turn.answer?.related)[index]?.game;
  if (game) void refreshMatchupContext(turn, game);
}

function priceCheckKey({game, market, option}) {
  return JSON.stringify([game.id, market.id, option.id]);
}

async function recheckResearchPrice(button) {
  const reply = button.closest('[id^="chat-reply-"]');
  const turn = state.chat.find(item => reply?.id === 'chat-reply-' + item.id);
  const key = button.dataset.quoteRecheck;
  const origin = matchupEntries(turn?.answer?.related).find(entry => priceCheckKey(entry) === key);
  if (!origin) return;
  turn.priceChecks ??= new Map();
  if (turn.priceChecks.get(key)?.pending) return;
  turn.priceChecks.set(key, {pending:true});
  updateChatReply(turn);
  let text = 'No fresh quote for this exact selection.';
  try {
    await refreshOdds(origin.game.sport);
    const board = state.board.get(origin.game.sport);
    const game = board?.games.find(item => item.id === origin.game.id);
    const market = game?.markets.find(item => item.id === origin.market.id);
    const option = market?.options.find(item => item.id === origin.option.id);
    const odds = option?.odds?.[origin.best.book.id];
    const checkedAt = game?.bookmakerUpdates?.[origin.best.book.id] ?? board?.fetchedAt;
    const age = Date.now() - Date.parse(checkedAt);
    if (!state.errors.has(origin.game.sport) && age >= -60_000 && age <= 300_000 && comparePrice(origin, odds)) {
      const check = comparePrice(origin, odds);
      const moved = odds === origin.best.odds ? 'Price unchanged' : `Moved from ${formatOdds(origin.best.odds)}`;
      let status = check.label === 'Pass' ? 'Price no longer qualifies. ' + check.reason : check.label + ' · ' + check.reason;
      if (check.label !== 'Pass' && !game.inPlay && teamModels[game.sport]) {
        const answer = await teamModels[game.sport].teamPlay({games:[game], boardGames:board.games, books:board.books,
          market:market.type, side:option.id, line:option.line ?? market.line});
        const matched = answer?.related?.find(entry => priceCheckKey(entry) === key && entry.best.odds === odds);
        status = matched && answer.lean === false ? 'Still qualifies as a play.' : 'Pass · The refreshed model did not confirm this exact quote as a play.';
      }
      text = `${origin.best.book.name} ${formatOdds(odds)} · ${moved} · Updated ${timeLabel.format(new Date(checkedAt))} ET. ${status}`;
    }
  } catch { /* The original quote remains available in the card. */ }
  turn.priceChecks.set(key, {text});
  updateChatReply(turn);
}

function oddsRefreshInterval(sport) {
  return state.board.get(sport)?.games.some(game => game.inPlay) ? IN_PLAY_REFRESH_MS : REFRESH_MS;
}

function refreshOddsPage(force = false) {
  if (state.slateRequest) return;
  const sports = slateSports();
  const now = Date.now();
  const oddsDue = sports.filter(sport => force || now - (state.lastRequested.get(sport) ?? 0) >= oddsRefreshInterval(sport));
  const scheduleDue = sports.filter(sport => {
    const fresh = ['available', 'unsupported'].includes(state.schedules.get(sport)?.status);
    return force || now - (state.scheduleRequested.get(sport) ?? 0) >= (fresh ? 15 * 60_000 : REFRESH_MS);
  });
  if (!oddsDue.length && !scheduleDue.length && !force) return;
  const work = Promise.all([
    ...oddsDue.map(async (sport, index) => {
      if (index) await new Promise(resolve => setTimeout(resolve, index * 620));
      await refreshOdds(sport);
    }),
    ...scheduleDue.map(async (sport, index) => {
      state.scheduleRequested.set(sport, now);
      state.scheduleLoading.add(sport);
      try {
        if (index) await new Promise(resolve => setTimeout(resolve, index * 170));
        const schedule = await loadMatchupSchedule(sport, { now, hours: 48 });
        if (schedule.status !== 'unavailable' || !state.schedules.has(sport)) state.schedules.set(sport, schedule);
      } catch {
        // The sportsbook feed still supplies any priced fixtures for this sport.
      } finally {
        state.scheduleLoading.delete(sport);
      }
    }),
  ]);
  state.slateRequest = work;
  refreshView();
  const complete = () => {
    state.slateRequest = null;
    if (state.page !== 'odds') return;
    refreshView();
    if (slateSports().some(sport => !sports.includes(sport))) refreshOddsPage();
  };
  void work.then(complete, complete);
}

function researchData(scope) {
  const boards = scope.map(sport => state.board.get(sport)).filter(Boolean);
  return {
    games: boards.flatMap(({ games }) => games),
    books: [...new Map(boards.flatMap(({ books }) => books.map(book => [book.id, book]))).values()],
    boards,
  };
}

function refreshResearchSources(priority = [], force = false) {
  if (state.researchRequest) return state.researchRequest;
  const ordered = [...new Set([...priority, ...allSports])];
  const sports = ordered.filter(sport => {
    const age = Date.now() - (state.lastRequested.get(sport) ?? 0);
    return force || state.loading.has(sport) || age >= (state.board.has(sport) ? oddsRefreshInterval(sport) : 15_000);
  });
  if (!sports.length && !force) return null;

  const work = Promise.all(sports.map(async (sport, index) => {
    if (index) await new Promise(resolve => setTimeout(resolve, index * 620));
    await refreshOdds(sport);
  }));
  state.researchRequest = work;
  if (state.page === 'research') refreshView();
  void work.finally(() => {
    state.researchRequest = null;
    if (state.page === 'research') refreshView();
  });
  return work;
}

function gamesForTeams(games, teams) {
  return (games ?? []).filter(game => teams.every(team =>
    [game.away?.name, game.home?.name].some(name => sameSlateTeam(name, team.name))));
}

function sideForTeam(game, team) {
  if (sameSlateTeam(game?.away?.name, team?.name)) return 'away';
  if (sameSlateTeam(game?.home?.name, team?.name)) return 'home';
  return null;
}

function teamCardRequest(question, interpretation) {
  const teams = interpretation?.teams ?? [];
  if (!teams.length || teams.length > 2 || interpretation.ambiguity?.length) return null;
  if (teams.some(team => team.sport !== teams[0].sport) || !Object.hasOwn(teamModels, teams[0].sport)) return null;
  const query = String(question ?? '').toLowerCase();
  if (/\b(?:parlay|sgp|props?|payout|stake|\$\s?\d|if i (?:put|bet|risk)|arbitrage|\barb\b)\b/.test(query)) return null;
  if (/\b(?:play|pick|bet|lock) of (?:the )?(?:day|night)\b|\b(?:best bet|top play)\b/.test(query)) return null;
  let market = null;
  if (/\bmoney\s*lines?\b|\bml\b/.test(query)) market = 'moneyline';
  else if (/\bspreads?\b|\bhandicaps?\b|\bpuck lines?\b|\brun lines?\b/.test(query)) market = 'spread';
  else if (/\b(?:game\s+)?totals?\b|\bover\s*under\b/.test(query)) market = 'total';
  const signed = query.match(/(?:^|[^\d])([+-−]\d+(?:\.\d+)?)(?!\d)/);
  const line = signed ? Number(signed[1].replace('−', '-')) : null;
  if (line != null && !market) market = Math.abs(line) <= 60 ? 'spread' : 'total';
  return { sport: teams[0].sport, teams, market, line };
}

function selectionForFollowUp(game, follow) {
  if (follow.kind === 'books' || follow.kind === 'qualify' || follow.kind === 'live' || follow.kind === 'risk' || follow.kind === 'injuries') {
    const market = (game.markets || []).find((item) => item.id === follow.marketId)
      || (game.markets || []).find((item) => (item.options || []).some((option) => option.id === follow.optionId));
    const option = market?.options?.find((item) => item.id === follow.optionId) || market?.options?.[0];
    return market && option ? { market, option } : null;
  }
  const type = follow.kind === 'moneyline' ? 'moneyline' : 'spread';
  const markets = (game.markets || []).filter((item) => item.type === type);
  const side = ['home', 'away'].includes(follow.side) ? follow.side : null;
  const market = (side && markets.find((item) => item.options?.some((option) => option.id === side))) || markets[0];
  const option = market?.options?.find((item) => item.id === side) || market?.options?.[0];
  return market && option ? { market, option } : null;
}

function bestSportsbookPrice(option, books) {
  const draft = (books || []).find((book) => book.id === 'draftkings' || /draft\s*kings/i.test(book.name || ''));
  const odds = Number(option?.odds?.[draft?.id]);
  if (draft && Number.isFinite(odds)) {
    const decimal = odds > 0 ? 1 + odds / 100 : 1 + 100 / Math.abs(odds);
    return { book: draft, odds, decimal };
  }
  return liveBestPrice(option, books);
}

async function replyOnSelection(game, found, bookList, follow, board) {
  const best = bestSportsbookPrice(found.option, bookList);
  const focus = follow.kind;
  const posted = best ? { game, market: found.market, option: found.option, best } : null;
  const line = Number(found.option.line ?? found.market.line);
  const side = ['home', 'away', 'over', 'under'].includes(found.option.id) ? found.option.id : null;
  if (found.market.type !== 'player-prop' && teamModels[game.sport]) {
    const answer = await teamModels[game.sport].teamPlay({
      games: [game],
      boardGames: board?.games?.length ? board.games : [game],
      books: bookList,
      market: found.market.type,
      side,
      line: found.market.type === 'moneyline' || !Number.isFinite(line) ? null : line,
    });
    const matched = answer?.related?.[0];
    const same = matched?.market?.type === found.market.type && matched?.option?.id === found.option.id;
    if (same) return { ...answer, replyFocus: focus };
  }
  const label = found.option.label || 'That line';
  const bookName = best?.book?.name;
  const summary = best
    ? `${label} is still posted at ${bookName} ${formatOdds(best.odds)}.`
    : `${label} is not posted on the current board.`;
  return {
    title: focus === 'injuries' ? 'Injuries' : focus === 'risk' ? 'Risk vs reward' : 'Line check',
    summary,
    lean: true,
    related: posted ? [posted] : [],
    replyFocus: focus,
    points: [],
  };
}

async function runFollowUp(follow, { games, books, boards }) {
  const game = (games || []).find((item) => item.id === follow.gameId);
  if (!game) {
    return { title: 'Matchup unavailable', summary: 'That matchup is no longer on the current board.', related: [], followUp: follow.kind };
  }
  const board = boards.find((item) => item.sport === game.sport);
  const bookList = board?.books?.length ? board.books : books;
  const found = selectionForFollowUp(game, follow);
  const marketName = follow.kind === 'moneyline' ? 'moneyline' : follow.kind === 'spread' ? 'spread' : 'line';
  if (!found) {
    const title = marketName === 'line' ? 'Line not posted' : `${marketName[0].toUpperCase()}${marketName.slice(1)} not posted`;
    return { title, summary: `${game.away.name} vs ${game.home.name} does not have that ${marketName} posted.`, related: [], followUp: follow.kind };
  }
  if (follow.kind === 'books') {
    const best = bestSportsbookPrice(found.option, bookList);
    return {
      ...compareBooksAnswer(game, found.market, found.option, bookList),
      related: best ? [{ game, market: found.market, option: found.option, best }] : [],
      followUp: 'books',
    };
  }
  if (follow.kind === 'live' || follow.kind === 'risk' || follow.kind === 'injuries') {
    return replyOnSelection(game, found, bookList, follow, board);
  }
  if (follow.kind === 'qualify') {
    const report = sideThreshold(game, bookList, found.market, found.option);
    const best = bestSportsbookPrice(found.option, bookList);
    return {
      title: 'Qualifying price',
      summary: `${found.option.label}. ${report.summary}`,
      points: report.points,
      modelLabel: 'Games model',
      modelProbability: report.fair,
      lean: false,
      note: '',
      related: best ? [{
        game, market: found.market, option: found.option, best,
        modelProbability: report.fair,
        playableText: report.threshold != null ? `Playable down to ${formatOdds(report.threshold)}` : '',
        reason: report.summary,
      }] : [],
      followUp: 'qualify',
    };
  }
  if (!teamModels[game.sport]) {
    return { title: 'Line not posted', summary: 'That sport is outside the games model.', related: [] };
  }
  const side = ['home', 'away'].includes(found.option.id) ? found.option.id : null;
  const answer = await teamModels[game.sport].teamPlay({
    games: [game],
    boardGames: board?.games?.length ? board.games : [game],
    books: bookList,
    market: found.market.type,
    side,
  });
  if (answer?.related?.[0]?.market?.type === found.market.type) return answer;
  const name = found.market.type === 'spread' ? 'spread' : 'moneyline';
  return {
    title: name === 'spread' ? 'Spread not posted' : 'Moneyline not posted',
    summary: `${game.away.name} vs ${game.home.name} does not have a DraftKings ${name} for that side.`,
    related: [],
  };
}

function oddsGameCopies(boards) {
  return (boards || []).flatMap(board => (board.games || []).map(game => ({
    ...game,
    markets: (game.markets || []).map(market => ({ ...market, options: market.options })),
  })));
}

function mergePropMarkets(games, propGames) {
  const pool = games.map(game => ({ ...game, markets: [...(game.markets || [])] }));
  for (const propGame of propGames) {
    const host = pool.find(game => game.sport === propGame.sport
      && sameScheduledTeams(game.away, propGame.away, game.sport)
      && sameScheduledTeams(game.home, propGame.home, game.sport));
    if (!host) {
      pool.push(propGame);
      continue;
    }
    const ids = new Set(host.markets.map(market => market.id));
    host.markets.push(...propGame.markets.filter(market => !ids.has(market.id) && market.type === 'player-prop' && market.main !== false && !market.alt && !market.yes));
  }
  return pool;
}

async function enrichPropAnswer(answer) {
  const entry = answer?.related?.[0];
  const market = entry?.market;
  if (market?.type !== 'player-prop' || !market.athleteId) return answer;
  const path = propLogPath(entry.game?.sport);
  let rows = [];
  let status = '';
  let loaded = false;
  if (path) {
    try {
      const log = await fetchPlayerGameLog(entry.game.sport, market.athleteId, { stat: market.stat, opponent: market.opponent });
      rows = rowsFromPlayerLog(log, market.stat, market.opponent);
      loaded = Boolean(log?.payload) || rows.length > 0;
    } catch (error) {
      status = error?.message || 'ESPN game log is unavailable for this player.';
    }
  }
  const over = market.options?.find(item => item.id === 'over');
  const under = market.options?.find(item => item.id === 'under');
  const prop = {
    key: entry.pickKey,
    player: market.player,
    team: market.team,
    teamCode: market.teamCode,
    opponent: market.opponent,
    opponentCode: market.opponentCode,
    position: market.position,
    home: market.home,
    homeName: entry.game?.home?.name,
    away: entry.game?.away?.name,
    stat: market.stat,
    statLabel: market.statLabel,
    kind: market.kind,
    line: market.line,
    over: over?.odds?.draftkings,
    under: under?.odds?.draftkings,
    sport: entry.game?.sport,
    league: entry.game?.league,
    spread: market.spread,
    injury: market.injury,
    eventId: String(entry.game?.id || '').split(':').at(-1),
    athleteId: market.athleteId,
    startsAt: entry.game?.startsAt,
    inPlay: entry.game?.inPlay,
    quotedAt: entry.game?.bookmakerUpdates?.draftkings,
    boardFetchedAt: entry.game?.fetchedAt,
  };
  const read = ratePropPick(prop, rows);
  const notes = playerResearchNotes({ prop: { ...prop, side: read.side }, rows, logLoaded: loaded });
  const rest = (answer.related || []).slice(1);
  answer.related = [toPropEntry(prop, read, { notes, status }), ...rest];
  answer.modelProbability = read.pSide;
  answer.stars = read.stars;
  const caseLine = [...notes.support, ...notes.risks].slice(0, 2);
  if (caseLine.length) {
    answer.points = [...new Set([...(answer.points || []), ...caseLine])].slice(0, 4);
    answer.summary = `${answer.summary} ${caseLine.join(' ')}`.replace(/\s+/g, ' ').trim();
  }
  return answer;
}

function looksLikePlayerName(question) {
  const query = String(question || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = query.split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 4) return '';
  if (/\b(?:best|prop|props|play|plays|odds|spread|total|moneyline|underdog|value|tonight|today|parlay|show|all|game|games)\b/.test(query)) return '';
  return query;
}

async function answerPropQuestion(question, books, boards) {
  const intent = parseAsk(question);
  const named = !intent ? looksLikePlayerName(question) : '';
  if (!intent && !named) return null;
  if (intent && intent.market !== 'prop') return null;
  const sports = named ? ['nba', 'nfl', 'nhl', 'ncaab'] : researchPropSports(intent || {});
  await Promise.all(sports.map(sport => refreshProps(sport)));
  if (named) {
    const props = sports.flatMap(sport => state.propBoards.get(sport)?.props || []);
    const hit = props.some(prop => {
      const player = String(prop.player || '').toLowerCase();
      return player === named || player.endsWith(` ${named}`) || player.startsWith(`${named} `) || named.endsWith(` ${player.split(' ').at(-1)}`);
    });
    if (!hit) return null;
  }
  const propGames = sports.flatMap(sport => gamesFromPropBoard(state.propBoards.get(sport)));
  const fresh = (boards || []).filter(board => {
    const age = Date.now() - Date.parse(board.fetchedAt);
    return Number.isFinite(age) && age <= 300_000;
  });
  const pool = mergePropMarkets(oddsGameCopies(fresh), propGames);
  if (!pool.some(game => (game.markets || []).some(market => market.type === 'player-prop'))) {
    return {
      title: 'No live main line',
      summary: 'No live main line is posted for that player yet. Their team is not on today\'s slate, or DraftKings has not posted a two-way main line.',
      related: [],
    };
  }
  const answer = await teamModels.nba.ask(question, { games: pool, books, player: named });
  return enrichPropAnswer(answer) || {
    title: 'No live main line',
    summary: 'No live main line is posted for that player yet.',
    related: [],
  };
}

function resolveResearchTurn(turn, previousAnswer, offline, forecast, skipPropName = false) {
  const loaded = researchData(allSports);
  const { books } = loaded;
  turn.books = books;
  const interpretation = interpretResearch(turn.question, { games: loaded.games, books });
  const spoken = interpretation.question;
  const question = parseReplyFollowUp(turn.question) === 'ideas' || parseReplyFollowUp(spoken) === 'ideas'
    ? 'top 3 plays' : spoken;
  const day = resolveQuestionDay(question);
  const games = day ? gamesForQuestion(loaded.games, question).games : loaded.games;
  const boards = day ? loaded.boards.map((board) => ({
    ...board,
    games: (board.games || []).filter((game) => games.some((item) => item.id === game.id && item.sport === game.sport)),
  })) : loaded.boards;
  const finish = (answer) => {
    const base = answer || analyzeResearch(question, { games, books, previousAnswer, interpretation });
    turn.answer = base && day ? { ...base, dayLabel: base.dayLabel || day.label } : base;
    const quotedSports = new Set((turn.answer?.related ?? []).map(({ game }) => game.sport));
    const requestedSports = quotedSports.size ? quotedSports : new Set(interpretation.sports);
    turn.snapshot = loaded.boards
      .filter(({ sport }) => !requestedSports.size || requestedSports.has(sport))
      .map(({ fetchedAt }) => fetchedAt).sort()[0] ?? null;
  };
  const previousEntry = previousMatchup(previousAnswer) ?? previousAnswer?.focusMatchupEntry;
  const chipKind = turn.followUp?.kind || parseChipQuestion(question) || parseReplyFollowUp(question);
  const chip = turn.followUp?.kind ? turn.followUp : chipKind && previousEntry?.game?.id ? {
    kind: chipKind,
    gameId: previousEntry.game.id,
    marketId: previousEntry.market?.id,
    optionId: previousEntry.option?.id,
    side: previousEntry.option?.id,
  } : null;
  if (chip?.kind) return runFollowUp(chip, loaded).then(finish);
  const follow = matchupFollowUp(question, interpretation, previousEntry);
  if (follow) {
    const previous = follow.entry;
    turn.focusMatchup = previous.game;
    if (follow.odds !== undefined) {
      const check = comparePrice(previous, follow.odds);
      finish({ title: 'Price check', summary: `${previous.option.label} at ${formatOdds(follow.odds)} · ${check.label}. ${check.reason}`,
        points: [`Hypothetical price. Break-even ${asPercent(check.breakEven, 1)}.${check.playableAt !== null ? ' Earlier playable price: ' + formatOdds(check.playableAt) + '.' : ''}`],
        related: [], focusMatchupEntry: previous });
      return;
    }
    const board = boards.find(item => item.sport === previous.game.sport);
    const age = Date.now() - Date.parse(board?.fetchedAt);
    const game = board?.games.find(item => item.id === previous.game.id || sameScheduledMatchup(item, previous.game));
    if (game && age >= -60_000 && age < 300_000 && teamModels[game.sport]) {
      return teamModels[game.sport].teamPlay({ games: [game], boardGames: board.games, books, market: follow.market }).then(finish);
    }
    finish({ title: 'Current prices unavailable', summary: 'I remembered the matchup, but could not verify a fresh line for it.', related: [], focusMatchupEntry: previous });
    return;
  }
  if (!skipPropName && !offline && !/\b(?:prediction markets?|polymarket|kalshi)\b/i.test(question)) {
    const asked = parseAsk(question);
    if (asked?.market === 'prop' || (!asked && looksLikePlayerName(question))) {
      return answerPropQuestion(question, books, boards).then(result => {
        if (result) {
          finish(result);
          return;
        }
        if (asked?.market === 'prop') {
          finish({
            title: 'No live main line',
            summary: 'No live main line is posted for that player yet. Their team is not on today\'s slate, or DraftKings has not posted a two-way main line.',
            related: [],
          });
          return;
        }
        return resolveResearchTurn(turn, previousAnswer, offline, forecast, true);
      });
    }
  }
  if (!offline && parseAsk(question) && !/\b(?:prediction markets?|polymarket|kalshi)\b/i.test(question)) {
    const recent = boards.filter(board => {
      const age = Date.now() - Date.parse(board.fetchedAt);
      return Number.isFinite(age) && age <= 300_000;
    });
    if (!recent.length) {
      finish({ title: 'Current model prices unavailable', summary: 'Verdict needs a recent odds snapshot to rank today’s picks.', related: [] });
      return;
    }
    const pool = recent.flatMap(board => board.games || []);
    if (day && !pool.length) {
      finish({ title: day.label, summary: `No priced matchups on the board for ${day.label}.`, related: [] });
      return;
    }
    return teamModels.nba.ask(question, {
      games: pool,
      books,
    }).then(answer => {
      finish(answer || {
        title: 'No matching play',
        summary: 'Verdict could not match that to a posted line.',
        related: [],
      });
    });
  }
  if (forecast && !interpretation.ambiguity?.length) {
    const sport = interpretation.sports[0] ?? researchScope(question)[0] ?? turn.priority[0] ?? 'nba';
    return answerForecast(question, { games, sport }).then(finish);
  }
  const card = !offline ? teamCardRequest(question, interpretation) : null;
  if (card) {
    const board = boards.find(snapshot => snapshot.sport === card.sport);
    const priceAge = Date.now() - Date.parse(board?.fetchedAt);
    const matching = gamesForTeams(board?.games, card.teams)
      .sort((left, right) => String(left.startsAt).localeCompare(String(right.startsAt)));
    if (Number.isFinite(priceAge) && priceAge <= 300_000 && matching.length) {
      const game = matching[0];
      const side = card.teams.length === 1 && card.market && card.market !== 'total'
        ? sideForTeam(game, card.teams[0]) : null;
      return teamModels[card.sport].teamPlay({
        games: [game], boardGames: board.games, books, market: card.market, side, line: card.line,
      }).then(answer => {
        finish(answer);
      });
    }
  }
  return finish(offline);
}

async function openResearch(question, { fromComposer = false, focusComposer = false, followUp = null } = {}) {
  const clean = question.trim().slice(0, 300);
  if (!clean) {
    if (state.page !== 'research') choosePage('research', { focus: true });
    return;
  }

  const prior = state.chat.at(-1);
  const known = researchData(allSports);
  const interpretation = interpretResearch(clean, { games: known.games, books: known.books });
  const query = interpretation.question;
  const priority = [...new Set([...interpretation.sports, ...researchScope(query), state.sport])];
  const turn = { id: ++state.nextMessageId, question: clean, answer: null, snapshot: null, priority, researchStage: 'Checking live odds…', followUp };
  const offline = answerWithoutOdds(query, prior?.answer, interpretation);
  const forecast = !offline && !interpretation.ambiguity?.length && isForecastQuestion(query);
  const pending = !offline && !interpretation.ambiguity?.length ? refreshResearchSources(priority) : null;
  if (pending || prior?.ready || forecast) {
    turn.ready = (async () => {
      try {
        await Promise.all([prior?.ready, pending]);
        await resolveResearchTurn(turn, prior?.answer, offline ?? answerWithoutOdds(query, prior?.answer, interpretation), forecast);
      } catch (error) {
        console.warn('Research search failed', error.message);
        turn.answer = { title: 'Could not complete the search', summary: 'Please try the question again.', points: [], related: [] };
      }
    })();
  } else {
    const lookup = resolveResearchTurn(turn, prior?.answer, offline, false);
    if (lookup) turn.ready = lookup;
  }

  const indicatorVisible = new Promise(resolve => setTimeout(resolve, 200));
  state.chat.push(turn);
  if (state.chat.length > 20) state.chat.shift();
  if (fromComposer) state.draft = '';

  const log = state.page === 'research' ? $app.querySelector('#chat-log') : null;
  if (log) {
    $app.querySelector('.chat-empty')?.remove();
    log.insertAdjacentHTML('beforeend', chatTurn(turn));
    if (log.children.length > 20) log.firstElementChild.remove();
    const input = $app.querySelector('#research-question');
    if (fromComposer) {
      input.value = '';
      resizeComposer(input);
      $app.querySelector('.chat-send').disabled = true;
    }
    if (fromComposer || focusComposer) input.focus({ preventScroll: true });
    scrollChat();
    updateReplyPills();
  } else {
    choosePage('research', { focus: true });
  }

  try {
    await turn.ready;
    const games = [...new Map(matchupEntries(turn.answer?.related)
      .map(({ game }) => [matchupContextKey(game), game])).values()];
    if (games.length) {
      turn.researchStage = 'Checking team form and injuries…';
      updateChatReply(turn);
      await Promise.allSettled(games.slice(0, 8).map(game => refreshMatchupContext(turn, game)));
    }
  } catch (error) {
    console.warn('Verdict research failed', error.message);
    turn.answer ??= { title: 'Research unavailable', summary: 'Could not complete the research. Please try again.', related: [] };
  } finally {
    turn.ready = null;
    await indicatorVisible;
    turn.researchStage = null;
    updateChatReply(turn);
  }
}

function refreshModelSlates(force = false) {
  for (const sport of ['nba', 'nfl']) {
    const age = Date.now() - (state.lastRequested.get(sport) ?? 0);
    if (force || age >= oddsRefreshInterval(sport)) void refreshOdds(sport);
  }
}

const comparison = { runs: [], mode: 'forward', show: 'bets', loading: null, notice: '' };

function comparisonStatus(message) {
  const latest = comparison.runs.reduce((time, run) =>
    run.mode === 'forward' ? Math.max(time, Date.parse(run.time)) : time, 0);
  return latest ? message + ' Last recorded slate update ' + new Intl.DateTimeFormat('en-US', { month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZone:'America/New_York' }).format(latest) + ' ET' + '.' : message;
}

function loadModelComparison(force = false) {
  if (comparison.loading || !force && Date.now() - (comparison.checkedAt ?? 0) < 120_000) return;
  comparison.checkedAt = Date.now();
  comparison.loading = (async () => {
    try {
      const response = await fetch('/api/model-ledger', { signal: AbortSignal.timeout(9000) });
      if (!response.ok) throw new Error();
      comparison.runs = readComparison(await response.json());
      comparison.notice = comparisonStatus('Synced from the private GitHub ledger.');
    } catch {
      if (!comparison.runs.length && !comparison.imported) {
        try {
          const seed = await fetch('./model-comparison-seed.json');
          if (!seed.ok) throw new Error();
          comparison.runs = readComparison(await seed.json());
        } catch { /* Report unavailable below. */ }
      }
      comparison.notice = comparison.runs.length ? comparisonStatus('Showing saved results. Live ledger sync is unavailable.') : 'Comparison results are unavailable.';
    }
  })().finally(() => {
    comparison.loading = null;
    if (state.page === 'models') render();
  });
}

function refreshModelPage(force = false) {
  loadModelComparison(force);
  if (selectedModel === 'props') return;
  const sports = selectedModel === 'all'
    ? MODEL_SPORTS.filter(id => id !== 'mma' && id !== 'tennis')
    : [selectedModel];
  modelWork += 1;
  const pending = (async () => {
    try {
      for (const sport of sports) {
        const board = state.board.get(sport);
        if (!board || force) void refreshOdds(sport);
        if (board) await teamModels[sport].recordSlate({ games: board.games, books: board.books }, force);
        else await teamModels[sport].refresh(force);
      }
    } finally {
      modelWork -= 1;
    }
  })();
  render();
  void pending.then(() => {
    if (state.page === 'models' && selectedModel !== 'props') syncLedger('model');
  });
}

function modelUnits(profit, loss) {
  const net = profit - loss;
  return `<div><dt>Profit</dt><dd class="model-won">+${profit.toFixed(2)}u</dd></div>
    <div><dt>Loss</dt><dd class="model-lost">${loss ? '−' : ''}${loss.toFixed(2)}u</dd></div>
    <div><dt>Net P&amp;L</dt><dd class="${net > 0 ? 'model-won' : net < 0 ? 'model-lost' : ''}">${net > 0 ? '+' : ''}${net.toFixed(2)}u</dd></div>`;
}

function propsModelPage() {
  const { data, error, pending } = propStudy;
  const tests = data?.backtest ?? [];
  const picks = data?.picks ?? savedPropPicks();
  const { profit, loss } = summarizeUnits(picks);
  const form = `<form id="prop-model-form" class="model-prop-form">
    <label>ESPN player URL or ID<input name="player" required value="${e(propInput.player)}" placeholder="3975"></label>
    <label>Stat<select name="stat">${Object.entries(PROP_STATS).map(([key, name]) =>
      `<option value="${key}"${propInput.stat === key ? ' selected' : ''}>${e(name)}</option>`).join('')}</select></label>
    <label>Line<input name="line" type="number" min="0.5" max="199.5" step="1" required value="${e(propInput.line)}"></label>
    <label>American odds (optional)<input name="odds" inputmode="numeric" value="${e(propInput.odds)}" placeholder="-110"></label>
    <div class="model-prop-actions"><button class="button primary" type="submit"${pending ? ' disabled' : ''}>Evaluate</button></div>
  </form>`;
  const summary = data ? `<p><a href="https://www.espn.com/nba/player/gamelog/_/id/${data.id}" target="_blank" rel="noopener noreferrer">ESPN player game log</a>
    · ${e(PROP_STATS[data.stat])} ${data.line} · Over ${asPercent(data.estimate.over, 1)} · Under ${asPercent(1 - data.estimate.over, 1)}
    · ${data.estimate.average.toFixed(1)} average across ${data.estimate.sample} games</p>` : '';
  return `<section class="panel model-panel"><h2>NBA player props</h2>
    <p>Shadow mode. The player-case model reads the game log, then anchors to the two-way price when both sides are posted. Nothing here is a live pick, and NBA points are never published.</p>
    ${form}<p role="status">${e(pending ? 'Loading ESPN game logs…' : error || data?.tracking || '')}</p>${summary}</section>
    ${renderModelCalendar(modelCalendar, picks.map(pick => ({ ...pick, label: `Player ${pick.player} · ${PROP_STATS[pick.stat]} ${pick.side} ${pick.line}` })), 'NBA player props')}
    <div class="model-grid model-prop-results">
    <section class="panel model-panel"><h2>Backtest</h2><p>Tests the entered line using earlier games only. Historical prices are unavailable.</p>
    <dl><div><dt>Games</dt><dd>${tests.length}</dd></div><div><dt>Accuracy</dt><dd>${tests.length ? asPercent(tests.filter(row => row.result === 'Won').length / tests.length, 1) : '—'}</dd></div></dl>
    ${tests.length ? `<div class="model-table" tabindex="0" aria-label="Prop backtest"><table><thead><tr><th>Game</th><th>Pick</th><th>Actual</th><th>Result</th></tr></thead>
    <tbody>${tests.toReversed().map(row => `<tr><td>${e(row.opponent)}<small>${dateLabel.format(row.starts)}</small></td><td>${row.side} ${data.line}</td><td>${row.value}</td><td>${row.result}</td></tr>`).join('')}</tbody></table></div>` : ''}</section>
    <section class="panel model-panel"><h2>Forward test</h2><p>Graded from ESPN appearances when you check the player again. Unit P&amp;L uses one unit per pick with a recorded price.</p>
    <dl>${modelUnits(profit, loss)}</dl>
    ${picks.length ? `<div class="model-table" tabindex="0" aria-label="Tracked props"><table><thead><tr><th>Selection</th><th>Odds</th><th>Result</th></tr></thead>
    <tbody>${picks.map(row => `<tr><td><a href="https://www.espn.com/nba/player/gamelog/_/id/${row.player}" target="_blank" rel="noopener noreferrer">Player ${row.player}</a><small>${e(PROP_STATS[row.stat])} · ${e(row.side)} ${row.line}</small></td><td>${e(formatOdds(row.odds))}</td><td>${e(row.result ?? 'Pending')}${Number.isFinite(row.actual) ? ` · ${row.actual}` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}</section></div>`;
}

function ensureLedgerMonth(scope) {
  if (!ledgerView[scope].month) ledgerView[scope].month = pacificDayKey(Date.now()).slice(0, 7);
  return ledgerView[scope].month;
}

function syncLedger(scope) {
  if (scope !== 'model' || state.page !== 'models') return;
  render();
  const open = ledgerView.open;
  if (!open || open.scope !== 'model') return;
  if (open.missed) openMissedDay(open.missed);
  else if (open.day) openModelDay(open.day);
}

function playVisible(play) {
  const filter = ledgerView.model.filter;
  const track = ledgerView.model.track;
  const verdictOk = filter === 'all' || (filter === 'pass' ? play.verdict === 'avoid' || play.verdict === 'none' || play.verdict === 'pass' : play.verdict === filter || (filter === 'good' && play.verdict === 'qualified'));
  const trackOk = track === 'all'
    || (track === 'main' && play.verdict === 'good' && play.ms !== 'model' && play.ms !== 'coord')
    || (track === 'model' && play.ms === 'model')
    || (track === 'coord' && play.ms === 'coord');
  return verdictOk && trackOk;
}

function activeLearning() {
  if (selectedModel === 'all' || selectedModel === 'props') return teamModels.all;
  return teamModels[selectedModel];
}

function syncedModelPlays() {
  const sport = selectedModel === 'all' || selectedModel === 'props' ? '' : selectedModel;
  const ledger = comparison.runs
    .filter(run => !sport || run.sport === sport)
    .flatMap(run => run.picks || []);
  return mergeModelPlays(activeLearning().snapshot().evaluations, ledger);
}

function modelDayPlays(day) {
  return syncedModelPlays().filter(play => ledgerDayKey(play) === day && playVisible(play));
}

function modelPlayCard(row) {
  const resultClass = row.result === 'Won' ? 'model-won' : row.result === 'Lost' ? 'model-lost' : '';
  const tone = row.decision === 'Bet' ? 'is-qualified' : 'is-pass';
  const probability = row.probability == null ? '—' : asPercent(row.probability, 1);
  const stars = row.stars == null ? '—' : `${row.stars}/5`;
  return `<article class="ledger-play ${resultClass}">
    <div class="ledger-play-top"><strong>${e(row.line)}</strong><span class="ledger-verdict ${tone}">${e(row.decision)}</span></div>
    <p>${e(row.model)}${selectedModel === 'all' && row.sport ? ` · ${e(String(row.sport).toUpperCase())}` : ''}${row.away && row.home ? ` · ${e(row.away)} at ${e(row.home)}` : ''}</p>
    <dl>
      <div><dt>DraftKings</dt><dd>${e(row.line)}</dd></div>
      <div><dt>Model probability</dt><dd>${e(probability)} · ${e(stars)}</dd></div>
      <div><dt>Decision</dt><dd>${e(row.decision)}</dd></div>
      <div><dt>Model</dt><dd>${e(row.model)}</dd></div>
      <div><dt>Result</dt><dd class="${resultClass}">${e(row.result)}</dd></div>
      <div><dt>Units</dt><dd class="${resultClass}">${e(row.unitsText)}</dd></div>
    </dl>
  </article>`;
}

function openModelDay(day) {
  const plays = modelDayPlays(day);
  const rows = dayDrillDown(plays, day);
  const line = summaryLabel(summarizeModelPlays(plays)).line;
  ledgerView.open = { scope: 'model', day };
  showDialog(dayTitle(day), `<p class="ledger-day-summary" data-cal-line="${e(line)}">${e(line)}</p>
    <div class="ledger-plays">${rows.map(modelPlayCard).join('') || '<p>No recorded picks for this day.</p>'}</div>`);
}

function openMissedDay(day) {
  ledgerView.open = { scope: 'model', missed: day };
  showDialog(dayTitle(day), `<p class="ledger-day-summary" data-cal-line="No record">No record</p>
    <p>This day was not saved. Verdict writes model evaluations in this browser when the odds board loads, and it does not run a server schedule. A day the app stayed closed, or never finished loading the board, cannot be reconstructed.</p>`);
}

function modelLedgerHtml() {
  const snap = activeLearning().snapshot();
  const month = ensureLedgerMonth('model');
  const today = pacificDayKey(Date.now());
  const filter = ledgerView.model.filter;
  const sport = selectedModel === 'all' || selectedModel === 'props' ? '' : selectedModel;
  const merged = syncedModelPlays();
  const visible = merged.filter(playVisible);
  const groups = new Map();
  for (const play of visible) {
    const day = ledgerDayKey(play);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(play);
  }
  const evaluationDays = new Set(merged.map(play => ledgerDayKey(play)).filter(Boolean));
  for (const run of comparison.runs) {
    if (sport && run.sport !== sport) continue;
    if (run.quoted > 0) {
      const day = pacificDayKey(Date.parse(run.time));
      if (day) evaluationDays.add(day);
    }
  }
  const days = {};
  const monthPlays = [];
  for (const [day, plays] of groups) {
    if (!day.startsWith(month)) continue;
    const summary = summarizeModelPlays(plays);
    if (!summary.count) continue;
    days[day] = { summary };
    monthPlays.push(...plays);
  }
  for (const day of missedDays(month, snap.coverage, evaluationDays, today)) days[day] = { missed: true };
  if (filter === 'good') {
    for (const day of evaluationDays) {
      if (day.startsWith(month) && !days[day]) days[day] = { noBets: true };
    }
  }
  const counts = {
    all: merged.length,
    good: merged.filter(play => decisionOf(play) === 'Bet').length,
    watch: merged.filter(play => decisionOf(play) === 'Watch').length,
    pass: merged.filter(play => decisionOf(play) === 'Pass').length,
  };
  return renderLedgerCalendar({
    scope: 'model',
    title: 'Model Learning calendar',
    note: 'Settled and pending picks come from the synced model ledger and merge with evaluations saved in this browser. Days are Pacific game dates. One unit per priced decision. Watch and pass returns are hypothetical.',
    monthKey: month,
    todayKey: today,
    openDay: ledgerView.open?.scope === 'model' ? ledgerView.open.day || ledgerView.open.missed : '',
    days,
    periodSummary: monthPlays.length ? summarizeModelPlays(monthPlays) : null,
    filters: [
      ['all', `All evaluated · ${counts.all}`, filter === 'all'],
      ['good', `BET · ${counts.good}`, filter === 'good'],
      ['watch', `Watch · ${counts.watch}`, filter === 'watch'],
      ['pass', `Avoid / pass · ${counts.pass}`, filter === 'pass'],
    ],
  });
}

function handleLedgerClick(button) {
  const scope = button.dataset.calScope;
  if (scope !== 'model' || !ledgerView.model) return false;
  if (button.dataset.calNav) {
    ledgerView.model.month = shiftMonth(ensureLedgerMonth('model'), button.dataset.calNav === 'next' ? 1 : -1);
    render();
    return true;
  }
  if (button.dataset.calTrack) {
    ledgerView.model.track = button.dataset.calTrack;
    render();
    if (ledgerView.open?.scope === 'model' && ledgerView.open.day) openModelDay(ledgerView.open.day);
    return true;
  }
  if (button.dataset.calFilter) {
    ledgerView.model.filter = button.dataset.calFilter;
    render();
    if (ledgerView.open?.scope === 'model' && ledgerView.open.day) openModelDay(ledgerView.open.day);
    return true;
  }
  if (button.dataset.calDay) {
    openModelDay(button.dataset.calDay);
    return true;
  }
  if (button.dataset.calMissed) {
    openMissedDay(button.dataset.calMissed);
    return true;
  }
  return false;
}

function modelDiagnostics(learning, evaluations) {
  const open = $app.querySelector('#model-diagnostics')?.open;
  return `<details class="panel model-panel model-method" id="model-diagnostics"${open ? ' open' : ''}>
    <summary>Learner, specialist tracks &amp; ratings</summary>
    <div class="model-stack">
      ${evaluations ? renderStarPerformance(evaluations) : ''}
      ${renderLearningPanels(learning)}
    </div>
  </details>`;
}

function modelPage() {
  const tabs = `<div class="chips model-tabs" aria-label="Model">${[['all', 'All Sports'], ...MODEL_SPORTS.map(sport => [sport, TEAM_MODELS[sport].label]), ['props', 'Props shadow']]
    .map(([key, label]) => `<button class="chip ${selectedModel === key ? 'active' : ''}" data-model="${key}" aria-pressed="${selectedModel === key}">${label}</button>`).join('')}</div>`;
  const heading = pageTitle('Model Learning', 'Fair line, auto-learner, and every evaluated play') + tabs;
  if (selectedModel === 'props') return `${heading}<div class="model-stack">${propsModelPage()}${modelDiagnostics(teamModels.all.snapshot().learning)}</div>`;
  const sportSnaps = selectedModel === 'all'
    ? MODEL_SPORTS.map(id => teamModels[id].snapshot())
    : [teamModels[selectedModel].snapshot()];
  const error = sportSnaps.map(snap => snap.error).find(Boolean) || '';
  const lastLoaded = Math.max(0, ...sportSnaps.map(snap => snap.lastLoaded || 0));
  const model = activeLearning().snapshot();
  const label = selectedModel === 'all' ? 'All sports' : TEAM_MODELS[selectedModel].label;
  const busy = modelWork > 0 || sportSnaps.some(snap => snap.pending);
  const track = ledgerView.model.track;
  const trackChips = [['all', 'All tracks'], ['main', 'Main Game Picks'], ['model', 'Model-only'], ['coord', 'Coordinator']]
    .map(([key, name]) => `<button type="button" class="chip${track === key ? ' active' : ''}" data-cal-scope="model" data-cal-track="${key}" aria-pressed="${track === key}">${name}</button>`).join('');
  return `${heading}<div class="model-stack">
    <div class="model-toolbar"><p role="status">${busy ? 'Loading model results…' : error ? e(error)
      : lastLoaded ? `ESPN results checked ${timeLabel.format(new Date(lastLoaded))} ET` : 'Waiting for the odds board'}</p>
      <button type="button" class="button compact" data-action="refresh-model"${busy ? ' disabled' : ''}>${icon('refresh')} Refresh results</button></div>
    <div class="chips model-tabs" aria-label="Which track to show on the calendar">${trackChips}</div>
    ${modelLedgerHtml()}
    ${renderComparison(comparison.runs, comparison.mode, comparison.show, selectedModel, comparison.notice, {
      matched: $app.querySelector('#model-matched')?.open,
      calibration: $app.querySelector('#model-probability-calibration')?.open,
    })}
    ${modelDiagnostics(model.learning, model.evaluations)}
    <details class="panel model-panel model-method"><summary>How this model decides</summary><p>${e(label)} ${selectedModel === 'all' ? 'combines every sport the games model grades.' : 'prices come from sportsbooks only.'} DraftKings is the bet and the grade. Pinnacle, when it posts both sides, is the fair line and is not a place to bet. A pick has to clear −150, the fair-line edge, and one pick per game. Model-only and coordinator plays are capped at eight per Pacific day and keep their own records. Props stay in shadow. Coordinator and totals start suspended. Only a side that clears every strict check is recorded as a Bet. Watches, leans, and passes stay watches, leans, and passes.</p></details>
  </div>`;
}

function render() {
  const page = state.page;
  const previousThread = $app.querySelector('#chat-thread');
  const scrollTop = previousThread?.scrollTop;
  for (const details of previousThread?.querySelectorAll?.('[data-chat-details]') ?? []) {
    const turn = state.chat.find(item => item.id === Number(details.dataset.chatDetails));
    if (turn) rememberChatDisclosure(turn, details);
  }
  const body = ({
    odds, research, models: modelPage,
  })[page]();
  const chat = page === 'research';
  const heading = chat
    ? `<h1 id="chat-title">Verdict</h1><span class="chat-note chat-sr-only">${e(chatNote())}</span>`
    : `<div class="crumb"><span class="crumb-root">Workspace</span><span aria-hidden="true" class="separator">/</span><strong>${pageLabels[page]}</strong></div>`;
  const refresh = chat
    ? `<button class="button compact chat-refresh" type="button" data-action="refresh" aria-label="Refresh every odds source" title="Refresh every odds source"${state.researchRequest ? ' disabled' : ''}>${icon('refresh')}</button>`
    : page === 'odds' ? `<button class="button compact chat-refresh" type="button" data-action="refresh" aria-label="Refresh odds" title="Refresh odds"${oddsRefreshPending() ? ' disabled aria-busy="true"' : ''}>${icon('refresh')}</button>` : '';
  $app.innerHTML = `<div class="layout"><aside class="sidebar"><button class="brand" data-page="odds" aria-label="Verdict odds board"><span class="brand-mark"><img src="./icon-192.png" alt="" width="36" height="36"></span><span class="brand-copy"><strong>Verdict</strong><small>Picks and odds</small></span></button>
    <nav class="nav" aria-label="Workspace"><p class="nav-label">WORKSPACE</p>${navButtons()}</nav>
    <div class="sidebar-bottom"><span class="meta">Live prices</span></div></aside>
    <div class="content${chat ? ' content-research' : ''}"><header class="topbar">${heading}<div class="top-actions">${refresh}${chat ? '' : `<span class="desktop-only status ${boardData() && !state.errors.has(state.sport) ? 'is-live' : ''}">OddsLink</span>`}</div></header>
    <div class="main-grid wide"><main id="main" tabindex="-1">${body}</main></div></div>
    <nav class="mobile-nav" aria-label="Workspace">${navButtons()}</nav></div>`;
  const thread = $app.querySelector('#chat-thread');
  if (thread && scrollTop !== undefined) thread.scrollTop = scrollTop;
  if (thread) resizeComposer($app.querySelector('#research-question'));
  watchWinnerLookups();
}

function setResearchPickExpanded(card, open) {
  setPickExpanded(card, open);
  const reply = card.closest('[id^="chat-reply-"]');
  const turn = state.chat.find(item => item.id === Number(reply?.id.slice('chat-reply-'.length)));
  if (turn) {
    const index = card.dataset.matchupIndex ?? '0';
    turn.matchupPanels ??= new Set();
    const key = `${index}:open`;
    if (open) turn.matchupPanels.add(key);
    else turn.matchupPanels.delete(key);
    return;
  }
  const pick = card.dataset.pickKey;
  if (!pick) return;
  if (open) state.propOpen.add(pick);
  else state.propOpen.delete(pick);
  if (open) void loadPropCase(pick);
}

function showDialog(title, content, matchup = false) {
  $dialog.classList.toggle('matchup-dialog', matchup);
  $dialog.setAttribute('aria-label', title);
  $dialog.innerHTML = `<div class="dialog-head"><h2>${e(title)}</h2><button class="icon-button" data-action="close" aria-label="Close">${icon('x')}</button></div><div class="${matchup ? 'matchup-dialog-body' : 'dialog-content'}">${content}</div>`;
  if (!$dialog.open) $dialog.showModal();
}

function showAbout() {
  showDialog('Method & sources', `<p>Sportsbook quotes come from the <a href="https://oddslink.app/docs/api-reference/operations/publicboard/" target="_blank" rel="noopener noreferrer">OddsLink public board</a>. The feed aggregates sportsbook prices and reports snapshot and sportsbook update times. Upcoming prices cover up to 36 hours where available.</p>
    <p>The full daily slate also uses the <a href="https://www.espn.com/" target="_blank" rel="noopener noreferrer">ESPN</a> scoreboard. DraftKings moneyline, spread, and total are posted for games the OddsLink board does not list, and OddsLink’s other sportsbooks stay on the games both feeds share. Verdict quotes sportsbooks only, in American odds.</p>
    <p>Matchup cards use exact-line sportsbook quotes for their market estimates. Team form and event updates come from <a href="https://www.espn.com/" target="_blank" rel="noopener noreferrer">ESPN</a> when a matching event is available.</p>
    <p>Suggested plays require −150 or better for each selection.</p>
    <p>Break-even probability equals one divided by decimal odds. No-vig consensus removes each book’s margin before averaging the available probabilities. Prices are grouped by identical outcomes and handicap. The sportsbook controls the price available to a customer.</p>
    <p>The workflows were researched in the <a href="https://apps.apple.com/us/app/snapp-ai-picks-fantasy-dfs/id6789690562" target="_blank" rel="noopener noreferrer">Snapp AI App Store listing</a> and the <a href="https://www.trysnapp.ai/connectors/odds" target="_blank" rel="noopener noreferrer">official odds documentation</a>.</p>`);
}

document.addEventListener('click', (event) => {
  const pinMenu = $app.querySelector('.odds-pins[open]');
  if (pinMenu && !pinMenu.contains(event.target)) pinMenu.open = false;
  if (event.target === $dialog) {
    $dialog.close();
    return;
  }
  const pickCard = event.target.closest('.is-pick-compact');
  if (pickCard) {
    const toggle = event.target.closest('[data-research-pick-toggle]');
    const interactive = event.target.closest('a, button, input, textarea, select, summary, label');
    if (!(interactive && !toggle)) {
      setResearchPickExpanded(pickCard, !pickCard.classList.contains('is-expanded'));
      return;
    }
  }
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.quoteRecheck) { void recheckResearchPrice(button); return; }
  if ((button.dataset.oddsView === 'games' || button.dataset.oddsView === 'props') && state.page === 'odds') {
    state.oddsView = button.dataset.oddsView;
    if (state.oddsView === 'props') refreshPropsPage();
    render();
    $app.querySelector(`[data-odds-view="${state.oddsView}"]`)?.focus({ preventScroll: true });
    return;
  }
  if (button.dataset.propBoard && state.page === 'odds' && state.oddsView === 'props') {
    state.propBoard = button.dataset.propBoard === 'all' ? 'all' : 'picks';
    refreshPropsBoard();
    $app.querySelector(`[data-prop-board="${state.propBoard}"]`)?.focus({ preventScroll: true });
    return;
  }
  if (button.dataset.propPlayer) {
    void openPropPlayer(button.dataset.propPlayer);
    return;
  }
  if (button.dataset.propTab && state.propSheet) {
    state.propSheet = { ...state.propSheet, tab: button.dataset.propTab === 'log' || button.dataset.propTab === 'research' ? button.dataset.propTab : 'lines' };
    renderPropSheet();
    $dialog.querySelector(`[data-prop-tab="${state.propSheet.tab}"]`)?.focus({ preventScroll: true });
    return;
  }
  if (button.dataset.propStat && state.page === 'odds' && state.oddsView === 'props') {
    state.propStat = button.dataset.propStat;
    refreshPropsBoard();
    $app.querySelector(`[data-prop-stat="${CSS.escape(state.propStat)}"]`)?.focus({ preventScroll: true });
    return;
  }
  if (button.dataset.playsFilter && state.page === 'odds') {
    state.playsOnly = button.dataset.playsFilter === 'plays';
    saveOddsPreferences(state);
    render();
    $app.querySelector(`[data-plays-filter="${state.playsOnly ? 'plays' : 'all'}"]`)?.focus({preventScroll:true});
    return;
  }
  if (handleLedgerClick(button)) return;
  if (button.dataset.action === 'export-comparison') {
    const rows = comparisonRows(comparison.runs, comparison.mode, comparison.show, selectedModel);
    if (!rows.length) return;
    const url = URL.createObjectURL(new Blob([comparisonCsv(rows)], {type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `verdict-${comparison.mode}-${selectedModel}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  if (button.dataset.action === 'import-comparison') {
    $app.querySelector('#model-comparison-file')?.click();
    return;
  }
  if (button.dataset.comparisonMode || button.dataset.comparisonShow) {
    const key = button.dataset.comparisonMode ? 'mode' : 'show';
    const value = button.dataset.comparisonMode ?? button.dataset.comparisonShow;
    comparison[key] = value;
    render();
    $app.querySelector(`[data-comparison-${key}="${CSS.escape(value)}"]`)?.focus({preventScroll:true});
    return;
  }
  const { page, sport, game, market, ask, action } = button.dataset;
  if (page) choosePage(page, { focus: true });
  const model = button.dataset.model;
  if (state.page === 'models' && (model === 'props' || model === 'all' || MODEL_SPORTS.includes(model))) {
    selectedModel = model;
    render();
    refreshModelPage();
    $app.querySelector(`[data-model="${model}"]`)?.focus({ preventScroll: true });
  }
  if (state.page === 'models') {
    const calendarControl = [['view', button.dataset.calendarView], ['move', button.dataset.calendarMove],
      ['select', button.dataset.calendarSelect]].find(([, value]) => value !== undefined);
    if (calendarControl) {
      const [command, value] = calendarControl;
      setModelCalendar(modelCalendar, command, value);
      render();
      $app.querySelector(`[data-calendar-${command}="${CSS.escape(value)}"]`)?.focus({ preventScroll: true });
    }
  }
  if (allSports.includes(sport) || sport === 'all') {
    state.oddsSport = sport;
    if (sport !== 'all') state.sport = sport;
    saveOddsPreferences(state);
    if (state.oddsView === 'props') refreshPropsPage();
    render();
    refreshOddsPage();
    $app.querySelector(`[data-sport="${CSS.escape(sport)}"]`)?.focus({ preventScroll: true });
  }
  if (game) openBoardMatchup(game);
  if (market && state.matchup) {
    state.matchup.type = market;
    state.matchup.pick = '';
    state.matchup.showAllBooks = false;
    renderMatchupDialog(`[data-market="${CSS.escape(market)}"]`);
  }
  if (ask) {
    const followUp = button.dataset.followKind ? {
      kind: button.dataset.followKind,
      gameId: button.dataset.followGame,
      marketId: button.dataset.followMarket,
      optionId: button.dataset.followOption,
      side: button.dataset.followSide,
    } : null;
    if (state.matchup && $dialog.open) $dialog.close();
    void openResearch(ask, { focusComposer: event.detail === 0, followUp });
  }
  if (action === 'about') showAbout();
  if (action === 'refresh') {
    if (state.page === 'research') void refreshResearchSources([], true);
    else {
      refreshOddsPage(true);
      if (state.oddsView === 'props') refreshPropsPage(true);
    }
  }
  if (action === 'refresh-model' && state.page === 'models') refreshModelPage(true);
  if (action === 'learn-rollback' && state.page === 'models') {
    const model = teamModels[selectedModel === 'props' || selectedModel === 'all' ? 'nba' : selectedModel];
    model.rollback();
    render();
  }
  if (action === 'books' && state.matchup) {
    state.matchup.showAllBooks = !state.matchup.showAllBooks;
    renderMatchupDialog('[data-action="books"]');
  }
  if (action === 'close') $dialog.close();
});
document.addEventListener('toggle', onMatchupToggle, true);
document.addEventListener('submit', (event) => {
  if (event.target.id === 'prop-model-form') {
    event.preventDefault();
    if (propStudy.pending) return;
    const data = new FormData(event.target);
    propInput = Object.fromEntries(['player', 'stat', 'line', 'odds'].map(key => [key, String(data.get(key) ?? '').trim()]));
    propStudy = { ...propStudy, pending: true, error: '' };
    render();
    const odds = propInput.odds ? Number(propInput.odds.replace('−', '-')) : null;
    void evaluatePlayerProp({ ...propInput, line: Number(propInput.line), odds,
      track: event.submitter?.name === 'track' }).then(result => {
      propStudy = { pending: false, data: result, error: '' };
    }).catch(error => {
      propStudy = { ...propStudy, pending: false, error: error.message };
    }).finally(() => { if (state.page === 'models' && selectedModel === 'props') render(); });
    return;
  }
  if (event.target.id === 'research-form') {
    event.preventDefault();
    void openResearch(new FormData(event.target).get('question') ?? '', { fromComposer: true });
  }
});
document.addEventListener('input', (event) => {
  noteInteraction();
  if (event.target.id === 'prop-search') {
    state.propQuery = event.target.value.slice(0, 80);
    clearTimeout(refreshPropsBoard.timer);
    refreshPropsBoard.timer = setTimeout(refreshPropsBoard, 95);
  }
  if (event.target.id === 'odds-team-search') {
    state.oddsQuery = event.target.value.slice(0,80);
    clearTimeout(refreshOddsMatches.timer);
    refreshOddsMatches.timer = setTimeout(() => refreshOddsMatches(true), 95);
  }
  if (event.target.id === 'research-question') {
    state.draft = event.target.value;
    resizeComposer(event.target);
    $app.querySelector('.chat-send').disabled = !state.draft.trim();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.target.id !== 'research-question' || event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (event.target.value.trim()) event.target.form.requestSubmit();
});
document.addEventListener('change', async (event) => {
  const pin = event.target.dataset?.sportPin;
  if (pin && allSports.includes(pin)) {
    state.pins = event.target.checked ? [...new Set([...state.pins, pin])] : state.pins.filter(id => id !== pin);
    saveOddsPreferences(state);
    render();
    $app.querySelector(`[data-sport-pin="${CSS.escape(pin)}"]`)?.focus({preventScroll:true});
    return;
  }
  if (event.target.id === 'prop-sort') {
    state.propSort = ['strength', 'win', 'start'].includes(event.target.value) ? event.target.value : 'strength';
    refreshPropsBoard();
    return;
  }
  if (event.target.id === 'odds-sort') {
    state.oddsSort = event.target.value === 'edge' ? 'edge' : 'start';
    refreshOddsMatches();
    return;
  }
  if (event.target.id === 'odds-time-window') {
    const hours = Number(event.target.value);
    if (hours === 24 || hours === 48) {
      state.oddsHours = hours;
      saveOddsPreferences(state);
      render();
      $app.querySelector('#odds-time-window')?.focus({ preventScroll: true });
    }
    return;
  }
  if (event.target.id === 'model-comparison-file') {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error();
      comparison.runs = readComparison(JSON.parse(await file.text()));
      comparison.imported = true;
      comparison.notice = 'Updated ledger loaded.';
    } catch {
      comparison.notice = 'Choose a valid Verdict ledger JSON file.';
    }
    if (state.page === 'models') {
      render();
      $app.querySelector('[data-action="import-comparison"]')?.focus({ preventScroll: true });
    }
    return;
  }
  if (event.target.id === 'board-matchup-pick' && state.matchup) {
    state.matchup.pick = event.target.value;
    renderMatchupDialog('#board-matchup-pick');
  }
});
$dialog.addEventListener('close', () => {
  state.propSheet = null;
  $dialog.classList.remove('prop-player-dialog');
  const game = state.matchup?.game;
  const boardScroll = state.matchup?.boardScroll;
  const ledgerWasOpen = Boolean(ledgerView.open);
  ledgerView.open = null;
  state.matchup = null;
  if (ledgerWasOpen && state.page === 'models') render();
  if (game && state.page === 'odds') {
    if (Number.isFinite(boardScroll)) window.scrollTo({top: boardScroll, behavior: 'instant'});
    const fixture = slateFixtures([game.sport]).find(fixture => fixture.id === game.id || sameScheduledMatchup(fixture, game));
    if (fixture) $app.querySelector(`[data-game="${CSS.escape(slateGameKey(fixture))}"]`)?.focus({ preventScroll: true });
  }
  if (game && state.page === 'research') $app.querySelector('#research-question')?.focus({ preventScroll: true });
});
const keyboardViewport = window.visualViewport;
const syncComposerViewport = () => {
  if (state.page !== 'research' || document.activeElement?.id !== 'research-question'
    || !keyboardViewport || keyboardViewport.scale !== 1 || window.innerWidth > 560) {
    $app.style.removeProperty('--research-viewport');
    return;
  }
  $app.style.setProperty('--research-viewport', `${Math.round(keyboardViewport.height)}px`);
};
keyboardViewport?.addEventListener('resize', syncComposerViewport);
document.addEventListener('focusin', syncComposerViewport);
document.addEventListener('focusout', () => requestAnimationFrame(syncComposerViewport));

window.addEventListener('popstate', () => {
  const requested = location.hash.slice(1);
  state.page = Object.hasOwn(pageLabels, requested) ? requested : 'odds';
  render();
  if (state.page === 'research') {
    scrollChat();
    void refreshResearchSources();
  }
  if (state.page === 'odds') {
    refreshOddsPage();
    if (state.oddsView === 'props') refreshPropsPage();
  }
  if (state.page === 'models') refreshModelPage();
});
setModelPause(interactionBusy);
window.addEventListener('scroll', noteInteraction, { passive: true, capture: true });
window.addEventListener('touchstart', noteInteraction, { passive: true });
window.addEventListener('touchmove', noteInteraction, { passive: true });
if (location.hash === '#home') history.replaceState(null, '', '#odds');
if (Object.hasOwn(pageLabels, location.hash.slice(1))) state.page = location.hash.slice(1);
render();

if (state.page === 'research') {
  void refreshResearchSources();
} else if (state.page === 'odds') refreshOddsPage();
else if (state.page === 'models') refreshModelPage();
refreshModelSlates();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshModelSlates();
});
setInterval(() => {
  if (document.hidden) return;
  if (state.page === 'research') void refreshResearchSources();
  else if (state.page === 'odds') {
    refreshOddsPage();
    if (state.oddsView === 'props') refreshPropsPage();
  }
  else if (state.page === 'models') loadModelComparison();
  refreshModelSlates();
}, IN_PLAY_REFRESH_MS);
