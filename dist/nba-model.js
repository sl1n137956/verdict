/** NBA game model panel: win chance, projected margin, why, and who is out. Read-only. */

const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const when = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
const dayOf = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const pct = x => `${Math.round(x * 100)}%`;
const pts = x => (x > 0 ? '+' : '') + x.toFixed(1);

export function acceptNbaModel(body) {
  return body?.record === 'nba_model' && Array.isArray(body.games) ? body : null;
}

function game(g) {
  const fav = g.homeWin >= 0.5 ? g.home : g.away;
  const chance = Math.max(g.homeWin, 1 - g.homeWin);
  const why = Object.entries(g.why || {}).filter(([, v]) => Math.abs(v) >= 0.5).slice(0, 3)
    .map(([k, v]) => `${escape(k)} ${pts(Math.abs(v))} ${escape(v > 0 ? g.home : g.away)}`).join(' · ');
  const out = ['away', 'home'].flatMap(side => (g.out?.[side] || []).map(p => `${escape(g[side])} ${escape(p.name)}`)).join(', ');
  let line = 'No line posted yet';
  if (g.line?.details) {
    const d = g.vsLine;
    line = `Line ${escape(g.line.details)} · ${d == null || Math.abs(d) < 1 ? 'model agrees'
      : `model likes ${escape(d > 0 ? g.home : g.away)} ${Math.abs(d).toFixed(1)} pts more`}`;
  }
  return `<li class="nba-game">
    <div class="nba-head"><strong>${escape(g.away)} @ ${escape(g.home)}</strong><span>${escape(when.format(Date.parse(g.startsAt)))} ET</span></div>
    <div class="nba-call"><strong>${escape(fav)} ${pct(chance)}</strong> · by ${Math.abs(g.margin).toFixed(1)} · ${line}</div>
    ${why ? `<div class="nba-why">Why: ${why}</div>` : ''}
    ${out ? `<div class="nba-out">Out: ${out}</div>` : ''}
  </li>`;
}

function days(games) {
  const byDay = Map.groupBy(games, g => dayOf.format(Date.parse(g.startsAt)));
  return [...byDay].map(([day, list], i) => `<details class="nba-day"${i === 0 ? ' open' : ''}>
    <summary>${escape(day)} · ${list.length} game${list.length === 1 ? '' : 's'}</summary>
    <ul class="nba-games">${list.map(game).join('')}</ul></details>`).join('');
}

export function renderNbaModel(model, { notice = '', loading = false } = {}) {
  const head = `<h2 id="nba-model-title">NBA game model</h2>`;
  if (!acceptNbaModel(model)) {
    return `<section class="panel model-panel nba-model" aria-labelledby="nba-model-title">${head}
      <p role="status">${escape(loading ? 'Loading NBA predictions.' : notice || 'NBA predictions are not available.')}</p></section>`;
  }
  const bt = model.backtest || {};
  const games = [...model.games].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return `<section class="panel model-panel nba-model" aria-labelledby="nba-model-title">${head}
    <p class="nba-kicker">Predicts every game from team rating, recent form, player quality, ESPN's injury report and rest.
      In testing on ${escape((bt.tested_games ?? 0).toLocaleString('en-US'))} past games it never saw, it picked the winner
      ${bt.model ? pct(bt.model.acc) : '—'} of the time; the betting line picked ${bt.market_on_line_games ? pct(bt.market_on_line_games.acc) : '—'}.
      It does not beat current betting lines, so use it as a guide, not a bet.</p>
    ${games.length ? days(games) : '<p role="status">No NBA games in the next 3 days.</p>'}
  </section>`;
}
