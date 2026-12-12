import {readFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {vault,links} from './vault.mjs';
import {post,client,measure,tag,needsUpdate,AccessError,accounts,income} from './invest.mjs';
import {confirmConnection,statusText,incomeText} from './messages.mjs';
import {web} from './web.mjs';
import {setup} from './setup.mjs';
import {dirname} from 'node:path';

process.umask(0o077);
const {DOMAIN,DATA_FILE='/data/users.sqlite'}=process.env;
if (!/^[\w.-]+$/.test(DOMAIN ?? '')) throw new Error('Check DOMAIN');
const origin='https://'+DOMAIN;
const secret=name=>readFileSync('/run/secrets/'+name,'utf8').trim();
const bot=secret('telegram');
let db,CHAT_ID;
const pending=links();
const active=new Map();

// Serialize writes per participant, including removal during an in-flight poll.
function lock(id,work) {
  const operation=(active.get(id) ?? Promise.resolve()).catch(()=>{}).then(work);
  active.set(id,operation);
  return operation.finally(()=>{ if (active.get(id)===operation) active.delete(id); });
}

async function tg(method,data) {
  const reply=await post('https://api.telegram.org/bot'+bot+'/'+method,data,{},method==='getUpdates'?45000:10000);
  if (!reply.ok) throw new Error('Telegram');
  return reply.result;
}
const tell=(id,text)=>tg('sendMessage',{chat_id:id,text,link_preview_options:{is_disabled:true}});
const member=id=>tg('getChatMember',{chat_id:CHAT_ID,user_id:id});
const setTag=(id,value)=>tg('setChatMemberTag',{chat_id:CHAT_ID,user_id:id,tag:value});
const left=m=>['left','kicked'].includes(m.status) || (m.status==='restricted' && !m.is_member);

async function connect(id,token) {
  return lock(id,async()=>{
    if (db.get(id) || (await member(id)).status!=='member') throw new Error('Unavailable');
    const data={token,...await measure(client(token),{}),published:''};
    db.put(id,data);
    try { await publish(id,data,await member(id)); }
    catch { console.warn('Повторю установку тега при следующей проверке.'); }
    return confirmConnection(id,data,tell);
  });
}

async function remove(id) {
  pending.revoke(id);
  const old=db.get(id);
  if (!old?.published && !old?.removing) { db.drop(id); return; }
  db.purge(id);
  const m=await member(id);
  if (m.status==='member' && m.tag && (old.removing || old.published===m.tag)) await setTag(id,'');
  db.drop(id);
}

async function update(id) {
  const old=db.get(id);
  if (!old) return;
  if (old.removing) return remove(id);
  const m=await member(id);
  if (left(m)) { db.drop(id); pending.revoke(id); return; }
  if (needsUpdate(old,Date.now())) {
    try {
      Object.assign(old,await measure(client(old.token),old));
      db.put(id,old);
    } catch (e) {
      if (e instanceof AccessError) {
        await remove(id);
        await tell(id,'Доступ только для чтения не подтверждён. Привязка удалена.');
        return;
      }
      console.warn('Сбой обновления портфеля. Повтор через 15 минут.');
    }
  }
  await publish(id,old,m);
}

async function publish(id,old,m) {
  if (m.status!=='member') return;
  const fresh=!needsUpdate(old,Date.now()) || Date.now()-old.history.at(-1).time < 26*3600000;
  const desired=fresh ? tag(old.returns,old.estimated) : '';
  if (desired!==old.published || (desired && m.tag!==desired)) {
    await setTag(id,desired);
    old.published=desired;
    db.put(id,old);
  }
}

async function message(msg) {
  if (msg?.chat.type!=='private' || msg.from?.id!==msg.chat.id) return;
  const id=msg.chat.id;
  const command=msg.text?.split(/[@\s]/)[0];
  if (command==='/disconnect') {
    try { await lock(id,()=>remove(id)); }
    catch {
      if (db.get(id)?.removing) return tell(id,'Данные удалены. Повторю очистку тега позже. Отзовите токен в Т-Банке.');
      throw new Error('Removal');
    }
    return tell(id,'Привязка и данные удалены. Отзовите токен в Т-Банке.');
  }
  if (command==='/status') {
    const data=db.get(id);
    if (!data || data.removing) return tell(id,'Нет подключения. /connect');
    return tell(id,statusText(data));
  }
  if (command==='/income') {
    const data=db.get(id);
    if (!data || data.removing) return tell(id,'Нет подключения. /connect');
    let report;
    try {
      const call=client(data.token);
      const ids=await accounts(call);
      report=incomeText(await income(call,ids));
    } catch (e) {
      return tell(id,e instanceof AccessError ? 'Проверьте доступ токена в Т‑Банке.'
        : 'Не удалось получить все выплаты. Попробуйте /income позже.');
    }
    return tell(id,report);
  }
  if (command==='/connect') {
    if (db.get(id)) return tell(id,'Есть привязка или идёт удаление. /status или /disconnect');
    const m=await member(id);
    if (m.status!=='member') return tell(id,'Тег доступен только обычным участникам группы.');
    const chat=await tg('getChat',{chat_id:CHAT_ID});
    return tell(id,'Чат «'+chat.title+'». Тег заменит прежний. Не присылайте токен в Telegram. '+
      'Откройте личную ссылку в течение 10 минут, никому её не пересылайте.\n'+origin+'/#'+pending.issue(id));
  }
  return tell(id,'/connect — подключить счета\n/status — проверить расчёт\n/income — купоны и дивиденды\n/disconnect — удалить данные\nНе отправляйте токены в чат.');
}

async function poll(binding,offset=0) {
  while (true) {
    try {
      const updates=await tg('getUpdates',{offset,timeout:25,allowed_updates:['message','chat_member']});
      for (const u of updates) {
        offset=u.update_id+1;
        try {
          const change=u.chat_member;
          if (String(change?.chat.id)===CHAT_ID && left(change.new_chat_member)) {
            const id=change.new_chat_member.user.id;
            await lock(id,()=>{pending.revoke(id);db.drop(id);});
          }
          if (u.message) {
            if (u.message.chat.type==='private' && CHAT_ID) await message(u.message);
            else await binding.handle(u.message);
          }
        } catch { console.warn('Не удалось обработать событие Telegram.'); }
        if (!CHAT_ID && binding.group) return offset;
      }
    } catch { console.warn('Ошибка опроса Telegram.'); await wait(5000); }
  }
}

async function schedule() {
  while (true) {
    for (const id of db.ids()) {
      try { await lock(id,()=>update(id)); }
      catch { console.warn('Проверьте доступ к Telegram и права на теги.'); }
      await wait(1000);
    }
    await wait(15*60000);
  }
}

async function main() {
  const me=await tg('getMe',{});
  const binding=setup({dir:dirname(DATA_FILE),me,tg});
  let offset=0;
  if (!binding.group) {
    console.log('Ожидается /setup от владельца.');
    offset=await poll(binding);
  }
  CHAT_ID=binding.group;
  db=vault(DATA_FILE,Buffer.from(secret('key'),'hex'),CHAT_ID);
  for (const id of db.ids()) db.get(id);
  if (!(await member(me.id)).can_manage_tags) throw new Error('Tags');
  web(origin,pending,connect,me.username).listen(8080);
  console.log('Invest Tags запущен.');
  await Promise.all([schedule(),poll(binding,offset)]);
}
main().catch(()=>{console.error('Проверьте секреты, хранилище и права бота в группе.');process.exit(1);});
