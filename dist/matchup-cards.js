import { formatOdds, impliedProbability, isPlayableOdds } from './engine.js';
import { buildMatchupEvidence } from './matchup-evidence.js';
import { buildMatchupCase } from './matchup-case.js';
import { matchupWinSignal } from './live-analysis.js';
import { starsFromEdge } from './model/strength.js';
import { followUpChips, propResearchChips } from './follow-ups.js';
import { quoteAgeForBookName, quoteAgeForGame, quoteAgeHtml } from './quote-age.js';

const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const points = new Intl.NumberFormat('en-US', { signDisplay: 'exceptZero', maximumFractionDigits: 1 });
const gameTime = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  timeZone: 'America/New_York', timeZoneName: 'short',
});
const gameDay = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', timeZone: 'America/New_York',
});

const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

const percentage = value => Number.isFinite(value) ? percent.format(value) : '—';

export function matchupEntries(related = []) {
  const seen = new Set();
  return related.filter(({ game, market, option, best }) => {
    if (!game?.id || !market?.id || !option?.id || !best?.book) return false;
    const key = JSON.stringify([game.id, market.id, option.id]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function matchupContextKey(game) {
  return JSON.stringify([game.sport, game.away.name, game.home.name, game.startsAt]);
}

function safeProviderUrl(value, hosts) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && hosts.includes(url.hostname) ? url.href : '';
  } catch {
    return '';
  }
}

function providerLink(value, label) {
  const url = safeProviderUrl(value, ['www.espn.com', 'espn.com', 'site.api.espn.com']);
  return url ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>` : '';
}

function teamRecord(team) {
  return team?.records?.find(record => /^(?:overall|total)$/i.test(record.label))?.summary
    ?? team?.records?.[0]?.summary;
}

function teamRow(team, stat, scheduleTeam) {
  const logoHosts = ['a.espncdn.com', 'a1.espncdn.com', 'secure.espncdn.com'];
  const logo = safeProviderUrl(stat?.logo, logoHosts) || safeProviderUrl(scheduleTeam?.logo, logoHosts);
  const scheduleRank = scheduleTeam?.rank;
  const rank = Number.isInteger(stat?.rank) ? stat.rank
    : Number.isInteger(scheduleRank) && scheduleRank > 0 && scheduleRank <= 25 ? scheduleRank : null;
  const scheduleRecord = scheduleTeam?.record;
  const record = teamRecord(stat) ?? (typeof scheduleRecord === 'string' && /^\d{1,3}[-–]\d{1,3}(?:[-–]\d{1,3})?$/.test(scheduleRecord) ? scheduleRecord : '');
  const abbrev = stat?.abbreviation || team.code || team.name.slice(0, 3);
  return `<div class="matchup-team"><span class="matchup-mark">${logo
    ? `<img src="${escape(logo)}" alt="" width="32" height="32" loading="lazy" referrerpolicy="no-referrer">`
    : escape(abbrev)}</span><span class="matchup-team-text">${rank === null ? '' : `<small class="matchup-team-rank">#${rank}</small>`}<strong>${escape(team.name)}</strong>
    ${record ? `<small>${escape(record)}</small>` : ''}</span></div>`;
}

function matchupHead(game) {
  const start = oddsTime(game.startsAt);
  const live = game.inPlay ? '<span class="matchup-live">Live</span>' : '';
  return `<div class="matchup-head"><span class="matchup-league">${escape(game.league || game.sport?.toUpperCase())}</span>
    <div>${live}${start ? `<time datetime="${escape(game.startsAt)}">${escape(start)}</time>` : ''}</div></div>`;
}

function matchupTeams(game, context, scheduleFallback) {
  return `<div class="matchup-teams">${['away', 'home'].map(side => {
    const team = game[side];
    const stat = context?.teams?.find(detail => (detail.requestedSide ?? detail.side) === side);
    return teamRow(team, stat, scheduleFallback ? team : undefined);
  }).join('')}</div>`;
}

function factorPanel(kind, label, notes) {
  if (!notes.length) return '';
  return `<section class="matchup-factor is-${kind}"><h4>${label}</h4>
    <ul>${notes.map(note => `<li>${escape(note)}</li>`).join('')}</ul></section>`;
}

function oddsTime(value) {
  const date = new Date(value ?? NaN);
  return Number.isFinite(date.valueOf()) ? gameTime.format(date) : '';
}

function detailPanel(name, label, content, index, panels) {
  return `<details class="matchup-section" data-matchup-panel="${name}"${panels.has(index + ':' + name) ? ' open' : ''}><summary>${label}</summary>${content}</details>`;
}

function quoteMarkup(evidence, game) {
  if (!evidence.offers.length) return '';
  return `<ul class="matchup-books">${evidence.offers.map(({ book, odds, quotedAt, selected }) => {
      const time = oddsTime(quotedAt);
      const age = quoteAgeHtml(quoteAgeForGame(game, book));
      return `<li${selected ? ' class="is-selected"' : ''}><span>${escape(book.name)}${time ? `<small>${escape(time)}</small>` : ''}</span><span class="price-stack"><strong>${escape(formatOdds(odds))}</strong>${age}</span></li>`;
  }).join('')}</ul>`;
}

function followUpBar(entry) {
  const chips = entry?.playerProp ? propResearchChips(entry) : followUpChips(entry);
  if (!chips.length) return '';
  const matchup = entry?.playerProp
    ? `${entry.playerName} ${entry.statLabel || ''}`.trim()
    : `${entry.game.away.name} versus ${entry.game.home.name}`;
  return `<div class="follow-up-chips" role="group" aria-label="Follow up on ${escape(matchup)}">${chips.map((chip) => {
    const routed = chip.kind
      ? ` data-follow-kind="${escape(chip.kind)}" data-follow-game="${escape(entry.game.id)}" data-follow-market="${escape(entry.market.id)}" data-follow-option="${escape(entry.option.id)}" data-follow-side="${escape(entry.option.id)}"`
      : '';
    return `<button type="button" class="chip follow-up-chip" data-ask="${escape(chip.ask)}"${routed}>${escape(chip.label)}</button>`;
  }).join('')}</div>`;
}

function alternateList(evidence) {
  if (!evidence.alternateLines.length) return '';
  const lines = evidence.alternateLines.map(({ label, bestOffer }) =>
    `<li><span>${escape(label)}<small>${escape(bestOffer.book.name)}</small></span><strong>${escape(formatOdds(bestOffer.odds))}</strong></li>`).join('');
  return `<section class="matchup-context-group"><h4>Alternate lines</h4><ul class="matchup-books">${lines}</ul></section>`;
}

function injuryParts(note) {
  const pieces = String(note.title).split(' · ');
  if (pieces.length < 2) return { player: note.title, status: '' };
  return { player: pieces.slice(0, -1).join(' · '), status: pieces.at(-1) };
}

function injuryStatusClass(status) {
  const value = status.toLowerCase();
  if (/\bout\b/.test(value)) return 'is-out';
  if (/day[-\s]?to[-\s]?day|questionable|doubtful/.test(value)) return 'is-watch';
  if (/probable/.test(value)) return 'is-probable';
  return 'is-neutral';
}

function resultClass(result) {
  if (result === 'W') return 'is-win';
  if (result === 'L') return 'is-loss';
  return 'is-tie';
}

function recentTeamCard(team) {
  const wins = team.recent.filter(game => game.result === 'W').length;
  const scored = team.recent.filter(game => Number.isFinite(game.scoreFor) && Number.isFinite(game.scoreAgainst));
  const margin = scored.length ? scored.reduce((sum, game) => sum + game.scoreFor - game.scoreAgainst, 0) / scored.length : null;
  const marginClass = margin > 0 ? 'is-positive' : margin < 0 ? 'is-negative' : '';
  const games = team.recent.map(game => {
    const score = [game.scoreFor, game.scoreAgainst].every(Number.isFinite) ? `${game.scoreFor}–${game.scoreAgainst}` : '';
    const href = safeProviderUrl(game.url, ['www.espn.com', 'espn.com', 'site.api.espn.com']);
    const opponent = `<span class="form-opponent">${escape(game.opponent)}</span>`;
    const scoreMarkup = score ? `<span class="form-score">${escape(score)}</span>` : '';
    const matchup = `${opponent}${scoreMarkup}`;
    const linked = href
      ? `<a class="form-game-main" href="${escape(href)}" target="_blank" rel="noopener noreferrer">${matchup}</a>`
      : `<span class="form-game-main">${matchup}</span>`;
    const played = new Date(game.date ?? NaN);
    const date = Number.isFinite(played.valueOf()) ? gameDay.format(played) : '';
    const place = game.side === 'away' ? 'Away' : 'Home';
    const result = ['W', 'L', 'T'].includes(game.result) ? game.result : '–';
    return `<li class="form-game"><span class="form-result ${resultClass(game.result)}" aria-label="${result === 'W' ? 'Win' : result === 'L' ? 'Loss' : 'Tie'}">${escape(result)}</span><span class="form-place">${place}</span>${linked}${date ? `<time datetime="${escape(played.toISOString())}">${escape(date)}</time>` : ''}</li>`;
  }).join('');
  return `<article class="form-team-card"><header class="form-team-head"><strong>${escape(team.name)}</strong><span class="form-chip">${wins} of last ${team.recent.length} won</span>${margin === null ? '' : `<span class="form-chip ${marginClass}">${escape(points.format(margin))} avg. margin</span>`}</header><ul class="form-games">${games}</ul></article>`;
}

function injuryRow(note) {
  const { player, status } = injuryParts(note);
  const name = providerLink(note.url, player) || `<span>${escape(player)}</span>`;
  const pill = status ? `<span class="form-status ${injuryStatusClass(status)}">${escape(status)}</span>` : '';
  const meta = [note.team ? `<span>${escape(note.team)}</span>` : '', note.detail ? `<small>${escape(note.detail)}</small>` : ''].join('');
  return `<li class="form-injury">${name}${pill}${meta ? `<span class="form-injury-meta">${meta}</span>` : ''}</li>`;
}

function contextSection(context, entry) {
  const { source, event, teams, notes } = context ?? {};
  const otherNotes = [['lineup', 'Lineups'], ['news', 'Matchup news']].flatMap(([type, label]) => {
    const items = (notes ?? []).filter(note => note.type === type && note.title);
    return items.length ? [`<section class="form-block"><h4>${label}</h4><ul class="form-note-list">${items.map(note =>
      `<li><span class="form-note-title">${providerLink(note.url, note.title) || escape(note.title)}</span>${note.team ? `<small>${escape(note.team)}</small>` : ''}${note.detail ? `<p>${escape(note.detail)}</p>` : ''}</li>`).join('')}</ul></section>`] : [];
  });
  const injuries = (notes ?? []).filter(note => note.type === 'injury' && note.title);
  const recentTeams = (teams ?? []).filter(team => team.recent?.length);
  const line = entry?.option?.line ?? entry?.market?.line;
  const previous = [...new Map((teams ?? []).flatMap(team => team.recent ?? [])
    .filter(game => game.id && Number.isFinite(game.scoreFor) && Number.isFinite(game.scoreAgainst))
    .map(game => [game.id, game.scoreFor + game.scoreAgainst])).values()];
  const total = entry?.market?.type === 'total' && Number.isFinite(line) && previous.length
    ? `<p class="form-note">Recent final scores · ${previous.filter(score => score < line).length} under, ${previous.filter(score => score > line).length} over, ${previous.filter(score => score === line).length} at ${escape(line)} across ${previous.length} distinct games.</p>` : '';
  const recent = recentTeams.length
    ? `<section class="form-block"><h4>Recent results</h4><div class="form-team-grid">${recentTeams.map(recentTeamCard).join('')}</div></section>` : '';
  const injuryBlock = injuries.length
    ? `<section class="form-block"><h4>Injury reports</h4><ul class="form-injury-list">${injuries.map(injuryRow).join('')}</ul></section>`
    : recent || otherNotes.length
      ? `<section class="form-block"><h4>Injury reports</h4><p class="form-empty">${context?.detailsAvailable === false ? 'ESPN injury reports are unavailable.' : 'No injury reports listed.'}</p></section>` : '';
  const sourceLink = providerLink(source?.url, 'ESPN matchup page');
  const body = context?.matched
    ? `<div class="form-panel">${event?.venue ? `<p class="form-venue"><span>${escape(event.venue)}</span></p>` : ''}${total}${recent}${injuryBlock}${otherNotes.join('')}
      ${!recent && !injuries.length && !otherNotes.length ? '<p class="form-empty">ESPN matched this fixture. Recent results and event updates are unavailable.</p>' : ''}
      <p class="form-source">${sourceLink || 'Source · ESPN'}</p></div>`
    : context === undefined ? '<p role="status">Checking matchup context…</p>'
      : '<p>ESPN matchup context is unavailable for this event.</p>';
  return `<section class="matchup-context-group form-updates"><h4>Team form &amp; updates</h4>${body}</section>`;
}

function teamSnapshot(game, context, signal, side) {
  const team = game?.[side];
  if (!team) return '';
  const detail = context?.teams?.find(item => (item.requestedSide ?? item.side) === side);
  const record = (detail?.records?.find(item => item.label === 'Overall') ?? detail?.records?.[0])?.summary ?? team.record;
  const recent = (detail?.recent ?? []).filter(row => Number.isFinite(row.scoreFor) && Number.isFinite(row.scoreAgainst));
  const wins = recent.filter(row => row.result === 'W').length;
  const losses = recent.filter(row => row.result === 'L').length;
  const ties = recent.length - wins - losses;
  const margin = recent.length ? recent.reduce((sum, row) => sum + row.scoreFor - row.scoreAgainst, 0) / recent.length : null;
  const stats = [record && ['Record', record], recent.length > 0 && [`Last ${recent.length}`, `${wins}–${losses}${ties ? '–' + ties : ''}`],
    margin !== null && ['Avg. margin', points.format(margin)]].filter(Boolean);
  const labels = Object.entries(signal?.chances ?? {}).map(([key, chance]) => {
    const name = key === 'draw' ? 'Draw' : game[key]?.code ?? game[key]?.name;
    return `<span>${escape(name)} <strong>${percentage(chance)}</strong></span>`;
  });
  return `${labels.length ? `<div class="matchup-win-chips">${labels.join('')}<small>${escape(signal.source)}</small></div>` : ''}
    ${stats.length ? `<div class="matchup-snapshot"><span>${escape(team.code ?? team.name)} form</span><dl>${stats.map(([key, value]) =>
      `<div><dt>${key}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl></div>` : ''}`;
}

function strengthStars(entry, gapPoints) {
  if (Number.isInteger(entry?.stars) && entry.stars >= 1 && entry.stars <= 5) return entry.stars;
  const edge = [entry?.edge, entry?.expectedReturn, entry?.gap].find(value => Number.isFinite(value));
  if (Number.isFinite(edge)) return starsFromEdge(edge);
  if (Number.isFinite(gapPoints)) return starsFromEdge(gapPoints / 100);
  return null;
}

function strengthMarkup(entry, gapPoints) {
  const stars = strengthStars(entry, gapPoints);
  if (!stars) return '';
  const filled = '★'.repeat(stars);
  const empty = '☆'.repeat(5 - stars);
  return `<p class="verdict-strength" aria-label="Strength ${stars} out of 5"><span class="verdict-strength-stars" aria-hidden="true">${filled}<span class="is-empty">${empty}</span></span> <strong>${stars}/5</strong></p>`;
}

function playRating(game, context, side, quote) {
  if (!quote || !side || game?.inPlay || game?.sport === 'soccer' || !isPlayableOdds(quote.odds)) return '';
  const chance = context?.prediction?.[side];
  if (!Number.isFinite(chance)) return '';
  const edge = (chance - impliedProbability(quote.odds)) * 100;
  const stars = edge < 1 ? 0 : edge < 3 ? 1 : edge < 5 ? 2 : edge < 7 ? 3 : edge < 10 ? 4 : 5;
  const explanation = `ESPN model ${percentage(chance)} · Break-even ${percentage(impliedProbability(quote.odds))} · Edge ${points.format(edge)} pp`;
  return `<div class="matchup-play-rating" title="${escape(explanation)}"><strong>${stars ? `Bet strength ${stars}/5` : 'Pass · Below the model threshold'}</strong>
    ${stars ? `<span class="matchup-stars" aria-hidden="true">${'★'.repeat(stars)}<span>${'★'.repeat(5 - stars)}</span></span>` : ''}
    <small>${escape(explanation)}</small></div>`;
}

export function setPickExpanded(card, open) {
  if (!card?.classList) return;
  const expanded = Boolean(open);
  card.classList.toggle('is-expanded', expanded);
  const more = card.querySelector?.('.research-pick-more');
  if (more) {
    more.hidden = !expanded;
    more.inert = !expanded;
  }
  const cue = expanded ? 'Hide details' : 'Details';
  const label = String(card.getAttribute?.('aria-label') || 'this pick').replace(/ research$/, '');
  const detailsButton = card.querySelector?.('.matchup-details-cue');
  if (detailsButton) detailsButton.textContent = cue;
  card.querySelectorAll?.('[data-research-pick-toggle]')?.forEach((button) => {
    button.setAttribute('aria-expanded', String(expanded));
    if (button.classList?.contains('matchup-card-hit')) button.setAttribute('aria-label', `${cue} for ${label}`);
  });
}

function playerCaseMarkup(entry) {
  const notes = entry.playerCase || {};
  const support = factorPanel('support', 'Player case', notes.support || []);
  const risks = factorPanel('risk', 'Risk checks', notes.risks || []);
  const log = Array.isArray(notes.log) ? notes.log : [];
  const games = log.map((row) => {
    const played = new Date(row.starts ?? NaN);
    const when = Number.isFinite(played.valueOf()) ? gameDay.format(played) : '';
    const minutes = Number.isFinite(row.minutes) ? `${row.minutes.toFixed(0)} min` : '';
    const value = Number.isFinite(row.value) ? String(row.value) : '';
    return `<li><span>${escape(row.opponent || 'Opponent')}</span>${when ? `<time datetime="${escape(played.toISOString())}">${escape(when)}</time>` : ''}${minutes ? `<span>${escape(minutes)}</span>` : ''}${value ? `<strong>${escape(value)}</strong>` : ''}</li>`;
  }).join('');
  const logBlock = games ? `<section class="form-block"><h4>Recent game log</h4><ul class="prop-log">${games}</ul></section>` : '';
  const status = entry.researchStatus ? `<p class="form-empty" role="status">${escape(entry.researchStatus)}</p>` : '';
  const body = support || risks || logBlock || status
    ? `${support}${risks}${logBlock}${status}`
    : '<p class="form-empty">Player context from ESPN has not loaded for this prop.</p>';
  return `<section class="research-pick-section"><h3>Matchup research</h3><div class="matchup-research-body"><section class="verdict-case">${body}</section></div></section>`;
}

function renderPlayerPick(entry, index, panels, { followUps = false } = {}) {
  const { game, option, market, best } = entry;
  if (!game?.away?.name || !game?.home?.name || !option || !market || !best?.book) return '';
  const expanded = Boolean(panels?.has?.(index + ':open'));
  const chance = Number(entry.modelProbability);
  const share = Number.isFinite(chance) ? Math.min(100, Math.max(0, chance * 100)) : null;
  const selectionColor = option.id === 'under' ? 'coral' : 'mint';
  const label = `${entry.playerName || market.player || 'Player'} ${entry.statLabel || market.label || ''}`.trim();
  const matchup = `${game.away.code || game.away.name} at ${game.home.code || game.home.name}`;
  const meta = [entry.teamCode, entry.position, matchup].filter(Boolean).join(' · ');
  const start = oddsTime(game.startsAt);
  const ring = share === null ? '' : `<div class="matchup-ring is-${selectionColor}" style="--chance:${share.toFixed(3)}%" role="img" aria-label="${escape(`Model win chance ${percentage(chance)}`)}">
        <div class="matchup-ring-label"><strong>${percentage(chance)}</strong><small>Model</small></div></div>`;
  const cue = expanded ? 'Hide details' : 'Details';
  return `<section class="matchup-card is-chat-result is-pick-compact${expanded ? ' is-expanded' : ''}" data-matchup-index="${index}" data-pick-key="${escape(entry.pickKey || '')}" aria-label="${escape(label)} research">
      <div class="matchup-pick-header">
        <button type="button" class="matchup-card-hit" data-research-pick-toggle aria-expanded="${expanded}" aria-label="${cue} for ${escape(label)}"></button>
        <div class="matchup-head"><span class="matchup-league">${escape(game.league || game.sport?.toUpperCase() || 'Props')}</span>
          <div>${game.inPlay ? '<span class="matchup-live">Live</span>' : ''}${start ? `<time datetime="${escape(game.startsAt)}">${escape(start)}</time>` : ''}</div></div>
        <div class="matchup-intro">
          <div class="matchup-player-id">${market.athleteId ? `<button type="button" class="prop-open-player" data-prop-player="${escape(`${game.sport}:${market.athleteId}`)}"><strong>${escape(entry.playerName || market.player)}</strong></button>` : `<strong>${escape(entry.playerName || market.player)}</strong>`}<small>${escape(meta)}</small></div>
          ${ring}
        </div>
      </div>
      <div class="matchup-offer">
        <div><small>${escape(entry.statLabel || 'Prop')} · main line</small><h3>${escape(option.label)}</h3></div>
        <div class="matchup-price-stack"><strong class="matchup-price is-quiet">${escape(formatOdds(best.odds))}</strong>
        ${quoteAgeHtml(quoteAgeForGame(game, best.book))}</div>
      </div>
      ${strengthMarkup(entry)}
      <button type="button" class="matchup-details-cue" data-research-pick-toggle aria-expanded="${expanded}">${cue}</button>
      ${followUps ? followUpBar(entry) : ''}
      <div class="research-pick-more"${expanded ? '' : ' hidden inert'}><div class="research-pick-more-inner">${playerCaseMarkup(entry)}</div></div>
    </section>`;
}

function chanceChips(game, chances, source) {
  const rows = Object.entries(chances || {}).filter(([, value]) => Number.isFinite(value));
  if (rows.length < 2) return '';
  const labels = rows.map(([key, value]) => {
    const name = key === 'draw' ? 'Draw' : key === 'over' ? 'Over' : key === 'under' ? 'Under' : (game[key]?.code || game[key]?.name || key);
    return `<span>${escape(name)} <strong>${percentage(value)}</strong></span>`;
  });
  return `<div class="matchup-win-chips">${labels.join('')}<small>${escape(source)}</small></div>`;
}

function renderCard(entry, books, context, action, index, panels, { disclose, extraResearch = '', scheduleFallback = false, readPrice, preferEdge, followUps = false } = {}) {
  if (entry?.playerProp) return renderPlayerPick(entry, index, panels, { followUps });
  const { game, option, market, best, gap } = entry;
  const evidence = buildMatchupEvidence(entry, books, { benchmark: Number.isFinite(gap) && gap > 0 ? 'other-books' : 'all' });
  if (!evidence) return '';
  const { outcomes, marketChance, breakEven, gapPercentagePoints, settlement } = evidence;
  const selectionColor = option.id === 'under' ? 'coral' : 'mint';
  const modelGap = Number.isFinite(entry.modelProbability) && Number.isFinite(breakEven) ? entry.modelProbability - breakEven : null;
  const estimateTitle = settlement === 'push' ? 'No-vig side share' : 'No-vig estimate';
  const winner = market.type === 'moneyline' ? matchupWinSignal(game, books, { context }) : null;
  const matchupCase = buildMatchupCase(entry, context);
  const espnChance = market.type === 'moneyline' && Number.isFinite(context?.prediction?.[option.id]) ? context.prediction[option.id] : null;
  const postedModel = Number.isFinite(entry.modelChances?.[option.id]) ? entry.modelChances[option.id]
    : Number.isFinite(entry.modelProbability) ? entry.modelProbability : null;
  let chance = postedModel;
  let ringCaption = 'Model';
  let ringSource = 'Verdict model';
  if (chance == null && espnChance != null) {
    chance = espnChance;
    ringCaption = 'ESPN';
    ringSource = 'ESPN model';
  } else if (chance == null && outcomes.length && Number.isFinite(marketChance)) {
    chance = marketChance;
    ringCaption = 'Market';
    ringSource = 'Market estimate';
  } else if (chance == null && Number.isFinite(winner?.chances?.[option.id])) {
    chance = winner.chances[option.id];
    ringCaption = winner.impliedOnly ? 'Implied' : winner.source === 'ESPN model' ? 'ESPN' : 'Market';
    ringSource = winner.source || '';
  }
  const share = Number.isFinite(chance) ? Math.min(100, Math.max(0, chance * 100)) : null;
  const delta = Number.isFinite(gapPercentagePoints) ? `${points.format(gapPercentagePoints)} pp` : '—';
  const shownPrice = Number.isInteger(best.odds) && best.odds >= -250 && Math.abs(best.odds) >= 100 && best.odds <= 10_000;
  const playable = isPlayableOdds(best.odds) || shownPrice;
  const actionMarkup = playable ? action(entry) : '';
  const floorNote = playable ? '' : '<p class="matchup-floor">Price lookup · Plays start at −150</p>';
  const statGrid = `<dl class="matchup-stats">${modelGap === null ? '' : `<div><dt>Verdict model</dt><dd>${percentage(entry.modelProbability)}</dd></div><div><dt>Model edge</dt><dd>${points.format(modelGap * 100)} pp${modelGap <= 0 ? ' · Pass' : ''}</dd></div>`}<div><dt>${estimateTitle}</dt><dd>${percentage(marketChance)}</dd></div>
      <div><dt>${settlement === 'push' ? 'Break-even excluding pushes' : 'Break-even'}</dt><dd>${percentage(breakEven)}</dd></div>
      <div><dt>Market gap</dt><dd class="${gapPercentagePoints > 0 ? 'is-positive' : gapPercentagePoints < 0 ? 'is-negative' : ''}">${delta}</dd></div></dl>`;
  const analysis = `${chanceChips(game, matchupCase.chances, matchupCase.chanceSource)}
    <div class="matchup-evidence">${factorPanel('support', 'Matchup factors', matchupCase.factors)}
      ${factorPanel('risk', 'Risk checks', matchupCase.risks)}</div>`;
  const offers = quoteMarkup(evidence, game);
  const priceSection = offers ? `<section class="research-pick-section"><h3>Sportsbook prices · ${evidence.offers.length}</h3>${offers}</section>` : '';
  const extraOdds = priceSection + alternateList(evidence);
  const additional = extraOdds ? detailPanel('additional', 'Additional odds', extraOdds, index, panels) : '';
  const form = contextSection(context, entry);
  const head = matchupHead(game);
  const intro = `<div class="matchup-intro">
      ${matchupTeams(game, context, scheduleFallback)}
      ${share === null ? '' : `<div class="matchup-ring is-${selectionColor}" style="--chance:${share.toFixed(3)}%" role="img" aria-label="${escape(percentage(chance) + ' · ' + ringSource)}">
        <div class="matchup-ring-label"><strong>${percentage(chance)}</strong><small>${ringCaption}</small></div></div>`}
    </div>`;
  const offer = `<div class="matchup-offer">
      <div><small>${escape(market.label)} · ${escape(best.book.name)}</small><h3>${escape(option.label)}</h3></div>
      <div class="matchup-price-stack"><strong class="matchup-price">${escape(formatOdds(best.odds))}</strong>
      ${quoteAgeHtml(quoteAgeForGame(game, best.book))}
      ${entry.fairLabel ? `<small class="matchup-fair">${escape(entry.fairLabel)}</small>` : ''}</div>
    </div>${entry.playableText ? `<p class="matchup-price-limit">${escape(entry.playableText)}</p>` : ''}${preferEdge?.(game.sport) ? (modelGap !== null ? `<p class="verdict-strength"><strong>Model edge ${points.format(modelGap*100)} pp</strong></p>` : '') : strengthMarkup(entry, gapPercentagePoints)}`;
  const breakEvenLabel = Number.isFinite(breakEven) && settlement !== 'push'
    ? `<span>Break-even <strong>${percentage(breakEven)}</strong></span>` : '';
  const quick = disclose
    ? (actionMarkup ? `<div class="matchup-quick matchup-actions">${actionMarkup}</div>` : '')
    : `<div class="matchup-quick matchup-actions">${breakEvenLabel}${actionMarkup || floorNote}</div>`;
  const quoteTimestamp = oddsTime(evidence.selection.quotedAt);
  const latest = readPrice?.(entry);
  const quoteReview = `<div class="matchup-price-review">
    ${quoteTimestamp ? `<small>Original quote · ${escape(quoteTimestamp)}</small>` : ''}
    ${readPrice ? `<button type="button" class="button compact subtle" data-quote-recheck="${escape(JSON.stringify([game.id, market.id, option.id]))}"${latest?.pending ? ' disabled' : ''}>${latest?.pending ? 'Checking price…' : 'Recheck price'}</button>` : ''}
    ${latest?.text ? `<p role="status">${escape(latest.text)}</p>` : ''}
  </div>`;
  const label = `${escape(game.away.name)} versus ${escape(game.home.name)}`;
  const chips = followUps ? followUpBar(entry) : '';
  if (disclose) {
    const detail = disclose(analysis + form + extraResearch, index);
    const expanded = Boolean(panels?.has?.(index + ':open'));
    const cue = expanded ? 'Hide details' : 'Details';
    return `<section class="matchup-card is-chat-result is-pick-compact${expanded ? ' is-expanded' : ''}" data-matchup-index="${index}" aria-label="${label} research">
      <div class="matchup-pick-header">
        <button type="button" class="matchup-card-hit" data-research-pick-toggle aria-expanded="${expanded}" aria-label="${cue} for ${label}"></button>
        ${head}${intro}
      </div>
      ${offer}
      <button type="button" class="matchup-details-cue" data-research-pick-toggle aria-expanded="${expanded}">${cue}</button>
      ${quick}
      ${chips}
      <div class="research-pick-more"${expanded ? '' : ' hidden inert'}><div class="research-pick-more-inner">
        ${market.type === 'moneyline' ? playRating(game, context, option.id, best) : ''}${quoteReview}${teamSnapshot(game, context, null, option.id === 'away' ? 'away' : 'home')}${floorNote}${detail}${statGrid}${additional}</div></div>
    </section>`;
  }
  return `<section class="matchup-card" data-matchup-index="${index}" aria-label="${label} research">
    ${head}${intro}${offer}${quick}${statGrid}${analysis}${form}${additional}
  </section>`;
}

export function renderMatchupCards(entries, { books, readContext, action, panels = new Set(), disclose, showAll = false, readPrice, preferEdge, followUps = false }) {
  if (!entries.length) return '';
  if (disclose && (showAll || entries.length > 1)) {
    const legs = entries.map((entry, index) =>
      renderCard(entry, books, readContext(entry.game), action, index, panels, { disclose, readPrice, preferEdge, followUps })).join('');
    return `<div class="matchup-card-stack" aria-label="${showAll ? 'Parlay legs' : 'Picks'}">${legs}</div>`;
  }
  const [first, ...rest] = entries;
  const more = rest.map((entry, offset) => {
    const index = offset + 1;
    const card = renderCard(entry, books, readContext(entry.game), action, index, panels, { readPrice, preferEdge, followUps });
    return `<details class="matchup-section matchup-more" data-matchup-extra="${index}"${panels.has('extra:' + index) ? ' open' : ''}>
      <summary>${escape(entry.option.label)} · ${escape(formatOdds(entry.best.odds))}</summary>${card}</details>`;
  }).join('');
  return renderCard(first, books, readContext(first.game), action, 0, panels, {
    disclose, readPrice, preferEdge, followUps, extraResearch: more ? `<div class="matchup-card-stack">${more}</div>` : '',
  });
}

function boardForm(entry, context) {
  const teams = (context?.teams ?? []).map(team => {
    const rows = (team.recent ?? []).filter(row => Number.isFinite(row.scoreFor) && Number.isFinite(row.scoreAgainst));
    if (!rows.length) return null;
    const average = key => rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
    return { ...team, rows, scored: average('scoreFor'), allowed: average('scoreAgainst'),
      wins: rows.filter(row => row.result === 'W').length };
  }).filter(Boolean);
  const support = [];
  const risks = [];
  if (!teams.length) return { support, risks, take: context === undefined
    ? 'Checking recent results and team news…' : 'Recent team results are unavailable for a form-based read.' };
  const form = team => `${team.name} won ${team.wins} of its last ${team.rows.length} and averaged ${team.scored.toFixed(1)} scored and ${team.allowed.toFixed(1)} allowed.`;
  const [first, second] = teams;
  if (!second) return { support, risks, take: `${form(first)} Recent results are only available for this team.` };
  const option = entry?.option;
  const line = option?.line ?? entry?.market.line;
  const totals = entry?.market.type === 'total' && Number.isFinite(line);
  if (totals) {
    const scores = [...new Map(teams.flatMap(team => team.rows.map(row => [row.id, row.scoreFor + row.scoreAgainst]))).values()];
    const matching = scores.filter(score => option.id === 'over' ? score > line : score < line).length;
    (matching > scores.length / 2 ? support : risks).push(`${matching} of ${scores.length} distinct recent games finished ${option.id} ${line}.`);
  }
  const selected = teams.find(team => (team.requestedSide ?? team.side) === option?.id);
  const other = teams.find(team => team !== selected);
  if (selected) {
    (selected.scored >= selected.allowed ? support : risks).push(form(selected));
    (other.scored > other.allowed ? risks : support).push(form(other));
  } else {
    support.push(form(first), form(second));
  }
  const injuries = (context?.notes ?? []).filter(note => note.type === 'injury').length;
  if (injuries) risks.push(`ESPN lists ${injuries} injury ${injuries === 1 ? 'update' : 'updates'} for these teams. Lineup changes can affect recent-form estimates.`);
  risks.push('Recent scores reflect different opponents and can shift with changes in the lineup.');
  const home = (first.requestedSide ?? first.side) === 'home' ? first : second;
  const away = home === first ? second : first;
  const homeScore = (home.scored + away.allowed) / 2;
  const awayScore = (away.scored + home.allowed) / 2;
  const expected = totals ? homeScore + awayScore : homeScore - awayScore;
  const take = totals ? `Recent scoring and defense point to a combined ${expected.toFixed(1)} against the ${line} line.`
    : (Math.abs(expected) < .05 ? 'Recent scoring and defense put the teams even in a simple form comparison.'
      : `${expected > 0 ? home.name : away.name} grades ${Math.abs(expected).toFixed(1)} points higher in a simple comparison of recent scoring and defense.`);
  return { support, risks, take };
}

function renderBoardTake(game, { entry, books, context, action, panels, details, ask, winSignal, contracts }) {
  const signal = winSignal ?? (game ? matchupWinSignal(game, books, { context }) : null);
  const [favorite, chance] = Object.entries(signal?.chances ?? {}).sort((left, right) => right[1] - left[1])[0] ?? [];
  const modelChance = Number.isFinite(entry?.modelChances?.[entry?.option?.id]) ? entry.modelChances[entry.option.id]
    : Number.isFinite(entry?.modelProbability) ? entry.modelProbability : null;
  const selectedSide = entry?.market.type === 'moneyline' ? entry.option.id
    : favorite ?? 'home';
  const teamSide = selectedSide === 'draw' ? 'home' : selectedSide;
  const quote = entry?.market.type === 'moneyline' ? entry.best : signal?.prices[selectedSide];
  const sources = entry?.best.book.name ?? quote?.book ?? '';
  const pairedPrice = entry ? formatOdds(entry.best.odds) : quote ? formatOdds(quote.odds) : '';
  const selection = entry?.option.label ?? (selectedSide === 'draw' ? 'Draw' : `${game?.[selectedSide]?.name} ML`);
  const favoriteLabel = favorite === 'draw' ? 'Draw' : game?.[favorite]?.code ?? game?.[favorite]?.name;
  const age = entry?.best?.book?.id
    ? quoteAgeHtml(quoteAgeForGame(game, entry.best.book))
    : quote ? quoteAgeHtml(quoteAgeForBookName(game, sources, books)) : '';
  const price = pairedPrice
    ? `<div class="matchup-offer"><div><small>${escape(entry?.market.label ?? 'Moneyline')} · ${escape(sources)}</small>
      <h3>${escape(selection)}</h3></div><span class="matchup-price-stack"><strong class="matchup-price">${escape(pairedPrice)}</strong>${age}</span></div>`
    : '<p class="matchup-insight">Winner prices have not posted for this matchup.</p>';
  const { support, risks, take } = boardForm(entry, context);
  const matchupCase = entry?.game ? buildMatchupCase(entry, context) : { factors: [], risks: [], chances: null, chanceSource: '' };
  const caseFactors = matchupCase.factors.length ? matchupCase.factors : support;
  const caseRisks = matchupCase.risks.length ? matchupCase.risks : risks;
  const footer = `<div class="matchup-actions">${entry && isPlayableOdds(entry.best.odds) ? action(entry) : ''}${ask ?? ''}</div>`;
  return `<section class="matchup-card verdict-board-take" data-matchup-index="0" aria-label="Matchup breakdown">
    ${game ? `${matchupHead(game)}<div class="matchup-intro">${matchupTeams(game, context, true)}
      <div class="matchup-ring${Number.isFinite(modelChance ?? chance) ? '' : ' is-unpriced'}" role="img" aria-label="${escape(Number.isFinite(modelChance) ? `${selection} ${percentage(modelChance)} · Verdict model` : Number.isFinite(chance) ? `${favoriteLabel} ${percentage(chance)} · ${signal.source}` : 'Win estimate unavailable')}"${Number.isFinite(modelChance ?? chance) ? ` style="--chance:${((modelChance ?? chance) * 100).toFixed(2)}%"` : ''}>
        <div class="matchup-ring-label"><strong>${percentage(modelChance ?? chance)}</strong><small>${escape(Number.isFinite(modelChance) ? 'Model' : Number.isFinite(chance) ? signal.impliedOnly ? 'Implied' : favoriteLabel : 'No line')}</small></div></div></div>
      ${teamSnapshot(game, context, signal, teamSide)}` : ''}
    ${price}${footer}
    ${!entry || entry.market.type === 'moneyline' ? playRating(game, context, selectedSide, quote) : ''}
    <section class="matchup-insight verdict-take"><h4>✦ Verdict read</h4><p>${escape(take)}</p></section>
    ${caseFactors.length || caseRisks.length ? `<section class="verdict-case"><h4>Matchup case</h4>
      ${chanceChips(game, matchupCase.chances, matchupCase.chanceSource)}
      ${factorPanel('support', 'Matchup factors', caseFactors)}
      ${factorPanel('risk', 'Risk checks', caseRisks)}
    </section>` : ''}
    ${game ? contextSection(context, entry) : ''}
    ${details ? detailPanel('additional', 'Additional odds', details, 0, panels) : ''}
  </section>`;
}

export function renderBoardMatchupCard(game, { entry, books = [], context, action = () => '', panels = new Set(), boardTake = false, details, ask, winSignal, contracts = {} } = {}) {
  if (boardTake) return renderBoardTake(game, { entry, books, context, action, panels, details, ask, winSignal, contracts });
  if (!game?.away?.name || !game?.home?.name) return '';
  if (entry?.game && entry.game.id === game.id && entry.market && entry.option && entry.best) {
    const card = renderCard({ ...entry, game }, books, context, action, 0, panels, { scheduleFallback: true });
    if (card) return card;
  }
  return `<section class="matchup-card" data-matchup-index="0" aria-label="${escape(game.away.name)} versus ${escape(game.home.name)} research">
    ${matchupHead(game)}${matchupTeams(game, context, true)}
    <p class="matchup-insight">Sportsbook odds have not posted for this matchup.</p>
    ${contextSection(context, null)}
  </section>`;
}
