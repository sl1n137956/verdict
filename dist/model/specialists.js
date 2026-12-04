/** Elo history, specialist models (logit / LightGBM / XGBoost / normal), and the coordinator. */

import { dec, pairOk, sigmoid, Phi, HARD_FLOOR, DOG_MAX, pacificDayKey } from './odds.js';
import { DAILY_CAP } from './odds.js';

export const ELO = { nba: [20, 100], ncaab: [20, 100], nfl: [20, 55], nhl: [8, 35], mlb: [4, 24] };

const ALIAS = {
  nba: {
    hawks: 'ATL', celtics: 'BOS', nets: 'BKN', hornets: 'CHA', bulls: 'CHI', cavaliers: 'CLE', cavs: 'CLE',
    mavericks: 'DAL', mavs: 'DAL', nuggets: 'DEN', pistons: 'DET', warriors: 'GS', 'golden state': 'GS',
    rockets: 'HOU', pacers: 'IND', clippers: 'LAC', lakers: 'LAL', grizzlies: 'MEM', heat: 'MIA', bucks: 'MIL',
    timberwolves: 'MIN', wolves: 'MIN', pelicans: 'NO', knicks: 'NY', 'new york': 'NY', thunder: 'OKC',
    magic: 'ORL', sixers: 'PHI', '76ers': 'PHI', suns: 'PHX', 'trail blazers': 'POR', blazers: 'POR',
    kings: 'SAC', spurs: 'SA', raptors: 'TOR', jazz: 'UTAH', wizards: 'WSH',
  },
  nfl: {
    cardinals: 'ARI', falcons: 'ATL', ravens: 'BAL', bills: 'BUF', panthers: 'CAR', bears: 'CHI', bengals: 'CIN',
    browns: 'CLE', cowboys: 'DAL', broncos: 'DEN', lions: 'DET', packers: 'GB', texans: 'HOU', colts: 'IND',
    jaguars: 'JAX', chiefs: 'KC', chargers: 'LAC', rams: 'LAR', raiders: 'LV', dolphins: 'MIA', vikings: 'MIN',
    patriots: 'NE', saints: 'NO', giants: 'NYG', jets: 'NYJ', eagles: 'PHI', steelers: 'PIT', seahawks: 'SEA',
    '49ers': 'SF', niners: 'SF', buccaneers: 'TB', bucs: 'TB', titans: 'TEN', commanders: 'WSH',
  },
  nhl: {
    ducks: 'ANA', bruins: 'BOS', sabres: 'BUF', flames: 'CGY', hurricanes: 'CAR', canes: 'CAR', blackhawks: 'CHI',
    avalanche: 'COL', 'blue jackets': 'CBJ', stars: 'DAL', redwings: 'DET', 'red wings': 'DET', oilers: 'EDM',
    panthers: 'FLA', kings: 'LA', wild: 'MIN', canadiens: 'MTL', habs: 'MTL', predators: 'NSH', preds: 'NSH',
    devils: 'NJ', islanders: 'NYI', rangers: 'NYR', senators: 'OTT', sens: 'OTT', flyers: 'PHI', penguins: 'PIT',
    pens: 'PIT', sharks: 'SJ', kraken: 'SEA', blues: 'STL', lightning: 'TB', bolts: 'TB', 'maple leafs': 'TOR',
    leafs: 'TOR', canucks: 'VAN', 'golden knights': 'VGK', knights: 'VGK', capitals: 'WSH', caps: 'WSH', jets: 'WPG',
  },
};

/** Current Elo for two teams already in the history table. Missing teams are omitted rather than shown as a default rating. */
export function matchupStrength(st, sport, game) {
  if (!st?.R || !game?.home || !game?.away) return null;
  const home = teamAbbr(sport, game.home);
  const away = teamAbbr(sport, game.away);
  if (!home || !away || st.R[home] == null || st.R[away] == null) return null;
  const homeElo = eloPre(st, home, st.ls?.[home]);
  const awayElo = eloPre(st, away, st.ls?.[away]);
  if (!Number.isFinite(homeElo) || !Number.isFinite(awayElo)) return null;
  const neutral = Boolean(game.neutral);
  const homeCourt = neutral ? 0 : Number(st.H);
  return {
    home, away, homeElo, awayElo, neutral,
    homeCourt: Number.isFinite(homeCourt) ? homeCourt : 0,
  };
}

