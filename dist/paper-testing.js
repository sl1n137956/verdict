/** Read-only paper testing. No bet, stake, or recommendation controls. */

const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export const PAPER_SPORTS = [
  ['nba', 'NBA'],
  ['wnba', 'WNBA'],
  ['ncaab', 'College basketball'],
  ['nfl', 'NFL'],
  ['ncaaf', 'College football'],
  ['nhl', 'NHL'],
  ['mlb', 'MLB'],
  ['soccer', 'Soccer'],
];

const VENUES = [
  ['draftkings', 'DraftKings'],
  ['kalshi', 'Kalshi'],
  ['polymarket_us', 'Polymarket US'],
];

/** Explicit Pacific zone. The clock follows daylight saving; the label stays PT. */
export const PAPER_TIME_ZONE = 'America/Los_Angeles';

const whenFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  timeZone: PAPER_TIME_ZONE,
});

function plain(value) {
  const text = String(value ?? '');
  return /^[a-z0-9_]+$/.test(text) ? text.replaceAll('_', ' ') : text;
}

export function formatPaperTime(value) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  const clock = whenFormat.format(parsed).replace(/[\u202f\u00a0]/g, ' ');
  return `${clock} PT`;
}

function when(value) {
  if (value == null || value === '') return 'missing';
  const label = formatPaperTime(value);
  if (!label) return escape(value);
  return `<time datetime="${escape(value)}">${escape(label)}</time>`;
}

/** Display rounding only. The stored log loss and Brier strings are not rewritten. */
export function formatPaperScore(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  const match = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const negative = match[1] === '-';
  let whole = match[2].replace(/^0+(?=\d)/, '');
  const fraction = (match[3] || '').padEnd(4, '0');
  const keep = [...fraction.slice(0, 3)].map(digit => Number(digit));
  if (fraction[3] >= '5') {
    for (let index = 2; index >= 0; index -= 1) {
      if (keep[index] < 9) {
        keep[index] += 1;
        break;
      }
      keep[index] = 0;
      if (index === 0) whole = String(BigInt(whole) + 1n);
    }
  }
  const body = `${whole}.${keep.join('')}`;
  return negative && body !== '0.000' ? `-${body}` : body;
}

function shown(value) {
  if (value == null || value === '') return 'not on file';
  return escape(value);
}

export function acceptPaperSummary(body) {
  if (!body || body.record !== 'paper_testing_public_summary' || body.sport !== 'nba' || body.paper_only !== true) return null;
  if (body.places_bet !== false || body.live_recommendation !== false) return null;
  if (body.sizing_active !== false || body.auto_promote !== false) return null;
  return body;
}

function chips(sport) {
  return `<div class="chips model-tabs" role="tablist" aria-label="Paper testing by sport">${PAPER_SPORTS.map(([id, label]) =>
    `<button type="button" class="chip${sport === id ? ' active' : ''}" data-paper-sport="${id}" role="tab" aria-selected="${sport === id}" aria-pressed="${sport === id}">${label}</button>`).join('')}</div>`;
}

function shell(sport, body) {
  return `<section class="panel model-panel paper-testing" id="paper-testing" aria-labelledby="paper-testing-title">
    <h2 id="paper-testing-title">Paper testing</h2>
    <p class="paper-kicker">Paper only. This is a record of simulated decisions. It does not place a bet. Reaching the review floor starts a review. It does not turn the rule on.</p>
    ${chips(sport)}
    ${body}
  </section>`;
}

