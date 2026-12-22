import { randomBytes } from 'node:crypto';
import { accountBadges } from '../portfolio/badges.mjs';
import { prefixLines } from '../telegram/emoji.mjs';
import { recordVote, closePoll, complete, award, shortName } from './score.mjs';
import { resolveQuestion } from './questions.mjs';
import * as view from './views.mjs';
import { chartImage } from './chart.mjs';

function upload(body, bytes) {
  const form = new FormData();
  for (const [k, v] of Object.entries(body))
    if (v !== undefined) form.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  form.set('chart', new Blob([bytes], { type: 'image/png' }), 'vt.png');
  return form;
}

function picture(chart) {
  try {
    return chart && chartImage(chart);
  } catch {
    return null;
  }
}

const member = m =>
  ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member);
const topic = m => (m.is_topic_message ? { message_thread_id: m.message_thread_id } : {});
const reply = message_id => ({ reply_parameters: { message_id, allow_sending_without_reply: true } });
const privateUser = m => m?.chat?.type === 'private' && m.chat.id === m.from?.id;
const nonce = () => randomBytes(12).toString('hex');
const nowMs = () => Date.now();

export function game({
  group,
  me,
  store,
  tg,
  emoji,
  questions,
  finance,
  now = nowMs,
  resolve = resolveQuestion,
}) {
  const read = store.read;
  const edit = store.edit;
  const current = () => read().current;
  const previews = new Map();
  const cache = new Map();
  const url = 'https://t.me/' + me.username + '?start=badges';
  const privateLink = { text: 'Зачётка', url };
  let creating = false,
    checking = false,
    nextCheck = 0;
  let stopTimer;
  async function stop(q) {
    if (!q || q.counts || q.stopTried || current()?.poll !== q.poll) return;
    edit(s => {
      s.current.stopTried = true;
    });
    try {
      const poll = await tg('stopPoll', { chat_id: group, message_id: q.message });
      if (current()?.poll === q.poll) edit(s => closePoll(s.current, poll));
    } catch {
      // Telegram's own timer also closes the poll. A poll update may arrive separately.
    }
  }
  function scheduleStop() {
    clearTimeout(stopTimer);
    const q = current();
    if (!q || q.counts || q.stopTried || q.close < now()) return;
    const id = q.poll;
    stopTimer = setTimeout(() => {
      if (current()?.poll === id) stop(current()).catch(() => {});
    }, q.close - now());
    stopTimer.unref();
  }
  scheduleStop();
  async function allowed(id) {
    const who = await tg('getChatMember', { chat_id: group, user_id: id });
    return member(who);
  }
  async function deliver(method, body, card) {
    const { text, icons, rows } = card;
    const render = pack => {
      const data = { ...body, text };
      if (method === 'sendMessage') {
        data.protect_content = true;
        data.link_preview_options = { is_disabled: true };
      }
      const lookup = s => s && pack?.get(s.replaceAll('\ufe0f', ''));
      if (icons && pack) prefixLines(data, icons, lookup);
      // Link each quote in the proof, after any emoji have shifted UTF-16 offsets.
      if (card.sources?.length) {
        const proof = data.text.split('\n')[1] ?? '';
        const parts = card.sources.length === 1 ? [proof] : proof.split('  ·  ');
        let offset = data.text.indexOf('\n') + 1;
        if (parts.length === card.sources.length && parts.every(Boolean)) {
          data.entities ??= [];
          for (const [i, part] of parts.entries()) {
            data.entities.push({ type: 'text_link', url: card.sources[i].url, offset, length: part.length });
            offset += part.length + '  ·  '.length;
          }
        }
      }
      if (rows)
        data.reply_markup = {
          inline_keyboard: rows.map(row =>
            row.map(({ icon, ...key }) => {
              const id = lookup(icon);
              return id ? { ...key, icon_custom_emoji_id: id } : key;
            })
          ),
        };
      return data;
    };
    const bytes = picture(card.chart);
    if (bytes && method === 'sendMessage') {
      const { text: caption, entities: caption_entities, link_preview_options, ...data } = render(emoji);
      try {
        return await tg(
          'sendPhoto',
          upload({ ...data, caption, caption_entities, photo: 'attach://chart' }, bytes)
        );
      } catch (e) {
        if (![400, 403].includes(e.status)) throw e;
      }
    }
    try {
      return await tg(method, render(emoji));
    } catch (error) {
      if (!emoji || error.status !== 400 || (!icons && !rows?.some(row => row.some(b => b.icon))))
        throw error;
      return tg(method, render(null));
    }
  }
  const send = (chat_id, card, extra = {}) => deliver('sendMessage', { chat_id, ...extra }, card);
  const card = id => view.card(read().players, id, now());
  const board = (period = 'all', page = 0) => {
    const top = view.top(read().players, period, now(), page);
    top.rows[0].push(privateLink);
    return top;
  };

  async function start(m) {
    if (m.message_id <= read().lastCommand) return;
    const extra = topic(m);
    if (current()) {
      const q = current();
      return send(group, { text: view.active(q, now()) }, { ...q.extra, ...reply(q.message) });
    }
    if (creating) return;
    creating = true;
    try {
      edit(s => {
        s.lastCommand = m.message_id;
      });
      let q;
      try {
        q = await questions(read().recent);
      } catch {}
      if (!q || q.close < now() + 15000)
        return send(group, { text: 'Пока нет свежих котировок. Попробуй /quiz позже.' }, extra);
      const bytes = picture(q.chart);
      const publish = (pack, image) => {
        const body = { chat_id: group, ...extra, ...view.pollBody(q, pack) };
        if (!image) return tg('sendPoll', body);
        body.media = { type: 'photo', media: 'attach://chart' };
        return tg('sendPoll', upload(body, image));
      };
      let posted;
      try {
        posted = await publish(emoji, bytes).catch(async e => {
          if (e.status === 400 && emoji && bytes) {
            try {
              return await publish(null, bytes);
            } catch (failure) {
              e = failure;
            }
          }
          if (![400, 403].includes(e.status) || (!emoji && !bytes)) throw e;
          return publish(null, null);
        });
      } catch (e) {
        if ([400, 403].includes(e.status))
          return send(
            group,
            { text: 'Не получилось открыть опрос. Проверьте у бота право отправлять опросы в этой теме.' },
            extra
          );
        throw e;
      }
      if (!posted?.poll?.id || !posted.message_id) throw Error('Missing poll');
      const p = posted.poll;
      edit(s => {
        s.current = {
          ...q,
          extra,
          poll: p.id,
          message: posted.message_id,
          ids: p.options.map(o => o.persistent_id ?? null),
          votes: {},
        };
        s.recent = [q.key, ...s.recent.filter(x => x !== q.key)].slice(0, 256);
      });
      scheduleStop();
      nextCheck = 0;
    } finally {
      creating = false;
    }
  }

  async function update(u) {
    const q = current();
    if (!q) return;
    if (u.poll?.id === q.poll && u.poll.is_closed) {
      edit(s => closePoll(s.current, u.poll));
      nextCheck = 0;
    }
    const a = u.poll_answer;
    if (a?.poll_id !== q.poll) return;
    let ok = false;
    if (a.user && !a.user.is_bot && a.option_ids?.length) {
      try {
        ok = await allowed(a.user.id);
      } catch {
        ok = null;
      }
    }
    if (current()?.poll !== q.poll) return;
    edit(s => {
      const saved = recordVote(s.current, a, u.update_id, ok);
      if (saved && ok === null) {
        const vote = s.current.votes[a.user.id];
        if (!vote.left) vote.pending = shortName(a.user);
      }
    });
    if (now() >= q.close) nextCheck = 0;
  }

  async function postResult() {
    const pending = read().result;
    if (!pending || now() < pending.after) return;
    // Scoring is durable before delivery. Only retry a known rejection.
    edit(s => {
      delete s.result;
    });
    try {
      await send(group, pending.card, pending.extra);
    } catch (error) {
      if (error.status === 429 && pending.retries < 3) {
        edit(s => {
          s.result = { ...pending, after: now() + 60000, retries: pending.retries + 1 };
        });
      } else throw error;
    }
  }
  async function check() {
    const t = now();
    if (checking || t < nextCheck) return;
    checking = true;
    nextCheck = t + 30000;
    try {
      for (const [id, p] of previews) if (p.expire <= t) previews.delete(id);
      for (const [id, p] of cache) if (p.expire <= t) cache.delete(id);
      if (read().result) await postResult();
      let q = current();
      if (!q || t < q.close) return;
      await stop(q);
      q = current();
      if (t < q.check) return;
      if (!q.fact) {
        let fact;
        try {
          fact = await resolve(q, t);
        } catch {}
        if (!fact && t >= q.expires) fact = { void: true };
        if (!fact) {
          nextCheck = t + 180000;
          return;
        }
        edit(s => {
          s.current.fact = fact;
          s.current.seenAt = t;
        });
      }
      q = current();
      for (const [id, v] of Object.entries(q.votes)) {
        if (!v.pending) continue;
        let ok;
        try {
          ok = await allowed(Number(id));
        } catch {
          continue;
        }
        edit(s => {
          const x = s.current.votes[id];
          if (x?.pending && x.seq === v.seq) {
            if (ok && !x.left) x.name = x.pending;
            delete x.pending;
          }
        });
      }
      q = current();
      const verified = complete(q) && !Object.values(q.votes).some(v => v.pending);
      if (!verified && !q.fact.void && t < q.seenAt + 180000) return;
      edit(s => {
        const stats = verified && !q.fact.void ? award(s.players, q, q.fact.win) : null;
        s.result = {
          card: view.result(q, q.fact, stats),
          extra: { ...q.extra, ...reply(q.message) },
          after: t,
          retries: 0,
        };
        s.current = null;
      });
      await postResult();
    } finally {
      checking = false;
    }
  }
  function forget(id) {
    cache.delete(id);
    previews.delete(id);
    if (!read().players[id] && !current()?.votes[id]) return;
    edit(s => {
      delete s.players[id];
      const q = s.current;
      if (q?.votes[id]) {
        const v = q.votes[id];
        q.votes[id] = { choice: v.choice, seq: v.seq, left: true };
      }
    });
  }

  async function money(id) {
    const c = cache.get(id);
    if (c && c.expire > now() && finance.awardCurrent(id, c.data.revision)) return c.data;
    const data = await finance.accountAwards(id);
    if (data?.revision) cache.set(id, { data, expire: now() + 120000 });
    return data;
  }
  function settings(id) {
    const p = read().players[id];
    const rows = [];
    if (p)
      rows.push([
        view.button(p.hidden ? 'Вернуть в топ' : 'Скрыть из топа', p.hidden ? 'show' : 'hide'),
        view.button('Удалить игру', 'erase'),
      ]);
    return {
      text: 'Голоса в Telegram открыты. Игра хранит имя, ID, активный голос, очки, серии, значки и дневной зачёт за 30 дней. После итога бот удаляет подробности голосования. Для прогнозов нужны только публичные данные рынка.\n\nСкрытие действует при следующем выводе топа. Уже отправленные сообщения и голоса в Telegram остаются. Удаление игрового профиля не отключает счета.',
      rows: [...rows, [view.button('← Зачётка', 'card')]],
    };
  }
  async function callback(q) {
    const id = q.from?.id,
      m = q.message;
    const action = q.data.slice(2);
    const ack = text =>
      tg('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}), cache_time: 0 }).catch(
        () => {}
      );
    if (!id || q.from.is_bot || !m?.message_id || m.from?.id !== me.id) return ack();
    const groupMessage = String(m.chat.id) === group;
    const privateMessage = m.chat.type === 'private' && m.chat.id === id;
    const top = action.match(/^top:(all|month|race|news):(\d{1,5})$/);
    if (!(top ? groupMessage : privateMessage)) return ack();
    await ack();
    if (!(await allowed(id))) return;
    const replace = data =>
      deliver('editMessageText', { chat_id: m.chat.id, message_id: m.message_id }, data).catch(e => {
        if (e.status !== 400) throw e;
      });
    if (top) return replace(board(top[1], Number(top[2])));
    const pending = previews.get(id);
    previews.delete(id);
    if (action === 'card') return replace(card(id));
    if (action === 'rules') return replace(view.rules);
    if (action === 'all' || action === 'conditions') return replace(view.collection(action === 'conditions'));
    if (action === 'settings') return replace(settings(id));
    if (action === 'hide' || action === 'show') {
      edit(s => {
        if (s.players[id]) s.players[id].hidden = action === 'hide';
      });
      return replace(settings(id));
    }
    if (action === 'erase') {
      const token = nonce();
      previews.set(id, { token, op: 'erase', message: m.message_id, expire: now() + 120000 });
      return replace({
        text: 'Удалить очки, серии и игровые значки? Активный голос не получит очков. Счета и теги сохранятся.',
        rows: [[view.button('Отмена', 'card'), view.button('Удалить', 'ok:' + token)]],
      });
    }
    if (action.startsWith('ok:')) {
      if (
        !pending ||
        action !== 'ok:' + pending.token ||
        pending.message !== m.message_id ||
        pending.expire <= now()
      )
        return replace({ text: 'Подтверждение устарело. Открой раздел заново.', rows: view.tabs });
      if (pending.op === 'erase') {
        forget(id);
        return replace({ text: 'Игровые данные удалены.', rows: view.tabs });
      }
      if (pending.op === 'info-on') {
        const saved = await finance.setInfoBadges(id, pending.awards);
        cache.delete(id);
        if (!saved) return replace({ text: 'Расчёт обновился. Проверь значки ещё раз.', rows: view.tabs });
        return replace(view.portfolio(await money(id)));
      }
      if (pending.op !== 'publish') return;
      if (!finance.awardCurrent(id, pending.revision))
        return replace({ text: 'Расчёт обновился. Выбери значок ещё раз.', rows: view.tabs });
      await send(group, { text: pending.text, icons: [pending.icon] });
      return replace({ text: 'Значок опубликован в группе.', rows: view.tabs });
    }
    if (action === 'money') return replace(view.portfolio(await money(id)));
    if (action === 'info-off') {
      await finance.setInfoBadges(id, null);
      cache.delete(id);
      return replace({
        text: 'Финансовые значки скрыты из /info. Старые сообщения останутся в чате.',
        rows: view.tabs,
      });
    }
    if (action === 'info-on') {
      const awards = await money(id);
      if (!awards?.revision || awards.shared) return replace(view.portfolio(awards));
      const token = nonce();
      previews.set(id, { op: 'info-on', token, awards, message: m.message_id, expire: now() + 120000 });
      return replace(view.infoPreview(awards, token));
    }
    if (action === 'choose') {
      const data = await money(id);
      if (!data?.earned?.length) return replace(view.portfolio(data));
      return replace({
        text: 'Выбери один значок. Перед отправкой увидишь, что узнает группа.',
        rows: [
          ...data.earned.map(k => [view.button(accountBadges[k][1], 'preview:' + k, accountBadges[k][0])]),
          [view.button('Отмена', 'money')],
        ],
      });
    }
    if (action.startsWith('preview:')) {
      const k = action.slice(8);
      const data = await money(id);
      if (!data?.earned?.includes(k)) return replace(view.portfolio(data));
      const [icon, title, rule] = accountBadges[k],
        token = nonce();
      const text = shortName(q.from) + ' · ' + title;
      previews.set(id, {
        op: 'publish',
        token,
        message: m.message_id,
        revision: data.revision,
        text,
        icon,
        expire: now() + 120000,
      });
      return replace({
        text:
          'В группу уйдёт одно сообщение\n\n' +
          text +
          '\n\nЧто узнает чат\n' +
          rule +
          '. По значку можно понять, что ты подключил счета. Суммы и названия бумаг не отправляются.',
        icons: [null, null, icon],
        rows: [[view.button('Отмена', 'money'), view.button('Опубликовать', 'ok:' + token)]],
      });
    }
  }

  async function handle(u) {
    if (u.poll || u.poll_answer) {
      await update(u);
      return true;
    }
    if (u.callback_query?.data?.startsWith('g:')) {
      await callback(u.callback_query);
      return true;
    }
    const m = u.message;
    if (!m) return false;
    const match = m.text?.trim().match(/^\/(quiz|top|badges|start)(?:@(\w+))?(?:\s+([\s\S]+))?$/i);
    if (!match) return false;
    const cmd = match[1].toLowerCase();
    if (cmd === 'start' && match[3] !== 'badges') return false;
    if (
      !m.from?.id ||
      m.from.is_bot ||
      m.sender_chat ||
      m.via_bot ||
      m.forward_origin ||
      (match[2] && match[2].toLowerCase() !== me.username.toLowerCase()) ||
      (match[3] && cmd !== 'start')
    )
      return true;
    if (String(m.chat.id) === group && ['group', 'supergroup'].includes(m.chat.type)) {
      if (cmd === 'quiz') await start(m);
      else if (cmd === 'top') await send(group, board(), topic(m));
      else await send(group, { text: 'Ачивки в личке', rows: [[privateLink]] }, topic(m));
    } else if (privateUser(m)) {
      const id = m.from.id;
      if (!(await allowed(id))) await send(id, { text: 'Игра доступна участникам подключённой группы.' });
      else if (cmd === 'quiz' || cmd === 'top')
        await send(id, { text: 'Отправь /' + cmd + ' в группе. Твоя зачётка — /badges.' });
      else await send(id, card(id));
    }
    return true;
  }
  return {
    handle,
    check,
    forget,
    publicProfile: id => view.publicProfile(read().players, id, now(), current()),
  };
}
