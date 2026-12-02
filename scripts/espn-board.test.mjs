import assert from 'node:assert/strict';
import test from 'node:test';
import { fixturesFromEspnPayload, mergeOddsLinkWithEspn, sameSlateTeam } from '../dist/espn-board.js';
import { normalizeOddsBoard } from '../dist/live-odds.js';
import { quotesFromGame } from '../dist/model/pipeline.js';

const nuggets = {
  id: '401910077',
  date: '2026-12-03T00:00Z',
  competitions: [{
    id: '401910077',
    date: '2026-12-03T00:00Z',
    status: { type: { state: 'pre', name: 'STATUS_SCHEDULED', description: 'Scheduled' } },
    competitors: [
      { homeAway: 'away', team: { displayName: 'Denver Nuggets' } },
      { homeAway: 'home', team: { displayName: 'Philadelphia 76ers' } },
    ],
    odds: [{
      provider: { name: 'DraftKings' },
      moneyline: { away: { close: { odds: '-224' } }, home: { close: { odds: '+186' } } },
      pointSpread: {
        away: { close: { line: '-6.5', odds: '-110' } },
        home: { close: { line: '+6.5', odds: '-110' } },
      },
      total: {
        over: { close: { line: 'o226.5', odds: '-110' } },
        under: { close: { line: 'u226.5', odds: '-110' } },
      },
    }],
  }],
};

const lakers = {
  id: '401910080',
  date: '2026-12-03T01:00Z',
  competitions: [{
    id: '401910080',
    date: '2026-12-03T01:00Z',
    status: { type: { state: 'pre', name: 'STATUS_SCHEDULED', description: 'Scheduled' } },
    competitors: [
      { homeAway: 'away', team: { displayName: 'Los Angeles Lakers' } },
      { homeAway: 'home', team: { displayName: 'New Orleans Pelicans' } },
    ],
    odds: [{
      provider: { name: 'DraftKings' },
      moneyline: { away: { close: { odds: '-150' } }, home: { close: { odds: '+130' } } },
      pointSpread: {
        away: { close: { line: '-3.5', odds: '-108' } },
        home: { close: { line: '+3.5', odds: '-112' } },
      },
      total: {
        over: { close: { line: 'o231.5', odds: '-105' } },
        under: { close: { line: 'u231.5', odds: '-115' } },
      },
    }],
  }],
};

test('team names match across LA and Los Angeles', () => {
  assert.equal(sameSlateTeam('LA Clippers', 'Los Angeles Clippers'), true);
  assert.equal(sameSlateTeam('Los Angeles Lakers', 'Lakers'), true);
  assert.equal(sameSlateTeam('Los Angeles Lakers', 'Los Angeles Clippers'), false);
});

test('ESPN DraftKings lines merge onto OddsLink and keep Pinnacle', () => {
  const espn = fixturesFromEspnPayload({ events: [nuggets, lakers] }, 'nba');
  assert.equal(espn.length, 2);
  const oddslink = {
    sport_key: 'nba',
    generated_at: '2026-12-02T12:00:00.000Z',
    fixtures: [{
      id: 'oddslink-nuggets',
      away_team: 'Denver Nuggets',
      home_team: 'Philadelphia 76ers',
      commence_time: '2026-12-03T00:00:00.000Z',
      bookmakers: [{
        key: 'pinnacle',
        title: 'Pinnacle',
        kind: 'sportsbook',
        markets: { h2h: [{ name: 'Denver Nuggets', price: -130 }, { name: 'Philadelphia 76ers', price: 110 }] },
      }],
    }],
  };
  const merged = mergeOddsLinkWithEspn(oddslink, espn);
  const board = normalizeOddsBoard(merged, 'nba');
  assert.equal(board.games.length, 2);
  const shared = board.games.find(game => /nuggets/i.test(game.away.name));
  const added = board.games.find(game => /lakers/i.test(game.away.name));
  assert.ok(shared.bookIds.includes('pinnacle'));
  assert.ok(shared.bookIds.includes('draftkings'));
  assert.deepEqual(shared.markets.find(market => market.type === 'spread').options.map(option => option.line), [-6.5, 6.5]);
  const quotes = quotesFromGame(added, board.books);
  assert.equal(quotes.ml.away[0].price, -150);
  assert.equal(quotes.ml.away[0].bk, 'draftkings');
  assert.equal(quotes.spread.away[0].point, -3.5);
  assert.equal(quotes.total.over[0].point, 231.5);
  assert.equal(board.predictions.markets.length, 0);
});