function integrity(block) {
  if (!block || block.status === 'missing') {
    return '<h3>Integrity</h3><p role="status">Monitor state is not on file. This page does not call the feed running.</p>';
  }
  if (block.status !== 'running' && block.status !== 'paused') {
    return '<h3>Integrity</h3><p role="status">Monitor state could not be read. This page does not call the feed running.</p>';
  }
  const running = block.status === 'running';
  const reason = running ? 'none' : (block.reason ? plain(block.reason) : 'not recorded');
  const extra = !running && Array.isArray(block.reasons) && block.reasons.length > 1
    ? ` Causes: ${escape(block.reasons.map(plain).join(', '))}.`
    : '';
  const fresh = block.feature_freshness || {};
  const stale = fresh.stale === true ? 'yes' : fresh.stale === false ? 'no' : 'missing';
  const age = fresh.age_hours ? `${escape(fresh.age_hours)} hours at that report` : 'missing';
  const limit = fresh.stale_after_hours == null ? 'missing' : escape(fresh.stale_after_hours);
  const checked = block.quote_rows == null && block.forecast_rows == null
    ? ''
    : `<div><dt>Checked snapshot</dt><dd>${block.quote_rows == null ? 'quote rows missing' : `${escape(block.quote_rows)} quote rows`}, ${block.forecast_rows == null ? 'forecast rows missing' : `${escape(block.forecast_rows)} forecast rows`}</dd></div>`;
  const missingTime = Number.isInteger(block.missing_forecast_information_time)
    ? `<p>Forecasts with no recorded information time: ${escape(block.missing_forecast_information_time)}. That missing time is not treated as leakage.</p>`
    : '';
  return `<h3>Integrity</h3>
    <dl>
      <div><dt>Status</dt><dd>${running ? 'Running' : 'Paused'}</dd></div>
      <div><dt>Pause reason</dt><dd>${escape(reason)}${extra}</dd></div>
      <div><dt>Last report run</dt><dd>${shown(block.last_report_run_id)}</dd></div>
      <div><dt>Report time</dt><dd>${when(block.last_report_at_utc)}</dd></div>
      <div><dt>Feature build</dt><dd>${when(fresh.built_at_utc)}</dd></div>
      <div><dt>Data age</dt><dd>${age}</dd></div>
      <div><dt>Stale</dt><dd>${stale}. Limit ${limit} hours.</dd></div>
      ${checked}
    </dl>
    ${missingTime}`;
}

function matchup(row) {
  if (row?.away_name && row?.home_name) return `${row.away_name} at ${row.home_name}`;
  return 'Team names missing';
}

function decisionCell(row) {
  if (row.pick_or_pass === 'pick') return row.pick_label ? `Pick. ${row.pick_label}.` : 'Pick.';
  if (row.pick_or_pass === 'pass') return row.ungradable ? 'Pass. No venue could be graded.' : 'Pass.';
  if (row.pick_or_pass === 'disagreement') return 'The lock and the settlement do not agree.';
  return 'Not recorded.';
}

function probabilityCell(row) {
  if (row.probability_status === 'range' && row.probability_low != null && row.probability_high != null) {
    return `${row.probability_low} to ${row.probability_high}`;
  }
  return 'Range not available.';
}

function winnerText(row, settlement) {
  if (settlement.winner === 'tie') return 'Game winner: tie.';
  if (settlement.winner === 'away' && row.away_name) return `Game winner: ${row.away_name}.`;
  if (settlement.winner === 'home' && row.home_name) return `Game winner: ${row.home_name}.`;
  if (settlement.winner) return `Game winner: ${plain(settlement.winner)}.`;
  return '';
}

function resultCell(row) {
  const settlement = row.settlement;
  if (!settlement) return 'Not settled.';
  const known = { pass: 'Pass', win: 'Win', loss: 'Loss', push: 'Push', void: 'Void' };
  const label = known[settlement.result] || (settlement.result ? plain(settlement.result) : 'Result missing');
  const scores = Number.isInteger(settlement.away_score) && Number.isInteger(settlement.home_score) && row.away_name && row.home_name
    ? `${row.away_name} ${settlement.away_score}, ${row.home_name} ${settlement.home_score}.`
    : '';
  const recordedAt = formatPaperTime(settlement.result_available_utc);
  const recorded = settlement.result_available_utc
    ? `Recorded ${recordedAt || settlement.result_available_utc}.`
    : '';
  return [label + '.', scores, winnerText(row, settlement), recorded].filter(Boolean).join(' ');
}

function clvCell(row) {
  const settlement = row.settlement;
  if (!settlement) return 'Not settled.';
  if (settlement.clv_per_unit != null && settlement.clv_per_unit !== '') {
    return `${settlement.clv_per_unit} per unit, fee-adjusted.`;
  }
  if (settlement.clv_reason) return `Missing. ${plain(settlement.clv_reason)}.`;
  return 'Missing. No reason was recorded.';
}

