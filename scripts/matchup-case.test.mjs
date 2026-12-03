import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMatchupCase, describeMatchup } from '../dist/matchup-case.js';
import { buildMatchupEvidence } from '../dist/matchup-evidence.js';
import { renderMatchupCards } from '../dist/matchup-cards.js';
import { matchupStrength } from '../dist/model/specialists.js';

const BANNED = /posted a better price|sportsbooks quote every outcome|after margin is removed|market estimates reflect sportsbook prices|best available price|no-vig market estimate|Market signals/i;

function assertClean(lines) {
  for (const line of lines) assert.doesNotMatch(line, BANNED);
}

const books = [
  { id: 'draftkings', name: 'DraftKings', kind: 'sportsbook' },
  { id: 'betopenly', name: 'BetOpenly', kind: 'sportsbook' },
  { id: 'fanduel', name: 'FanDuel', kind: 'sportsbook' },
];

function game(extra = {}) {
  return {
    id: 'bos-mia', sport: 'nba', league: 'NBA', inPlay: false,
    startsAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    away: { name: 'Miami Heat', code: 'MIA', record: '18-12' },
    home: { name: 'Boston Celtics', code: 'BOS', record: '22-8' },
    markets: [{
      id: 'ml', type: 'moneyline', label: 'Moneyline',
      options: [
        { id: 'away', label: 'Miami Heat', odds: { draftkings: 140, betopenly: 145, fanduel: 138 } },
        { id: 'home', label: 'Boston Celtics', odds: { draftkings: -160, betopenly: -155, fanduel: -165 } },
      ],
    }],
    ...extra,
  };
}

function entry(overrides = {}) {
  const fixture = game();
  return {
    game: fixture,
    market: fixture.markets[0],
    option: fixture.markets[0].options[1],
    best: { book: books[0], odds: -160, decimal: 1.625 },
    modelProbability: 0.62,
    modelChances: { home: 0.62, away: 0.38 },
    elo: { home: 'BOS', away: 'MIA', homeElo: 1640, awayElo: 1580, homeCourt: 100, neutral: false },
    ...overrides,
  };
}

function recent(result, scoreFor, scoreAgainst, index) {
  return {
    id: `g${index}${result}`, result, scoreFor, scoreAgainst, side: 'home', opponent: 'Opponent',
    date: new Date(Date.now() - (index + 2) * 86_400_000).toISOString(),
  };
}

const context = {
  matched: true,
  detailsAvailable: true,
  event: { venue: 'TD Garden', startsAt: game().startsAt },
  prediction: { home: 0.64, away: 0.36 },
  teams: [
    {
      name: 'Miami Heat', requestedSide: 'away', side: 'away',
      records: [{ label: 'Overall', summary: '18-12' }, { label: 'Home', summary: '11-4' }, { label: 'Away', summary: '7-8' }],
      recent: [recent('W', 120, 110, 0), recent('W', 118, 109, 1), recent('W', 115, 108, 2), recent('W', 112, 111, 3), recent('L', 100, 114, 4)],
    },
    {
      name: 'Boston Celtics', requestedSide: 'home', side: 'home',
      records: [{ label: 'Overall', summary: '22-8' }, { label: 'Home', summary: '14-2' }, { label: 'Away', summary: '8-6' }],
      recent: [recent('W', 124, 108, 0), recent('W', 119, 111, 1), recent('W', 121, 109, 2), recent('L', 104, 110, 3), recent('W', 117, 112, 4)],
    },
  ],
  notes: [
    { type: 'injury', title: 'Jayson Tatum · Questionable', team: 'Boston Celtics', detail: 'ankle' },
    { type: 'injury', title: 'Bam Adebayo · Out', team: 'Miami Heat', detail: 'hip' },
  ],
};

test('matchup strength quotes stored Elo and skips teams the history has not rated', () => {
  const state = { R: { BOS: 1640, MIA: 1580 }, ls: { BOS: 2026, MIA: 2026 }, H: 100 };
  const rated = matchupStrength(state, 'nba', game());
  assert.equal(rated.homeElo, 1640);
  assert.equal(rated.awayElo, 1580);
  assert.equal(rated.homeCourt, 100);
  assert.equal(matchupStrength({ R: { BOS: 1640 }, ls: {}, H: 100 }, 'nba', game()), null);
});

test('matchup factors use records, home split, Elo, form, and opponent injuries', () => {
  const card = entry();
  const result = buildMatchupCase(card, context);
  const text = result.factors.join(' ');
  assert.match(text, /Boston Celtics are at home against Miami Heat at TD Garden/);
  assert.match(text, /win estimate for Boston Celtics is 62\.0%/);
  assert.match(text, /Elo rates Boston Celtics at 1640 and Miami Heat at 1580/);
  assert.match(text, /100 Elo points for home court/);
  assert.match(text, /2 point home scoring adjustment/);
  assert.match(text, /22-8 overall and 14-2 at home/);
  assert.match(text, /averaging 117\.0 scored and 110\.0 allowed/);
  assert.match(text, /Bam Adebayo \(Out, hip\)/);
  assert.match(result.risks.join(' '), /Jayson Tatum \(Questionable, ankle\)/);
  assert.match(result.risks.join(' '), /Miami Heat have won 4 of their last 5/);
  assert.doesNotMatch(result.risks.join(' '), /close enough that one swing/);
  assertClean(result.factors);
  assertClean(result.risks);
  assert.match(describeMatchup(card, context), /Boston Celtics are at home/);
  assert.doesNotMatch(describeMatchup(card, context), BANNED);
});

