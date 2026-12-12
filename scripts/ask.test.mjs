import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeResearch, answerWithoutOdds } from '../dist/research.js';
import { contextualResearchQuestion, interpretResearch } from '../dist/research-language.js';
import { explicitParlaySize, researchParlay } from '../dist/research-parlay.js';
import { answerEsports, esportsRequest, overnightEsportsGames } from '../dist/esports-research.js';
import { createModelLearning, filesForSports } from '../dist/model/store.js';
import { answerModelQuestion, parseAsk, rankIntent } from '../dist/model/ask.js';

function memoryStore() {
  const data = new Map();
  return {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test('history files load per sport and the unused paper file stays out of the critical set', () => {
  assert.deepEqual(filesForSports(['nba']), ['specialists_v1.json', 'hist_nba.json']);
  assert.deepEqual(filesForSports(['ncaab']), ['specialists_v1.json', 'hist_ncaab.json']);
  assert.equal(filesForSports(['nba', 'nhl']).includes('hist_ncaab.json'), false);
  assert.equal(filesForSports(['nba', 'nfl', 'nhl', 'ncaab']).includes('paper_v1.json'), false);
});

test('parses direct bets and ranked questions', () => {
  assert.equal(parseAsk('mavericks moneyline').market, 'ml');
  assert.equal(parseAsk('mavs ml').market, 'ml');
  assert.equal(parseAsk('dallas ml').market, 'ml');
  assert.deepEqual(parseAsk('mavericks -2.5'), { kind: 'lookup', market: 'spread', line: -2.5, sport: null });
  assert.equal(parseAsk('mavs +4.5').line, 4.5);
  assert.equal(parseAsk('celtics -6.5').line, -6.5);
  assert.deepEqual(
    { market: parseAsk('nuggets over 225.5').market, side: parseAsk('nuggets over 225.5').totalSide, line: parseAsk('nuggets over 225.5').line },
    { market: 'total', side: 'over', line: 225.5 },
  );
  assert.equal(parseAsk('lakers under 218.5').totalSide, 'under');
  assert.equal(parseAsk('celtics hornets over 221.5').market, 'total');
  const prop = parseAsk('jokic over 28.5 points');
  assert.equal(prop.market, 'prop');
  assert.equal(prop.player, 'jokic');
  assert.equal(prop.line, 28.5);
  assert.equal(parseAsk('tatum over 3.5 threes').stat, 'threes');
  assert.equal(parseAsk('best underdog play of the day').mode, 'underdog');
  assert.equal(parseAsk('best dog').mode, 'underdog');
  assert.equal(parseAsk('best favorite').mode, 'pod');
  assert.equal(parseAsk('safest play').mode, 'pod');
  assert.equal(parseAsk('lock of the day').mode, 'pod');
  assert.equal(parseAsk('play of the day').mode, 'pod');
  assert.equal(parseAsk('best spread').market, 'spread');
  assert.equal(parseAsk('best total').market, 'total');
  assert.equal(parseAsk('best over').market, 'over');
  assert.equal(parseAsk('best under').market, 'under');
  assert.equal(parseAsk('best moneyline').market, 'ml');
  assert.equal(parseAsk('best ml').market, 'ml');
  assert.equal(parseAsk('best NBA play').mode, 'sport');
  assert.equal(parseAsk('best NBA play').sport, 'nba');
  assert.equal(parseAsk('best NCAAB play').sport, 'ncaab');
  assert.equal(parseAsk('best value').mode, 'value');
  assert.equal(parseAsk('player prop').mode, 'props');
  assert.equal(parseAsk('player props').market, 'prop');
  assert.equal(parseAsk('best player prop').mode, 'props');
  assert.equal(parseAsk('best prop').mode, 'props');
  assert.equal(parseAsk('props tonight').mode, 'props');
  assert.equal(parseAsk('any player props').mode, 'props');
  assert.equal(parseAsk('nba props').sport, 'nba');
  assert.equal(parseAsk('nfl props').sport, 'nfl');
  assert.equal(parseAsk('highest edge').mode, 'value');
  assert.equal(parseAsk('biggest edge').mode, 'value');
  assert.deepEqual({ mode: parseAsk('top 3 plays').mode, count: parseAsk('top 3 plays').count }, { mode: 'top', count: 3 });
  assert.equal(parseAsk('best 2 plays').count, 2);
  assert.equal(parseAsk('best parlay').mode, 'parlay');
  assert.equal(parseAsk('2-leg parlay').count, 2);
  assert.equal(parseAsk('what is a moneyline'), null);
  assert.equal(parseAsk('if I put $20 on the Lakers what would it pay'), null);
});

test('underdog ranking skips flyers and prefers a qualified dog', () => {
  const plays = [
    { ev: 'a', sport: 'nba', mk: 'ml', side: 'away', verdict: 'watch', price: 140, stars: 4, est: 0.46, edge: 0.03, started: false },
    { ev: 'b', sport: 'nba', mk: 'ml', side: 'away', verdict: 'good', price: 160, stars: 5, est: 0.44, edge: 0.05, started: false },
    { ev: 'c', sport: 'nba', mk: 'ml', side: 'away', verdict: 'good', price: 450, stars: 5, est: 0.2, edge: 0.08, started: false },
    { ev: 'd', sport: 'nba', mk: 'ml', side: 'home', verdict: 'good', price: -150, stars: 5, est: 0.62, edge: 0.04, started: false },
  ];
  const ranked = rankIntent({ mode: 'underdog', count: 1 }, plays);
  assert.equal(ranked.chosen[0].ev, 'b');
  assert.equal(ranked.lean, false);
});

function game(id, away, home, markets) {
  return {
    id, sport: 'nba', league: 'NBA', inPlay: false,
    startsAt: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
    away: { name: away, code: away.slice(0, 3).toUpperCase() },
    home: { name: home, code: home.slice(0, 3).toUpperCase() },
    markets,
  };
}

const books = [
  { id: 'draftkings', name: 'DraftKings', kind: 'sportsbook' },
  { id: 'bovada', name: 'Bovada', kind: 'sportsbook' },
  { id: 'pinnacle', name: 'Pinnacle', kind: 'sportsbook' },
];

function moneyline(awayName, homeName, awayPrice, homePrice) {
  return {
    id: 'moneyline:2', type: 'moneyline', label: 'Moneyline',
    options: [
      { id: 'away', label: awayName, odds: { draftkings: awayPrice, bovada: awayPrice, pinnacle: awayPrice } },
      { id: 'home', label: homeName, odds: { draftkings: homePrice, bovada: homePrice, pinnacle: homePrice } },
    ],
  };
}

function spread(awayName, homeName, awayLine, awayPrice, homePrice) {
  return {
    id: `spread:${awayLine}`, type: 'spread', label: 'Spread', line: awayLine,
    options: [
      { id: 'away', label: `${awayName} ${awayLine}`, line: awayLine, odds: { draftkings: awayPrice, bovada: awayPrice, pinnacle: awayPrice } },
      { id: 'home', label: `${homeName} ${-awayLine}`, line: -awayLine, odds: { draftkings: homePrice, bovada: homePrice, pinnacle: homePrice } },
    ],
  };
}

test('a direct moneyline and spread return a Verdict card, and a missing team is explicit', async () => {
  const mavs = game('mavs', 'Dallas Mavericks', 'Boston Celtics', [
    moneyline('Dallas Mavericks', 'Boston Celtics', 140, -160),
    spread('Dallas Mavericks', 'Boston Celtics', 4.5, -110, -110),
  ]);
  const storage = memoryStore();
  const model = createModelLearning({ sport: 'nba', storage, fetchResults: async () => [], clock: () => Date.now() });
  const money = await model.ask('mavericks moneyline', { games: [mavs], books });
  assert.equal(money.related.length, 1);
  assert.equal(money.related[0].option.id, 'away');
  assert.equal(money.related[0].best.book.name, 'DraftKings');
  assert.equal(money.related[0].best.odds, 140);
  assert.ok(money.related[0].stars >= 1 && money.related[0].stars <= 5);
  assert.match(money.related[0].fairLabel, /Fair /);

  const plus = await model.ask('mavs +4.5', { games: [mavs], books });
  assert.equal(plus.related[0].option.id, 'away');
  assert.equal(plus.related[0].option.line, 4.5);

  const missingLine = await model.ask('mavericks -2.5', { games: [mavs], books });
  assert.match(missingLine.summary, /isn.t posted/);
  assert.match(missingLine.summary, /\+4\.5|\-4\.5|4\.5/);
  assert.equal(missingLine.related.length, 1);
  assert.equal(missingLine.lean, true);
  assert.match(missingLine.lineNotice, /isn.t posted/);

  const exact = await model.teamPlay({games: [mavs], books, market: 'spread', side: 'away', line: -4.5});
  assert.equal(exact.related.length, 0);
  assert.match(exact.summary, /requested spread at -4.5/);

  const absent = await model.ask('lakers moneyline', { games: [mavs], books });
  assert.match(absent.summary, /not on today/i);
  assert.equal(absent.related.length, 0);
});

test('ranked questions return real cards, including a lean when nothing is a strict bet', async () => {
  const games = [
    game('1', 'Dallas Mavericks', 'Boston Celtics', [moneyline('Dallas Mavericks', 'Boston Celtics', 150, -145)]),
    game('2', 'Denver Nuggets', 'Los Angeles Lakers', [moneyline('Denver Nuggets', 'Los Angeles Lakers', 130, -150), {
      id: 'total:225.5', type: 'total', label: 'Total 225.5', line: 225.5,
      options: [
        { id: 'over', label: 'Over 225.5', line: 225.5, odds: { draftkings: -110, bovada: -110, pinnacle: -110 } },
        { id: 'under', label: 'Under 225.5', line: 225.5, odds: { draftkings: -110, bovada: -110, pinnacle: -110 } },
      ],
    }]),
  ];
  const underdog = await answerModelQuestion('best underdog play of the day', { games, books, loadPack: async () => null });
  assert.equal(underdog.related.length, 1);
  assert.ok(underdog.related[0].best.odds > 0);
  assert.ok(underdog.related[0].best.odds <= 250);
  assert.equal(underdog.related[0].stars >= 1, true);

  const pod = await answerModelQuestion('play of the day', { games, books, loadPack: async () => null });
  assert.equal(pod.related.length, 1);
  assert.equal(pod.related[0].best.book.name, 'DraftKings');
  if (pod.lean) assert.match(pod.note, /didn't clear/);

  const spread = await answerModelQuestion('best spread', { games, books, loadPack: async () => null });
  assert.match(spread.title, /No matching play|Best spread/);

  const top = await answerModelQuestion('top 3 plays', { games, books, loadPack: async () => null });
  assert.ok(top.related.length >= 2);
  assert.equal(top.stack, true);

  const parlay = await answerModelQuestion('2-leg parlay', { games, books, loadPack: async () => null });
  assert.equal(parlay.related.length, 2);
  assert.equal(typeof parlay.ticket.odds, 'number');
});

test('All Sports snapshot includes every sport and a day filter matches that total', async () => {
  const storage = memoryStore();
  const nba = createModelLearning({ sport: 'nba', storage, fetchResults: async () => [], clock: () => Date.now() });
  const nhl = createModelLearning({ sport: 'nhl', storage, fetchResults: async () => [], clock: () => Date.now() });
  const all = createModelLearning({ sport: 'all', storage, fetchResults: null, clock: () => Date.now() });
  const startsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const board = (id, sport, away, home) => ({
    games: [{
      id, sport, inPlay: false, startsAt,
      away: { name: away }, home: { name: home },
      markets: [{
        id: 'moneyline:2', type: 'moneyline',
        options: [
          { id: 'away', label: away, odds: { draftkings: 140, bovada: 140, pinnacle: 135 } },
          { id: 'home', label: home, odds: { draftkings: -160, bovada: -160, pinnacle: -155 } },
        ],
      }],
    }],
    books,
  });
  await nba.recordSlate(board('nba-1', 'nba', 'Dallas Mavericks', 'Boston Celtics'));
  await nhl.recordSlate(board('nhl-1', 'nhl', 'Dallas Stars', 'Boston Bruins'));
  const snap = all.snapshot();
  assert.equal(snap.evaluations.length, 4);
  assert.deepEqual(snap.evaluations.map(play => play.sport).sort(), ['nba', 'nba', 'nhl', 'nhl']);
  const day = snap.evaluations[0].day;
  const sameDay = snap.evaluations.filter(play => play.day === day);
  assert.equal(sameDay.length, snap.evaluations.length);
  assert.equal(nba.snapshot().evaluations.every(play => play.sport === 'nba'), true);
});

test('a general player prop question returns live prop leans', async () => {
  const startsAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  const propMarket = (player, stat, label, line, over, under) => ({
    id: `prop:${player}:${stat}`,
    type: 'player-prop',
    stat,
    kind: stat === 'points' ? 'pts' : stat,
    player,
    statLabel: label,
    line,
    main: true,
    alt: 0,
    yes: 0,
    milestone: 0,
    team: 'Miami Heat',
    options: [
      { id: 'over', label: `Over ${line}`, line, odds: { draftkings: over } },
      { id: 'under', label: `Under ${line}`, line, odds: { draftkings: under } },
    ],
  });
  const games = [{
    id: 'heat', sport: 'nba', league: 'NBA', inPlay: false, startsAt,
    away: { name: 'Washington Wizards', code: 'WSH' },
    home: { name: 'Miami Heat', code: 'MIA' },
    markets: [
      propMarket('Bam Adebayo', 'points', 'Points', 18.5, -115, -105),
      propMarket('Bam Adebayo', 'rebounds', 'Rebounds', 9.5, -110, -110),
      propMarket('Tyler Herro', 'points', 'Points', 21.5, -108, -112),
    ],
  }];
  for (const question of ['player prop', 'best player prop', 'props tonight']) {
    const answer = await answerModelQuestion(question, { games, books, loadPack: async () => null });
    assert.match(answer.summary, /Bam Adebayo|Tyler Herro/);
    assert.equal(answer.related.some(card => card.market.type === 'player-prop'), true);
    assert.doesNotMatch(`${answer.title} ${answer.summary}`, /This feed currently lists matchup markets/i);
    assert.doesNotMatch(`${answer.title} ${answer.summary}`, /\bvalue\b/i);
  }
  const named = await answerModelQuestion('Klay Thompson points', {
    games: [{
      ...games[0],
      markets: [propMarket('Klay Thompson', 'points', 'Points', 16.5, -120, 100)],
    }],
    books,
    loadPack: async () => null,
  });
  assert.match(named.summary, /Klay Thompson/);
  assert.doesNotMatch(named.summary, /This feed currently lists matchup markets/i);
});

test('a team name asks for intent and a typed market keeps that team', () => {
  const question = 'portland trailblazers';
  const interpretation = interpretResearch(question);
  assert.equal(interpretation.teamOnly, true);
  const answer = answerWithoutOdds(question, null, interpretation);
  assert.equal(answer.clarifyTeam, 'Portland Trail Blazers');
  assert.equal(contextualResearchQuestion('moneyline', answer), 'Portland Trail Blazers moneyline');
  assert.equal(interpretResearch('portland trailblazers +4.5').teamOnly, false);
});

test('parlay requests above three legs get the leg limit', async () => {
  for (const raw of ['make me a 6 man', 'build a six-man NBA parlay', 'make a 4-leg parlay']) {
    const interpretation = interpretResearch(raw);
    assert.ok(explicitParlaySize(interpretation.question) > 3);
    const result = analyzeResearch(interpretation.question, { books, interpretation });
    assert.equal(result.related.length, 0);
    assert.match(result.summary, /2- or 3-leg/);
  }
  const direct = await answerModelQuestion('Build a 4-leg parlay');
  assert.match(direct.summary, /2- or 3-leg/);
});

test('explicit practice parlay sizes of two and three keep every requested leg', () => {
  const games = Array.from({ length: 6 }, (_, index) => {
    const away = `Away ${index}`;
    const home = `Home ${index}`;
    return game(String(index), away, home, [moneyline(away, home, -120, 110)]);
  });
  for (const count of [2, 3]) {
    const answer = researchParlay(`Build me a ${count} leg`, { games, books });
    assert.equal(answer.related.length, count);
    assert.equal(new Set(answer.related.map(leg => leg.game.id)).size, count);
    assert.equal(new Set(answer.related.map(leg => leg.best.book.id)).size, 1);
  }
});

test('wake and cash prefers the local 9 p.m.–9 a.m. window and can include daytime', async () => {
  const now = Date.parse('2026-12-05T04:00:00Z');
  const zone = 'America/Los_Angeles';
  const starts = ['04:59', '05:00', '16:59', '17:00'].map(clock => `2026-12-05T${clock}:00Z`);
  const games = starts.map((startsAt, index) => ({
    ...game(String(index), 'Away', 'Home', [moneyline('Away', 'Home', 130, -155)]),
    startsAt, sport: 'cs2',
  }));
  games[1].markets[0].options[0].odds.pinnacle = 100;
  games[1].markets[0].options[1].odds.pinnacle = -110;
  assert.deepEqual(overnightEsportsGames(games, now, zone).map(item => item.id), ['1', '2']);
  const request = esportsRequest('wake and cash');
  assert.deepEqual(request.titles.map(item => item.id), ['cs2', 'lol', 'dota2', 'valorant']);
  const result = await answerEsports('wake and cash', esportsRequest('wake and cash cs2'), {
    now, zone, load: async () => ({ sport:'cs2', fetchedAt:new Date(now).toISOString(), games, books }),
  });
  assert.deepEqual(result.related.map(item => item.game.id), ['1']);
  assert.match(result.summary, /9:00 p.m.–9:00 a.m. local time/);
  games[3].markets[0].options[0].odds.pinnacle = 100;
  games[3].markets[0].options[1].odds.pinnacle = -110;
  const extended = await answerEsports('wake and cash', esportsRequest('wake and cash cs2'), {
    now, zone, load: async () => ({ sport:'cs2', fetchedAt:new Date(now).toISOString(), games, books }),
  });
  assert.deepEqual(extended.related.map(item => item.game.id), ['1', '3']);
  assert.match(extended.summary, /outside that window/);
  assert.equal(result.lean, true);
});

test('Texas and North Texas totals preserve the requested college matchup', async () => {
  const games = [
    { sport: 'mlb', home: { name: 'Texas Rangers' }, away: { name: 'Houston Astros' } },
    { sport: 'ncaaf', home: { name: 'Georgia Bulldogs' }, away: { name: 'Alabama Crimson Tide' } },
  ];
  for (const [input, team] of [['texas', 'Texas Longhorns'], ['north texas', 'North Texas Mean Green']]) {
    const question = `${input} vs georgia over 50.5`;
    for (const slate of [[], games]) {
      const parsed = interpretResearch(question, { games: slate });
      assert.deepEqual(parsed.sports, ['ncaaf']);
      assert.deepEqual(parsed.teams.map(item => item.name), [team, 'Georgia Bulldogs']);
      assert.match(parsed.question, /over 50\.5$/);
      const answer = await answerModelQuestion(parsed.question, { games: slate, books: [], loadPack: async () => null });
      assert.match(answer.summary, new RegExp(team));
      assert.match(answer.summary, /Georgia Bulldogs/);
    }
  }
  const baseball = interpretResearch('Texas Rangers vs Houston Astros over 8.5', { games });
  assert.deepEqual(baseball.sports, ['mlb']);
});

test('finds a North Texas–UTSA total even when unrelated pregame fixtures are on the board', async () => {
  const football = {
    id: 'unt-utsa', sport: 'ncaaf', inPlay: true,
    away: { name: 'North Texas Mean Green' }, home: { name: 'UTSA Roadrunners' },
    markets: [{ id: 'total:50.5', type: 'total', line: 50.5,
      options: [{ id: 'over', line: 50.5, label: 'Over 50.5', odds: { draftkings: -110 } },
        { id: 'under', line: 50.5, label: 'Under 50.5', odds: { draftkings: -110 } }] }],
  };
  const basketball = {
    id: 'utsa-usa', sport: 'ncaab', inPlay: false,
    away: { name: 'UTSA Roadrunners' }, home: { name: 'South Alabama Jaguars' }, markets: [],
  };
  const question = 'Break down North Texas Mean Green vs UTSA Roadrunners over 50.5';
  const books = [{ id: 'draftkings', name: 'DraftKings' }];
  const games = [basketball, football];
  assert.deepEqual(interpretResearch(question, { games }).sports, ['ncaaf']);
  const priced = await answerModelQuestion(question, { games, books });
  assert.equal(priced.related[0]?.game?.id, football.id);
  const scheduled = await answerModelQuestion(question, {
    games: [basketball, { ...football, inPlay: false, markets: [], scheduleOnly: true }], books,
  });
  assert.equal(scheduled.title, 'Line not posted');
});
