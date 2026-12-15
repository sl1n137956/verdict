import { teamAbbr } from './model/specialists.js';
import { americanToDecimal, formatOdds, isPlayableOdds } from './engine.js';
import { summarizeUnits } from './prop-model.js';
import { mainLineRows } from './model/learn.js';
import { pacificDayKey } from './model/odds.js';

const views = ['Daily', 'Monthly', 'Yearly'];
const easternDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const monthName = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long' });
const shortMonth = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' });
const dateName = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const iso = date => date.toISOString().slice(0, 10);
const dateFor = (year, month = 0, day = 1) => new Date(Date.UTC(year, month, day));

function dayOf(value) {
  const date = new Date(value ?? NaN);
  if (!Number.isFinite(date.valueOf())) return '';
  const parts = Object.fromEntries(easternDay.formatToParts(date).map(({ type, value: part }) => [type, part]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function createModelCalendar(now = Date.now()) {
  const date = dayOf(now);
  return { view: 'Daily', date };
}

export function setModelCalendar(calendar, command, value) {
  if (command === 'view' && views.includes(value)) {
    calendar.view = value;
  } else if (command === 'select' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))) {
    calendar.date = value;
  } else if (command === 'move' && ['-1', '1'].includes(value)) {
    const [year, month] = calendar.date.split('-').map(Number);
    const step = Number(value);
    const date = calendar.view === 'Daily' ? dateFor(year, month - 1 + step)
      : calendar.view === 'Monthly' ? dateFor(year + step) : dateFor(year + 10 * step);
    calendar.date = iso(date);
  }
}

function settled(pick) {
  return ['Won', 'Lost'].includes(pick.result);
}

function counts(picks) {
  const { profit, loss, net } = summarizeUnits(picks);
  const wins = picks.filter(pick => pick.result === 'Won').length;
  const losses = picks.filter(pick => pick.result === 'Lost').length;
  const priced = picks.filter(pick => settled(pick) && isPlayableOdds(pick.odds)).length;
  return { profit, loss, net, wins, losses, priced, pending: picks.length - wins - losses, unpriced: wins + losses - priced };
}

function formatUnits(value) {
  const rounded = Math.abs(value) < .005 ? 0 : value;
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded).toFixed(2)}u`;
}

function netClass(value) {
  if (Math.abs(value) < .005) return 'is-even';
  return value > 0 ? 'is-up' : 'is-down';
}

function countablePick(pick) {
  return pick && !pick.alt && !pick.yes && !pick.milestone && pick.main !== false;
}

export function renderModelCalendar(calendar, recordedPicks, label) {
  recordedPicks = (recordedPicks || []).filter(countablePick);
  const [year, month] = calendar.date.split('-').map(Number);
  const grouped = new Map();
  for (const pick of recordedPicks) {
    const date = dayOf(pick.startsAt ?? pick.date);
    if (!date) continue;
    if (!grouped.has(date)) grouped.set(date, []);
    grouped.get(date).push(pick);
  }
  const byPeriod = prefix => [...grouped].flatMap(([key, items]) => key.startsWith(prefix) ? items : []);
  const daily = calendar.view === 'Daily';
  const monthly = calendar.view === 'Monthly';
  const startYear = year - (year % 10);
  const date = dateFor(year, month - 1);
  const monthLabel = `${monthName.format(date)} ${year}`;
  const periodLabel = daily ? monthLabel : monthly ? String(year) : `${startYear}–${startYear + 9}`;
  const count = daily ? dateFor(year, month, 0).getUTCDate() : monthly ? 12 : 10;
  const selectedKey = calendar.date.slice(0, daily ? 10 : monthly ? 7 : 4);
  const visiblePrefix = daily ? calendar.date.slice(0, 7) : monthly ? String(year) : String(startYear).slice(0, 3);
  const visible = counts(byPeriod(visiblePrefix));
  const current = createModelCalendar().date;
  const cells = Array.from({ length: count }, (_, index) => {
    const cellDate = daily ? dateFor(year, month - 1, index + 1) : monthly ? dateFor(year, index) : dateFor(startYear + index);
    const key = iso(cellDate);
    const prefix = key.slice(0, selectedKey.length);
    const picks = byPeriod(prefix);
    const summary = counts(picks);
    const name = daily ? index + 1 : monthly ? shortMonth.format(cellDate) : startYear + index;
    const fullName = daily ? dateName.format(cellDate) : monthly ? `${monthName.format(cellDate)} ${year}` : String(name);
    const position = daily && index === 0 ? ` style="grid-column-start:${date.getUTCDay() + 1}"` : '';
    return `<button type="button" class="model-calendar-cell ${picks.length ? netClass(summary.net) : ''}" data-calendar-select="${key}" aria-pressed="${prefix === selectedKey}" aria-label="${fullName}, ${picks.length} picks${summary.priced ? ', ' + formatUnits(summary.net) : ''}"${key === current ? ' aria-current="date"' : ''}${position}>
      <span>${name}</span>${summary.priced ? `<strong>${formatUnits(summary.net)}</strong>` : summary.pending ? '<small>Open</small>' : picks.length ? '<small>Unpriced</small>' : ''}
    </button>`;
  }).join('');
  const picks = byPeriod(selectedKey);
  const summary = counts(picks);
  const selectedDate = new Date(calendar.date + 'T00:00:00Z');
  const selectedLabel = daily ? dateName.format(selectedDate) : monthly ? monthLabel : String(year);
  const rows = picks.map(pick => {
    const priced = settled(pick) && isPlayableOdds(pick.odds);
    const net = priced ? summarizeUnits([pick]).net : null;
    return `<tr><td>${escape(pick.label)}<small>${escape(dayOf(pick.startsAt ?? pick.date))}</small></td>
      <td>${escape(formatOdds(pick.odds))}</td><td>${escape(pick.result ?? 'Pending')}</td>
      <td class="${priced ? netClass(net) : ''}">${priced ? formatUnits(net) : '—'}</td></tr>`;
  }).join('');
  return `<section class="panel model-panel model-calendar" aria-labelledby="model-calendar-heading">
    <h2 id="model-calendar-heading">Results calendar</h2><p>${escape(label)} · Forward picks by game date (ET)</p>
    <div class="chips model-calendar-views" aria-label="Calendar view">${views.map(view =>
      `<button type="button" class="chip${calendar.view === view ? ' active' : ''}" data-calendar-view="${view}" aria-pressed="${calendar.view === view}">${view}</button>`).join('')}</div>
    <div class="model-calendar-nav">
      <button type="button" class="button subtle compact" data-calendar-move="-1" aria-label="Previous period">‹</button>
      <h3>${periodLabel}</h3>
      <button type="button" class="button subtle compact" data-calendar-move="1" aria-label="Next period">›</button>
    </div>
    <p class="model-calendar-period">${visible.wins}–${visible.losses} · ${visible.pending} open${visible.priced ? ' · ' + formatUnits(visible.net) + ' net' : ''}</p>
    <div class="model-calendar-grid${daily ? ' is-daily' : ''}">${daily ? ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day => `<span class="model-calendar-weekday">${day}</span>`).join('') : ''}${cells}</div>
    <section class="model-calendar-results" aria-label="Selected period results">
      <h3>${selectedLabel}</h3>
      <dl><div><dt>Record</dt><dd>${summary.wins}–${summary.losses}</dd></div>
        <div><dt>Pending picks</dt><dd>${summary.pending}</dd></div>
        <div><dt>Profit</dt><dd>${summary.priced ? formatUnits(summary.profit) : '—'}</dd></div>
        <div><dt>Loss</dt><dd>${summary.priced ? formatUnits(-summary.loss) : '—'}</dd></div>
        <div><dt>Net P&amp;L</dt><dd class="${netClass(summary.net)}">${summary.priced ? formatUnits(summary.net) : '—'}</dd></div>
        <div><dt>Return (ROI)</dt><dd>${summary.priced ? (summary.net / summary.priced * 100).toFixed(1) + '%' : '—'}</dd></div>
      </dl>
      ${rows ? `<div class="model-table" tabindex="0" aria-label="Picks for ${selectedLabel}"><table><thead><tr><th>Pick</th><th>Odds</th><th>Result</th><th>Net</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p>No forward picks for this period.</p>'}
      <p>One unit per graded pick with recorded odds.${summary.unpriced ? ` ${summary.unpriced} graded without a price.` : ''}</p>
    </section>
  </section>`;
}

