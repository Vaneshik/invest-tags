import {DatabaseSync} from 'node:sqlite';
import {chmodSync} from 'node:fs';
import {randomBytes,createCipheriv,createDecipheriv,hkdfSync,createHash} from 'node:crypto';

export function readKey(text) {
  if (!/^[\da-f]{64}$/i.test(text.trim())) throw new Error('Expected 32-byte hex key');
  return Buffer.from(text.trim(),'hex');
}

function seal(key,context,value) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(context));
  const plain=Buffer.from(JSON.stringify(value));
  try {
    const body=Buffer.concat([cipher.update(plain),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),body]);
  } finally { plain.fill(0); }
}

function open(key,context,bytes) {
  const blob=Buffer.from(bytes);
  const decipher=createDecipheriv('aes-256-gcm',key,blob.subarray(0,12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(blob.subarray(12,28));
  const plain=Buffer.concat([decipher.update(blob.subarray(28)),decipher.final()]);
  try { return JSON.parse(plain.toString()); }
  finally { plain.fill(0); }
}

function derive(key,chat) {
  if (key.length!==32) throw new Error('Invalid master key');
  const subkey=label=>Buffer.from(hkdfSync('sha256',key,Buffer.from(String(chat)),'invest-tags/v2/'+label,32));
  return {profile:subkey('profile'),secret:subkey('secret')};
}

export const newRef=()=>randomBytes(12).toString('hex');

// Daily snapshots and active secrets live in separate ciphertexts. A /status
// read never needs to retrieve or decrypt the credential rows.
export function vault(path,key,chat) {
  let keys=derive(key,chat);
  const db=new DatabaseSync(path);
  const context=id=>String(chat)+'/'+id;
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const ids=()=>db.prepare('SELECT id FROM profiles ORDER BY id').all().map(row=>row.id);
  function get(id,source=keys) {
    const row=db.prepare('SELECT data FROM profiles WHERE id=?').get(id);
    return row && open(source.profile,context(id),row.data);
  }
  function credentials(id,source=keys) {
    const rows=db.prepare('SELECT ref,data FROM credentials WHERE id=?').all(id);
    return new Map(rows.map(({ref,data})=>[ref,open(source.secret,context(id)+'/'+ref,data)]));
  }
  function checkRefs(profile,refs) {
    const expected=(profile.connections ?? []).filter(c=>!c.disabled).map(c=>c.ref);
    if (expected.length!==refs.size || expected.some(ref=>!refs.has(ref)) ||
        new Set(expected).size!==expected.length) throw new Error('Inconsistent token references');
  }
  function write(id,profile,values,target=keys) {
    if ('token' in profile || 'tokens' in profile || 'secrets' in profile)
      throw new Error('Use separate credential storage');
    checkRefs(profile,values ?? new Set(db.prepare('SELECT ref FROM credentials WHERE id=?').all(id).map(r=>r.ref)));
    const encrypted=seal(target.profile,context(id),profile);
    db.prepare('INSERT INTO profiles VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(id,encrypted);
    if (values) {
      db.prepare('DELETE FROM credentials WHERE id=?').run(id);
      const put=db.prepare('INSERT INTO credentials VALUES (?,?,?)');
      for (const [ref,token] of values) {
        if (typeof token!=='string' || !token) throw new Error('Empty credential');
        put.run(id,ref,seal(target.secret,context(id)+'/'+ref,token));
      }
    }
  }
  const checkLabel='invest-tags/'+chat+'/check';
  const writeCheck=target=>db.prepare('INSERT OR REPLACE INTO key_check VALUES (1,?)')
    .run(seal(target.profile,checkLabel,2));
  function migrate() {
    // All v1 rows must authenticate before the old table can disappear.
    db.exec('CREATE TABLE profiles(id INTEGER PRIMARY KEY,data BLOB NOT NULL);'+
      'CREATE TABLE credentials(id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,'+
      'ref TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(id,ref));'+
      'CREATE TABLE key_check(id INTEGER PRIMARY KEY,data BLOB NOT NULL)');
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get()) {
      for (const {id,data} of db.prepare('SELECT id,data FROM users').all()) {
        // A v1 NULL tombstone has neither a token nor evidence of which tag to remove.
        if (data==null) continue;
        const {token,...old}=open(key,context(id),data);
        const ref=newRef();
        const entry={ref,number:1,ids:old.ids,added:old.history[0].time};
        write(id,{...old,connections:[entry],nextNumber:2},new Map([[ref,token]]));
      }
      db.exec('DROP TABLE users');
    }
    writeCheck(keys);
    db.exec('PRAGMA user_version=2');
  }
  function verify(source=keys) {
    const check=db.prepare('SELECT data FROM key_check WHERE id=1').get();
    if (open(source.profile,checkLabel,check.data)!==2) throw new Error('Invalid vault');
    if (db.prepare('PRAGMA quick_check').get().quick_check!=='ok' ||
        db.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite integrity check failed');
    for (const id of ids()) checkRefs(get(id,source),credentials(id,source));
  }
  function close() {
    keys.secret.fill(0);
    keys.profile.fill(0);
    db.close();
  }
  try {
    if (path!==':memory:') chmodSync(path,0o600);
    db.exec('PRAGMA secure_delete=ON; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
    const version=db.prepare('PRAGMA user_version').get().user_version;
    if (version===0) transaction(()=>{migrate();verify();});
    else if (version===2) transaction(()=>verify());
    else throw new Error('Unsupported data version');
  } catch (error) {
    close();
    throw error;
  }
  return {
    ids,get,credentials,verify,close,
    put:(id,profile,values)=>transaction(()=>write(id,profile,values)),
    purge(id,tag) { transaction(()=>write(id,{removing:true,published:tag},new Map())); },
    drop(id) { db.prepare('DELETE FROM profiles WHERE id=?').run(id); },
    rotate(next) {
      const target=derive(next,chat);
      transaction(()=>{
        for (const id of ids()) write(id,get(id),credentials(id),target);
        writeCheck(target);
        verify(target);
      });
      keys.secret.fill(0);
      keys.profile.fill(0);
      keys=target;
    }
  };
}

// An authenticated Mini App session grants one operation on one profile.
// Only the digest lives in memory. A new launch invalidates the previous form.
export function links(now=Date.now) {
  const byUser=new Map(), byDigest=new Map();
  const hash=s=>createHash('sha256').update(s).digest('hex');
  function revoke(id) {
    byDigest.delete(byUser.get(id));
    byUser.delete(id);
  }
  function peek(code) {
    if (typeof code!=='string' || !/^[a-f0-9]{64}$/.test(code)) return;
    const link=byDigest.get(hash(code));
    if (link && link.until<=now()) {revoke(link.id);return;}
    return link;
  }
  return {
    issue(id,action={mode:'add'}) {
      for (const link of byDigest.values()) if (link.until<=now()) revoke(link.id);
      revoke(id);
      const code=randomBytes(32).toString('hex');
      const digest=hash(code);
      byUser.set(id,digest);
      byDigest.set(digest,{id,action,until:now()+600000});
      return code;
    },
    revoke,peek,
    consume(code) {
      const link=peek(code);
      if (link) revoke(link.id);
      return link;
    }
  };
}
