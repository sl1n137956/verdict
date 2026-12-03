import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { renderMatchupCards, setPickExpanded } from '../dist/matchup-cards.js';
import { answerModelQuestion, parseAsk } from '../dist/model/ask.js';
import {
  clearPlayerPropCache, clearPlayerPropClientCache, eventsFromScoreboard, fetchPlayerGameLog, fetchPlayerProps,
  gamesFromPropBoard, groupPlayerProps, loadPlayerProps, mainLinesFromPropItems, playerResearchNotes,
  propPickList, propScoreboardUrl, ratePropPick, shapePropBoard, toPropEntry,
} from '../dist/player-props.js';

const BANNED = [
  /posted a better price/i,
  /sportsbooks quote/i,
  /after margin is removed/i,
  /market estimates reflect sportsbook prices/i,
  /polymarket/i,
  /kalshi/i,
];

function quote(athleteId, name, line, price) {
  return {
    athlete: { $ref: `https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons/2027/athletes/${athleteId}` },
    type: { name },
    odds: { american: { value: String(price) }, total: { value: String(line) } },
    current: { target: { value: line, displayValue: String(line) } },
    lastUpdated: '2026-12-03T13:01Z',
  };
}

const startsAt = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();

function scoreboard() {
  return {
    events: [{
      id: '401910086',
      competitions: [{
        id: '401910086',
        date: startsAt,
        status: { type: { state: 'pre', name: 'STATUS_SCHEDULED', description: 'Scheduled' } },
        competitors: [
          { homeAway: 'away', team: { id: '27', displayName: 'Washington Wizards', abbreviation: 'WSH' }, record: '5-15' },
          { homeAway: 'home', team: { id: '14', displayName: 'Miami Heat', abbreviation: 'MIA' }, record: '13-7' },
        ],
        odds: [{
          provider: { id: '100', name: 'DraftKings', displayName: 'DraftKings' },
          pointSpread: { home: { close: { line: '-10.5' } }, away: { close: { line: '+10.5' } } },
        }],
      }],
    }],
  };
}

function roster(id, athletes) {
  return { athletes };
}

