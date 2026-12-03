import assert from 'node:assert/strict';
import test from 'node:test';
import { fixturesFromEspnPayload, mergeOddsLinkWithEspn } from '../dist/espn-board.js';
import { normalizeOddsBoard } from '../dist/live-odds.js';
import {
  isStaleQuote, quoteAgeBadge, quoteAgeForGame, shortBook,
} from '../dist/quote-age.js';
import {
  calendarDay, formatDayLabel, gameOnLocalDay, gamesForQuestion, resolveQuestionDay, viewerTimeZone,
} from '../dist/local-day.js';
import {
  compareBooksAnswer, followUpChips, oddsRoom, priceClears, qualifyingPriceReport,
} from '../dist/follow-ups.js';
import { slateDecisions } from '../dist/model-board-plays.js';
import { liveRequestedDay } from '../dist/live-analysis.js';

const NOW = Date.parse('2026-12-02T18:00:00.000Z');

test('quote age names a sportsbook update and a board fetch differently', () => {
  assert.equal(shortBook('DraftKings'), 'DK');
  assert.equal(shortBook('Pinnacle'), 'Pin');
  assert.equal(shortBook('Betfair Exchange'), 'Betfair Exchange');
  const book = quoteAgeBadge({
    bookName: 'DraftKings',
    bookUpdatedAt: '2026-12-02T17:57:00.000Z',
    boardFetchedAt: '2026-12-02T17:59:00.000Z',
    now: NOW,
  });
  assert.equal(book.text, 'DK · updated 3m ago');
  assert.equal(book.kind, 'book');
  assert.equal(book.title, 'Sportsbook update time');
  assert.equal(book.stale, false);

  const board = quoteAgeBadge({
    bookName: 'DraftKings',
    bookUpdatedAt: null,
    boardFetchedAt: '2026-12-02T17:59:00.000Z',
    now: NOW,
  });
  assert.equal(board.text, 'DK · board fetched 1m ago');
  assert.equal(board.kind, 'board');
  assert.equal(board.title, 'Board fetch time, not a sportsbook update');
  assert.equal(board.stale, false);

  const stale = quoteAgeBadge({
    bookName: 'Pinnacle',
    bookUpdatedAt: '2026-12-02T17:40:00.000Z',
    boardFetchedAt: '2026-12-02T17:59:00.000Z',
    now: NOW,
  });
  assert.equal(stale.text, 'Pin · updated 20m ago');
  assert.equal(stale.kind, 'book');
  assert.equal(stale.stale, true);
  assert.equal(isStaleQuote('2026-12-02T17:45:00.000Z', NOW), false);
  assert.equal(isStaleQuote('2026-12-02T17:44:59.000Z', NOW), true);
});

test('ESPN scoreboard quotes stay board-fetch times even if a last_update is present', () => {
  const espn = fixturesFromEspnPayload({
    events: [{
      id: '401910080',
      date: '2026-12-03T03:00:00Z',
      competitions: [{
        id: '401910080',
        date: '2026-12-03T03:00:00Z',
        status: { type: { state: 'pre', name: 'STATUS_SCHEDULED', description: 'Scheduled' } },
        competitors: [
          { homeAway: 'away', team: { displayName: 'Los Angeles Lakers' } },
          { homeAway: 'home', team: { displayName: 'Boston Celtics' } },
        ],
        odds: [{
          provider: { name: 'DraftKings' },
          moneyline: { away: { close: { odds: '-150' } }, home: { close: { odds: '+130' } } },
        }],
      }],
    }],
  }, 'nba');
  assert.equal(espn[0].bookmakers[0].quote_source, 'board');
  assert.equal(espn[0].bookmakers[0].last_update, undefined);
  const merged = mergeOddsLinkWithEspn({
    sport_key: 'nba',
    generated_at: '2026-12-02T17:59:00.000Z',
    fixtures: [],
  }, espn);
  merged.fixtures[0].bookmakers[0].last_update = '2026-12-02T17:59:00.000Z';
  const board = normalizeOddsBoard(merged, 'nba');
  const game = board.games[0];
  assert.equal(game.quoteSources.draftkings, 'board');
  assert.equal(game.bookmakerUpdates.draftkings, undefined);
  assert.equal(game.fetchedAt, '2026-12-02T17:59:00.000Z');
  const badge = quoteAgeForGame(game, { id: 'draftkings', name: 'DraftKings' }, NOW);
  assert.equal(badge.kind, 'board');
  assert.equal(badge.text, 'DK · board fetched 1m ago');

  const oddslink = normalizeOddsBoard({
    sport_key: 'nba',
    generated_at: '2026-12-02T17:59:00.000Z',
    fixtures: [{
      id: 'oddslink-1',
      away_team: 'Los Angeles Lakers',
      home_team: 'Boston Celtics',
      commence_time: '2026-12-03T03:00:00.000Z',
      bookmakers: [{
        key: 'draftkings',
        title: 'DraftKings',
        kind: 'sportsbook',
        last_update: '2026-12-02T17:57:00.000Z',
        markets: { h2h: [{ name: 'Los Angeles Lakers', price: -150 }, { name: 'Boston Celtics', price: 130 }] },
      }],
    }],
  }, 'nba');
  const real = quoteAgeForGame(oddslink.games[0], { id: 'draftkings', name: 'DraftKings' }, NOW);
  assert.equal(real.kind, 'book');
  assert.equal(real.text, 'DK · updated 3m ago');
});

