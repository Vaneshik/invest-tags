import { setTimeout as sleep } from 'node:timers/promises';

// Only known article paths. Never follow links embedded in an article or a redirect.
const paths = new Map([
  ['smart-lab.ru', /^\/blog\/(?:news\/)?\d+\.php$/],
  ['www.kommersant.ru', /^\/doc\/\d+$/],
  ['www.bfm.ru', /^\/news\/\d+$/],
  ['www.rbc.ru', /^\/[a-z-]+\/\d{2}\/\d{2}\/\d{4}\/[a-f0-9]{24}$/],
  ['frankmedia.ru', /^\/\d+$/],
  ['1prime.ru', /^\/\d{8}\/[a-z0-9-]+\.html$/],
  ['www.vedomosti.ru', /^\/[a-z-]+\/news\/\d{4}\/\d{2}\/\d{2}\/\d+-[a-z0-9-]+$/],
  ['www.interfax.ru', /^\/[a-z-]+\/\d+$/],
  ['www.banki.ru', /^\/news\/lenta\/\?id=\d+$/],
]);

function destination(raw) {
  const u = URL.parse(raw);
  if (!u || u.protocol !== 'https:' || u.port || u.username || u.password) return;
  u.hash = '';
  if (u.hostname !== 'www.banki.ru') u.search = '';
  if (!paths.get(u.hostname)?.test(u.pathname + u.search)) return;
  if (u.hostname === 'smart-lab.ru') u.pathname = u.pathname.replace(/^\/blog\/(\d)/, '/blog/news/$1');
  return u;
}

const entities = {
  amp: '&',
  nbsp: ' ',
  quot: '"',
  lt: '<',
  gt: '>',
  apos: "'",
  laquo: '«',
  raquo: '»',
  ndash: '–',
  mdash: '—',
  thinsp: ' ',
};
function plain(s) {
  return s
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, name) => {
      if (name[0] !== '#') return Object.hasOwn(entities, name) ? entities[name] : ' ';
      const code = Number(name.slice(1).replace(/^x/i, '0x'));
      return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(
      /(?:https?:\/\/|www\.|[\w.+-]{1,128}@)\S+|\b(?:[a-z0-9-]{1,63}\.){1,8}(?:ru|com|net|org)\b\S*/gi,
      ' '
    )
    .replace(/[\p{C}<>]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Match the enclosing element, including nested divs, without consuming the comments below it.
function block(html, start) {
  const open = start.exec(html);
  if (!open) return '';
  const tags = new RegExp('</?' + open[1] + '\\b[^>]*>', 'ig');
  const from = open.index + open[0].length;
  tags.lastIndex = from;
  let depth = 1,
    match;
  while ((match = tags.exec(html))) {
    depth += match[0][1] === '/' ? -1 : 1;
    if (!depth) return html.slice(from, match.index);
  }
  return '';
}

function body(host, html) {
  if (host === 'www.vedomosti.ru' || host === 'www.bfm.ru') {
    const raw = html.match(/"articleBody"\s*:\s*("(?:[^"\\]|\\.)*")/)?.[1];
    return raw ? JSON.parse(raw) : '';
  }
  if (host === 'www.rbc.ru') return html.match(/<meta itemprop="articleBody" content="([^"]+)"/i)?.[1];
  const page = html.replace(/<!--[\s\S]*?-->|<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  if (host === 'smart-lab.ru') {
    const topic = block(page, /<(div) class="topic [^"]*"[^>]*>/);
    return block(topic, /<(div) class="content">/).split('<div class="lock-card')[0];
  }
  if (host === 'www.kommersant.ru')
    return Array.from(
      page.matchAll(/<div class="doc-text-block__paragraph"[^>]*>([\s\S]*?)<\/div>/g),
      m => m[1]
    ).join(' ');
  if (host === 'frankmedia.ru')
    return Array.from(
      page.matchAll(/<div class="block block-core-paragraph [^"]*">([\s\S]*?)<\/div>/g),
      m => m[1]
    ).join(' ');
  const article = block(page, /<(div|article) itemprop="articleBody"[^>]*>/i);
  if (host === '1prime.ru') return article;
  if (host === 'www.banki.ru')
    return Array.from(article.matchAll(/<p data-styled="true">([\s\S]*?)<\/p>/gi), m => m[1]).join(' ');
  return Array.from(article.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi), m => m[1]).join(' ');
}

export function extract(host, html, title) {
  if (/"isAccessibleForFree"\s*:\s*"?false/i.test(html)) return;
  const text = plain(body(host, html) || '')
    .replace(/(?:Читайте «РБК Инвестиции»|Подписывайтесь на наш канал).*$/i, '')
    .trim();
  if (text.length < 80 || /подпишитесь для чтения|доступ к полному тексту|sk-|bearer/i.test(text)) return;
  const heading = plain(html.match(/<title\b[^>]*>([^<]*)/i)?.[1] || '');
  const normalized = s => s.toLowerCase().replaceAll('ё', 'е');
  const page = normalized(heading + ' ' + text);
  const words = new Set(normalized(title).match(/[\p{L}]{4,}/gu));
  const matches = [...words].filter(word => page.includes(word.slice(0, 6)));
  if (matches.length >= Math.min(2, words.size) && matches.length) return text;
}

async function download(url, request, deadline) {
  const response = await request(url.href, {
    // A redirect on one story must not disable later stories from the publisher.
    redirect: 'manual',
    signal: AbortSignal.any([deadline, AbortSignal.timeout(6000)]),
    headers: { 'User-Agent': 'InvestTags/1.0 (+https://github.com/Vaneshik/invest-tags)' },
  });
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !/^text\/html\b/i.test(type)) {
    await response.body?.cancel();
    if ([401, 403, 429].includes(response.status) || response.status >= 500)
      throw new Error('Publisher unavailable');
    return;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2_000_000) return;
    chunks.push(chunk);
  }
  return new TextDecoder(type.includes('1251') ? 'windows-1251' : 'utf8').decode(Buffer.concat(chunks));
}