test('prop feeds keep one two-way main line and drop alternates, milestones, and yes markets', () => {
  const items = [
    quote('4066261', 'Total Points', 18.5, -115),
    quote('4066261', 'Total Points', 18.5, -105),
    quote('4066261', 'Total Points', 24.5, -190),
    quote('4066261', 'Total Points', 24.5, 160),
    quote('4066261', 'Points Milestones', 20, -140),
    quote('4066261', 'To Record a Double Double', 0.5, -120),
    quote('4066261', 'Total Points - 1st Quarter', 6.5, -110),
    quote('4066261', 'Total Points - 1st Quarter', 6.5, -110),
    quote('999', 'Yes Points', 15, -130),
    quote('3032977', 'Total Rebounds', 8.5, -110),
    quote('3032977', 'Total Rebounds', 8.5, -110),
    quote('4426795', 'Total Rushing Yards (incl. overtime)', 38.5, -115),
    quote('4426795', 'Total Rushing Yards (incl. overtime)', 38.5, -105),
    quote('4426795', 'Total Rushing Yards (incl. overtime)', 48.5, -190),
    quote('4426795', 'Total Rushing Yards (incl. overtime)', 48.5, 160),
    { athlete: { $ref: 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/athletes/4426795' }, type: { name: 'Total Rushing Yards (incl. overtime)' }, current: { target: { value: 60.5 } } },
  ];
  const lines = mainLinesFromPropItems(items);
  assert.equal(lines.length, 3);
  const points = lines.find(line => line.stat === 'points');
  const rebounds = lines.find(line => line.stat === 'rebounds');
  assert.equal(points.line, 18.5);
  assert.equal(points.main, true);
  assert.equal(points.alt, 0);
  assert.equal(points.yes, 0);
  assert.equal(points.milestone, 0);
  assert.equal(points.book, 'draftkings');
  assert.equal(rebounds.line, 8.5);
  const rushing = lines.find(line => line.stat === 'rushing_yards');
  assert.equal(rushing.line, 38.5);
  assert.equal(rushing.over, -115);
  assert.equal(lines.some(line => line.line === 24.5 || line.line === 20 || line.line === 6.5 || line.line === 48.5 || line.line === 60.5), false);
});

test('a milestone price can correct a reversed over/under pair', () => {
  const items = [
    quote('6475', 'Total Points', 13.5, -101),
    quote('6475', 'Total Points', 13.5, -126),
    quote('6475', 'Points Milestones', 14, -125),
  ];
  const [line] = mainLinesFromPropItems(items);
  assert.equal(line.over, -126);
  assert.equal(line.under, -101);
});

test('the props endpoint shapes ESPN DraftKings props and leaves out unnamed or inactive players', async () => {
  const events = eventsFromScoreboard(scoreboard(), 'nba');
  assert.equal(events.length, 1);
  assert.equal(events[0].providerId, '100');
  const items = [
    quote('4066261', 'Total Points', 18.5, -115),
    quote('4066261', 'Total Points', 18.5, -105),
    quote('4066261', 'Total Points', 24.5, -220),
    quote('4066261', 'Total Points', 24.5, 180),
    quote('111', 'Total Assists', 6.5, -110),
    quote('111', 'Total Assists', 6.5, -110),
    quote('222', 'Total Points', 12.5, -110),
    quote('222', 'Total Points', 12.5, -110),
  ];
  const board = shapePropBoard({
    sport: 'nba',
    events,
    propsByEvent: { 401910086: items },
    rosters: {
      14: roster('14', [
        { id: '4066261', displayName: 'Bam Adebayo', position: { displayName: 'Center' }, status: { type: 'active', name: 'Active' } },
        { id: '111', displayName: 'Tyler Herro', position: { displayName: 'Guard' }, status: { type: 'active', name: 'Active' }, injuries: [{ status: 'Out', shortComment: 'Ankle.' }] },
      ]),
      27: roster('27', []),
    },
    fetchedAt: '2026-12-03T13:05:00.000Z',
  });
  assert.equal(board.source, 'ESPN');
  assert.equal(board.book, 'DraftKings');
  assert.equal(board.props.length, 1);
  assert.equal(board.props[0].player, 'Bam Adebayo');
  assert.equal(board.props[0].line, 18.5);
  assert.equal(board.props[0].team, 'Miami Heat');
  assert.equal(board.props[0].opponent, 'Washington Wizards');
  assert.equal(board.props[0].alt, 0);
  assert.equal(board.props.some(prop => prop.player === 'Tyler Herro' || prop.athleteId === '222'), false);
  assert.equal(JSON.stringify(board).includes('polymarket'), false);
  assert.equal(JSON.stringify(board).includes('kalshi'), false);

  clearPlayerPropCache();
  const requests = [];
  const loaded = await loadPlayerProps({
    sport: 'nba',
    now: Date.now(),
    fetch: async (url) => {
      requests.push(String(url));
      const href = String(url);
      if (href.includes('/scoreboard')) return jsonResponse(scoreboard());
      if (href.includes('/teams/14/roster')) {
        return jsonResponse({
          athletes: [
            { id: '4066261', displayName: 'Bam Adebayo', position: { displayName: 'Center' }, status: { name: 'Active', type: 'active' } },
            { id: '111', displayName: 'Tyler Herro', position: { displayName: 'Guard' }, status: { name: 'Out', type: 'out' }, injuries: [{ status: 'Out', shortComment: 'Ankle.' }] },
          ],
        });
      }
      if (href.includes('/roster')) return jsonResponse({ athletes: [] });
      if (href.includes('/propBets')) return jsonResponse({ count: items.length, pageCount: 1, items });
      return jsonResponse({}, 404);
    },
  });
  assert.equal(loaded.props.length, 1);
  assert.equal(loaded.props[0].player, 'Bam Adebayo');
  assert.equal(loaded.props[0].line, 18.5);
  assert.ok(requests.some(url => url.includes('/scoreboard') && !url.includes('dates=')));
  assert.ok(requests.some(url => url.includes('/propBets') && url.includes('limit=500')));
  assert.ok(requests.some(url => url.includes('/teams/14/roster')));
  assert.equal(requests.some(url => url.includes('/athletes/4066261')), false);
  assert.ok(requests.length < 40);
  assert.equal(requests.some(url => /polymarket|kalshi/i.test(url)), false);
});

test('nfl prop names that include overtime stay on the main-line list', () => {
  const names = [
    ['Total Passing Yards (incl. overtime)', 'passing_yards'],
    ['Total Pass Completions (incl. overtime)', 'completions'],
    ['Total Passing Touchdowns (incl. overtime)', 'passing_touchdowns'],
    ['Total Carries (incl. overtime)', 'carries'],
    ['Total Rushing Yards (incl. overtime)', 'rushing_yards'],
    ['Total Receiving Yards (incl. overtime)', 'receiving_yards'],
    ['Total Receptions (incl. overtime)', 'receptions'],
  ];
  for (const [name, stat] of names) {
    const lines = mainLinesFromPropItems([
      quote('12483', name, 215.5, -110),
      quote('12483', name, 215.5, -110),
    ]);
    assert.equal(lines.length, 1, name);
    assert.equal(lines[0].stat, stat, name);
    assert.equal(lines[0].line, 215.5);
  }
  const bare = (line) => ({
    athlete: { $ref: 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/athletes/4430737' },
    type: { name: 'Total Rushing Yards (incl. overtime)' },
    current: { target: { value: line } },
  });
  const posted = mainLinesFromPropItems([bare(39.5), bare(39.5)]);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].line, 39.5);
  assert.equal(posted[0].over, null);
  assert.equal(mainLinesFromPropItems([bare(39.5), bare(39.5), bare(49.5), bare(49.5)]).length, 0);
});

test('the current nfl week board keeps a game inside the next three days', () => {
  const board = scoreboard();
  board.events[0].competitions[0].date = new Date(Date.now() + 70 * 60 * 60 * 1000).toISOString();
  assert.equal(eventsFromScoreboard(board, 'nfl').length, 1);
  board.events[0].competitions[0].date = new Date(Date.now() + 120 * 60 * 60 * 1000).toISOString();
  assert.equal(eventsFromScoreboard(board, 'nfl').length, 0);
  assert.equal(propScoreboardUrl('nfl').includes('dates='), false);
  assert.match(propScoreboardUrl('nfl'), /\/football\/nfl\/scoreboard/);
});

test('loadPlayerProps stays under 40 fetch calls', async () => {
  clearPlayerPropCache();
  const athletes = [
    ...Array.from({ length: 30 }, (_, index) => ({
      id: String(5000 + index),
      displayName: `Player ${index}`,
      position: { displayName: 'Guard' },
      status: { name: 'Active', type: 'active' },
    })),
    ...[1, 2, 3, 4].map(page => ({
      id: `${page}01`,
      displayName: `Page ${page}`,
      position: { displayName: 'Guard' },
      status: { name: 'Active', type: 'active' },
    })),
  ];
  const games = {
    events: Array.from({ length: 8 }, (_, index) => ({
      id: String(9000 + index),
      competitions: [{
        id: String(9000 + index),
        date: new Date(Date.now() + (index + 2) * 60 * 60 * 1000).toISOString(),
        status: { type: { state: 'pre', name: 'STATUS_SCHEDULED', description: 'Scheduled' } },
        competitors: [
          { homeAway: 'away', team: { id: String(300 + index), displayName: `Away ${index}`, abbreviation: 'AW' } },
          { homeAway: 'home', team: { id: String(400 + index), displayName: `Home ${index}`, abbreviation: 'HM' } },
        ],
        odds: [{ provider: { id: '100', name: 'DraftKings' }, pointSpread: { home: { close: { line: '-3.5' } } } }],
      }],
    })),
  };
  const requests = [];
  const loaded = await loadPlayerProps({
    sport: 'nba',
    fetch: async (url) => {
      requests.push(String(url));
      const href = String(url);
      if (href.includes('/scoreboard')) return jsonResponse(games);
      if (href.includes('/roster')) return jsonResponse({ athletes });
      if (href.includes('/propBets')) {
        const page = Number(new URL(href).searchParams.get('page') || '1');
        const id = `${page}01`;
        return jsonResponse({
          count: 8000,
          pageCount: 40,
          items: [quote(id, 'Total Points', 15.5, -110), quote(id, 'Total Points', 15.5, -110)],
        });
      }
      return jsonResponse({ id: '9', displayName: 'Should Not Be Fetched' });
    },
  });
  assert.ok(requests.length < 40, `made ${requests.length} fetches`);
  assert.ok(requests.length <= 35, `made ${requests.length} fetches`);
  assert.equal(requests.some(url => url.includes('/athletes/')), false);
  assert.equal(requests.some(url => /[?&]page=5(?:&|$)/.test(url)), false);
  assert.ok(loaded.props.length > 0);
  assert.ok(loaded.props.length <= 30 * 4);
});

test('player research stays on the player case and skips price boilerplate', () => {
  const prop = {
    player: 'Bam Adebayo', team: 'Miami Heat', teamRecord: '13-7', opponent: 'Washington Wizards',
    home: true, homeName: 'Miami Heat', away: 'Washington Wizards', position: 'Center',
    statLabel: 'Points', line: 18.5, side: 'over', spread: -10.5,
    injury: { status: 'Questionable', detail: 'Knee soreness.' },
  };
  const now = Date.now();
  const rows = Array.from({ length: 6 }, (_, index) => ({
    starts: now - (index + 2) * 86400000,
    value: 16 + index,
    minutes: 34,
    fga: 14,
    home: index % 2 === 0,
    h2h: false,
    opponent: 'Atlanta Hawks',
    result: 'W',
  }));
  const notes = playerResearchNotes({ prop, rows, logLoaded: true });
  const text = [...notes.support, ...notes.risks].join('\n');
  assert.match(text, /listed as Center/);
  assert.match(text, /minutes/);
  assert.match(text, /field-goal attempts/);
  assert.match(text, /Questionable/);
  assert.match(text, /spread is 10.5/);
  assert.match(text, /small sample/);
  for (const pattern of BANNED) assert.doesNotMatch(text, pattern);
  assert.equal(notes.log.length, 5);
});

test('player prop cards use the Verdict pick card and stay collapsed until opened', () => {
  const prop = shapePropBoard({
    sport: 'nba',
    events: eventsFromScoreboard(scoreboard(), 'nba'),
    propsByEvent: {
      401910086: [
        quote('4066261', 'Total Points', 18.5, -115),
        quote('4066261', 'Total Points', 18.5, -105),
      ],
    },
    rosters: {
      14: roster('14', [{ id: '4066261', displayName: 'Bam Adebayo', position: { displayName: 'Center' }, status: { name: 'Active' } }]),
      27: roster('27', []),
    },
    fetchedAt: '2026-12-03T13:05:00.000Z',
  }).props[0];
  const read = ratePropPick(prop, []);
  const entry = toPropEntry(prop, read, {
    notes: playerResearchNotes({ prop: { ...prop, side: read.side }, rows: [], logLoaded: false }),
  });
  const collapsed = renderMatchupCards([entry], {
    books: [], readContext: () => null, action: () => '', followUps: true, panels: new Set(),
    disclose: (research) => research,
  });
  assert.match(collapsed, /matchup-card is-chat-result is-pick-compact/);
  assert.doesNotMatch(collapsed, /is-expanded/);
  assert.match(collapsed, /aria-expanded="false"/);
  assert.match(collapsed, /hidden inert/);
  assert.match(collapsed, /Bam Adebayo/);
  assert.match(collapsed, /Over 18\.5|Under 18\.5/);
  assert.match(collapsed, /verdict-strength/);
  assert.match(collapsed, /\/5/);
  assert.match(collapsed, /Model/);
  assert.match(collapsed, /data-ask="[^"]*Recent form|Recent form/);
  assert.match(collapsed, /Minutes and role/);
  assert.match(collapsed, /Injury check/);
  assert.match(collapsed, /Matchup research/);
  assert.match(collapsed, /Risk checks/);
  assert.doesNotMatch(collapsed, /data-follow-kind/);
  assert.doesNotMatch(collapsed, /Compare books/);
  const research = collapsed.slice(collapsed.indexOf('<h3>Matchup research</h3>'));
  for (const pattern of BANNED) assert.doesNotMatch(research, pattern);

  const expanded = renderMatchupCards([entry], {
    books: [], readContext: () => null, action: () => '', followUps: true, panels: new Set(['0:open']),
    disclose: (researchText) => researchText,
  });
  assert.match(expanded, /is-pick-compact is-expanded/);
  assert.match(expanded, /aria-expanded="true"/);
  assert.doesNotMatch(expanded, /hidden inert/);

  const more = { hidden: true, inert: true };
  const buttons = [];
  const card = {
    className: 'matchup-card is-chat-result is-pick-compact',
    classList: classList(),
    attributes: { 'aria-label': 'Bam Adebayo Points research' },
    getAttribute(name) { return this.attributes[name]; },
    querySelector(selector) {
      if (selector === '.research-pick-more') return more;
      if (selector === '.matchup-details-cue') return buttons[1];
      return null;
    },
    querySelectorAll(selector) {
      assert.equal(selector, '[data-research-pick-toggle]');
      return buttons;
    },
  };
  buttons.push(button(card, 'matchup-card-hit'), button(card, 'matchup-details-cue'));
  setPickExpanded(card, true);
  assert.equal(card.classList.contains('is-expanded'), true);
  assert.equal(more.hidden, false);
  assert.equal(more.inert, false);
  assert.equal(buttons[0].getAttribute('aria-expanded'), 'true');
  assert.equal(buttons[1].textContent, 'Hide details');
  setPickExpanded(card, false);
  assert.equal(card.classList.contains('is-expanded'), false);
  assert.equal(more.hidden, true);
  assert.equal(buttons[0].getAttribute('aria-expanded'), 'false');
});

