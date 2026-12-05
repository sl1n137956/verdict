import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { analyzeResearch } from '../dist/research.js';
import {
  buildConversationalReply, parseReplyFollowUp, renderConversationalReply, renderReplyPills, replySuggestions, shoppingBoilerplate, verdictHeading,
} from '../dist/chat-reply.js';

const chiefs = {
  id: 'kc-buf', sport: 'nfl', startsAt: '2026-12-03T01:20:00.000Z',
  away: { name: 'Kansas City Chiefs' },
  home: { name: 'Buffalo Bills' },
};

const moneyline = {
  game: chiefs,
  market: { id: 'ml', type: 'moneyline', label: 'Moneyline' },
  option: { id: 'away', label: 'Kansas City Chiefs', odds: { draftkings: -125, pinnacle: -122 } },
  best: { book: { id: 'draftkings', name: 'DraftKings' }, odds: -125 },
  modelProbability: 0.557,
  reason: 'Passed every strict check',
};

const total = {
  game: { ...chiefs, sport: 'nfl' },
  market: { id: 'total:38.5', type: 'total', label: 'Total', line: 38.5 },
  option: { id: 'over', label: 'Over 38.5', line: 38.5, odds: { draftkings: -115 } },
  best: { book: { id: 'draftkings', name: 'DraftKings' }, odds: -115 },
  modelProbability: 0.55,
};

const prop = {
  game: {
    id: 'dal-phi', sport: 'nfl', startsAt: '2026-12-03T01:20:00.000Z',
    away: { name: 'Dallas Cowboys' }, home: { name: 'Philadelphia Eagles' },
  },
  market: { id: 'prop:mahomes:1.5', type: 'player-prop', player: 'Patrick Mahomes', stat: 'passing touchdowns', line: 1.5 },
  option: { id: 'over', label: 'Patrick Mahomes Over 1.5', line: 1.5, odds: { draftkings: -115 } },
  best: { book: { id: 'draftkings', name: 'DraftKings' }, odds: -115 },
  modelProbability: 0.54,
};

const context = {
  matched: true,
  detailsAvailable: true,
  event: { venue: 'Highmark Stadium' },
  teams: [
    {
      name: 'Kansas City Chiefs', requestedSide: 'away',
      records: [{ label: 'Away', summary: '5-3' }, { label: 'Overall', summary: '10-4' }],
      recent: [
        { result: 'W', scoreFor: 27, scoreAgainst: 20, side: 'home', opponent: 'Raiders' },
        { result: 'W', scoreFor: 24, scoreAgainst: 17, side: 'away', opponent: 'Chargers' },
        { result: 'L', scoreFor: 17, scoreAgainst: 24, side: 'home', opponent: 'Broncos' },
        { result: 'W', scoreFor: 30, scoreAgainst: 21, side: 'away', opponent: 'Texans' },
        { result: 'W', scoreFor: 28, scoreAgainst: 14, side: 'home', opponent: 'Bengals' },
      ],
    },
    {
      name: 'Buffalo Bills', requestedSide: 'home',
      records: [{ label: 'Home', summary: '6-2' }],
      recent: [
        { result: 'L', scoreFor: 20, scoreAgainst: 27, side: 'home', opponent: 'Dolphins' },
        { result: 'W', scoreFor: 31, scoreAgainst: 24, side: 'away', opponent: 'Jets' },
      ],
    },
  ],
  notes: [
    { type: 'injury', title: 'Travis Kelce · Questionable', team: 'Kansas City Chiefs', detail: 'knee' },
    { type: 'news', title: 'Kelce is warming up on the side field' },
  ],
};

const shoppingAnswer = {
  title: 'Lean',
  summary: 'NFL rates this DraftKings price versus the no-vig fair line. Compare books before you bet.',
  points: ['Playable down to -135.', 'Break-even at the recorded price is 55.6%.', 'No-vig fair chance 55.7%.'],
  note: 'What price would qualify is -110, with 12 cents of room.',
  modelProbability: 0.557,
  lean: true,
  modelLabel: 'Games model',
};

