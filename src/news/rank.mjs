import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scoreBatch } from './luna.mjs';
import { titleKey } from './market.mjs';

export function fingerprint(item) {
  return createHash('sha256').update(titleKey(item.title)).digest('hex');
}

export function save(path, data) {
  writeFileSync(path + '.tmp', JSON.stringify(data), { mode: 0o600 });
  renameSync(path + '.tmp', path);
}

export function load(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

// Keep successful batches even if a later request fails or the bot restarts.
export async function rank(items, { dir, key, request, at, cachedOnly }) {
  const file = join(dir, 'news-scores-v1.json');
  const scores = load(file) ?? {};
  for (const [hash, entry] of Object.entries(scores)) {
    if (
      !Number.isInteger(entry?.score) ||
      entry.score < 0 ||
      entry.score > 100 ||
      !Number.isSafeInteger(entry.time) ||
      at - entry.time > 86400000
    )
      delete scores[hash];
  }
  const missing = items.filter(item => !scores[fingerprint(item)]);
  if (cachedOnly && missing.length) return null;
  let next = 0,
    failed;
  async function worker() {
    while (!failed && next < missing.length) {
      const batch = missing.slice(next, next + 100);
      next += 100;
      try {
        const values = await scoreBatch(batch, key, request);
        batch.forEach((item, i) => {
          scores[fingerprint(item)] = { score: values[i], time: at };
        });
        save(file, scores);
      } catch (e) {
        failed = e;
      }
    }
  }
  await Promise.all([worker(), worker()]);
  if (failed) throw failed;
  return items
    .map(x => ({ ...x, score: scores[fingerprint(x)].score }))
    .sort((a, b) => b.score - a.score || b.time - a.time);
}
