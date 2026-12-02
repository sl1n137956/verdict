import { americanToDecimal, formatOdds, impliedProbability } from './engine.js';
import { liveConsensus } from './live-analysis.js';

const percent = (value) => `${(value * 100).toFixed(1)}%`;

function quoteTime(game, book) {
  const raw = game.bookmakerUpdates?.[book.id];
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function readOffer(game, book, rawOdds) {
  const odds = Number(rawOdds);
  const decimal = americanToDecimal(odds);
  return Number.isFinite(decimal) ? { book, odds, decimal, quotedAt: quoteTime(game, book) } : null;
}

function compareBooks(game, option, books, selection) {
  const offers = books.flatMap((book) => readOffer(game, book, option.odds?.[book.id]) ?? [])
    .sort((left, right) => right.decimal - left.decimal || left.book.name.localeCompare(right.book.name));
  const bestDecimal = offers[0]?.decimal;
  return offers.map((offer) => ({
    ...offer,
    selected: selection?.book.id === offer.book.id && selection?.odds === offer.odds,
    isBest: offer.decimal === bestDecimal,
  }));
}

function selectionLine(market, option) {
  if (Number.isFinite(option.line)) return option.line;
  if (!Number.isFinite(market.line)) return null;
  return market.type === 'spread' && option.id === 'home' ? -market.line : market.line;
}

function settlementFor(market) {
  if (market.type === 'moneyline') return 'standard';
  if (!['spread', 'total', 'player-prop'].includes(market.type)) return 'unknown';
  const lines = market.options.map((option) => selectionLine(market, option));
  if (lines.some((line) => line === null)) return 'unknown';
  if (lines.some((line) => !Number.isInteger(line * 2))) return 'split';
  return lines.some(Number.isInteger) ? 'push' : 'standard';
}

function findAlternateLines(game, market, option, books) {
  if (!['spread', 'total'].includes(market.type)) return [];
  const line = selectionLine(market, option);
  if (line === null) return [];

  return (game.markets ?? []).flatMap((alternative) => {
    if (alternative.type !== market.type || alternative.id === market.id) return [];
    const equivalent = alternative.options?.find((candidate) => candidate.id === option.id);
    if (!equivalent) return [];
    const alternateLine = selectionLine(alternative, equivalent);
    if (alternateLine === null || alternateLine === line) return [];
    const offers = compareBooks(game, equivalent, books);
    if (!offers.length) return [];
    return [{
      marketId: alternative.id,
      label: equivalent.label,
      line: alternateLine,
      offers,
      bestOffer: offers[0],
    }];
  }).sort((left, right) => Math.abs(left.line - line) - Math.abs(right.line - line))
    .slice(0, 4);
}

function evidenceNotes({ selection, bestOffer, comparableCount, marketChance, settlement, benchmark, alternateLines }) {
  const supporting = [];
  const cautions = [];
  if (bestOffer && selection.decimal < bestOffer.decimal) {
    supporting.push(`${bestOffer.book.name} posted a better price of ${formatOdds(bestOffer.odds)} for this exact selection.`);
  } else if (bestOffer && selection.decimal === bestOffer.decimal) {
    supporting.push(`${formatOdds(selection.odds)} is the best available price in these quotes for the exact selection.`);
  }
  if (marketChance !== null) {
    const sources = `${comparableCount} ${benchmark === 'other-books' ? 'other ' : ''}${comparableCount === 1 ? 'sportsbook' : 'sportsbooks'}`;
    supporting.push(`${sources} quote every outcome on the same line. After margin is removed, the selection's market estimate is ${percent(marketChance)}${settlement === 'push' ? ' when the result settles as a win or loss' : ''}.`);
  } else if (settlement === 'standard' || settlement === 'push') {
    cautions.push('A no-vig estimate needs complete prices for every outcome from at least one comparable sportsbook.');
  }

  if (settlement === 'push') cautions.push('A whole-number line can push. The percentages apply to results that settle as a win or loss.');
  if (settlement === 'split') cautions.push('A split line divides the stake across two thresholds. A single break-even rate and outcome chart would miss partial settlements.');
  if (settlement === 'unknown') cautions.push('The quote does not specify enough settlement detail for a break-even rate or outcome chart.');
  if (alternateLines.length) cautions.push('The alternate lines have different thresholds and settle separately.');
  if (!cautions.length) cautions.push('Market estimates reflect sportsbook prices and can change as quotes move.');

  return { supporting, cautions };
}

export function buildMatchupEvidence(quote, books = [], { benchmark = 'all' } = {}) {
  const { game, market, option, best } = quote ?? {};
  if (!game || !option?.id || !best?.book?.id || !best.book.name || !Array.isArray(market?.options)) return null;
  const selectedOption = market.options.find(({ id }) => option.id === id);
  if (!selectedOption) return null;
  const selectedOffer = readOffer(game, best.book, best.odds);
  if (!selectedOffer) return null;

  const selection = { label: selectedOption.label, ...selectedOffer };
  const allBooks = [...new Map([...books, best.book].filter((book) =>
    book?.id && book.name && (!book.kind || book.kind === 'sportsbook')).map((book) => [book.id, book])).values()];
  const offers = compareBooks(game, selectedOption, allBooks, selection);
  const bestOffer = offers[0] ?? null;
  const benchmarkBooks = benchmark === 'other-books' ? allBooks.filter((book) => book.id !== selection.book.id) : allBooks;
  const completeBooks = market.options.length >= 2
    ? benchmarkBooks.filter((book) => market.options.every((outcome) => Number.isFinite(impliedProbability(outcome.odds?.[book.id]))))
    : [];
  const settlement = settlementFor(market);
  const probabilitiesAvailable = settlement === 'standard' || settlement === 'push';
  const comparableBooks = completeBooks.length && Number.isFinite(liveConsensus(market, option.id, [completeBooks[0]], game)) ? completeBooks : [];
  const estimate = probabilitiesAvailable ? liveConsensus(market, option.id, comparableBooks, game) : null;
  const marketChance = Number.isFinite(estimate) ? estimate : null;
  const breakEven = probabilitiesAvailable ? impliedProbability(selection.odds) : null;
  const gap = marketChance === null || breakEven === null ? null : marketChance - breakEven;
  const outcomes = settlement === 'standard' && marketChance !== null
    ? market.options.map(({ id, label }) => ({
      id, label, selected: id === option.id, probability: liveConsensus(market, id, comparableBooks, game),
    }))
    : [];
  const alternateLines = findAlternateLines(game, market, selectedOption, allBooks);
  const comparableCount = comparableBooks.length;
  const labels = comparableCount === 1 ? 'book' : 'books';
  const scope = benchmark === 'other-books' ? 'other ' : '';
  const conditional = settlement === 'push' ? ' excluding pushes' : '';
  const notes = evidenceNotes({ selection, bestOffer, comparableCount, marketChance, settlement, benchmark, alternateLines });

  return {
    selection, breakEven, breakEvenLabel: `Break-even rate${conditional}`,
    marketChance, marketChanceLabel: `No-vig market estimate${conditional}`,
    gap, gapPercentagePoints: gap === null ? null : gap * 100,
    comparableBooks, comparableCount, sourceLabel: `${comparableCount} ${scope}comparable ${labels}`,
    offers, bestOffer, outcomes, alternateLines, settlement,
    ...notes,
  };
}
