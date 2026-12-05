/** Conversational Verdict chat bubbles and the reply pills above the composer. */

import { formatOdds, impliedProbability } from './engine.js';
import { qualifyingPriceReport } from './follow-ups.js';
import { recentTeamCard } from './matchup-cards.js';

const SHOPPING = /no-?vig|vigorish|\bvig\b|de-?vig|devig|overround|break-?even|comparable books|other books|sportsbooks?|compare books|qualifying price|playable down to|cents of room|\bbet line\b|book comparison|market estimate|margin is removed|book shopping|what price would qualify/i;

const MULTI_WORD_NICKS = ['trail blazers', 'red sox', 'white sox', 'blue jays', 'maple leafs', 'blue jackets', 'golden knights', 'red wings', 'red bulls'];

const kickoffClock = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York', timeZoneName: 'short',
});

const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

export function shoppingBoilerplate(text) {
  return SHOPPING.test(String(text ?? ''));
}

function cleanText(text) {
  const sentences = String(text ?? '').split(/(?<=[.!?])\s+/).map(part => part.trim()).filter(Boolean);
  const kept = sentences.filter(sentence => sentence && !shoppingBoilerplate(sentence));
  return kept.join(' ').trim();
}

export function shortTeam(name) {
  const text = String(name ?? '').trim();
  const lower = text.toLowerCase();
  const multi = MULTI_WORD_NICKS.find(suffix => lower.endsWith(suffix));
  if (multi) {
    const nick = text.slice(text.length - multi.length);
    return nick.replace(/\b[a-z]/g, letter => letter.toUpperCase());
  }
  return text.split(/\s+/).filter(Boolean).at(-1) || text;
}

