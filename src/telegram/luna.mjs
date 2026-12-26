import { randomInt } from 'node:crypto';
import { askLuna } from '../luna/api.mjs';
import { clean, privateInput, privateQuestion, safeLine } from '../luna/lines.mjs';
import { asides } from '../luna/asides.mjs';
import { comedy, voice, chooseMood, moodField, reactions } from '../luna/comedy.mjs';
import { pngForm } from '../transport.mjs';

const instructions = [
  'Если просят объяснить понятие, статью закона или как что-то работает, ответь точно и простыми словами в одном-двух предложениях. Без шутки, mood=hamster. При реальной правовой проблеме не делай выводов по одному номеру статьи. Уточни, какой документ пришёл, без имён и реквизитов. Не выдумывай санкций и сроков. Если спрашивают свежие данные, честно скажи, что их не видишь.',
  'Если спрашивают, кто ты, ответь за Хомяка одной смешной деталью из жизни после стрижки. Если уже шутят, подыграй от первого лица. Скажи только короткую ответную реплику, до 14 слов. Вопрос и так виден над ответом. Держись сюжета и продолжай его буквально на один шаг, с понятной связью с биржей. Одна меткая деталь, которая перевернёт ситуацию. Проверяй здравый смысл. Если поменять героев местами или заменить любое слово на «комиссия» и смысл не изменится, это плохая шутка. Избегай случайных сочетаний слов, отвлечённых образов и смешивания тем. Никаких «зато», «похоже», морали, приветствий и послесловий.',
  'Примеры приёма для других ситуаций. Не копируй.',
  '— бот умеет торговать за меня?',
  '— да, можешь даже на работе не отвлекаться на убытки',
  '— курс развернулся ровно после моего стопа',
  '— а ты думал, кого все ждали',
  '— вышел из спекулянтов в долгосрочные',
  '— кнопку «продать» тоже серым сделали?',
  '— не могу найти дивиденды',
  '— попробуй в истории списаний',
  '— стопы поставил, теперь сплю спокойно',
  '— вставай, уже исполнились',
].join(' ');
const fortunes = [
  'Из-за какой мелочи ты понял, что на вечерке Мосбиржи сегодня опять бреют тебя?',
  'В чате все внезапно стали долгосрочными инвесторами. Догадайся по какой биржевой мелочи.',
  'Расскажи, как ты пытался обхитрить дивидендный гэп и остался без шерсти.',
  'Предскажи ближайший час на Мосбирже по абсурдному индикатору собственного изобретения.',
];
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'mood'],
  properties: { answer: { type: 'string' }, mood: moodField },
};
const charms = ['🐤 Утка', '🕯 Свеча', '🐹 Хомяк'];
const oracle = {
  type: 'object',
  additionalProperties: false,
  required: ['duck', 'candle', 'hamster'],
  properties: { duck: { type: 'string' }, candle: { type: 'string' }, hamster: { type: 'string' } },
};
const reading = [
  'Три разных биржевых микропрогноза на сегодня. По одной фразе до 85 знаков, в каждом узнаваемая до боли подробность из жизни трейдера. Пиши как близкому приятелю. duck — слух из Пульса. candle — ложный пробой. hamster — твоя личная примета после очередной стрижки у брокера, от первого лица. Не обязательно называть сам талисман. Избегай выдуманных новостей, команд, офисных и кухонных тем, поэтических образов, в каждой шутке должна быть конкретная биржевая деталь. Пример уровня «через минуту после твоего стопа акцию включат в лидеры роста». Не повторяй.',
].join(' ');

const controls = new Map([
  ['тише', 'pause'],
  ['пауза', 'pause'],
  ['помолчи', 'pause'],
  ['режим', 'status'],
  ['вкл', 'on'],
  ['выкл', 'off'],
]);