export function teamAbbr(sport, team) {
  if (!team) return '';
  const raw = String(team.abbr || team.shortName || team.code || '').toUpperCase();
  if (/^[A-Z]{2,4}$/.test(raw) && raw !== team.name) {
    const known = new Set(Object.values(ALIAS[sport] || {}));
    if (!known.size || known.has(raw)) return raw;
  }
  const name = String(team.name || '').toLowerCase();
  const table = ALIAS[sport] || {};
  const keys = Object.keys(table).sort((a, b) => b.length - a.length);
  for (const key of keys) if (name.includes(key)) return table[key];
  return /^[A-Z]{2,4}$/.test(raw) ? raw : '';
}

function etDayNumber(unixSec) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(unixSec * 1000));
  const [y, m, d] = parts.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

export function emptyState(sport) {
  const [K, H] = ELO[sport] || [20, 100];
  return { K, H, R: {}, ls: {}, tm: {} };
}

export function eloPre(st, t, season) {
  let r = st.R[t] ?? 1500;
  if (st.ls[t] != null && st.ls[t] !== season) r = 1500 + (r - 1500) * 2 / 3;
  return r;
}

export function addGame(st, g) {
  const rh = eloPre(st, g.h, g.season);
  const ra = eloPre(st, g.a, g.season);
  st.ls[g.h] = st.ls[g.a] = g.season;
  const h = g.neutral ? 0 : st.H;
  const m = g.hs - g.as;
  const pe = 1 / (1 + 10 ** (-(rh + h - ra) / 400));
  const res = m > 0 ? 1 : m < 0 ? 0 : 0.5;
  const mult = Math.log(Math.abs(m) + 1) * 2.2 / ((Math.abs(rh + h - ra) * 0.001) + 2.2);
  const d = st.K * mult * (res - pe);
  st.R[g.h] = rh + d;
  st.R[g.a] = ra - d;
  const push = (t, home) => {
    (st.tm[t] ||= []).push({ d: g.day, s: g.season, h: home, pf: home ? g.hs : g.as, pa: home ? g.as : g.hs });
  };
  push(g.h, 1);
  push(g.a, 0);
}

function mean(rows, fn) {
  if (!rows.length) return NaN;
  return rows.reduce((sum, row) => sum + fn(row), 0) / rows.length;
}

function sampleSd(values) {
  if (values.length < 2) return NaN;
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - m) ** 2, 0) / (values.length - 1));
}

export function teamView(st, t, day, season, isHome) {
  const rows = (st.tm[t] || []).filter(row => row.d < day);
  const out = {};
  for (const n of [3, 5, 10, 20]) {
    const slice = rows.slice(-n);
    const minG = Math.max(2, Math.floor(n / 2));
    if (slice.length < minG) out[`mg${n}`] = out[`pf${n}`] = out[`pa${n}`] = NaN;
    else {
      out[`mg${n}`] = mean(slice, row => row.pf - row.pa);
      out[`pf${n}`] = mean(slice, row => row.pf);
      out[`pa${n}`] = mean(slice, row => row.pa);
    }
  }
  const seasonRows = rows.filter(row => row.s === season);
  out.gp = seasonRows.length;
  if (seasonRows.length >= 2) {
    const margins = seasonRows.map(row => row.pf - row.pa);
    out.mgS = mean(seasonRows, row => row.pf - row.pa);
    out.pfS = mean(seasonRows, row => row.pf);
    out.paS = mean(seasonRows, row => row.pa);
    out.winS = mean(seasonRows, row => (row.pf > row.pa ? 1 : row.pf < row.pa ? 0 : 0.5));
    out.sdS = sampleSd(margins);
  } else out.mgS = out.pfS = out.paS = out.winS = out.sdS = NaN;
  const last = rows.at(-1);
  out.rest = last ? Math.min(10, day - last.d) : NaN;
  const role = seasonRows.filter(row => row.h === (isHome ? 1 : 0));
  out.mgHA = role.length ? mean(role, row => row.pf - row.pa) : NaN;
  return out;
}

