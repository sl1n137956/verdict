const ODDSLINK = 'https://oddslink.app/docs/api-reference/operations/publicboard/';
const VENUES = [
  { name: 'Kalshi', pattern: /\bkalshi\b/g, hosts: ['kalshi.com'], url: 'https://kalshi.com/markets' },
  { name: 'Polymarket US', pattern: /\bpoly\s*market\s+(?:us|u s|usa)\b/g, hosts: ['polymarket.us'], url: 'https://polymarket.us/' },
  { name: 'Polymarket', pattern: /\bpoly\s*market\b(?!\s+(?:us|u s|usa)\b)/g, hosts: ['polymarket.com'], url: 'https://polymarket.com/sports' },
];
const GAME_MARKETS = new Set(['moneyline', 'spread', 'total']);
const GROUP_WORDS = new Set(['city', 'united', 'town', 'club', 'state', 'county', 'athletic', 'academy', 'women', 'national', 'rovers']);
const BROWSE_WORDS = new Set(`show tell give me what which are is s on at can i see list the a for with and or any all need want
compare current open in play live pregame today tonight tomorrow this evening day prices price ask asks odds
prediction predictions market markets exchange exchanges event contracts contract sports sport matchups games
kalshi polymarket poly market us u s usa nba nfl mlb nhl ncaaf wnba mma ufc tennis soccer basketball baseball hockey football
premier league epl mls la liga moneyline moneylines spread spreads total totals favorite favorites latest right now`.split(/\s+/));
const MONTH_DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const CENTS = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function text(value) {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[−–—]/g, '-').toLowerCase();
}
function words(value) {
  return text(value).replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function includes(query, term) {
  return Boolean(term) && ` ${query} `.includes(` ${term} `);
}
export function predictionSourcesInQuestion(question) {
  const query = words(question);
  return VENUES.filter(({ pattern }) => [...query.matchAll(pattern)].some(({ index }) =>
    !/\b(?:not|without|excluding|skip|except|instead of)(?: on| from| at)?\s*$/.test(query.slice(0, index)),
  )).map(({ name }) => name);
}

export function isPredictionQuestion(question) {
  const query = words(question);
  return VENUES.some(({ pattern }) => [...query.matchAll(pattern)].length)
    || /\b(?:predictions? markets?|betting exchanges?|exchange (?:odds|prices|markets|contracts)|event contracts?|(?:contract|share) (?:prices|asks))\b/.test(query);
}

function sameTeam(left, right) {
  const a = words(left);
  const b = words(right);
  if (!a || !b) return false;
  if (a.replaceAll(' ', '') === b.replaceAll(' ', '')) return true;
  const terms = [a, b].sort((first, second) => first.length - second.length);
  return !terms[0].includes(' ') && terms[0].length >= 4 && !GROUP_WORDS.has(terms[0]) && terms[1].endsWith(` ${terms[0]}`);
}

function teamMention(query, name) {
  const team = words(name);
  const nickname = team.split(' ').at(-1);
  const distinctive = nickname?.length >= 4 && !GROUP_WORDS.has(nickname);
  return includes(query, team) || (distinctive && includes(query, nickname));
}

function requestedDay(query, now) {
  const offset = /\btomorrow\b/.test(query) ? 1 : 0;
  if (!offset && !/\b(?:today|tonight|this evening)\b/.test(query)) return null;
  const fields = Object.fromEntries(DAY_FORMAT.formatToParts(now).map(({ type, value }) => [type, Number(value)]));
  return new Date(Date.UTC(fields.year, fields.month - 1, fields.day + offset)).toISOString().slice(0, 10);
}

function dayOf(timestamp) {
  const fields = Object.fromEntries(DAY_FORMAT.formatToParts(timestamp).map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function getMarketRequest(value) {
  const raw = text(value);
  const query = words(raw);
  const side = /\b(?:over|above|more than)\b/.test(query) && !/\b(?:under|below|less than)\b/.test(query) ? 'over'
    : /\b(?:under|below|less than)\b/.test(query) && !/\b(?:over|above|more than)\b/.test(query) ? 'under' : null;
  const total = raw.match(/\b(?:over|under|above|below|more than|less than|totals?(?: of)?|o\s*\/\s*u)\s+(\d+(?:\.\d+)?)(?!\d|\.\d)/);
  if (total || /\b(?:total|totals|over under|combined points|combined goals|combined runs|over [0-9]|under [0-9])\b/.test(query)
    || /\b(?:the over|the under)\b/.test(query)) return { type: 'total', side, line: total ? Number(total[1]) : null };
  const signed = raw.match(/(?<![\w.])([+-])\s*(\d{1,2}(?:\.\d+)?)(?!\d|[.,]\d|\s*%)/);
  const spoken = raw.match(/\b(plus|minus|getting|laying|giving)\s+(\d{1,2}(?:\.\d+)?)(?!\d|[.,]\d|\s*%)/);
  const spread = raw.match(/\b(?:spread|handicap|run line|puck line)(?:\s+of)?\s+(\d{1,2}(?:\.\d+)?)(?!\d|[.,]\d|\s*%)/);
  if (signed || spoken || spread || /\b(?:spread|spreads|covers?|covering|handicap|puck line|run line)\b/.test(query)) {
    const sign = signed?.[1] ?? (spoken ? ['minus', 'laying', 'giving'].includes(spoken[1]) ? '-' : '+' : '');
    const number = signed?.[2] ?? spoken?.[2] ?? spread?.[1];
    return { type: 'spread', sign, line: number === undefined ? null : Number(sign + number) };
  }
  return { type: 'moneyline', draw: /\b(?:to draw|to tie|the draw|the tie|draw price|tie price)\b/.test(query) };
}

function exactRequestedTeam(query, matched) {
  if (matched.length <= 1) return matched[0];
  const singledOut = matched.filter((name) => {
    const key = words(name);
    const tail = key.split(' ').at(-1);
    return [key, ...(!GROUP_WORDS.has(tail) && tail.length >= 4 ? [tail] : [])].some((alias) =>
      ['on ', 'on the ', 'buy ', 'buy the '].some(prefix => includes(query, prefix + alias))
      || [' to win', ' to beat', ' to cover', ' to take it'].some(suffix => includes(query, alias + suffix)));
  });
  return singledOut.length === 1 ? singledOut[0] : null;
}

function totalSide(label) {
  return words(label).match(/\b(over|under)\b/)?.[1] ?? null;
}
function quoteTeamName(label) {
  return text(label).replace(/\s+\(?[+-]\s*\d+(?:\.\d+)?\)?\s*$/, '').trim();
}
function lineFrom(label, type) {
  const raw = text(label);
  const match = type === 'spread'
    ? raw.match(/(?<![\w.])([+-]\s*\d{1,2}(?:\.\d+)?)(?!\d|[.,]\d)/)
    : raw.match(/(?:^|\b(?:over|under|o\s*\/\s*u|total(?: points| goals| runs)?)\s*)(\d+(?:\.\d+)?)(?!\d|[.,]\d)/);
  return match ? Number(match[1].replaceAll(' ', '')) : null;
}
function yesOutcome(label) {
  return words(label) === 'yes';
}
function propositionForTeam(label, team) {
  const phrase = words(label);
  return teamMention(phrase, team) && /\b(?:win|wins|winner|cover|covers|spread|margin|by)\b/.test(phrase);
}

function findOutcomes(row, wanted, team) {
  const outcomes = row.outcomes.filter((entry) => typeof entry?.label === 'string' && entry.label.trim()
    && Number.isFinite(entry.ask) && entry.ask >= 0 && entry.ask <= 1);
  return outcomes.filter((outcome) => {
    const label = words(outcome.label);
    if (wanted.type === 'total') {
      const outcomeSide = totalSide(outcome.label) ?? (yesOutcome(label) ? totalSide(row.label) : null);
      const line = outcome.line ?? lineFrom(outcome.label, 'total') ?? row.line ?? lineFrom(row.label, 'total');
      return (!wanted.side || wanted.side === outcomeSide) && (wanted.line === null || wanted.line === line);
    }
    if (wanted.draw) return label === 'draw' || label === 'tie';
    const selectionMatches = !team || sameTeam(quoteTeamName(outcome.label), team)
      || (yesOutcome(label) && propositionForTeam(row.label, team));
    if (!selectionMatches) return false;
    if (wanted.type === 'moneyline' || wanted.line === null) return true;
    const line = outcome.line ?? lineFrom(outcome.label, 'spread') ?? (yesOutcome(label) ? lineFrom(row.label, 'spread') : null);
    return Number.isFinite(line) && (wanted.sign ? line === wanted.line : Math.abs(line) === wanted.line);
  });
}

function venueUrl(row, venue) {
  try {
    const url = new URL(row.url);
    const cleanHost = url.hostname.replace(/^www\./, '');
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && venue.hosts.includes(cleanHost)) return url.href;
  } catch {
    return row.provider === 'OddsLink' ? null : venue.url;
  }
  return row.provider === 'OddsLink' ? null : venue.url;
}

function quoteTimestamp(value) {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

function asPoint({ row, venue, outcomes, start }, now) {
  const approx = row.provider === 'OddsLink';
  const namedMatchup = row.teams.every(team => teamMention(words(row.label), team));
  const title = !namedMatchup && row.teams.length > 1 ? `${row.teams.join(' vs ')} · ${row.label}` : row.label;
  const description = `${venue.name}${approx ? ' via OddsLink' : ''} · ${title}${Number.isFinite(start) ? ` · ${MONTH_DAY.format(start)} ET` : ''}`;
  const asks = outcomes.map(({ label, ask }) => `${label} ${approx ? 'about ' : ''}${CENTS.format(ask * 100)}¢`).join(', ');
  const quoteTimes = outcomes.map(({ quotedAt }) => quoteTimestamp(quotedAt)).filter(Number.isFinite);
  const observed = quoteTimes.length ? Math.min(...quoteTimes) : quoteTimestamp(row.fetchedAt);
  const aged = Number.isFinite(observed) && now - observed > 15 * 60_000;
  const time = Number.isFinite(observed)
    ? ` · ${quoteTimes.length ? 'Quote' : 'Snapshot'} ${MONTH_DAY.format(observed)} ET${aged ? ' (older snapshot)' : ''}`
    : '';
  return `${description}. ${approx ? 'Estimated price' : 'Ask'} per $1 contract: ${asks}.${time}`;
}

export function predictionAnswer(question, { markets = [], interpretation, now = Date.now(), only = false } = {}) {
  const normalized = interpretation?.question || question;
  const query = words(normalized);
  if (interpretation?.ambiguity?.length
    || /\b(?:parlays?|sgp|teasers?|props?|player (?:points|rebounds|assists)|injur(?:y|ies)|weather|final score|live scores?|standings|roster|cash out)\b/.test(query)) return null;
  const requestedVenues = predictionSourcesInQuestion(question);
  const explicit = isPredictionQuestion(question);
  if (!explicit && /\b(?:forecast(?:s|ed)?|projection(?:s)?|predict(?:ion|s)?|projected score)\b/.test(query)) return null;
  if (explicit && !requestedVenues.length && VENUES.some(({ pattern }) => [...words(question).matchAll(pattern)].length)) return null;
  const sportKeys = interpretation?.sports ?? [];
  const entities = interpretation?.teams ?? [];
  const browse = (only || explicit) && !entities.length && query.split(' ').every(word => BROWSE_WORDS.has(word));
  const namedPair = /\b(?:vs|versus|against|between)\b/.test(query);
  const market = getMarketRequest(normalized);
  const day = requestedDay(query, now);
  const inPlay = /\b(?:in play|live)\b/.test(query);
  const pregame = /\bpregame\b/.test(query);
  const seen = new Set();
  const matches = [];

  for (const row of markets) {
    if (!row?.id || !row.sport || typeof row.label !== 'string' || !row.label.trim()
      || row.type !== market.type || !GAME_MARKETS.has(row.type) || !Array.isArray(row.teams) || !Array.isArray(row.outcomes)) continue;
    const venue = VENUES.find(({ name }) => words(name) === words(row.source));
    if (!venue || (requestedVenues.length && !requestedVenues.includes(venue.name))
      || (sportKeys.length && !sportKeys.includes(row.sport))) continue;
    const start = quoteTimestamp(row.startsAt);
    if ((day && (!Number.isFinite(start) || dayOf(start) !== day)) || (inPlay && row.inPlay !== true)
      || (pregame && (!Number.isFinite(start) || start <= now || row.inPlay))) continue;

    const matched = row.teams.filter(name => entities.length
      ? entities.some(({ name: requested, sport }) => (!sport || sport === row.sport) && sameTeam(name, requested))
      : teamMention(query, name));
    if ((!matched.length && !browse) || (namedPair && matched.length < 2)
      || (entities.length && !entities.every(({ name, sport }) => (!sport || sport === row.sport) && matched.some(matching => sameTeam(matching, name))))) continue;
    const team = market.type === 'total' ? null : exactRequestedTeam(query, matched);
    const outcomes = findOutcomes(row, market, team);
    if (!outcomes.length) continue;
    const id = `${venue.name}|${row.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    matches.push({ row, venue, outcomes, start });
  }

  if (!matches.length) return null;
  matches.sort((left, right) => Number(left.row.provider === 'OddsLink') - Number(right.row.provider === 'OddsLink')
    || (Number.isFinite(left.start) ? Math.abs(left.start - now) : Infinity) - (Number.isFinite(right.start) ? Math.abs(right.start - now) : Infinity));
  const firstByVenue = [...new Set(matches.map(({ venue }) => venue.name))].map(name => matches.find(({ venue }) => venue.name === name));
  const selected = [...firstByVenue, ...matches.filter(entry => !firstByVenue.includes(entry))].slice(0, 6);
  const sources = new Map();
  for (const { row, venue } of selected) {
    const link = venueUrl(row, venue);
    if (link) sources.set(link, { label: venue.name, url: link });
    if (row.provider === 'OddsLink') sources.set(ODDSLINK, { label: 'OddsLink exchange data', url: ODDSLINK });
  }
  const approximate = selected.some(({ row }) => row.provider === 'OddsLink');
  const direct = selected.some(({ row }) => row.provider !== 'OddsLink');
  const summary = approximate && direct
    ? 'These are contract buy prices in cents per $1 share before fees. OddsLink prices are approximate conversions of its published exchange odds.'
    : approximate ? 'These are approximate contract buy prices in cents per $1 share. They’re converted from OddsLink’s published exchange odds.'
      : 'These are quoted asks in cents per $1 contract before fees. The exchange sets the available price and settlement terms.';
  return {
    title: 'Prediction market prices',
    summary,
    points: selected.map(entry => asPoint(entry, now)),
    related: [],
    sources: [...sources.values()],
    snapshotAt: null,
  };
}
