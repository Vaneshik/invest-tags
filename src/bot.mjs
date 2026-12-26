import { readFileSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { needsUpdate } from './portfolio/returns.mjs';
import { createNews } from './news/digest.mjs';
import { createApp, left } from './telegram/app.mjs';
import { registerMenu, privateCommandMenu } from './telegram/menu.mjs';
import { createLunaChat } from './telegram/luna.mjs';
import { loadEmoji } from './telegram/emoji.mjs';
import { game } from './quiz/game.mjs';
import { gameStore } from './quiz/store.mjs';
import { questions } from './quiz/questions.mjs';
import { vault, readKey } from './storage/vault.mjs';
import { web } from './web/server.mjs';
import { setup } from './telegram/setup.mjs';
import { telegram } from './transport.mjs';
import { telegramLaunch, publicOrigin, links } from './web/mini.mjs';

process.umask(0o077);
const { DOMAIN, DATA_FILE = '/data/users.sqlite' } = process.env;
const secret = name => readFileSync('/run/secrets/' + name, 'utf8').trim();
const stopping = new AbortController();
const pause = ms => wait(ms, undefined, { signal: stopping.signal }).catch(() => {});
let server, db;

function shutdown() {
  if (stopping.signal.aborted) return;
  stopping.abort();
  server?.close();
  // SQLite transactions are synchronous. Leave enough time for in-flight
  // Telegram replies and gracefully give up if the network is down.
  setTimeout(() => process.exit(0), 30000).unref();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
process.on('uncaughtException', () => {
  console.error('Остановка приложения после внутренней ошибки.');
  process.exit(1);
});

async function schedule(app) {
  while (!stopping.signal.aborted) {
    for (const id of db.ids()) {
      if (stopping.signal.aborted) return;
      try {
        const p = db.get(id);
        if (!p || (!p.removing && !p.tagPending && !needsUpdate(p, Date.now()))) continue;
        await app.update(id);
      } catch {
        console.warn('Не удалось обновить тег. Проверьте права бота и связь.');
      }
      await pause(500);
    }
    await pause(60_000);
  }
}

async function main() {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('Invalid settings');
  const origin = publicOrigin(DOMAIN);
  const dir = dirname(DATA_FILE);
  if (dir === '/data') chmodSync(dir, 0o700);
  const token = secret('telegram');
  const tg = telegram(token);
  const ensureMenu = privateCommandMenu(tg);
  const identify = telegramLaunch(token);
  const me = await tg('getMe');
  const emoji = await loadEmoji(tg, process.env.EMOJI_PACK);
  const binding = setup({ dir, me, tg });
  const pending = links();
  const news = process.env.NEWS_FILE ? createNews({ file: process.env.NEWS_FILE, dir }) : undefined;
  let app,
    quiz,
    luna,
    tick,
    job,
    offset = 0,
    lastPoll = Date.now();
  let nextMenuAttempt = 0;
  function activate() {
    nextMenuAttempt = 0;
    if (process.env.LUNA_CHAT === '1') {
      try {
        luna = createLunaChat({
          tg,
          me,
          emoji,
          group: binding.group,
          key: secret('openai'),
          autoDir: process.env.LUNA_ASIDES === '1' ? dir : undefined,
        });
      } catch {
        console.warn('Луна в чате отключена. Проверьте подключение ключа OpenAI.');
      }
    }
    const key = readKey(secret('key'));
    try {
      db = vault(DATA_FILE, key, binding.group);
    } finally {
      key.fill(0);
    }
    app = createApp({
      db,
      links: pending,
      origin,
      chatId: binding.group,
      username: me.username,
      gameProfile: id => quiz?.publicProfile(id) ?? [],
      withLuna: !!luna,
      tg,
      news,
      emoji,
    });
    let gameKey;
    try {
      gameKey = readKey(secret('quiz_key'));
      const store = gameStore(dir, gameKey, binding.group);
      quiz = game({
        group: binding.group,
        me,
        store,
        tg,
        emoji,
        questions: questions(),
        comment: luna?.comment,
        finance: {
          accountAwards: app.accountAwards,
          awardCurrent: app.awardCurrent,
          setInfoBadges: app.setInfoBadges,
        },
      });
      console.log('Прогнозы и ачивки подключены.');
    } catch {
      console.warn('Не удалось открыть хранилище квизов.');
    } finally {
      gameKey?.fill(0);
    }
    job = schedule(app);
    console.log('Invest Tags запущен.');
  }
  if (binding.group) activate();
  else console.log('Ожидается /setup от владельца.');
  server = web(
    origin,
    pending,
    (...args) => app.connect(...args),
    me.username,
    () => !stopping.signal.aborted && Date.now() - lastPoll < 180000,
    { identify, begin: (...args) => app?.begin(...args) }
  );
  server.listen(8080);

  async function handle(u) {
    try {
      if (u.message) await ensureMenu(u.message);
      const change = u.chat_member;
      if (app && String(change?.chat.id) === binding.group && left(change.new_chat_member)) {
        luna?.clear();
        quiz?.forget(change.new_chat_member.user.id);
        await app.leave(change.new_chat_member.user.id);
      }
      if (String(u.edited_message?.chat.id) === binding.group) luna?.clear();
      if (luna?.handle(u.message)) return;
      if (u.callback_query?.data?.startsWith('l:')) {
        if (luna) await luna.callback(u.callback_query);
        else
          await tg('answerCallbackQuery', {
            callback_query_id: u.callback_query.id,
            text: 'Луна отключена.',
          });
        return;
      }
      if (quiz && (await quiz.handle(u))) return;
      if (
        u.callback_query?.data?.startsWith('g:') ||
        /^\/(?:quiz|top|badges|start (?:badges|top))(?:@|\s|$)/i.test(u.message?.text ?? '')
      )
        return;
      if (u.callback_query && app) await app.callback(u.callback_query);
      if (u.message) {
        if (app && u.message.chat.type === 'private') await app.privateMessage(u.message);
        else if (app && /^\/(?:profit|info|news)(?:@|\s|$)/i.test(u.message.text ?? ''))
          await app.groupMessage(u.message);
        else await binding.handle(u.message);
      }
    } catch {
      console.warn('Не удалось обработать событие Telegram.');
    }
  }

  const newsJobs = new Set();
  while (!stopping.signal.aborted) {
    if (Date.now() >= nextMenuAttempt) {
      try {
        await registerMenu(tg, binding.group, !!news, !!luna);
        nextMenuAttempt = Infinity;
      } catch {
        console.warn('Меню команд временно недоступно. Повтор через 5 минут.');
        nextMenuAttempt = Date.now() + 300000;
      }
    }
    let updates;
    try {
      updates = await tg('getUpdates', {
        offset,
        timeout: 25,
        limit: 30,
        allowed_updates: [
          'message',
          'edited_message',
          'chat_member',
          'callback_query',
          'poll',
          'poll_answer',
        ],
      });
      lastPoll = Date.now();
    } catch {
      console.warn('Telegram временно недоступен. Повтор через 5 секунд.');
      await pause(5000);
      continue;
    }
    if (stopping.signal.aborted) break;
    for (const u of updates) {
      if (stopping.signal.aborted) break;
      // Initial ranking can take several batches. Keep other commands responsive.
      if (app && news && /^\/news(?:@\w+)?\s*$/i.test(u.message?.text ?? '')) {
        if (newsJobs.size >= 12) await Promise.race(newsJobs);
        const reply = handle(u).finally(() => newsJobs.delete(reply));
        newsJobs.add(reply);
      } else await handle(u);
      if (!app && binding.group) activate();
      offset = u.update_id + 1;
    }
    if (quiz && !tick && !stopping.signal.aborted) {
      tick = quiz
        .check()
        .catch(() => console.warn('Не удалось проверить итог квиза.'))
        .finally(() => {
          tick = null;
        });
    }
  }
  luna?.stop();
  await tick;
  await luna?.drain();
  await Promise.allSettled(newsJobs);
  await job;
  if (server.listening) await new Promise(resolve => server.close(resolve));
}
main().catch(() => {
  console.error('Не удалось запустить бот. Проверьте настройки, ключ, базу и доступ к Telegram.');
  process.exit(1);
});