test('Verdict Research matches a live main line instead of a generic miss', async () => {
  assert.equal(parseAsk('kyren williams over 38.5 rush yards').stat, 'rushing_yards');
  assert.equal(parseAsk('kyren williams over 38.5 rush yards').line, 38.5);
  assert.equal(parseAsk('lebron over 24.5 pts').stat, 'points');
  assert.equal(parseAsk('jokic points').stat, 'points');
  assert.equal(parseAsk('jokic points').line, null);
  const books = [{ id: 'draftkings', name: 'DraftKings', kind: 'sportsbook' }];
  const chipQuestion = 'Research Bam Adebayo made threes under 1.5 against Washington Wizards. Recent game log and form.';
  const chip = parseAsk(chipQuestion);
  assert.equal(chip.market, 'prop');
  assert.equal(chip.player, 'bam adebayo');
  assert.equal(chip.stat, 'threes');
  assert.equal(chip.propSide, 'under');
  assert.equal(chip.line, 1.5);
  const chipAnswer = await answerModelQuestion(chipQuestion, {
    games: gamesFromPropBoard(shapePropBoard({
      sport: 'nba',
      events: eventsFromScoreboard(scoreboard(), 'nba'),
      propsByEvent: {
        401910086: [
          quote('4066261', 'Total 3-Point Field Goals', 1.5, -232),
          quote('4066261', 'Total 3-Point Field Goals', 1.5, 180),
          quote('4066261', 'Total Points', 19.5, -115),
          quote('4066261', 'Total Points', 19.5, -105),
        ],
      },
      athletes: new Map([['4066261', { id: '4066261', name: 'Bam Adebayo', position: 'Center', teamId: '14' }]]),
      fetchedAt: new Date().toISOString(),
    })),
    books,
    loadPack: async () => null,
  });
  assert.match(chipAnswer.summary, /Bam Adebayo/);
  assert.match(chipAnswer.summary, /1\.5/);
  assert.doesNotMatch(chipAnswer.summary, /230\.5|could not match that to a posted line/i);
  const nflEvents = eventsFromScoreboard({
    events: [{
      id: '401772810',
      competitions: [{
        id: '401772810',
        date: startsAt,
        status: { type: { state: 'pre', name: 'STATUS_SCHEDULED', description: 'Scheduled' } },
        competitors: [
          { homeAway: 'away', team: { id: '14', displayName: 'Los Angeles Rams', abbreviation: 'LAR' } },
          { homeAway: 'home', team: { id: '25', displayName: 'San Francisco 49ers', abbreviation: 'SF' } },
        ],
        odds: [{ provider: { id: '100', name: 'DraftKings' }, pointSpread: { home: { close: { line: '-3.5' } } } }],
      }],
    }],
  }, 'nfl');
  const rush = [
    quote('4426795', 'Total Rushing Yards', 38.5, -115),
    quote('4426795', 'Total Rushing Yards', 38.5, -105),
    quote('4426795', 'Total Rushing Yards', 48.5, -190),
    quote('4426795', 'Total Rushing Yards', 48.5, 160),
    quote('4426795', 'Rushing Yards Milestones', 40, -140),
  ];
  const board = shapePropBoard({
    sport: 'nfl',
    events: nflEvents,
    propsByEvent: { 401772810: rush },
    athletes: new Map([['4426795', { id: '4426795', name: 'Kyren Williams', position: 'Running Back', teamId: '14' }]]),
    fetchedAt: new Date().toISOString(),
  });
  assert.equal(board.props.length, 1);
  assert.equal(board.props[0].line, 38.5);
  const games = gamesFromPropBoard(board);
  const hit = await answerModelQuestion('kyren williams over 38.5 rush yards', { games, books, loadPack: async () => null });
  assert.match(hit.summary, /Kyren Williams/);
  assert.match(hit.summary, /38\.5/);
  assert.doesNotMatch(hit.summary, /could not match that to a posted line/i);
  assert.equal(hit.related[0].playerProp, true);
  assert.equal(hit.related[0].market.main, true);
  const pointsBoard = shapePropBoard({
    sport: 'nba',
    events: eventsFromScoreboard(scoreboard(), 'nba'),
    propsByEvent: {
      401910086: [
        quote('1966', 'Total Points', 24.5, -115),
        quote('1966', 'Total Points', 24.5, -105),
        quote('1966', 'Total Points', 30.5, -180),
        quote('1966', 'Total Points', 30.5, 150),
      ],
    },
    athletes: new Map([['1966', { id: '1966', name: 'LeBron James', position: 'Forward', teamId: '14' }]]),
    fetchedAt: new Date().toISOString(),
  });
  const lebron = await answerModelQuestion('lebron over 24.5 pts', {
    games: gamesFromPropBoard(pointsBoard), books, loadPack: async () => null,
  });
  assert.match(lebron.summary, /LeBron James/);
  assert.match(lebron.summary, /24\.5/);
  assert.doesNotMatch(lebron.summary, /could not match that to a posted line/i);
  const named = await answerModelQuestion('jokic points', {
    games: gamesFromPropBoard(shapePropBoard({
      sport: 'nba',
      events: eventsFromScoreboard(scoreboard(), 'nba'),
      propsByEvent: {
        401910086: [
          quote('3112335', 'Total Points', 26.5, -110),
          quote('3112335', 'Total Points', 26.5, -110),
        ],
      },
      athletes: new Map([['3112335', { id: '3112335', name: 'Nikola Jokic', position: 'Center', teamId: '27' }]]),
      fetchedAt: new Date().toISOString(),
    })),
    books,
    loadPack: async () => null,
  });
  assert.match(named.summary, /Nikola Jokic/);
  assert.match(named.summary, /26\.5/);
  const missing = await answerModelQuestion('kyren williams over 38.5 rush yards', { games: [], books, loadPack: async () => null });
  assert.match(missing.summary, /No live main line is posted for kyren williams rushing yards/i);
  assert.equal(missing.related.length, 0);
  const wrongStat = await answerModelQuestion('kyren williams over 4.5 receptions', { games, books, loadPack: async () => null });
  assert.match(wrongStat.summary, /No live main line is posted for Kyren Williams receptions/i);
});

