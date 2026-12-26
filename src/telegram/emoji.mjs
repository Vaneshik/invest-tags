import { newsView } from './news.mjs';

const buttons = new Map([
  ['home', '🦆'],
  ['status', '💎'],
  ['income', '🎟️'],
  ['method', '💻'],
  ['help', '❓'],
  ['guide', '📕'],
  ['g:card', '🔮'],
  ['g:top:all:0', '🏆'],
  ['g:money', '💎'],
]);

export async function loadEmoji(tg, name) {
  if (!name) return;
  try {
    const set = await tg('getStickerSet', { name });
    if (set.sticker_type !== 'custom_emoji') return;
    const ids = new Map();
    for (const { emoji, custom_emoji_id: id } of set.stickers) {
      if (emoji && typeof id === 'string' && /^\d{1,20}$/.test(id))
        ids.set(emoji.replaceAll('\ufe0f', ''), id);
    }
    if (ids.size) {
      console.log('Загружено эмодзи Telegram: ' + ids.size);
      return ids;
    }
  } catch {
    console.warn('Набор эмодзи недоступен. Использую обычные значки.');
  }
}

// Prefer the yellow trader where available, keeping older packs usable.
export function resolveEmoji(pack, icon) {
  if (icon === '🦆' && pack?.has('🐤')) icon = '🐤';
  if (icon === '💸' && !pack?.has('💸') && pack?.has('💰')) icon = '💰';
  return { icon, id: icon && pack?.get(icon.replaceAll('\ufe0f', '')) };
}

export function prefixLines(body, icons, pack) {
  const entities = [];
  let offset = 0;
  const text = body.text
    .split('\n')
    .map((line, i) => {
      const { icon, id } = resolveEmoji(pack, icons[i]);
      if (id) {
        // Telegram offsets and JS string lengths both use UTF-16 code units.
        entities.push({ type: 'custom_emoji', offset, length: icon.length, custom_emoji_id: id });
        line = icon + ' ' + line;
      }
      offset += line.length + 1;
      return line;
    })
    .join('\n');
  if (entities.length) Object.assign(body, { text, entities });
}

export function messenger(tg, pack) {
  const lookup = icon => resolveEmoji(pack, icon).id;
  const html = original => {
    const { icon, id } = resolveEmoji(pack, original);
    return id ? '<tg-emoji emoji-id="' + id + '">' + icon + '</tg-emoji>' : original;
  };
  return async (payload, { icons, issue } = {}) => {
    const method = payload.message_id ? 'editMessageText' : 'sendMessage';
    const plain = () => tg(method, issue ? { ...payload, ...newsView(issue) } : payload);
    if (!pack) return plain();
    const body = { ...payload };
    if (issue) Object.assign(body, newsView(issue, html));
    else if (icons) prefixLines(body, icons, pack);
    if (
      payload.reply_markup?.inline_keyboard?.some(row => row.some(b => lookup(buttons.get(b.callback_data))))
    ) {
      const inline_keyboard = payload.reply_markup.inline_keyboard.map(row =>
        row.map(button => {
          const id = lookup(buttons.get(button.callback_data));
          return id ? { ...button, icon_custom_emoji_id: id } : button;
        })
      );
      body.reply_markup = { ...payload.reply_markup, inline_keyboard };
    }
    if (
      issue ? !body.text.includes('<tg-emoji ') : !body.entities && body.reply_markup === payload.reply_markup
    )
      return tg(method, body);
    try {
      return await tg(method, body);
    } catch (error) {
      // Only retry a rejected payload, never an ambiguous network failure.
      if (error.status !== 400) throw error;
      return plain();
    }
  };
}