function decisionRows(rows, empty) {
  if (!Array.isArray(rows) || !rows.length) return `<p role="status">${empty}</p>`;
  const body = rows.map(row => `<tr>
      <td>${escape(matchup(row))}<small>${escape(row.game_id || 'game id missing')}</small>${row.duplicate_lock ? '<small>More than one lock is on file. The first lock is shown.</small>' : ''}${row.settlement_count > 1 ? '<small>More than one settlement line is on file. The latest line is shown.</small>' : ''}</td>
      <td>${when(row.starts_at_utc)}</td>
      <td>${shown(row.snapshot_run_id)}</td>
      <td>${escape(decisionCell(row))}</td>
      <td>${escape(probabilityCell(row))}</td>
      <td>${escape(resultCell(row))}</td>
      <td>${escape(clvCell(row))}</td>
    </tr>`).join('');
  return `<div class="model-table" tabindex="0"><table>
    <thead><tr><th>Game</th><th>Tip</th><th>Snapshot</th><th>Pick or pass</th><th>Probability</th><th>Result</th><th>Closing value</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>`;
}

function decisions(summary) {
  if (summary.decisions_status === 'unreadable') {
    return '<h3>Locked decisions</h3><p role="status">The decision log could not be read. Nothing was filled in.</p>';
  }
  if (summary.decisions_status === 'missing') {
    return '<h3>Locked decisions</h3><p role="status">No decision log is on file.</p>';
  }
  const open = Array.isArray(summary.provisional_decisions) ? summary.provisional_decisions : [];
  return `<h3>Locked decisions</h3>
    ${decisionRows(summary.locked_decisions, 'No locked paper decision is on file.')}
    <h3>Not locked yet</h3>
    ${decisionRows(open, 'No provisional paper decision is on file.')}`;
}

