import { messenger } from './emoji.mjs';
import { accountAwards, accountBadges } from '../portfolio/badges.mjs';
import { tag, needsUpdate, calculatedAt, MAX_AGE, DAY } from '../portfolio/returns.mjs';
import { AccessError, ServiceError } from '../transport.mjs';
import { confirmConnection, statusText, incomeText, removalMenu, tokenMenu } from './messages.mjs';
import {
  LinkError,
  editConnections,
  resolveConnections,
  calculate,
  payoutReport,
  afterRemoval,
} from '../portfolio/connections.mjs';
import {
  home,
  help,
  guides,
  guide,
  button,
  homeRow,
  reports,
  back,
  gameRow,
  gameLinks,
  connectButton,
} from './menu.mjs';
import { newRef } from '../storage/vault.mjs';
import { miniButtons } from '../web/mini.mjs';
import { shortName } from '../quiz/score.mjs';

export const left = m => ['left', 'kicked'].includes(m.status) || (m.status === 'restricted' && !m.is_member);

const eligible = m => ['member', 'administrator', 'creator'].includes(m.status);
function reportable(data) {
  const last = data?.history?.at(-1);
  return (
    last &&
    Array.isArray(data.twr) &&
    !data.paused &&
    !data.recalculate &&
    !data.removing &&
    Date.now() - calculatedAt(data) < MAX_AGE
  );
}

function publicReturns(data) {
  if (!reportable(data) || !data.twr.some(Number.isFinite)) return [];
  const lines = [30, 365].map((days, i) => {
    const v = data.twr[i];
    const value = Number.isFinite(v) ? (v > 0 ? '+' : '') + v.toFixed(2) + '%' : '—';
    const icon = !Number.isFinite(v) ? null : Number(v.toFixed(2)) === 0 ? '➡️' : v > 0 ? '📈' : '📉';
    return [icon, days + ' дней — ' + value];
  });
  if (data.asOf)
    lines.push([
      null,
      'На ' +
        new Date(data.asOf).toLocaleString('ru-RU', {
          timeZone: 'Europe/Moscow',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }) +
        ' МСК',
    ]);
  return lines;
}

function awardRevision(data) {
  return [data.version, data.history.at(-1).time, data.infoBadges?.enabled === true].join('/');
}

async function financialAwards(data, resolved) {
  const stats = {};
  try {
    const periods = await payoutReport(resolved, stats);
    return { earned: accountAwards(data, periods, stats) };
  } catch {
    return { earned: accountAwards(data), partial: true };
  }
}