test('game replies are conversational bubbles with visible recent form and a separate injury toggle', () => {
  const reply = buildConversationalReply({ answer: shoppingAnswer, entry: moneyline, entries: [moneyline], context });
  const html = renderConversationalReply(reply, { id: 4 });
  const open = renderConversationalReply(reply, { injuriesOpen: true });

  assert.match(html, /<strong>Chiefs ML is a modest lean at 55\.7%\.<\/strong>/);
  assert.match(html, /DraftKings has -125\./);
  assert.match(html, /<strong>Matchup:<\/strong> Kansas City Chiefs at Buffalo Bills, moneyline\./);
  assert.match(html, /<strong>Form:<\/strong> Chiefs went 4–1 in the last 5\. Bills went 1–1 in the last 2\./);
  assert.match(html, /<strong>Home\/Road:<\/strong> Chiefs are 5-3 on the road\. Bills are 6-2 at home\./);
  assert.match(html, /<summary>Injuries<\/summary>/);
  assert.match(html, /Travis Kelce<small>knee<\/small>/);
  assert.match(html, /<strong>Main risk:<\/strong>/);
  assert.match(html, /class="chat-reply chat-bubble"/);
  assert.match(html, /chat-recent-results/);
  assert.doesNotMatch(html, /Show more/);
  assert.equal(html.includes('chat-more'), false);
  assert.match(open, /data-matchup-panel="injuries" open/);
  assert.match(html, /form-result is-win/);
  assert.match(html, /Raiders<\/span><span class="form-score">27–20/);
  assert.equal(html.includes('matchup-card'), false);
  assert.equal(html.includes('research-pick'), false);
  assert.equal(html.includes('follow-up-chip'), false);
  assert.equal(html.includes('data-research-pick-toggle'), false);
  assert.equal(shoppingBoilerplate(html), false);
  assert.equal(/no-vig|break-even|compare books|sportsbook|playable down to|cents of room/i.test(html), false);
});

test('totals use a thin-lean takeaway and props do not invent player logs', () => {
  const over = buildConversationalReply({
    answer: { ...shoppingAnswer, modelProbability: 0.55, lean: true },
    entry: total,
    entries: [total],
    context,
  });
  const overHtml = renderConversationalReply(over);
  assert.match(overHtml, /<strong>Over 38\.5 is a thin lean, around 55%\.<\/strong>/);
  assert.match(overHtml, /DraftKings has it at -115\./);
  assert.equal(/no-vig|break-even|sportsbook/i.test(overHtml), false);

  const player = buildConversationalReply({
    answer: { lean: true, modelProbability: 0.54, summary: 'No-vig market estimate 54% from 6 sportsbooks.' },
    entry: prop,
    entries: [prop],
    context: { matched: true, detailsAvailable: true, teams: [], notes: [] },
  });
  const playerHtml = renderConversationalReply(player);
  assert.match(playerHtml, /Patrick Mahomes Over 1\.5 passing touchdowns is a thin lean, around 54%/);
  assert.match(playerHtml, /<strong>Matchup:<\/strong>/);
  assert.match(playerHtml, /<strong>Main risk:<\/strong>/);
  assert.match(playerHtml, /<strong>Tonight:<\/strong>/);
  assert.equal(playerHtml.includes('Volume / Role'), false);
  assert.equal(playerHtml.includes('Recent form'), false);
  assert.equal(/\d+% of snaps|snap share \d|4 of last 5/i.test(playerHtml), false);
  assert.equal(/no-vig|sportsbooks/i.test(playerHtml), false);

  const loggedEntry = {
    ...prop,
    playerName: 'Patrick Mahomes',
    statLabel: 'Passing yards',
    teamName: 'Kansas City Chiefs',
    playerCase: {
      support: [
        'Patrick Mahomes is listed as Quarterback for Kansas City Chiefs.',
        'Averaged 34.2 minutes over the last 5 games.',
        '4 of the last 5 games finished above 275.5 passing yards. Recent marks: 312, 298, 240, 301, 280.',
        'Away against Buffalo Bills.',
      ],
      risks: ['The game spread is 3.5 points toward Buffalo Bills. A margin that large can cut minutes if the game gets away.'],
      log: [
        { opponent: 'Raiders', value: 312, minutes: 35 },
        { opponent: 'Chargers', value: 298, minutes: 34 },
        { opponent: 'Broncos', value: 240, minutes: 33 },
        { opponent: 'Texans', value: 301, minutes: 34 },
        { opponent: 'Bengals', value: 280, minutes: 35 },
      ],
    },
  };
  const logged = buildConversationalReply({
    answer: { lean: true, modelProbability: 0.58 },
    entry: loggedEntry,
    entries: [loggedEntry],
    context: { matched: true, detailsAvailable: true, teams: [], notes: [] },
  });
  const loggedHtml = renderConversationalReply(logged);
  assert.match(loggedHtml, /<strong>Player:<\/strong> Patrick Mahomes Over 1\.5 Passing yards/);
  assert.match(loggedHtml, /<strong>Volume \/ Role:<\/strong> .*34\.2 minutes/);
  assert.match(loggedHtml, /<strong>Form:<\/strong> 4 of the last 5 games finished above/);
  assert.match(loggedHtml, /<strong>Matchup:<\/strong>/);
  assert.match(loggedHtml, /<strong>Risk:<\/strong> The game spread is 3\.5/);
  assert.equal(loggedHtml.includes('Show more'), false);
  assert.equal(/posted a better price|after margin is removed|sportsbooks quote|break-even|no-vig|\bedge\b/i.test(loggedHtml), false);
});

