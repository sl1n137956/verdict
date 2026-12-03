/** Matchup follow-up chips and the DraftKings price that would qualify as a Bet. */

import { formatOdds } from './engine.js';
import { shortBook } from './quote-age.js';
import { imp, playable } from './model/odds.js';
import { gradeSelection, quotesFromGame } from './model/pipeline.js';

function postedOdds(option) {
  const odds = Number(option?.odds?.draftkings ?? option?.odds?.dk);
  return Number.isFinite(odds) ? odds : null;
}

export function followUpChips(entry) {
  const away = entry?.game?.away?.name;
  const home = entry?.game?.home?.name;
  if (!away || !home || !entry?.market?.id || !entry?.option?.id) return [];
  const market = entry.market?.type;
  const check = market === 'spread'
    ? { kind: 'moneyline', label: 'Check the moneyline', ask: 'Check the moneyline' }
    : { kind: 'spread', label: 'Check the spread', ask: 'Check the spread' };
  return [
    check,
    { kind: 'books', label: 'Compare books', ask: 'Compare books' },
    { kind: 'qualify', label: 'What price would qualify?', ask: 'What price would qualify?' },
  ];
}

const PROP_ASK = {
  points: 'points', rebounds: 'rebounds', assists: 'assists', threes: 'made threes',
  pra: 'pra', points_rebounds: 'points rebounds', points_assists: 'points assists',
  rebounds_assists: 'rebounds assists', rushing_yards: 'rushing yards',
  receiving_yards: 'receiving yards', passing_yards: 'passing yards', receptions: 'receptions',
  carries: 'carries', completions: 'completions', shots_on_goal: 'shots on goal',
  saves: 'saves', goals: 'goals', steals: 'steals', blocks: 'blocks', turnovers: 'turnovers',
};

/** Research shortcuts for a player prop. Word order matches a prop lookup, not a game total. */
export function propResearchChips(entry) {
  const player = entry?.playerName;
  const stat = PROP_ASK[entry?.market?.stat] || String(entry?.statLabel || '').toLowerCase();
  const side = entry?.side === 'under' ? 'under' : 'over';
  const line = entry?.market?.line;
  if (!player || !stat || !Number.isFinite(Number(line))) return [];
  const prop = `${player} ${side} ${line} ${stat}`;
  return [
    { label: 'Recent form', ask: `${prop}. Recent game log and form.` },
    { label: 'Minutes and role', ask: `${prop}. Minutes, role, and usage.` },
    { label: 'Injury check', ask: `${prop}. Injury and lineup context.` },
    { label: 'Matchup', ask: `${prop}. Matchup context.` },
  ];
}

export function parseChipQuestion(question) {
  const query = String(question ?? '').toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
  if (/^check the moneyline\b/.test(query)) return 'moneyline';
  if (/^check the spread\b/.test(query)) return 'spread';
  if (/^compare books\b/.test(query)) return 'books';
  if (/^what price would qualify\b/.test(query)) return 'qualify';
  return null;
}

function parsePlayableLine(text) {
  const match = String(text ?? '').match(/([+−-]\d{3,5})/);
  if (!match) return null;
  const value = Number(match[1].replace('−', '-'));
  return Number.isFinite(value) ? value : null;
}

export function priceClears(price, threshold) {
  const left = imp(price);
  const right = imp(threshold);
  if (left == null || right == null) return false;
  return left <= right + 1e-9;
}

export function oddsRoom(price, threshold) {
  if (!priceClears(price, threshold)) return null;
  const sameSide = (price >= 100 && threshold >= 100) || (price <= -100 && threshold <= -100);
  if (!sameSide) return null;
  return price - threshold;
}

