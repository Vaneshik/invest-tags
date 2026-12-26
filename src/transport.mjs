import { request, Agent } from 'node:https';
import { rootCertificates } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

export class AccessError extends Error {}
export class ServiceError extends Error {
  constructor(status = 0) {
    super('Service request failed');
    this.status = status;
  }
}

const root = new X509Certificate(readFileSync(new URL('./certs/tbank-root.pem', import.meta.url)));
if (
  !root.ca ||
  root.fingerprint256 !==
    'D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31'
)
  throw new Error('Unexpected public trust anchor');
const options = { keepAlive: true, maxSockets: 12, timeout: 60000, rejectUnauthorized: true };
const bankAgent = new Agent({ ...options, ca: [...rootCertificates, root.toString()] });
const telegramAgent = new Agent(options);

const services = new Map([
  ['GetAccounts', 'UsersService'],
  ['GetPortfolio', 'OperationsService'],
  ['GetOperationsByCursor', 'OperationsService'],
  ['GetCandles', 'MarketDataService'],
  ['GetAccruedInterests', 'InstrumentsService'],
  ['GetInstrumentBy', 'InstrumentsService'],
]);
const telegramMethods = new Set([
  'getMe',
  'getChat',
  'getChatMember',
  'getStickerSet',
  'getUpdates',
  'setChatMemberTag',
  'sendMessage',
  'sendChatAction',
  'sendPoll',
  'sendPhoto',
  'stopPoll',
  'editMessageText',
  'answerCallbackQuery',
  'setMyCommands',
  'setChatMenuButton',
  'getMyCommands',
  'getChatMenuButton',
]);

// Native HTTPS never follows redirects. Only a coarse status can cross this
// boundary. Neither upstream response text nor error objects enter bot logs.
async function send({
  hostname,
  path,
  agent,
  headers = {},
  timeout = 20000,
  body,
  limit = 32 * 1024 * 1024,
}) {
  let payload = JSON.stringify(body);
  try {
    if (body instanceof FormData) {
      const multipart = new Response(body);
      headers = { 'Content-Type': multipart.headers.get('content-type') };
      payload = Buffer.from(await multipart.arrayBuffer());
    }
    return await new Promise((resolve, reject) => {
      const req = request(
        {
          hostname,
          path,
          method: payload === undefined ? 'GET' : 'POST',
          agent,
          rejectUnauthorized: true,
          signal: AbortSignal.timeout(timeout),
          headers:
            payload === undefined
              ? {}
              : {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                  ...headers,
                },
        },
        res => {
          res.on('error', () => reject(new ServiceError()));
          if (res.statusCode !== 200) {
            res.resume();
            reject(new ServiceError(res.statusCode));
            return;
          }
          let length = 0;
          const chunks = [];
          res.on('data', chunk => {
            length += chunk.length;
            if (length > limit) {
              res.destroy();
              reject(new ServiceError());
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString()));
            } catch {
              reject(new ServiceError());
            }
          });
        }
      );
      req.on('error', () => reject(new ServiceError()));
      req.end(payload);
    });
  } catch (e) {
    throw e instanceof ServiceError ? e : new ServiceError();
  }
}

// Separate connection pool for public ISS requests. No broker credentials.
const exchangeAgent = new Agent({ ...options, ca: [...rootCertificates, root.toString()] });
export function moexCandles(url) {
  const { origin, hostname, pathname, search } = new URL(url);
  if (origin !== 'https://iss.moex.com' || !pathname.endsWith('/candles.json')) throw new ServiceError();
  return send({ hostname, path: pathname + search, agent: exchangeAgent, timeout: 4500, limit: 128 * 1024 });
}

export function client(token, transport = send) {
  return async (method, body = {}) => {
    if (!services.has(method)) throw new ServiceError();
    const path = '/rest/tinkoff.public.invest.api.contract.v1.' + services.get(method) + '/' + method;
    for (let attempt = 0; ; attempt++) {
      try {
        return await transport({
          hostname: 'invest-public-api.tbank.ru',
          path,
          body,
          agent: bankAgent,
          headers: { Authorization: 'Bearer ' + token },
        });
      } catch (e) {
        if (e instanceof ServiceError && e.status === 401) throw new AccessError();
        if (attempt === 0 && e instanceof ServiceError && [429, 502, 503, 504].includes(e.status)) {
          await wait(e.status === 429 ? 1500 : 400);
          continue;
        }
        throw new ServiceError(e instanceof ServiceError ? e.status : 0);
      }
    }
  };
}

export function pngForm(body, bytes, field = 'photo') {
  const form = new FormData();
  for (const [k, v] of Object.entries(body))
    if (v !== undefined) form.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  form.set(field, new Blob([bytes], { type: 'image/png' }), 'vt.png');
  return form;
}

export function telegram(token, transport = send) {
  if (!/^\d+:[\w-]+$/.test(token)) throw new Error('Invalid bot configuration');
  return async (method, body = {}) => {
    if (!telegramMethods.has(method)) throw new ServiceError();
    try {
      const result = await transport({
        hostname: 'api.telegram.org',
        path: '/bot' + token + '/' + method,
        body,
        agent: telegramAgent,
        timeout: method === 'getUpdates' ? 45000 : 10000,
      });
      if (!result.ok) throw new ServiceError();
      return result.result;
    } catch (e) {
      throw new ServiceError(e instanceof ServiceError ? e.status : 0);
    }
  };
}