function forecast(block) {
  const empty = '<h3>Forecast accuracy</h3><p>Includes passes. This is separate from the betting results below.</p><p role="status">Not enough verified games to score the forecast. Log loss, Brier, and calibration were not filled in.</p>';
  if (!block || block.status === 'insufficient' || block.status === 'not_on_file' || !block.games || block.brier == null || block.log_loss == null) return empty;
  const source = block.source === 'phase9_weekly_scorecard'
    ? 'weekly scorecard'
    : block.source === 'phase8_bet_log_summary' ? 'phase 8 paper log' : 'not named';
  const passes = block.includes_passes === true ? 'Passes are included.' : block.includes_passes === false ? 'The file does not say passes are included.' : 'The file does not say whether passes are included.';
  let bands = '';
  if (block.buckets_status === 'not_on_file' || !Array.isArray(block.buckets) || !block.buckets.length) {
    bands = '<p role="status">Calibration bands are not in this file. The weekly scorecard has not been written.</p>';
  } else {
    const rows = block.buckets.map(band => `<tr>
      <td>${shown(band.low)} to ${shown(band.high)}</td>
      <td>${band.games == null ? 'not on file' : escape(band.games)}</td>
      <td>${shown(band.average_forecast)}</td>
      <td>${band.wins == null ? 'not on file' : escape(band.wins)}</td>
      <td>${band.insufficient === true ? 'insufficient' : band.insufficient === false ? 'counted' : 'not on file'}</td>
    </tr>`).join('');
    bands = `<div class="model-table" tabindex="0"><table>
      <thead><tr><th>Band</th><th>Games</th><th>Average forecast</th><th>Wins</th><th>Band status</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }
  return `<h3>Forecast accuracy</h3>
    <p>Includes passes. This is separate from the betting results below. Source: ${escape(source)}.</p>
    <dl>
      <div><dt>Log loss</dt><dd>${escape(formatPaperScore(block.log_loss) ?? block.log_loss)}</dd></div>
      <div><dt>Brier</dt><dd>${escape(formatPaperScore(block.brier) ?? block.brier)}</dd></div>
      <div><dt>Games</dt><dd>${escape(block.games)}</dd></div>
    </dl>
    <p>${escape(passes)}</p>
    ${bands}`;
}

function betting(block) {
  const intro = '<h3>Betting results</h3><p>Settled paper picks only. Passes stay in the forecast scores and out of this count.</p>';
  if (!block || block.status !== 'scored' || !block.settled_picks) {
    const drawdown = block && block.drawdown_on_file === false
      ? ' Net units and drawdown by venue are not in this file.'
      : '';
    return `${intro}<p role="status">No settled paper picks. ROI on cash risked and fee-adjusted closing value were not scored.${escape(drawdown)}</p>`;
  }
  const venues = VENUES.map(([id, label]) => {
    const row = block.by_venue?.[id] || {};
    return `<tr>
      <td>${escape(row.platform || label)}</td>
      <td>${row.picks == null ? 'not on file' : escape(row.picks)}</td>
      <td>${row.net_units == null ? 'not on file' : escape(row.net_units)}</td>
      <td>${row.roi == null ? 'not computed' : escape(row.roi)}</td>
      <td>${row.cash_risked_usd == null ? 'not on file' : escape(row.cash_risked_usd)}</td>
      <td>${row.clv_coverage == null ? 'not on file' : escape(row.clv_coverage)}</td>
      <td>${row.max_drawdown_units == null ? 'not on file' : escape(row.max_drawdown_units)}</td>
    </tr>`;
  }).join('');
  return `${intro}
    <dl>
      <div><dt>Settled picks</dt><dd>${escape(block.settled_picks)}</dd></div>
      <div><dt>Net units</dt><dd>${block.net_units == null ? 'not on file' : escape(block.net_units)}</dd></div>
      <div><dt>ROI on cash risked</dt><dd>${block.roi == null ? 'not computed' : escape(block.roi)}</dd></div>
      <div><dt>Cash risked, USD</dt><dd>${shown(block.cash_risked_usd)}</dd></div>
      <div><dt>Fee-adjusted closing value</dt><dd>${block.clv_mean == null ? 'not computed' : escape(block.clv_mean)}</dd></div>
      <div><dt>Drawdown, units</dt><dd>${block.max_drawdown_units == null ? 'not on file' : escape(block.max_drawdown_units)}</dd></div>
    </dl>
    <div class="model-table" tabindex="0"><table>
      <thead><tr><th>Venue</th><th>Picks</th><th>Net units</th><th>ROI on cash risked</th><th>Cash risked, USD</th><th>Closing coverage</th><th>Drawdown, units</th></tr></thead>
      <tbody>${venues}</tbody>
    </table></div>`;
}

function review(block) {
  const picks = block?.review_floor_settled_picks_with_close;
  const weeks = block?.review_floor_nba_weeks;
  const floor = picks == null || weeks == null
    ? 'The review floor is not on file.'
    : `The review floor is ${escape(picks)} settled picks with a usable close across ${escape(weeks)} NBA weeks.`;
  const rule = `${floor} Reaching it starts a review. It does not make this rule live.`;
  if (block?.settled_with_close == null || block?.nba_weeks_with_close == null || block.count_status === 'missing' || block.count_status === 'unreadable') {
    return `<h3>Review floor</h3><p>${rule}</p><p role="status">The count toward that floor is not on file. Nothing was filled in.</p>`;
  }
  const earned = block.review_earned === true
    ? 'The floor is reached. That starts a review. It does not make this rule live.'
    : 'The floor is not reached.';
  return `<h3>Review floor</h3>
    <p>${escape(block.settled_with_close)} of ${escape(picks)} settled picks with a usable close. ${escape(block.nba_weeks_with_close)} of ${escape(weeks)} NBA weeks.</p>
    <p>${earned}</p>
    <p>${rule}</p>`;
}

function countLine(label, value, missing) {
  if (value == null) return `<div><dt>${label}</dt><dd>${missing}</dd></div>`;
  return `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`;
}

function gapVenue(id, fallback, block, snapshots) {
  const name = block?.platform || fallback;
  if (!block) return `<h3>${escape(name)}</h3><p role="status">Not in this tally.</p>`;
  const blocking = block.snapshots_blocking_grade == null || snapshots == null
    ? ''
    : `<div><dt>Snapshots that blocked grading</dt><dd>${escape(block.snapshots_blocking_grade)} of ${escape(snapshots)}</dd></div>`;
  const graded = block.blocked_grading || {};
  return `<h3>${escape(name)}</h3><dl>
    ${countLine('Saved rows', block.rows, 'not on file')}
    ${countLine('Saved sides', block.sides, 'not on file')}
    ${countLine('Missing size or depth', block.missing_size_or_depth, 'not on file')}
    ${countLine('Insufficient size or depth', block.insufficient_size_or_depth, 'not on file')}
    ${countLine('Missing settlement or postponement', block.missing_settlement_or_postponement, 'not on file')}
    ${countLine('Missing fee tier', block.missing_fee_tier, 'not in this tally')}
    ${countLine('Rows blocked from grading', graded.rows, 'not on file')}
    ${countLine('Blocked, size or depth', graded.missing_or_insufficient_depth, 'not on file')}
    ${countLine('Blocked, fee missing', graded.missing_or_unknown_fees, 'not on file')}
    ${countLine('Blocked, settlement missing', graded.unknown_or_mismatched_settlement, 'not on file')}
    ${blocking}
  </dl>`;
}

function dailyVenue(id, fallback, block) {
  const name = block?.platform || fallback;
  if (!block) return `<h3>${escape(name)}</h3><p role="status">Not in the daily file.</p>`;
  return `<h3>${escape(name)}</h3><dl>
    ${countLine('Rows', block.rows, 'not on file')}
    ${countLine('Sides', block.sides, 'not on file')}
    ${countLine('Missing fees', block.missing_fees, 'not on file')}
    ${countLine('Missing depth or limits', block.missing_depth_or_limits, 'not on file')}
    ${countLine('Missing settlement rules', block.missing_settlement_rules, 'not on file')}
    ${countLine('Blocked sides', block.blocked_sides, 'not on file')}
    <div><dt>Venue blocked</dt><dd>${block.blocked === true ? 'yes' : block.blocked === false ? 'no' : 'not on file'}</dd></div>
  </dl>`;
}

function venues(block) {
  const daily = block?.daily_status === 'on_file' && block.daily
    ? `<h3>Daily coverage</h3><p>Report day ${shown(block.daily.report_day)}. Status ${shown(block.daily.status)}.</p>
      ${block.daily.coverage_drop === true ? `<p>${escape(block.daily.coverage_drop_message || 'The coverage report flagged a drop.')}</p>` : ''}
      ${VENUES.map(([id, label]) => dailyVenue(id, label, block.daily.venues?.[id])).join('')}`
    : '<h3>Daily coverage</h3><p role="status">The daily coverage file has not been written.</p>';
  const gap = block?.gap_status === 'on_file' && block.gap
    ? `<h3>Running tally</h3><p>Phase 8 count of saved rows. Fees, sizes, and settlement rules that were missing stayed missing.</p>
      ${VENUES.map(([id, label]) => gapVenue(id, label, block.gap.venues?.[id], block.gap.snapshots)).join('')}`
    : '<h3>Running tally</h3><p role="status">The venue tally is not on file.</p>';
  return `<h3>Venue coverage</h3><p>DraftKings, Kalshi, and Polymarket US. A blocker is a missing fee, size, or settlement rule on the saved rows.</p>${daily}${gap}`;
}

export function renderPaperTesting(summary, { sport = 'nba', notice = '', loading = false } = {}) {
  const selected = PAPER_SPORTS.some(([id]) => id === sport) ? sport : 'nba';
  if (selected !== 'nba') return shell(selected, '<p role="status">Feed not live yet.</p>');
  if (!acceptPaperSummary(summary)) {
    const text = loading ? 'Loading the paper summary.' : (notice || 'The paper summary is not available.');
    return shell(selected, `<p role="status">${escape(text)}</p>`);
  }
  return shell(selected, `
    ${integrity(summary.integrity)}
    ${decisions(summary)}
    ${forecast(summary.forecast)}
    ${betting(summary.betting)}
    ${review(summary.review)}
    ${venues(summary.venues)}
  `);
}
