import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {accounts,AccessError,measure,tag,flows,dietz,DAY,income,needsUpdate} from './invest.mjs';
import {incomeText,confirmConnection,statusText} from './messages.mjs';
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
  const data={connections:[{ref:'abc'}]};
  const values=new Map([['abc','dummy']]);
  assert.throws(()=>db.put(1,{token:'dummy'}));
  db.put(1,data,values);
  db.close();
  assert.ok(!readFileSync(filename).includes('dummy'));
  assert.throws(()=>vault(filename,randomBytes(32),'-1'));
  assert.throws(()=>vault(filename,key,'-2'));
  db=vault(filename,key,'-1');
  assert.deepEqual(db.get(1),data);
  assert.deepEqual(db.credentials(1),values);
  db.purge(1,'old');
  assert.deepEqual(db.get(1),{removing:true,published:'old'});
  assert.equal(db.credentials(1).size,0);
  db.drop(1);
  assert.deepEqual(db.ids(),[]);
  db.close();
});
test('one-time form enforces origin, consent and no token reflection',async t=>{
  const pending=links(), origin='https://example.org';
  const calls=[];
  const notifications=[];
  const server=web(origin,pending,async (id,token)=>{
    calls.push([id,[...token]]);
    return confirmConnection(id,{ids:['account-id'],history:[{time:0}]},
      async (target,text)=>notifications.push({target,text}));
  },'ExampleBot');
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
  const receipt=await res.json();
  assert.equal(receipt.notified,true);
  assert.equal(receipt.count,1);
  assert.equal(receipt.username,'ExampleBot');
  assert.doesNotMatch(JSON.stringify([receipt,notifications]),/fake-token-only|account-id/);
  assert.equal((await send(origin)).status,410);
  assert.deepEqual(calls,[[12,['fake-token-only']]]);
  assert.equal(notifications.length,1);
  assert.equal(notifications[0].target,12);
  assert.match(notifications[0].text,/подключены/);
});

test('Telegram failure does not invalidate a completed link, dates use Moscow time',async()=>{
  const data={ids:['a'],history:[{time:Date.parse('2026-12-11T22:30:00Z')}],returns:[null,null]};
  const result=await confirmConnection(1,data,async()=>{throw new Error('offline')});
  assert.equal(result.notified,false);
  assert.deepEqual(result.values,['недоступно','недоступно']);
  assert.match(statusText(data),/Снимки ожидаются с 11.01.2027/);
});

const op=(id,type,units,time,currency='rub')=>({
  id,type:'OPERATION_TYPE_'+type,state:'OPERATION_STATE_EXECUTED',
  date:new Date(time).toISOString(),payment:{...money(units),currency}
});
test('income totals preserve currencies, corrections, account boundaries and cursor overlap',async()=>{
  const now=400*DAY;
  const call=async (_,b)=>{
    assert.deepEqual(b.operationTypes,['OPERATION_TYPE_COUPON','OPERATION_TYPE_DIVIDEND','OPERATION_TYPE_DIV_EXT']);
    if(b.accountId==='b') return {items:[op('1','COUPON',5,now)],hasNext:false};
    if(!b.cursor) return {items:[op('1','COUPON',10,now-DAY)],hasNext:true,nextCursor:'2'};
    return {items:[op('1','COUPON',10,now-DAY),op('2','DIVIDEND',3,now-30*DAY,'usd'),
      op('3','COUPON',-1,now),op('4','DIV_EXT',-2,now),op('5','COUPON',1,now-365*DAY),
      {...op('6','DIVIDEND',20,now),state:'OPERATION_STATE_CANCELED'},
      {...op('7','DIVIDEND',1,now),payment:{...money(1),nano:250000000}}
    ],hasNext:false};
  };
  const result=await income(call,['a','b'],now);
  assert.deepEqual(result[0].totals,{COUPON:{RUB:14000000000n},DIV_EXT:{RUB:2000000000n},DIVIDEND:{RUB:1250000000n}});
  assert.equal(result[1].totals.DIVIDEND.USD,3000000000n);
  assert.equal(result[1].totals.COUPON.RUB,14000000000n);
  assert.match(incomeText(result),/14,00 ₽/);
});
test('count ordinary payouts once via portfolio value, adjust card distributions and withdrawals',async()=>{
  const call=async (_,b)=>({hasNext:false,items:[
    op('a','COUPON',10,1),op('b','DIVIDEND',5,1),op('c','DIVIDEND_TAX',-1,2),
    op('d','DIV_EXT',-4,10),op('e','OUTPUT',-5,10)
  ].filter(x=>b.operationTypes.includes(x.type))});
  const movements=await flows(call,['a'],0,10);
  assert.deepEqual(movements.map(m=>m.amount),[-4,-5]);
  assert.equal(dietz({time:0,value:100},{time:10,value:109},movements),18);
});

test('connection during the day still gets a daily close, with catch-up after downtime',()=>{
  const at=t=>Date.parse('2026-03-10T'+t+':00+03:00');
  const data=time=>({estimated:[false,false],history:[{time}]});
  assert.equal(needsUpdate(data(at('10:00')),at('21:59')),false);
  assert.equal(needsUpdate(data(at('10:00')),at('22:00')),true);
  assert.equal(needsUpdate(data(at('22:00')),at('23:30')),false);
  assert.equal(needsUpdate(data(at('22:10')),at('21:52')+DAY),false);
  assert.equal(needsUpdate(data(at('22:10')),at('22:05')+DAY),true);
  assert.equal(needsUpdate(data(at('10:00')),at('00:01')+DAY),true);
});