export function easternDayKey(value) {
  return dayOf(value);
}

export function currentMonthKey(now = Date.now()) {
  return easternDayKey(now).slice(0, 7);
}

export function shiftMonth(monthKey, delta) {
  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthTitle(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  return monthName.format(dateFor(year, month - 1)) + ' ' + year;
}

export function dayTitle(dayKey) {
  const [year, month, day] = dayKey.split('-').map(Number);
  return dateName.format(dateFor(year, month - 1, day));
}

export function monthCells(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  const count = dateFor(year, month, 0).getUTCDate();
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' })
    .format(new Date(Date.UTC(year, month - 1, 1, 17)));
  const pad = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday);
  const cells = Array(Math.max(pad, 0)).fill(null);
  for (let day = 1; day <= count; day += 1) cells.push(`${monthKey}-${String(day).padStart(2, '0')}`);
  while (cells.length % 7) cells.push(null);
  return cells;
}

export function groupByDay(items, timeOf) {
  const groups = new Map();
  for (const item of items) {
    const day = easternDayKey(timeOf(item));
    if (!day) continue;
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(item);
  }
  return groups;
}

export function missedDays(monthKey, coverage, evaluationDays, todayKey) {
  const first = Object.keys(coverage).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort()[0];
  if (!first) return [];
  return monthCells(monthKey).filter(day => day && day >= first && day < todayKey && !coverage[day] && !evaluationDays.has(day));
}