test('all props groups one card per player and prop picks keep the strongest lines', () => {
  const props = [
    { main: true, alt: 0, yes: 0, milestone: 0, sport: 'nba', athleteId: '1', player: 'Bam Adebayo', position: 'Center', team: 'Miami Heat', teamCode: 'MIA', opponent: 'Washington Wizards', stat: 'points', statLabel: 'Points', line: 18.5, startsAt: '2026-12-04T00:00:00Z', away: 'Washington Wizards', homeName: 'Miami Heat' },
    { main: true, alt: 0, yes: 0, milestone: 0, sport: 'nba', athleteId: '1', player: 'Bam Adebayo', position: 'Center', team: 'Miami Heat', teamCode: 'MIA', opponent: 'Washington Wizards', stat: 'rebounds', statLabel: 'Rebounds', line: 9.5, startsAt: '2026-12-04T00:00:00Z', away: 'Washington Wizards', homeName: 'Miami Heat' },
    { main: true, alt: 1, yes: 0, milestone: 0, sport: 'nba', athleteId: '1', player: 'Bam Adebayo', stat: 'points', statLabel: 'Points', line: 24.5, startsAt: '2026-12-04T00:00:00Z' },
    { main: true, alt: 0, yes: 0, milestone: 1, sport: 'nba', athleteId: '1', player: 'Bam Adebayo', stat: 'points', statLabel: 'Points', line: 20, startsAt: '2026-12-04T00:00:00Z' },
    { main: true, alt: 0, yes: 0, milestone: 0, sport: 'nba', athleteId: '2', player: 'Tyler Herro', position: 'Guard', team: 'Miami Heat', stat: 'points', statLabel: 'Points', line: 21.5, startsAt: '2026-12-04T00:00:00Z', away: 'Washington Wizards', homeName: 'Miami Heat' },
  ];
  const groups = groupPlayerProps(props);
  assert.equal(groups.length, 2);
  const bam = groups.find(group => group.player === 'Bam Adebayo');
  assert.equal(bam.lines.length, 2);
  assert.deepEqual(bam.lines.map(line => line.stat), ['points', 'rebounds']);
  assert.equal(bam.lines.some(line => line.line === 24.5 || line.line === 20), false);
  const picks = propPickList(props, prop => ({ stars: prop.player === 'Tyler Herro' ? 5 : 3, pSide: prop.line / 100 }));
  assert.equal(picks[0].player, 'Tyler Herro');
  assert.equal(picks.some(prop => prop.alt || prop.milestone), false);
});

