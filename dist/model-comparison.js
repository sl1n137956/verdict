import { formatQuoteAge } from './quote-age.js';
import { impliedProbability, formatOdds, americanToDecimal } from './engine.js';
import { summarizeModelPlays, summaryLabel } from './model-calendar.js';
import { pacificDayKey } from './model/odds.js';

const models = ['Earlier Elo', 'Current Verdict'];
const decisions = ['Bet', 'Watch', 'Avoid', 'Pass', 'Unavailable'];
const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function recordedStamp(value) {
  return Number.isFinite(Date.parse(value)) ? value : '';
}

export function readComparison(data) {
  if (!Array.isArray(data?.runs) || data.runs.length > 40_000) throw new Error('Choose a Verdict comparison ledger.');
  const runs = data.runs
    .filter(run => ['backtest','forward'].includes(run?.mode) && ['nba','nfl'].includes(run.sport)
      && Number.isFinite(Date.parse(run.time)) && Array.isArray(run.picks))
    .map(run => ({...run, picks:run.picks.filter(pick => models.includes(pick?.model) && decisions.includes(pick.decision)
      && Number.isInteger(pick.odds) && Math.abs(pick.odds)>=100 && Math.abs(pick.odds)<=10_000
      && (!pick.result || ['Won','Lost','Push'].includes(pick.result)))}));
  runs.lastCaptureAt = recordedStamp(data?.lastCaptureAt);
  runs.lastGradingAt = recordedStamp(data?.lastGradingAt);
  const grading = data.lastGradingRun;
  if (recordedStamp(grading?.at) && Number.isSafeInteger(grading.settled) && grading.settled >= 0) {
    runs.lastGradingRun = grading;
  }
  return runs;
}

export function marketBenchmark(picks) {
  const events = Map.groupBy(picks, pick => [pick.sport, pick.startsAt, pick.home, pick.away].join('|'));
  const errors = [0,0,0];
  let sample = 0;
  for (const rows of events.values()) {
    const paired = ['home', 'away'].map(side => models.map(model => rows.find(row => row.side === side && row.model === model)));
    const quotes = paired.find(entries => entries.every(row => row && ['Won','Lost'].includes(row.result)
      && Number.isFinite(row.probability) && Number.isFinite(row.pinnacle)));
    if (!quotes || quotes[0].result !== quotes[1].result) continue;
    const outcome = Number(quotes[0].result === 'Won');
    [quotes[0].probability, quotes[1].probability, quotes[0].pinnacle].forEach((chance,index) => errors[index] += (chance-outcome)**2);
    sample++;
  }
  return {sample, scores: sample ? errors.map(error => error/sample) : []};
}

function closeLine(rows) {
  const close = row => Number.isFinite(row.closingFair) ? row.closingFair : impliedProbability(row.closingOdds);
  const compared = rows.filter(row => row.decision === 'Bet' && ['Won','Lost','Push'].includes(row.result)
    && Number.isFinite(close(row)));
  const differences = compared.map(row => close(row) - impliedProbability(row.odds));
  return { count: compared.length, beat: differences.filter(edge => edge > 0).length,
    average: compared.length ? differences.reduce((sum, edge) => sum+edge, 0) / compared.length : null };
}

function ratedGroups(picks) {
  return Map.groupBy(picks.filter(pick => pick.verdict === 'good' && !pick.cooled
    && ['Won','Lost','Push'].includes(pick.result) && Number.isInteger(pick.stars) && pick.stars>=1 && pick.stars<=5
    && Number.isFinite(impliedProbability(pick.odds))), pick => pick.stars);
}

export function preferEdgeToStars(picks) {
  const groups = ratedGroups(picks);
  const top = groups.get(5) ?? [];
  const mid = groups.get(3) ?? [];
  return top.length >= 30 && mid.length >= 30 && summarizeModelPlays(top).roi <= summarizeModelPlays(mid).roi;
}