export function summarizeModelPlays(plays) {
  const list = mainLineRows((plays || []).filter(countablePick).map(play => ({
    ...play,
    ev: play.ev ?? play.gameId,
    pt: play.pt ?? play.point ?? play.line,
    pr: play.pr ?? play.odds ?? play.price,
  })));
  let profit = 0;
  let wins = 0;
  let losses = 0;
  let pending = 0;
  let staked = 0;
  let pushes = 0;
  for (const play of list) {
    if (play.result === 'Won') wins += 1;
    else if (play.result === 'Lost') losses += 1;
    else if (play.result === 'Push') pushes += 1;
    else { pending += 1; continue; }
    const decimal = americanToDecimal(play.odds);
    if (!Number.isFinite(decimal)) continue;
    staked += 1;
    profit += play.result === 'Won' ? decimal - 1 : play.result === 'Lost' ? -1 : 0;
  }
  return { wins, losses, pending, pushes, voids: 0, units: profit, staked, roi: staked ? profit / staked : null, count: list.length };
}

export function summarizeTickets(tickets) {
  const list = (tickets || []).filter(countablePick);
  let units = 0;
  let wins = 0;
  let losses = 0;
  let pending = 0;
  let voids = 0;
  for (const ticket of list) {
    if (ticket.status === 'won') { wins += 1; units += Number(ticket.decimal) - 1; }
    else if (ticket.status === 'lost') { losses += 1; units -= 1; }
    else if (ticket.status === 'void') voids += 1;
    else pending += 1;
  }
  return { wins, losses, pending, voids, units, count: list.length };
}

export function summaryLabel(summary) {
  const record = summary.wins + summary.losses + (summary.pushes || 0) ? `${summary.wins}–${summary.losses}${summary.pushes ? `–${summary.pushes}` : ''}` : 'Awaiting results';
  const units = formatUnits(summary.units);
  const extra = [summary.pending ? `${summary.pending} open` : '', summary.voids ? `${summary.voids} void` : ''].filter(Boolean).join(' · ');
  const roi = Number.isFinite(summary.roi) ? `${(summary.roi * 100).toFixed(1)}% ROI` : '';
  const staked = summary.staked ? `${summary.staked}u staked` : '';
  const line = [record, summary.staked || summary.staked === undefined ? units + ' net P&L' : '', roi, staked, extra].filter(Boolean).join(' · ');
  const tone = summary.units > 0.004 ? 'is-up' : summary.units < -0.004 ? 'is-down' : '';
  return { record, units, extra, line, tone, aria: line };
}

