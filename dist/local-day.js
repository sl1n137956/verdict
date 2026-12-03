/** Resolve "tonight" and "tomorrow" in the viewer's own time zone. */

export function viewerTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone) return zone;
  } catch {
    // The runtime could not name a zone.
  }
  return 'UTC';
}

const zoneFormats = new Map();
const dayLabelFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function zoneFormat(timeZone) {
  const zone = timeZone || 'UTC';
  if (zoneFormats.has(zone)) return zoneFormats.get(zone);
  let format;
  try {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    });
  } catch {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    });
  }
  if (zoneFormats.size >= 16) zoneFormats.delete(zoneFormats.keys().next().value);
  zoneFormats.set(zone, format);
  return format;
}

export function calendarDay(time, timeZone, offset = 0) {
  const format = zoneFormat(timeZone);
  const parts = Object.fromEntries(format.formatToParts(new Date(time)).map(({ type, value }) => [type, value]));
  const shifted = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + offset));
  return shifted.toISOString().slice(0, 10);
}

export function formatDayLabel(phrase, date) {
  const [year, month, day] = String(date).split('-').map(Number);
  const formatted = dayLabelFormat.format(new Date(Date.UTC(year, month - 1, day)));
  const title = phrase === 'tomorrow' ? 'Tomorrow' : phrase === 'tonight' ? 'Tonight' : 'Today';
  return `${title} (${formatted})`;
}

function phraseIn(question) {
  const query = String(question ?? '').toLowerCase().replace(/[’']/g, '');
  if (/\btomorrow\b/.test(query)) return 'tomorrow';
  if (/\b(?:tonight|this evening)\b/.test(query)) return 'tonight';
  if (/\b(?:today|todays slate)\b/.test(query)) return 'today';
  return null;
}

export function resolveQuestionDay(question, now = Date.now(), timeZone = viewerTimeZone()) {
  const phrase = phraseIn(question);
  if (!phrase) return null;
  const zone = timeZone || viewerTimeZone();
  const date = calendarDay(now, zone, phrase === 'tomorrow' ? 1 : 0);
  return { phrase, date, timeZone: zone, label: formatDayLabel(phrase, date) };
}

export function gameOnLocalDay(game, date, timeZone) {
  const start = Date.parse(game?.startsAt ?? '');
  if (Number.isFinite(start)) return calendarDay(start, timeZone, 0) === date;
  return game?.date === date;
}

export function gamesForQuestion(games, question, now = Date.now(), timeZone = viewerTimeZone()) {
  const day = resolveQuestionDay(question, now, timeZone);
  if (!day) return { day: null, games: games || [] };
  return {
    day,
    games: (games || []).filter((game) => gameOnLocalDay(game, day.date, day.timeZone)),
  };
}

export function matchesQuestionDay(game, question, now = Date.now(), timeZone = viewerTimeZone()) {
  const day = resolveQuestionDay(question, now, timeZone);
  if (!day) return true;
  return gameOnLocalDay(game, day.date, day.timeZone);
}