export function qualifyingPriceReport({ fair, price, playableText, margin = 0.025, call } = {}) {
  const fromText = parsePlayableLine(playableText);
  const fairChance = Number(fair);
  const fromFair = Number.isFinite(fairChance) ? playable(fairChance, margin) : null;
  const threshold = fromText ?? fromFair;
  const posted = Number(price);
  const hasPrice = Number.isFinite(posted) && Math.abs(posted) >= 100;
  if (threshold == null) {
    return {
      threshold: null, qualifies: false, room: null, call: call === 'Watch' ? 'Watch' : 'Pass', fair: Number.isFinite(fairChance) ? fairChance : null,
      summary: 'The model does not have a fair price for this side, so no DraftKings number would qualify.',
      points: [],
    };
  }
  const lineLabel = formatOdds(threshold);
  const points = Number.isFinite(fairChance) ? [`No-vig fair chance ${(fairChance * 100).toFixed(1)}%. Bet line ${lineLabel}.`] : [];
  if (!hasPrice) {
    return {
      threshold, qualifies: false, room: null, call: 'Pass', fair: Number.isFinite(fairChance) ? fairChance : null,
      summary: `A Bet needs DraftKings ${lineLabel} or better. DraftKings has no posted price for this side.`,
      points,
    };
  }
  const qualifies = priceClears(posted, threshold);
  const room = qualifies ? oddsRoom(posted, threshold) : null;
  const priceLabel = formatOdds(posted);
  if (qualifies) {
    const roomText = room == null
      ? `It still clears the ${lineLabel} Bet line.`
      : room === 0
        ? `It is exactly on the ${lineLabel} Bet line, so a worse number would drop it.`
        : `There ${room === 1 ? 'is' : 'are'} ${room} ${room === 1 ? 'cent' : 'cents'} of room before it falls to ${lineLabel}.`;
    return {
      threshold, qualifies: true, room, call: 'Bet', fair: Number.isFinite(fairChance) ? fairChance : null,
      summary: `DraftKings ${priceLabel} is a Bet. ${roomText}`,
      points,
    };
  }
  const name = call === 'Watch' ? 'Watch' : 'Pass';
  return {
    threshold, qualifies: false, room: null, call: name, fair: Number.isFinite(fairChance) ? fairChance : null,
    summary: `DraftKings ${priceLabel} is a ${name}. It needs ${lineLabel} or better to flip to a Bet.`,
    points,
  };
}

function bookRank(row) {
  if (row.id === 'draftkings' || /draft\s*kings/i.test(row.name)) return 0;
  if (row.id === 'pinnacle' || /pinnacle/i.test(row.name)) return 1;
  return 2;
}

export function compareBooksAnswer(game, market, option, books = []) {
  const rows = (books || []).flatMap((book) => {
    const odds = Number(option?.odds?.[book.id]);
    return Number.isFinite(odds) ? [{ id: book.id, name: book.name, odds }] : [];
  }).sort((left, right) => bookRank(left) - bookRank(right) || left.name.localeCompare(right.name));
  const draftKings = rows.find((row) => bookRank(row) === 0);
  const pinnacle = rows.find((row) => bookRank(row) === 1);
  const line = rows.map((row) => `${shortBook(row.name)} ${formatOdds(row.odds)}`).join(' · ');
  const matchup = `${option?.label || market?.label || 'This side'} · ${game?.away?.name || 'Away'} vs ${game?.home?.name || 'Home'}`;
  const points = [];
  if (draftKings && pinnacle) {
    points.push(`DraftKings vs Pinnacle: ${shortBook(draftKings.name)} ${formatOdds(draftKings.odds)} vs ${shortBook(pinnacle.name)} ${formatOdds(pinnacle.odds)}.`);
  } else if (rows.length === 1) {
    points.push(`Only ${rows[0].name} has this line posted.`);
  }
  const only = rows.length === 1 ? ` Only ${rows[0].name} has this line posted.` : '';
  return {
    title: 'Book comparison',
    summary: line ? `${matchup}: ${line}.${only}` : `${matchup} has no sportsbook price posted.`,
    points,
    followUp: 'books',
  };
}

export function sideThreshold(game, books, market, option) {
  const mk = market?.type === 'moneyline' ? 'ml' : market?.type;
  const line = Number(option?.line ?? market?.line);
  let play = null;
  try {
    const prepared = {
      ...game,
      quotes: quotesFromGame(game, books),
      started: Boolean(game?.inPlay || Date.parse(game?.startsAt) <= Date.now()),
    };
    play = gradeSelection(prepared, mk, option?.id, Number.isFinite(line) ? line : null, { learn: {} });
  } catch {
    play = null;
  }
  const posted = postedOdds(option) ?? (Number.isFinite(Number(play?.price)) ? Number(play.price) : null);
  const call = play?.verdict === 'good' ? 'Bet' : play?.verdict === 'watch' ? 'Watch' : 'Pass';
  return qualifyingPriceReport({
    fair: play?.nv,
    price: posted,
    playableText: play?.playableText,
    call,
  });
}
