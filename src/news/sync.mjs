import { writeFile, rename } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { isIPv4 } from 'node:net';
import { validateFeed } from './market.mjs';

// Runs in a separate container. Only the public snapshot volume is shared.
export async function sync(peer, file, request = fetch) {
  if (!isIPv4(peer) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(peer))
    throw new Error('Expected private IPv4');
  const response = await request('http://' + peer + ':18767/market.json', {
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  const size = Number(response.headers.get('content-length'));
  if (!response.ok || !(size > 0 && size <= 6 * 1024 * 1024) || response.headers.has('content-encoding'))
    throw new Error('Invalid snapshot');
  const body = await response.text();
  if (Buffer.byteLength(body) !== size) throw new Error('Incomplete snapshot');
  validateFeed(JSON.parse(body), Date.now());
  await writeFile(file + '.tmp', body, { mode: 0o644 });
  await rename(file + '.tmp', file);
}

if (import.meta.main) {
  for (;;) {
    try {
      await sync(process.env.NEWS_PEER, '/data/market.json');
      await wait(5 * 60000);
    } catch {
      console.warn('Не удалось получить заголовки. Повтор через минуту.');
      await wait(60000);
    }
  }
}
