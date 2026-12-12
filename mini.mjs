import {createHmac,timingSafeEqual} from 'node:crypto';

// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
// One signed launch can issue one short-lived, in-memory form session.
export function telegramLaunch(botToken,now=Date.now) {
  const key=createHmac('sha256','WebAppData').update(botToken).digest();
  const used=new Map();
  return raw=>{
    if (typeof raw!=='string' || raw.length<64 || raw.length>16384) return;
    const params=new URLSearchParams(raw);
    const hash=params.get('hash');
    if (!/^[\da-f]{64}$/.test(hash ?? '') || new Set(params.keys()).size!==params.size) return;
    params.delete('hash');
    params.sort();
    const lines=[];
    for (const [k,v] of params) {
      if (!/^[a-zA-Z0-9_]+$/.test(k) || /[\r\n]/.test(v)) return;
      lines.push(k+'='+v);
    }
    const signed=createHmac('sha256',key).update(lines.join('\n')).digest();
    if (!timingSafeEqual(signed,Buffer.from(hash,'hex'))) return;
    const at=Math.floor(now()/1000);
    const date=Number(params.get('auth_date'));
    if (!Number.isSafeInteger(date) || date>at+30 || date<at-300) return;
    let user;
    try { user=JSON.parse(params.get('user')); } catch {return;}
    if (!Number.isSafeInteger(user?.id) || user.id<=0 || user.is_bot) return;
    for (const [digest,until] of used) if (at>until) used.delete(digest);
    if (used.has(hash)) return;
    used.set(hash,date+300);
    return user.id;
  };
}

export const miniURL=(origin,slot)=>origin+'/app'+(slot?'?slot='+slot:'');
export function miniButtons(origin,rows) {
  return rows.map(row=>row.map(button=>{
    const action=button.callback_data;
    const slot=action?.match(/^replace:([0-9a-f]{24})$/)?.[1];
    if (action!=='add' && !slot) return button;
    return {text:button.text,web_app:{url:miniURL(origin,slot)}};
  }));
}
