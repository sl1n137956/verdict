/** Quote age for a sportsbook price. A board fetch is never labeled as a book update. */

export const STALE_QUOTE_MS = 15 * 60 * 1000;
const CLOCK_SKEW_MS = 2 * 60 * 1000;

const SHORT_BOOKS = [
  [/draft\s*kings|^dk$/i, 'DK'],
  [/pinnacle|^pin$/i, 'Pin'],
  [/fan\s*duel|^fd$/i, 'FD'],
  [/bet\s*mgm|^mgm$/i, 'MGM'],
  [/caesars/i, 'CZR'],
  [/bet\s*365|^365$/i, '365'],
  [/espn\s*bet/i, 'ESPN'],
  [/fanatics/i, 'Fan'],
  [/hard\s*rock/i, 'HR'],
  [/bet\s*rivers/i, 'BR'],
  [/cloudbet/i, 'Cloud'],
  [/bet\s*online/i, 'BOL'],
  [/^bet105$/i, 'bet105'],
  [/^betopenly$/i, 'BetOpenly'],
];

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export function shortBook(name) {
  const text = String(name ?? '').trim();
  if (!text) return 'Book';
  for (const [pattern, label] of SHORT_BOOKS) {
    if (pattern.test(text)) return label;
  }
  const word = text.split(/\s+/)[0];
  return word.length <= 4 ? word : word.slice(0, 3).toUpperCase();
}

export function formatQuoteAge(ageMs) {
  if (!Number.isFinite(ageMs)) return null;
  const seconds = Math.max(0, Math.floor(ageMs / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function usableTime(value, now) {
  const time = Date.parse(value ?? '');
  if (!Number.isFinite(time)) return null;
  if (now - time < -CLOCK_SKEW_MS) return null;
  return time;
}

export function isStaleQuote(value, now = Date.now(), limit = STALE_QUOTE_MS) {
  const time = usableTime(value, now);
  if (time === null) return false;
  return now - time > limit;
}

/**
 * @param {{ bookName?: string, bookUpdatedAt?: string|null, boardFetchedAt?: string|null, now?: number }} quote
 * bookUpdatedAt is a real sportsbook timestamp. boardFetchedAt is only the snapshot time.
 */
export function quoteAgeBadge({ bookName, bookUpdatedAt = null, boardFetchedAt = null, now = Date.now() } = {}) {
  const bookTime = usableTime(bookUpdatedAt, now);
  const boardTime = usableTime(boardFetchedAt, now);
  const time = bookTime ?? boardTime;
  if (time === null) return null;
  const kind = bookTime !== null ? 'book' : 'board';
  const age = formatQuoteAge(now - time);
  if (!age) return null;
  const book = shortBook(bookName);
  const text = kind === 'book' ? `${book} · updated ${age}` : `${book} · board fetched ${age}`;
  const title = kind === 'book'
    ? 'Sportsbook update time'
    : 'Board fetch time, not a sportsbook update';
  return {
    kind,
    text,
    title,
    stale: now - time > STALE_QUOTE_MS,
    at: new Date(time).toISOString(),
  };
}

export function quoteAgeForGame(game, book, now = Date.now()) {
  const id = book?.id;
  const source = id ? game?.quoteSources?.[id] : null;
  const recorded = id ? game?.bookmakerUpdates?.[id] : null;
  const bookUpdatedAt = source === 'board' ? null : recorded || null;
  return quoteAgeBadge({
    bookName: book?.name || 'Book',
    bookUpdatedAt,
    boardFetchedAt: game?.fetchedAt || null,
    now,
  });
}

export function quoteAgeForBookName(game, bookName, books = [], now = Date.now()) {
  const label = String(bookName ?? '');
  const clean = label.replace(/\s+via\s+espn$/i, '').trim();
  const book = books.find((item) => item?.name === clean || item?.id === clean.toLowerCase().replace(/\s+/g, ''));
  if (/via\s+espn/i.test(label)) {
    return quoteAgeBadge({
      bookName: book?.name || clean || 'Book',
      bookUpdatedAt: null,
      boardFetchedAt: game?.fetchedAt || null,
      now,
    });
  }
  return quoteAgeForGame(game, book || { name: clean || 'Book' }, now);
}

export function quoteAgeHtml(badge) {
  if (!badge?.text) return '';
  return `<span class="quote-age${badge.stale ? ' is-stale' : ''}" title="${escapeHtml(badge.title)}">${escapeHtml(badge.text)}</span>`;
}