export function renderLedgerCalendar({ scope, title, note, monthKey, todayKey, openDay, days, filters, periodLine, periodSummary, simulatedSummary, layout }) {
  const metrics = periodSummary ? (() => {
    const { wins, losses, pending, pushes, roi, staked } = periodSummary;
    const { units, tone } = summaryLabel(periodSummary);
    return `<dl class="ledger-metrics" aria-label="Monthly results">
      <div><dt>Wins / losses</dt><dd><span class="model-won">${wins}W</span> · <span class="model-lost">${losses}L</span>${pushes ? ` · ${pushes}P` : ''}</dd></div>
      <div class="${tone}"><dt>Profit / loss</dt><dd>${staked ? escape(units) : '—'}</dd></div>
      <div class="${tone}"><dt>Return (ROI)</dt><dd>${Number.isFinite(roi) ? (roi * 100).toFixed(1) + '%' : '—'}</dd></div>
      <div><dt>Pending picks</dt><dd>${pending}</dd></div>
    </dl>`;
  })() : '';
  const simulated = simulatedSummary ? summaryLabel(simulatedSummary) : null;
  const simulatedMetric = simulated && simulatedSummary.staked ? `<dl class="ledger-metrics" aria-label="Simulated monthly results">
    <div class="${simulated.tone}"><dt>Simulated profit / loss</dt><dd>${escape(simulated.units)}</dd></div>
  </dl>` : '';
  const cells = monthCells(monthKey).map(day => {
    if (!day) return '<div class="ledger-day is-pad"></div>';
    const info = days[day] ?? {};
    const today = day === todayKey ? ' is-today' : '';
    const open = day === openDay ? ' is-open' : '';
    const number = Number(day.slice(-2));
    const simulated = !info.summary?.count && Boolean(info.reviewSummary?.count);
    const result = simulated ? info.reviewSummary : info.summary;
    if (result?.count) {
      const label = summaryLabel(result);
      const recordTone = result.wins > result.losses ? 'model-won' : result.losses > result.wins ? 'model-lost' : '';
      const description = `${simulated ? 'Simulated: ' : ''}${label.aria}`;
      return `<button type="button" class="ledger-day${today}${open} ${label.tone}" data-cal-scope="${scope}" data-cal-day="${day}" data-cal-line="${escape(description)}" aria-label="${escape(dayTitle(day))}: ${escape(description)}. Show this day.">
        <span class="ledger-day-heading">
          <span class="ledger-num"><span class="ledger-month-number">${number}</span><span class="ledger-agenda-date">${escape(dayTitle(day).replace(/, \d{4}$/, ''))}</span></span>
          <span class="ledger-record ${recordTone}">${result.wins || result.losses || result.pushes ? escape(label.record) : 'Pending'}</span>
        </span>
        <span class="ledger-day-return">
          ${result.staked || result.staked === undefined ? `<span class="ledger-units">${escape(label.units)}</span>` : ''}
        </span>
        ${simulated ? '<span class="ledger-extra">Simulated</span>' : label.extra ? `<span class="ledger-extra">${escape(label.extra)}</span>` : ''}
      </button>`;
    }
    if (info.reviewed) {
      return `<button type="button" class="ledger-day${today}${open}" data-cal-scope="${scope}" data-cal-day="${day}" aria-label="${escape(dayTitle(day))}: ${info.reviewed} evaluations, no picks in this view">
        <span class="ledger-num"><span class="ledger-month-number">${number}</span><span class="ledger-agenda-date">${escape(dayTitle(day).replace(/, \d{4}$/, ''))}</span></span>
        <span class="ledger-extra">${info.noBets ? 'No picks' : `${info.reviewed} reviewed`}</span></button>`;
    }
    if (info.noBets) {
      return `<div class="ledger-day is-empty${today}"><span class="ledger-num">${number}</span><span class="ledger-extra">No qualifying bets</span></div>`;
    }
    if (info.missed) {
      return `<button type="button" class="ledger-day is-missed${today}${open}" data-cal-scope="${scope}" data-cal-missed="${day}" aria-label="${escape(dayTitle(day))} was not recorded because the board was not loaded">
        <span class="ledger-num">${number}</span><span class="ledger-extra">Slate missed</span>
      </button>`;
    }
    return `<div class="ledger-day is-empty${today}"><span class="ledger-num">${number}</span></div>`;
  }).join('');
  const filterRow = filters?.length ? `<div class="chips ledger-filters" role="group" aria-label="Which plays to total">${filters.map(([id, text, pressed]) =>
    `<button type="button" class="chip${pressed ? ' active' : ''}" data-cal-scope="${scope}" data-cal-filter="${escape(id)}" aria-pressed="${pressed}">${escape(text)}</button>`).join('')}</div>` : '';
  return `<section class="panel ledger-cal" aria-label="${escape(title)}" data-ledger-layout="${layout === 'agenda' ? 'agenda' : 'month'}">
    <div class="ledger-head"><div><h2>${escape(title)}</h2><p>${note}</p></div></div>
    ${filterRow}
    ${layout ? `<div class="chips ledger-layout-controls" role="group" aria-label="Calendar layout">
      ${['month', 'agenda'].map(view => `<button type="button" class="chip" data-cal-scope="${scope}" data-cal-layout="${view}" aria-pressed="${layout === view}">${view === 'agenda' ? 'Agenda' : 'Month'}</button>`).join('')}
    </div>` : ''}
    <div class="ledger-nav">
      <button type="button" class="button compact" data-cal-scope="${scope}" data-cal-nav="prev" aria-label="Previous month">Prev</button>
      <h3>${escape(monthTitle(monthKey))}</h3>
      <button type="button" class="button compact" data-cal-scope="${scope}" data-cal-nav="next" aria-label="Next month">Next</button>
    </div>
    ${metrics}
    ${simulatedMetric}
    ${periodLine ? `<p class="ledger-period">This month · ${escape(periodLine)}</p>` : ''}
    ${Object.keys(days).length ? '' : '<p class="ledger-agenda-empty">No recorded days for this month and filter.</p>'}
    <div class="ledger-grid" role="grid" aria-label="${escape(monthTitle(monthKey))}">
      ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(name => `<div class="ledger-dow" role="columnheader">${name}</div>`).join('')}
      ${cells}
    </div>
  </section>`;
}

