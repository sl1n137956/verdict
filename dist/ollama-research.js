import { formatOdds, isPlayableOdds, MINIMUM_PLAY_ODDS } from './engine.js';

const ENDPOINT = '/api/research-ai';
const MAX_QUESTION = 300;
const MAX_CONTEXT = 6_000;
const MAX_REPLY = 1_600;
const MAX_HISTORY = 4;
const MAX_RESPONSE_BYTES = 12_000;
const TIMEOUT_MS = 35_000;
const encoder = new TextEncoder();
const LOOKUP_ONLY_SCOPE = 'AI reply scope | use deterministic lookup';
const MARKET_SCOPE = 'AI reply scope | sportsbook market';

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function redact(text) {
  return text
    .replace(/https?:\/\/[^\s<>]+/gi, '[link]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]')
    .replace(/(?:\+1[ -]?)?(?:\(\d{3}\)|\b\d{3})[ .-]\d{3}[ .-]\d{4}\b/g, '[phone]')
    .replace(/\bBearer\s+[\w.~-]{8,}|\b(?:sk-|gh[pousr]_|github_pat_|hf_)[a-z0-9_-]{12,}/gi, '[credential]')
    .replace(/\b(api[- ]?key|access token|password|secret)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]');
}

function safeLine(value, limit) {
  if (typeof value !== 'string') return '';
  return redact(value).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, limit).trimEnd();
}

function appendContext(lines, line) {
  if (!line) return;
  const candidate = [...lines, line].join('\n');
  if (encoder.encode(candidate).byteLength <= MAX_CONTEXT) lines.push(line);
}

function quotedSelection(entry = {}, booksById) {
  const { game, market, option, best } = entry;
  const book = best?.book ?? booksById.get(best?.bookId);
  const label = safeLine(option?.label, 100);
  const bookName = safeLine(book?.name, 60);
  if (!label || !bookName || !Number.isInteger(best?.odds) || Math.abs(best.odds) < 100) return '';
  const away = safeLine(game?.away?.name, 80);
  const home = safeLine(game?.home?.name, 80);
  const matchup = [away, home].filter(Boolean).join(' vs ');
  const league = safeLine(game?.league, 90);
  const phase = game?.inPlay ? 'in play' : [safeLine(game?.date, 15), safeLine(game?.time, 22)].filter(Boolean).join(' ');
  const marketName = safeLine(market?.label ?? market?.type, 70);
  const availability = isPlayableOdds(best.odds) ? 'Meets play odds floor' : 'Lookup-only price';
  return `Verified quote | ${[league, matchup, phase, marketName, label].filter(Boolean).join(' | ')} | ${formatOdds(best.odds)} at ${bookName} | ${availability}`;
}

function ticketLine(ticket) {
  if (!ticket || !Number.isInteger(ticket.odds) || Math.abs(ticket.odds) < 100) return '';
  const source = safeLine(ticket.book?.name, 60);
  const numbers = [];
  if (Number.isFinite(ticket.stake)) numbers.push(`${money(ticket.stake)} paper stake`);
  if (Number.isFinite(ticket.payout)) numbers.push(`${money(ticket.payout)} hypothetical return if all legs win`);
  if (Number.isFinite(ticket.profit)) numbers.push(`${money(ticket.profit)} hypothetical profit if all legs win`);
  return ['Verified practice parlay', source, `${formatOdds(ticket.odds)} theoretical combined odds`, ...numbers].filter(Boolean).join(' | ');
}

function money(value) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(value);
}

function coverageLine(games, books, scope) {
  const labels = [...new Set(asArray(scope).map((sport) => safeLine(sport, 25)).filter(Boolean))].slice(0, 12);
  const available = new Set(asArray(games).map((game) => game?.sport).filter(Boolean));
  const booksSeen = [...new Set(asArray(books).map((book) => safeLine(book?.name, 50)).filter(Boolean))].slice(0, 6);
  return [
    labels.length ? `Requested leagues | ${labels.join(', ')}` : '',
    available.size ? `Leagues with priced fixtures | ${[...available].slice(0, 12).map((sport) => safeLine(sport, 25)).filter(Boolean).join(', ')}` : '',
    booksSeen.length ? `Examples of sportsbooks on the loaded board | ${booksSeen.join(', ')}` : '',
  ].filter(Boolean);
}

