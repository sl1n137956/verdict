import { analyzeFollowUp, liveBestPrice, liveConsensus } from './live-analysis.js';
import { gameOnLocalDay, resolveQuestionDay } from './local-day.js';
import { researchMath } from './research-math.js';
import { researchParlay } from './research-parlay.js';
import { researchPicks } from './research-picks.js';
import { includeQuotedStake, inferResearchQuestion, priorPayoutQuote } from './research-conversation.js';

const sportTerms = {
  nba: /\b(?:nba|pro basketball)\b/,
  nfl: /\b(?:nfl|american football)\b/,
  mlb: /\b(?:mlb|baseball)\b/,
  nhl: /\b(?:nhl|hockey)\b/,
  soccer: /\b(?:soccer|premier league|epl|mls|la liga|bundesliga|serie a|ligue 1|champions league)\b/,
  ncaaf: /\b(?:ncaaf|college football|cfb)\b/,
  ncaab: /\b(?:ncaab|college basketball|college hoops)\b/,
  wnba: /\bwnba\b/,
  mma: /\b(?:mma|ufc)\b/,
  tennis: /\b(?:tennis|atp|wta)\b/,
};
const dailyLeagues = Object.keys(sportTerms);
const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

function normalize(value) {
  return String(value ?? '').toLowerCase().replace(/[’']/g, '').replace(/[-–—]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function researchScope(question, selectedSport, previousScope) {
  const query = normalize(question);
  if (/\b(?:any sport|all sports|every sport|across (?:all )?sports|cross sport|any league)\b/.test(query)) {
    return Object.keys(sportTerms);
  }
  const exact = Object.entries(sportTerms).filter(([, pattern]) => pattern.test(query)).map(([sport]) => sport);
  if (exact.length) return exact;
  if (/^(?:(?:give|show|find) me |(?:whats|what is) )?(?:the )?(?:lock|pick|best bet) of the (?:day|night)[?.!]*$/.test(query)) {
    return [...new Set([selectedSport, ...dailyLeagues].filter(Boolean))];
  }
  if (/\b(?:basketball|football)\b/.test(query)) {
    if (query.includes('basketball')) return [['wnba', 'ncaab'].includes(selectedSport) ? selectedSport : 'nba'];
    if (selectedSport !== 'soccer') return [selectedSport === 'ncaaf' ? 'ncaaf' : 'nfl'];
  }
  if (previousScope?.length && query.split(' ').length <= 12 && /^(?:and\b|what about\b|same\b|how about\b|(?:make|change) (?:it|that)\b|(?:what|how much) (?:would|does|do|will) (?:it|that|i)\b|(?:what )?if i (?:put|bet|risk|stake)\b|\$[0-9])/.test(query)) {
    return previousScope;
  }
  return selectedSport ? [selectedSport] : [];
}

export function easternDay(time = Date.now(), offset = 0) {
  const parts = Object.fromEntries(dateFormat.formatToParts(time).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + offset)).toISOString().slice(0, 10);
}

export function questionDay(question, now = Date.now(), timeZone) {
  return resolveQuestionDay(question, now, timeZone)?.date ?? null;
}

const definitions = [
  [/\b(?:same game parlay|sgp)\b/, 'Same-game parlay', 'A same-game parlay combines multiple outcomes from one matchup. The sportsbook sets a combined price that accounts for how the legs can affect each other.'],
  [/\bparlays?\b/, 'Parlay', 'A parlay combines several selections. A winning ticket generally requires every leg to win, subject to the sportsbook’s push and void rules. For a simple practice calculation, multiply the decimal prices to estimate the return including stake.'],
  [/\bmoneylines?\b/, 'Moneyline', 'A moneyline is a price on the winner. A three-way market also offers a draw. Check whether the market settles at regulation or includes overtime.'],
  [/\b(?:spread|puck line|run line|handicap)\b/, 'Spread', 'A point spread applies a handicap to the result. A team at −3.5 must win by four or more. A team at +3.5 covers with a win or a loss by three or fewer. Whole-number lines can push.'],
  [/\b(?:over under|totals|game total)\b/, 'Total', 'A total compares the combined score to the line. Over 220.5 wins at 221 or more. Under 220.5 wins at 220 or less. Whole-number totals can push.'],
  [/\b(?:vig|juice|book margin)\b/, 'Sportsbook margin', 'The margin is the amount the implied probabilities exceed 100% across the outcomes of a market. The no-vig calculation divides each implied probability by that total.'],
  [/\b(?:hedg(?:e|ing)|hedge)\b/, 'Hedging a wager', 'A hedge is a second position that offsets part of an existing exposure. It can reduce possible losses and also reduce the original position’s best outcome. Exact calculations require both prices and the original stake.'],
  [/\b(?:push|void)\b/, 'Push or void', 'A push usually happens when the result lands exactly on a whole-number line. A void can occur when the event or market does not meet settlement rules. Singles are typically refunded and a parlay leg may be removed, depending on the sportsbook.'],
];

function explainTerm(question) {
  const query = normalize(question);
  if (!/^(?:what (?:is|are)|whats|how (?:does|do)|explain|define|what does|meaning of)\b/.test(query)
    || /\b(?:make|build|create|find|best|good|safer|today|tonight|current|for|on|vs|at)\b/.test(query)) return null;
  const term = definitions.find(([pattern]) => pattern.test(query));
  return term ? { title: term[1], summary: term[2], points: [], related: [] } : null;
}

function listSchedule(question, { games, now }) {
  const query = normalize(question);
  const wantsGames = /\b(?:what(?:s| are)? (?:games|on|playing)|who(?:s| is) playing|(?:show|list)(?: me)? (?:the )?(?:games|slate|schedule)|(?:today|tonight|tomorrow)s (?:games|slate)|(?:games|slate|schedule) (?:today|tonight|tomorrow)|(?:whats|what is) the slate)\b/.test(query);
  if (!wantsGames || /\b(?:parlay|lock|pick|favorite|underdog|moneyline|spread|total)\b/.test(query)) return null;
  const day = resolveQuestionDay(question, now);
  const date = day?.date;
  const active = games.filter(game => (!day || gameOnLocalDay(game, day.date, day.timeZone)) && game.status !== 'Started');
  return {
    title: date ? 'Matchups on the board' : 'Current matchups',
    summary: active.length ? 'These matchups have sportsbook prices in the loaded OddsLink snapshot.' : 'No priced matchups matched that request on the loaded OddsLink board.',
    points: active.slice(0, 10).map(game => `${game.away.name} vs ${game.home.name} · ${game.league} · ${game.inPlay ? 'In play' : `${game.date}, ${game.time}`}`),
    related: [],
  };
}

export function answerWithoutOdds(question, previousAnswer, interpretation) {
  if (interpretation?.teamOnly) {
    const { name, sport } = interpretation.teams[0];
    return {
      title: name,
      summary: 'What would you like to see? I can check the moneyline, spread, or game total, or break down the matchup.',
      clarifyTeam: name,
      clarifySport: sport,
      related: [],
    };
  }
  return researchMath(question, { previousAnswer })
    ?? (!interpretation?.teams?.length && !interpretation?.ambiguity?.length ? explainTerm(question) : null);
}

function teamKey(name) {
  return String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function requestedTeamResponse(interpretation, games, date) {
  const alternatives = interpretation?.ambiguity;
  if (alternatives?.length) {
    return {
      title: 'Which team did you mean?',
      summary: `I found more than one match. Did you mean ${alternatives.join(' or ')}?`,
      points: [], related: [],
    };
  }
  const missing = (interpretation?.teams ?? []).filter(({ name, sport }) =>
    !games.some(game => sport === game.sport && [game.away.name, game.home.name].some(team => teamKey(team) === teamKey(name))));
  if (!missing.length) return null;
  const teams = missing.map(({ name }) => name).join(' and ');
  return {
    title: missing.length === 1 ? `${teams} odds unavailable` : 'Matchup odds unavailable',
    summary: `I understood the question as asking about ${teams}. The free OddsLink board has no priced matchup for ${missing.length === 1 ? 'that team' : 'those teams'}${date ? ' on the requested day' : ' in the latest snapshot'}.`,
    points: [], related: [], marketData: true,
  };
}

export function analyzeResearch(question, { games = [], books = [], previousAnswer, interpretation, now = Date.now() } = {}) {
  const offline = answerWithoutOdds(question, previousAnswer, interpretation);
  if (offline) return offline;
  const previousTicket = previousAnswer?.ticket;
  const previousSports = [...new Set((previousAnswer?.related ?? []).map(({ game }) => game.sport))];
  const namedSports = researchScope(question);
  const sports = namedSports.length ? namedSports
    : interpretation?.sports?.length ? interpretation.sports : researchScope(question, undefined, previousSports);
  const eligible = sports.length ? games.filter(game => sports.includes(game.sport)) : games;
  const data = { games: eligible, books, now };
  const day = resolveQuestionDay(question, now);
  const date = day?.date;
  const scoped = day ? eligible.filter(game => gameOnLocalDay(game, day.date, day.timeZone)) : eligible;
  const revision = previousTicket && /^(?:make|change) (?:it|that)(?: a| to)? \b/i.test(question.trim()) && /\blegs?\b/i.test(question)
    ? `Build a parlay — ${question} at ${previousTicket.book.name}${previousTicket.stake ? ` for $${previousTicket.stake}` : ''}`
    : question;
  const unavailable = requestedTeamResponse(interpretation, scoped, date);
  if (unavailable) return unavailable;
  const lookup = inferResearchQuestion(question, { previousAnswer });
  const priorQuote = priorPayoutQuote(question, previousAnswer);
  const liveGames = priorQuote ? scoped.filter(game => game.id === priorQuote.entry.game.id) : scoped;
  if (priorQuote && !liveGames.length) return {
    title: 'Previous price unavailable',
    summary: 'That matchup is off the current odds board. Ask about a listed matchup for a current payout estimate.',
    points: [], related: [], marketData: true,
  };
  const answer = researchParlay(revision, { games: scoped, books }, { now })
    ?? researchPicks(question, data, { liveBestPrice, liveConsensus })
    ?? listSchedule(question, data)
    ?? analyzeFollowUp(lookup, { games: liveGames, books, previousAnswer });
  return includeQuotedStake(lookup, answer);
}