export function articleReader(request = fetch) {
  const cache = new Map();
  return async items => {
    const deadline = AbortSignal.timeout(40000);
    const groups = new Map();
    const texts = new Map();
    for (const [key, entry] of cache) if (entry.until <= Date.now()) cache.delete(key);
    for (const [id, item] of items.entries()) {
      const url = destination(item.url);
      if (!url) continue;
      const key = url.href + '\n' + item.title;
      if (cache.has(key)) {
        texts.set(id, cache.get(key).text);
        continue;
      }
      if (!groups.has(url.hostname)) groups.set(url.hostname, []);
      groups.get(url.hostname).push({ url, id, key });
    }
    const hosts = [...groups.values()].sort((a, b) => b.length - a.length);
    async function worker() {
      while (hosts.length && !deadline.aborted) {
        const batch = hosts.shift();
        for (const [i, { url, id, key }] of batch.entries()) {
          if (i) await sleep(1000, undefined, { signal: deadline }).catch(() => {});
          if (deadline.aborted) return;
          let html;
          try {
            html = await download(url, request, deadline);
            if (!html) continue;
            const text = extract(url.hostname, html, items[id].title)?.slice(0, 24001);
            texts.set(id, text);
            if (cache.size >= 300) cache.delete(cache.keys().next().value);
            cache.set(key, { text, until: Date.now() + 3600000 });
          } catch {
            // Stop on network errors. A malformed article only affects that story.
            if (!html) break;
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, hosts.length) }, worker));
    const result = items.map(() => ({}));
    let remaining = 240000;
    // Fit short articles first, then share the remaining space among long reads.
    const available = [...texts].filter(([, s]) => s).sort((a, b) => a[1].length - b[1].length);
    for (const [i, [id, text]] of available.entries()) {
      const limit = Math.min(24000, Math.floor(remaining / (available.length - i)));
      result[id] = text.length <= limit ? { article: text } : { excerpt: text.slice(0, limit) };
      remaining -= Math.min(text.length, limit);
    }
    return result;
  };
}
