import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

export function setup({dir,me,tg,env=process.env}) {
  const read=name=>existsSync(join(dir,name)) ? readFileSync(join(dir,name),'utf8').trim() : '';
  const save=(name,value)=>writeFileSync(join(dir,name),value,{flag:'wx',mode:0o600});
  let owner=env.OWNER_ID || read('owner-id');
  let group=env.CHAT_ID || read('group-id');
  const hash=env.OWNER_LINK_HASH;
  const until=Number(env.OWNER_LINK_EXPIRES);
  const allowLink=/^[0-9a-f]{64}$/.test(hash ?? '') && Number.isSafeInteger(until);
  if ((owner && !/^[1-9]\d*$/.test(owner)) || (group && !/^-[1-9]\d*$/.test(group))
    || (!owner && !group && !allowLink)) throw new Error('Invalid setup configuration');
  const notify=(chat_id,text)=>tg('sendMessage',{chat_id,text});
  return {
    get group(){return group},
    async handle(msg) {
      const text=msg.text?.trim() ?? '';
      const id=msg.from?.id;
      if (!id || msg.from.is_bot || msg.sender_chat || msg.forward_origin || msg.via_bot) return;
      if (msg.chat.type==='private' && msg.chat.id===id) {
        const match=/^\/start ([A-Za-z0-9_-]{32,64})$/.exec(text);
        if (!group && !owner && allowLink && match && Date.now()<until &&
            createHash('sha256').update(match[1]).digest('hex')===hash) {
          save('owner-id',String(id));
          owner=String(id);
          console.log('Владелец подтверждён.');
        }
        if (!group) await notify(id,owner===String(id)
          ? 'Ты владелец бота. Добавь меня администратором с правом управления тегами и отправь /setup в нужной группе от своего имени.'
          : 'Группа пока не настроена. Не отправляйте токены в чат.');
        return;
      }
      if (!['group','supergroup'].includes(msg.chat.type) || msg.chat.id>=0 ||
          String(id)!==owner || !['/setup','/setup@'+me.username.toLowerCase()].includes(text.toLowerCase())) return;
      const chat=String(msg.chat.id);
      if (group) {
        if (group===chat) await notify(chat,'Эта группа уже подключена.');
        return;
      }
      const rights=await tg('getChatMember',{chat_id:chat,user_id:me.id});
      if (rights.status!=='administrator' || !rights.can_manage_tags) {
        await notify(chat,'Нужно право администратора на управление тегами участников. После выдачи прав повтори /setup.');
        return;
      }
      save('group-id',chat);
      group=chat;
      await notify(chat,'Группа подключена. Для привязки счетов напишите /connect в личку @'+me.username+'. Не отправляйте токены в чат.');
    }
  };
}
