/** Model Learning panels: tracks, calibration, and the auto-learner log. */

const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function units(value) {
  const n = Number(value) || 0;
  const rounded = Math.abs(n) < 0.005 ? 0 : n;
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded).toFixed(2)}u`;
}

function record(track) {
  const w = track.w || 0;
  const l = track.l || 0;
  return `${w}–${l}`;
}

export function renderLearningPanels(learning = {}) {
  const tracks = learning.tracks || {};
  const order = ['sharp', 'lean', 'model', 'props', 'coord', 'ml', 'spread', 'total'];
  const cards = order.filter(key => tracks[key]).map(key => {
    const track = tracks[key];
    const status = track.shadow ? 'Shadow' : track.suspended ? 'Suspended' : 'Live';
    const tone = track.suspended || track.shadow ? 'is-pass' : 'is-qualified';
    const proof = track.proof?.n ? `${track.proof.n}/300 proof` : '0/300 proof';
    return `<article class="learn-track">
      <div class="ledger-play-top"><strong>${escape(track.name)}</strong><span class="ledger-verdict ${tone}">${status}</span></div>
      <p>${escape(track.why || (track.shadow ? 'Graded in shadow. Not a live pick.' : 'Best price at your books, one unit.'))}</p>
      <dl>
        <div><dt>This app</dt><dd>${record(track)} · ${units(track.u)}</dd></div>
        <div><dt>Proof</dt><dd>${escape(proof)}</dd></div>
        ${track.clvN ? `<div><dt>Beat the close</dt><dd>${track.clv > 0 ? '+' : track.clv < 0 ? '−' : ''}${Math.abs(track.clv * 100).toFixed(1)}% · ${track.clvN} pick${track.clvN === 1 ? '' : 's'}</dd></div>` : ''}
        ${track.prior ? `<div><dt>v226 snapshot</dt><dd>${escape(track.prior)}</dd></div>` : ''}
      </dl>
    </article>`;
  }).join('');
  const buckets = (learning.calibration || []).map(bin => `<tr><td>${escape(bin.label)}</td><td>${bin.n}</td><td>${bin.mean == null ? '—' : (bin.mean * 100).toFixed(1) + '%'}</td><td>${bin.hit == null ? '—' : (bin.hit * 100).toFixed(1) + '%'}</td></tr>`).join('');
  const changes = (learning.log || []).slice(0, 8).map(row => `<li>${escape(new Date(row.at).toLocaleString())} · ${escape(row.what)} · ${escape(row.why || '')}</li>`).join('');
  const band = learning.band || {};
  const main = learning.main || {};
  return `<section class="panel model-panel learn-panel">
      <h2>Auto-learner · paused</h2>
      <p>Every evaluated side is tracked here. Picks use the best price at your books (Bovada, Novig, Polymarket, Kalshi), after exchange fees, against the Pinnacle or consensus no-vig line. Main Game Picks beat that line by 2.5%+; Daily picks by 1%+. Props stay in shadow. The auto-learner is paused until there are a few hundred graded bets. The specialist models are off: they were trained on old seasons and never beat the fair line. &ldquo;Beat the close&rdquo; compares the price a pick was recorded at with the fair chance 30 minutes before the start. Above 0 over about 100 picks means the prices are good.</p>
      <dl>
        <div><dt>Main picks</dt><dd>${main.w || 0}–${main.l || 0} · ${units(main.u)}</dd></div>
        <div><dt>Props shadow</dt><dd>${learning.shadow?.w || 0}–${learning.shadow?.l || 0} · ${units(learning.shadow?.u)}</dd></div>
        <div><dt>Price band</dt><dd>${Math.max(band.lo ?? -150, -150)} to ${band.hi == null ? 'no long-shot cap' : '+' + band.hi}</dd></div>
        <div><dt>Props</dt><dd>${learning.propsPaused ? 'Paused · shadow' : 'Live'}</dd></div>
        <div><dt>Specialists</dt><dd>Off</dd></div>
      </dl>
    </section>
    <section class="panel model-panel"><h2>Tracks</h2>
      <div class="learn-tracks">${cards}</div>
    </section>
    <section class="panel model-panel"><h2>Calibration</h2>
      <p>Model chance versus how often that side won. Buckets start at 50%.</p>
      <div class="model-table" tabindex="0" aria-label="Calibration">
        <table><thead><tr><th>Chance</th><th>n</th><th>Mean</th><th>Hit</th></tr></thead><tbody>${buckets || '<tr><td colspan="4">Graded plays will fill these buckets.</td></tr>'}</tbody></table>
      </div>
    </section>
    <section class="panel model-panel"><h2>Learner changes</h2>
      ${changes ? `<ul class="learn-log">${changes}</ul>` : '<p>The learner is paused, so no parameter moves.</p>'}
    </section>`;
}
