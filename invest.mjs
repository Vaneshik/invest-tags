import {reconstruct} from './history.mjs';

export const DAY = 86400000;
export const day = t => Math.floor((t + 3 * 3600000) / DAY);
export function needsUpdate(data,now) {
  if (!data.estimated) return true; // one-time upgrade of pre-backfill records
  const last=day(data.history.at(-1).time);
  const today=day(now);
  return last<today-1 || (last<today && (now+3*3600000)%DAY>=22*3600000);
}
export class AccessError extends Error {}

export async function post(url, body, headers = {}, timeout = 20000) {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: {'Content-Type':'application/json', ...headers},
    body: JSON.stringify(body)
  });
  if (response.status === 401 && headers.Authorization) throw new AccessError();
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

export function client(token) {
  return async (method, body) => {
    const service = ({GetAccounts:'UsersService',GetCandles:'MarketDataService',
      GetAccruedInterests:'InstrumentsService'})[method] ?? 'OperationsService';
    return post('https://invest-public-api.tbank.ru/rest/tinkoff.public.invest.api.contract.v1.'
      + service + '/' + method, body, {Authorization:'Bearer ' + token});
  };
}

export async function accounts(call) {
  const {accounts} = await call('GetAccounts', {status:'ACCOUNT_STATUS_OPEN'});
  if (!accounts?.length || accounts.some(a => !a.id ||
      a.accessLevel !== 'ACCOUNT_ACCESS_LEVEL_READ_ONLY')) throw new AccessError();
  const ids = accounts.filter(a => ['ACCOUNT_TYPE_TINKOFF','ACCOUNT_TYPE_TINKOFF_IIS'].includes(a.type))
    .map(a => a.id).sort();
  if (!ids.length || new Set(ids).size !== ids.length) throw new AccessError();
  return ids;
}

function rub(m) {
  if (m?.currency?.toLowerCase() !== 'rub' || !/^-?\d+$/.test(m.units)
    || !Number.isInteger(m.nano ?? 0)) throw new Error('Invalid money');
  return Number(m.units) + (m.nano ?? 0) / 1e9;
}

export async function snapshot(call, ids, portfolios=[]) {
  let value = 0;
  for (const accountId of ids) {
    const portfolio=await call('GetPortfolio',{accountId,currency:'RUB'});
    value += rub(portfolio.totalAmountPortfolio);
    portfolios.push(portfolio);
  }
  return {time:Date.now(), value};
}

const inputs = ['INPUT','INPUT_SWIFT','INPUT_ACQUIRING','INP_MULTI'];
// A card dividend leaves the measured portfolio. Ordinary coupons and
// dividends stay in the NAV, including when their proceeds are reinvested.
const outputs = ['OUTPUT','OUTPUT_SWIFT','OUTPUT_ACQUIRING','OUT_MULTI','DIV_EXT'];
const uncertain = ['INPUT_SECURITIES','OUTPUT_SECURITIES','TRANS_IIS_BS','TRANS_BS_BS',
  'BUY_CARD','SELL_CARD','OTHER','UNSPECIFIED'];
const payouts = ['COUPON','DIVIDEND','DIV_EXT'];

async function* operations(call, ids, from, to, kinds) {
  const operationTypes = kinds?.map(x => 'OPERATION_TYPE_' + x);
  for (const accountId of ids) {
    let cursor = '';
    const seen = new Set();
    const processed = new Set();
    do {
      if (seen.has(cursor) || seen.size >= 100) throw new Error('Pagination');
      seen.add(cursor);
      const page = await call('GetOperationsByCursor', {
        accountId, from:new Date(from).toISOString(), to:new Date(to).toISOString(),
        cursor, limit:1000, state:'OPERATION_STATE_EXECUTED', operationTypes,
        withoutTrades:true
      });
      if (!Array.isArray(page.items) || typeof page.hasNext !== 'boolean') throw new Error('Page');
      for (const op of page.items) {
        if (op.state && op.state!=='OPERATION_STATE_EXECUTED') continue;
        const time = Date.parse(op.date);
        if (!Number.isFinite(time)) throw new Error('Date');
        if (time <= from || time > to) continue;
        const kind = op.type?.replace(/^OPERATION_TYPE_/, '');
        if (kinds && !kinds.includes(kind)) throw new Error('Unexpected operation');
        if (op.id && processed.has(op.id)) continue;
        if (op.id) processed.add(op.id);
        yield {time,kind,payment:op.payment,uid:op.instrumentUid,type:op.instrumentType,
          quantity:Number(op.quantityDone)};
      }
      if (page.hasNext && !page.nextCursor) throw new Error('Cursor');
      cursor = page.hasNext ? page.nextCursor : '';
    } while (cursor);
  }
}

