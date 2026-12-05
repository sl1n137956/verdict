import { impliedProbability, isPlayableOdds } from './engine.js';
import { liveBestPrice, liveConsensus } from './live-analysis.js';
import { calendarDay, gamesForQuestion, viewerTimeZone } from './local-day.js';
import { loadLiveOdds, ESPORTS } from './live-odds.js';
import { explicitParlaySize, MAX_PARLAY_LEGS, researchParlay } from './research-parlay.js';

const overnightPhrase = /\bwake\s*(?:and|&|n)\s*cash\b/i;
const titlePatterns = {
  cs2: /\b(?:cs2|counter[ -]?strike(?: 2)?)\b/i,
  lol: /\b(?:league of legends|lol)\b/i,
  dota2: /\bdota\s*2\b/i,
  valorant: /\bvalorant\b/i,
};

export function esportsRequest(question) {
  const overnight = overnightPhrase.test(question);
  const titles = ESPORTS.filter(({ id }) => titlePatterns[id].test(question));
  if (!overnight && !titles.length && !/\besports\b/i.test(question)) return null;
  return { overnight, titles: titles.length ? titles : ESPORTS };
}

export function overnightEsportsGames(games, now, zone) {
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' });
  const beforeMorning = Number(hour.format(now)) < 9;
  const evening = calendarDay(now, zone, beforeMorning ? -1 : 0);
  const morning = calendarDay(now, zone, beforeMorning ? 0 : 1);
  return games.filter(game => {
    const starts = Date.parse(game.startsAt);
    if (!Number.isFinite(starts) || starts <= now) return false;
    const date = calendarDay(starts, zone);
    const localHour = Number(hour.format(starts));
    return (date === evening && localHour >= 21) || (date === morning && localHour < 9);
  });
}

export async function answerEsports(question, request, { load = loadLiveOdds, now = Date.now(), zone = viewerTimeZone() } = {}) {
  const size = explicitParlaySize(question);
  if (size != null && (!Number.isInteger(size) || size < 2 || size > MAX_PARLAY_LEGS)) {
    return { title: 'Choose a leg count', summary: 'Choose a 2- or 3-leg parlay.', related: [] };
  }
  const responses = await Promise.allSettled(request.titles.map(({ id }) => load({ sport: id })));
  const boards = responses.flatMap(result => {
    if (result.status !== 'fulfilled') return [];
    const age = now - Date.parse(result.value.fetchedAt);
    return age >= -60_000 && age <= 300_000 ? [result.value] : [];
  });
  const preferNight = request.overnight && !/\b(?:any ?time|no time limit|daytime)\b/i.test(question);
  const title = request.overnight ? 'Wake and cash' : 'Esports';
  const games = boards.flatMap(board => board.games).filter(game => !game.inPlay && Date.parse(game.startsAt) > now);
  const slate = /\b(?:today|tomorrow)\b/i.test(question) ? gamesForQuestion(games, question, now, zone).games : games;
  const overnight = preferNight ? overnightEsportsGames(slate, now, zone) : [];
  const overnightSet = new Set(overnight);
  const window = '9:00 p.m.–9:00 a.m. local time';
  const missing = request.titles.filter(({ id }) => !boards.some(board => board.sport === id));
  const coverage = missing.length ? ` Coverage unavailable for ${missing.map(({ label }) => label).join(', ')}.` : '';
  const esportsScope = (request.overnight ? 'Wake and cash ' : '') + (request.titles.length === 1 ? request.titles[0].label : 'esports');
  const empty = summary => ({ title, summary: summary + coverage, esportsScope, related: [] });
  if (!slate.length) return empty('No upcoming esports matches with fresh sportsbook prices for this request.');
  if (size != null || /\bparlays?\b/i.test(question)) {
    const books = [...new Map(boards.flatMap(board => board.books).map(book => [book.id, book])).values()];
    const query = 'Build a ' + question.replace(overnightPhrase, '').replace(/\b(?:today|tonight|tomorrow)\b/gi, '');
    const settings = { marketTypes: 'moneyline', now };
    const nightTicket = overnight.length >= (size ?? 2) ? researchParlay(query, { games: overnight, books }, settings) : null;
    const result = nightTicket?.ticket ? nightTicket : researchParlay(query, { games: slate, books }, settings);
    if (result) {
      const timing = !preferNight || !result.ticket ? ''
        : nightTicket?.ticket ? ` All legs start between ${window}.` : ` The overnight slate didn’t fill the ticket, so daytime matches are included.`;
      return { ...result, esportsScope, summary: result.summary + timing + coverage };
    }
  }
  const ranked = slate.flatMap(game => {
    const books = boards.find(board => board.sport === game.sport).books.filter(book => book.kind === 'sportsbook');
    const market = game.markets.find(item => item.type === 'moneyline' && item.options.length === 2);
    if (!market) return [];
    const paired = books.filter(book => market.options.every(option => Number.isFinite(impliedProbability(option.odds?.[book.id]))));
    const entries = paired.length < 2 ? [] : market.options.flatMap(option => {
      const best = liveBestPrice(option, paired);
      if (!best || !isPlayableOdds(best.odds)) return [];
      const consensus = liveConsensus(market, option.id, paired, game);
      const edge = consensus - impliedProbability(best.odds);
      if (edge < 0.02) return [];
      return [{ game, market, option, best, edge, reason: `Break-even ${(impliedProbability(best.odds) * 100).toFixed(1)}% versus ${(consensus * 100).toFixed(1)}% across ${paired.length} books after removing margin.` }];
    });
    return entries.sort((a, b) => b.edge - a.edge).slice(0, 1);
  }).sort((a, b) => Number(overnightSet.has(b.game)) - Number(overnightSet.has(a.game)) || b.edge - a.edge).slice(0, 3);
  if (!ranked.length) return empty(`I found ${slate.length} priced ${slate.length === 1 ? 'match' : 'matches'} but no moneyline cleared the 2-point price edge with at least two books.`);
  const preferred = preferNight ? ` I looked between ${window} first.` : '';
  const daytime = preferNight && ranked.some(entry => !overnightSet.has(entry.game)) ? ' This list includes matches outside that window.' : '';
  return { title, summary: `Upcoming esports moneyline leans based on sportsbook consensus.${preferred}${daytime} Esports team form and model estimates are unavailable.${coverage}`, lean: true, esports: true, esportsScope, related: ranked };
}