export function preFeatures(st, g) {
  const H = teamView(st, g.h, g.day, g.season, true);
  const A = teamView(st, g.a, g.day, g.season, false);
  const rh = eloPre(st, g.h, g.season);
  const ra = eloPre(st, g.a, g.season);
  const eloD = rh - ra + (g.neutral ? 0 : st.H);
  const feat = {
    elo_d: eloD,
    elo_p: 1 / (1 + 10 ** (-eloD / 400)),
    neutral: g.neutral ? 1 : 0,
    b2b_h: H.rest === 1 ? 1 : 0,
    b2b_a: A.rest === 1 ? 1 : 0,
    form_h: H.mg5 - H.mgS,
    form_a: A.mg5 - A.mgS,
    h_sdS: H.sdS, a_sdS: A.sdS, h_gp: H.gp, a_gp: A.gp,
    exp_tot: (H.pfS + A.paS) / 2 + (A.pfS + H.paS) / 2,
    exp_tot10: (H.pf10 + A.pa10) / 2 + (A.pf10 + H.pa10) / 2,
  };
  for (const key of ['mg3', 'mg5', 'mg10', 'mg20', 'mgS', 'winS', 'pfS', 'paS', 'rest', 'mgHA']) {
    feat[`d_${key}`] = H[key] - A[key];
  }
  for (const n of [5, 10, 20]) {
    feat[`h_pf${n}`] = H[`pf${n}`];
    feat[`h_pa${n}`] = H[`pa${n}`];
    feat[`a_pf${n}`] = A[`pf${n}`];
    feat[`a_pa${n}`] = A[`pa${n}`];
  }
  feat.h_pfS = H.pfS; feat.h_paS = H.paS; feat.a_pfS = A.pfS; feat.a_paS = A.paS;
  feat.d_rest = H.rest - A.rest;
  return feat;
}

function historyGames(hist) {
  return hist.g.map(row => ({
    id: row[0], t: row[1], season: row[2], h: row[8] || row[3], a: row[9] || row[4],
    hs: row[5], as: row[6], neutral: row[7] ? 1 : 0, day: etDayNumber(row[1]),
  })).sort((a, b) => a.t - b.t);
}

export function seedHistory(sport, hist) {
  const st = emptyState(sport);
  if (!hist?.g) return st;
  for (const g of historyGames(hist)) addGame(st, g);
  st.through = hist.through;
  return st;
}

/** Same seeding as seedHistory, but yields so a large file cannot freeze typing or scrolling. */
export async function seedHistoryAsync(sport, hist, pause = async () => {}) {
  const st = emptyState(sport);
  if (!hist?.g) return st;
  const games = historyGames(hist);
  for (let i = 0; i < games.length; i++) {
    addGame(st, games[i]);
    if ((i + 1) % 250 === 0) await pause();
  }
  st.through = hist.through;
  return st;
}

function lgbmLeaf(tree, x) {
  let i = 0;
  for (let guard = 0; guard < 80; guard++) {
    const node = tree[i];
    if (!node) return 0;
    if (node.v != null && node.f == null) return node.v;
    const v = x[node.f];
    const missing = v == null || Number.isNaN(v);
    let left;
    if (missing && node.mt === 'NaN') left = node.dl === 1 || node.dl === true;
    else if ((missing || v === 0) && node.mt === 'Zero') left = node.dl === 1 || node.dl === true;
    else left = (missing ? NaN : v) <= node.t;
    i = left ? node.l : node.r;
  }
  return 0;
}

function xgbLeaf(tree, x) {
  let i = 0;
  for (let guard = 0; guard < 80; guard++) {
    const node = tree[i];
    if (!node) return 0;
    if (node.v != null && node.f == null) return node.v;
    const v = x[node.f];
    if (v == null || Number.isNaN(v)) i = node.m;
    else i = Math.fround(v) < Math.fround(node.t) ? node.y : node.n;
  }
  return 0;
}

