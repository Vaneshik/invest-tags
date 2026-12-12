import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {accounts,AccessError,measure,tag,flows,dietz,DAY} from './invest.mjs';
import {links,vault} from './vault.mjs';
import {web} from './web.mjs';
import {randomBytes} from 'node:crypto';

const account={id:'a',type:'ACCOUNT_TYPE_TINKOFF',accessLevel:'ACCOUNT_ACCESS_LEVEL_READ_ONLY'};
const money=units=>({currency:'rub',units:String(units),nano:0});

test('reject mixed, unknown, empty and full-access permissions',async()=>{
  for (const list of [[],[account,{...account,id:'b',accessLevel:'ACCOUNT_ACCESS_LEVEL_FULL_ACCESS'}],
    [{...account,accessLevel:undefined}]]) {
    await assert.rejects(accounts(async()=>({accounts:list})),AccessError);
  }
});
test('combine IIS and brokerage, ignore Invest Box, reset on changes',async()=>{
  const call=async(method,body)=>{
    if (method==='GetAccounts') return {accounts:[account,{...account,id:'b',type:'ACCOUNT_TYPE_TINKOFF_IIS'},
      {...account,id:'c',type:'ACCOUNT_TYPE_INVEST_BOX'}]};
    if (method==='GetPortfolio') return {totalAmountPortfolio:money(55)};
    assert.equal(method,'GetOperationsByCursor');
    assert.ok(body.operationTypes.includes('OPERATION_TYPE_INPUT'));
    return {items:[],hasNext:false};
  };
  const old={ids:['a','b'],history:[30,365].map(n=>({time:Date.now()-n*DAY,value:100}))};
  const data=await measure(call,old);
  assert.deepEqual(data.returns,[10,10]);
  assert.deepEqual((await measure(call,{...old,ids:['a']})).returns,[null,null]);
});
test('Modified Dietz neutralizes deposits, withdrawals and internal transfers',()=>{
  const calc=(value,...amounts)=>dietz({time:0,value:100},{time:10,value},amounts.map(amount=>({time:5,amount})));
  assert.equal(calc(200,100),0);
  assert.equal(calc(215,100),10);
  assert.equal(calc(50,-50),0);
  assert.equal(calc(95,-20,20),-5);
  assert.equal(calc(100,null),null);
  assert.equal(calc(0,-200),null);
});
test('pagination, currency and securities guard',async()=>{
  const result=await flows(async(_,b)=>({
    items:(b.cursor?['INPUT_SECURITIES','INPUT']:['OUTPUT']).map(type=>({
      type:'OPERATION_TYPE_'+type,date:new Date(100).toISOString(),
      payment:{...money(1),currency:b.cursor?'usd':'rub'}
    })),hasNext:!b.cursor,nextCursor:'two'
  }),['a'],0,200);
  assert.deepEqual(result.map(x=>x.amount),[-1,null,null]);
});
test('tags fit Telegram and do not invent missing returns',()=>{
  assert.equal(tag([null,null]),'');
  assert.equal(tag([-2.4,18.7]),'М-2.4% Г+18.7%');
  assert.equal(tag([2,null]),'М+2.0% Г—');
  assert.ok(tag([120.3,999.5]).length<=16);
});
test('encrypted storage survives restart, rejects a different key or chat, deletes',t=>{
  const key=randomBytes(32);
  const filename=join(mkdtempSync(join(tmpdir(),'invest-test-')),'test.sqlite');
  t.after(()=>{unlinkSync(filename); rmdirSync(dirname(filename));});
  let db=vault(filename,key,'-1');
  db.put(1,{token:'dummy'});
  db.close();
  assert.ok(!readFileSync(filename).includes('dummy'));
  for (const wrong of [vault(filename,randomBytes(32),'-1'),vault(filename,key,'-2')]) {
    assert.throws(()=>wrong.get(1));
    wrong.close();
  }
  db=vault(filename,key,'-1');
  assert.deepEqual(db.get(1),{token:'dummy'});
  db.purge(1);
  assert.deepEqual(db.get(1),{removing:true});
  db.drop(1);
  assert.deepEqual(db.ids(),[]);
  db.close();
});
test('one-time form enforces origin, consent and no token reflection',async t=>{
  const pending=links(), origin='https://example.org';
  const calls=[];
  const server=web(origin,pending,(...args)=>calls.push(args));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const code=pending.issue(12);
  const url='http://127.0.0.1:'+server.address().port;
  const page=await fetch(url);
  assert.equal(page.headers.get('referrer-policy'),'same-origin');
  await page.text();
  const send=(source,consent='yes',type='application/x-www-form-urlencoded')=>fetch(url+'/connect',{
    method:'POST',headers:{origin:source,'content-type':type},
    body:new URLSearchParams({code,token:'fake-token-only',consent})
  });
  assert.equal((await send('https://other.invalid')).status,403);
  assert.equal((await send('null')).status,403);
  assert.equal((await send(origin,'yes','text/plain')).status,403);
  assert.equal((await send(origin,'no')).status,400);
  const res=await send(origin,'yes','application/x-www-form-urlencoded; charset=UTF-8');
  assert.equal(res.status,200);
  assert.ok(!(await res.text()).includes('fake-token-only'));
  assert.equal((await send(origin)).status,410);
  assert.deepEqual(calls,[[12,'fake-token-only']]);
});