export function renderStarPerformance(picks) {
  const groups = ratedGroups(picks);
  return `<section class="panel model-panel"><h2>Results by star rating</h2>
    <p>Settled model bets only. Ratings with fewer than 30 settled bets show as a small sample. ${preferEdgeToStars(picks) ? 'Five-star bets have not outperformed three-star bets in this sample. Cards use the estimated edge instead.' : ''}</p>
    ${groups.size ? `<div class="model-table"><table><thead><tr><th>Rating</th><th>Settled</th><th>Record</th><th>Average odds</th><th>ROI</th></tr></thead><tbody>
      ${[...groups.entries()].sort((a,b)=>b[0]-a[0]).map(([stars, rows]) => {
        const summary = summarizeModelPlays(rows);
        const average = rows.reduce((sum, row)=>sum+impliedProbability(row.odds),0)/rows.length;
        const odds = Math.round(average>=.5 ? -100*average/(1-average) : 100*(1-average)/average);
        return `<tr><td>${stars}/5</td><td>${rows.length}${rows.length<30 ? ' · Small sample' : ''}</td><td>${summaryLabel(summary).record}</td><td>${formatOdds(odds)}</td><td>${(100*summary.roi).toFixed(1)}%</td></tr>`;
      }).join('')}</tbody></table></div>` : '<p>No settled bets with a recorded rating yet.</p>'}
  </section>`;
}

function latestStamp(values) {
  return values.filter(value => Number.isFinite(Date.parse(value))).sort().at(-1) || '';
}

export function comparisonFreshness(runs, mode, now = Date.now()) {
  const list = Array.isArray(runs) ? runs : [];
  const selected = list.filter(run => run.mode === mode);
  const capture = recordedStamp(list.lastCaptureAt) || latestStamp(list.map(run => run.time));
  const grading = recordedStamp(list.lastGradingAt) || latestStamp(selected.flatMap(run => run.picks || []).map(pick => pick.settledAt));
  const missing = [];
  const seen = new Set();
  for (const run of selected) {
    if (run.quoted !== 0) continue;
    const day = pacificDayKey(Date.parse(run.time));
    const key = `${run.sport}|${day}`;
    if (!day || seen.has(key)) continue;
    seen.add(key);
    missing.push({ sport: run.sport, day });
  }
  const pastStart = mode === 'forward' ? selected.reduce((count, run) => count + run.picks.filter(pick =>
    pick.decision === 'Bet' && !pick.result && Date.parse(pick.startsAt) < now).length, 0) : 0;
  return { capture, grading, missing, pastStart, lastRun: list.lastGradingRun };

}

function gameIdentity(pick) {
  return [pick.sport, pick.startsAt, pick.home, pick.away].join('|');
}

export function matchedComparison(picks) {
  const buckets = new Map();
  for (const pick of picks || []) {
    if ((pick?.mk && pick.mk !== 'ml') || !models.includes(pick?.model) || (pick.side !== 'home' && pick.side !== 'away') || !pick.recordedAt) continue;
    const key = `${gameIdentity(pick)}|${pick.recordedAt}`;
    const game = buckets.get(key) ?? { recordedAt: pick.recordedAt, sport: pick.sport, startsAt: pick.startsAt, home: pick.home, away: pick.away, sides: { home: {}, away: {} } };
    game.sides[pick.side][pick.model] = pick;
    buckets.set(key, game);
  }
  const complete = [];
  const seenGames = new Set();
  for (const game of [...buckets.values()].sort((a, b) => String(a.recordedAt).localeCompare(String(b.recordedAt)))) {
    const id = [game.sport, game.startsAt, game.home, game.away].join('|');
    if (seenGames.has(id)) continue;
    const sides = ['home', 'away'].map(side => {
      const elo = game.sides[side]['Earlier Elo'];
      const verdict = game.sides[side]['Current Verdict'];
      if (!elo || !verdict || elo.odds !== verdict.odds || elo.recordedAt !== verdict.recordedAt) return null;
      if (!Number.isFinite(elo.probability) || !Number.isFinite(verdict.probability)) return null;
      if (!Number.isFinite(elo.pinnacle) || elo.pinnacle !== verdict.pinnacle) return null;
      if (!['Won', 'Lost'].includes(elo.result) || elo.result !== verdict.result) return null;
      return { elo, verdict, pinnacle: elo.pinnacle, odds: elo.odds, result: elo.result };
    });
    if (sides.some(side => !side) || sides[0].result === sides[1].result) continue;
    seenGames.add(id);
    complete.push({ home: sides[0], away: sides[1] });
  }
  const n = complete.length;
  const score = (homeProbability, awayProbability) => {
    if (!n) return { n, roi: null, brier: null, winRate: null };
    let profit = 0;
    let wins = 0;
    let brier = 0;
    for (const game of complete) {
      const home = homeProbability(game);
      const away = awayProbability(game);
      brier += (home - Number(game.home.result === 'Won')) ** 2;
      const chosen = home >= away ? game.home : game.away;
      const won = chosen.result === 'Won';
      if (won) wins += 1;
      const decimal = americanToDecimal(chosen.odds);
      profit += won && Number.isFinite(decimal) ? decimal - 1 : -1;
    }
    return { n, roi: profit / n, brier: brier / n, winRate: wins / n };
  };
  return {
    n,
    rows: [
      { model: 'Earlier Elo', ...score(game => game.home.elo.probability, game => game.away.elo.probability) },
      { model: 'Current Verdict', ...score(game => game.home.verdict.probability, game => game.away.verdict.probability) },
      { model: 'Pinnacle', ...score(game => game.home.pinnacle, game => game.away.pinnacle) },
    ],
  };
}