test('a model win estimate near 50–55% is called a close matchup', () => {
  const result = buildMatchupCase(entry({ modelProbability: 0.532, modelChances: { home: 0.532, away: 0.468 } }), context);
  assert.match(result.factors.join(' '), /53\.2%/);
  assert.match(result.risks.join(' '), /53\.2%.*close enough that one swing/);
  assertClean(result.factors);
  assertClean(result.risks);
});

test('a missing ESPN summary still talks about the game and never falls back to book filler', () => {
  const bare = {
    matched: true,
    detailsAvailable: false,
    teams: context.teams.map((team) => ({ ...team, recent: [] })),
    notes: [],
    event: { venue: 'TD Garden' },
  };
  const missing = buildMatchupCase(entry(), null);
  assert.match(missing.factors.join(' '), /22-8 overall/);
  assert.match(missing.factors.join(' '), /Elo rates Boston Celtics at 1640/);
  assert.match(missing.risks.join(' '), /ESPN matchup details are unavailable/);
  assertClean(missing.factors);
  assertClean(missing.risks);
  assert.doesNotMatch(`${missing.factors} ${missing.risks}`, /sportsbook|BetOpenly|DraftKings|vig/i);

  const summaryDown = buildMatchupCase(entry(), bare);
  assert.match(summaryDown.factors.join(' '), /14-2 at home/);
  assert.match(summaryDown.risks.join(' '), /has not published an injury report/);
  assert.match(summaryDown.risks.join(' '), /close to tipoff/);
  assertClean(summaryDown.factors);
  assertClean(summaryDown.risks);
});

test('player props use role, logs, and matchup context without inventing minutes', () => {
  const fixture = game();
  const prop = {
    game: fixture,
    market: { id: 'prop', type: 'player-prop', label: 'Jayson Tatum points 27.5', player: 'Jayson Tatum', stat: 'points', line: 27.5 },
    option: { id: 'over', label: 'Over 27.5', line: 27.5 },
    best: { book: books[0], odds: -115, decimal: 1.87 },
    modelProbability: 0.58,
    playerLog: [
      { value: 30, minutes: 36, opponent: 'Miami Heat' },
      { value: 24, minutes: 34, opponent: 'New York Knicks' },
      { value: 28, minutes: 35, opponent: 'Milwaukee Bucks' },
    ],
  };
  const propContext = {
    ...context,
    notes: [
      ...context.notes,
      { type: 'lineup', title: 'ESPN-listed starters', team: 'Boston Celtics', detail: 'Jayson Tatum, Jaylen Brown, Derrick White' },
    ],
  };
  const logged = buildMatchupCase(prop, propContext);
  assert.match(logged.factors.join(' '), /Jayson Tatum over 27\.5 points in Miami Heat at Boston Celtics/);
  assert.match(logged.factors.join(' '), /ESPN-listed starters for Boston Celtics/);
  assert.match(logged.factors.join(' '), /averaged 27\.3 points in 35\.0 minutes/);
  assert.match(logged.factors.join(' '), /Bam Adebayo/);
  assert.match(logged.factors.join(' '), /allowed 110\.4 points a game/);
  assert.doesNotMatch(logged.factors.join(' '), /usage/);
  assertClean(logged.factors);
  assertClean(logged.risks);

  const withoutLog = buildMatchupCase({ ...prop, playerLog: null }, propContext);
  assert.match(withoutLog.risks.join(' '), /minute and game log is not attached/);
  assert.doesNotMatch(withoutLog.factors.join(' '), /\d+\.\d+ minutes/);
  assert.match(withoutLog.factors.join(' '), /starters for Boston Celtics/);
  assertClean(withoutLog.factors);
  assertClean(withoutLog.risks);
});

test('the research card renders matchup factors and hides book-shopping filler', () => {
  const card = entry();
  const html = renderMatchupCards([card], {
    books,
    readContext: () => context,
    action: () => '',
  });
  assert.match(html, /Matchup factors/);
  assert.match(html, /Risk checks/);
  assert.match(html, /22-8 overall/);
  assert.match(html, /Bam Adebayo/);
  assert.match(html, /Jayson Tatum/);
  assert.match(html, />Model</);
  assert.match(html, /62%/);
  assert.match(html, /38%/);
  assert.doesNotMatch(html, /Market signals/);
  const panel = html.slice(html.indexOf('matchup-evidence'), html.indexOf('form-updates'));
  assert.doesNotMatch(panel, BANNED);
  assert.match(html, /DraftKings/);
  assert.match(html, /-160/);

  const evidence = buildMatchupEvidence(card, books);
  assert.deepEqual(evidence.supporting, []);
  assert.deepEqual(evidence.cautions, []);
  assert.ok(evidence.comparableCount >= 2);
});
