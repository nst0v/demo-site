import { constants } from 'node:fs';
import { chmod, mkdir, open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const maximumBody = 8 * 1024;
const rateWindow = 10 * 60 * 1000;
const localDirectory = fileURLToPath(new URL('../.local/', import.meta.url));
const localRequests = fileURLToPath(new URL('../.local/requests.ndjson', import.meta.url));

async function saveLocalRequest(request) {
  await mkdir(localDirectory, { recursive: true, mode: 0o700 });
  await chmod(localDirectory, 0o700);
  const file = await open(localRequests, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    await file.chmod(0o600);
    await file.appendFile(`${JSON.stringify(request)}\n`);
  } finally {
    await file.close();
  }
}

function send(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

export function createRequestHandler({ env = process.env, fetch = globalThis.fetch, now = Date.now, saveRequest = saveLocalRequest } = {}) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  const configured = Boolean(token && chatId);
  const attempts = new Map();

  return async function handleRequest(request, response) {
    if (request.method === 'GET') {
      send(response, 200, { configured });
      return;
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'GET, POST');
      send(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' });
      return;
    }

    const origin = request.headers.origin;
    let sameOrigin = request.headers['sec-fetch-site'] !== 'cross-site';
    if (origin) {
      try {
        const allowed = env.SITE_URL
          ? [new URL(env.SITE_URL).origin]
          : [`http://${request.headers.host}`, `https://${request.headers.host}`];
        sameOrigin &&= allowed.includes(origin);
      } catch {
        sameOrigin = false;
      }
    }
    if (!sameOrigin) {
      send(response, 403, { ok: false, code: 'FORBIDDEN' });
      return;
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
      send(response, 415, { ok: false, code: 'JSON_REQUIRED' });
      return;
    }

    const time = now();
    for (const [address, entry] of attempts) {
      if (entry.expires <= time) attempts.delete(address);
    }
    const address = request.socket.remoteAddress || 'unknown';
    const entry = attempts.get(address) || { count: 0, expires: time + rateWindow };
    if (entry.count >= 5 || attempts.size >= 10000) {
      response.setHeader('Retry-After', '600');
      send(response, 429, { ok: false, code: 'RATE_LIMITED' });
      return;
    }
    entry.count++;
    attempts.set(address, entry);

    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maximumBody) {
          request.resume();
          send(response, 413, { ok: false, code: 'TOO_LARGE' });
          return;
        }
        chunks.push(chunk);
      }
    } catch {
      if (!response.destroyed) send(response, 400, { ok: false, code: 'INVALID_BODY' });
      return;
    }

    let data;
    try {
      data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      send(response, 400, { ok: false, code: 'INVALID_JSON' });
      return;
    }
    const rawName = typeof data?.name === 'string' ? data.name : '';
    const name = rawName.normalize('NFC').trim().replace(/ +/g, ' ');
    const phone = typeof data?.phone === 'string' ? data.phone.trim() : '';
    const description = data?.description === undefined ? '' : typeof data.description === 'string' ? data.description.trim() : null;
    const digits = phone.replace(/\D/g, '');
    const fieldErrors = {};
    if (name.length < 2 || name.length > 80 || /[\x00-\x1f\x7f]/.test(rawName)
      || !/^[\p{Script=Latin}\p{Script=Cyrillic}]+(?:[ '’-][\p{Script=Latin}\p{Script=Cyrillic}]+)*$/u.test(name)) {
      fieldErrors.name = 'Укажите имя от 2 до 80 букв. Допустимы пробел, дефис и апостроф.';
    }
    if (phone.length > 32 || !/^\+?[\d ()-]+$/.test(phone) || !/^[78][1-9]\d{9}$/.test(digits) || /^(\d)\1{9}$/.test(digits.slice(1))) {
      fieldErrors.phone = 'Укажите российский номер: +7 или 8 и ещё 10 цифр.';
    }
    if (description === null || description.length > 1500) {
      fieldErrors.description = 'Описание должно содержать не больше 1500 символов.';
    }
    if (Object.keys(fieldErrors).length) {
      send(response, 400, { ok: false, code: 'INVALID_INPUT', fieldErrors });
      return;
    }
    const normalizedPhone = `+7${digits.slice(1)}`;

    if (!configured) {
      try {
        await saveRequest({ name, phone: normalizedPhone, description, receivedAt: new Date(now()).toISOString() });
        send(response, 200, { ok: true });
      } catch {
        send(response, 500, { ok: false, code: 'STORAGE_FAILED' });
      }
      return;
    }

    try {
      const delivery = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: `Заявка на обработку свай\nИмя: ${name}\nТелефон: ${normalizedPhone}${description ? `\nЗадача: ${description}` : ''}`,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!delivery.ok || !(await delivery.json()).ok) throw new Error('Delivery failed');
      send(response, 200, { ok: true });
    } catch {
      send(response, 502, { ok: false, code: 'DELIVERY_FAILED' });
    }
  };
}
