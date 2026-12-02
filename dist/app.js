import { formatOdds, impliedProbability, isPlayableOdds } from './engine.js';
import { LIVE_SPORTS as SPORTS, loadLiveOdds } from './live-odds.js';
import { liveBestPrice, liveConsensus, liveBoardHighlights, liveBookRequest, matchupWinSignal } from './live-analysis.js';
import { analyzeResearch, answerWithoutOdds, researchScope } from './research.js';
import { answerForecast, isForecastQuestion } from './research-forecast.js';
import { interpretResearch } from './research-language.js';
import { buildResearchAIContext, canUseResearchAI, requestResearchAI } from './ollama-research.js';
import { isPredictionQuestion, predictionAnswer, predictionSourcesInQuestion } from './prediction-research.js';
import { createWorkspaces } from './workspaces.js';
import { parseSlipText, readSlipImage } from './slip.js';
import { matchupContextKey, matchupEntries, renderBoardMatchupCard, renderMatchupCards } from './matchup-cards.js';
import { loadMatchupSchedule, sameScheduledMatchup, sameScheduledTeams } from './matchup-context.js';
import { filterSlateGames, mergeSlateGames } from './odds-slate.js';
import { createModelLearning, TEAM_MODELS } from './model-learning.js';
import { evaluatePlayerProp, PROP_STATS, savedPropPicks, summarizeUnits } from './prop-model.js';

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
  ['odds', 'Odds board', 'odds'], ['research', 'Research', 'chat'],
  ['models', 'Model Learning', 'layers'],
  ['board', 'My board', 'ticket'],
];
const pageLabels = Object.fromEntries(navigation.map(([id, name]) => [id, name]));
const allSports = SPORTS.map(({ id }) => id);
const state = {
  page: 'odds', sport: 'nba', oddsSport: 'all', oddsHours: 24, matchup: null,
  chat: [], draft: '', nextMessageId: 0, board: new Map(), errors: new Map(), loading: new Map(), lastRequested: new Map(),
  oddsView: 'sportsbooks', predictionLimit: 12, slateRequest: null,
  schedules: new Map(), scheduleRequested: new Map(), scheduleLoading: new Set(),
  directPredictions: null, targetedPredictions: new Map(), predictionRequest: null, predictionRequestedAt: 0, researchRequest: null,
  aiStatus: null, aiStatusRequest: null, aiController: null,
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
const teamModels = { nba: createModelLearning(), nfl: createModelLearning({ sport: 'nfl' }) };
let selectedModel = 'nba';
let propStudy = { pending: false, data: null, error: '' };
let propInput = { player: '3975', stat: 'points', line: '24.5', odds: '' };
let selectedExchange = null;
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
const workspaces = createWorkspaces({
  onChange: render,
  onImportSlip: () => openImport(),
});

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
    void loadAIStatus();
  }
  if (page === 'odds') refreshOddsPage();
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

function refreshView(sport) {
  const focus = document.activeElement;
  if (state.page === 'research') {
    const note = $app.querySelector('.chat-note');
    const refresh = $app.querySelector('.chat-refresh');
    if (note) note.textContent = chatNote();
    if (refresh) refresh.disabled = Boolean(state.researchRequest);
    return;
  }
  if (focus && $app.contains(focus) && focus.matches('input, textarea, select')) return;
  if ($dialog.open) {
    if (state.matchup && (!sport || state.matchup.game.sport === sport)) renderMatchupDialog();
    return;
  }
  const control = focus && $app.contains(focus) && focus.dataset
    ? Object.entries(focus.dataset).find(([key]) => ['sport', 'game', 'hours', 'price', 'action', 'oddsView'].includes(key))
    : null;
  render();
  if (control) {
    const [key, value] = control;
    const attribute = key === 'oddsView' ? 'odds-view' : key;
    $app.querySelector(`[data-${attribute}="${CSS.escape(value)}"]`)?.focus({ preventScroll: true });
  }
}

async function refreshOdds(sport = state.sport) {
  if (state.loading.has(sport)) return state.loading.get(sport);
  state.lastRequested.set(sport, Date.now());
  const work = (async () => {
    try {
      const result = await loadLiveOdds({ sport });
      state.board.set(sport, result);
      state.errors.delete(sport);
    } catch {
      state.errors.set(sport, 'The odds feed is temporarily unavailable.');
    }
  })();
  state.loading.set(sport, work);
  if (sport === state.sport && state.page !== 'odds') refreshView();
  await work;
  state.loading.delete(sport);
  if (sport === state.sport && (state.page !== 'odds' || state.oddsView === 'predictions')) refreshView();
  if (state.page === 'odds' && state.oddsView === 'sportsbooks' && slateSports().includes(sport)) refreshView(sport);
}

function feedStatus(sports, includePredictions = false) {
  const latest = [...sports.map(sport => state.board.get(sport)?.fetchedAt), ...(includePredictions ? [state.directPredictions?.fetchedAt] : [])]
    .filter(Boolean).sort().at(-1);
  const timestamp = new Date(latest ?? NaN);
  const valid = Number.isFinite(timestamp.valueOf());
  const delayed = valid && Date.now() - timestamp.valueOf() > 5 * 60_000;
  const pending = oddsRefreshPending();
  const label = valid ? delayed ? 'Delayed odds' : includePredictions ? 'Exchange quotes' : 'OddsLink odds' : pending ? 'Loading odds' : 'Odds unavailable';
  const update = valid ? `${dateLabel.format(timestamp)}, ${timeLabel.format(timestamp)} ET` : '';
  return `<div class="feed-status"><span class="status ${valid && !delayed ? 'is-live' : ''}">${label}</span>
    ${update ? `<time datetime="${e(timestamp.toISOString())}">${e(update)}</time>` : ''}
    <button class="button subtle compact" data-action="about">Sources</button></div>`;
}

function oddsRefreshPending() {
  return state.oddsView === 'predictions'
    ? Boolean(state.predictionRequest) || slateSports().some(sport => state.loading.has(sport))
    : Boolean(state.slateRequest) || slateSports().some(sport => state.loading.has(sport) || state.scheduleLoading.has(sport));
}