test('follow-up chips follow the market on the card', () => {
  const game = {
    id: 'lal-bos',
    away: { name: 'Los Angeles Lakers' },
    home: { name: 'Boston Celtics' },
  };
  const moneyline = followUpChips({
    game, market: { id: 'ml', type: 'moneyline' }, option: { id: 'away', label: 'Los Angeles Lakers' },
  });
  assert.deepEqual(moneyline.map((chip) => chip.label), ['Check the spread', 'Compare books', 'What price would qualify?']);
  assert.deepEqual(moneyline.map((chip) => chip.kind), ['spread', 'books', 'qualify']);
  const spread = followUpChips({
    game, market: { id: 'spread:4.5', type: 'spread' }, option: { id: 'away', label: 'Los Angeles Lakers +4.5' },
  });
  assert.equal(spread[0].label, 'Check the moneyline');
  assert.equal(spread[0].kind, 'moneyline');
  assert.equal(followUpChips({ game }).length, 0);
});

test('qualifying price is the fair line minus the edge, and never worse than -150', () => {
  const favorite = qualifyingPriceReport({ fair: 0.60, price: -110 });
  assert.equal(favorite.threshold, -135);
  assert.equal(favorite.qualifies, true);
  assert.equal(favorite.room, 25);
  assert.equal(favorite.call, 'Bet');
  assert.match(favorite.summary, /DraftKings -110 is a Bet/);
  assert.match(favorite.summary, /25 cents of room/);
  assert.match(favorite.summary, /-135/);

  const short = qualifyingPriceReport({ fair: 0.60, price: -140, call: 'Watch' });
  assert.equal(short.qualifies, false);
  assert.equal(short.room, null);
  assert.equal(short.call, 'Watch');
  assert.match(short.summary, /is a Watch/);
  assert.match(short.summary, /needs -135 or better to flip to a Bet/);

  const floor = qualifyingPriceReport({ fair: 0.70, price: -180, call: 'Pass' });
  assert.equal(floor.threshold, -150);
  assert.equal(floor.qualifies, false);
  assert.match(floor.summary, /needs -150 or better/);
  const floorBet = qualifyingPriceReport({ fair: 0.70, price: -140 });
  assert.equal(floorBet.qualifies, true);
  assert.equal(floorBet.room, 10);

  const dog = qualifyingPriceReport({ fair: 0.45, price: 160 });
  assert.equal(dog.threshold, 135);
  assert.equal(dog.qualifies, true);
  assert.equal(dog.room, 25);
  assert.equal(priceClears(120, 135), false);
  assert.equal(oddsRoom(120, 135), null);

  const stated = qualifyingPriceReport({ fair: 0.60, price: -110, playableText: 'Playable down to -120' });
  assert.equal(stated.threshold, -120);
  assert.equal(stated.room, 10);
});