function nickname(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return parts.at(-1) || 'Side';
}

export function ledgerDayKey(play) {
  if (typeof play?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(play.day)) return play.day;
  const time = Date.parse(play?.startsAt ?? play?.date ?? '');
  return pacificDayKey(time);
}

export function decisionOf(play) {
  const raw = play?.decision || play?.verdict;
  if (raw === 'Bet' || raw === 'good' || raw === 'qualified') return 'Bet';
  if (raw === 'Watch' || raw === 'watch') return 'Watch';
  return 'Pass';
}

export function modelNameOf(play) {
  return play?.model === 'Earlier Elo' ? 'Earlier Elo' : 'Current Verdict';
}

export function originalLine(play) {
  const team = play?.side === 'home' ? play.home : play?.side === 'away' ? play.away : play?.selection;
  const market = play?.mk === 'spread' || play?.mk === 'sp' ? 'Spread' : play?.mk === 'total' ? 'Total' : 'ML';
  const point = play?.point;
  const odds = play?.odds == null ? '' : formatOdds(play.odds);  // the NBA model's calls carry no price
  if (market === 'Total' && Number.isFinite(point)) return `${play.side === 'under' ? 'Under' : 'Over'} ${point}${odds && ` · ${odds}`}`;
  if (market === 'Spread' && Number.isFinite(point)) return `${nickname(team)} ${point > 0 ? '+' : ''}${point}${odds && ` · ${odds}`}`;
  return `${nickname(team)} ${market}${odds && ` ${odds}`}`;
}

export function playUnits(play) {
  if (play?.result === 'Push') return 0;
  const decimal = americanToDecimal(play?.odds);
  if (!Number.isFinite(decimal)) return null;
  if (play.result === 'Won') return decimal - 1;
  if (play.result === 'Lost') return -1;
  return null;
}

export function formatPlayUnits(value) {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.abs(value) < 0.005 ? 0 : value;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '';
  return `${sign}${Math.abs(rounded).toFixed(2)}u`;
}

export function fromLedgerPick(pick) {
  const decision = decisionOf(pick);
  return {
    ...pick,
    mk: pick.mk || 'ml',
    model: modelNameOf(pick),
    decision,
    verdict: decision === 'Bet' ? 'good' : decision === 'Watch' ? 'watch' : 'pass',
    day: ledgerDayKey(pick),
    probability: Number.isFinite(pick.probability) ? pick.probability : null,
    stars: Number.isInteger(pick.stars) && pick.stars >= 1 && pick.stars <= 5 ? pick.stars : null,
    source: 'ledger',
  };
}

