/** Model Learning: the track record of the two live betting tracks. */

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
  const cards = ['sharp', 'lean'].filter(key => tracks[key]).map(key => {
    const track = tracks[key];
    return `<article class="learn-track">
      <div class="ledger-play-top"><strong>${escape(track.name)}</strong></div>
      <p>${escape(track.why || 'Best price at your books, one unit.')}</p>
      <dl>
        <div><dt>Record</dt><dd>${record(track)} · ${units(track.u)}</dd></div>
        ${track.clvN ? `<div><dt>Beat the close</dt><dd>${track.clv > 0 ? '+' : track.clv < 0 ? '−' : ''}${Math.abs(track.clv * 100).toFixed(1)}% · ${track.clvN} pick${track.clvN === 1 ? '' : 's'}</dd></div>` : ''}
      </dl>
    </article>`;
  }).join('');
  return `<section class="panel model-panel"><h2>Track record</h2>
      <p>Betting picks graded in this browser. &ldquo;Beat the close&rdquo; is the best early sign of a real edge: above 0 over about 100 picks means the prices were good. Wins and losses take hundreds of picks to mean anything.</p>
      <div class="learn-tracks">${cards}</div>
    </section>`;
}