test('the odds board shows game lines and chat still searches player props', () => {
  const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const odds = app.slice(app.indexOf('function odds('), app.indexOf('function prompts('));
  assert.match(odds, /All games/);
  assert.match(odds, /Plays only/);
  assert.equal(odds.includes('Player Props'), false);
  assert.equal(odds.includes('Prop Picks'), false);
  assert.equal(odds.includes('All Props'), false);
  assert.equal(odds.includes('prop-board'), false);
  assert.equal(odds.includes('data-odds-view'), false);
  assert.match(app, /fetchPlayerProps/);
  assert.match(app, /fetchPlayerGameLog/);
  assert.match(app, /Best player prop/);
  const worker = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  assert.match(worker, /pathname === '\/api\/props'/);
  assert.match(worker, /pathname === '\/api\/prop-gamelog'/);
  assert.match(worker, /playerProps\.loadPlayerProps/);
  assert.match(worker, /playerProps\.loadPlayerGameLog/);
  const chat = readFileSync(new URL('../dist/chat-reply.js', import.meta.url), 'utf8');
  assert.equal(chat.includes('Show more'), false);
  assert.match(chat, /Best player prop/);
});

test('player props stay off the games model ledger', () => {
  const worker = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  const serve = worker.slice(worker.indexOf('async function serveProps'), worker.indexOf('async function servePredictions'));
  assert.match(serve, /playerProps\.loadPlayerProps/);
  assert.match(serve, /props\.length === 0/);
  assert.match(serve, /5_000/);
  assert.doesNotMatch(serve, /model-comparison|scheduleModelRecord|recordSlate/);
  const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const refresh = app.slice(app.indexOf('async function refreshProps'), app.indexOf('function rowsFromPlayerLog'));
  assert.doesNotMatch(refresh, /scheduleModelRecord|model-comparison/);
  assert.match(app, /state\.propBoards/);
});