function standardized(comp, feat) {
  return comp.cols.map((name, i) => {
    let x = feat[name];
    if (x == null || Number.isNaN(x)) x = comp.med?.[i];
    return x;
  });
}

export function componentProb(comp, feat, line) {
  if (comp.type === 'logit') {
    let z = comp.b || 0;
    comp.cols.forEach((name, i) => {
      let x = feat[name];
      if (x == null || Number.isNaN(x)) x = comp.med[i];
      const scale = comp.scale[i] || 1;
      z += comp.coef[i] * ((x - comp.mean[i]) / scale);
    });
    return sigmoid(z);
  }
  if (comp.type === 'norm_dist') {
    let mu = comp.b || 0;
    comp.cols.forEach((name, i) => {
      let x = feat[name];
      if (x == null || Number.isNaN(x)) x = comp.med[i];
      const scale = comp.scale[i] || 1;
      mu += comp.coef[i] * ((x - comp.mean[i]) / scale);
    });
    const sigma = comp.sigma || 1;
    return 1 - Phi((line - mu) / sigma);
  }
  const x = standardized(comp, feat);
  if (comp.type === 'lgbm') {
    const z = (comp.trees || []).reduce((sum, tree) => sum + lgbmLeaf(tree, x), 0);
    return sigmoid(z);
  }
  if (comp.type === 'xgb') {
    const z = (comp.base || 0) + (comp.trees || []).reduce((sum, tree) => sum + xgbLeaf(tree, x), 0);
    return sigmoid(z);
  }
  return null;
}

export function modelProb(model, feat, line) {
  const probs = (model.comps || []).map(comp => componentProb(comp, feat, line)).filter(p => p != null && Number.isFinite(p));
  if (!probs.length) return null;
  return probs.reduce((a, b) => a + b, 0) / probs.length;
}

export function marketFeatures(model, base, { line, nv }) {
  const feat = { ...base, m_line: line, m_nv: model.assumed_110 ? 0.5 : nv };
  if (model.market === 'total') {
    feat.m_gap = feat.exp_tot - line;
    feat.m_gap10 = feat.exp_tot10 - line;
  } else if (model.market === 'spread') {
    feat.m_gap = feat.d_mgS + line;
    feat.m_gap10 = feat.d_mg10 + line;
  }
  for (const [key, value] of Object.entries(model.const_cols || {})) feat[key] = value;
  return feat;
}

const TIER_ORDER = ['Super Picky', 'Picky', 'Standard'];

export function v213EvalGameSpecialist(model, feat, pa, pb, line, { suspended = false } = {}) {
  if (!pairOk(pa, pb)) return null;
  if (model.market === 'spread' && Math.abs(line) > 45) return null;
  if (model.market === 'total' && !(line > 0)) return null;
  const p = modelProb(model, feat, line);
  if (p == null) return null;
  const ea = p * dec(pa) - 1;
  const eb = (1 - p) * dec(pb) - 1;
  const pickA = ea >= eb;
  const e = pickA ? ea : eb;
  const price = pickA ? pa : pb;
  const side = pickA ? (model.market === 'total' ? 'over' : 'home') : (model.market === 'total' ? 'under' : 'away');
  let tier = null;
  for (const name of TIER_ORDER) if (e >= (model.thr?.[name] ?? Infinity)) { tier = name; break; }
  let bet = Boolean(tier) && price >= HARD_FLOOR;
  if (model.market === 'ml' && price > DOG_MAX) bet = false;
  if (suspended) bet = false;
  return { id: model.id, market: model.market, p, e, ea, eb, side, price, tier, bet, line };
}

export function v213CoordinateGame(specs) {
  const ml = specs.ml;
  const spread = specs.spread;
  const total = specs.total;
  let agreeBoost = false;
  let blocked = false;
  if (ml?.bet && spread?.bet) {
    if (ml.side === spread.side) agreeBoost = true;
    const spreadFav = spread.price < 0;
    const mlDog = ml.price > 0;
    if (spreadFav && mlDog) blocked = true;
  }
  if (blocked) {
    if (ml) ml.bet = false;
    if (spread) spread.bet = false;
  }
  const bets = [ml, spread, total].filter(row => row?.bet && row.price >= HARD_FLOOR && !(row.market === 'ml' && row.price > DOG_MAX));
  bets.sort((a, b) => (b.e + (agreeBoost && (b === ml || b === spread) ? 0.005 : 0)) - (a.e + (agreeBoost && (a === ml || a === spread) ? 0.005 : 0)));
  const pick = bets[0] || null;
  return { pick, agreeBoost, blocked, ml, spread, total };
}