test('compare books leads with DraftKings and Pinnacle', () => {
  const answer = compareBooksAnswer(
    { away: { name: 'Los Angeles Lakers' }, home: { name: 'Boston Celtics' } },
    { type: 'moneyline', label: 'Moneyline' },
    {
      label: 'Los Angeles Lakers',
      odds: { fanduel: -148, draftkings: -150, pinnacle: -145 },
    },
    [
      { id: 'fanduel', name: 'FanDuel' },
      { id: 'pinnacle', name: 'Pinnacle' },
      { id: 'draftkings', name: 'DraftKings' },
    ],
  );
  assert.match(answer.summary, /DK -150 · Pin -145 · FD -148/);
  assert.match(answer.points[0], /DraftKings vs Pinnacle: DK -150 vs Pin -145/);
});

test('tonight and tomorrow use the viewer time zone, including late evening Pacific', () => {
  const late = Date.parse('2026-12-03T05:30:00.000Z');
  const tonight = resolveQuestionDay('lakers tonight', late, 'America/Los_Angeles');
  const tomorrow = resolveQuestionDay('games tomorrow', late, 'America/Los_Angeles');
  const best = resolveQuestionDay('best play tonight', late, 'America/Los_Angeles');
  const dog = resolveQuestionDay('best underdog tomorrow', late, 'America/Los_Angeles');
  assert.equal(tonight.date, '2026-12-02');
  assert.equal(tonight.label, 'Tonight (Dec 2)');
  assert.equal(best.label, 'Tonight (Dec 2)');
  assert.equal(tomorrow.date, '2026-12-03');
  assert.equal(tomorrow.label, 'Tomorrow (Dec 3)');
  assert.equal(dog.label, 'Tomorrow (Dec 3)');
  assert.equal(formatDayLabel('tonight', '2026-12-02'), 'Tonight (Dec 2)');

  assert.equal(resolveQuestionDay('best play tonight', late, 'UTC').date, '2026-12-03');
  assert.equal(resolveQuestionDay('best underdog tomorrow', late, 'America/New_York').date, '2026-12-04');
  assert.equal(liveRequestedDay('lakers tonight', late, 'America/Los_Angeles'), '2026-12-02');
  assert.equal(liveRequestedDay('lakers tonight', late, 'UTC'), '2026-12-03');

  const earlier = Date.parse('2026-12-03T04:30:00.000Z');
  assert.equal(calendarDay(earlier, 'America/Los_Angeles'), '2026-12-02');
  assert.equal(calendarDay(earlier, 'UTC'), '2026-12-03');
  assert.equal(calendarDay(earlier, 'America/New_York'), '2026-12-02');

  const tip = '2026-12-03T06:30:00.000Z';
  const game = { id: 'late', startsAt: tip, date: '2026-12-03' };
  assert.equal(gameOnLocalDay(game, '2026-12-02', 'America/Los_Angeles'), true);
  assert.equal(gameOnLocalDay(game, '2026-12-03', 'UTC'), true);
  assert.equal(gameOnLocalDay(game, '2026-12-02', 'America/New_York'), false);
  const scoped = gamesForQuestion(
    [game, { id: 'next', startsAt: '2026-12-04T03:00:00.000Z' }],
    'best play tonight',
    late,
    'America/Los_Angeles',
  );
  assert.deepEqual(scoped.games.map((item) => item.id), ['late']);
  assert.equal(scoped.day.label, 'Tonight (Dec 2)');

  const zone = viewerTimeZone();
  const resolved = resolveQuestionDay('best play tonight', late);
  assert.equal(resolved.timeZone, zone);
  assert.equal(resolved.date, calendarDay(late, zone));
});


test('a moved price below the recorded limit becomes a pass on the slate', () => {
  const startsAt = new Date(NOW + 3600000).toISOString();
  const play = { sport: 'nba', gameId: 'g1', startsAt, mk: 'ml', side: 'home',
    verdict: 'good', odds: -115, playableText: 'Playable down to −125' };
  const book = { id: 'dk', name: 'DraftKings' };
  const board = { books: [book], fetchedAt: new Date(NOW).toISOString() };
  const evaluate = odds => slateDecisions([{
    sport: 'nba', id: 'g1', startsAt, markets: [{ type: 'moneyline',
      options: [{ id: 'home', label: 'Home team', odds: { dk: odds } }] }],
  }], [play], () => board, NOW).get('nba/g1');
  assert.equal(evaluate(-115).label, 'Bet');
  assert.equal(evaluate(-130).reason, 'Price no longer qualifies');
  assert.equal(evaluate(-130).odds, -130);
  assert.equal(evaluate(-120), undefined);
});
