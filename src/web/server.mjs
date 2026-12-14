import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { BATCH_SIZE, LinkError, validateBatch } from '../portfolio/connections.mjs';

const assets = new Map(
  [
    ['/', ['text/html', 'index.html']],
    ['/link.js', ['text/javascript', 'link.js']],
    ['/theme.css', ['text/css', 'theme.css']],
    ['/mark.svg', ['image/svg+xml', 'mark.svg']],
  ].map(([path, [type, file]]) => [
    path,
    { type, body: readFileSync(new URL('../../public/' + file, import.meta.url)) },
  ])
);

const errors = {
  stale: 'Сеанс завершён или форма уже отправлена.',
  launch: 'Не удалось подтвердить запуск. Откройте мини-приложение из личного чата с ботом.',
  slot: 'Это подключение уже изменено. Откройте актуальный список в /tokens.',
  batch: 'Проверьте количество токенов.',
  duplicate: 'Этот токен уже есть в форме.',
  existing: 'Этот токен уже подключён. Другие изменения не сохранены.',
  format: 'Проверьте токен. Нужна одна строка без пробелов.',
  access:
    'Банк не подтвердил доступ только для чтения к брокерскому счёту или ИИС. Если вы ввели торговый токен, отзовите его в банке.',
  membership: 'Для подключения вступите в группу, в которой настроен бот.',
  temporary: 'Не удалось проверить все счета. Попробуйте позже.',
  blocked: 'Не удалось подтвердить адрес страницы. Закройте мини-приложение и откройте его снова в Telegram.',
  consent: 'Отметьте согласие на обработку данных.',
  busy: 'Сейчас много подключений. Повторите через минуту.',
};
const MAX_BODY = 32768;
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function web(origin, links, connect, username, healthy = () => true, mini) {
  let active = 0;
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 },
    async (req, res) => {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.setHeader('Referrer-Policy', 'same-origin');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const isApp = /^\/app(?:\?slot=[a-f0-9]{24})?$/.test(req.url);
      const frames = isApp
        ? 'https://web.telegram.org https://webk.telegram.org https://webz.telegram.org'
        : "'none'";
      if (!isApp) res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors " +
          frames +
          "; base-uri 'none'; form-action 'self'; object-src 'none'"
      );
      function send(status, body, type = 'text/plain') {
        res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' });
        res.end(body);
      }
      const json = (status, data) => send(status, JSON.stringify(data), 'application/json');
      const fail = (status, key, index) =>
        json(status, { error: errors[key] ?? errors.temporary, index, username });
      // The Docker health check runs inside the container.
      if (req.method === 'GET' && req.url === '/healthz' && loopback.has(req.socket.remoteAddress)) {
        const ok = healthy();
        return send(ok ? 200 : 503, ok ? 'ok' : 'waiting');
      }
      const asset = isApp ? '/' : req.url;
      if (['GET', 'HEAD'].includes(req.method) && assets.has(asset)) {
        const { type, body } = assets.get(asset);
        return send(200, req.method === 'HEAD' ? '' : body, type);
      }
      if (req.method !== 'POST' || !['/connect', '/link'].includes(req.url)) return send(404, '');
      const media = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
      if (
        req.headers.origin !== origin ||
        media !== 'application/x-www-form-urlencoded' ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
      )
        return fail(403, 'blocked');
      if (Number(req.headers['content-length']) > MAX_BODY) return fail(413, 'batch');
      let body;
      try {
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > MAX_BODY) return fail(413, 'batch');
          chunks.push(chunk);
        }
        body = new URLSearchParams(Buffer.concat(chunks).toString());
      } catch {
        return fail(400, 'format');
      }
      if (req.url === '/link') {
        const slot = body.get('slot') ?? '';
        if (slot && !/^[a-f0-9]{24}$/.test(slot)) return fail(400, 'slot');
        if (active >= 4) return fail(503, 'busy');
        active++;
        try {
          const id = mini?.identify(body.get('init'));
          body.delete('init');
          if (!id) return fail(401, 'launch');
          const session = await mini.begin(id, slot);
          if (!session) return fail(503, 'temporary');
          const { code, mode, number, first, group } = session;
          return json(200, { code, mode, number, first, group, batch: BATCH_SIZE, username });
        } catch (e) {
          if (e instanceof LinkError) return fail(400, e.code);
          return fail(503, 'temporary');
        } finally {
          active--;
        }
      }
      const code = body.get('code');
      const link = links.peek(code);
      if (!link) return fail(410, 'stale');
      const { mode } = link.action;
      if (body.get('consent') !== 'yes') return fail(400, 'consent');
      if (active >= 4) return fail(503, 'busy');
      const tokens = body.getAll('token').map(t => t.trim());
      active++;
      try {
        validateBatch(tokens, mode);
        if (!links.consume(code)) return fail(410, 'stale');
        const result = await connect(link.id, tokens, link.action);
        const { count, stamp, values, notified, tokenCount, overlap, paused, added, tag, tagPending, noTag } =
          result;
        json(200, {
          count,
          stamp,
          values,
          notified,
          tokenCount,
          overlap,
          paused,
          added,
          tag,
          tagPending,
          noTag,
          username,
        });
      } catch (e) {
        if (e instanceof LinkError) return fail(e.code === 'stale' ? 410 : 400, e.code, e.index);
        return fail(503, 'temporary');
      } finally {
        tokens.fill('');
        active--;
      }
    }
  );
  server.maxRequestsPerSocket = 100;
  server.maxConnections = 128;
  server.setTimeout(120000);
  return server;
}
