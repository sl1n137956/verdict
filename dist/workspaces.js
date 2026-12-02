import { americanToDecimal, decimalToAmerican, formatOdds, ticketMath } from './engine.js';

const STORAGE_KEY = 'verdict.workspaces.v1';
const PREVIOUS_STORAGE_KEY = 'linecraft.workspaces.v1';
const SAMPLE_STAKE = 25;
const MAX_STAKE = 1_000_000;
const STATUS = { open: 'Open', won: 'Won', lost: 'Lost', void: 'Void' };
const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, character => htmlEntities[character]);
}

function money(value) {
  return USD.format(Number.isFinite(value) && value !== 0 ? value : 0);
}

function signedMoney(value) {
  return `${value > 0 ? '+' : ''}${money(value)}`;
}

function signedPercent(value) {
  return `${value > 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
}

function percentage(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—';
}

function uniqueId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function loadData() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(PREVIOUS_STORAGE_KEY)) ?? {};
  } catch {
    return {};
  }
}

function validStake(stake) {
  return Number.isFinite(stake) && stake >= 0.01 && stake <= MAX_STAKE
    && Math.abs(stake * 100 - Math.round(stake * 100)) < 0.000001;
}

function parseOdds(raw) {
  const value = String(raw ?? '').trim().replace(/[−–]/g, '-');
  if (/^(even|evens|evs)$/i.test(value)) return 100;
  if (!/^[+-]?\d+$/.test(value)) return null;
  const odds = Number(value);
  return Number.isSafeInteger(odds) && Math.abs(odds) >= 100 && Math.abs(odds) <= 100_000 ? odds : null;
}

function normalizeLeg(leg) {
  const odds = parseOdds(leg?.odds);
  const label = String(leg?.label ?? leg?.selection ?? '').trim().slice(0, 160);
  if (odds === null || !label) return null;
  return {
    id: String(leg.id ?? uniqueId()),
    label,
    description: String(leg.description ?? '').slice(0, 200),
    odds,
    eventId: String(leg.eventId ?? leg.gameId ?? ''),
    marketId: String(leg.marketId ?? ''),
    book: String(leg.book?.name ?? leg.book ?? '').slice(0, 80),
  };
}

function inferBook(leg) {
  const names = { fanduel: 'FanDuel', draftkings: 'DraftKings', betmgm: 'BetMGM', caesars: 'Caesars' };
  return names[leg.book] ?? leg.book;
}

function normalizeRecord(entry) {
  if (!entry || !Array.isArray(entry.legs)) return null;
  const legs = entry.legs.map(normalizeLeg).filter(Boolean);
  const stake = Number(entry.stake);
  const decimal = Number(entry.decimal);
  if (!legs.length || !validStake(stake) || !Number.isFinite(decimal * stake) || decimal <= 1) return null;
  const savedAt = new Date(entry.savedAt ?? Date.now());
  return {
    id: String(entry.id ?? uniqueId()), legs, stake, decimal,
    status: Object.hasOwn(STATUS, entry.status) ? entry.status : 'open',
    note: String(entry.note ?? '').trim().slice(0, 200),
    tailOf: typeof entry.tailOf === 'string' ? entry.tailOf.slice(0, 500) : '',
    savedAt: Number.isNaN(savedAt.valueOf()) ? new Date().toISOString() : savedAt.toISOString(),
  };
}

function ticketProfit(entry) {
  if (entry.status === 'won') return entry.stake * (entry.decimal - 1);
  return entry.status === 'lost' ? -entry.stake : 0;
}

function parseManualLegs(value) {
  return value.trim().split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
    const match = line.trim().match(/^(.+?)\s+([+\-−–]?\d+|even|evens|evs)\s*$/i);
    const leg = match && normalizeLeg({ label: match[1].replace(/\s*\|\s*$/, ''), odds: match[2] });
    if (!leg) throw new Error(`Enter a selection and American odds on line ${index + 1}.`);
    return leg;
  });
}

export function createWorkspaces({ onChange = () => {}, onImportSlip } = {}) {
  const stored = loadData();
  const state = {
    history: Array.isArray(stored.history) ? stored.history.map(normalizeRecord).filter(Boolean) : [],
    legs: Array.isArray(stored.legs) ? stored.legs.map(normalizeLeg).filter(Boolean) : [],
    stake: Number.isFinite(stored.stake) && stored.stake >= 0 && stored.stake <= MAX_STAKE ? stored.stake : SAMPLE_STAKE,
    ticketSaved: false,
    boardFilter: 'all',
    showManual: false,
    pendingDelete: '',
  };

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        history: state.history, legs: state.legs, stake: state.stake,
      }));
    } catch {
      // Keep the current session usable when browser storage is unavailable.
    }
  }

  function change() {
    persist();
    onChange();
  }

  function recordTicket({ legs, stake, decimal, status, note, savedAt, tailOf } = {}, notify = true) {
    if (!Array.isArray(legs) || !legs.length) throw new Error('Add at least one selection.');
    const normalizedLegs = legs.map(normalizeLeg);
    if (normalizedLegs.some(leg => !leg)) throw new Error('Each selection needs a name and valid American odds.');
    if (!validStake(Number(stake))) throw new Error('Enter a stake from $0.01 to $1,000,000, in dollars and cents.');
    const computed = ticketMath(normalizedLegs, Number(stake));
    const total = decimal == null || decimal === '' ? computed.decimal : Number(decimal);
    if (!Number.isFinite(total * Number(stake)) || total <= 1) throw new Error('Enter valid combined odds for this slip.');
    if (computed.hasConflicts) throw new Error('Choose one outcome per market.');
    const record = normalizeRecord({ legs: normalizedLegs, stake, decimal: total, status, note, savedAt, tailOf });
    state.history.unshift(record);
    if (notify) change();
    return record;
  }

  function addLeg(input) {
    const leg = normalizeLeg(input);
    if (!leg) return false;
    state.ticketSaved = false;
    const exactIndex = state.legs.findIndex(selected => selected.id === leg.id);
    if (exactIndex !== -1) {
      const selected = state.legs[exactIndex];
      if (selected.odds === leg.odds && selected.book === leg.book) state.legs.splice(exactIndex, 1);
      else state.legs.splice(exactIndex, 1, leg);
    } else {
      const marketIndex = leg.marketId && state.legs.findIndex(selected => selected.marketId === leg.marketId && selected.eventId === leg.eventId);
      if (typeof marketIndex === 'number' && marketIndex !== -1) state.legs.splice(marketIndex, 1, leg);
      else if (state.legs.length < 20) state.legs.push(leg);
      else return false;
    }
    change();
    return true;
  }

  function stageTicket(legs, { stake } = {}) {
    if (!Array.isArray(legs) || !legs.length) throw new Error('Add at least one selection.');
    if (legs.length > 20) throw new Error('A slip can contain up to 20 selections.');

    const staged = Array.from(legs, normalizeLeg);
    if (staged.some(leg => !leg)) throw new Error('Each selection needs a name and valid American odds.');
    if (new Set(staged.map(leg => leg.id)).size !== staged.length) {
      throw new Error('A slip cannot contain duplicate selections.');
    }

    const currentStake = validStake(state.stake) ? state.stake : SAMPLE_STAKE;
    const amount = stake == null ? currentStake : Number(stake);
    if (!validStake(amount)) throw new Error('Enter a stake from $0.01 to $1,000,000, in dollars and cents.');

    const computed = ticketMath(staged, amount);
    if (computed.hasConflicts) throw new Error('Choose one outcome per market.');
    if (!computed.valid) throw new Error('Enter valid combined odds for this slip.');

    state.legs = staged;
    state.stake = amount;
    state.ticketSaved = false;
    change();
    return true;
  }

  function removeLeg(id) {
    const next = state.legs.filter(leg => leg.id !== String(id));
    if (next.length === state.legs.length) return false;
    state.legs = next;
    change();
    return true;
  }

  function ticketNumbers() {
    const stakeIsValid = validStake(state.stake);
    const calculation = ticketMath(state.legs, stakeIsValid ? state.stake : 0);
    return {
      odds: calculation.valid ? formatOdds(calculation.odds) : '—',
      breakEven: calculation.valid ? percentage(calculation.implied) : '—',
      payout: money(calculation.valid ? calculation.payout : 0),
      profit: signedMoney(calculation.valid ? calculation.profit : 0),
      canRecord: calculation.valid && stakeIsValid && !calculation.hasConflicts,
      correlated: calculation.correlated,
    };
  }

  function renderTicket() {
    const numbers = ticketNumbers();
    return `<section class="panel ws-ticket" aria-label="Bet ticket">
      <div class="ws-ticket-head"><div><h2>Bet slip</h2><p>${state.legs.length ? `${state.legs.length} ${state.legs.length === 1 ? 'selection' : 'selections'}` : 'Build a ticket from the odds board.'}</p></div>${state.legs.length ? '<button type="button" class="ws-quiet" data-ws-click="clear">Clear</button>' : ''}</div>
      ${state.legs.length ? `<ul class="ws-ticket-legs">${state.legs.map(leg => `<li>
        <div><strong>${escapeHtml(leg.label)}</strong>${leg.description || leg.book ? `<small>${escapeHtml([leg.description, inferBook(leg)].filter(Boolean).join(' · '))}</small>` : ''}</div>
        <span class="ws-ticket-price">${escapeHtml(formatOdds(leg.odds))}</span>
        <button type="button" class="ws-leg-remove" data-ws-click="remove-leg" data-id="${escapeHtml(leg.id)}" aria-label="Remove ${escapeHtml(leg.label)}">×</button>
      </li>`).join('')}</ul>` : '<div class="ws-ticket-empty"><span aria-hidden="true" class="ws-ticket-placeholder"><i></i><i></i><i></i></span><strong>Empty slip</strong><p>Select any price to add a leg.</p></div>'}
      ${state.legs.length ? `<div class="ws-ticket-stake"><label for="ws-ticket-stake">Paper stake</label><div><span aria-hidden="true">$</span><input id="ws-ticket-stake" type="number" min="0.01" max="1000000" step="0.01" value="${escapeHtml(state.stake || '')}" data-ws-input="stake"></div></div>
      <dl class="ws-ticket-math">
        <div><dt>Combined odds</dt><dd data-ws-number="odds">${numbers.odds}</dd></div>
        <div><dt>Break-even chance</dt><dd data-ws-number="breakEven">${numbers.breakEven}</dd></div>
        <div><dt>Potential profit</dt><dd data-ws-number="profit">${numbers.profit}</dd></div>
        <div class="ws-ticket-payout"><dt>Potential return</dt><dd data-ws-number="payout">${numbers.payout}</dd></div>
      </dl>${numbers.correlated ? '<p class="ws-ticket-note">This slip contains same-game legs. The return uses multiplied standalone prices.</p>' : ''}
      <button type="button" class="button primary ws-ticket-save" data-ws-click="log-ticket" ${numbers.canRecord ? '' : 'disabled'}>Track ticket</button><p class="ws-error" data-ws-ticket-error role="alert" hidden></p>` : ''}
      ${state.ticketSaved ? '<p class="ws-ticket-confirmed" role="status">Ticket added to your board.</p>' : ''}
      ${onImportSlip ? '<button type="button" class="ws-import-link" data-ws-click="import-slip">Import a slip</button>' : ''}
    </section>`;
  }

  function renderManualForm() {
    if (!state.showManual) return '';
    return `<section class="panel ws-form-panel"><h2>Log a ticket</h2>
      <form data-ws-form="manual">
        <label>Selections<textarea name="selections" required rows="4" maxlength="3000" placeholder="Boston -4.5 -110&#10;Denver moneyline +135"></textarea><small>One selection per line, followed by American odds.</small></label>
        <div class="ws-form-grid">
          <label>Stake ($)<input name="stake" type="number" min="0.01" max="1000000" step="0.01" required placeholder="25.00"></label>
          <label>Combined American odds<input name="combined" maxlength="10" placeholder="Optional"></label>
          <label>Result<select name="status">${Object.entries(STATUS).map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}</select></label>
        </div>
        <label>Note<input name="note" maxlength="200" placeholder="Optional"></label>
        <p class="ws-error" data-ws-error role="alert" hidden></p>
        <div class="ws-action-row"><button type="submit" class="button primary">Save ticket</button><button type="button" class="button" data-ws-click="manual">Cancel</button></div>
      </form>
    </section>`;
  }

  function renderRecord(entry) {
    const returnValue = entry.status === 'open' ? entry.decimal * entry.stake : ticketProfit(entry);
    const remove = state.pendingDelete === entry.id;
    return `<article class="ws-record">
      <div class="ws-record-top"><div><strong>${entry.legs.length === 1 ? escapeHtml(entry.legs[0].label) : `${entry.legs.length}-leg ticket`}</strong><span>${DATE.format(new Date(entry.savedAt))} · ${escapeHtml(formatOdds(decimalToAmerican(entry.decimal)))} · ${money(entry.stake)} stake</span></div><span class="ws-record-flags">${entry.tailOf ? '<span class="ws-status ws-tail">Tailed</span>' : ''}<span class="ws-status ws-${entry.status}">${STATUS[entry.status]}</span></span></div>
      ${entry.legs.length > 1 ? `<ul>${entry.legs.map(leg => `<li>${escapeHtml(leg.label)} <span>${escapeHtml(formatOdds(leg.odds))}</span></li>`).join('')}</ul>` : ''}
      ${entry.note ? `<p>${escapeHtml(entry.note)}</p>` : ''}
      <div class="ws-record-bottom"><div>${entry.status === 'open' ? 'Potential return' : 'Net result'} <strong class="${entry.status !== 'open' && returnValue < 0 ? 'ws-negative' : ''}">${entry.status === 'open' ? money(returnValue) : signedMoney(returnValue)}</strong></div><div class="ws-record-actions">
        <select data-ws-input="status" data-id="${escapeHtml(entry.id)}" aria-label="Set result for ${escapeHtml(entry.legs[0].label)}">${Object.entries(STATUS).map(([id, label]) => `<option value="${id}" ${id === entry.status ? 'selected' : ''}>${label}</option>`).join('')}</select>
        ${entry.tailOf
          ? `<button type="button" class="ws-quiet" data-untail="${encodeURIComponent(entry.tailOf)}">Untail</button>`
          : remove ? `<button type="button" class="ws-quiet ws-negative" data-ws-click="remove-record" data-id="${escapeHtml(entry.id)}">Confirm removal</button><button type="button" class="ws-quiet" data-ws-click="cancel-remove">Cancel</button>` : `<button type="button" class="ws-quiet" data-ws-click="confirm-remove" data-id="${escapeHtml(entry.id)}">Remove</button>`}
      </div></div>
    </article>`;
  }

  function tailStake() {
    return validStake(state.stake) ? state.stake : SAMPLE_STAKE;
  }

  function tailPlay(play) {
    const tailOf = String(play?.id ?? '');
    if (!tailOf || state.history.some(entry => entry.tailOf === tailOf)) return null;
    return recordTicket({
      legs: [{
        label: play.selection,
        description: `${play.away} at ${play.home}`,
        odds: play.odds,
        eventId: play.gameId || '',
        book: play.book || '',
      }],
      stake: tailStake(),
      note: 'Tailed from Model Learning',
      tailOf,
    });
  }

  function untail(tailOf) {
    const id = String(tailOf ?? '');
    const next = state.history.filter(entry => entry.tailOf !== id);
    if (!id || next.length === state.history.length) return false;
    state.history = next;
    state.pendingDelete = '';
    change();
    return true;
  }

  function isTailed(tailOf) {
    const id = String(tailOf ?? '');
    return Boolean(id) && state.history.some(entry => entry.tailOf === id);
  }

  function entries() {
    return state.history.map(entry => ({ ...entry, legs: entry.legs.map(leg => ({ ...leg })) }));
  }

  function renderBoard(calendarHtml = '') {
    const settled = state.history.filter(entry => entry.status === 'won' || entry.status === 'lost');
    const profit = settled.reduce((sum, entry) => sum + ticketProfit(entry), 0);
    const settledStake = settled.reduce((sum, entry) => sum + entry.stake, 0);
    const wins = settled.filter(entry => entry.status === 'won').length;
    const open = state.history.filter(entry => entry.status === 'open');
    const filtered = state.boardFilter === 'all' ? state.history : state.history.filter(entry => entry.status === state.boardFilter);
    const stats = [
      ['Net profit', signedMoney(profit), `${settled.length} graded ${settled.length === 1 ? 'ticket' : 'tickets'}`, profit < 0 ? 'ws-negative' : profit > 0 ? 'ws-positive' : ''],
      ['Return on stakes', settledStake ? signedPercent(profit / settledStake) : '—', `${money(settledStake)} graded stake`, ''],
      ['Win rate', settled.length ? percentage(wins / settled.length) : '—', `${wins} won · ${settled.length - wins} lost`, ''],
      ['Open tickets', open.length, `${money(open.reduce((sum, entry) => sum + entry.stake, 0))} open stakes`, ''],
    ];
    return `<div class="ws-page">
      <header class="ws-page-head"><div><h1>My Board</h1><p>Only tickets you tail or log. Model Learning keeps its own record.</p></div><div class="ws-action-row">${onImportSlip ? '<button type="button" class="button" data-ws-click="import-slip">Import slip</button>' : ''}<button type="button" class="button primary" data-ws-click="manual" aria-expanded="${state.showManual}">Log a ticket</button></div></header>
      <div class="ws-stat-grid">${stats.map(([label, value, foot, color]) => `<section class="panel ws-stat"><h2>${label}</h2><strong class="${color}">${value}</strong><small>${foot}</small></section>`).join('')}</div>
      ${calendarHtml}
      ${renderManualForm()}
      <section class="panel ws-record-panel"><div class="ws-section-head"><h2>Ticket history</h2><div class="ws-switches">${Object.entries({ all: 'All', ...STATUS }).map(([filter, label]) => `<button type="button" class="ws-switch ${state.boardFilter === filter ? 'is-active' : ''}" data-ws-click="board-filter" data-filter="${filter}" aria-pressed="${state.boardFilter === filter}">${label}</button>`).join('')}</div></div>
      ${filtered.length ? `<div class="ws-record-list">${filtered.map(renderRecord).join('')}</div>` : `<div class="ws-empty-state"><h3>${state.boardFilter === 'all' ? 'No tickets tracked yet' : `${STATUS[state.boardFilter]} tickets will appear here`}</h3>${state.boardFilter === 'all' ? '<p>Track a ticket from your slip or log one manually.</p>' : ''}</div>`}</section>
    </div>`;
  }

  function showError(target, error) {
    if (!target) return;
    target.textContent = error.message;
    target.hidden = false;
  }

  function handleInput(event) {
    const input = event.target;
    if (input?.dataset?.wsInput !== 'stake') return false;
    state.stake = input.value === '' ? 0 : Number(input.value);
    persist();
    const ticket = input.closest('.ws-ticket');
    const numbers = ticketNumbers();
    for (const output of ticket.querySelectorAll('[data-ws-number]')) output.textContent = numbers[output.dataset.wsNumber];
    ticket.querySelector('[data-ws-click="log-ticket"]').disabled = !numbers.canRecord;
    return true;
  }

  function handleChange(event) {
    const input = event.target;
    if (input?.dataset?.wsInput === 'stake') return handleInput(event);
    if (input?.dataset?.wsInput === 'status') {
      const entry = state.history.find(record => record.id === input.dataset.id);
      if (entry && Object.hasOwn(STATUS, input.value)) {
        entry.status = input.value;
        change();
      }
      return true;
    }
    return false;
  }

  function handleClick(event) {
    const control = event.target?.closest?.('[data-ws-click]');
    if (!control) return false;
    const { wsClick, id, filter } = control.dataset;
    switch (wsClick) {
      case 'manual': state.showManual = !state.showManual; break;
      case 'clear': state.legs = []; break;
      case 'remove-leg': removeLeg(id); return true;
      case 'board-filter': state.boardFilter = filter; break;
      case 'confirm-remove': state.pendingDelete = id; break;
      case 'cancel-remove': state.pendingDelete = ''; break;
      case 'remove-record': state.history = state.history.filter(entry => entry.id !== id); state.pendingDelete = ''; break;
      case 'import-slip': onImportSlip?.(); return true;
      case 'log-ticket': {
        try {
          recordTicket({ legs: state.legs, stake: state.stake }, false);
          state.legs = [];
          state.boardFilter = 'all';
          state.ticketSaved = true;
        } catch (error) {
          showError(control.closest('.ws-ticket')?.querySelector('[data-ws-ticket-error]'), error);
          return true;
        }
        break;
      }
      default: return false;
    }
    change();
    return true;
  }

  function handleSubmit(event) {
    const form = event.target;
    const name = form?.dataset?.wsForm;
    if (!name) return false;
    event.preventDefault();
    const values = new FormData(form);
    try {
      switch (name) {
        case 'manual': {
          const combined = String(values.get('combined') ?? '').trim();
          const odds = parseOdds(combined);
          if (combined && odds === null) throw new Error('Enter American odds such as +230 or -105.');
          recordTicket({ legs: parseManualLegs(values.get('selections')), stake: values.get('stake'),
            decimal: odds === null ? undefined : americanToDecimal(odds), status: values.get('status'), note: values.get('note') }, false);
          state.showManual = false;
          state.boardFilter = 'all';
          break;
        }
        default: return false;
      }
    } catch (error) {
      showError(form.querySelector('[data-ws-error]'), error);
      return true;
    }
    change();
    return true;
  }

  return { renderBoard, renderTicket, addLeg, stageTicket, removeLeg, recordTicket,
    hasLeg: id => state.legs.some(leg => leg.id === String(id)), ticketCount: () => state.legs.length,
    recordCount: () => state.history.length, handleClick, handleInput, handleChange, handleSubmit,
    tailPlay, untail, isTailed, tailStake, entries };
}
