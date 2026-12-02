import { summarizeModelPlays, summaryLabel } from './model-calendar.js';

const models = ['Earlier Elo', 'Current Verdict'];
const decisions = ['Bet', 'Watch', 'Avoid', 'Pass', 'Unavailable'];
const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

export function readComparison(data) {
  if (!Array.isArray(data?.runs) || data.runs.length > 40_000) throw new Error('Choose a Verdict comparison ledger.');
  return data.runs
    .filter(run => ['backtest','forward'].includes(run?.mode) && ['nba','nfl'].includes(run.sport)
      && Number.isFinite(Date.parse(run.time)) && Array.isArray(run.picks))
    .map(run => ({...run, picks:run.picks.filter(pick => models.includes(pick?.model) && decisions.includes(pick.decision)
      && Number.isInteger(pick.odds) && Math.abs(pick.odds)>=100 && Math.abs(pick.odds)<=10_000
      && (!pick.result || ['Won','Lost','Push'].includes(pick.result)))}));
}

export function renderComparison(runs, mode, show, sport, notice) {
  const selected = runs.filter(run => run.mode === mode && (sport === 'all' || sport === run.sport));
  const all = selected.flatMap(run => run.picks);
  const recent = selected.map(run => run.time).sort().at(-1);
  const graded = all.map(pick => pick.settledAt).filter(value => Number.isFinite(Date.parse(value))).sort().at(-1);
  const missing = selected.filter(run => run.quoted === 0).length;
  const cards = models.map(model => {
    const rows = all.filter(pick => pick.model === model && (show === 'all' || pick.decision === 'Bet'));
    const summary = summarizeModelPlays(rows);
    const line = summaryLabel(summary);
    return `<article class="panel model-panel"><h3>${model}</h3>
      <dl><div><dt>${show === 'all' ? 'Decisions' : 'Bets'}</dt><dd>${rows.length}</dd></div>
      <div><dt>Settled</dt><dd>${summary.wins + summary.losses + summary.pushes}</dd></div>
      <div><dt>Record</dt><dd>${rows.length ? line.record : '—'}</dd></div>
      <div><dt>Open</dt><dd>${summary.pending}</dd></div>
      <div><dt>Net P&amp;L</dt><dd>${summary.staked ? line.units : '—'}</dd></div>
      <div><dt>ROI</dt><dd>${summary.roi === null ? '—' : (summary.roi * 100).toFixed(1) + '%'}</dd></div></dl>
      ${!rows.length ? '<p>No qualifying bets in this sample.</p>' : ''}</article>`;
  }).join('');
  const control = (key, value, text, active) => `<button type="button" class="chip${active ? ' active' : ''}" data-comparison-${key}="${value}" aria-pressed="${active}">${text}</button>`;
  return `<section class="panel model-panel"><h2>Model comparison</h2>
    <p>NBA and NFL moneylines at recorded DraftKings prices. Both models use the same quoted slate and one unit per qualifying bet.</p>
    <div class="chips" aria-label="Test period">${control('mode','forward','Forward test',mode==='forward')}${control('mode','backtest','Backtest',mode==='backtest')}</div>
    <div class="chips" aria-label="Decision type">${control('show','bets','Bets',show==='bets')}${control('show','all','All decisions',show==='all')}</div>
    <p>${show==='all' ? 'Returns for watches and passes are hypothetical. ' : ''}${recent ? 'Latest snapshot shown: ' + escape(new Date(recent).toLocaleString('en-US', {timeZone:'America/Los_Angeles', timeZoneName:'short'})) : 'No snapshots in this view.'}</p>
    ${graded ? `<p>Latest grading: ${escape(new Date(graded).toLocaleString('en-US', {timeZone:'America/Los_Angeles', timeZoneName:'short'}))}</p>` : ''}
    ${missing ? `<p>${missing} captured ${missing === 1 ? 'slate had' : 'slates had'} no usable pregame moneylines.</p>` : ''}
    <div class="model-grid">${cards}</div>
    <div class="model-comparison-actions">
      <button type="button" class="button compact" data-action="import-comparison">Import results</button>
      <a class="button subtle compact" href="https://github.com/sl1n137956/verdict/blob/main/data/model-comparison.json" target="_blank" rel="noopener noreferrer">Ledger on GitHub</a>
      <input type="file" id="model-comparison-file" accept="application/json,.json" hidden>
    </div>
    <p class="model-comparison-notice" role="status">${escape(notice)}</p>
  </section>`;
}