export function cumulativeUnits(rows) {
  const settled = (rows || []).filter(row => ['Won', 'Lost', 'Push'].includes(row.result) && Number.isFinite(americanToDecimal(row.odds)))
    .sort((a, b) => String(a.settledAt || a.startsAt).localeCompare(String(b.settledAt || b.startsAt)) || String(a.gameId).localeCompare(String(b.gameId)));
  let units = 0;
  const points = [{ index: 0, units: 0 }];
  for (const row of settled) {
    units += row.result === 'Won' ? americanToDecimal(row.odds) - 1 : row.result === 'Lost' ? -1 : 0;
    points.push({ index: points.length, units, at: row.settledAt || row.startsAt });
  }
  return { points, settled: settled.length, units };
}

function renderUnitsChart(rows) {
  const series = cumulativeUnits(rows);
  const width = 320;
  const height = 88;
  const pad = 8;
  if (!series.settled) {
    return `<figure class="units-chart is-empty"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Cumulative units. No settled bets yet."><line x1="${pad}" y1="36" x2="${width - pad}" y2="36" stroke="currentColor" stroke-width="1.5"></line><text x="${width / 2}" y="62" text-anchor="middle">No settled bets yet</text></svg><figcaption>Cumulative units</figcaption></figure>`;
  }
  const values = series.points.map(point => point.units);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = (max - min) || 1;
  const plotHeight = height - pad * 2 - 4;
  const coords = series.points.map((point, index) => {
    const x = pad + (index / (series.points.length - 1)) * (width - pad * 2);
    const y = pad + (1 - (point.units - min) / span) * plotHeight;
    return `${index ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const zeroY = pad + (1 - (0 - min) / span) * plotHeight;
  const end = series.points.at(-1).units;
  return `<figure class="units-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Cumulative units, ${end.toFixed(2)} after ${series.settled} settled bets."><line x1="${pad}" y1="${zeroY.toFixed(1)}" x2="${width - pad}" y2="${zeroY.toFixed(1)}" stroke="rgba(140,180,255,.45)" stroke-width="1"></line><path d="${coords}" fill="none" stroke="#78b3e2" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></path></svg><figcaption>Cumulative units</figcaption></figure>`;
}

export function comparisonRows(runs, mode, show, sport) {
  return runs.filter(run => run.mode === mode && (sport === 'all' || run.sport === sport))
    .flatMap(run => run.picks).filter(pick => show === 'all' || pick.decision === 'Bet');
}

export function auditPerformance(rows) {
  const settled = rows.filter(row => ['Won','Lost','Push'].includes(row.result) && Number.isFinite(americanToDecimal(row.odds)))
    .sort((a,b) => String(a.startsAt).localeCompare(String(b.startsAt)));
  let net = 0;
  let peak = 0;
  let drawdown = 0;
  for (const row of settled) {
    net += row.result === 'Won' ? americanToDecimal(row.odds) - 1 : row.result === 'Lost' ? -1 : 0;
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, peak - net);
  }
  return { net, drawdown: settled.length ? drawdown : null };
}

function calibrationTable(rows) {
  const bins = new Map();
  const matches = new Set();
  for (const row of rows) {
    if (!['Won','Lost'].includes(row.result) || !Number.isFinite(row.probability) || row.probability < 0 || row.probability > 1) continue;
    const id = [row.model,row.sport,row.gameId,row.startsAt].join('|');
    if (matches.has(id)) continue;
    matches.add(id);
    const bucket = Math.min(95, Math.floor(row.probability * 20) * 5);
    const key = row.model + '|' + bucket;
    const item = bins.get(key) ?? {model:row.model,bucket,size:0,wins:0,sum:0};
    item.size++;
    item.wins += Number(row.result === 'Won');
    item.sum += row.probability;
    bins.set(key,item);
  }
  if (!bins.size) return '<p>Calibration needs settled games with a recorded model probability.</p>';
  const pct = value => (value * 100).toFixed(1) + '%';
  return `<div class="model-table"><table><thead><tr><th>Model</th><th>Confidence</th><th>Sample</th><th>Average forecast</th><th>Actual win rate</th></tr></thead><tbody>
    ${[...bins.values()].sort((a,b)=>a.model.localeCompare(b.model)||a.bucket-b.bucket).map(item => `<tr>
    <td>${escape(item.model)}</td><td>${item.bucket}–${item.bucket+5}%</td><td>${item.size}${item.size<30 ? ' · Small sample' : ''}</td>
    <td>${pct(item.sum/item.size)}</td><td>${pct(item.wins/item.size)}</td></tr>`).join('')}
  </tbody></table></div>`;
}

export function comparisonCsv(rows) {
  const columns = ['model','sport','away','home','startsAt','side','odds','decision','recordedAt','probability','pinnacle','closingOdds','closingFair','result','settledAt'];
  const cell = value => {
    const text = typeof value === 'string' && /^[\s]*[=+@-]/.test(value) ? "'" + value : String(value ?? '');
    return '"' + text.replaceAll('"','""') + '"';
  };
  return [columns.join(','), ...rows.map(row => columns.map(key => cell(row[key])).join(','))].join('\r\n');
}

const pacificStamp = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

function formatStamp(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? pacificStamp.format(new Date(time)) : 'Not recorded yet';
}

function sampleLabel(count, noun) {
  const word = count === 1 ? noun : `${noun}s`;
  return `n = ${count} settled ${word}`;
}

function metricWithSample(label, value, count, noun) {
  return `<p><span>${label}</span> <strong>${value}</strong> <span class="model-sample">${sampleLabel(count, noun)}</span></p>`;
}

export function renderComparison(runs, mode, show, sport, notice, openSections = {}) {
  const selected = runs.filter(run => run.mode === mode && (sport === 'all' || sport === run.sport));
  const all = selected.flatMap(run => run.picks);
  const fresh = comparisonFreshness(runs, mode);
  const matched = matchedComparison(all);
  const now = Date.now();
  const recentStart = now - 30 * 86_400_000;
  const cards = models.map(model => {
    const rows = all.filter(pick => pick.model === model && (show === 'all' || pick.decision === 'Bet'));
    const recent = mode === 'forward' ? summarizeModelPlays(rows.filter(pick => {
      const kickoff = Date.parse(pick.startsAt);
      return kickoff >= recentStart && kickoff <= now;
    })) : null;
    const close = closeLine(rows);
    const { drawdown } = auditPerformance(rows);
    const summary = summarizeModelPlays(rows);
    const line = summaryLabel(summary);
    const settledN = summary.wins + summary.losses + summary.pushes;
    const roi = summary.roi === null ? '—' : (summary.roi * 100).toFixed(1) + '%';
    return `<article class="panel model-panel"><h3>${model}</h3>
      <dl><div><dt>${show === 'all' ? 'Decisions' : 'Bets'}</dt><dd>${rows.length}</dd></div>
      <div><dt>Settled</dt><dd>${settledN}</dd></div>
      <div><dt>Record</dt><dd>${rows.length ? line.record : '—'}</dd></div>
      <div><dt>Open</dt><dd>${summary.pending}</dd></div>
      <div><dt>Net P&amp;L</dt><dd class="${line.tone}">${summary.staked ? line.units : '—'}</dd></div>
      <div><dt>ROI</dt><dd class="${line.tone}">${roi} <span class="model-sample">${sampleLabel(settledN, 'bet')}</span></dd></div>
      <div class="model-drawdown-row"><div><dt>Worst drawdown</dt><dd>${drawdown === null ? '—' : drawdown.toFixed(2) + 'u'}</dd></div>${renderUnitsChart(rows)}</div></dl>
      ${recent ? `<p><strong>Last 30 days</strong> · ${recent.wins + recent.losses + recent.pushes} settled${recent.staked
        ? ` · ${escape(summaryLabel(recent).line)}` : ' · No graded returns yet'}</p>` : ''}
      <p>${close.count ? `Beat the last pregame quote ${close.beat}/${close.count} · Average move ${(close.average*100).toFixed(1)} pp` : 'No settled bets with a later pregame quote yet.'}</p>
      ${!rows.length ? '<p>No qualifying bets in this sample.</p>' : ''}</article>`;
  }).join('');
  const percent = value => value === null ? '—' : (value * 100).toFixed(1) + '%';
  const matchedCards = matched.rows.map(row => `<article class="panel model-panel"><h3>${escape(row.model)}</h3>
    ${metricWithSample('ROI', row.roi === null ? '—' : (row.roi * 100).toFixed(1) + '%', matched.n, 'game')}
    ${metricWithSample('Brier', row.brier === null ? '—' : row.brier.toFixed(3), matched.n, 'game')}
    ${metricWithSample('Win rate', percent(row.winRate), matched.n, 'game')}
  </article>`).join('');
  const coverage = fresh.missing.length
    ? fresh.missing.map(gap => `${gap.sport.toUpperCase()} ${gap.day} (quoted 0)`).join(', ')
    : 'No missing coverage in this view';
  const gradingAge = Date.now() - Date.parse(fresh.grading);
  const gradingDelayed = gradingAge >= 90 * 60_000;
  const gradingRelative = formatQuoteAge(gradingAge);
  const control = (key, value, text, active) => `<button type="button" class="chip${active ? ' active' : ''}" data-comparison-${key}="${value}" aria-pressed="${active}">${text}</button>`;
  return `<section class="panel model-panel"><h2>Model comparison</h2>
    <p>NBA and NFL picks at the recorded price, one unit per qualifying bet. Earlier Elo was retired on Dec 12, 2026: it was less accurate than Pinnacle's fair line and did not beat the closing price. Its past results stay here for the record.</p>
    <div class="model-freshness" aria-label="Ledger freshness and coverage">
      <p><span>Last odds capture</span> <time datetime="${escape(fresh.capture)}">${escape(formatStamp(fresh.capture))}</time></p>
      <p><span>Last successful grading</span>
        <time datetime="${escape(fresh.grading)}" title="${escape(formatStamp(fresh.grading))}">${gradingRelative ? `${gradingRelative}${gradingDelayed ? ' · delayed' : ''}` : 'Not recorded yet'}</time></p>
      ${mode === 'forward' ? `<p><span>Latest grading check</span> <strong>${fresh.lastRun
        ? `${escape(formatStamp(fresh.lastRun.at))} · ${fresh.lastRun.settled} bets settled${fresh.lastRun.successful === false ? ' · partial or failed' : ''}`
        : 'Run details unavailable'}</strong></p>
      <p><span>Past-start bets still open</span> <strong>${fresh.pastStart}</strong></p>` : ''}
      <p class="model-coverage"><span>Missing coverage</span> <strong>${escape(coverage)}</strong></p>
    </div>
    <div class="chips" aria-label="Test period">${control('mode','forward','Forward test',mode==='forward')}${control('mode','backtest','Backtest',mode==='backtest')}</div>
    <div class="chips" aria-label="Decision type">${control('show','bets','Bets',show==='bets')}${control('show','all','All decisions',show==='all')}</div>
    <p>${show==='all' ? 'Returns for watches and passes are hypothetical.' : 'Qualifying bets only. Watches and passes stay out of the unit totals.'}</p>
    <div class="model-grid">${cards}</div>
    <details class="model-audit model-matched" id="model-matched"${openSections.matched ? ' open' : ''}>
      <summary>Matched same-game comparison</summary>
      <p class="model-sample-banner"><strong>${sampleLabel(matched.n, 'game')}</strong> Elo, Verdict, and Pinnacle are compared only on the same games, sides, and pregame time. A small sample is not a conclusion.</p>
      <div class="model-grid model-matched-metrics">${matchedCards}</div>
    </details>
    <details class="model-audit" id="model-probability-calibration"${openSections.calibration ? ' open' : ''}><summary>Probability calibration</summary>
      <p>One forecast per model and game. Small samples can swing sharply.</p>
      ${calibrationTable(comparisonRows(runs, mode, show, sport))}</details>
    <div class="model-comparison-actions">
      <button type="button" class="button subtle compact" data-action="export-comparison"${!comparisonRows(runs,mode,show,sport).length ? ' disabled' : ''}>Export CSV</button>
      <button type="button" class="button compact" data-action="import-comparison">Import results</button>
      <a class="button subtle compact" href="https://github.com/sl1n137956/verdict/blob/ledger/data/model-comparison.json" target="_blank" rel="noopener noreferrer">Ledger on GitHub</a>
      <input type="file" id="model-comparison-file" accept="application/json,.json" hidden>
    </div>
    <p class="model-comparison-notice" role="status">${escape(notice)}</p>
  </section>`;
}