function sportFilters(sportsbook = false) {
  const selected = sportsbook ? state.oddsSport : state.sport;
  const sports = sportsbook ? [{ id: 'all', label: 'All sports' }, ...SPORTS] : SPORTS;
  return `<div class="chips sport-filters" aria-label="Filter by sport">${sports.map(({ id, label }) =>
    `<button class="chip ${selected === id ? 'active' : ''}" aria-pressed="${selected === id}" data-sport="${e(id)}">${icon(sportsIcons[id])}${e(label)}</button>`).join('')}</div>`;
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

function exchangeWinSignal(game, markets) {
  for (const row of markets) {
    const [away, home] = row.teams ?? [];
    const age = Date.now() - Date.parse(row.fetchedAt);
    if (!away || !home || row.teams.length !== 2 || row.type !== 'moneyline' || !!row.inPlay !== !!game.inPlay
      || !sameScheduledMatchup(game, { ...row, away, home }) || !(age >= -60_000 && age <= 120_000)) continue;
    const matched = {};
    for (const quote of row.outcomes) {
      const side = ['home', 'away'].find(key => sameScheduledTeams(game[key], quote.label, game.sport))
        ?? (/^(draw|tie)$/i.test(quote.label) ? 'draw' : null);
      const { bid, ask } = quote;
      if (!side || !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask >= 1 || bid > ask || ask - bid > .15) continue;
      matched[side] = (bid + ask) / 2;
    }
    if (!matched.home || !matched.away || (game.sport === 'soccer' && !matched.draw)) continue;
    const total = Object.values(matched).reduce((sum, value) => sum + value, 0);
    if (total < .9 || total > 1.1) continue;
    return { chances: Object.fromEntries(Object.entries(matched).map(([side, value]) => [side, value / total])), source: row.source + ' midpoint' };
  }
  return null;
}

function oddsGameCard(game, exchanges) {
  const books = state.board.get(game.sport)?.books ?? [];
  const lookup = state.winnerLookups.get(slateGameKey(game));
  const fresh = lookup?.expires > Date.now();
  const signal = matchupWinSignal(game, books, { context: fresh ? lookup.context : null, exchange: exchangeWinSignal(game, exchanges) });
  const rows = ['away', 'home'].map(side => {
    const team = game[side];
    const best = signal.prices[side];
    return `<span class="odds-game-team">${teamMark(team)}<strong>${e(team.name)}</strong>
      ${best ? `<span class="odds-team-price" title="${e(best.book)}" aria-label="${e(best.book + ' moneyline ' + formatOdds(best.odds))}">${e(formatOdds(best.odds))}</span>` : ''}</span>`;
  }).join('');
  const draw = signal.prices.draw;
  const [favorite, chance] = Object.entries(signal.chances).sort((left, right) => right[1] - left[1])[0] ?? [];
  const label = game[favorite]?.code ?? (favorite === 'draw' ? 'Draw' : 'No line');
  const ring = oddsRing(chance, signal.impliedOnly ? 'Implied' : label, signal.source ? `${game[favorite]?.name ?? label} · ${signal.source}` : 'Win estimate unavailable');
  const count = game.bookIds?.length ?? 0;
  const coverage = draw ? `Draw ${formatOdds(draw.odds)} · ` : '';
  const marketLabel = coverage + (signal.source === 'Sportsbook consensus' || !signal.source && count
    ? `${count} ${count === 1 ? 'book' : 'books'}` : signal.source || 'Odds not posted');
  const records = ['away', 'home'].flatMap(side => {
    const team = fresh ? lookup.context?.teams?.find(item => item.requestedSide === side) : null;
    const record = game[side].record ?? team?.records?.find(item => item.label === 'Overall')?.summary;
    return record ? [`<span>${e(game[side].code)} ${e(record)}</span>`] : [];
  }).join('');
  const lookupNeeded = !fresh && (!signal.source || signal.impliedOnly) && !game.inPlay && state.schedules.get(game.sport)?.supported;
  return renderSlateCard(game, rows, ring, marketLabel, 'game', slateGameKey(game), { records, lookupNeeded });
}

function oddsRing(value, label, description) {
  return Number.isFinite(value) && value >= 0 && value <= 1 ? `<span class="odds-win-ring"
    role="img" aria-label="${e(description)} ${asPercent(value)}" title="${e(description)}" style="--chance:${(value * 100).toFixed(2)}%">
    <span><strong>${asPercent(value)}</strong><small>${e(label)}</small></span>
  </span>` : '<span class="odds-win-ring is-unpriced" role="img" aria-label="Win estimate unavailable"><span><strong>—</strong><small>No line</small></span></span>';
}

function renderSlateCard(game, rows, ring, marketLabel, action, key, { records, lookupNeeded } = {}) {
  const time = Date.parse(game.startsAt);
  const start = Number.isFinite(time) ? `${timeLabel.format(time)} ET` : '';
  return `<button type="button" class="odds-game-card" data-${action}="${e(key)}"${lookupNeeded ? ' data-win-lookup' : ''} aria-haspopup="dialog">
    <span class="odds-game-top"><span>${icon(sportsIcons[game.sport])}${e(game.league)}</span>
      ${game.inPlay ? '<span class="status is-live">Live</span>' : `<time datetime="${e(game.startsAt)}">${e(start)}</time>`}</span>
    <span class="odds-game-main${ring ? ' has-ring' : ''}"><span class="odds-game-teams">${rows}</span>${ring}</span>
    ${records ? `<span class="odds-team-records">${records}</span>` : ''}
    <span class="odds-game-footer"><span>${e(marketLabel)}</span><span>View matchup</span></span>
  </button>`;
}

function slate(hours) {
  const games = filterSlateGames(slateFixtures(), { hours });
  if (!games.length) {
    const pending = state.slateRequest || slateSports().some(sport => state.scheduleLoading.has(sport));
    return `<p class="panel notice" role="status">${pending ? 'Checking schedules and sportsbooks…' : 'The connected feeds have no matchups in this window.'}</p>`;
  }
  const exchanges = predictionMarkets(slateSports());
  return slateSections(games, game => oddsGameCard(game, exchanges));
}

function watchWinnerLookups() {
  winnerObserver?.disconnect();
  if (typeof IntersectionObserver !== 'function' || state.page !== 'odds' || state.oddsView !== 'sportsbooks') return;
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
        if (state.page === 'odds' && state.oddsView === 'sportsbooks') refreshView();
      });
    }
  }, { rootMargin: '180px 0px' });
  winnerObserver = observer;
  for (const game of slateFixtures()) games.set(slateGameKey(game), game);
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
  const updated = new Date(game.bookmakerUpdates?.[book.id] ?? NaN);
  return Number.isFinite(updated.valueOf()) ? `Quote updated ${dateLabel.format(updated)}, ${timeLabel.format(updated)} ET` : 'Quote update time unavailable';
}

function legFor(game, market, option, book, odds) {
  return {
    id: [game.id, market.id, option.id, book.id].join('|'),
    label: option.label,
    description: `${matchLabel(game)} · ${market.label}`,
    odds,
    marketId: market.id,
    eventId: game.id,
    gameId: game.id,
    book: book.name,
    probability: undefined,
  };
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
          const leg = legFor(game, market, option, book, odds);
          const selected = workspaces.hasLeg?.(leg.id);
          return `<td><button class="price-btn ${odds === best?.odds ? 'best' : ''} ${selected ? 'selected' : ''}" aria-pressed="${!!selected}" aria-label="${e(`${option.label}, ${book.name}, ${formatOdds(odds)}`)}" title="${e(quoteTime(game, book))}" data-price="${e(leg.id)}" data-quoted-price="${e(odds)}">${e(formatOdds(odds))}</button></td>`;
        }).join('')}<td>${asPercent(liveConsensus(market, option.id, books, game), 1)}</td></tr>`;
      }).join('')}
      </tbody></table>
    </div><p class="table-note">Highlights show the best observed price for each exact line. Select any price to build a practice ticket.</p>
  </div>`;
}

function openBoardMatchup(id) {
  const game = slateFixtures().find(fixture => slateGameKey(fixture) === id);
  if (!game) return;
  const selected = { game, type: 'moneyline', pick: '', showAllBooks: false };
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
    const best = liveBestPrice(option, books);
    return best ? [{ key: JSON.stringify([market.id, option.id]), game, market, option, best }] : [];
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
    exchange: exchangeWinSignal(game, predictionMarkets([game.sport])),
  });
  const ask = `<button type="button" class="button compact" data-ask="${e(`Break down ${game.away.name} vs ${game.home.name}`)}">${icon('chat')} Ask Research</button>`;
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

const predictionDocs = 'https://oddslink.app/blog/prediction-market-odds-explained/';
function predictionKey({ source, sport, type, startsAt, teams = [], outcomes = [] }) {
  const normalize = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const day = typeof startsAt === 'string' ? startsAt.slice(0, 10) : '';
  return [normalize(source), sport, type, day, teams.map(normalize).sort().join('|'),
    type === 'moneyline' ? '' : outcomes.map(({ label }) => normalize(label)).sort().join('|')].join(':');
}

function predictionMarkets(scope = allSports) {
  const recentTargets = [...state.targetedPredictions.values()]
    .filter(snapshot => Date.now() - Date.parse(snapshot.fetchedAt) < 2 * 60_000)
    .flatMap(snapshot => snapshot.markets);
  const direct = [...recentTargets, ...(state.directPredictions?.markets ?? [])];
  const fromBoard = scope.flatMap(sport => state.board.get(sport)?.predictions?.markets ?? []);
  const records = [...direct, ...fromBoard].filter(row => scope.includes(row.sport));
  return [...new Map(records.map(row => [predictionKey(row), row]).reverse()).values()].reverse();
}

