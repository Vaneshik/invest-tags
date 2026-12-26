import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { banter, conversationLine, marketTalk, privateInput } from './lines.mjs';

const minute = 60000,
  hour = 60 * minute,
  day = 24 * hour,
  windowMs = 3 * minute;
const night = t => {
  const h = new Date(t + 3 * hour).getUTCHours();
  return h >= 1 && h < 10;
};
const recent = (times, t) => times.filter(time => time > t - day);

function load(path) {
  let s;
  try {
    s = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { checks: [], posts: [], meme: 0, muted: 0, off: false };
    throw e;
  }
  if (
    ![s.checks, s.posts].every(a => Array.isArray(a) && a.every(Number.isSafeInteger)) ||
    ![s.meme, s.muted].every(Number.isSafeInteger) ||
    typeof s.off !== 'boolean'
  )
    throw Error('Bad Luna state');
  return s;
}

// One bound group. Only the clock and the off switch survive a restart.
export function asides({ dir, now, busy, review, publish, isAdmin }) {
  const path = join(dir, 'luna-asides.json');
  let state = load(path),
    fault = false,
    stopped = false,
    mutedUntil = 0,
    generation = 0,
    lastId = 0;
  let frames = [],
    timer,
    job;

  function save(changes) {
    const next = { ...state, ...changes };
    try {
      writeFileSync(path + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(path + '.tmp', path);
      state = next;
      return true;
    } catch {
      fault = true;
      console.warn('Хомяк не смог сохранить ограничения. Фоновые реплики отключены.');
      return false;
    }
  }

  function clear(hold = 0) {
    clearTimeout(timer);
    generation++;
    frames = [];
    mutedUntil = Math.max(mutedUntil, now() + hold);
  }

  function quiet(t) {
    return (
      fault ||
      stopped ||
      state.off ||
      t < state.muted ||
      t < mutedUntil ||
      night(t) ||
      t - (state.posts.at(-1) ?? 0) < 4 * hour ||
      recent(state.posts, t).length >= 2
    );
  }
  function canReview(t) {
    return (
      !quiet(t) &&
      !busy() &&
      !job &&
      t - (state.checks.at(-1) ?? 0) >= 20 * minute &&
      recent(state.checks, t).length < 8
    );
  }

  async function check() {
    const t = now();
    if (!canReview(t) || frames.length !== 4 || t - frames[0].at > windowMs) return clear();
    const speakers = new Map();
    const lines = frames.map(({ author, text }) => {
      if (!speakers.has(author)) speakers.set(author, String.fromCharCode(65 + speakers.size));
      return { speaker: speakers.get(author), text };
    });
    const { id, thread, at } = frames.at(-1);
    clear();
    if (t - at > 45000 || !save({ checks: [...recent(state.checks, t), t] })) return;
    const generationAtStart = generation;
    const allowMeme = t - state.meme >= day;
    const result = await review(lines, allowMeme);
    // A new message, a manual call, an edit or a pause makes this joke stale.
    const sentAt = now();
    if (
      !result ||
      generationAtStart !== generation ||
      quiet(sentAt) ||
      busy() ||
      sentAt - at > 60000 ||
      (result.image && !allowMeme)
    )
      return;
    // Reserve before delivery. A Telegram timeout can mean the post was received.
    if (!save({ posts: [...recent(state.posts, sentAt), sentAt], ...(result.image ? { meme: sentAt } : {}) }))
      return;
    await publish(id, thread, result);
  }

  function observe(m) {
    const t = now(),
      at = m.date * 1000;
    if (
      !canReview(t) ||
      !Number.isSafeInteger(m.message_id) ||
      m.message_id <= lastId ||
      !Number.isSafeInteger(at) ||
      at < t - 45000 ||
      at > t + 5000
    )
      return clear();
    lastId = m.message_id;
    const text = conversationLine(m);
    if (!text) return clear();
    const thread = m.is_topic_message ? m.message_thread_id : undefined;
    if (frames.length && (frames.at(-1).thread !== thread || frames.at(-1).at > at)) clear();
    clearTimeout(timer);
    frames = frames.filter(f => t - f.at < windowMs).slice(-3);
    frames.push({ id: m.message_id, author: m.from.id, at, thread, text });
    const turns = frames.filter((f, i) => i > 0 && f.author !== frames[i - 1].author).length;
    const alive =
      frames.length === 4 &&
      turns >= 2 &&
      frames.some(f => marketTalk(f.text)) &&
      frames.some(f => banter(f.text)) &&
      !privateInput(frames.map(f => f.text).join(' ')) &&
      new Set(frames.map(f => f.text.toLowerCase())).size >= 3 &&
      frames.reduce((n, f) => n + f.text.length, 0) >= 50;
    // Wait for a natural pause. While people are typing, only the last four
    // short messages in this topic can qualify. Discard idle fragments.
    timer = setTimeout(
      () => {
        if (!alive) return clear();
        job = check()
          .catch(() => {})
          .finally(() => {
            job = undefined;
          });
      },
      alive ? 8000 : Math.max(1, windowMs - (t - frames[0].at))
    );
    timer.unref?.();
  }

  async function control(mode, id) {
    clear();
    const failure = 'Автоматические шутки недоступны. На обращения отвечаю.';
    if (fault) return failure;
    if (mode === 'status') {
      if (state.off) return 'Вбросы отключены. На обращения отвечаю.';
      if (state.muted > now()) {
        const until = new Date(state.muted + 3 * hour).toISOString();
        return (
          'Молчу до ' +
          until.slice(8, 10) +
          '.' +
          until.slice(5, 7) +
          ' в ' +
          until.slice(11, 16) +
          ' МСК. На обращения отвечаю.'
        );
      }
      return 'Иногда шучу сам. До двух раз в сутки, с 01 до 10 МСК молчу. Для шутки в OpenAI могут уйти четыре короткие реплики без имён из профиля.\n\n«Хомяк, тише» — пауза на сутки. Админам — /hamster выкл и /hamster вкл.';
    }
    if (mode === 'pause') {
      if (state.off) return 'Уже молчу.';
      return save({ muted: now() + day }) ? 'Сутки молчу. Если позовёте — отвечу.' : failure;
    }
    if (!(await isAdmin(id)))
      return 'Включить и отключить вбросы может админ. Пауза на сутки — «Хомяк, тише».';
    clear();
    if (!save({ off: mode === 'off', muted: 0 })) return failure;
    return mode === 'off'
      ? 'Вбросы выключены. Если позовёте — отвечу.'
      : 'Буду изредка вклиниваться. Пауза — «Хомяк, тише».';
  }

  return {
    observe,
    clear,
    control,
    enabled: () => !fault && !stopped && !state.off && now() >= state.muted,
    stop() {
      stopped = true;
      clear();
    },
    drain: () => job,
  };
}
