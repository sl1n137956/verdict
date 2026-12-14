import assert from 'node:assert/strict';
import test from 'node:test';

import { acceptNbaModel, renderNbaModel } from '../dist/nba-model.js';

const model = {
  record: 'nba_model', backtest: { tested_games: 20938, model: { acc: 0.678 }, market_on_line_games: { acc: 0.679 } },
  games: [{
    id: '1', startsAt: '2026-12-15T00:30:00Z', home: 'BOS', away: 'WSH', homeWin: 0.688, margin: 6.1, vsLine: -2.4,
    line: { details: 'BOS -8.5', spread: -8.5 }, why: { 'Team rating': 9.2, Injuries: -7.3, Rest: 0.2 },
    out: { home: [{ name: 'J. Tatum', min: 37 }], away: [] },
  }],
};

test('NBA model panel shows the call, the line gap, why, and who is out', () => {
  const html = renderNbaModel(model);
  assert.match(html, /BOS 69%<\/strong> · by 6\.1/);
  assert.match(html, /Line BOS -8\.5 · model likes WSH 2\.4 pts more/);
  assert.match(html, /Team rating \+9\.2 BOS · Injuries \+7\.3 WSH/);
  assert.doesNotMatch(html, /Rest/);
  assert.match(html, /Out: BOS J\. Tatum/);
  assert.match(html, /20,938 past games/);
});

test('NBA model panel rejects other files and escapes text', () => {
  assert.equal(acceptNbaModel({ record: 'other', games: [] }), null);
  assert.match(renderNbaModel(null, { notice: '<b>x</b>' }), /&lt;b&gt;x&lt;\/b&gt;/);
  const evil = structuredClone(model);
  evil.games[0].out.home[0].name = '<img src=x>';
  assert.doesNotMatch(renderNbaModel(evil), /<img/);
});