async function loadPredictionSnapshot(path) {
  try {
    const response = await fetch(path, {
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const snapshot = await response.json();
    if (!Array.isArray(snapshot.markets) || !Number.isFinite(Date.parse(snapshot.fetchedAt))) return null;
    return { ...snapshot, markets: snapshot.markets.map(row => ({
      ...row, source: row.source ?? snapshot.source, fetchedAt: row.fetchedAt ?? snapshot.fetchedAt,
    })) };
  } catch {
    return null;
  }
}

async function refreshPredictions(force = false) {
  if (state.predictionRequest) return state.predictionRequest;
  if (!force && Date.now() - state.predictionRequestedAt < IN_PLAY_REFRESH_MS) return;
  state.predictionRequestedAt = Date.now();
  const work = loadPredictionSnapshot('/api/predictions').then(snapshot => {
    if (snapshot) state.directPredictions = snapshot;
  });
  state.predictionRequest = work;
  if (state.page === 'odds' && state.oddsView === 'predictions') refreshView();
  try {
    await work;
  } finally {
    state.predictionRequest = null;
    if (state.page === 'odds' && state.oddsView === 'predictions') refreshView();
  }
}

async function findTargetedPrediction(teams) {
  const params = new URLSearchParams({ sport: teams[0].sport });
  teams.forEach(({ name }) => params.append('team', name));
  const key = params.toString();
  const existing = state.targetedPredictions.get(key);
  if (existing && Date.now() - Date.parse(existing.fetchedAt) < IN_PLAY_REFRESH_MS) return;
  const snapshot = await loadPredictionSnapshot(`/api/predictions?${key}`);
  if (snapshot) {
    if (state.targetedPredictions.size >= 12) state.targetedPredictions.delete(state.targetedPredictions.keys().next().value);
    state.targetedPredictions.set(key, snapshot);
  }
}

function predictionQuote({ ask }, row) {
  return `${row.provider === 'OddsLink' ? '≈' : ''}${(ask * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}¢`;
}

function upcomingPredictionMarkets() {
  const now = Date.now();
  const until = now + state.oddsHours * 3_600_000;
  return predictionMarkets(slateSports()).filter(row => {
    const start = Date.parse(row.startsAt);
    return row.inPlay || !Number.isFinite(start) || (start >= now && start <= until);
  }).sort((a, b) => Number(Boolean(b.inPlay)) - Number(Boolean(a.inPlay)) || (Date.parse(a.startsAt) || Infinity) - (Date.parse(b.startsAt) || Infinity));
}

function predictionCard(row) {
  const rows = row.outcomes.filter(option => Number.isFinite(option.ask)).map(option => {
    const name = option.label;
    return `<span class="odds-game-team">${teamMark({ code: name.slice(0, 3).toUpperCase() })}
      <strong>${e(name)}</strong><span class="odds-team-price">${e(predictionQuote(option, row))}</span></span>`;
  }).join('');
  const first = row.outcomes[0];
  const [away, home] = row.teams ?? [];
  const matchup = away && home ? { ...row, away: { name: away }, home: { name: home } } : null;
  const signal = matchup ? exchangeWinSignal(matchup, [row]) : null;
  const [side, chance] = Object.entries(signal?.chances ?? {}).sort((left, right) => right[1] - left[1])[0] ?? [];
  const team = side === 'draw' ? 'Draw' : matchup?.[side]?.name;
  return renderSlateCard({ ...row, league: row.league || row.sport.toUpperCase() }, rows,
    signal ? oddsRing(chance, team.slice(0, 3).toUpperCase(), team + ' · ' + signal.source)
      : oddsRing(first?.ask, 'Ask', (first?.label ?? '') + ' contract ask'),
    `${row.source} · ${marketTypeNames[row.type] ?? row.type}`, 'prediction', predictionKey(row));
}

function predictionsBoard() {
  const markets = upcomingPredictionMarkets();
  if (!markets.length) return `<p class="panel notice" role="status">${oddsRefreshPending()
    ? 'Checking open prediction markets…' : 'No open exchange quotes in this window.'}</p>`;
  return slateSections(markets.slice(0, state.predictionLimit), predictionCard)
    + (markets.length > state.predictionLimit ? '<button class="button more-games" data-action="more-predictions">Show more markets</button>' : '');
}

function openPredictionCard(key) {
  const row = upcomingPredictionMarkets().find(option => predictionKey(option) === key);
  if (!row) return;
  const title = row.teams?.join(' vs ') || row.label;
  const names = row.teams;
  const game = Array.isArray(names) && names.length === 2 ? {
    sport: row.sport, startsAt: row.startsAt, league: row.league, inPlay: row.inPlay,
    away: { name: names[0], code: names[0].slice(0, 3).toUpperCase() },
    home: { name: names[1], code: names[1].slice(0, 3).toUpperCase() },
  } : null;
  const view = { key };
  selectedExchange = view;
  const href = typeof row.url === 'string' && row.url.startsWith('https://') ? row.url : predictionDocs;
  const draw = (context, opened = false) => {
    if (opened && (selectedExchange !== view || !$dialog.open)) return;
    const scroll = opened ? $dialog.scrollTop : 0;
    const ask = `<button class="button compact" data-ask="${e(`What is the ${row.source} ${marketTypeNames[row.type]?.toLowerCase() ?? row.type} for ${title}?`)}">${icon('chat')} Ask Research</button>`;
    const winSignal = game ? matchupWinSignal(game, [], { context, exchange: exchangeWinSignal(game, [row]) }) : null;
    showDialog(title, renderBoardMatchupCard(game, { context, winSignal, boardTake: true, exchange: {
      label: row.label || title, source: row.source, href, ask, fetchedAt: row.fetchedAt,
      outcomes: row.outcomes.map(option => ({ label: option.label, price: predictionQuote(option, row) })),
    } }), true);
    $dialog.scrollTop = scroll;
  };
  draw(undefined);
  if (game) void loadMatchupContext(game).then(context => draw(context, true));
}

function odds() {
  const sportsbook = state.oddsView === 'sportsbooks';
  const view = `<div class="chips odds-views" aria-label="Odds source type">
    <button class="chip ${sportsbook ? 'active' : ''}" aria-pressed="${sportsbook}" data-odds-view="sportsbooks">Sportsbooks</button>
    <button class="chip ${!sportsbook ? 'active' : ''}" aria-pressed="${!sportsbook}" data-odds-view="predictions">Prediction markets</button>
  </div>`;
  const windows = `<div class="chips odds-window" aria-label="Upcoming time window">${[24, 48].map(hours =>
    `<button type="button" class="chip ${state.oddsHours === hours ? 'active' : ''}" aria-pressed="${state.oddsHours === hours}" data-hours="${hours}">Next ${hours}h</button>`).join('')}</div>`;
  return `${pageTitle('Odds board', sportsbook ? 'Upcoming matchups and live sportsbook lines.' : 'Live exchange contract prices.')}
    <div class="odds-toolbar">${view}${windows}${sportFilters(true)}</div>
    ${feedStatus(slateSports(), !sportsbook)}${sportsbook ? slate(state.oddsHours) : predictionsBoard()}`;
}

function prompts() {
  const game = boardData()?.games[0];
  return [
    'What’s the lock of the day?',
    'Make me a 2-leg parlay',
    'What’s trading on Kalshi and Polymarket?',
    game ? `If I put $20 on ${game.away.name} to win, what would it pay?` : 'What are the current moneylines?',
  ];
}
function promptButtons(values = prompts()) {
  return values.map((prompt) => `<button class="prompt" data-ask="${e(prompt)}">${e(prompt)}</button>`).join('');
}

function chatSuggestions() {
  return [
    ['Top play', 'What’s the lock of the day?'],
    ['Build a parlay', 'Make me a 2-leg parlay'],
    ['Compare prices', 'What are the current moneylines?'],
  ].map(([label, question]) => `<button class="prompt" data-ask="${e(question)}">${e(label)}</button>`).join('');
}

function chatPoints(points) {
  return points.length
    ? `<ul class="chat-reply-points">${points.map(point => `<li>${e(point)}</li>`).join('')}</ul>`
    : '';
}

const chatSentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const chatDollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function chatOpening(text) {
  if (text.length <= 245) return [text, ''];
  let end = 0;
  for (const { index, segment } of chatSentences.segment(text)) {
    if (end && index + segment.length > 245) break;
    end = index + segment.length;
  }
  return [text.slice(0, end).trimEnd(), text.slice(end).trimStart()];
}

function chatTyping(label) {
  return `<div class="chat-typing" role="status"><span class="chat-sr-only">${e(label)}</span>
    <span class="chat-dots" aria-hidden="true"><i></i><i></i><i></i></span></div>`;
}

function matchupAction({ game, market, option, best }) {
  const leg = legFor(game, market, option, best.book, best.odds);
  const selected = workspaces.hasLeg?.(leg.id);
  return `<div class="chat-actions"><button class="button compact ${selected ? 'primary' : ''}" data-price="${e(leg.id)}" data-quoted-price="${e(best.odds)}" aria-pressed="${!!selected}">${icon(selected ? 'x' : 'plus')}${selected ? 'Remove from slip' : 'Add to practice slip'}</button></div>`;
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
  updateChatReply(turn);
}

function chatDisclosure(turn, label, content, card = false, index = 0) {
  if (!content) return '';
  const classes = card ? 'chat-market-details matchup-section matchup-disclosure' : 'chat-market-details';
  const open = index ? turn.matchupPanels?.has(index + ':sources') : turn.detailsOpen;
  return `<details class="${classes}" data-chat-details="${turn.id}"${index ? ` data-chat-index="${index}"` : ''}${open ? ' open' : ''}>
    <summary>${label}</summary><div class="${card ? 'matchup-deep' : 'chat-market-content'}">${content}</div>
  </details>`;
}

function chatReply(turn) {
  const { answer, ai } = turn;
  if (!answer) return chatTyping('Looking up the odds…');
  const related = (answer.related ?? []).filter(({ best }) => best?.book);
  const entries = matchupEntries(related);
  const playable = related.filter(({ best }) => isPlayableOdds(best.odds));
  const points = Array.isArray(answer.points) ? answer.points : [];
  const { ticket, quotedPayout } = answer;
  const summary = String(answer.summary || answer.title || '');
  const sources = (answer.sources ?? []).filter(({ url }) => typeof url === 'string' && url.startsWith('https://'));
  const attribution = sources.length ? `<p class="chat-source">${sources.map(({ url, label }) => `<a href="${e(url)}" target="_blank" rel="noopener noreferrer">${e(label)}</a>`).join(' · ')}</p>` : '';
  const updated = new Date(turn.snapshot ?? NaN);
  const hasSnapshot = (related.length || answer.marketData || answer.title === 'Arbitrage scan') && Number.isFinite(updated.valueOf());
  const source = hasSnapshot ? `<p class="chat-source">OddsLink · <time datetime="${e(updated.toISOString())}">${e(dateLabel.format(updated))}, ${e(timeLabel.format(updated))} ET</time></p>` : '';
  const hasMarkets = Boolean(related.length || sources.length || hasSnapshot);
  const showResult = (!ai || quotedPayout) && !ticket && points.length > 0
    && (related.length > 1 || sources.length > 0 || (related.length === 1 && !summary.includes(formatOdds(related[0].best.odds))));
  const ticketText = ticket
    ? `${answer.title} · ${formatOdds(ticket.odds)} theoretical combined odds.${Number.isFinite(ticket.payout) ? ` A ${chatDollars.format(ticket.stake)} practice stake would return ${chatDollars.format(ticket.payout)} if every leg wins.` : ''}`
    : '';
  const answerText = showResult ? points[0] : summary;
  const [opening, continuation] = chatOpening(ticketText || (quotedPayout ? answerText : ai?.text || answerText));
  const context = ai || ticket || showResult ? summary : '';
  const remainingPoints = showResult && !continuation ? points.slice(1) : points;
  const parlay = ticket && playable.length === related.length && playable.length > 1
    ? `<div class="chat-primary-action"><button class="button subtle" data-parlay="${turn.id}">${icon('ticket')} ${workspaces.ticketCount() ? 'Replace slip with parlay' : 'Add parlay to slip'}</button></div>`
    : '';
  const credits = attribution + source + (ai ? `<p class="chat-source">Ollama · ${e(ai.model)}</p>` : '');
  const cards = renderMatchupCards(entries, {
    books: turn.books ?? [], readContext: game => turn.matchupContexts?.get(matchupContextKey(game)),
    action: matchupAction, panels: turn.matchupPanels, showAll: Boolean(ticket),
    disclose: (research, index) => {
      const narrative = index ? '' : [
        ai?.text && ai.text !== summary ? `<p class="chat-reply-text">${e(ai.text)}</p>` : '',
        ticket ? '' : `<p>${e(summary)}</p>${chatPoints(points)}`,
      ].join('');
      const cited = index ? source : credits;
      const model = !index && Number.isFinite(answer.modelProbability)
        ? `<section class="research-pick-section research-pick-model"><h3>Model play of the day</h3><p><strong>${e(answer.modelLabel ?? 'NBA Elo')}</strong> · ${asPercent(answer.modelProbability, 1)} win estimate</p></section>` : '';
      const matchup = research.trim()
        ? `<section class="research-pick-section"><h3>Matchup research</h3><div class="matchup-research-body">${research}</div></section>` : '';
      const odds = narrative || cited
        ? `<section class="research-pick-section"><h3>Odds and sources</h3>${narrative}${cited}</section>` : '';
      return `${model}${matchup}${odds}`;
    },
  });
  const message = `<div class="chat-reply"><p class="chat-reply-text">${e(opening)}</p></div>`;
  const modelTag = Number.isFinite(answer.modelProbability)
    ? `<p class="model-pick-label"><strong>Model play of the day</strong> <span>${e(answer.modelLabel ?? 'NBA Elo')} · ${asPercent(answer.modelProbability, 1)} win estimate</span></p>` : '';
  if (cards) return `${ticket || quotedPayout ? message : ''}${modelTag}${parlay}${cards}`;

  const notes = [
    context ? `<p>${e(context)}</p>` : '',
    chatPoints(remainingPoints),
  ].join('');
  const details = [
    !showResult && continuation ? `<p class="chat-reply-text">${e(continuation)}</p>` : '',
    notes, credits,
  ].join('');
  const more = chatDisclosure(turn, hasMarkets ? 'Odds and sources' : 'More details', details);
  return `${message}${parlay}${more}${turn.aiPending ? chatTyping('Writing a reply…') : ''}`;
}

function chatTurn(turn) {
  return `<article class="chat-turn">
    <div class="chat-outgoing"><span class="chat-sr-only">You</span><p>${e(turn.question)}</p></div>
    <div class="chat-incoming"><span class="chat-sr-only">Verdict</span><div id="chat-reply-${turn.id}">${chatReply(turn)}</div></div>
  </article>`;
}

function chatNote() {
  if (state.researchRequest) return 'Checking live prices…';
  const available = [...state.board.values()].filter(board => board.games.length || board.predictions?.markets?.length).length;
  return available ? `Live prices in ${available} ${available === 1 ? 'sport' : 'sports'}` : 'Sportsbooks and prediction markets';
}

function research() {
  return `<section class="panel chat-view" aria-labelledby="chat-title">
    <div class="chat-thread" id="chat-thread" tabindex="0" aria-label="Research conversation">
      ${state.chat.length ? '' : `<div class="chat-empty">
        <p class="chat-reply">What are we looking at today?</p>
        <div class="chat-suggestions">${chatSuggestions()}</div>
      </div>`}
      <div class="chat-log" id="chat-log" role="log" aria-label="Messages" aria-live="polite" aria-relevant="additions text">${state.chat.map(chatTurn).join('')}</div>
    </div>
    <form class="chat-composer" id="research-form">
      <label class="chat-sr-only" for="research-question">Message Verdict</label>
      <div class="chat-input-row">
        <textarea id="research-question" name="question" rows="1" required maxlength="300" enterkeyhint="send" placeholder="Message…">${e(state.draft)}</textarea>
        <button class="button primary chat-send" type="submit" aria-label="Send message" title="Send message" ${state.draft.trim() ? '' : 'disabled'}>${icon('send')}</button>
      </div>
    </form>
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

function aiStatusLabel() {
  if (state.aiStatus?.connected) return `Ollama · ${state.aiStatus.model}`;
  if (state.aiStatus?.configured) return state.aiStatus.failed ? 'Ollama unavailable' : 'Ollama configured';
  return state.aiStatus ? 'Odds search' : '';
}

function updateAIStatus() {
  const label = $app.querySelector('.chat-ai-state');
  if (label) label.textContent = aiStatusLabel();
}

async function loadAIStatus() {
  if (state.aiStatus) return state.aiStatus;
  if (state.aiStatusRequest) return state.aiStatusRequest;
  const work = (async () => {
    try {
      const result = await fetch('/api/research-ai', {
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5_000),
      });
      if (result.ok) {
        const status = await result.json();
        if (typeof status.configured === 'boolean') {
          state.aiStatus = { configured: status.configured, model: status.model };
          updateAIStatus();
        }
      }
    } catch {
      // Live price research remains available.
    }
    return state.aiStatus;
  })();
  state.aiStatusRequest = work;
  try {
    return await work;
  } finally {
    state.aiStatusRequest = null;
  }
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

async function addOllamaReply(turn) {
  if (!canUseResearchAI(turn.answer)) return;
  const status = await loadAIStatus();
  if (!status?.configured || state.chat.at(-1) !== turn) return;
  state.aiController?.abort();
  const controller = new AbortController();
  state.aiController = controller;
  const { games, books } = researchData(allSports);
  const context = buildResearchAIContext({
    answer: turn.answer, games, books, scope: allSports, snapshot: turn.snapshot,
  });
  turn.aiPending = true;
  updateChatReply(turn);
  try {
    const ai = await requestResearchAI({
      question: turn.question, context, history: state.chat.slice(-3, -1), signal: controller.signal,
    });
    if (!controller.signal.aborted) {
      if (ai) turn.ai = ai;
      state.aiStatus.connected = Boolean(ai);
      state.aiStatus.failed = !ai;
      updateAIStatus();
    }
  } finally {
    turn.aiPending = false;
    if (state.aiController === controller) state.aiController = null;
    updateChatReply(turn);
  }
}

function oddsRefreshInterval(sport) {
  return state.board.get(sport)?.games.some(game => game.inPlay) ? IN_PLAY_REFRESH_MS : REFRESH_MS;
}

function refreshOddsPage(force = false) {
  if (state.oddsView === 'predictions') {
    const age = Date.now() - (state.lastRequested.get(state.sport) ?? 0);
    if (force || age >= oddsRefreshInterval(state.sport)) void refreshOdds();
    void refreshPredictions(force);
    return;
  }
  if (state.slateRequest) return;
  const sports = slateSports();
  const now = Date.now();
  const oddsDue = sports.filter(sport => force || now - (state.lastRequested.get(sport) ?? 0) >= oddsRefreshInterval(sport));
  const scheduleDue = sports.filter(sport => {
    const fresh = ['available', 'unsupported'].includes(state.schedules.get(sport)?.status);
    return force || now - (state.scheduleRequested.get(sport) ?? 0) >= (fresh ? 15 * 60_000 : REFRESH_MS);
  });
  if (!oddsDue.length && !scheduleDue.length) return;
  const work = Promise.all([
    refreshPredictions(force),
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
    if (state.page !== 'odds' || state.oddsView !== 'sportsbooks') return;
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
  if (!sports.length && !force && Date.now() - state.predictionRequestedAt < IN_PLAY_REFRESH_MS) return null;

  const work = Promise.all([
    ...sports.map(async (sport, index) => {
      if (index) await new Promise(resolve => setTimeout(resolve, index * 620));
      await refreshOdds(sport);
    }),
    refreshPredictions(force),
  ]);
  state.researchRequest = work;
  if (state.page === 'research') refreshView();
  void work.finally(() => {
    state.researchRequest = null;
    if (state.page === 'research') refreshView();
  });
  return work;
}

function resolveResearchTurn(turn, previousAnswer, offline, forecast) {
  const { games, books, boards } = researchData(allSports);
  turn.books = books;
  const interpretation = interpretResearch(turn.question, { games, books });
  const question = interpretation.question;
  const finish = (answer) => {
    const markets = predictionMarkets();
    const prediction = (only) => predictionAnswer(question, { markets: predictionMarkets(), interpretation, only });
    const explicitPrediction = isPredictionQuestion(question);
    const sportsbook = () => analyzeResearch(question, { games, books, previousAnswer, interpretation });
    if (answer) {
      turn.answer = answer;
    } else if (explicitPrediction && !interpretation.ambiguity?.length) {
      turn.answer = prediction(true) ?? {
        title: 'Prediction-market search',
        summary: 'The connected markets returned no open price for that request. Try another game, market, or venue.',
        points: [], related: [],
      };
    } else {
      turn.answer = sportsbook();
      const requestedBook = liveBookRequest(question, books);
      if (!interpretation.ambiguity?.length && !requestedBook.book && !requestedBook.missing) {
        const generic = !interpretation.teams.length && ['Available sportsbook odds', 'In-play odds'].includes(turn.answer.title);
        if (!turn.answer.related?.length || generic) turn.answer = prediction(false) ?? turn.answer;
        if (!interpretation.teams.length && !turn.answer.sources?.length
          && ['Choose a matchup or market', 'Odds are unavailable', 'No listed fixtures', 'No matching odds on the board'].includes(turn.answer.title)) {
          const highlights = liveBoardHighlights(question, { games, books });
          turn.answer = highlights?.related.length ? highlights
            : predictionAnswer('Show current prediction markets', { markets, only: true }) ?? highlights ?? turn.answer;
        }
      }
    }
    const recordSnapshot = () => {
      const quotedSports = new Set((turn.answer.related ?? []).map(({ game }) => game.sport));
      const requestedSports = quotedSports.size ? quotedSports : new Set(interpretation.sports);
      turn.snapshot = boards
        .filter(({ sport }) => !requestedSports.size || requestedSports.has(sport))
        .map(({ fetchedAt }) => fetchedAt).sort()[0] ?? null;
    };
    const teams = interpretation.teams;
    const venues = predictionSourcesInQuestion(question);
    const restrictedBook = liveBookRequest(question, books);
    const canLookup = !answer && !turn.answer.related?.length && !turn.answer.sources?.length
      && !interpretation.ambiguity?.length && teams.length > 0 && teams.length <= 2
      && teams.every(team => team.sport === teams[0].sport)
      && !restrictedBook.book && !restrictedBook.missing
      && (!venues.length || venues.includes('Polymarket'))
      && !/\b(?:parlays?|props?|injuries|injury|weather|live scores?|final scores?|standings)\b/i.test(question);
    if (canLookup) {
      const fallback = turn.answer;
      turn.answer = null;
      return findTargetedPrediction(teams).then(() => {
        turn.answer = prediction(explicitPrediction) ?? fallback;
        recordSnapshot();
      });
    }
    recordSnapshot();
  };
  if (!offline && /\b(?:play|pick|bet|lock) of (?:the )?(?:day|night)\b|\b(?:best bet|top play) (?:today|tonight)\b/i.test(question)
    && !/\b(?:parlay|prediction markets?|polymarket|kalshi)\b/i.test(question)) {
    const scope = researchScope(question);
    const sport = scope.find(value => Object.hasOwn(teamModels, value))
      ?? interpretation.teams.find(team => Object.hasOwn(teamModels, team.sport))?.sport ?? 'nba';
    if ((scope.length && !scope.includes(sport)) || interpretation.teams.some(team => team.sport !== sport)) {
      finish({ title: 'Model coverage', summary: 'Verdict’s learning models currently cover NBA and NFL moneylines. NBA player props are in Model Learning.', related: [] });
      return;
    }
    const board = boards.find(snapshot => snapshot.sport === sport);
    const requested = liveBookRequest(question, books);
    const names = interpretation.teams.map(team => team.name);
    const eligible = (board?.games ?? []).filter(game => names.every(name => [game.home.name, game.away.name].includes(name)));
    const priceAge = Date.now() - Date.parse(board?.fetchedAt);
    if (!Number.isFinite(priceAge) || priceAge > 300_000 || requested.missing) {
      finish({ title: 'Current model prices unavailable',
        summary: requested.missing ? `The current board has no quotes from ${requested.missing}.` : `Verdict needs a recent ${TEAM_MODELS[sport].label} odds snapshot to rank today’s picks.`, related: [] });
      return;
    }
    return teamModels[sport].dailyPlay({ games: eligible, books: requested.book ? requested.books : books }).then(finish);
  }
  if (forecast && !interpretation.ambiguity?.length) {
    const sport = interpretation.sports[0] ?? researchScope(question)[0] ?? turn.priority[0] ?? 'nba';
    return answerForecast(question, { games, sport }).then(finish);
  }
  return finish(offline);
}

async function openResearch(question, { fromComposer = false, focusComposer = false } = {}) {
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
  const turn = { id: ++state.nextMessageId, question: clean, answer: null, snapshot: null, priority };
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
        turn.answer = { title: 'Could not complete the search', summary: 'Please try the question again. Your saved slips are available in My board.', points: [], related: [] };
      }
    })();
  } else {
    const lookup = resolveResearchTurn(turn, prior?.answer, offline, false);
    if (lookup) turn.ready = lookup;
  }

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
  } else {
    choosePage('research', { focus: true });
  }

  if (turn.ready) {
    await turn.ready;
    turn.ready = null;
    updateChatReply(turn);
  }
  const entries = matchupEntries(turn.answer?.related);
  if (state.page === 'research') {
    for (const { game } of turn.answer?.ticket ? entries : entries.slice(0, 1)) void refreshMatchupContext(turn, game);
  }
  void addOllamaReply(turn);
}

function refreshModelPage(force = false) {
  if (selectedModel === 'props') return;
  const refresh = teamModels[selectedModel].refresh(force);
  render();
  void refresh.then(() => {
    if (state.page === 'models') render();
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
    <div class="model-prop-actions"><button class="button primary" type="submit"${pending ? ' disabled' : ''}>Evaluate</button>
    <button class="button" type="submit" name="track" value="yes"${pending ? ' disabled' : ''}>Record forward pick</button></div>
  </form>`;
  const summary = data ? `<p><a href="https://www.espn.com/nba/player/gamelog/_/id/${data.id}" target="_blank" rel="noopener noreferrer">ESPN player game log</a>
    · ${e(PROP_STATS[data.stat])} ${data.line} · Over ${asPercent(data.estimate.over, 1)} · Under ${asPercent(1 - data.estimate.over, 1)}
    · ${data.estimate.average.toFixed(1)} average across ${data.estimate.sample} games</p>` : '';
  return `<section class="panel model-panel"><h2>NBA player props</h2>
    <p>Enter a line and optionally your quoted odds. The model updates its Over/Under estimate from the player’s most recent eight completed appearances.</p>
    ${form}<p role="status">${e(pending ? 'Loading ESPN game logs…' : error || data?.tracking || '')}</p>${summary}</section>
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

function modelPage() {
  const tabs = `<div class="chips model-tabs" aria-label="Model">${[['nba', 'NBA moneyline'], ['nfl', 'NFL moneyline'], ['props', 'NBA player props']]
    .map(([key, label]) => `<button class="chip ${selectedModel === key ? 'active' : ''}" data-model="${key}" aria-pressed="${selectedModel === key}">${label}</button>`).join('')}</div>`;
  const heading = pageTitle('Model Learning', 'Backtests, forward picks and unit profit and loss') + tabs;
  if (selectedModel === 'props') return heading + propsModelPage();
  const { label, testDays } = TEAM_MODELS[selectedModel];
  const { evaluated, picks, won, graded, profit, loss, error, pending, lastLoaded } = teamModels[selectedModel].snapshot();
  const history = evaluated?.backtest ?? [];
  const correct = history.filter(game => game.winner === game.prediction).length;
  const brier = history.length ? history.reduce((sum, game) =>
    sum + (game.probability - Number(game.winner === 'home')) ** 2, 0) / history.length : null;
  const test = history.length ? `<div class="model-table" tabindex="0" aria-label="Backtest game results">
    <table><thead><tr><th>Game</th><th>Model pick</th><th>Win estimate</th><th>Result</th></tr></thead>
    <tbody>${history.toReversed().map(game => `<tr>
      <td><a href="${e(game.source)}" target="_blank" rel="noopener noreferrer">${e(game.away.name)} at ${e(game.home.name)}</a><small>${dateLabel.format(new Date(game.startsAt))}</small></td>
      <td>${e(game[game.prediction].name)}</td>
      <td>${asPercent(game.prediction === 'home' ? game.probability : 1 - game.probability, 1)}</td>
      <td class="${game.winner === game.prediction ? 'model-won' : 'model-lost'}">${game.winner === game.prediction ? 'Won' : 'Lost'}</td>
    </tr>`).join('')}</tbody></table></div>` : '<p>Backtest results appear once both teams have enough completed games.</p>';
  const forward = picks.length ? `<div class="model-table" tabindex="0" aria-label="Forward test game results">
    <table><thead><tr><th>Selection</th><th>Recorded price</th><th>Win estimate</th><th>Result</th></tr></thead>
    <tbody>${picks.map(pick => `<tr><td>${e(pick.selection)}<small>${dateLabel.format(new Date(pick.recordedAt))} · ${e(pick.away)} at ${e(pick.home)}</small></td>
      <td>${e(formatOdds(pick.odds))}<small>${e(pick.book)}</small></td><td>${asPercent(pick.probability, 1)}</td>
      <td class="${pick.result === 'Won' ? 'model-won' : pick.result === 'Lost' ? 'model-lost' : ''}">${typeof pick.source === 'string' && pick.source.startsWith('https://www.espn.com/')
        ? `<a href="${e(pick.source)}" target="_blank" rel="noopener noreferrer">${e(pick.result)}</a>` : e(pick.result || 'Pending')}</td></tr>`).join('')}</tbody>
    </table></div>` : '<p>Ask Research for the play of the day to start recording model picks here.</p>';
  return `${heading}
    <div class="model-toolbar"><p role="status">${pending ? 'Loading ESPN results…' : error ? e(error)
      : lastLoaded ? `${evaluated.trained} completed games · ESPN results checked ${timeLabel.format(new Date(lastLoaded))} ET` : 'ESPN results'}</p>
      <button type="button" class="button compact" data-action="refresh-model"${pending ? ' disabled' : ''}>${icon('refresh')} Refresh results</button></div>
    <div class="model-grid">
      <section class="panel model-panel"><h2>Backtest</h2><p>Past ${testDays} days of ${label} winner predictions. Each day uses ratings from earlier days. This test measures prediction accuracy and uses game results only.</p>
        <dl><div><dt>Games</dt><dd>${history.length}</dd></div><div><dt>Accuracy</dt><dd>${history.length ? asPercent(correct / history.length, 1) : '—'}</dd></div>
        <div><dt>Brier score</dt><dd>${brier === null ? '—' : brier.toFixed(3)}</dd></div></dl>${test}</section>
      <section class="panel model-panel"><h2>Forward test</h2><p>Each selection is recorded before the game with its original OddsLink price. ESPN final results grade the picks saved in this browser.</p>
        <dl><div><dt>Graded picks</dt><dd>${graded}</dd></div><div><dt>Win rate</dt><dd>${graded ? asPercent(won / graded, 1) : '—'}</dd></div>
        ${modelUnits(profit, loss)}</dl>${forward}</section>
    </div>
    <details class="panel model-panel model-method"><summary>How the model learns</summary><p>Team ratings start at 1500 and update after each completed game using the difference between the predicted and actual result. ${label} ratings use completed ESPN results ${selectedModel === 'nba' ? 'from the latest 35 days' : 'from the current NFL season'}. A team needs three completed games to qualify. The daily pick is the ${label} moneyline with the highest positive estimated return at odds of −150 or better.</p></details>`;
}

function rail() {
  const ticket = workspaces.renderTicket();
  if (state.page === 'research') return ticket;
  return `${ticket}
    <section class="panel right-card"><h2>${icon('star')} Research prompts</h2><div class="right-prompts">${promptButtons(prompts().slice(0, 3))}</div></section>
    <section class="panel right-card"><h2>${icon('info')} Odds sources</h2><p>Sportsbook prices come from OddsLink. Prediction-market prices come from OddsLink and Polymarket.</p><button class="button subtle help-link" data-action="about">Method &amp; sources</button></section>`;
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
    board: workspaces.renderBoard,
  })[page]();
  const chat = page === 'research';
  const boardOnly = page === 'odds' || page === 'models';
  const heading = chat
    ? `<h1 id="chat-title">Research</h1><span class="chat-note chat-sr-only">${e(chatNote())}</span><span class="chat-ai-state chat-sr-only" role="status">${e(aiStatusLabel())}</span>`
    : `<div class="crumb"><span class="crumb-root">Workspace</span><span aria-hidden="true" class="separator">/</span><strong>${pageLabels[page]}</strong></div>`;
  const refresh = chat
    ? `<button class="button compact chat-refresh" type="button" data-action="refresh" aria-label="Refresh every odds source" title="Refresh every odds source"${state.researchRequest ? ' disabled' : ''}>${icon('refresh')}</button>`
    : page === 'odds' ? `<button class="button compact chat-refresh" type="button" data-action="refresh" aria-label="Refresh odds" title="Refresh odds"${oddsRefreshPending() ? ' disabled aria-busy="true"' : ''}>${icon('refresh')}</button>` : '';
  $app.innerHTML = `<div class="layout"><aside class="sidebar"><button class="brand" data-page="odds" aria-label="Verdict odds board"><span class="brand-mark"><img src="./icon-192.png" alt="" width="36" height="36"></span><span class="brand-copy"><strong>Verdict</strong><small>Sports research</small></span></button>
    <nav class="nav" aria-label="Workspace"><p class="nav-label">WORKSPACE</p>${navButtons()}</nav>
    <div class="sidebar-bottom"><span class="meta">Practice workspace</span></div></aside>
    <div class="content${chat ? ' content-research' : ''}"><header class="topbar">${heading}<div class="top-actions">${refresh}${chat ? '' : `<span class="desktop-only status ${boardData() && !state.errors.has(state.sport) ? 'is-live' : ''}">OddsLink</span>`}<button class="button compact ticket-jump" data-action="ticket" aria-label="Open practice ticket">${icon('ticket')} ${workspaces.ticketCount()}</button><button class="button compact" data-action="import">${icon('photo')} Import<span class="desktop-only"> slip</span></button></div></header>
    <div class="main-grid${chat ? ' chat-layout' : boardOnly ? ' wide' : ''}"><main id="main" tabindex="-1">${body}</main>${boardOnly ? '' : `<aside class="right" aria-label="Practice ticket and research tools">${rail()}</aside>`}</div></div>
    <nav class="mobile-nav" aria-label="Workspace">${navButtons()}</nav></div>`;
  const thread = $app.querySelector('#chat-thread');
  if (thread && scrollTop !== undefined) thread.scrollTop = scrollTop;
  if (thread) resizeComposer($app.querySelector('#research-question'));
  watchWinnerLookups();
}

function setResearchPickExpanded(card, open) {
  const reply = card.closest('[id^="chat-reply-"]');
  const turn = state.chat.find(item => item.id === Number(reply?.id.slice('chat-reply-'.length)));
  if (!turn) return;
  const index = card.dataset.matchupIndex ?? '0';
  turn.matchupPanels ??= new Set();
  const key = `${index}:open`;
  if (open) turn.matchupPanels.add(key);
  else turn.matchupPanels.delete(key);
  card.classList.toggle('is-expanded', open);
  const more = card.querySelector('.research-pick-more');
  if (more) more.inert = !open;
  const cue = open ? 'Hide details' : 'Details';
  const label = (card.getAttribute('aria-label') || 'this pick').replace(/ research$/, '');
  const detailsButton = card.querySelector('.matchup-details-cue');
  if (detailsButton) detailsButton.textContent = cue;
  card.querySelectorAll('[data-research-pick-toggle]').forEach(button => {
    button.setAttribute('aria-expanded', String(open));
    if (button.classList.contains('matchup-card-hit')) button.setAttribute('aria-label', `${cue} for ${label}`);
  });
}

function showDialog(title, content, matchup = false) {
  $dialog.classList.toggle('matchup-dialog', matchup);
  $dialog.setAttribute('aria-label', title);
  $dialog.innerHTML = `<div class="dialog-head"><h2>${e(title)}</h2><button class="icon-button" data-action="close" aria-label="Close">${icon('x')}</button></div><div class="${matchup ? 'matchup-dialog-body' : 'dialog-content'}">${content}</div>`;
  if (!$dialog.open) $dialog.showModal();
}

function showAbout() {
  showDialog('Method & sources', `<p>Sportsbook quotes come from the <a href="https://oddslink.app/docs/api-reference/operations/publicboard/" target="_blank" rel="noopener noreferrer">OddsLink public board</a>. The feed aggregates sportsbook prices and reports snapshot and sportsbook update times. Upcoming prices cover up to 36 hours where available.</p>
    <p>The 24- and 48-hour schedule also uses <a href="https://www.espn.com/" target="_blank" rel="noopener noreferrer">ESPN</a> fixtures where supported. Scheduled games can appear before a sportsbook quote reaches the feed.</p>
    <p>The prediction board shows contract buy prices in cents per $1. It uses direct <a href="https://docs.polymarket.com/" target="_blank" rel="noopener noreferrer">Polymarket prices</a> and rounded <a href="https://oddslink.app/blog/prediction-market-odds-explained/" target="_blank" rel="noopener noreferrer">exchange quotes from OddsLink</a>.</p>
    <p>Research uses the connected Ollama model to explain verified prices when the server is reachable. The exact source quotes and practice-slip selections stay attached to the answer.</p>
    <p>Matchup cards use exact-line sportsbook quotes for their market estimates. Team form and event updates come from <a href="https://www.espn.com/" target="_blank" rel="noopener noreferrer">ESPN</a> when a matching event is available.</p>
    <p>Suggested plays require −150 or better for each selection.</p>
    <p>Break-even probability equals one divided by decimal odds. No-vig consensus removes each book’s margin before averaging the available probabilities. Prices are grouped by identical outcomes and handicap. The sportsbook controls the price available to a customer.</p>
    <p>Practice tickets multiply decimal prices for a payout illustration. Events that share a game can be correlated. Grade recorded tickets after their results are known.</p>
    <p>The workflows were researched in the <a href="https://apps.apple.com/us/app/snapp-ai-picks-fantasy-dfs/id6789690562" target="_blank" rel="noopener noreferrer">Snapp AI App Store listing</a> and the <a href="https://www.trysnapp.ai/connectors/odds" target="_blank" rel="noopener noreferrer">official odds documentation</a>.</p>`);
}

let importRequest = 0;
function slipRow({ label = '', odds = '' } = {}) {
  return `<div class="slip-entry"><label>Selection<input name="label" value="${e(label)}" required maxlength="120" placeholder="Celtics moneyline"></label><label>Odds<input name="odds" inputmode="numeric" value="${e(odds === '' ? '' : formatOdds(odds))}" required placeholder="-110"></label><button type="button" class="icon-button" data-action="remove-row" aria-label="Remove selection">${icon('x')}</button></div>`;
}

function openImport() {
  importRequest++;
  showDialog('Import a practice slip', `<p>Upload a screenshot or paste slip text. Review the selections and prices before recording.</p>
    <label>Screenshot<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" id="slip-image"></label>
    <p id="ocr-status" role="status"></p>
    <label>Slip text<textarea id="slip-text" maxlength="12000" placeholder="Celtics moneyline -135&#10;Over 224.5 -110&#10;Stake $25"></textarea></label>
    <button type="button" class="button" data-action="parse-slip">Read slip text</button>
    <form class="slip-form" id="slip-form">
      <div class="slip-rows">${slipRow()}</div>
      <button type="button" class="button subtle" data-action="add-row">${icon('plus')} Add selection</button>
      <label>Stake ($)<input type="number" name="stake" min="0.01" max="100000" step="0.01" required value="25"></label>
      <label>Combined American odds (optional)<input name="combined" inputmode="numeric" placeholder="Enter the exact parlay price if known"></label>
      <p class="error" id="slip-error" role="alert"></p>
      <button class="button primary" type="submit">Record practice ticket</button>
    </form>`);
}

function applySlip(parsed) {
  const container = $dialog.querySelector('.slip-rows');
  if (parsed.selections.length) container.innerHTML = parsed.selections.slice(0, 20).map(slipRow).join('');
  if (parsed.stake > 0) $dialog.querySelector('[name=stake]').value = parsed.stake;
  if (parsed.ticketOdds) $dialog.querySelector('[name=combined]').value = formatOdds(parsed.ticketOdds);
  $dialog.querySelector('#ocr-status').textContent = parsed.selections.length
    ? `Found ${parsed.selections.length} selection${parsed.selections.length === 1 ? '' : 's'}. Check each price before saving.`
    : 'No selections found. Enter the details below or edit the slip text.';
}

function oddsValue(value) {
  const odds = Number(String(value).trim().replace(/[−–]/g, '-'));
  if (!Number.isInteger(odds) || Math.abs(odds) < 100 || Math.abs(odds) > 100000) {
    throw new Error('Enter American odds of at least +100 or -100 in magnitude.');
  }
  return odds;
}
function recordImport(form) {
  const data = new FormData(form);
  const labels = data.getAll('label');
  const prices = data.getAll('odds');
  try {
    const legs = labels.map((label, index) => {
      const odds = oddsValue(prices[index]);
      const selection = String(label).trim();
      if (!selection) throw new Error('Enter a name for each selection.');
      return { id: crypto.randomUUID(), label: selection, description: 'Imported selection', odds, probability: undefined, book: 'Slip import' };
    });
    const exact = String(data.get('combined') ?? '').trim();
    const combined = exact ? oddsValue(exact) : null;
    workspaces.recordTicket({ legs, stake: Number(data.get('stake')), decimal: combined ? 1 / impliedProbability(combined) : undefined });
    $dialog.close();
    choosePage('board');
    notify('Practice ticket recorded.');
  } catch (error) {
    $dialog.querySelector('#slip-error').textContent = error.message;
  }
}

function liveLeg(id) {
  const [gameId, marketId, optionId, bookId] = id.split('|');
  const game = [...state.board.values()].flatMap(({ games }) => games).find(({ id: key }) => gameId === key);
  const market = game?.markets.find(({ id: key }) => marketId === String(key));
  const option = market?.options.find(({ id: key }) => optionId === String(key));
  const book = ([...state.board.values()].find(({ games }) => games.some(({ id: key }) => key === gameId))?.books ?? []).find(({ id: key }) => bookId === key);
  if (!option || !book || !option.odds[book.id]) return null;
  return legFor(game, market, option, book, option.odds[book.id]);
}

function stageParlay(turnId) {
  const answer = state.chat.find(turn => turn.id === Number(turnId))?.answer;
  if (!answer?.ticket || answer.related.length < 2) return;
  const quotes = answer.related.map(({ game, market, option, best }) => legFor(game, market, option, best.book, best.odds));
  const current = quotes.map(quote => liveLeg(quote.id));
  if (quotes.some((quote, index) => current[index]?.odds !== quote.odds)) {
    notify('A parlay price changed or expired. Ask for an updated parlay.');
    return;
  }
  try {
    workspaces.stageTicket(current, { stake: answer.ticket.stake });
    $app.querySelector(`[data-parlay="${CSS.escape(String(turnId))}"]`)?.focus({ preventScroll: true });
    notify('Parlay added to your practice slip.');
  } catch (error) {
    notify(error.message);
  }
}

function addFromPrice(id, previousPrice) {
  const leg = liveLeg(id);
  if (!leg) {
    notify('This price is no longer in the current feed.');
    return;
  }
  if (previousPrice !== undefined && Number(previousPrice) !== leg.odds) {
    notify(`Price changed to ${formatOdds(leg.odds)}. Use the latest quote on the odds board.`);
    return;
  }
  workspaces.addLeg(leg);
  const focus = `[data-price="${CSS.escape(id)}"]`;
  if (state.matchup && $dialog.open) renderMatchupDialog(focus);
  else $app.querySelector(focus)?.focus({ preventScroll: true });
}

document.addEventListener('click', (event) => {
  if (workspaces.handleClick(event)) return;
  if (event.target === $dialog) {
    $dialog.close();
    return;
  }
  const slipButton = event.target.closest('button[data-price], button[data-parlay]');
  const pickCard = event.target.closest('.is-pick-compact');
  if (pickCard) {
    const toggle = event.target.closest('[data-research-pick-toggle]');
    const interactive = event.target.closest('a, button, input, textarea, select, summary, label');
    const expanded = pickCard.classList.contains('is-expanded');
    if (interactive && !toggle) event.stopPropagation();
    else if (!expanded || toggle || event.target.closest('.matchup-pick-header')) {
      setResearchPickExpanded(pickCard, !expanded);
      return;
    }
  }
  if (slipButton?.closest('.is-pick-compact')) event.stopPropagation();
  const button = event.target.closest('button');
  if (!button) return;
  const { page, sport, hours, game, prediction, market, ask, price, parlay, action, oddsView } = button.dataset;
  if (page) choosePage(page, { focus: true });
  const model = button.dataset.model;
  if (state.page === 'models' && ['nba', 'nfl', 'props'].includes(model)) {
    selectedModel = model;
    render();
    refreshModelPage();
    $app.querySelector(`[data-model="${model}"]`)?.focus({ preventScroll: true });
  }
  if (allSports.includes(sport) || sport === 'all') {
    state.oddsSport = sport;
    if (sport !== 'all') state.sport = sport;
    state.predictionLimit = 12;
    render();
    refreshOddsPage();
    $app.querySelector(`[data-sport="${CSS.escape(sport)}"]`)?.focus({ preventScroll: true });
  }
  if (hours === '24' || hours === '48') {
    state.oddsHours = Number(hours);
    render();
    $app.querySelector(`[data-hours="${hours}"]`)?.focus({ preventScroll: true });
  }
  if (game) openBoardMatchup(game);
  if (prediction) openPredictionCard(prediction);
  if (market && state.matchup) {
    state.matchup.type = market;
    state.matchup.pick = '';
    state.matchup.showAllBooks = false;
    renderMatchupDialog(`[data-market="${CSS.escape(market)}"]`);
  }
  if (ask) {
    if ((state.matchup || selectedExchange) && $dialog.open) $dialog.close();
    void openResearch(ask, { focusComposer: event.detail === 0 });
  }
  if (price) addFromPrice(price, button.dataset.quotedPrice);
  if (parlay) stageParlay(parlay);
  if (action === 'import') openImport();
  if (action === 'about') showAbout();
  if (oddsView === 'sportsbooks' || oddsView === 'predictions') {
    state.oddsView = oddsView;
    render();
    refreshOddsPage();
    $app.querySelector(`[data-odds-view="${oddsView}"]`)?.focus({ preventScroll: true });
  }
  if (action === 'refresh') {
    if (state.page === 'research') void refreshResearchSources([], true);
    else refreshOddsPage(true);
  }
  if (action === 'refresh-model' && state.page === 'models') refreshModelPage(true);
  if (action === 'more-predictions') { state.predictionLimit += 12; render(); }
  if (action === 'books' && state.matchup) {
    state.matchup.showAllBooks = !state.matchup.showAllBooks;
    renderMatchupDialog('[data-action="books"]');
  }
  if (action === 'ticket') {
    if (!document.querySelector('.right')) choosePage('board');
    const ticket = document.querySelector('.right');
    ticket?.setAttribute('tabindex', '-1');
    ticket?.focus({ preventScroll: true });
    ticket?.scrollIntoView({ block: 'start' });
  }
  if (action === 'close') $dialog.close();
  if (action === 'parse-slip') applySlip(parseSlipText($dialog.querySelector('#slip-text').value));
  if (action === 'add-row') {
    const rows = $dialog.querySelector('.slip-rows');
    if (rows.children.length < 20) {
      rows.insertAdjacentHTML('beforeend', slipRow());
      rows.lastElementChild.querySelector('input').focus();
    }
  }
  if (action === 'remove-row') {
    const row = button.closest('.slip-entry');
    if (row.parentElement.children.length > 1) row.remove();
    else row.querySelectorAll('input').forEach((input) => { input.value = ''; });
  }
});
document.addEventListener('toggle', onMatchupToggle, true);
document.addEventListener('submit', (event) => {
  if (workspaces.handleSubmit(event)) return;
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
  if (event.target.id === 'slip-form') {
    event.preventDefault();
    recordImport(event.target);
  }
});
document.addEventListener('input', (event) => {
  if (event.target.id === 'research-question') {
    state.draft = event.target.value;
    resizeComposer(event.target);
    $app.querySelector('.chat-send').disabled = !state.draft.trim();
  }
  workspaces.handleInput?.(event);
});
document.addEventListener('keydown', (event) => {
  if (event.target.id !== 'research-question' || event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (event.target.value.trim()) event.target.form.requestSubmit();
});
document.addEventListener('change', async (event) => {
  if (event.target.id === 'board-matchup-pick' && state.matchup) {
    state.matchup.pick = event.target.value;
    renderMatchupDialog('#board-matchup-pick');
    return;
  }
  if (workspaces.handleChange(event)) return;
  if (event.target.id !== 'slip-image' || !event.target.files[0]) return;
  const request = ++importRequest;
  const active = () => request === importRequest && $dialog.open;
  const status = $dialog.querySelector('#ocr-status');
  status.textContent = 'Preparing screenshot recognition…';
  try {
    const parsed = await readSlipImage(event.target.files[0], { onProgress: (fraction, message) => {
      if (active()) status.textContent = `${message} ${Math.round(fraction * 100)}%`;
    } });
    if (!active()) return;
    $dialog.querySelector('#slip-text').value = parsed.text;
    applySlip(parsed);
  } catch (error) {
    if (active()) status.textContent = error.message || 'Reading failed. Paste the slip text instead.';
  }
});
$dialog.addEventListener('close', () => {
  importRequest++;
  const game = state.matchup?.game;
  const exchange = selectedExchange;
  selectedExchange = null;
  state.matchup = null;
  if (exchange && state.page === 'odds') $app.querySelector(`[data-prediction="${CSS.escape(exchange.key)}"]`)?.focus({ preventScroll: true });
  if (game && state.page === 'odds') {
    const fixture = slateFixtures([game.sport]).find(fixture => fixture.id === game.id || sameScheduledMatchup(fixture, game));
    if (fixture) $app.querySelector(`[data-game="${CSS.escape(slateGameKey(fixture))}"]`)?.focus({ preventScroll: true });
  }
  if (game && state.page === 'research') $app.querySelector('#research-question')?.focus({ preventScroll: true });
});
window.addEventListener('popstate', () => {
  const requested = location.hash.slice(1);
  state.page = Object.hasOwn(pageLabels, requested) ? requested : 'odds';
  render();
  if (state.page === 'research') {
    scrollChat();
    void refreshResearchSources();
  }
  if (state.page === 'odds') refreshOddsPage();
  if (state.page === 'models') refreshModelPage();
});
if (location.hash === '#home') history.replaceState(null, '', '#odds');
if (Object.hasOwn(pageLabels, location.hash.slice(1))) state.page = location.hash.slice(1);
render();

if (state.page === 'research') {
  void refreshResearchSources();
  void loadAIStatus();
} else if (state.page === 'odds') refreshOddsPage();
else if (state.page === 'models') refreshModelPage();
setInterval(() => {
  if (document.hidden) return;
  if (state.page === 'research') void refreshResearchSources();
  else if (state.page === 'odds') refreshOddsPage();
}, IN_PLAY_REFRESH_MS);
