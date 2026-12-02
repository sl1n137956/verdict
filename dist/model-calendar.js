import { formatOdds, isPlayableOdds } from './engine.js';
import { summarizeUnits } from './prop-model.js';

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

export function renderModelCalendar(calendar, recordedPicks, label) {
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
        <div><dt>Open</dt><dd>${summary.pending}</dd></div>
        <div><dt>Profit</dt><dd>${summary.priced ? formatUnits(summary.profit) : '—'}</dd></div>
        <div><dt>Loss</dt><dd>${summary.priced ? formatUnits(-summary.loss) : '—'}</dd></div>
        <div><dt>Net P&amp;L</dt><dd class="${netClass(summary.net)}">${summary.priced ? formatUnits(summary.net) : '—'}</dd></div>
        <div><dt>ROI</dt><dd>${summary.priced ? (summary.net / summary.priced * 100).toFixed(1) + '%' : '—'}</dd></div>
      </dl>
      ${rows ? `<div class="model-table" tabindex="0" aria-label="Picks for ${selectedLabel}"><table><thead><tr><th>Pick</th><th>Odds</th><th>Result</th><th>Net</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p>No forward picks for this period.</p>'}
      <p>One unit per graded pick with recorded odds.${summary.unpriced ? ` ${summary.unpriced} graded without a price.` : ''}</p>
    </section>
  </section>`;
}