export function createApp({
  db,
  links,
  origin,
  chatId,
  tg,
  makeClient,
  username,
  news,
  emoji,
  withLuna = false,
  gameProfile = () => [],
}) {
  const send = messenger(tg, emoji);
  const active = new Map();
  const confirmations = new Map();

  // Serialize all edits, removals and scheduled writes for a single user.
  function lock(id, work) {
    const operation = (active.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    active.set(id, operation);
    return operation.finally(() => {
      if (active.get(id) === operation) active.delete(id);
    });
  }
  const tell = (id, text, keyboard, icon, messageId) =>
    send(
      {
        chat_id: id,
        text,
        ...(messageId ? { message_id: messageId } : { protect_content: true }),
        link_preview_options: { is_disabled: true },
        ...(keyboard ? { reply_markup: { inline_keyboard: miniButtons(origin, keyboard) } } : {}),
      },
      { icons: icon ? [icon] : undefined }
    );
  const member = id => tg('getChatMember', { chat_id: chatId, user_id: id });
  const display = (id, { text, keyboard, icon }, messageId) => tell(id, text, keyboard, icon, messageId);
  const setTag = (id, value) => tg('setChatMemberTag', { chat_id: chatId, user_id: id, tag: value });
  const pendingRemoval = id => db.get(id)?.removing;
  const refresh = (id, data) =>
    resolveConnections(editConnections(data, db.credentials(id), { mode: 'refresh' }), makeClient);

  function forget(id) {
    confirmations.delete(id);
    links.revoke(id);
    db.drop(id);
  }

  async function publish(id, data, m) {
    const canTag = m.status === 'member';
    const roleChanged = !!data.noTag !== !canTag;
    data.noTag = !canTag;
    const desired = canTag && reportable(data) ? tag(data.twr) : '';
    const unchanged = desired === data.published && (!desired || m.tag === desired);
    if (unchanged && !data.tagPending && !roleChanged) return;
    // Do not clear an unrelated tag when an estimate becomes unavailable.
    try {
      if (canTag && !unchanged && (desired || (data.published && m.tag === data.published)))
        await setTag(id, desired);
    } catch (e) {
      if (!data.tagPending) {
        data.tagPending = true;
        db.put(id, data);
      }
      throw e;
    }
    delete data.tagPending;
    data.published = desired;
    db.put(id, data);
  }

  async function remove(id) {
    confirmations.delete(id);
    links.revoke(id);
    const old = db.get(id);
    if (!old?.published) {
      db.drop(id);
      return;
    }
    // Destroy the secrets and financial history before contacting Telegram.
    db.purge(id, old.published);
    const m = await member(id);
    if (m.status === 'member' && m.tag === old.published) await setTag(id, '');
    db.drop(id);
  }

  async function disconnect(id, messageId) {
    try {
      await remove(id);
    } catch {
      if (!pendingRemoval(id)) throw new Error('Removal failed');
      return tell(id, 'Данные удалены. Очистка тега повторится позже. Отзовите токены в Т‑Банке.');
    }
    return tell(
      id,
      'Все подключения и история удалены. Отзовите токены в Т‑Банке.',
      back,
      undefined,
      messageId
    );
  }

  function connect(id, tokens, action) {
    return lock(id, async () => {
      const old = db.get(id);
      if (old?.removing || action.first !== !old || action.version !== (old?.version ?? 0))
        throw new LinkError('stale');
      if (!eligible(await member(id))) throw new LinkError('membership');
      const edit = editConnections(old, db.credentials(id), action, tokens);
      const resolved = await resolveConnections(edit, makeClient);
      const data = await calculate(old, resolved);
      const m = await member(id);
      if (!eligible(m)) throw new LinkError('membership');
      data.version = (old?.version ?? 0) + 1;
      data.checked = Date.now();
      db.put(id, data, resolved.values);
      links.revoke(id);
      confirmations.delete(id);
      try {
        await publish(id, data, m);
      } catch {
        console.warn('Повторю установку тега при следующей проверке.');
      }
      const added = data.connections.filter(c => edit.fresh.has(c.ref)).map(c => c.number);
      return confirmConnection(id, data, (to, text) => tell(to, text, [reports, homeRow]), action, added);
    });
  }

  // A URL never grants access. The server obtains id only from signed Telegram
  // launch data. The optional selector merely identifies an existing slot.
  function begin(id, slot) {
    return lock(id, async () => {
      const old = db.get(id);
      if (old?.removing) throw new LinkError('stale');
      const entry = slot && old?.connections.find(c => c.ref === slot);
      if (slot && !entry) throw new LinkError('slot');
      if (!eligible(await member(id))) throw new LinkError('membership');
      const chat = await tg('getChat', { chat_id: chatId });
      const mode = entry ? 'replace' : 'add';
      const action = {
        mode,
        ref: entry?.ref,
        number: entry?.number,
        version: old?.version ?? 0,
        first: !old,
      };
      const code = links.issue(id, action);
      return { code, mode, number: entry?.number, first: !old, group: chat.title };
    });
  }

  async function issue(id, entry) {
    const old = db.get(id);
    if (old?.removing) return tell(id, 'Идёт удаление. Повторите позже.');
    if (!eligible(await member(id))) return tell(id, 'Сначала вступите в подключённую группу.');
    const text = entry ? 'Заменить токен №' + entry.number : old ? 'Добавить токены' : 'Подключить счета';
    return tell(id, 'Нужен токен Т‑Инвестиций с правом «Только чтение». Не отправляй его в чат.', [
      [button(text, entry ? 'replace:' + entry.ref : 'add')],
      [...guide, ...homeRow],
    ]);
  }

  // An expired credential does not invalidate other connections. If a
  // unique account is now missing, withdraw the tag until coverage is fixed.
  async function saveCheck(id, old, resolved, manual = false) {
    const data = await calculate(old, resolved);
    data.version = old.version ?? 0;
    const same = JSON.stringify(old.ids) === JSON.stringify(data.ids);
    if (same && !data.paused && !data.issue) {
      const last = old.issue ?? old.lastIssue;
      if (last && Date.now() - last.time < DAY) data.lastIssue = last;
    }
    // Keep consent with the encrypted portfolio. /info only reads the last verified badge keys.
    if (old.infoBadges?.enabled === true && same) {
      const current = data.asOf
        ? old.infoBadges
        : reportable(data)
          ? await financialAwards(data, resolved)
          : { earned: [] };
      data.infoBadges = { enabled: true, ...current };
    }
    data.checked = Date.now();
    if (manual) data.manualAt = data.checked;
    const changed = old.connections.some((c, i) => !c.disabled && data.connections[i].disabled);
    db.put(id, data, changed ? resolved.values : undefined);
    if (changed || (data.paused && !old.paused)) {
      const note = data.paused
        ? 'Общий тег приостановлен. Часть счетов недоступна.'
        : 'Один токен отключён. Остальные токены покрывают все счета.';
      await tell(id, note + ' Откройте /tokens.').catch(() => {});
    }
    return data;
  }

  // The per-user lock also covers simultaneous requests from the group and private chat.
  async function recalculate(id, data, manual = false) {
    let resolved;
    try {
      resolved = await refresh(id, data);
      return await saveCheck(id, data, resolved, manual);
    } catch (e) {
      if (e instanceof AccessError && resolved)
        return saveCheck(id, data, { ...resolved, missing: resolved.ids }, manual);
      // Only a transient broker failure can reuse a previous report.
      // Never restore data on a rejected token, edited account set or failed write.
      if (
        !(e instanceof ServiceError) ||
        ![0, 408, 429, 500, 502, 503, 504].includes(e.status) ||
        (resolved && JSON.stringify(resolved.ids) !== JSON.stringify(data.ids)) ||
        !reportable(data) ||
        !data.twr.some(Number.isFinite)
      )
        throw e;
      const checked = Date.now();
      const previous = {
        ...data,
        asOf: calculatedAt(data),
        checked,
        issue: { stage: 'bank', time: checked, status: e.status },
      };
      if (manual) previous.manualAt = checked;
      db.put(id, previous);
      return previous;
    }
  }

  async function checkedProfit(id, data, refreshNow = true) {
    const m = await member(id);
    if (!eligible(m)) {
      if (left(m)) forget(id);
      return { denied: true };
    }
    if (!data || data.removing) return {};
    if (!refreshNow) return { data };
    let current = m;
    const elapsed = Date.now() - data.manualAt;
    const cached = elapsed >= 0 && elapsed < 60000 && (reportable(data) || data.paused);
    if (!cached) {
      try {
        data = await recalculate(id, data, true);
      } catch {
        return { failed: true };
      }
      current = await member(id);
      if (!eligible(current)) {
        if (left(current)) forget(id);
        return { denied: true };
      }
    }
    try {
      await publish(id, data, current);
    } catch {
      console.warn('Обновление тега отложено.');
    }
    return { data };
  }

  function update(id) {
    return lock(id, async () => {
      let data = db.get(id);
      if (!data) return;
      if (data.removing) return remove(id);
      const m = await member(id);
      if (left(m)) {
        forget(id);
        return;
      }
      if (needsUpdate(data, Date.now())) {
        try {
          data = await recalculate(id, data);
        } catch {
          console.warn('Сбой расчёта. Повтор при следующей проверке.');
        }
      }
      await publish(id, data, m);
    });
  }

  async function report(id, data, messageId) {
    const m = await member(id);
    if (left(m)) {
      forget(id);
      return;
    }
    let text;
    try {
      const resolved = await refresh(id, data);
      if (
        data.paused ||
        data.recalculate ||
        resolved.values.size !== data.connections.filter(c => !c.disabled).length ||
        JSON.stringify(resolved.ids) !== JSON.stringify(data.ids)
      ) {
        const updated = await saveCheck(id, data, resolved);
        await publish(id, updated, m);
      }
      text = incomeText(await payoutReport(resolved));
    } catch (e) {
      text =
        e instanceof LinkError && e.code === 'paused'
          ? 'Нет доступа ко всем счетам. Проверьте /tokens.'
          : 'Не удалось получить все выплаты. Попробуйте /income позже.';
    }
    return tell(id, text, [[reports[0], ...homeRow]], '💰', messageId);
  }

  async function menu(id, page = 0, messageId) {
    const { text, keyboard } = tokenMenu(db.get(id), page);
    return tell(id, text, [...keyboard.slice(0, -1), [...keyboard.at(-1), ...homeRow]], undefined, messageId);
  }

  async function navigate(id, command, messageId) {
    if ((command === 'hamster' || command === 'luna') && withLuna)
      return tell(
        id,
        'Хомяк отвечает в группе. Напиши «Хомяк, как тебя побрили?» или ответь «Хомячок, мем» на сообщение.',
        back
      );
    if (command === 'help') return display(id, help(withLuna, !!news), messageId);
    if (Object.hasOwn(guides, command)) return display(id, guides[command], messageId);
    if (command === 'connect' || command === 'add') return issue(id);
    if (command === 'tokens') return menu(id);
    const data = db.get(id);
    if (command === 'disconnect') {
      if (!data || data.removing) {
        links.revoke(id);
        return tell(id, 'Активных подключений нет. Открытые формы отключены.', back);
      }
      const ref = newRef();
      confirmations.set(id, { ref, all: true, until: Date.now() + 120000 });
      return tell(id, 'Удалить все токены, историю и тег? Чтобы убрать один токен, откройте /tokens.', [
        [button('Удалить всё', 'confirm:' + ref), button('Отмена', 'home')],
      ]);
    }
    if (!data || data.removing) return display(id, home(), messageId);
    if (command === 'income') return report(id, data, messageId);
    if (command === 'status' || command === 'profit') {
      const result = command === 'profit' ? await checkedProfit(id, data) : { data };
      if (result.denied) return tell(id, 'Для обновления нужно быть участником группы.');
      if (result.failed) return tell(id, 'Не удалось обновить расчёт. Последние данные доступны в /status.');
      return tell(
        id,
        statusText(result.data),
        [[reports[1], button('Расчёт', 'method'), ...homeRow]],
        '💎',
        messageId
      );
    }
    return display(id, home(data), messageId);
  }

  function isNews(msg) {
    const text = msg.text?.trim().toLowerCase();
    return news && (text === '/news' || (username && text === '/news@' + username.toLowerCase()));
  }

  async function marketNews(msg) {
    if (msg.chat.type === 'private' && !eligible(await member(msg.from.id)))
      return tell(msg.from.id, 'Сводка доступна участникам подключённой группы.');
    let issue;
    try {
      issue = await news();
    } catch {
      return tg('sendMessage', {
        chat_id: msg.chat.id,
        text: '🦆 Лента притормозила. Попробуй /news чуть позже.',
        ...(msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {}),
      });
    }
    return send(
      {
        chat_id: msg.chat.type === 'private' ? msg.chat.id : chatId,
        ...(msg.message_id ? { reply_parameters: { message_id: msg.message_id } } : {}),
        ...(msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {}),
      },
      { issue }
    );
  }

  function profileLines(user, data) {
    const id = user.id;
    const lines = publicReturns(data);

    const game = gameProfile(id);
    if (lines.length && game.length) lines.push([null, '']);
    lines.push(...game);
    if (reportable(data) && data.infoBadges?.enabled === true) {
      const awards = Object.entries(accountBadges)
        .filter(([key]) => data.infoBadges.earned.includes(key))
        .map(([, [icon, title]]) => [icon, title]);
      if (awards.length) {
        if (lines.length) lines.push([null, '']);
        lines.push(...awards);
      }
    }
    if (lines.length) lines.unshift(['🦆', shortName(user)]);
    else lines.push([null, 'Пока нет публичных результатов. Первый прогноз — /quiz.']);

    return lines;
  }

  async function privateInfo(user) {
    const id = user.id;
    const { data, denied } = await checkedProfit(id, db.get(id), false);
    if (denied) return tell(id, 'Профиль доступен участникам подключённой группы.');
    const lines = profileLines(user, data);
    lines.push([null, '']);
    if (!data) lines.push([null, 'Подключить счета · /connect']);
    else {
      if (data.paused) lines.push([null, 'Проверь доступ к счетам · /tokens']);
      else if (!reportable(data) || !data.twr.some(Number.isFinite))
        lines.push([null, 'Нет свежих процентов · /profit']);
      else if (!data.asOf) {
        const updated = new Date(calculatedAt(data)).toLocaleString('ru-RU', {
          timeZone: 'Europe/Moscow',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
        lines.push([null, 'Расчёт · ' + updated + ' МСК']);
      }
      const visibility = data.infoBadges?.enabled === true ? 'включены' : 'скрыты';
      lines.push([null, 'Финансовые ачивки в группе · ' + visibility]);
    }
    const portfolio = data ? button('Портфель', 'g:money') : connectButton;
    return send(
      {
        chat_id: id,
        text: lines.map(([, line]) => line).join('\n'),
        protect_content: true,
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: miniButtons(origin, [gameRow, [portfolio, ...homeRow]]) },
      },
      { icons: lines.map(([icon]) => icon) }
    );
  }

  async function groupMessage(msg) {
    if (String(msg.chat.id) !== chatId || !['group', 'supergroup'].includes(msg.chat.type)) return;
    if (!msg.from?.id || msg.from.is_bot || msg.sender_chat || msg.forward_origin || msg.via_bot) return;
    if (isNews(msg)) return marketNews(msg);
    const match = msg.text
      ?.trim()
      .toLowerCase()
      .match(/^\/(profit|info)(?:@(\w+))?$/);
    if (!match || (match[2] && match[2] !== username?.toLowerCase())) return;
    const info = match[1] === 'info';
    const id = msg.from.id;
    return lock(id, async () => {
      const { data, denied, failed } = await checkedProfit(id, db.get(id), !info);
      if (denied) return;
      const lines = info ? profileLines(msg.from, data) : publicReturns(data);
      if (!lines.length) {
        lines.push([
          null,
          failed
            ? 'Не удалось обновить расчёт. Повторите /profit позже.'
            : reportable(data)
              ? 'Пока не удалось рассчитать проценты. Причина — в /status в личке бота.'
              : 'Нет свежего расчёта. Проверьте /status в личке бота.',
        ]);
      }
      const text = lines.map(([, line]) => line).join('\n');
      const icons = lines.map(([icon]) => icon);
      return send(
        {
          chat_id: chatId,
          text,
          protect_content: true,
          link_preview_options: { is_disabled: true },
          ...(info && username ? { reply_markup: { inline_keyboard: [gameLinks(username)] } } : {}),
          reply_parameters: { message_id: msg.message_id },
          ...(msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {}),
        },
        { icons }
      );
    });
  }

  async function privateMessage(msg) {
    if (
      msg?.chat.type !== 'private' ||
      msg.from?.id !== msg.chat.id ||
      msg.from.is_bot ||
      msg.forward_origin ||
      msg.via_bot
    )
      return;
    const id = msg.chat.id;
    if (isNews(msg)) return marketNews(msg);
    const command = msg.text?.match(/^\/([a-z]+)(?:@[\w]+)?(?:\s|$)/)?.[1];
    return lock(id, async () => {
      confirmations.delete(id);
      if (!command)
        return tell(id, 'Выберите действие в меню. Если отправили сюда токен, отзовите его в Т‑Банке.', back);
      if (command === 'info') {
        const match = msg.text.trim().match(/^\/info(?:@(\w+))?$/i);
        if (!match || (match[1] && match[1].toLowerCase() !== username?.toLowerCase())) return;
        return privateInfo(msg.from);
      }
      return navigate(id, command);
    });
  }

  async function callback(q) {
    if (String(q.data).startsWith('news:'))
      return tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Выпуск устарел. Открой /news.' });
    const id = q.from?.id;
    if (!id || q.from.is_bot || q.message?.chat?.type !== 'private' || q.message.chat.id !== id) return;
    await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
    return lock(id, async () => {
      // Only edit protected private messages. Old unprotected buttons get a new protected reply.
      const messageId =
        q.message.has_protected_content && q.message.from?.is_bot && !q.message.forward_origin
          ? q.message.message_id
          : undefined;
      const [op, ref] = String(q.data).split(':');
      const confirmation = confirmations.get(id);
      confirmations.delete(id);
      if (['add', 'home', 'status', 'income', 'guide', 'help', 'method', 'privacy'].includes(op))
        return navigate(id, op, messageId);
      if (op === 'page' && /^\d+$/.test(ref)) return menu(id, Number(ref), messageId);
      if (
        op === 'confirm' &&
        confirmation?.all &&
        confirmation.ref === ref &&
        confirmation.until > Date.now()
      )
        return disconnect(id, messageId);
      const data = db.get(id);
      const slot = op === 'confirm' && confirmation?.nonce === ref ? confirmation.ref : ref;
      const entry = data?.connections?.find(c => c.ref === slot);
      if (!entry) return tell(id, 'Список изменился. Откройте /tokens ещё раз.');
      if (op === 'token') {
        const page = Math.floor(data.connections.indexOf(entry) / 5);
        return tell(
          id,
          'Токен №' + entry.number + (entry.disabled ? ' · нет доступа' : ' · счетов ' + entry.ids.length),
          [
            [button('Заменить', 'replace:' + ref), button('Убрать', 'remove:' + ref)],
            [button('← Токены', 'page:' + page)],
          ],
          undefined,
          messageId
        );
      }
      if (op === 'replace') return issue(id, entry);
      if (op === 'remove') {
        const nonce = newRef();
        const { text, keyboard } = removalMenu(entry, data.connections.length === 1, nonce);
        confirmations.set(id, { ref, nonce, until: Date.now() + 120000 });
        return tell(id, text, keyboard, undefined, messageId);
      }
      if (op !== 'confirm' || confirmation?.nonce !== ref || confirmation.until <= Date.now())
        return tell(id, 'Подтвердите удаление заново через /tokens.');
      if (data.connections.length === 1) return disconnect(id, messageId);
      links.revoke(id);
      const edit = editConnections(data, db.credentials(id), { mode: 'remove', ref: slot });
      let next = afterRemoval(data, edit);
      next.version = (data.version ?? 0) + 1;
      db.put(id, next, edit.values);
      try {
        next = await saveCheck(id, next, await refresh(id, next));
      } catch {
        console.warn('Пересчёт после удаления отложен.');
      }
      try {
        await publish(id, next, await member(id));
      } catch {
        console.warn('Повторю обновление тега после удаления.');
      }
      return tell(
        id,
        'Токен №' + entry.number + ' удалён. Отзовите его в Т‑Банке.\n\n' + statusText(next),
        back,
        undefined,
        messageId
      );
    });
  }

  return {
    begin,
    connect,
    accountAwards: id =>
      lock(id, async () => {
        const data = db.get(id);
        if (!data || data.removing) return null;
        const shared = data.infoBadges?.enabled === true;
        if (!reportable(data)) return { unavailable: true, shared };
        const revision = awardRevision(data);
        if (shared)
          return { revision, shared, earned: data.infoBadges.earned, partial: data.infoBadges.partial };
        try {
          const resolved = await refresh(id, data);
          if (JSON.stringify(resolved.ids) !== JSON.stringify(data.ids)) return { unavailable: true };
          return { revision, ...(await financialAwards(data, resolved)) };
        } catch {
          return { revision, earned: accountAwards(data), partial: true };
        }
      }),
    awardCurrent(id, revision) {
      const data = db.get(id);
      return reportable(data) && revision === awardRevision(data);
    },
    setInfoBadges: (id, preview) =>
      lock(id, () => {
        const data = db.get(id);
        if (!data || data.removing) return false;
        if (preview === null) delete data.infoBadges;
        else {
          if (!reportable(data) || preview.revision !== awardRevision(data) || data.infoBadges?.enabled)
            return false;
          const earned = Object.keys(accountBadges).filter(key => preview.earned.includes(key));
          data.infoBadges = { enabled: true, earned, partial: !!preview.partial };
        }
        db.put(id, data);
        return true;
      }),
    update,
    groupMessage,
    privateMessage,
    callback,
    leave: id => lock(id, () => forget(id)),
  };
}
