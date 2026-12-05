import { explicitParlaySize, MAX_PARLAY_LEGS } from '../research-parlay.js';
/** Natural-language Verdict questions: direct bet lookups and ranked slate picks. */

import { formatOdds } from '../engine.js';
import { liveBestPrice } from '../live-analysis.js';
import { interpretResearch } from '../research-language.js';
import { describeMatchup } from '../matchup-case.js';
import { evaluateSlate, gradeSelection, quotesFromGame } from './pipeline.js';
import { decideProp } from './props.js';
import { chooseMainLine, dec, DOG_MAX, HARD_FLOOR, pairBalance, probToAm } from './odds.js';
import { starsFromEdge } from './strength.js';

const LEAN_NOTE = "This play didn't clear the model's strict Bet bar, so it is a lean.";
const LOCK_NOTE = "This play didn't clear the model's strict top-tier bar, but right now it's the best available lock of the day based on the model.";
const NUMBERS = { two: 2, three: 3, four: 4, five: 5 };

const SPORT_WORDS = [
  ['ncaab', 'ncaab'], ['ncaaf', 'ncaaf'], ['wnba', 'wnba'], ['nba', 'nba'], ['nfl', 'nfl'],
  ['nhl', 'nhl'], ['mlb', 'mlb'], ['soccer', 'soccer'],
];

const PLAYER_TEAM = {
  jokic: 'nuggets', tatum: 'celtics', luka: 'mavericks', doncic: 'mavericks', curry: 'warriors',
  lebron: 'lakers', giannis: 'bucks', sga: 'thunder', edwards: 'timberwolves', ant: 'timberwolves',
  brunson: 'knicks', embiid: '76ers', booker: 'suns', haliburton: 'pacers', mitchell: 'cavaliers',
  davis: 'lakers', holiday: 'celtics', wembanyama: 'spurs', wemby: 'spurs',
};

const PROP_STATS = [
  ['pra', 'pra|points?\\s*\\+\\s*rebounds?\\s*\\+\\s*assists?'],
  ['points_rebounds', 'points?\\s*\\+\\s*rebounds?'],
  ['points_assists', 'points?\\s*\\+\\s*assists?'],
  ['rebounds_assists', 'rebounds?\\s*\\+\\s*assists?|assists?\\s*\\+\\s*rebounds?'],
  ['rushing_yards', 'rush(?:ing)?\\s+yards?|rush(?:ing)?\\s+yds'],
  ['receiving_yards', 'receiv(?:ing)?\\s+yards?|rec(?:eiving)?\\s+yds'],
  ['passing_yards', 'pass(?:ing)?\\s+yards?|pass(?:ing)?\\s+yds'],
  ['receptions', 'receptions?'],
  ['carries', 'carries|rush(?:ing)? attempts'],
  ['completions', 'completions|pass completions'],
  ['shots_on_goal', 'shots?\\s+on\\s+goal|sog'],
  ['steals', 'steals'],
  ['blocks', 'blocks'],
  ['turnovers', 'turnovers'],
  ['threes', 'threes|three pointers|made threes|3s'],
  ['rebounds', 'rebounds?|rebs?'],
  ['assists', 'assists?|asts?'],
  ['saves', 'saves'],
  ['goals', 'goals'],
  ['points', 'points?|pts'],
];
const PROP_STAT_SOURCE = PROP_STATS.map(([, source]) => source).join('|');