test('reply pills sit on the suggestion data and follow the active side', () => {
  const starters = replySuggestions({ empty: true });
  assert.deepEqual(starters.map(pill => pill.label), [
    'Play of the day', 'Best underdog', 'Best spread', 'Best player prop', 'Best play tonight',
  ]);

  const totalPills = replySuggestions({ entry: total });
  assert.deepEqual(totalPills.map(pill => pill.label), [
    'Is Over 38.5 still live', 'Check the spread', 'Risk vs reward', 'Best play tonight', 'All ideas',
  ]);
  assert.equal(totalPills[0].kind, 'live');
  assert.equal(totalPills[0].gameId, 'kc-buf');
  assert.equal(totalPills[1].kind, 'spread');

  const spread = {
    ...moneyline,
    market: { id: 'spread:3.5', type: 'spread', line: 3.5 },
    option: { ...moneyline.option, id: 'away', line: 3.5, label: 'Kansas City Chiefs +3.5' },
  };
  const spreadPills = replySuggestions({ entry: spread });
  assert.equal(spreadPills[1].label, 'Check the moneyline');
  assert.match(spreadPills[0].label, /Chiefs \+3\.5/);

  const propPills = replySuggestions({ entry: prop });
  assert.deepEqual(propPills.map(pill => pill.label), [
    'Another player prop', 'Show all NFL props', 'Best player prop', 'Best play tonight', 'All ideas',
  ]);
  assert.equal(propPills.some(pill => /value/i.test(pill.label)), false);
  assert.notEqual(propPills[0].label, totalPills[0].label);

  const html = renderReplyPills(totalPills);
  assert.match(html, /class="chat-pill"/);
  assert.match(html, /data-ask="Is Over 38\.5 still live"/);
  assert.match(html, /data-follow-kind="live"/);
  assert.match(html, /data-ask="All ideas"/);
  assert.equal(parseReplyFollowUp('Is Over 38.5 still live'), 'live');
  assert.equal(parseReplyFollowUp('Risk vs reward'), 'risk');
  assert.equal(parseReplyFollowUp('All ideas'), 'ideas');
  assert.equal(parseReplyFollowUp('Best play tonight'), null);
});

test('the Verdict chat template keeps pills above the composer and out of pick cards', () => {
  const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const research = source.slice(source.indexOf('function research('), source.indexOf('function scrollChat'));
  const suggestions = research.indexOf('id="chat-suggestions"');
  const form = research.indexOf('id="research-form"');
  assert.ok(suggestions > -1 && form > suggestions);
  assert.equal(research.includes('renderMatchupCards'), false);
  assert.equal(research.includes('matchup-card'), false);
  const reply = source.slice(source.indexOf('function chatReply'), source.indexOf('function chatTurn'));
  assert.match(reply, /renderConversationalReply/);
  assert.equal(reply.includes('renderMatchupCards'), false);
  const css = readFileSync(new URL('../dist/chat.css', import.meta.url), 'utf8');
  assert.equal(css.includes('dashed'), false);
});

test('matchup bubbles show the league, model price limit, with suggestions rendered separately', () => {
  const entry = { ...moneyline, modelProbability: .54, playableText: 'Playable down to -135' };
  const heading = verdictHeading({ lean: true }, entry);
  const html = renderConversationalReply(heading, { league: 'NFL' });
  assert.match(html, /class="chat-reply-league">NFL/);
  assert.match(html, /Price limit/);
  assert.match(html, /worse than <strong>-135<\/strong>/);
  assert.match(html, /above <strong>57.4¢<\/strong> before fees/);
  assert.doesNotMatch(html, /data-follow-kind/);
  assert.match(renderReplyPills(replySuggestions({ entry })), /data-follow-kind="spread"/);
});

test('the Today’s games starter renders a schedule without betting-lookup copy', () => {
  const now = Date.parse('2026-12-04T20:00:00Z');
  const game = { ...chiefs, startsAt: '2026-12-04T21:00:00Z', date: '2026-12-04', time: '4:00 PM ET', league: 'NFL', inPlay: true };
  const query = 'Show today’s games';
  const render = games => renderConversationalReply(buildConversationalReply({ answer: analyzeResearch(query, { games, now }) }));
  const html = render([game, { ...game, away: { name: 'Miami Dolphins' }, inPlay: false }]);
  assert.match(html, /Matchups on the board/);
  assert.match(html, /<li>Kansas City Chiefs vs Buffalo Bills · NFL · In play<\/li>/);
  assert.match(html, /<li>Miami Dolphins vs Buffalo Bills · NFL · 2026-12-04, 4:00 PM ET<\/li>/);
  assert.doesNotMatch(html, /posted line/);
  assert.match(render([]), /No games on the loaded board/);
});

test('a matchup breakdown shows form without presenting a betting selection', () => {
  const reply = buildConversationalReply({ answer: { matchup: chiefs }, context });
  assert.equal(reply.lead, 'Kansas City Chiefs at Buffalo Bills');
  assert.match(reply.bullets.find(point => point.head === 'Recent form').text, /Chiefs went 4–1/);
  assert.equal(reply.price, undefined);
});