/** Sharp picks keep their game. Coordinator and model picks share 8 slots a Pacific day. */
export function v214Merge(plays, coordByGame, now = Date.now()) {
  const next = plays.map(play => ({ ...play }));
  const sharpGames = new Set(next.filter(play => play.verdict === 'good' && play.ms === 'sharp').map(play => play.ev));
  const dayCount = new Map();
  for (const play of next) {
    if (play.verdict !== 'good') continue;
    const day = pacificDayKey(play.t || now);
    dayCount.set(day, (dayCount.get(day) || 0) + 1);
  }
  const pool = [];
  for (const play of next) {
    if (play.ms === 'model' && play.verdict === 'good' && !sharpGames.has(play.ev)) {
      pool.push({ kind: 'model', ev: play.ev, day: pacificDayKey(play.t || now), score: (play.modelEdge || 0) * 100 + (play.pureScore || 0) * 0.5, play });
    }
  }
  for (const [ev, coord] of coordByGame) {
    if (!coord?.pick || sharpGames.has(ev) || coord.suspended) continue;
    const host = next.find(play => play.ev === ev && play.mk === coord.pick.market && play.side === coord.pick.side && !play.started && play.base !== 'avoid' && !play.pulled && play.price >= HARD_FLOOR);
    if (!host) continue;
    pool.push({
      kind: 'coord', ev, day: pacificDayKey(host.t || now),
      score: coord.pick.e * 100 + (coord.agreeBoost ? 2 : 0),
      play: host, coord,
    });
  }
  const seen = new Set();
  const ranked = pool.sort((a, b) => b.score - a.score);
  const allow = new Set();
  for (const row of ranked) {
    if (seen.has(row.ev)) continue;
    const replacesPick = next.some(play => play.ev === row.ev && play.verdict === 'good');
    if (!replacesPick && (dayCount.get(row.day) || 0) >= DAILY_CAP) {
      row.play.verdict = 'watch';
      row.play.reason = 'Daily cap of 8 model game picks reached';
      continue;
    }
    seen.add(row.ev);
    allow.add(row.play.id + row.kind);
    dayCount.set(row.day, (dayCount.get(row.day) || 0) + (replacesPick ? 0 : 1));
    if (row.kind === 'coord') {
      row.play.verdict = 'good';
      row.play.ms = 'coord';
      row.play.sp = row.coord.pick.market;
      row.play.est = row.coord.pick.p;
      row.play.agreeBoost = row.coord.agreeBoost;
      row.play.reason = row.coord.agreeBoost ? 'Coordinator: moneyline and spread agree' : 'Coordinator pick';
      if (row.coord.blocked) row.play.verdict = 'watch';
    }
  }
  for (const play of next) {
    if (play.ms === 'model' && play.verdict === 'good' && !sharpGames.has(play.ev) && ![...allow].some(id => id.startsWith(play.id))) {
      const kept = ranked.find(row => row.kind === 'model' && row.play.id === play.id && allow.has(play.id + 'model'));
      if (!kept) {
        play.verdict = 'watch';
        play.reason = play.reason || 'Daily cap of 8 model game picks reached';
      }
    }
    if (coordByGame.get(play.ev)?.blocked && play.ms === 'model' && (play.mk === 'ml' || play.mk === 'spread')) {
      play.verdict = 'watch';
      play.reason = 'Coordinator blocked: Moneyline & Spread specialists contradict';
    }
  }
  const rank = new Map();
  const goods = next.filter(play => play.verdict === 'good').sort((a, b) => (b.est || 0) - (a.est || 0));
  goods.forEach((play, index) => rank.set(play.id, index + 1));
  return next.map(play => ({ ...play, rank: rank.get(play.id) || null }));
}

export { etDayNumber };