export function normalizeAsk(value) {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[’']/g, '').replace(/[−–—]/g, '-').toLowerCase().replace(/[^a-z0-9+.-]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function countWord(value) {
  if (!value) return null;
  const number = NUMBERS[value] ?? Number(value);
  return Number.isFinite(number) ? number : null;
}

function sportIn(query) {
  const padded = ` ${query} `;
  return SPORT_WORDS.find(([sport]) => padded.includes(` ${sport} `))?.[1] ?? null;
}

function stakeQuestion(query) {
  return /\b(?:payout|if i (?:put|bet|stake|risk)|what would (?:it|that|i) (?:pay|win)|how much (?:would|does|do)|\$\s*\d)\b/.test(query);
}

function definitionQuestion(query) {
  return /^(?:what is|whats|what are|define|explain|meaning of)\b/.test(query);
}

export function parseAsk(question) {
  const query = normalizeAsk(question);
  if (!query || stakeQuestion(query) || definitionQuestion(query)) return null;
  const sport = sportIn(query);
  const leg = query.match(/\b(\d+|two|three)\s*-?\s*legs?\b/);
  const top = query.match(/\b(?:top|best)\s+(\d+|two|three)\s+plays?\b/);
  if (/\bparlays?\b/.test(query) || leg || top) {
    const count = countWord(leg?.[1] || top?.[1]) || (/\bparlays?\b/.test(query) ? 2 : null);
    const mode = /\bparlays?\b/.test(query) || leg ? 'parlay' : 'top';
    if (count >= 2 && count <= (mode === 'parlay' ? MAX_PARLAY_LEGS : 6)) {
      return { kind: 'rank', mode, count: Math.min(count, 3), sport };
    }
  }
  if (/\b(?:best|highest|biggest)\s+(?:value|edge)\b|\b(?:highest|biggest)\s+edge\b/.test(query)) {
    return { kind: 'rank', mode: 'value', count: 1, sport };
  }
  if (sport && /\bbest\b/.test(query) && /\bplays?\b/.test(query)) return { kind: 'rank', mode: 'sport', count: 1, sport };
  if (/\bbest\s+(?:money\s*lines?|mls?)\b/.test(query)) return { kind: 'rank', mode: 'market', market: 'ml', count: 1, sport };
  if (/\bbest\s+spreads?\b/.test(query)) return { kind: 'rank', mode: 'market', market: 'spread', count: 1, sport };
  if (/\bbest\s+totals?\b/.test(query)) return { kind: 'rank', mode: 'market', market: 'total', count: 1, sport };
  if (/\bbest\s+overs?\b/.test(query)) return { kind: 'rank', mode: 'market', market: 'over', count: 1, sport };
  if (/\bbest\s+unders?\b/.test(query)) return { kind: 'rank', mode: 'market', market: 'under', count: 1, sport };
  if (/\bbest\s+(?:underdogs?|dogs?)\b/.test(query)) return { kind: 'rank', mode: 'underdog', count: 1, sport };
  if (/\b(?:play|pick|bet|lock)\s+of\s+the\s+(?:day|night)\b|\bsafest\s+play\b|\bbest\s+favou?rites?\b|\bbest\s+(?:play|bet)\b|\btop\s+play\b/.test(query)) {
    return { kind: 'rank', mode: 'pod', count: 1, sport };
  }
  if (propBrowse(query)) return { kind: 'rank', mode: 'props', market: 'prop', count: 3, sport };
  const prop = parseProp(query);
  if (prop) return { kind: 'lookup', ...prop, sport };
  const line = parseLine(query);
  if (!line) return null;
  return { kind: 'lookup', ...line, sport };
}

function propStatKey(text) {
  return PROP_STATS.find(([, source]) => new RegExp(`^(?:${source})$`, 'i').test(text))?.[0] || '';
}

function cleanPropPlayer(value) {
  const player = String(value || '').replace(/^(?:player|prop)\s+/, '').trim();
  if (!player || /^(?:the|a|an|best|over|under|show|me|any|today|tonight)$/.test(player)) return '';
  if (/^(?:best|top|any|the|a|my)\b/.test(player)) return '';
  return player;
}

function propLookupText(query) {
  return String(query || '')
    .replace(/^(?:please\s+)?(?:research|break down|look at|check)\s+/, '')
    .replace(/\.\s+.*$/, '')
    .trim();
}

function propFromParts(playerText, side, lineText, statText) {
  const stat = propStatKey(statText);
  const line = Number(lineText);
  if (!stat || !Number.isFinite(line)) return null;
  if (stat === 'points' && line >= 80) return null;
  const player = cleanPropPlayer(playerText);
  if (!player) return null;
  return { player, propSide: side, line, stat, market: 'prop' };
}

function propBrowse(query) {
  const text = propLookupText(query);
  return /^(?:(?:please|show|show me|gimme|give me|any|the)\s+)*(?:all\s+)?(?:best\s+|top\s+)?(?:player\s+)?props?(?:\s+(?:tonight|today|now|please))?$/.test(text)
    || /^(?:nba|nfl|nhl|mlb|ncaab)\s+(?:player\s+)?props?(?:\s+(?:tonight|today))?$/.test(text)
    || /^(?:player\s+)?props?\s+(?:tonight|today)$/.test(text)
    || /^show\s+all\s+(?:nba|nfl|nhl|mlb|ncaab)\s+props?$/.test(text)
    || /^another\s+player\s+props?$/.test(text);
}

function parseProp(query) {
  const text = propLookupText(query);
  const sided = text.match(new RegExp(`^(.+?)\\s+(over|under)\\s+(\\d+(?:\\.\\d+)?)\\s+(${PROP_STAT_SOURCE})\\b`));
  if (sided) return propFromParts(sided[1], sided[2], sided[3], sided[4]);
  const flipped = text.match(new RegExp(`^(.+?)\\s+(${PROP_STAT_SOURCE})\\s+(over|under)\\s+(\\d+(?:\\.\\d+)?)\\b`));
  if (flipped) return propFromParts(flipped[1], flipped[3], flipped[4], flipped[2]);
  const named = text.match(new RegExp(`^(.+?)\\s+(${PROP_STAT_SOURCE})\\b`));
  if (!named) return null;
  const stat = propStatKey(named[2]);
  const player = cleanPropPlayer(named[1]);
  if (!stat || !player) return null;
  return { player, propSide: null, line: null, stat, market: 'prop' };
}

function samePropPlayer(player, needle) {
  const left = normalizeAsk(player);
  const right = normalizeAsk(needle);
  if (!left || !right) return false;
  if (left === right || left.endsWith(` ${right}`) || left.startsWith(`${right} `)) return true;
  if (right.endsWith(` ${left}`) || right.startsWith(`${left} `)) return true;
  const last = left.split(' ').at(-1) || '';
  return last.length > 2 && (last === right || right.endsWith(` ${last}`));
}

function parseLine(query) {
  const total = query.match(/\b(over|under)\s+([+-]?\d+(?:\.\d+)?)\b/);
  const spread = query.match(/(?:^|\s)([+-]\d+(?:\.\d+)?)(?:\s|$)/);
  const moneyline = /\b(?:money\s*lines?|moneylines?|money line|mls?)\b/.test(query);
  const saysSpread = /\b(?:spreads?|handicaps?|puck lines?|run lines?)\b/.test(query);
  const saysTotal = /\b(?:totals?|game total)\b/.test(query);
  if (total && !moneyline) {
    return { market: 'total', totalSide: total[1], line: Math.abs(Number(total[2])) };
  }
  if ((saysSpread || spread) && !saysTotal) {
    return { market: 'spread', line: spread ? Number(spread[1]) : null };
  }
  if (moneyline) return { market: 'ml', line: null };
  if (saysTotal) return { market: 'total', totalSide: null, line: spread ? Math.abs(Number(spread[1])) : null };
  return null;
}

function teamSide(game, name) {
  const wanted = normalizeAsk(name);
  if (normalizeAsk(game.away?.name) === wanted) return 'away';
  if (normalizeAsk(game.home?.name) === wanted) return 'home';
  return null;
}

function upcoming(games) {
  return (games || []).filter(game => game && !game.inPlay);
}

export function teamsForAsk(question, games, sport) {
  const pool = sport ? (games || []).filter(game => game.sport === sport) : (games || []);
  const read = interpretResearch(question, { games: pool, books: [] });
  const ambiguous = (read.ambiguity || []).map(item => {
    const match = String(item).match(/^(.*) \(([A-Z0-9]+)\)$/);
    return match ? { name: match[1], sport: match[2].toLowerCase() } : null;
  }).filter(Boolean);
  const named = [...read.teams, ...ambiguous];
  const playing = named.filter(team => pool.some(game => game.sport === team.sport && teamSide(game, team.name)));
  const namedMatchup = read.teams.length === 2 && !read.ambiguity && /\b(?:vs|versus|against)\b/i.test(question);
  const unique = [];
  for (const team of playing.length && !namedMatchup ? playing : named) {
    if (!unique.some(item => item.name === team.name && item.sport === team.sport)) unique.push(team);
  }
  return { teams: unique, playing: playing.length > 0, ambiguity: read.ambiguity };
}

function findGame(games, teams) {
  return games.filter(game => teams.every(team => team.sport === game.sport && teamSide(game, team.name)));
}

function optionLine(option) {
  const line = Number(option?.line);
  return Number.isFinite(line) ? line : null;
}

function marketOffMain(market) {
  if (!market || market.alt || market.yes || market.milestone || market.main === false) return true;
  return /alternate|milestone|yes[-_ ]?only/i.test(`${market.id || ''} ${market.label || ''} ${market.key || ''}`);
}

function listedMain(markets) {
  const open = (markets || []).filter(market => !marketOffMain(market));
  if (open.length <= 1) return open;
  const pairs = [];
  for (const market of open) {
    const left = market.options?.[0];
    const right = market.options?.[1];
    const books = new Set([...Object.keys(left?.odds || {}), ...Object.keys(right?.odds || {})]);
    for (const book of books) {
      const a = Number(left?.odds?.[book]);
      const b = Number(right?.odds?.[book]);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      pairs.push({ line: Number(market.line ?? left?.line), balance: pairBalance(a, b), book, market });
    }
  }
  const main = chooseMainLine(pairs);
  if (!main) return open.slice(0, 1);
  const chosen = new Set(main.pairs.map(pair => pair.market));
  return open.filter(market => chosen.has(market));
}

function choosePosted(game, market, side, line) {
  const type = market === 'ml' ? 'moneyline' : market;
  const pool = (game.markets || []).filter(item => item.type === type && !marketOffMain(item));
  const markets = type === 'spread' || type === 'total' ? listedMain(pool) : pool;
  const options = markets.flatMap(item => (item.options || []).filter(option => market === 'total' ? option.id === (side || option.id) : option.id === side)
    .map(option => ({ market: item, option })));
  if (!options.length) return null;
  if (line == null) return { ...options[0], exact: true };
  const exact = options.find(item => optionLine(item.option) === line);
  if (exact) return { ...exact, exact: true };
  let best = null;
  let gap = Infinity;
  for (const item of options) {
    const value = optionLine(item.option);
    if (value == null) continue;
    const distance = Math.abs(value - line);
    if (distance < gap) {
      gap = distance;
      best = item;
    }
  }
  return best ? { ...best, exact: gap < 0.05 } : { ...options[0], exact: false };
}

function draftKings(option, books) {
  const book = (books || []).find(item => item?.id === 'draftkings' || item?.id === 'dk' || /draft\s*kings/i.test(item?.name || ''));
  const odds = Number(option?.odds?.[book?.id]);
  if (!book || !Number.isFinite(odds)) return null;
  const decimal = dec(odds);
  return Number.isFinite(decimal) ? { book, odds, decimal } : null;
}

function postedPrice(option, books) {
  return draftKings(option, books) || liveBestPrice(option, (books || []).filter(book => !book?.kind || book.kind === 'sportsbook'));
}

function fairLabel(probability) {
  const odds = probToAm(probability);
  return Number.isFinite(odds) ? `Fair ${formatOdds(Math.round(odds))}` : '';
}

function cardFrom(play, game, found, books, extra = {}) {
  const best = postedPrice(found.option, books);
  if (!best?.book) return null;
  const edge = Number.isFinite(Number(play?.edge)) ? Number(play.edge) : Number.isFinite(Number(play?.est)) && Number.isFinite(best.decimal)
    ? play.est - (1 / best.decimal) : null;
  return {
    game, market: found.market, option: found.option, best,
    modelProbability: play?.est ?? play?.probability ?? null,
    expectedReturn: edge,
    edge,
    stars: play?.stars || starsFromEdge(edge),
    reason: play?.reason || '',
    playableText: play?.playableText || '',
    fairLabel: fairLabel(play?.nv ?? play?.fair),
    elo: play?.elo || null,
    modelChances: play?.modelChances || null,
    ...extra,
  };
}

function prepare(game, books) {
  return { ...game, quotes: quotesFromGame(game, books), started: Boolean(game.inPlay || Date.parse(game.startsAt) <= Date.now()) };
}

function grade(game, books, market, side, line, ctx) {
  const ready = prepare(game, books);
  return gradeSelection(ready, market, side, line, ctx);
}

function describeSide(game, side, market, line) {
  if (market === 'total') return `${side === 'under' ? 'Under' : 'Over'} ${line ?? ''}`.trim();
  const name = side === 'home' ? game.home?.name : game.away?.name;
  if (market === 'spread' && Number.isFinite(line)) return `${name} ${spreadText(line)}`;
  return `${name} moneyline`;
}

function spreadText(line) {
  if (!Number.isFinite(line)) return '';
  return line > 0 ? `+${line}` : String(line);
}

function lookupAnswer(intent, games, books, ctx) {
  if (intent.market === 'prop') return propAnswer(intent, games, books);
  const { teams, playing } = teamsForAsk(intent.text, games, intent.sport);
  if (!teams.length) return null;
  const label = teams.map(team => team.name).join(' / ');
  if (!playing) {
    return {
      title: 'Not on today’s board',
      summary: `${label} ${teams.length > 1 ? 'are' : 'is'} not on today’s board.`,
      related: [],
    };
  }
  if (teams.length > 2) {
    return {
      title: 'Which team?',
      summary: `${teams.slice(0, 3).map(team => team.name).join(', ')} are on the board. Name the matchup and the line.`,
      related: [],
    };
  }
  const matching = findGame(games, teams);
  const upcomingMatches = upcoming(matching);
  const hits = upcomingMatches.length ? upcomingMatches : matching;
  if (!hits.length && teams.length > 1) {
    return {
      title: 'Not the same game',
      summary: `${label} are not in the same game on today’s board.`,
      related: [],
    };
  }
  if (!hits.length) {
    return {
      title: playing ? 'Line not posted' : 'Not on today’s board',
      summary: playing
        ? `${label} is on the board, but that ${intent.market === 'ml' ? 'moneyline' : intent.market} is not posted.`
        : `${label} ${teams.length > 1 ? 'are' : 'is'} not on today’s board.`,
      related: [],
    };
  }
  const game = hits[0];
  const side = intent.market === 'total'
    ? (intent.totalSide || 'over')
    : teamSide(game, teams[0].name);
  if (!side) {
    return { title: 'Not on today’s board', summary: `${label} is not in a posted game today.`, related: [] };
  }
  const found = choosePosted(game, intent.market, side, intent.line);
  if (!found) {
    return {
      title: 'Line not posted',
      summary: `${label} is on the board, but the requested ${intent.market === 'ml' ? 'moneyline' : intent.market} is unavailable.`,
      related: [],
    };
  }
  const moved = intent.line != null && !found.exact;
  const gradedMarket = found.market.type === 'moneyline' ? 'ml' : found.market.type;
  const gradedSide = found.option.id;
  const gradedLine = gradedMarket === 'ml' ? null : optionLine(found.option);
  const play = grade(game, books, gradedMarket, gradedSide, gradedLine, ctx);
  const related = play ? [cardFrom(play, game, found, books)] : [cardFrom({ est: null, nv: null, reason: 'The model could not read this line.' }, game, found, books)];
  const card = related.filter(Boolean);
  const shown = describeSide(game, gradedSide, gradedMarket, gradedLine);
  const requested = intent.market === 'spread' && intent.line != null
    ? `${teams[0].name} ${spreadText(intent.line)}`
    : intent.market === 'total' && intent.line != null
      ? `${intent.totalSide || 'Over'} ${intent.line}`
      : `${teams[0].name} ${intent.market === 'ml' ? 'moneyline' : intent.market}`;
  const lean = play ? play.verdict !== 'good' : true;
  const closest = moved
    ? `${requested} isn’t posted. The closest live line is ${shown}.`
    : '';
  const lead = card[0] ? describeMatchup(card[0]) : shown;
  return {
    title: lean ? 'Lean' : 'Model play',
    summary: [lead, closest].filter(Boolean).join(' '),
    modelLabel: 'Games model',
    modelProbability: play?.est ?? null,
    lean,
    badge: lean ? 'Lean' : '',
    lineNotice: closest,
    note: lean ? LEAN_NOTE : '',
    stars: play?.stars ?? card[0]?.stars ?? null,
    related: card,
    points: [lead, play?.reason].filter(Boolean),
  };
}

function propAnswer(intent, games, books) {
  const needle = normalizeAsk(intent.player);
  let exact = null;
  let near = null;
  let playerHit = null;
  for (const game of games || []) {
    for (const market of game.markets || []) {
      if (market.type !== 'player-prop') continue;
      if (!samePropPlayer(market.player, needle)) continue;
      playerHit = playerHit || { game, market };
      if (intent.stat && market.stat && market.stat !== intent.stat) continue;
      const flagged = market.alt || market.yes || market.milestone || market.main === false;
      if (!intent.propSide || intent.line == null) {
        if (!flagged) exact = { game, market, option: null };
        continue;
      }
      const option = (market.options || []).find(item => item.id === intent.propSide && Number(item.line) === intent.line);
      if (option) exact = { game, market, option };
      else if (!near && !flagged) {
        const sameSide = (market.options || []).filter(item => item.id === intent.propSide);
        const closest = sameSide.slice().sort((a, b) => Math.abs(Number(a.line) - intent.line) - Math.abs(Number(b.line) - intent.line))[0];
        if (closest) near = { game, market, option: closest };
      }
    }
  }
  const found = exact || near;
  if (!found) {
    const who = playerHit?.market?.player || intent.player;
    const statLabel = String(intent.stat || 'prop').replaceAll('_', ' ');
    if (playerHit && intent.stat) {
      return {
        title: 'No live main line',
        summary: `No live main line is posted for ${who} ${statLabel} yet.`,
        related: [],
      };
    }
    const teamName = PLAYER_TEAM[needle];
    const game = teamName ? (games || []).find(item => [item.away?.name, item.home?.name].some(name => normalizeAsk(name).includes(teamName))) : null;
    if (!game) {
      return {
        title: 'No live main line',
        summary: `No live main line is posted for ${intent.player}${intent.stat ? ` ${String(intent.stat).replaceAll('_', ' ')}` : ''} yet. Their team is not on today's slate, or DraftKings has not posted a two-way main line.`,
        related: [],
      };
    }
    const side = [game.away?.name, game.home?.name].find(name => normalizeAsk(name).includes(teamName));
    const teamSideName = teamSide(game, side);
    const posted = choosePosted(game, 'ml', teamSideName, null) || choosePosted(game, 'spread', teamSideName, null);
    const play = posted ? grade(game, books, posted.market.type === 'moneyline' ? 'ml' : posted.market.type, posted.option.id, optionLine(posted.option), { learn: {} }) : null;
    const card = posted && play ? cardFrom(play, game, posted, books) : null;
    const summary = `No live main line is posted for ${intent.player} ${String(intent.stat || '').replaceAll('_', ' ')} yet.${card ? ` ${side} is on the board at ${posted.option.label}.` : ''}`;
    return {
      title: 'Prop not posted',
      summary,
      lean: true,
      badge: 'Lean',
      note: `${summary} ${LEAN_NOTE}`,
      modelProbability: play?.est ?? null,
      stars: play?.stars ?? null,
      related: card ? [card] : [],
      points: [],
    };
  }
  const over = (found.market.options || []).find(item => item.id === 'over');
  const under = (found.market.options || []).find(item => item.id === 'under');
  const overPrice = draftKings(over, books)?.odds ?? liveBestPrice(over, books)?.odds;
  const underPrice = draftKings(under, books)?.odds ?? liveBestPrice(under, books)?.odds;
  const line = Number(found.option?.line ?? found.market.line);
  const alt = propIsAlt(found.game, found.market);
  const yes = found.market.yes ? 1 : 0;
  const decision = decideProp({
    overPrice, underPrice, line, kind: found.market.kind || (intent.stat === 'points' ? 'pts' : intent.stat),
    sport: found.game.sport, feat: null, alt, yes, milestone: found.market.milestone, main: found.market.main,
  }, { paused: true });
  const side = intent.propSide || decision.side || 'over';
  const option = found.option || (found.market.options || []).find(item => item.id === side) || found.market.options?.[0];
  if (!option) {
    return {
      title: 'No live main line',
      summary: `No live main line is posted for ${found.market.player} ${found.market.statLabel || intent.stat} yet.`,
      related: [],
    };
  }
  const chosen = { ...found, option };
  const fair = decision.fairSide ?? (side === 'over' ? decision.fairOver : 1 - (decision.fairOver || 0));
  const posted = postedPrice(option, books);
  const edge = Number.isFinite(fair) && Number.isFinite(dec(posted?.odds))
    ? fair - (1 / dec(posted.odds)) : null;
  const play = {
    est: side === 'over' ? decision.pOver : (1 - (decision.pOver ?? 0.5)),
    nv: Number.isFinite(fair) ? fair : null,
    edge,
    reason: decision.reason,
    stars: starsFromEdge(edge),
    verdict: decision.verdict === 'good' ? 'good' : 'watch',
    playableText: '',
  };
  const card = cardFrom(play, chosen.game, chosen, books, {
    playerProp: true,
    pickKey: `${chosen.game.id}:${chosen.market.id}:${option.id}`,
    playerName: chosen.market.player,
    teamName: chosen.market.team,
    teamCode: chosen.market.teamCode,
    position: chosen.market.position,
    opponent: chosen.market.opponent,
    statLabel: chosen.market.statLabel,
    side,
    playerCase: { support: [], risks: [], log: [] },
  });
  const moved = Boolean(intent.propSide && intent.line != null && !exact);
  const lineNotice = moved ? `${chosen.market.player} ${intent.propSide} ${intent.line} isn’t the posted main line. The live main line is ${option.label}.` : '';
  const lead = card ? describeMatchup(card) : `${chosen.market.player} ${option.label} in ${chosen.game.away?.name} at ${chosen.game.home?.name}.`;
  const summary = [
    lineNotice,
    lead,
    decision.reason,
  ].filter(Boolean).join(' ');
  return {
    title: 'Prop lean',
    summary,
    modelLabel: 'Props model',
    modelProbability: play.est,
    lean: true,
    badge: 'Lean',
    lineNotice,
    note: `${LEAN_NOTE} Props stay in shadow.`,
    stars: play.stars,
    related: card ? [card] : [],
    points: [lead, decision.reason].filter(Boolean),
  };
}

function priceOf(play) {
  const odds = Number(play?.price ?? play?.odds);
  return Number.isFinite(odds) ? odds : null;
}

function rankScore(play) {
  const good = play.verdict === 'good' || play.verdict === 'qualified';
  return [
    good ? 1 : 0,
    play.stars || 0,
    Number.isFinite(play.est) ? play.est : -1,
    Number.isFinite(play.edge) ? play.edge : -1,
  ];
}

function better(a, b) {
  const left = rankScore(a);
  const right = rankScore(b);
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return right[i] - left[i];
  return String(a.ev).localeCompare(String(b.ev));
}

function onePerGame(plays) {
  const best = new Map();
  for (const play of plays) {
    const key = String(play.ev);
    const prev = best.get(key);
    if (!prev || better(prev, play) > 0) best.set(key, play);
  }
  return [...best.values()].sort(better);
}

function matchesMarket(play, market) {
  if (market === 'over') return play.mk === 'total' && play.side === 'over';
  if (market === 'under') return play.mk === 'total' && play.side === 'under';
  if (market === 'ml') return play.mk === 'ml';
  return play.mk === market;
}

export function rankIntent(intent, plays) {
  let pool = (plays || []).filter(play => priceOf(play) != null && !play.started);
  if (intent.sport) pool = pool.filter(play => play.sport === intent.sport);
  if (intent.mode === 'underdog') {
    pool = pool.filter(play => play.mk === 'ml' && priceOf(play) > 0 && priceOf(play) <= DOG_MAX);
  } else if (intent.mode === 'market') pool = pool.filter(play => matchesMarket(play, intent.market));
  else if (intent.mode === 'value') pool = pool.filter(play => Number.isFinite(Number(play.edge)));
  if (intent.mode === 'value') pool = pool.slice().sort((a, b) => (b.edge || 0) - (a.edge || 0) || better(a, b));
  else pool = onePerGame(pool);
  const bets = pool.filter(play => play.verdict === 'good' || play.verdict === 'qualified');
  const count = intent.count || 1;
  let chosen = [];
  if (intent.mode === 'pod' || intent.mode === 'sport' || intent.mode === 'favorite') {
    const locks = pool.filter(play => priceOf(play) >= HARD_FLOOR && priceOf(play) <= DOG_MAX);
    chosen = (bets.length ? bets : locks).slice(0, count);
  } else if (intent.mode === 'parlay' || intent.mode === 'top') {
    const rest = pool.filter(play => !bets.includes(play) && priceOf(play) >= HARD_FLOOR && priceOf(play) <= DOG_MAX);
    chosen = [...bets, ...rest].slice(0, count);
  } else {
    chosen = (bets.length ? bets : pool.filter(play => priceOf(play) <= DOG_MAX)).slice(0, count);
  }
  const lean = chosen.some(play => play.verdict !== 'good' && play.verdict !== 'qualified');
  return { chosen, lean };
}

function combinedAmerican(prices) {
  const decimal = prices.reduce((product, price) => product * dec(price), 1);
  if (!Number.isFinite(decimal) || decimal <= 1) return null;
  return Math.round(decimal >= 2 ? (decimal - 1) * 100 : -100 / (decimal - 1));
}

function selectionName(play) {
  if (play.mk === 'total') return `${play.side === 'under' ? 'Under' : 'Over'} ${play.point ?? ''}`.trim();
  const team = play.side === 'home' ? play.home?.name : play.away?.name;
  if (play.mk === 'spread') return `${team} ${spreadText(Number(play.point))}`;
  return `${team} moneyline`;
}

function propFamily(game, market) {
  return (game.markets || []).filter(item => item?.type === 'player-prop'
    && normalizeAsk(item.player) === normalizeAsk(market.player)
    && (item.stat || '') === (market.stat || ''));
}

function propIsAlt(game, market) {
  if (!market || market.alt || market.yes || market.milestone || market.main === false) return 1;
  const siblings = propFamily(game, market).filter(item => !item.alt && !item.yes && !item.milestone && item.main !== false);
  const pool = siblings.length ? siblings : propFamily(game, market);
  if (pool.length <= 1) return 0;
  const main = listedMain(pool)[0];
  if (main && Number(main.line) !== Number(market.line)) return 1;
  return 0;
}

function gradedSides(prepared, ctx) {
  const sides = [];
  for (const game of prepared) {
    for (const market of game.markets || []) {
      const mk = market.type === 'moneyline' ? 'ml' : market.type;
      if (!['ml', 'spread', 'total'].includes(mk) || marketOffMain(market)) continue;
      if ((mk === 'spread' || mk === 'total') && !listedMain((game.markets || []).filter(item => item.type === market.type && !marketOffMain(item))).includes(market)) continue;
      for (const option of market.options || []) {
        if (!['home', 'away', 'over', 'under'].includes(option.id)) continue;
        const line = mk === 'ml' ? null : Number(option.line);
        try {
          const play = gradeSelection(game, mk, option.id, Number.isFinite(line) ? line : null, ctx);
          if (play) sides.push(play);
        } catch {
          // Skip a line the fair-price reader cannot grade.
        }
      }
    }
  }
  return sides;
}

function rankPropLeans(intent, games, books) {
  const rows = [];
  for (const game of games || []) {
    if (intent.sport && game.sport !== intent.sport) continue;
    for (const market of game.markets || []) {
      if (market?.type !== 'player-prop' || market.alt || market.yes || market.milestone || market.main === false) continue;
      if (intent.player && !samePropPlayer(market.player, intent.player)) continue;
      const over = (market.options || []).find(option => option.id === 'over');
      const under = (market.options || []).find(option => option.id === 'under');
      const decision = decideProp({
        overPrice: over?.odds?.draftkings,
        underPrice: under?.odds?.draftkings,
        line: market.line,
        kind: market.kind || market.stat,
        sport: game.sport,
        feat: null,
        alt: market.alt ? 1 : 0,
        yes: market.yes ? 1 : 0,
        milestone: market.milestone ? 1 : 0,
        main: market.main !== false,
      }, { paused: true });
      if (!Number.isFinite(decision?.pSide)) continue;
      const side = decision.side === 'under' ? 'under' : 'over';
      const option = (market.options || []).find(item => item.id === side) || over;
      if (!option) continue;
      rows.push({ game, market, option, decision, side, score: (decision.pSide || 0) + (starsFromEdge(decision.pSide - (decision.fairSide || decision.pSide)) || 0) });
    }
  }
  const byPlayer = new Map();
  for (const row of rows) {
    const key = normalizeAsk(row.market.player);
    const prev = byPlayer.get(key);
    if (!prev || row.score > prev.score) byPlayer.set(key, row);
  }
  let ranked = [...byPlayer.values()].sort((left, right) => right.score - left.score || String(left.market.player).localeCompare(String(right.market.player)));
  if (/\banother\b/.test(normalizeAsk(intent.text || '')) && ranked.length > 1) ranked = ranked.slice(1);
  ranked = ranked.slice(0, intent.player ? 1 : (intent.count || 3));
  if (!ranked.length) {
    const who = intent.player ? intent.player : 'that request';
    return {
      title: 'No live main line',
      summary: `No live main line is posted for ${who} yet. Their team is not on today's slate, or DraftKings has not posted a two-way main line.`,
      related: [],
    };
  }
  const related = ranked.map(row => cardFrom({
    est: row.decision.pSide,
    reason: row.decision.reason,
    stars: starsFromEdge((row.decision.pSide || 0) - (row.decision.fairSide || row.decision.pSide || 0)),
    verdict: 'watch',
  }, row.game, { market: row.market, option: row.option }, books, {
    playerProp: true,
    playerName: row.market.player,
    teamName: row.market.team,
    teamCode: row.market.teamCode,
    position: row.market.position || '',
    opponent: row.market.opponent,
    statLabel: row.market.statLabel || row.market.stat,
    side: row.side,
    playerCase: { support: [], risks: [], log: [] },
  })).filter(Boolean);
  const names = ranked.map(row => `${row.market.player} ${row.side === 'under' ? 'Under' : 'Over'} ${row.market.line} ${row.market.statLabel || row.market.stat}`);
  return {
    title: 'Player prop leans',
    summary: names.join('. '),
    modelLabel: 'Props model',
    modelProbability: ranked[0].decision.pSide,
    lean: true,
    badge: 'Lean',
    stars: related[0]?.stars ?? null,
    stack: related.length > 1,
    related,
    points: names,
  };
}

function rankAnswer(intent, games, books, ctx) {
  const slate = upcoming(games);
  const prepared = slate.map(game => prepare(game, books));
  let official = [];
  try {
    official = evaluateSlate(prepared, ctx);
  } catch {
    official = [];
  }
  const sides = gradedSides(prepared, ctx);
  const plays = intent.mode === 'underdog' || intent.mode === 'market' || intent.mode === 'value'
    ? sides : (official.length ? official : sides);
  const { chosen, lean } = rankIntent(intent, plays);
  if (!chosen.length) {
    const empty = intent.mode === 'underdog'
      ? 'No plus-money underdog on today’s board clears the flyer limit. Longshots past +250 are left off.'
      : 'Nothing on today’s board matches that filter at a DraftKings price.';
    return { title: 'No matching play', summary: empty, related: [], lean: false, note: '' };
  }
  const related = chosen.map(play => {
    const game = slate.find(item => String(item.id) === String(play.ev));
    const found = game && choosePosted(game, play.mk, play.side, play.mk === 'ml' ? null : Number(play.point));
    return found ? cardFrom(play, game, found, books) : null;
  }).filter(Boolean);
  if (!related.length) {
    return { title: 'Line not posted', summary: 'The model ranked a side, but DraftKings does not have that line posted.', related: [], lean: false };
  }
  const names = chosen.map(selectionName);
  const parlay = intent.mode === 'parlay';
  const odds = parlay ? combinedAmerican(chosen.map(priceOf).filter(price => price != null)) : null;
  const leanNote = parlay ? 'A leg of this parlay didn’t clear the strict Bet bar.' : intent.mode === 'pod' || intent.mode === 'sport' ? LOCK_NOTE : LEAN_NOTE;
  const title = intent.mode === 'underdog' ? 'Best underdog'
    : intent.mode === 'value' ? 'Best value'
      : intent.mode === 'market' ? `Best ${intent.market === 'ml' ? 'moneyline' : intent.market}`
        : intent.mode === 'sport' ? `Best ${String(intent.sport || '').toUpperCase()} play`
          : parlay ? `${chosen.length}-leg parlay`
            : intent.mode === 'top' ? `Top ${chosen.length} plays`
              : lean ? 'Best available lock' : 'Model play of the day';
  return {
    title,
    summary: parlay
      ? related.map((card) => describeMatchup(card)).filter(Boolean).join(' ') || names.join(' · ')
      : (describeMatchup(related[0]) || names[0]),
    modelLabel: 'Games model',
    modelProbability: chosen.length === 1 ? chosen[0].est : null,
    lean,
    badge: lean ? (intent.mode === 'pod' || intent.mode === 'sport' ? 'Best available lock' : 'Lean') : '',
    note: lean ? leanNote : '',
    stars: chosen[0]?.stars ?? null,
    stack: chosen.length > 1,
    ticket: parlay && Number.isFinite(odds) ? { odds, stake: null } : null,
    related,
    points: chosen.flatMap(play => {
      const game = slate.find(item => String(item.id) === String(play.ev));
      const found = game && choosePosted(game, play.mk, play.side, play.mk === 'ml' ? null : Number(play.point));
      const card = found ? cardFrom(play, game, found, books) : null;
      return [card ? describeMatchup(card) : selectionName(play), play.reason].filter(Boolean);
    }).slice(0, 6),
  };
}

export async function answerModelQuestion(question, { games = [], books = [], learn = {}, suspended = {}, loadPack = async () => null, player = '' } = {}) {
  const requestedLegs = explicitParlaySize(question);
  if (requestedLegs != null && (!Number.isInteger(requestedLegs) || requestedLegs < 2 || requestedLegs > MAX_PARLAY_LEGS)) {
    return { title: 'Choose a leg count', summary: 'Choose a 2- or 3-leg parlay.', related: [] };
  }
  let intent = parseAsk(question);
  if (!intent && player) {
    intent = { kind: 'rank', mode: 'props', market: 'prop', count: 1, player, sport: null };
  }
  if (!intent) return null;
  intent.text = question;
  const sports = new Set();
  if (intent.sport) sports.add(intent.sport);
  else if (intent.kind === 'lookup' && intent.market !== 'prop') {
    for (const team of teamsForAsk(question, games, null).teams) if (team.sport) sports.add(team.sport);
  } else {
    for (const game of upcoming(games)) if (game.sport) sports.add(game.sport);
  }
  const pack = await loadPack([...sports]);
  const ctx = { now: Date.now(), learn, specialists: pack, suspended, cal: learn.cal };
  if (intent.mode === 'props') return rankPropLeans(intent, games, books);
  if (intent.kind === 'lookup') return lookupAnswer(intent, games, books, ctx);
  return rankAnswer(intent, games, books, ctx);
}
