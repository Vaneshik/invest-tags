import test from 'node:test';
import assert from 'node:assert/strict';
import {DAY,measure,tag,needsUpdate} from './invest.mjs';
import {reconstruct} from './history.mjs';
import {statusText,receipt} from './messages.mjs';

const money=units=>({units:String(units),nano:0,currency:'rub'});
const asset=(instrumentType,quantity,price)=>({
  instrumentType,instrumentUid:instrumentType,quantity:money(quantity),currentPrice:money(price)
});
const cash=q=>({...asset('currency',q,1),ticker:'RUB'});
const at=Date.parse('2026-11-12T19:00:00Z');
const candle=(time,price)=>({time,isComplete:true,close:money(price)});
const book=[{totalAmountPortfolio:money(340),positions:[cash(100),asset('share',2,120)]}];

test('reverse trades, coupon, dividend, tax, fee and funding. Use prior close, not future data',async()=>{
  const ledger=[
    ['BUY',-120,1],['SELL',110,1],['INPUT',50],['COUPON',3],
    ['DIVIDEND',10],['DIVIDEND_TAX',-1],['BROKER_FEE',-2]
  ].map(([kind,units,quantity])=>({kind,payment:money(units),quantity,uid:'share',type:'share',time:at+1}));
  const call=async()=>({candles:[candle('2026-11-13',111),candle('2026-11-11',100)]});
  assert.equal(await reconstruct(call,book,ledger,at),250);
});

test('value fully sold historical bonds at historical nominal plus accrued interest',async()=>{
  const call=async method=>method==='GetCandles'?{candles:[candle('2026-11-12',97)]}:
    {accruedInterests:[{date:'2026-11-12',nominal:money(900),value:money(5)}]};
  const portfolio=[{positions:[cash(1800)],totalAmountPortfolio:money(1800)}];
  const sale={kind:'SELL',payment:money(1800),uid:'bond',type:'bond',quantity:2,time:at+1};
  assert.equal(await reconstruct(call,portfolio,[sale],at),2*(873+5));
});
test('reject unreliable history without partial sums',async()=>{
  assert.equal(await reconstruct(async()=>({candles:[]}),book,[],at),null);
  for(const entry of [{kind:'INPUT_SECURITIES'},{kind:'INPUT',payment:{...money(1),currency:'usd'}},
    {kind:'BUY',quantity:3,type:'share',uid:'share',payment:money(-20)}]) {
    assert.equal(await reconstruct(async()=>({candles:[candle('2026-11-12',99)]}),book,[{time:at+1,...entry}],at),null);
  }
});
test('first connection uses both historical closes and later prefers actual snapshots independently',async()=>{
  const end=Date.parse('2026-12-12T19:05:00Z');
  const saved=Date.now;
  Date.now=()=>end;
  try {
    let count=0;
    async function call(method,b) {
      if(method==='GetAccounts') return {accounts:[{id:'a',accessLevel:'ACCOUNT_ACCESS_LEVEL_READ_ONLY',type:'ACCOUNT_TYPE_TINKOFF'}]};
      if(method==='GetPortfolio') return book[0];
      if(method==='GetOperationsByCursor') return {items:[],hasNext:false};
      count++;
      const date=b.to.slice(0,10);
      return {candles:[candle(date,date==='2026-11-12'?100:150)]};
    }
    const first=await measure(call,{});
    assert.equal(count,2);
    assert.deepEqual(first.estimated,[true,true]);
    assert.equal(tag(first.returns,first.estimated),'~М+13.3% Г-15.0%');
    assert.match(statusText(first),/~\+13.33%/);
    assert.deepEqual(receipt(first).values,['~+13.33%','~-15.00%']);
    const next=await measure(call,{ids:['a'],history:[{time:end-30*DAY,value:340}]});
    assert.equal(count,3);
    assert.deepEqual(next.estimated,[false,true]);
    assert.deepEqual(next.returns,[0,-15]);
    assert.equal(next.history.length,2);
  } finally {Date.now=saved}
});
test('migrate an existing account immediately, then refresh once after 22:00 Moscow time',()=>{
  const time=Date.parse('2026-12-12T20:02:25Z');
  const record={history:[{time}]};
  assert.equal(needsUpdate(record,time),true);
  record.estimated=[true,true];
  assert.equal(needsUpdate(record,time+1000),false);
  assert.equal(needsUpdate(record,Date.parse('2026-12-13T18:59:59Z')),false);
  const due=Date.parse('2026-12-13T19:00:00Z');
  assert.equal(needsUpdate(record,due),true);
  record.history.push({time:due});
  assert.equal(needsUpdate(record,due+60000),false);
});
