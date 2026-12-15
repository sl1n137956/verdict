import test from 'node:test';
import assert from 'node:assert/strict';
import { pushAll, readCode } from './send-push.mjs';

const code = btoa(JSON.stringify({ sub: { endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } }, pub: 'PUB', priv: 'PRIV' }));

test('readCode rejects anything that is not an alert code', () => {
  assert.throws(() => readCode(btoa('{"sub":{}}')), /not a Verdict alert code/);
  assert.equal(readCode(code).pub, 'PUB');
});

test('pushAll sends one notification per pick with the saved keys', async () => {
  const calls = [];
  const webpush = { setVapidDetails: (...a) => calls.push(a), sendNotification: async (sub, body) => calls.push([sub.endpoint, JSON.parse(body)]) };
  assert.equal(await pushAll([{ title: 'Pick: A', body: 'line 1\n\nline 2' }], code, webpush), 1);
  assert.deepEqual(calls[0], ['https://verdict-web.pages.dev', 'PUB', 'PRIV']);
  assert.deepEqual(calls[1], ['https://push.example/x', { title: 'Pick: A', body: 'line 1\nline 2', url: './#models' }]);
});