function playKeys(play) {
  const teamKey = name => {
    const normal = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!['nba', 'nfl'].includes(play.sport)) return normal;
    return teamAbbr(play.sport, {name, code: normal}) || normal;
  };
  const base = [modelNameOf(play), play.sport, play.side, play.mk || 'ml', play.point ?? null];
  const kickoff = Date.parse(play.startsAt);
  const away = teamKey(play.away);
  const home = teamKey(play.home);
  const keys = [];
  if (play.gameId) keys.push(JSON.stringify([...base, 'id', String(play.gameId)]));
  if (away && home && Number.isFinite(kickoff)) {
    keys.push(JSON.stringify([...base, 'teams', away, home, Math.floor(kickoff / 60_000)]));
  }
  return keys;
}

function preferPlay(current, incoming) {
  const official = incoming.source === 'ledger' ? incoming : current.source !== 'local' ? current : null;
  return {
    ...current,
    ...incoming,
    recordedAt: official?.recordedAt ?? incoming.recordedAt ?? current.recordedAt,
    odds: official ? official.odds : incoming.odds ?? current.odds,
    probability: official ? official.probability : Number.isFinite(incoming.probability) ? incoming.probability : current.probability ?? null,
    stars: Number.isInteger(incoming.stars) ? incoming.stars : Number.isInteger(current.stars) ? current.stars : null,
    result: incoming.result || current.result || '',
    settledAt: incoming.settledAt || current.settledAt,
    decision: incoming.decision || current.decision,
    verdict: incoming.verdict || current.verdict,
    model: modelNameOf(incoming.model ? incoming : current),
    day: ledgerDayKey(current.day ? current : incoming),
    source: current.source === 'local' || incoming.source === 'local' ? 'merged' : 'ledger',
  };
}

export function mergeModelPlays(localPlays, ledgerPicks) {
  const merged = new Set();
  const index = new Map();
  const add = row => {
    const keys = playKeys(row);
    const matches = new Set(keys.map(key => index.get(key)).filter(Boolean));
    const aliases = new Set(keys);
    for (const match of matches) {
      merged.delete(match);
      for (const key of match.keys) aliases.add(key);
      row = preferPlay(match.row, row);
    }
    const entry = {row, keys: aliases};
    merged.add(entry);
    for (const key of aliases) index.set(key, entry);
  };
  for (const play of localPlays || []) {
    if (!play) continue;
    const row = {
      ...play,
      mk: play.mk || 'ml',
      model: modelNameOf(play),
      decision: decisionOf(play),
      day: ledgerDayKey(play),
      probability: Number.isFinite(play.probability) ? play.probability : null,
      stars: Number.isInteger(play.stars) && play.stars >= 1 && play.stars <= 5 ? play.stars : null,
      source: play.source === 'ledger' || play.source === 'merged' ? play.source : 'local',
    };
    add(row);
  }
  for (const pick of ledgerPicks || []) {
    const row = pick?.source === 'ledger' && pick.decision ? pick : fromLedgerPick(pick);
    add(row);
  }
  return Array.from(merged, entry => entry.row);
}

export function aggregateLedgerDays(plays) {
  const groups = new Map();
  for (const play of plays || []) {
    const day = ledgerDayKey(play);
    if (!day) continue;
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(play);
  }
  return Object.fromEntries([...groups].map(([day, rows]) => [day, summarizeModelPlays(rows)]));
}

export function dayDrillDown(plays, day) {
  return (plays || []).filter(play => ledgerDayKey(play) === day).map(play => {
    const units = playUnits(play);
    return {
      line: originalLine(play),
      probability: Number.isFinite(play.probability) ? play.probability : null,
      stars: Number.isInteger(play.stars) ? play.stars : null,
      decision: decisionOf(play),
      reason: play.reason,
      model: modelNameOf(play),
      result: ['Won', 'Lost', 'Push'].includes(play.result) ? play.result : 'Pending',
      units,
      unitsText: formatPlayUnits(units),
      home: play.home,
      away: play.away,
      sport: play.sport,
    };
  });
}
