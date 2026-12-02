/** Odds primitives from the Verdict v226 model spec. American odds only. */

export const HARD_FLOOR = -250;
export const DOG_MAX = 250;
export const G_EDGE = 0.025;
export const MODEL_MIN_EDGE = 0.015;
export const MODEL_MIN_CONF = 70;
export const DAILY_CAP = 8;
export const LOCK_LEAD = 30;
export const PROPS_PAUSE_AT = Date.parse('2026-11-26T00:00:00Z');
export const PRICE_MIN = -5000;
export const PRICE_MAX = 10000;

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export function imp(a) {
  a = +a;
  if (!isFinite(a) || Math.abs(a) < 100) return null;
  return a > 0 ? 100 / (a + 100) : -a / (-a + 100);
}

export function dec(a) {
  a = +a;
  if (!isFinite(a) || Math.abs(a) < 100) return NaN;
  return a > 0 ? 1 + a / 100 : 1 + 100 / (-a);
}

export function profitOn(a, stake) {
  return a > 0 ? stake * a / 100 : stake * 100 / (-a);
}

export function units(res, a) {
  if (res === 'win') return a > 0 ? a / 100 : 100 / (-a);
  if (res === 'loss') return -1;
  return 0;
}

export function noVig(prices) {
  const q = prices.map(imp);
  if (q.some(x => x == null)) return null;
  const s = q.reduce((a, b) => a + b, 0);
  if (!(s > 0)) return null;
  return q.map(x => x / s);
}

export function probToAm(p) {
  if (p == null || p <= 0 || p >= 1) return null;
  return p >= 0.5 ? -100 * p / (1 - p) : 100 * (1 - p) / p;
}

export const logit = p => Math.log(p / (1 - p));
export const inv = z => 1 / (1 + Math.exp(-z));

export function Phi(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export function PhiInv(p) {
  let lo = -8;
  let hi = 8;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (Phi(m) < p) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}

export const pairOk = (a, b) => {
  const x = imp(a);
  const y = imp(b);
  return x != null && y != null && x + y > 0.98 && x + y < 1.15;
};

export const propsPairOk = (a, b) => {
  const x = imp(a);
  const y = imp(b);
  return x != null && y != null && x + y >= 0.97 && x + y <= 1.25;
};

export function priceOk(a) {
  a = +a;
  return isFinite(a) && Math.abs(a) >= 100 && a >= PRICE_MIN && a <= PRICE_MAX;
}

export function playable(prob, margin) {
  const q = prob - (margin || 0);
  if (!(q > 0 && q < 1)) return null;
  let am = q >= 0.5 ? -Math.round(100 * q / (1 - q)) : Math.round(100 * (1 - q) / q);
  if (am > -100 && am < 100) am = am < 0 ? -100 : 100;
  if (am < HARD_FLOOR) am = HARD_FLOOR;
  return am;
}

export function sigmoid(z) {
  if (z > 35) return 1;
  if (z < -35) return 0;
  return inv(z);
}

const pacific = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function pacificDayKey(ms) {
  const t = new Date(ms);
  if (!Number.isFinite(t.valueOf())) return '';
  return pacific.format(t);
}

export function pacificCompact(ms) {
  return pacificDayKey(ms).replaceAll('-', '');
}

export function priceBand(price) {
  const p = +price;
  if (p <= -200) return 'b0';
  if (p <= -130) return 'b1';
  if (p <= 129) return 'b2';
  if (p <= 199) return 'b3';
  return 'b4';
}

export function isPredictionBook(id) {
  const key = String(id || '').toLowerCase();
  return /polymarket|kalshi|novig|prophet|crypto\.com|cryptocom|predictit/.test(key);
}

export function sharpWeight(book) {
  return /pinnacle|circa|lowvig|betfair/i.test(String(book || '')) ? 2 : 1;
}

export function isPinnacle(book) {
  return /pinnacle/i.test(String(book || ''));
}
