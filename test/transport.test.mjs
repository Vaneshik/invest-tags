import test from 'node:test';
import assert from 'node:assert/strict';
import { client, telegram } from '../src/transport.mjs';

test('only allowlisted read methods can use the broker client, never Telegram or an arbitrary host', async () => {
  const A = 'unit-only-token-A';
  const send = async options => {
    assert.equal(options.hostname, 'invest-public-api.tbank.ru');
    assert.equal(options.headers.Authorization, 'Bearer ' + A);
    assert.ok(!JSON.stringify(options.body).includes(A));
    return { ok: true };
  };
  const call = client(A, send);
  assert.ok((await call('GetAccounts', {})).ok);
  assert.ok((await call('GetInstrumentBy', {})).ok);
  await assert.rejects(call('OtherService'), /Service request failed/);
  const tg = telegram('1:dummy', async options => {
    assert.equal(options.hostname, 'api.telegram.org');
    assert.equal(options.headers, undefined);
    assert.ok(!options.path.includes(A));
    return { ok: true, result: true };
  });
  assert.equal(await tg('getMe'), true);
  const fail = client(A, async () => {
    throw new Error('upstream echoed ' + A);
  });
  await assert.rejects(fail('GetAccounts'), e => !String(e).includes(A));
});
