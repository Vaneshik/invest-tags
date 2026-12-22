import { hkdfSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { seal, open } from '../storage/vault.mjs';

// One small group. Keep only the active poll and per-user counters, never raw updates.
export function gameStore(dir, secret, group) {
  const context = 'invest-tags/game/v1/' + group;
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.from(group), 'quiz/v1', 32));
  const file = join(dir, 'quiz.enc');
  let state = existsSync(file)
    ? open(key, context, readFileSync(file))
    : { players: {}, recent: [], current: null, lastCommand: 0 };
  return {
    read: () => state,
    edit(fn) {
      const next = structuredClone(state);
      const result = fn(next);
      writeFileSync(file + '.tmp', seal(key, context, next), { mode: 0o600, flush: true });
      renameSync(file + '.tmp', file);
      state = next;
      return result;
    },
  };
}