function espnPointsLog() {
  return {
    names: ['points', 'minutes'],
    events: {
      1: {
        gameDate: '2026-11-01T00:00:00.000Z',
        gameResult: 'W',
        atVs: 'vs',
        opponent: { displayName: 'Boston Celtics' },
      },
    },
    seasonTypes: [{
      displayName: 'Regular Season',
      categories: [{ events: [{ eventId: '1', stats: ['22', '34'] }] }],
    }],
  };
}

function directPropFetch(items, api) {
  return async (url) => {
    const href = String(url);
    if (href.includes('/api/props')) return api(href);
    if (href.includes('/scoreboard')) return jsonResponse(scoreboard());
    if (href.includes('/teams/14/roster')) {
      return jsonResponse({
        athletes: [
          { id: '4066261', displayName: 'Bam Adebayo', position: { displayName: 'Center' }, status: { name: 'Active', type: 'active' } },
        ],
      });
    }
    if (href.includes('/roster')) return jsonResponse({ athletes: [] });
    if (href.includes('/propBets')) return jsonResponse({ count: items.length, pageCount: 1, items });
    return jsonResponse({}, 404);
  };
}

test('fetchPlayerProps loads ESPN in the browser when the worker board is empty or down', async () => {
  clearPlayerPropCache();
  clearPlayerPropClientCache();
  const items = [
    quote('4066261', 'Total Points', 18.5, -115),
    quote('4066261', 'Total Points', 18.5, -105),
  ];
  const calls = [];
  const board = await fetchPlayerProps('nba', {
    now: Date.now(),
    fetch: async (url) => {
      calls.push(String(url));
      return directPropFetch(items, () => jsonResponse({ games: [], props: [], note: 'No live main-line props are currently posted.' }))(url);
    },
  });
  assert.equal(board.props.length, 1);
  assert.equal(board.props[0].player, 'Bam Adebayo');
  assert.equal(board.props[0].line, 18.5);
  assert.ok(calls.some(url => url.includes('/api/props?sport=nba')));
  assert.ok(calls.some(url => url.includes('/propBets') && url.includes('limit=500')));
  const beforeCache = calls.length;
  const cached = await fetchPlayerProps('nba', { now: Date.now() + 10_000, fetch: async (url) => { calls.push(String(url)); return jsonResponse({}, 500); } });
  assert.equal(cached.props[0].player, 'Bam Adebayo');
  assert.equal(calls.length, beforeCache);

  clearPlayerPropCache();
  clearPlayerPropClientCache();
  const failed = [];
  const down = await fetchPlayerProps('nba', {
    now: Date.now(),
    fetch: async (url) => {
      failed.push(String(url));
      return directPropFetch(items, () => jsonResponse({ error: 'blocked' }, 502))(url);
    },
  });
  assert.equal(down.props[0].player, 'Bam Adebayo');
  assert.ok(failed.some(url => url.includes('/api/props')));
  assert.ok(failed.some(url => url.includes('site.api.espn.com') || url.includes('/roster')));

  clearPlayerPropClientCache();
  const workerCalls = [];
  const posted = await fetchPlayerProps('nba', {
    now: 3_000_000,
    fetch: async (url) => {
      workerCalls.push(String(url));
      return jsonResponse({
        sport: 'nba', book: 'DraftKings', games: [{ eventId: '401910086' }],
        props: [{ player: 'Bam Adebayo', line: 18.5 }],
      });
    },
  });
  assert.equal(posted.props.length, 1);
  assert.deepEqual(workerCalls, ['/api/props?sport=nba']);
});