function belowPlayFloor(value) {
  const prices = typeof value === 'string'
    ? value.normalize('NFKC').matchAll(/(?<![\w.,])[-−–]\s*(\d{1,3}(?:,\d{3})+|\d{3,})(?:\.0+)?(?!\d|[.,]\d|\s*[%¢])/g)
    : [];
  return [...prices].some(([, digits]) => !isPlayableOdds(-Number(digits.replaceAll(',', ''))));
}

export function canUseResearchAI(answer) {
  if (!answer) return false;
  const quotes = asArray(answer.related);
  const belowFloor = (odds) => Number.isInteger(odds) && odds < MINIMUM_PLAY_ODDS;
  if (quotes.some(entry => belowFloor(entry?.best?.odds)) || belowFloor(answer.ticket?.odds)) return false;
  // Pure quote math can discuss any supplied price. Keep shorter live offers in the
  // deterministic reply, including alternates that appear only in the written details.
  return !(quotes.length || answer.marketData || answer.ticket)
    || ![answer.summary, ...asArray(answer.points)].some(belowPlayFloor);
}

export function buildResearchAIContext({ answer, games = [], books = [], scope = [], snapshot, matchups = [] } = {}) {
  const lines = [];
  if (answer && !canUseResearchAI(answer)) appendContext(lines, LOOKUP_ONLY_SCOPE);
  if (answer?.ticket || asArray(answer?.related).length) appendContext(lines, MARKET_SCOPE);
  appendContext(lines, `Play odds floor | ${formatOdds(MINIMUM_PLAY_ODDS)} or better for recommended sportsbook plays and parlay legs. Quoted prices and payout math can use any supplied price.`);
  const headline = safeLine(answer?.title, 110);
  const summary = safeLine(answer?.summary, 650);
  if (headline) appendContext(lines, `Verified result | ${headline}`);
  if (summary) appendContext(lines, `Verified summary | ${summary}`);
  const snapshotTimestamp = safeLine(snapshot ?? answer?.snapshotAt, 45);
  if (snapshotTimestamp && Number.isFinite(Date.parse(snapshotTimestamp))) {
    appendContext(lines, `Odds snapshot | ${new Date(snapshotTimestamp).toISOString()}`);
  }
  const sourceLabels = [...new Set(asArray(answer?.sources).map((source) => safeLine(source?.label, 85)).filter(Boolean))];
  if (sourceLabels.length) appendContext(lines, `Verified answer sources | ${sourceLabels.slice(0, 5).join(', ')}`);
  appendContext(lines, ticketLine(answer?.ticket));
  const booksById = new Map(asArray(books).filter((book) => book?.id).map((book) => [book.id, book]));
  for (const entry of asArray(answer?.related).slice(0, 8)) appendContext(lines, quotedSelection(entry, booksById));
  for (const matchup of asArray(matchups).filter(item => item?.matched).slice(0, 4)) {
    for (const team of asArray(matchup.teams).slice(0, 2)) {
      const name = safeLine(team.name, 70);
      const record = safeLine(asArray(team.records).find(row => row.label === 'Overall')?.summary, 20);
      const recent = asArray(team.recent).slice(0, 5).flatMap(row => {
        const opponent = safeLine(row.opponent, 55);
        return opponent && Number.isFinite(row.scoreFor) && Number.isFinite(row.scoreAgainst)
          ? [`${row.result === 'W' ? 'Win' : row.result === 'L' ? 'Loss' : 'Draw'} vs ${opponent} ${row.scoreFor}–${row.scoreAgainst}`] : [];
      });
      if (name && (record || recent.length)) appendContext(lines, `ESPN team form | ${name}${record ? ' record ' + record : ''}${recent.length ? ' · ' + recent.join('; ') : ''}`);
    }
    for (const note of asArray(matchup.notes).slice(0, 6)) {
      const title = safeLine(note.title, 115);
      const team = safeLine(note.team, 65);
      if (title && ['injury', 'lineup', 'news'].includes(note.type)) {
        appendContext(lines, `ESPN ${note.type} | ${team ? team + ' · ' : ''}${title}`);
      }
    }
  }
  for (const point of asArray(answer?.points).slice(0, 8)) {
    const detail = safeLine(point, 340);
    if (detail) appendContext(lines, `Verified detail | ${detail}`);
  }
  for (const line of coverageLine(games, books, scope)) appendContext(lines, line);
  return lines.join('\n');
}