export async function flows(call, ids, from, to) {
  const result = [];
  for await (const {time,kind,payment} of operations(call,ids,from,to,[...inputs,...outputs,...uncertain])) {
    const sign = inputs.includes(kind) ? 1 : outputs.includes(kind) ? -1 : 0;
    const amount = sign && payment?.currency?.toLowerCase() === 'rub'
      ? sign * Math.abs(rub(payment)) : null;
    result.push({time,amount});
  }
  return result;
}

// Private cash report, not a component to add to the Dietz percentage.
export async function income(call,ids,to=Date.now()) {
  const periods=[30,365].map(days=>({days,totals:{}}));
  for await (const {time,kind,payment} of operations(call,ids,to-365*DAY,to,payouts)) {
    if (!/^[a-z]{3}$/i.test(payment?.currency ?? '') || !/^-?\d+$/.test(payment.units)
        || !Number.isInteger(payment.nano ?? 0)) throw new Error('Invalid payout');
    const currency=payment.currency.toUpperCase();
    const raw=BigInt(payment.units)*1000000000n + BigInt(payment.nano ?? 0);
    const amount=kind==='DIV_EXT' && raw<0n ? -raw : raw;
    for (const {days,totals} of periods) {
      if (time<=to-days*DAY) continue;
      const byCurrency=totals[kind] ??= {};
      byCurrency[currency]=(byCurrency[currency] ?? 0n)+amount;
    }
  }
  return periods;
}

// Modified Dietz across the combined portfolio, with time-weighted cash flows.
export function dietz(start, end, operations) {
  if (!start || end.time <= start.time) return null;
  let net = 0, capital = start.value;
  for (const {time,amount} of operations) {
    if (time <= start.time || time > end.time) continue;
    if (!Number.isFinite(amount)) return null;
    net += amount;
    capital += amount * (end.time - time) / (end.time - start.time);
  }
  const pct = 100 * (end.value - start.value - net) / capital;
  return capital > 0 && Number.isFinite(pct) ? pct : null;
}

export async function measure(call, old) {
  const ids = await accounts(call);
  const portfolios=[];
  const current = await snapshot(call, ids, portfolios);
  const prior = JSON.stringify(old.ids) === JSON.stringify(ids) ? old.history : [];
  // Keep the original snapshot when upgrading an existing connection today.
  const end = prior.find(s=>day(s.time)===day(current.time)) ?? current;
  const history = prior.filter(s=>day(s.time)>=day(end.time)-365 && day(s.time)<day(end.time));
  const windows=[30,365];
  const starts=windows.map(n=>history.find(s=>day(end.time)-day(s.time)===n));
  const targets=windows.map((n,i)=>starts[i]?.time ?? end.time-n*DAY);
  const ops=await flows(call,ids,targets[1],end.time);
  const estimated=[false,false];
  const missing=targets.filter((t,i)=>!starts[i] && !ops.some(o=>o.time>t && o.amount===null));
  if (missing.length && portfolios.every(p=>Array.isArray(p.positions))) {
    try {
      const ledger=[];
      for await (const op of operations(call,ids,Math.min(...missing),current.time)) ledger.push(op);
      for (const t of missing) {
        const i=targets.indexOf(t);
        const value=await reconstruct(call,portfolios,ledger,t);
        if (value!=null) {
          starts[i]={time:t,value};
          estimated[i]=true;
        }
      }
    } catch (e) {
      if (e instanceof AccessError) throw e;
      console.warn('История операций недоступна.');
    }
  }
  const returns=starts.map(s=>dietz(s,end,ops));
  return {ids,history:[...history,end],returns,estimated:estimated.map((x,i)=>x && returns[i]!=null)};
}

export function tag(returns,estimated=[]) {
  if (returns.every(x => x == null)) return '';
  for (const digits of [1,0]) {
    const text = (estimated.some(Boolean)?'~':'')+returns.map((x,i) => {
      const prefix = i ? 'Г' : 'М';
      if (x == null) return prefix + '—';
      const n = Number(x.toFixed(digits));
      return prefix + (n < 0 ? '' : '+') + n.toFixed(digits) + '%';
    }).join(' ');
    if (text.length <= 16) return text;
  }
  return '';
}