test('fetchPlayerGameLog loads ESPN in the browser when the worker log is empty or fails', async () => {
  clearPlayerPropClientCache();
  let direct = 0;
  const fetchLog = (api) => async (url) => {
    const href = String(url);
    if (href.includes('/api/prop-gamelog')) return api();
    if (href.includes('/gamelog')) {
      direct += 1;
      return jsonResponse(espnPointsLog());
    }
    return jsonResponse({}, 404);
  };
  const empty = await fetchPlayerGameLog('nba', '4066261', {
    stat: 'points',
    now: Date.now(),
    fetch: fetchLog(() => jsonResponse({ games: [] })),
  });
  assert.equal(direct, 1);
  assert.equal(empty.games.length, 1);
  assert.equal(empty.games[0].value, 22);
  const cachedCalls = direct;
  const cached = await fetchPlayerGameLog('nba', '4066261', {
    stat: 'points',
    now: Date.now(),
    fetch: fetchLog(() => jsonResponse({ games: [] })),
  });
  assert.equal(cached.games[0].value, 22);
  assert.equal(direct, cachedCalls);

  clearPlayerPropClientCache();
  direct = 0;
  const failed = await fetchPlayerGameLog('nba', '4066261', {
    stat: 'points',
    now: Date.now(),
    fetch: fetchLog(() => { throw new Error('worker down'); }),
  });
  assert.equal(direct, 1);
  assert.equal(failed.games[0].value, 22);
  assert.equal(failed.games[0].minutes, 34);
});

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
    async json() { return body; },
    body: { cancel: async () => {} },
  };
}

function classList() {
  const names = new Set();
  return {
    contains: (name) => names.has(name),
    toggle(name, force) {
      const on = force === undefined ? !names.has(name) : Boolean(force);
      if (on) names.add(name);
      else names.delete(name);
      return on;
    },
  };
}

function button(card, className) {
  const attributes = {};
  return {
    classList: { contains: (name) => className.split(' ').includes(name) },
    setAttribute(name, value) { attributes[name] = value; },
    getAttribute(name) { return attributes[name]; },
    textContent: '',
    card,
  };
}
