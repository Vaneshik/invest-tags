import { AccessError, client } from '../transport.mjs';
import { accounts, measure, income, rebaseHistory } from './returns.mjs';
import { newRef } from '../storage/vault.mjs';

export const BATCH_SIZE = 10;

export class LinkError extends Error {
  constructor(code, index) {
    super(code);
    this.code = code;
    this.index = index;
  }
}

export function validateBatch(tokens, mode) {
  if (!Array.isArray(tokens) || tokens.length < 1 || tokens.length > (mode === 'replace' ? 1 : BATCH_SIZE))
    throw new LinkError('batch');
  const seen = new Set();
  for (const [i, t] of tokens.entries()) {
    if (typeof t !== 'string' || !/^[!-~]{10,512}$/.test(t)) throw new LinkError('format', i + 1);
    if (seen.has(t)) throw new LinkError('duplicate', i + 1);
    seen.add(t);
  }
}

// Numbers are stable labels for the participant. Replacing a credential
// changes its opaque ref, invalidating buttons that referred to its old value.
export function editConnections(profile, stored, action, tokens) {
  const values = new Map(stored);
  const connections = [...(profile?.connections ?? [])];
  let nextNumber = profile?.nextNumber ?? 1;
  const fresh = new Map();
  if (action.mode === 'remove') {
    const index = connections.findIndex(c => c.ref === action.ref);
    if (index < 0) throw new LinkError('stale');
    values.delete(action.ref);
    connections.splice(index, 1);
  } else if (['add', 'replace'].includes(action.mode)) {
    validateBatch(tokens, action.mode);
    const replace = action.mode === 'replace';
    const target = replace ? connections.findIndex(c => c.ref === action.ref) : -1;
    if (replace && target < 0) throw new LinkError('stale');
    const known = new Set(values.values());
    for (const [i, t] of tokens.entries()) {
      if (known.has(t)) throw new LinkError('existing', i + 1);
      const ref = newRef(),
        added = Date.now();
      if (replace) {
        values.delete(action.ref);
        connections[target] = { ref, number: connections[target].number, added };
      } else {
        connections.push({ ref, number: nextNumber++, added });
      }
      values.set(ref, t);
      fresh.set(ref, i + 1);
    }
  } else if (action.mode !== 'refresh') throw new LinkError('stale');
  return { connections, nextNumber, values, fresh };
}

export const uniqueIds = connections =>
  [...new Set(connections.flatMap(c => [...c.ids, ...(c.unavailable ?? [])]))].sort();

// Authorize each credential independently. Route once per account ID, never
// sum per-token percentages. An overlap is useful for gradual key rotation.
export async function resolveConnections(edit, makeClient = client) {
  const values = new Map(edit.values);
  const checked = [];
  const routes = new Map();
  for (const entry of edit.connections) {
    if (entry.disabled) {
      checked.push(entry);
      continue;
    }
    const token = values.get(entry.ref);
    if (!token) throw new Error('Missing credential');
    const call = makeClient(token);
    try {
      const ids = await accounts(call);
      // A token may still work while the API stops listing one account.
      // Remember the gap until access returns or the user edits that slot.
      const prior = entry.ids ? uniqueIds([entry]) : [];
      const unavailable = prior.filter(id => !ids.includes(id));
      checked.push({ ...entry, ids, unavailable });
      for (const id of ids) if (!routes.has(id)) routes.set(id, call);
    } catch (e) {
      const index = edit.fresh.get(entry.ref);
      if (index) throw new LinkError(e instanceof AccessError ? 'access' : 'temporary', index);
      if (!(e instanceof AccessError)) throw e;
      // Preserve coverage information so the bot cannot silently publish a
      // smaller portfolio. Discard only the rejected secret on commit.
      checked.push({ ...entry, disabled: true });
      values.delete(entry.ref);
    }
  }
  const ids = [...routes.keys()].sort();
  const missing = uniqueIds(checked).filter(id => !routes.has(id));
  const call = (method, body) => {
    if (method === 'GetAccounts') throw new Error('Use verified account union');
    const scoped = method === 'GetPortfolio' || method === 'GetOperationsByCursor';
    const route = scoped ? routes.get(body.accountId) : routes.values().next().value;
    if (!route) throw new Error('No route');
    return route(method, body);
  };
  return { connections: checked, nextNumber: edit.nextNumber, values, ids, missing, call };
}

export async function calculate(profile, resolved) {
  const { connections, nextNumber, ids, missing, call } = resolved;
  const base = { connections, nextNumber, published: profile?.published ?? '' };
  if (missing.length || !ids.length) {
    const expected = uniqueIds(connections);
    return {
      ...base,
      ids: expected,
      history: rebaseHistory(profile ?? {}, expected),
      returns: [null, null],
      estimated: [false, false],
      paused: true,
      missing: missing.length,
    };
  }
  return { ...base, ...(await measure(call, profile ?? {}, ids)) };
}

export async function payoutReport(resolved, stats) {
  if (resolved.missing.length || !resolved.ids.length) throw new LinkError('paused');
  return income(resolved.call, resolved.ids, Date.now(), stats);
}

// Remove locally first, even if the broker is offline. Do not retain amounts
// attributable to accounts which have just been disconnected.
export function afterRemoval(profile, edit) {
  const ids = uniqueIds(edit.connections);
  return {
    connections: edit.connections,
    nextNumber: edit.nextNumber,
    ids,
    history: rebaseHistory(profile, ids),
    trackingSince: Date.now(),
    returns: [null, null],
    estimated: [false, false],
    recalculate: true,
    published: profile.published,
  };
}