function prepareHistory(history) {
  const turns = asArray(history).slice(-MAX_HISTORY);
  const messages = [];
  for (const turn of turns) {
    if (!turn || typeof turn !== 'object') continue;
    if (turn.role === 'user' || turn.role === 'assistant') {
      const content = safeLine(turn.content, 220);
      if (content) messages.push({ role: turn.role, content });
      continue;
    }
    const previousQuestion = safeLine(turn.question, 200);
    if (previousQuestion) messages.push({ role: 'user', content: previousQuestion });
    const previousAnswer = [safeLine(turn.answer?.title, 95), safeLine(turn.answer?.summary, 220)].filter(Boolean).join('. ');
    if (previousAnswer) messages.push({ role: 'assistant', content: previousAnswer });
  }
  return messages.slice(-MAX_HISTORY);
}

function numbersIn(text) {
  // Ignore timestamps so incidental date and clock fields do not ground market claims.
  const values = text.replace(/\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z)?\b/g, '');
  const matches = values.matchAll(/([$€£]?)([+\-−]?)(\d+(?:,\d{3})*(?:\.\d+)?)(\s*(?:%|percent\b))?/gi);
  return new Set([...matches].map(([, currency, sign, amount, percent]) => {
    const exact = Number(amount.replace(/,/g, ''));
    return `${currency}${sign.replace('−', '-')}${exact}${percent ? '%' : ''}`;
  }));
}

function groundedNumbers(text, context, question) {
  const supplied = numbersIn(`${context}\n${question}`);
  return [...numbersIn(text)].every((number) => supplied.has(number));
}

export async function requestResearchAI({ question, context = '', history, signal, fetchImpl = globalThis.fetch } = {}) {
  const query = safeLine(question, MAX_QUESTION);
  if (!query || typeof fetchImpl !== 'function' || signal?.aborted) return null;
  const source = typeof context === 'string' && encoder.encode(context).byteLength <= MAX_CONTEXT ? redact(context) : '';
  const sourceLines = source.split('\n');
  if (sourceLines.includes(LOOKUP_ONLY_SCOPE)) return null;
  const liveMarket = sourceLines.includes(MARKET_SCOPE) || sourceLines.some(line => line.startsWith('Verified quote |'));
  const previous = prepareHistory(history);
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      body: JSON.stringify({ question: query, context: source, ...(previous.length ? { history: previous } : {}) }),
    });
    if (!response.ok || signal?.aborted || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) return null;
    const contentType = response.headers.get('content-type');
    if (contentType && !/^application\/json\b/i.test(contentType)) return null;
    const raw = await response.text();
    if (encoder.encode(raw).byteLength > MAX_RESPONSE_BYTES) return null;
    const data = JSON.parse(raw);
    const text = typeof data?.text === 'string' ? data.text.trim() : '';
    const model = typeof data?.model === 'string' ? data.model.trim() : '';
    if (!text || text.length > MAX_REPLY || !/^[\w][\w.:/-]{0,99}$/.test(model)
      || /<[!?/a-z][^>]*>|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/i.test(text)
      || (liveMarket && belowPlayFloor(text)) || !groundedNumbers(text, source, query) || signal?.aborted) return null;
    return { text, model };
  } catch {
    return null;
  }
}
