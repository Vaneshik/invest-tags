import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';

export function vault(path,key,chat) {
  if (key.length !== 32) throw new Error('Expected 32 byte key');
  const db = new DatabaseSync(path);
  db.exec('PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, data BLOB)');
  const aad = id => Buffer.from(chat + '/' + id);
  return {
    ids: () => db.prepare('SELECT id FROM users').all().map(row => row.id),
    get(id) {
      const row = db.prepare('SELECT data FROM users WHERE id=?').get(id);
      if (!row) return;
      if (!row.data) return {removing:true};
      const data = Buffer.from(row.data);
      const decipher = createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
      decipher.setAAD(aad(id));
      decipher.setAuthTag(data.subarray(12,28));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]));
    },
    put(id,record) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(aad(id));
      const body = Buffer.concat([cipher.update(JSON.stringify(record)),cipher.final()]);
      db.prepare('INSERT OR REPLACE INTO users VALUES (?,?)')
        .run(id,Buffer.concat([iv,cipher.getAuthTag(),body]));
    },
    purge(id) { db.prepare('UPDATE users SET data=NULL WHERE id=?').run(id); },
    drop(id) { db.prepare('DELETE FROM users WHERE id=?').run(id); },
    close() { db.close(); }
  };
}

export function links() {
  const pending = new Map();
  return {
    issue(id) {
      const code = randomBytes(32).toString('hex');
      pending.set(id,{code,until:Date.now()+600000});
      return code;
    },
    revoke(id) { pending.delete(id); },
    consume(code) {
      for (const [id,item] of pending) {
        if (item.until <= Date.now()) pending.delete(id);
        else if (item.code === code) {
          pending.delete(id);
          return id;
        }
      }
    }
  };
}
