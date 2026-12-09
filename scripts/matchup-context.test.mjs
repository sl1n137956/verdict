import assert from 'node:assert/strict';
import test from 'node:test';
import { handleMatchupContext } from '../dist/matchup-context.js';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function scoreboard(id, away, home, date) {
  return {
    events: [{
      id,
      date,
      competitions: [{
        id,
        date,
        timeValid: true,
        status: { type: { state: 'pre', completed: false, name: 'STATUS_SCHEDULED', description: 'Scheduled' } },
        competitors: [
          { homeAway: 'away', team: { id: '11', displayName: away, abbreviation: 'AWY', location: 'Away', name: 'Falcons' } },
          { homeAway: 'home', team: { id: '22', displayName: home, abbreviation: 'HME', location: 'Home', name: 'Hawks' } },
        ],
        odds: [{
          provider: { displayName: 'DraftKings' },
          moneyline: { away: { close: { odds: '-150' } }, home: { close: { odds: '+130' } } },
        }],
      }],
    }],
  };
}

async function withFetch(handler, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), redirect: init?.redirect });
    return handler(String(url), init);
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

test('matchup context reads site.api.espn.com without redirect error', async () => {
  const startsAt = '2026-12-10T00:00:00.000Z';
  await withFetch((url) => {
    if (url.includes('/scoreboard')) return jsonResponse(scoreboard('401000001', 'Away Falcons', 'Home Hawks', startsAt));
    return jsonResponse({ error: 'summary unavailable' }, 404);
  }, async (calls) => {
    const request = new Request(`https://verdict-web.pages.dev/api/matchup-context?${new URLSearchParams({
      sport: 'nba', away: 'Away Falcons', home: 'Home Hawks', startsAt, view: 'odds',
    })}`);
    const response = await handleMatchupContext(request);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.matched, true);
    assert.deepEqual(body.teams.map((team) => team.name), ['Away Falcons', 'Home Hawks']);
    assert.deepEqual(body.espnMoneyline, { book: 'DraftKings', prices: { away: -150, home: 130 } });
    assert.equal(body.prediction, null);
    assert.deepEqual(body.notes, []);
    assert.ok(calls.length >= 1);
    for (const call of calls) {
      const host = new URL(call.url).hostname;
      assert.equal(host, 'site.api.espn.com');
      assert.equal(call.redirect, 'manual');
    }
  });
});

test('a failed ESPN scoreboard stays empty instead of inventing a matchup', async () => {
  const startsAt = '2026-06-01T00:00:00.000Z';
  await withFetch(() => jsonResponse('<html><h1>403 Forbidden</h1></html>', 403), async () => {
    const response = await handleMatchupContext(new Request(`https://verdict-web.pages.dev/api/matchup-context?${new URLSearchParams({
      sport: 'nhl', away: 'Away Falcons', home: 'Home Hawks', startsAt, view: 'odds',
    })}`));
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.matched, false);
    assert.equal(body.reason, 'source_unavailable');
    assert.deepEqual(body.teams, []);
    assert.deepEqual(body.notes, []);
    assert.equal(body.espnMoneyline, undefined);
    assert.equal(body.prediction, undefined);
  });
});

test('an ESPN fetch that throws is the same empty 503', async () => {
  const startsAt = '2026-07-01T00:00:00.000Z';
  await withFetch(() => {
    throw new TypeError('Invalid redirect value. Use "follow" or "manual".');
  }, async () => {
    const response = await handleMatchupContext(new Request(`https://verdict-web.pages.dev/api/matchup-context?${new URLSearchParams({
      sport: 'nba', away: 'Away Falcons', home: 'Home Hawks', startsAt, view: 'odds',
    })}`));
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.reason, 'source_unavailable');
    assert.deepEqual(body.teams, []);
  });
});
