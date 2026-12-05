import { impliedProbability, isPlayableOdds } from './engine.js';
import { liveBestPrice, liveConsensus } from './live-analysis.js';
import { calendarDay, viewerTimeZone } from './local-day.js';
import { loadLiveOdds, ESPORTS } from './live-odds.js';
import { explicitParlaySize, researchParlay } from './research-parlay.js';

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
  const target = calendarDay(now, zone, Number(hour.format(now)) >= 6 ? 1 : 0);
  return games.filter(game => {
    const starts = Date.parse(game.startsAt);
    return Number.isFinite(starts) && starts > now && calendarDay(starts, zone) === target && Number(hour.format(starts)) < 6;
  });
}

export async function answerEsports(question, request, { load = loadLiveOdds, now = Date.now(), zone = viewerTimeZone() } = {}) {
  const responses = await Promise.allSettled(request.titles.map(({ id }) => load({ sport: id })));
  const boards = responses.flatMap(result => {
    if (result.status !== 'fulfilled') return [];
    const age = now - Date.parse(result.value.fetchedAt);
    return age >= -60_000 && age <= 300_000 ? [result.value] : [];
  });
  const scope = request.overnight ? '12:00 a.m.–6:00 a.m. local time' : 'upcoming matches';
  const title = request.overnight ? 'Wake and cash' : 'Esports';
  const games = boards.flatMap(board => board.games).filter(game => !game.inPlay && Date.parse(game.startsAt) > now);
  const slate = request.overnight ? overnightEsportsGames(games, now, zone) : games;
  const missing = request.titles.filter(({ id }) => !boards.some(board => board.sport === id));
  const coverage = missing.length ? ` Coverage unavailable for ${missing.map(({ label }) => label).join(', ')}.` : '';
  const esportsScope = (request.overnight ? 'Wake and cash ' : '') + (request.titles.length === 1 ? request.titles[0].label : 'esports');
  const empty = summary => ({ title, summary: summary + coverage, esportsScope, related: [] });
  if (!slate.length) return empty(`No upcoming esports matches with fresh sportsbook prices for ${scope}.`);
  if (explicitParlaySize(question) != null || /\bparlays?\b/i.test(question)) {
    const books = [...new Map(boards.flatMap(board => board.books).map(book => [book.id, book])).values()];
    const result = researchParlay('Build a ' + question.replace(overnightPhrase, '').replace(/\b(?:today|tonight|tomorrow)\b/gi, ''), { games: slate, books }, { marketTypes: 'moneyline', now });
    if (result) return { ...result, esportsScope, summary: result.summary + coverage };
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
  }).sort((a, b) => b.edge - a.edge).slice(0, 3);
  if (!ranked.length) return empty(`I found ${slate.length} priced ${slate.length === 1 ? 'match' : 'matches'} for ${scope}, but no moneyline cleared the 2-point price edge with at least two books.`);
  return { title, summary: `Moneyline price leans for ${scope}. These use sportsbook consensus. Esports team form and model estimates are unavailable.${coverage}`, lean: true, esports: true, esportsScope, related: ranked };
}
