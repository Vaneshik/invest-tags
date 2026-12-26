import { deflateRawSync, inflateRawSync } from 'node:zlib';

const DAY = 86400000;
const limit = 32000;

// Keep only successful marks actually used in this reconstruction. The packed
// data lives inside the encrypted profile, never in a shared instrument log.
export function marketMarks(packed, now) {
  let prior = new Map();
  if (packed) {
    try {
      const raw = inflateRawSync(Buffer.from(packed, 'base64'), { maxOutputLength: 8 * 1024 * 1024 });
      prior = new Map(JSON.parse(raw.toString()));
    } catch {
      // Discard a broken cache and load the prices again.
    }
  }
  const used = new Map();
  return {
    get(key) {
      const row = used.get(key) ?? prior.get(key);
      if (!row || row[0] > now || now - row[0] >= DAY) return;
      if (used.size < limit) used.set(key, row);
      return row.slice(1);
    },
    put(key, mark) {
      if (used.size < limit && mark.every(Number.isFinite)) used.set(key, [now, ...mark]);
    },
    pack() {
      // A failed range request can stop reconstruction before later dates.
      // Retain still-valid entries without renewing their original timestamps.
      for (const [key, row] of prior) {
        if (used.size >= limit) break;
        if (!used.has(key) && row[0] <= now && now - row[0] < DAY) used.set(key, row);
      }
      if (!used.size) return;
      return deflateRawSync(JSON.stringify([...used]), { level: 1 }).toString('base64');
    },
  };
}
