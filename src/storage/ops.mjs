import { DatabaseSync, backup } from 'node:sqlite';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  renameSync,
  statSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { vault, readKey } from './vault.mjs';

const read = path => readFileSync(path, 'utf8').trim();
const dbPath = dir => join(dir, 'users.sqlite');
function identity(dir, env) {
  function one(name, value, re, optional = false) {
    const file = join(dir, name);
    const saved = existsSync(file) ? read(file) : '';
    if (saved && value && value !== saved) throw new Error('Configured ID differs from saved ID');
    const chosen = saved || value;
    if (!chosen && optional) return '';
    if (!re.test(chosen ?? '')) throw new Error('Missing or invalid ID');
    return chosen;
  }
  return {
    chat: one('group-id', env.CHAT_ID, /^-[1-9]\d*$/),
    owner: one('owner-id', env.OWNER_ID, /^[1-9]\d*$/, true),
  };
}
function existing(path) {
  if (!statSync(path).isFile() || !statSync(path).size) throw new Error('No database');
  const db = new DatabaseSync(path, { readOnly: true });
  if (db.prepare('PRAGMA user_version').get().user_version !== 2) {
    db.close();
    throw new Error('Expected v2');
  }
  return db;
}
async function snapshot(dir, file) {
  const db = existing(dbPath(dir));
  try {
    await backup(db, file);
  } finally {
    db.close();
  }
  chmodSync(file, 0o600);
}
function checked(file, key, chat, next) {
  const store = vault(file, key, chat);
  try {
    if (next) store.rotate(next);
  } finally {
    store.close();
  }
}
function writeIdentity(dir, { chat, owner }) {
  const opts = { mode: 0o600, flag: 'wx' };
  writeFileSync(join(dir, 'group-id'), chat, opts);
  if (owner) writeFileSync(join(dir, 'owner-id'), owner, opts);
}

// Intended for a one-off Compose container. No network calls, token exports
// or plaintext portfolio files. Only backup may run alongside the bot.
export async function maintain(
  command,
  { data = '/data', out = '/backup', secrets = '/run/secrets', env = process.env } = {}
) {
  if (!['backup', 'verify', 'rotate', 'restore'].includes(command)) throw new Error('Unknown command');
  const ids = identity(command === 'restore' ? out : data, env);
  const key = readKey(read(join(secrets, 'key')));
  let next;
  try {
    if (command === 'backup') {
      const temp = mkdtempSync(join(out, '.pending-'));
      chmodSync(temp, 0o700);
      const file = dbPath(temp);
      await snapshot(data, file);
      checked(file, key, ids.chat);
      writeIdentity(temp, ids);
      const name =
        'invest-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(3).toString('hex');
      renameSync(temp, join(out, name));
      return name;
    }
    if (command === 'restore') {
      if (
        [
          'users.sqlite',
          'users.sqlite-journal',
          'users.sqlite-wal',
          'users.sqlite-shm',
          'owner-id',
          'group-id',
        ].some(name => existsSync(join(data, name)))
      )
        throw new Error('Use an empty volume');
      const temp = join(data, '.restore-' + randomBytes(12).toString('hex'));
      await snapshot(out, temp);
      checked(temp, key, ids.chat);
      writeIdentity(data, ids);
      renameSync(temp, dbPath(data));
      return 'restored';
    }
    existing(dbPath(data)).close();
    if (command === 'rotate') {
      next = readKey(read(join(secrets, 'next-key')));
      if (key.equals(next)) throw new Error('Expected a new key');
    }
    checked(dbPath(data), key, ids.chat, next);
    return command === 'rotate' ? 'rotated' : 'verified';
  } finally {
    key.fill(0);
    next?.fill(0);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  try {
    console.log(await maintain(process.argv[2]));
  } catch {
    console.error('Операция не завершена. Проверьте команду, тома, права, ID группы и ключ.');
    process.exitCode = 1;
  }
}