function formatPct(percent) {
  const rounded = Math.round(percent * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function isLean(answer) {
  return answer?.lean !== false;
}

function modelChance(answer, entry) {
  const reason = `${entry?.reason || ''} ${answer?.reason || ''}`;
  if (/requested draftkings side/i.test(reason)) return null;
  const value = Number(entry?.modelProbability ?? answer?.modelProbability);
  return Number.isFinite(value) && value > 0.02 && value < 0.98 ? value : null;
}

function draftKingsOdds(entry) {
  const odds = entry?.option?.odds || {};
  const direct = Number(odds.draftkings ?? odds.dk);
  if (Number.isFinite(direct) && Math.abs(direct) >= 100) return direct;
  const book = entry?.best?.book;
  const posted = Number(entry?.best?.odds);
  if (book && (book.id === 'draftkings' || book.id === 'dk' || /draft\s*kings/i.test(book.name || ''))
    && Number.isFinite(posted) && Math.abs(posted) >= 100) return posted;
  return null;
}

function postedPrice(entry) {
  const draftKings = draftKingsOdds(entry);
  if (draftKings != null) return { name: 'DraftKings', odds: draftKings };
  const book = entry?.best?.book;
  const odds = Number(entry?.best?.odds);
  if (book?.name && Number.isFinite(odds) && Math.abs(odds) >= 100) return { name: book.name, odds };
  return null;
}

function priceClause(entry) {
  const posted = postedPrice(entry);
  if (!posted) return '';
  const label = formatOdds(posted.odds);
  if (label === '–') return '';
  const type = entry?.market?.type;
  if (posted.name === 'DraftKings' && (type === 'total' || type === 'player-prop')) return `DraftKings has it at ${label}.`;
  return `${posted.name} has ${label}.`;
}

export function selectionTitle(entry) {
  const game = entry?.game;
  const market = entry?.market;
  const option = entry?.option;
  const type = market?.type;
  if (type === 'player-prop') {
    const player = String(market?.player || entry?.playerName || '').trim();
    const side = option?.id === 'under' ? 'Under' : 'Over';
    const line = option?.line ?? market?.line;
    const statName = entry?.statLabel || market?.statLabel || String(market?.stat || '').replaceAll('_', ' ');
    const stat = statName ? ` ${statName}` : '';
    const named = player ? `${player} ${side} ${line ?? ''}${stat}` : (option?.label || 'This prop');
    return named.replace(/\s+/g, ' ').trim();
  }
  if (type === 'total') {
    const side = option?.id === 'under' ? 'Under' : 'Over';
    const line = option?.line ?? market?.line;
    return Number.isFinite(Number(line)) ? `${side} ${Number(line)}` : (option?.label || 'The total');
  }
  const team = option?.id === 'home' ? game?.home?.name : option?.id === 'away' ? game?.away?.name : '';
  const short = shortTeam(team || option?.label || '');
  if (type === 'spread') {
    const raw = Number(option?.line ?? (option?.id === 'home' ? -Number(market?.line) : market?.line));
    if (Number.isFinite(raw)) return `${short} ${raw > 0 ? `+${raw}` : raw}`;
    return short;
  }
  return short ? `${short} ML` : (option?.label || 'This side');
}

function takeaway(title, probability, lean) {
  const name = String(title || 'This side').replace(/[.]+$/, '');
  if (!Number.isFinite(probability)) return lean ? `${name} is a lean.` : `${name} is the play.`;
  const pct = probability * 100;
  if (!lean) return `${name} is the play at ${formatPct(pct)}%.`;
  if (pct < 55.2) return `${name} is a thin lean, around ${Math.round(pct)}%.`;
  if (pct < 60) return `${name} is a modest lean at ${formatPct(pct)}%.`;
  return `${name} is a lean at ${formatPct(pct)}%.`;
}

function teamDetail(context, game, side) {
  const teams = context?.teams || [];
  return teams.find(team => (team.requestedSide ?? team.side) === side)
    || teams.find(team => team.name && team.name === game?.[side]?.name)
    || null;
}

function recordSummary(team, label) {
  const summary = team?.records?.find(record => record.label === label)?.summary;
  return typeof summary === 'string' && /^\d{1,3}-\d{1,3}(?:-\d{1,3})?$/.test(summary) ? summary : '';
}

function scoredRecent(team) {
  return (team?.recent || []).filter(game =>
    ['W', 'L', 'T'].includes(game?.result)
    && Number.isFinite(Number(game.scoreFor))
    && Number.isFinite(Number(game.scoreAgainst)));
}

function formClause(team, gameName) {
  const recent = scoredRecent(team);
  if (!recent.length) return '';
  const wins = recent.filter(game => game.result === 'W').length;
  const losses = recent.filter(game => game.result === 'L').length;
  const ties = recent.filter(game => game.result === 'T').length;
  const record = ties ? `${wins}–${losses}–${ties}` : `${wins}–${losses}`;
  const name = shortTeam(gameName || team?.name || team?.shortName);
  if (recent.length === 1) {
    const verb = recent[0].result === 'W' ? 'won' : recent[0].result === 'L' ? 'lost' : 'tied';
    return `${name} ${verb} their last game`;
  }
  return `${name} went ${record} in the last ${recent.length}`;
}

function injuryItems(context) {
  return (context?.notes || []).filter(note => note?.type === 'injury' && note.title).map(note => {
    const pieces = String(note.title).split(' · ');
    const status = pieces.length > 1 ? pieces.at(-1).trim() : '';
    const player = (pieces.length > 1 ? pieces.slice(0, -1).join(' · ') : note.title).trim();
    return {
      player,
      status,
      team: note.team || '',
      detail: note.detail || '',
    };
  }).filter(item => item.player);
}

function teamInjuryGroups(game, context) {
  const items = injuryItems(context);
  const remaining = new Set(items);
  const groups = ['away', 'home'].map(side => {
    const team = teamDetail(context, game, side);
    const labels = [game[side].name, team?.name, team?.shortName, team?.code].filter(Boolean).map(name => name.toLowerCase());
    const rows = items.filter(item => labels.includes(item.team.toLowerCase()));
    rows.forEach(item => remaining.delete(item));
    return { name: game[side].name, rows, unavailable: context.matched === false || context.detailsAvailable === false };
  });
  if (remaining.size) groups.push({ name: 'Team unconfirmed', rows: [...remaining] });
  return groups;
}

function injuryPhrase(item) {
  const status = item.status ? item.status.toLowerCase() : 'listed';
  const detail = item.detail ? ` (${item.detail})` : '';
  return `${item.player} is ${status}${detail}`;
}

function whenLabel(game) {
  const date = new Date(game?.startsAt ?? NaN);
  if (!Number.isFinite(date.valueOf())) return '';
  if (game?.inPlay) return 'This game is live.';
  const sport = game?.sport;
  const word = sport === 'nfl' || sport === 'ncaaf' ? 'Kickoff'
    : sport === 'mlb' ? 'First pitch'
      : sport === 'nhl' ? 'Puck drop'
        : ['nba', 'ncaab', 'wnba'].includes(sport) ? 'Tip-off' : 'Start time';
  const time = ['cs2', 'lol', 'dota2', 'valorant'].includes(sport)
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
    : kickoffClock.format(date);
  return `${word} is ${time}.`;
}

function callLine(answer) {
  return isLean(answer) ? 'The spot is a lean, not a strict play.' : 'The spot is playable.';
}

function riskLine(answer, injuries) {
  const notable = injuries.find(item => /out|doubtful|questionable/i.test(item.status));
  if (notable) return `${injuryPhrase(notable)}, which can swing this side.`;
  if (isLean(answer)) return 'The model hasn’t found enough of an advantage to recommend this line.';
  return 'The edge depends on the posted line. Recheck if the price moves.';
}

function starterLine(context, player) {
  const needle = String(player || '').trim().toLowerCase();
  if (needle.length < 3) return '';
  for (const note of context?.notes || []) {
    if (note?.type !== 'lineup' || !note.detail) continue;
    const names = note.detail.split(',').map(name => name.trim().toLowerCase()).filter(Boolean);
    const listed = names.some(name => name === needle || name.endsWith(` ${needle}`) || needle.endsWith(name));
    if (listed) {
      const team = note.team ? `${note.team} ` : '';
      return `ESPN lists ${player} among the ${team}starters.`;
    }
  }
  return '';
}

function playerInjury(injuries, player) {
  const needle = String(player || '').trim().toLowerCase();
  if (!needle) return null;
  return injuries.find(item => item.player.toLowerCase() === needle || item.player.toLowerCase().endsWith(` ${needle}`)) || null;
}

function matchupLine(entry) {
  const away = entry.game.away.name;
  const home = entry.game.home.name;
  const type = entry.market?.type;
  const market = type === 'moneyline' ? 'moneyline'
    : type === 'spread' ? 'spread'
      : type === 'total' ? 'total'
        : type === 'player-prop' ? `${entry.market.player || 'player'} prop`
          : 'line';
  return `${away} at ${home}, ${market}.`;
}

function homeRoadLine(entry, context) {
  const away = teamDetail(context, entry.game, 'away');
  const home = teamDetail(context, entry.game, 'home');
  const awayRoad = recordSummary(away, 'Away');
  const homeHome = recordSummary(home, 'Home');
  const parts = [];
  if (awayRoad) parts.push(`${shortTeam(away?.name || entry.game.away.name)} are ${awayRoad} on the road`);
  if (homeHome) parts.push(`${shortTeam(home?.name || entry.game.home.name)} are ${homeHome} at home`);
  return parts.length ? `${parts.join('. ')}.` : '';
}

function formLine(entry, context) {
  const away = teamDetail(context, entry.game, 'away');
  const home = teamDetail(context, entry.game, 'home');
  const records = [formClause(away, entry.game.away.name), formClause(home, entry.game.home.name)].filter(Boolean);
  const margins = [[away, entry.game.away.name], [home, entry.game.home.name]].flatMap(([team, name]) => {
    const games = scoredRecent(team);
    if (games.length < 2) return [];
    const margin = games.reduce((sum, game) => sum + Number(game.scoreFor) - Number(game.scoreAgainst), 0) / games.length;
    return [`${shortTeam(name)} ${margin > 0 ? "+" : ""}${margin.toFixed(1)}`];
  });
  return records.length ? `${records.join('. ')}.${margins.length ? ` Average margin: ${margins.join(', ')}.` : ''}` : '';
}

function recentTeamGroups(game, context) {
  return context ? ['away', 'home'].flatMap(side => {
    const recent = scoredRecent(teamDetail(context, game, side)).slice(0, 5);
    return recent.length ? [{ name: game[side].name, recent }] : [];
  }) : [];
}

function loggedPropBullets(entry) {
  const notes = entry?.playerCase;
  const log = Array.isArray(notes?.log) ? notes.log.filter(row => Number.isFinite(Number(row.value))) : [];
  const support = Array.isArray(notes?.support) ? notes.support.map(cleanText).filter(Boolean) : [];
  const risks = Array.isArray(notes?.risks) ? notes.risks.map(cleanText).filter(line => line && !shoppingBoilerplate(line)) : [];
  if (!log.length && !support.length && !risks.length) return null;
  const player = entry.playerName || entry.market?.player || 'This player';
  const stat = entry.statLabel || entry.market?.stat || 'stat';
  const line = entry.option?.line ?? entry.market?.line;
  const side = entry.option?.id === 'under' ? 'Under' : 'Over';
  const team = entry.teamName || entry.market?.team || '';
  const volume = support.filter(sentence => /minutes|attempts|carries|listed as|usage/i.test(sentence));
  const form = [...support, ...risks].filter(sentence => /finished above|recent marks|of the last/i.test(sentence));
  const site = support.filter(sentence => /\b(?:home|away) against\b/i.test(sentence));
  const otherRisks = risks.filter(sentence => !form.includes(sentence));
  const bullets = [{ head: 'Player', text: `${player} ${side} ${line ?? ''} ${stat}${team ? ` for ${team}` : ''}.`.replace(/\s+/g, ' ').trim() }];
  if (volume.length) bullets.push({ head: 'Volume / Role', text: volume.join(' ') });
  if (form.length) bullets.push({ head: 'Form', text: form.join(' ') });
  else if (log.length && Number.isFinite(Number(line))) {
    const hits = log.filter(row => Number(row.value) > Number(line)).length;
    const marks = log.slice().reverse().map(row => row.value).join(', ');
    bullets.push({ head: 'Form', text: `${hits} of the last ${log.length} ESPN games finished above ${line}. Recent marks: ${marks}.` });
  } else bullets.push({ head: 'Form', text: 'No completed games for this stat are in the ESPN log yet.' });
  bullets.push({ head: 'Matchup', text: [matchupLine(entry), ...site].filter(Boolean).join(' ') });
  bullets.push({ head: 'Risk', text: otherRisks[0] || 'No extra risk is listed in the ESPN game log.' });
  return bullets.slice(0, 5);
}

function propReply(entry, entries, answer, context) {
  const injuries = injuryItems(context);
  const player = entry.market?.player || '';
  const hurt = playerInjury(injuries, player);
  const logged = loggedPropBullets(entry);
  const volume = starterLine(context, player);
  const bullets = logged || [];
  if (!logged) {
    if (volume) bullets.push({ head: 'Volume / Role', text: volume });
    bullets.push({ head: 'Matchup', text: matchupLine(entry) });
    bullets.push({ head: 'Main risk', text: hurt ? `${injuryPhrase(hurt)}, which can swing the prop.` : riskLine(answer, []) });
    const tonight = whenLabel(entry.game);
    if (tonight) bullets.push({ head: 'Tonight', text: tonight });
  }
  const others = injuries.filter(item => item !== hurt).slice(0, 2);
  if (others.length && bullets.length < 5) {
    bullets.push({ head: 'Injuries', text: `${others.map(injuryPhrase).join('. ')}.` });
  }
  const also = entries.slice(1, 3).map(item => selectionTitle(item)).filter(Boolean);
  if (also.length && bullets.length < 5) bullets.push({ head: 'Also', text: also.join('. ') + '.' });
  const closeBits = [
    hurt ? `${injuryPhrase(hurt)}.` : '',
    callLine(answer),
  ].filter(Boolean);
  return {
    lead: takeaway(selectionTitle(entry), modelChance(answer, entry), isLean(answer)),
    price: priceClause(entry),
    bullets: bullets.slice(0, 5),
    close: closeBits.join(' '),
    more: [],
  };
}

function gameReply(entry, entries, answer, context) {
  const injuries = context ? injuryItems(context) : [];
  const bullets = [{ head: 'Matchup', text: matchupLine(entry) }];
  const form = context ? formLine(entry, context) : '';
  const splits = context ? homeRoadLine(entry, context) : '';
  if (form) bullets.push({ head: 'Form', text: form });
  if (splits) bullets.push({ head: 'Home/Road', text: splits });
  if (entry.reason && !/requested draftkings side/i.test(entry.reason)) bullets.push({ head: 'Price read', text: entry.reason });
  bullets.push({ head: 'Main risk', text: riskLine(answer, injuries) });
  if (answer.replyFocus === 'risk') {
    const notable = injuries.find(item => /out|doubtful|questionable/i.test(item.status));
    const price = String(entry.playableText || '').match(/[+−-]\d{3,5}/)?.[0];
    const change = price ? `Recheck at ${price} or better and confirm the model still qualifies it.`
      : notable && /questionable|doubtful/i.test(notable.status) ? `Reassess when ${notable.player}’s status is confirmed.`
      : 'Reassess if the price or confirmed lineup changes.';
    return {
      lead: takeaway(selectionTitle(entry), modelChance(answer, entry), isLean(answer)),
      price: priceClause(entry),
      bullets: [
        ...(form ? [{ head:'Recent form', text:form }] : [{ head:'Matchup', text:matchupLine(entry) }]),
        { head:'Main risk', text:notable ? `${injuryPhrase(notable)}.` : riskLine(answer, []) },
        { head:'What would change the call', text:change },
      ],
    };
  }
  const close = whenLabel(entry.game);
  return {
    lead: takeaway(selectionTitle(entry), modelChance(answer, entry), isLean(answer)),
    price: priceClause(entry),
    bullets: bullets.slice(0, 5),
    injuries: context ? teamInjuryGroups(entry.game, context) : null,
    close,
    recentTeams: recentTeamGroups(entry.game, context),
  };
}

function fallbackReply(answer) {
  if (answer.kind === 'schedule') {
    return { lead: answer.title, close: answer.summary, schedule: answer.points };
  }
  const lead = cleanText(answer?.summary) || cleanText(answer?.title) || 'I could not match that to a posted line.';
  const extra = [answer?.note, ...(Array.isArray(answer?.points) ? answer.points : [])]
    .map(cleanText)
    .filter(line => line && line !== lead && !shoppingBoilerplate(line));
  return { lead, price: '', bullets: [], close: [...new Set(extra)].slice(0, 2).join(' '), more: [] };
}

export function buildConversationalReply({ answer = {}, entry = null, entries = [], context = null } = {}) {
  if (answer.matchup) {
    const game = answer.matchup;
    const bullets = [
      { head: 'Recent form', text: context ? formLine({ game }, context) : '' },
      { head: 'Home and away', text: context ? homeRoadLine({ game }, context) : '' },

    ].filter(point => point.text);
    return {
      lead: `${game.away.name} at ${game.home.name}`,
      bullets,
      injuries: context ? teamInjuryGroups(game, context) : null,
      recentTeams: recentTeamGroups(game, context),
      close: bullets.length ? (game.inPlay ? 'In progress.' : whenLabel(game)) : 'Team form and injury details are unavailable for this matchup.',
    };
  }
  if (['books', 'qualify', 'live'].includes(answer.replyFocus ?? answer.followUp) && answer.summary) {
    return { lead: answer.title || 'Line check', close: answer.summary, more: answer.points ?? [] };
  }
  const list = (entries?.length ? entries : entry ? [entry] : []).filter(item => item?.game && item?.market && item?.option);
  const primary = list[0] || null;
  if (!primary?.game?.away?.name || !primary?.game?.home?.name) return fallbackReply(answer);
  if ((answer.ticket || answer.esports) && list.length) {
    return { lead: answer.title, close: answer.summary };
  }
  if (primary.market?.type === 'player-prop') return propReply(primary, list, answer, context);
  return gameReply(primary, list, answer, context);
}

export function renderStatusBubble(label) {
  const text = String(label || 'Checking live prices…').replace(/\s+/g, ' ').trim() || 'Checking live prices…';
  return `<div class="chat-reply chat-bubble chat-status" role="status"><p class="chat-reply-text">${escape(text)}</p></div>`;
}

export function verdictHeading(answer, entry) {
  const playableText = entry?.playableText || answer?.playableText;
  const { threshold } = qualifyingPriceReport({ playableText });
  const contract = threshold == null ? null : Math.floor(impliedProbability(threshold) * 1000) / 10;
  const priceLimit = threshold != null && Number.isFinite(contract)
    ? `Pass at odds worse than ${formatOdds(threshold)}. For a matching $1 contract, pass above ${contract}¢ before fees.`
    : /not playable at any price/i.test(playableText ?? '')
      ? 'Pass at any price under the current model rules.'
      : 'No model price limit is available for this selection.';
  return {
    lead: takeaway(selectionTitle(entry), modelChance(answer, entry), isLean(answer)),
    priceLimit,
    price: '',
  };
}

export function renderConversationalReply(reply, { league = '', injuriesOpen = false } = {}) {
  const bullets = (reply?.bullets || []).filter(bullet => bullet?.head && bullet?.text).slice(0, 5);
  const bulletList = rows => rows.length
    ? `<ul class="chat-reply-points">${rows.map(bullet => `<li><strong>${escape(bullet.head)}:</strong> ${escape(bullet.text)}</li>`).join('')}</ul>`
    : '';
  const close = reply?.close ? `<p class="chat-reply-close">${escape(reply.close)}</p>` : '';
  const price = reply?.price ? `<p class="chat-reply-price">${escape(reply.price)}</p>` : '';
  const more = (reply?.more ?? []).filter(Boolean);
  const schedule = reply?.schedule?.length
    ? `<ul class="chat-reply-points">${reply.schedule.map(game => `<li>${escape(game)}</li>`).join('')}</ul>` : '';
  const recent = reply?.recentTeams?.length
    ? `<div class="form-team-grid chat-recent-results">${reply.recentTeams.map(recentTeamCard).join('')}</div>` : '';
  const injuries = reply?.injuries ? `<details class="chat-injuries" data-matchup-panel="injuries"${injuriesOpen ? ' open' : ''}>
    <summary>Injuries</summary>
    ${reply.injuries.map(({ name, rows, unavailable }) => `<section class="form-team-card">
      <header class="form-team-head"><strong>${escape(name)}</strong></header>
      ${rows.length ? `<ul class="form-games">${rows.map(row => {
        const tone = /\bout\b/i.test(row.status) ? 'is-out' : /questionable|doubtful/i.test(row.status) ? 'is-watch' : 'is-neutral';
        return `<li class="chat-injury-row"><span>${escape(row.player)}${row.detail ? `<small>${escape(row.detail)}</small>` : ''}</span><span class="form-status ${tone}">${escape(row.status || 'Listed')}</span></li>`;
      }).join('')}</ul>` : `<p class="form-empty">${unavailable ? 'Injury report unavailable.' : 'No injuries listed.'}</p>`}
    </section>`).join('')}</details>` : '';
  const sport = league ? `<p class="chat-reply-league">${escape(league)}</p>` : '';
  const priceLimit = reply?.priceLimit ? `<p class="chat-reply-close"><strong>Price limit:</strong> ${escape(reply.priceLimit).replace(/(?:[+−-]\d{3,}|\d+(?:\.\d+)?[%¢])/g, value => `<strong>${value}</strong>`)}</p>` : '';
  return `<div class="chat-reply chat-bubble">${sport}<p class="chat-reply-lead"><strong>${escape(reply?.lead || '')}</strong></p>${price}${schedule}${bulletList(bullets)}${close}${priceLimit}${more.map(text => `<p class="chat-reply-close">${escape(text)}</p>`).join('')}${recent}${injuries}</div>`;
}

const STARTERS = [
  ['Play of the day', 'Play of the day'],
  ['Best underdog', 'Best underdog'],
  ['Best spread', 'Best spread'],
  ['Best player prop', 'Best player prop'],
  ['Best play tonight', 'Best play tonight'],
];

function followFields(entry, kind) {
  if (!kind || !entry?.game?.id || !entry?.market?.id || !entry?.option?.id) return {};
  return {
    kind,
    gameId: entry.game.id,
    marketId: entry.market.id,
    optionId: entry.option.id,
    side: entry.option.id,
  };
}

export function replySuggestions({ empty = false, entry = null } = {}) {
  if (empty || !entry?.game?.away?.name || !entry?.market?.id || !entry?.option?.id) {
    return STARTERS.map(([label, ask]) => ({ label, ask }));
  }
  if (entry.market?.type === 'player-prop') {
    const sport = String(entry.game?.sport || 'nba').toUpperCase();
    const slate = sport === 'NFL' ? 'NFL props' : sport === 'NHL' ? 'NHL props' : 'NBA props';
    return [
      { label: 'Another player prop', ask: 'Another player prop' },
      { label: `Show all ${sport} props`, ask: `Show all ${slate}` },
      { label: 'Best player prop', ask: 'Best player prop' },
      { label: 'Best play tonight', ask: 'Best play tonight' },
      { label: 'All ideas', ask: 'All ideas' },
    ];
  }
  const title = selectionTitle(entry);
  const other = entry.market.type === 'spread'
    ? { label: 'Check the moneyline', ask: 'Check the moneyline', ...followFields(entry, 'moneyline') }
    : { label: 'Check the spread', ask: 'Check the spread', ...followFields(entry, 'spread') };
  return [
    { label: `Is ${title} still live`, ask: `Is ${title} still live`, ...followFields(entry, 'live') },
    other,
    { label: 'Risk vs reward', ask: 'Risk vs reward', ...followFields(entry, 'risk') },
    { label: 'Best play tonight', ask: 'Best play tonight' },
    { label: 'All ideas', ask: 'All ideas' },
  ];
}

export function parseReplyFollowUp(question) {
  const query = String(question ?? '').toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
  if (/^is .+ still live\b/.test(query)) return 'live';
  if (/^(?:risk vs reward\b|explain(?: that| it| why)?[.!?]*$|why[.!?]*$)/.test(query)) return 'risk';
  if (/^injuries\b/.test(query) || /^check injuries\b/.test(query)) return 'injuries';
  if (/^all ideas\b/.test(query)) return 'ideas';
  return null;
}

function renderPill(pill) {
  const attrs = [
    `type="button"`,
    `class="chat-pill"`,
    `data-ask="${escape(pill.ask)}"`,
    pill.kind ? `data-follow-kind="${escape(pill.kind)}"` : '',
    pill.gameId ? `data-follow-game="${escape(pill.gameId)}"` : '',
    pill.marketId ? `data-follow-market="${escape(pill.marketId)}"` : '',
    pill.optionId ? `data-follow-option="${escape(pill.optionId)}"` : '',
    pill.side ? `data-follow-side="${escape(pill.side)}"` : '',
  ].filter(Boolean);
  return `<button ${attrs.join(' ')}>${escape(pill.label)}</button>`;
}

export function renderReplyPills(pills = []) {
  return pills.map(renderPill).join('');
}
