import { qualifyingPriceReport } from './follow-ups.js';
import { isPlayableOdds } from './engine.js';
import { afterFees } from './model/odds.js';

const marketNames = { ml: 'moneyline', sp: 'spread', spread: 'spread', total: 'total' };

export function slateDecisions(games, evaluations, boardFor, now = Date.now()) {
  const byGame = Map.groupBy(evaluations, play => play.sport + '/' + play.gameId);
  const results = new Map();
  for (const game of games) {
    if (game.inPlay || !(Date.parse(game.startsAt) > now)) continue;
    const board = boardFor(game.sport);
    const key = game.sport + '/' + game.id;
    const matched = (byGame.get(key) ?? []).flatMap(play => {
      if (play.result || play.cooled || Date.parse(play.startsAt) !== Date.parse(game.startsAt)) return [];
      const bookId = play.bookId || 'draftkings';
      const book = board?.books?.find(item => item.id === bookId || (bookId === 'draftkings' && (/draft\s*kings/i.test(item.name) || item.id === 'dk')));
      if (!book) return [];
      const age = now - Date.parse(game.bookmakerUpdates?.[book.id] ?? board.fetchedAt);
      if (!(age >= -60_000 && age <= 300_000)) return [];
      const type = marketNames[play.mk];
      const market = game.markets.find(item => item.type === type && item.options.some(option =>
        option.id === play.side && Number.isFinite(option.odds?.[book.id]) &&
        (type === 'moneyline' || Number.isFinite(play.point) && (option.line ?? item.line) === play.point)));
      if (!market) return [];
      const option = market.options.find(item => item.id === play.side);
      const price = afterFees(book.id, option.odds[book.id]);
      const shown = { ...book, name: typeof play.book === 'string' ? play.book : book.name };
      if (price !== play.odds) {
        if (play.verdict !== 'good' || !play.playableText) return [];
        const report = qualifyingPriceReport({ price, playableText: play.playableText, fair: play.fair });
        if (report.threshold == null || report.qualifies) return [];
        return [{ ...play, odds: price, type, market, option, book: shown, label: 'Pass', reason: 'Price no longer qualifies' }];
      }
      const label = play.verdict === 'good' && isPlayableOdds(play.odds) ? 'Bet' : play.verdict === 'watch' ? 'Watch' : 'Pass';
      return [{ ...play, type, market, option, book: shown, label }];
    });
    const priority = { Bet: 2, Watch: 1, Pass: 0 };
    matched.sort((a,b) => priority[b.label] - priority[a.label] || (b.expectedReturn ?? -1) - (a.expectedReturn ?? -1));
    if (matched.length) results.set(key, matched[0]);
  }
  return results;
}