function extract(m, me, ownReply, picture) {
  const text = m.text.trim();
  const command = text.match(/^\/(?:hamster|luna)(?:@(\w+))?(?:\s+|$)/i);
  const mention = text.match(/^@(\w+)(?=[\s,!:?]|$)[\s,!:?]*/);
  const vocative = text.match(
    /^(?:хомя(?:к|чок)|луна)(?!\s*,\s*(?:котор\p{L}*|как и|он же)(?!\p{L}))(?:$|\s*[,!?…:—-]+\s*|\s+(?=(?:что|ч[её]|как|почему|скажи|дай|расскажи|когда|где|кто|пошути|придумай|жги|привет|го|[св]?кинь|оцени|мем(?:чик)?|сделай|нарисуй|запили|сгенерируй|тише|помолчи|пауза|режим|вкл|выкл|ты|тебя|гадание|погадай)(?!\p{L})))/iu
  );
  const address = command?.[1] ?? mention?.[1];
  if (address && address.toLowerCase() !== me.username.toLowerCase()) return;
  const cue = command ?? mention ?? vocative;
  if (!cue && (!ownReply || text.startsWith('/'))) return;
  let question = clean(text.slice(cue?.[0].length ?? 0));
  const control = controls.get(question.toLowerCase().replace(/[!?.]+$/u, ''));
  if (control) return { control };
  const meme = question.match(
    /^(?:(?:дай|сделай|придумай|[св]?кинь|го|нарисуй|запили|сгенерируй)\s+)?мем(?:чик)?(?:$|[\s,!?…:—-]+)/iu
  );
  if (meme) question = question.slice(meme[0].length).trim();
  if (question.length > 600) return { notice: 'Сократи вопрос до 600 знаков.' };
  if (m.has_protected_content && (question || m.reply_to_message || m.quote))
    return { notice: 'Защищённые сообщения в ИИ не отправляю.' };
  if (privateQuestion(question, m.entities))
    return { notice: 'Не отправил в ИИ. Убери ключи, ссылки или данные счёта.' };
  const reply = m.reply_to_message;
  const ownText = ownReply || reply?.from?.id === m.from.id;
  let context;
  if (reply || m.external_reply || m.quote) {
    if (ownReply && picture) context = picture;
    else {
      if (
        m.external_reply ||
        !reply?.from?.id ||
        (reply.from.is_bot && !ownReply) ||
        reply.chat?.id !== m.chat.id ||
        reply.forward_origin ||
        reply.is_automatic_forward ||
        reply.via_bot ||
        reply.sender_chat ||
        (reply.has_protected_content && !ownReply) ||
        !reply.text
      )
        return { notice: 'Я не читаю пересылки, вложения и отчёты ботов. Спроси отдельным сообщением.' };
      // Exactly one reply, even if it is itself part of a longer thread.
      // Never fall back to the full text if the selected excerpt cannot be verified.
      const excerpt = m.quote?.is_manual ? m.quote : null;
      if (
        excerpt &&
        reply.entities?.some(e => ['spoiler', 'text_mention', 'phone_number', 'email'].includes(e.type))
      )
        return { notice: 'Не отправил в ИИ. Спроси отдельно, без скрытого текста и контактов.' };
      if (excerpt && (!excerpt.text || !reply.text.includes(excerpt.text)))
        return { notice: 'Не вижу эту цитату в сообщении. Выдели её заново.' };
      context = clean(
        excerpt ? excerpt.text : ownReply ? reply.text.slice(reply.text.indexOf(' ') + 1) : reply.text
      );
    }
    if (!context || context.length > 600)
      return { notice: 'Выдели фрагмент до 600 знаков и ответь на него.' };
    const check = ownText ? privateQuestion : privateInput;
    if (
      check(context, m.quote?.is_manual ? m.quote.entities : reply.entities) ||
      (question && privateQuestion(context + ' ' + question))
    )
      return { notice: 'Не отправил в ИИ. Выдели короткую цитату без личных данных, сумм и позиций.' };
  }
  const quoted = !context ? {} : ownText ? { ownText: context } : { context };
  if (meme) return { meme: true, input: { ...(question ? { question } : {}), ...quoted } };
  if (((command && !question) || /^(?:гадание|погадай)[!?.]*$/iu.test(question)) && !context)
    return { oracle: true, task: reading };
  if (!question && !context) return { task: fortunes[randomInt(fortunes.length)] };
  return { input: { question: question || 'Прокомментируй с юмором.', ...quoted } };
}

