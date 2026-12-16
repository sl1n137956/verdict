import assert from 'node:assert/strict';
import test from 'node:test';
import { HARD_FLOOR } from '../dist/model/odds.js';
import { learnBand, defaultLearnState } from '../dist/model/learn.js';
import { qualifiesGame, POD_PRIOR } from '../dist/model/locks.js';

const oldPod = { ...POD_PRIOR, G: { ...POD_PRIOR.G, lo: -250 } };

test('the default Pick of the Day band starts at the floor', () => {
  assert.equal(HARD_FLOOR, -150);
  assert.equal(POD_PRIOR.G.lo, HARD_FLOOR);
  assert.equal(defaultLearnState().pod.G.lo, HARD_FLOOR);
});

test('Pick of the Day takes a Pick priced exactly at the floor, and nothing shorter, even from an old saved −250 band', () => {
  const pick = { verdict: 'good', started: false, ms: 'sharp', est: 0.7, price: HARD_FLOOR };
  assert.equal(qualifiesGame(pick), true);
  assert.equal(qualifiesGame(pick, oldPod), true);
  assert.equal(qualifiesGame({ ...pick, price: HARD_FLOOR - 1 }, oldPod), false);
  assert.equal(qualifiesGame({ ...pick, price: -200 }, oldPod), false);
});

test('the learned price band never goes below the floor, even from an old saved −250 band', () => {
  const rows = [];
  for (let i = 0; i < 60; i++) rows.push({ pr: -140, res: i % 3 ? 'win' : 'loss' });
  for (let i = 0; i < 60; i++) rows.push({ pr: 120, res: i % 2 ? 'win' : 'loss' });
  for (let i = 0; i < 40; i++) rows.push({ pr: -240, res: 'loss' });
  assert.ok(learnBand(rows, { lo: -250, hi: null }).lo >= HARD_FLOOR);
  assert.ok(learnBand(rows).lo >= HARD_FLOOR);
  assert.equal(learnBand(rows.slice(0, 10), { lo: -250, hi: null }).lo, HARD_FLOOR);
});
