import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createCipheriv} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {vault,links,readKey} from './vault.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'invest-vault-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {path:join(dir,'test.sqlite'),key:randomBytes(32),chat:'-1024'};
}
function legacy({path,key,chat},corrupt=false) {
  const db=new DatabaseSync(path);
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, data BLOB)');
  const old={ids:['unique-fake-account'],history:[{time:123,value:340}],
    returns:[1,2],estimated:[false,false],published:'М+1% Г+2%'};
  for (const id of [1,2]) {
    const iv=randomBytes(12);
    const enc=createCipheriv('aes-256-gcm',key,iv);
    enc.setAAD(Buffer.from(chat+'/'+id));
    const body=Buffer.concat([enc.update(JSON.stringify({...old,token:'legacy-canary-'+id})),enc.final()]);
    if (corrupt && id===2) body[0]^=1;
    db.prepare('INSERT INTO users VALUES (?,?)').run(id,Buffer.concat([iv,enc.getAuthTag(),body]));
  }
  db.close();
  return old;
}

test('migrate v1 once, preserve all history, scope secrets and rotate master key',t=>{
  const f=fixture(t);
  const old=legacy(f);
  let db=vault(f.path,f.key,f.chat);
  const profile=db.get(1);
  assert.deepEqual(profile.history,old.history);
  assert.deepEqual(profile.returns,old.returns);
  assert.equal(profile.published,old.published);
  assert.equal(profile.connections[0].number,1);
  assert.ok(!JSON.stringify(profile).includes('legacy-canary'));
  const ref=profile.connections[0].ref;
  assert.equal(db.credentials(1).get(ref),'legacy-canary-1');
  const next=randomBytes(32);
  db.rotate(next);
  db.close();
  assert.throws(()=>vault(f.path,f.key,f.chat));
  db=vault(f.path,next,f.chat);
  assert.deepEqual(db.get(1),profile);
  assert.equal(db.credentials(1).get(ref),'legacy-canary-1');
  assert.equal([...db.credentials(2).values()][0],'legacy-canary-2');
  db.close();
  const raw=readFileSync(f.path);
  for (const s of ['legacy-canary','unique-fake-account',old.published]) assert.ok(!raw.includes(s));
  if (process.platform!=='win32') assert.equal(statSync(f.path).mode&0o777,0o600);
});

test('migration rolls back all users when one record cannot authenticate',t=>{
  const f=fixture(t);
  legacy(f,true);
  assert.throws(()=>vault(f.path,f.key,f.chat));
  const db=new DatabaseSync(f.path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n,2);
  assert.throws(()=>db.prepare('SELECT * FROM profiles'));
  db.close();
});

test('failed write is atomic and ciphertext is bound to the correct slot',t=>{
  const f=fixture(t);
  const db=vault(f.path,f.key,f.chat);
  const data={connections:[{ref:'a'},{ref:'b'}]};
  const values=new Map([['a','AAA'],['b','BBB']]);
  db.put(4,data,values);
  assert.throws(()=>db.put(4,{...data,changed:true},new Map([['a','CCC'],['b','']])));
  assert.deepEqual(db.get(4),data);
  assert.deepEqual(db.credentials(4),values);
  db.close();
  const raw=new DatabaseSync(f.path);
  raw.exec("UPDATE credentials SET data=(SELECT data FROM credentials WHERE ref='a') WHERE ref='b'");
  raw.close();
  assert.throws(()=>vault(f.path,f.key,f.chat));
});
test('new links replace old links, expire, and carry the operation only on the server',()=>{
  let now=0;
  const store=links(()=>now);
  const a=store.issue(11), b=store.issue(11,{mode:'replace',ref:'r'});
  assert.equal(store.consume(a),undefined);
  assert.deepEqual(store.consume(b).action,{mode:'replace',ref:'r'});
  assert.equal(store.consume(b),undefined);
  const c=store.issue(12);
  now=600000;
  assert.equal(store.consume(c),undefined);
  assert.equal(readKey('ab'.repeat(32)+'\n').length,32);
  assert.throws(()=>readKey('ab'.repeat(32)+'!'));
});
