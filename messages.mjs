import {DAY,day} from './invest.mjs';

const moscow={timeZone:'Europe/Moscow'};
const date=t=>new Date(t).toLocaleDateString('ru-RU',moscow);
const stamp=t=>new Date(t).toLocaleString('ru-RU',moscow)+' МСК';
const windows=[30,365];

export function receipt(data) {
  const first=data.history[0].time;
  return {count:data.ids.length,stamp:stamp(first),
    dates:windows.map(days=>date(first+days*DAY))};
}

export async function confirmConnection(id,data,tell) {
  const result=receipt(data);
  const text=[
    '✅ Т‑Инвестиции подключены',
    'Счетов в расчёте — '+result.count+'. Доступ только для чтения.',
    'Первый снимок — '+result.stamp,
    '',
    'Если данные будут доступны, тег обновится автоматически.',
    'За 30 дней — с '+result.dates[0],
    'За 365 дней — с '+result.dates[1],
    '',
    '/income — купоны и дивиденды уже сейчас',
    '/status — доходность и состояние тега'
  ].join('\n');
  try {
    await tell(id,text);
    return {...result,notified:true};
  } catch {
    // The encrypted record has already been committed. Never ask for a second token.
    return {...result,notified:false};
  }
}

export function statusText(data) {
  const last=data.history.at(-1);
  const values=windows.map((days,i)=>{
    const pct=data.returns[i];
    const start=data.history[0].time;
    const label=days+' дней — ';
    if (pct!=null) return label+(pct>0?'+':'')+pct.toFixed(2)+'%';
    if (day(last.time)-day(start)<days) return label+'копим историю до '+date(start+days*DAY);
    return label+'нет снимка или точный расчёт недоступен';
  });
  return ['Счетов в расчёте — '+data.ids.length,'Последний снимок — '+stamp(last.time),'',
    ...values,data.published?'Тег — '+data.published:'Тег пока не установлен.',
    '','/income — купоны и дивиденды за 30 и 365 дней'].join('\n');
}

export function incomeText(periods) {
  const labels={COUPON:'Купоны',DIVIDEND:'Дивиденды',DIV_EXT:'Выплаты дивидендов на карту'};
  const fmt=new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2});
  const lines=['Выплаты по всем подключённым счетам'];
  for (const {days,totals} of periods) {
    lines.push('','За '+days+' дней');
    for (const [kind,label] of Object.entries(labels)) {
      if (kind==='DIV_EXT' && !totals[kind]) continue;
      const amounts=Object.entries(totals[kind] ?? {}).sort().map(([currency,value])=>
        fmt.format(Number(value)/1e9)+' '+(currency==='RUB'?'₽':currency));
      lines.push(label+' — '+(amounts.join(', ') || 'нет выплат'));
    }
  }
  lines.push('','По исполненным операциям банка. Отдельные налоговые списания здесь не вычитаются. Выплаты уже учитываются в доходности.');
  return lines.join('\n');
}