export function createLunaChat({ tg, group, me, key, request = fetch, now = Date.now, autoDir, emoji }) {
  if (!key?.trim()) return;
  const recent = new Map(),
    cards = new Map(),
    pending = new Set(),
    calls = [];
  let nextNotice = 0;
  const controlAfter = new Map();
  async function send(target, text, buttons, mood) {
    const body = {
      ...target,
      text: '🐹 ' + text,
      protect_content: true,
      link_preview_options: { is_disabled: true },
      ...(buttons ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
    };
    if (!emoji?.size) return tg('sendMessage', body);
    const sign = Object.hasOwn(reactions, mood) && emoji.has(reactions[mood]) ? reactions[mood] : '🐹';
    const id = emoji.get(sign);
    const decorated = { ...body };
    if (id) {
      decorated.text = sign + ' ' + text;
      decorated.entities = [{ type: 'custom_emoji', offset: 0, length: sign.length, custom_emoji_id: id }];
    }
    if (buttons) {
      const row = buttons.map(b => {
        const [icon, label] = b.text.split(' ');
        const key = emoji.get(icon);
        return key ? { ...b, text: label, icon_custom_emoji_id: key } : b;
      });
      if (row.some(b => b.icon_custom_emoji_id)) decorated.reply_markup = { inline_keyboard: [row] };
    }
    try {
      return await tg('sendMessage', decorated);
    } catch (e) {
      if (e.status !== 400 || (!id && decorated.reply_markup === body.reply_markup)) throw e;
      return tg('sendMessage', body);
    }
  }
  let auto;
  if (autoDir)
    try {
      auto = asides({
        dir: autoDir,
        now,
        busy: () => pending.size > 0,
        review: (lines, allowMeme) => comedy({ request, key, input: { lines }, ambient: true, allowMeme }),
        publish: (id, thread, post) =>
          respond(
            {
              chat_id: group,
              reply_parameters: { message_id: id, allow_sending_without_reply: false },
              ...(thread ? { message_thread_id: thread } : {}),
              disable_notification: true,
            },
            post
          ),
        isAdmin: async id =>
          ['creator', 'administrator'].includes(
            (await tg('getChatMember', { chat_id: group, user_id: id })).status
          ),
      });
    } catch {
      console.warn('Не удалось открыть настройки автоматических реплик Хомяка. Они отключены.');
    }
  async function respond(target, { text, image, mood }, choices) {
    let sent;
    if (image) {
      try {
        sent = await tg('sendPhoto', pngForm({ ...target, protect_content: true }, image));
      } catch (e) {
        // A timeout may already have delivered the picture. Never retry a spontaneous post.
        if (target.disable_notification || ![400, 403].includes(e.status)) throw e;
        image = undefined;
      }
    }
    if (!image)
      sent = await send(
        target,
        text,
        choices && charms.flatMap((text, i) => (choices[i] ? [{ text, callback_data: 'l:' + i }] : [])),
        mood
      );
    if (!sent?.message_id) return;
    if (choices) {
      if (cards.size >= 64) cards.delete(cards.keys().next().value);
      cards.set(sent.message_id, { choices, until: now() + 86400000 });
    } else {
      const messageId = sent.message_id;
      recent.set(messageId, { until: now() + 15 * 60000, picture: image ? text : undefined });
      if (image) setTimeout(() => recent.delete(messageId), 15 * 60000).unref?.();
    }
  }
  async function answer(target, payload, user) {
    if (payload.control)
      return send(
        target,
        auto ? await auto.control(payload.control, user) : 'Сам в разговоры не вмешиваюсь.'
      );
    if (payload.notice) return send(target, payload.notice);
    const { reply_parameters, ...where } = target;
    tg('sendChatAction', { ...where, action: 'typing' }).catch(() => {});
    let text, choices, mood;
    try {
      if (payload.meme) {
        const post = await comedy({ request, key, input: payload.input });
        if (post) return respond(target, post);
        return send(target, 'С этим мемом не вышло. Попробуй другую тему.');
      }
      const result = await askLuna({
        request,
        key,
        input: payload.input ?? {},
        name: payload.oracle ? 'vt_charms' : 'vt_chat',
        schema: payload.oracle ? oracle : schema,
        instructions: [
          voice,
          payload.oracle ? '' : instructions,
          payload.task,
          payload.oracle ? '' : chooseMood,
        ]
          .filter(Boolean)
          .join(' '),
        effort: payload.oracle ? 'low' : 'medium',
        maxTokens: payload.oracle ? 520 : 800,
        timeout: 12000,
      });
      if (payload.oracle) {
        choices = oracle.required.map(k => safeLine(result[k], 170));
        if (choices.some(Boolean))
          text =
            'Меня уже побрили. Тебе погадать?\nВыбирай талисман. Прогноз увидишь только ты.\n\n«Хомячок, мем» — картинка по реплаю. В OpenAI уходит вопрос и текст реплая.' +
            (auto?.enabled() ? '\nДля автошуток — 4 реплики. Пауза — «Хомяк, тише».' : '');
      } else {
        text = safeLine(result.answer, 320);
        mood = result.mood;
      }
    } catch {
      /* Don't log messages, credentials, API errors or responses. */
    }
    if (!text) return send(target, 'Сейчас не отвечу. Попробуй чуть позже.');
    return respond(target, { text, mood }, choices);
  }

  function launch(m, user, payload) {
    auto?.clear(10 * 60000);
    const t = now();
    const target = {
      chat_id: group,
      reply_parameters: { message_id: m.message_id },
      ...(m.is_topic_message ? { message_thread_id: m.message_thread_id } : {}),
    };
    while (calls.length && t - calls[0].time >= 60000) calls.shift();
    if (calls.some(x => x.message === m.message_id)) return false;
    if (payload.control) {
      if (t < (controlAfter.get(payload.control) ?? 0)) return false;
      controlAfter.set(payload.control, t + 5000);
    } else if (
      pending.size >= 2 ||
      calls.length >= 12 ||
      calls.some(x => x.user === user && t - x.time < 5000)
    ) {
      if (!payload.input?.result && t >= nextNotice) {
        nextNotice = t + 15000;
        send(target, 'По одному, я с одной клавиатуры. Попробуй через минуту.').catch(() => {});
      }
      return false;
    }
    if (!payload.notice && !payload.control) calls.push({ time: t, user, message: m.message_id });
    if (payload.notice) {
      if (t < nextNotice) return false;
      nextNotice = t + 5000;
    }
    const job = answer(target, payload, user)
      .catch(() => {})
      .finally(() => pending.delete(job));
    pending.add(job);
    return true;
  }
  return {
    async callback(q) {
      const m = q.message;
      const card = cards.get(m?.message_id);
      const valid =
        String(m?.chat?.id) === group &&
        m.from?.id === me.id &&
        !m.forward_origin &&
        q.from?.id &&
        !q.from.is_bot &&
        /^l:[012]$/.test(q.data) &&
        card?.until > now();
      const i = Number(q.data.slice(2));
      const text =
        valid && card.choices[i]
          ? charms[i] + '\n\n' + card.choices[i]
          : 'Гадание закончилось. Открой /hamster заново.';
      return tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: true, cache_time: 0 });
    },
    handle(m) {
      if (String(m?.chat?.id) !== group || !['group', 'supergroup'].includes(m.chat.type)) return false;
      if (
        !m?.text ||
        !m.from?.id ||
        m.from.is_bot ||
        m.forward_origin ||
        m.is_automatic_forward ||
        m.sender_chat ||
        m.via_bot
      ) {
        auto?.clear();
        return false;
      }
      const t = now();
      for (const [k, entry] of recent) if (entry.until <= t) recent.delete(k);
      for (const [k, card] of cards) if (card.until <= t) cards.delete(k);
      const r = m.reply_to_message;
      const last = recent.get(r?.message_id);
      const ownReply =
        r?.from?.id === me.id &&
        r.chat?.id === m.chat.id &&
        last &&
        (r.text || (last.picture && r.photo)) &&
        !r.forward_origin;
      const payload = extract(m, me, !!ownReply, last?.picture);
      if (!payload) {
        auto?.observe(m);
        return false;
      }
      launch(m, m.from.id, payload);
      return true;
    },
    comment(m, id, proof) {
      if (String(m.chat.id) !== group || m.from?.id !== me.id || typeof proof !== 'string') return;
      return launch(m, id, {
        input: { result: proof },
        task: 'Пошути одной строкой до 130 знаков над итогом игры по публичной динамике цены. Найди один контраст или движение и пошути от первого лица, как будто этот разворот снова оставил тебя без шерсти. Не перечисляй цифры и не объявляй победителей.',
      });
    },
    clear: () => auto?.clear(),
    stop: () => auto?.stop(),
    drain: () => Promise.allSettled([...pending, auto?.drain()]),
  };
}
