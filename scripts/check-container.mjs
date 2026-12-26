// Run via stdin in an isolated container. No host files or real credentials.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { vault } from './src/storage/vault.mjs';
import { web } from './src/web/server.mjs';
import { meme } from './src/luna/meme.mjs';
import './src/telegram/app.mjs';
import './src/telegram/setup.mjs';
import './src/storage/ops.mjs';

assert.equal(process.getuid(), 10001);
assert.equal(statSync('/data').mode & 0o777, 0o700);
assert.equal(statSync('/data').uid, 10001);
assert.deepEqual(readdirSync('/app').sort(), ['public', 'src']);
assert.deepEqual(readdirSync('public').sort(), ['index.html', 'link.js', 'mark.svg', 'theme.css']);
assert.deepEqual(readdirSync('src/certs'), ['tbank-root.pem']);
assert.equal(existsSync('src/.env'), false);
assert.ok(
  meme({ before: 'hamster', pose: 'shave', setup: 'До торгов', punch: 'После торгов' }).length > 10000
);

const path = '/data/users.sqlite';
const db = vault(path, randomBytes(32), '-1');
db.put(7, { connections: [{ ref: 'a' }] }, new Map([['a', 'private-synthetic-marker']]));
assert.equal(statSync(path).mode & 0o777, 0o600);
assert.equal(readFileSync(path).includes('private-synthetic-marker'), false);
db.verify();
db.close();

const server = web('https://tags.example.org', null, null, 'ExampleBot');
await new Promise(r => server.listen(0, '127.0.0.1', r));
try {
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal(await (await fetch(base + '/healthz')).text(), 'ok');
  for (const asset of ['/', '/app', '/link.js', '/theme.css', '/mark.svg']) {
    const response = await fetch(base + asset);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
    assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.ok((await response.text()).length > 0);
  }
} finally {
  server.close();
}
console.log('Container checks passed.');
