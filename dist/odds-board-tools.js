import { formatOdds, americanToDecimal } from './engine.js';

const textKey = text => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
  .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();

export function matchesTeamSearch(game, query) {
  const search = textKey(query);
  if (!search) return true;
  const matchup = textKey([game.away.name, game.away.code, game.home.name, game.home.code].join(' '));
  return search.split(' ').every(word => matchup.includes(word));
}

export function updateQuoteMoves(previous, board, moves) {
  const id = board.books.find(book => book.id === 'draftkings' || /^draft\s*kings$/i.test(book.name))?.id;
  if (!id || !previous || Date.parse(board.fetchedAt) <= Date.parse(previous.fetchedAt)) return;
  const oldById = new Map(previous.games.map(game => [game.id, game]));
  const updated = Date.parse(board.fetchedAt);
  for (const [key, value] of moves) if (updated - value.at > 30 * 60_000) moves.delete(key);
  for (const game of board.games) {
    if (game.inPlay) continue;
    const old = oldById.get(game.id);
    if (!old || old.startsAt !== game.startsAt) continue;
    const current = game.markets.find(market => market.type === 'moneyline');
    const previousMarket = old.markets.find(market => market.id === current?.id);
    for (const option of current?.options ?? []) {
      const before = previousMarket?.options.find(item => item.id === option.id)?.odds?.[id];
      const after = option.odds?.[id];
      if (before === after || ![before,after].every(odds => Number.isFinite(americanToDecimal(odds)))) continue;
      moves.set(JSON.stringify([game.sport,game.id,option.id]), { before, after, at:updated });
    }
  }
}

export function pricesMoved(game, moves, side) {
  const expiry = Date.now() - 30 * 60_000;
  const labels = { away: game.away.code || game.away.name, home: game.home.code || game.home.name, draw: 'Draw' };
  return (side ? [side] : ['away','home','draw']).flatMap(key => {
    const move = moves.get(JSON.stringify([game.sport,game.id,key]));
    if (!move || move.at < expiry) return [];
    return [`${labels[key]} ${formatOdds(move.before)} to ${formatOdds(move.after)}`];
  }).join(' · ');
}
