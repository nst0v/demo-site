import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequestHandler } from './request.mjs';

const env = { TELEGRAM_BOT_TOKEN: 'test-secret', TELEGRAM_CHAT_ID: 'test-chat', SITE_URL: 'https://example.invalid' };
const lead = { name: 'Иван', phone: '+7 (999) 123-45-67', description: 'Нужно обработать сваи' };
let deliveries = [];
const deliver = async (url, options) => {
  deliveries.push({ url, options });
  return { ok: true, json: async () => ({ ok: true }) };
};

async function check(options, run, createHandler = createRequestHandler) {
  const server = createServer(createHandler(options));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/request`;
  const post = (body = lead, headers = {}) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: env.SITE_URL, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  try {
    await run({ url, post });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const saved = [];
await check({ env: {}, fetch: deliver, saveRequest: async (request) => saved.push(request) }, async ({ url, post }) => {
  assert.deepEqual(await (await fetch(url)).json(), { configured: false });
  const response = await post();
  assert.equal(response.status, 403, 'Unconfigured servers still reject foreign origins');
  const local = await post(lead, { Origin: new URL(url).origin });
  assert.equal(local.status, 200);
  assert.deepEqual(await local.json(), { ok: true });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].phone, '+79991234567');
  assert.equal(saved[0].name, lead.name);
  assert.equal(deliveries.length, 0, 'Локальные заявки не должны отправляться в Telegram');
});

await check({ env, fetch: deliver }, async ({ url, post }) => {
  assert.deepEqual(await (await fetch(url)).json(), { configured: true });
  const response = await post();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(deliveries.length, 1);
  const message = JSON.parse(deliveries[0].options.body);
  assert.equal(message.chat_id, env.TELEGRAM_CHAT_ID);
  assert.equal(message.text, 'Заявка на обработку свай\nИмя: Иван\nТелефон: +79991234567\nЗадача: Нужно обработать сваи');
  assert(!('parse_mode' in message), 'User text must remain plain text');
  const blocked = await post(lead, { Origin: 'https://foreign.invalid' });
  assert.equal(blocked.status, 403);
  assert.equal(deliveries.length, 1, 'Cross-origin submissions must not reach Telegram');
  const invalid = await post({ ...lead, phone: '123' });
  assert.equal(invalid.status, 400);
  assert.equal(typeof (await invalid.json()).fieldErrors.phone, 'string');
  const tooLarge = await post({ ...lead, description: 'x'.repeat(9000) });
  assert.equal(tooLarge.status, 413);
  const invalidJson = await post('{');
  assert.equal(invalidJson.status, 400);
  const wrongType = await post(lead, { 'Content-Type': 'text/plain' });
  assert.equal(wrongType.status, 415);
  const unsupported = await fetch(url, { method: 'DELETE' });
  assert.equal(unsupported.status, 405);
});

for (const [field, values] of Object.entries({
  name: ['12345', 'Иван1', 'Иван\nПетров', '<script>', 'А'.repeat(81)],
  phone: ['+1 212 555 12 34', '+7 000 123 45 67', '+7 999 999 99 99', '+7 123 456 78 901', '9991234567'],
  description: ['x'.repeat(1501), { task: 'Недопустимый объект вместо текста' }],
})) {
  for (const value of values) {
    await check({ env, fetch: async () => { throw new Error('Invalid requests must not be delivered'); } }, async ({ post }) => {
      const response = await post({ ...lead, [field]: value });
      assert.equal(response.status, 400);
      const error = await response.json();
      assert.equal(error.code, 'INVALID_INPUT');
      assert.equal(typeof error.fieldErrors[field], 'string', `Нужна ошибка поля ${field}`);
    });
  }
}

await check({ env, fetch: deliver }, async ({ post }) => {
  const response = await post({ ...lead, name: 'Jose\u0301' });
  assert.equal(response.status, 200, 'Имена с латинскими диакритическими знаками допустимы');
  assert(JSON.parse(deliveries.at(-1).options.body).text.includes('Имя: José'), 'Имя нормализуется одинаково на клиенте и сервере');
});

await check({ env: {}, saveRequest: async () => { throw new Error('private storage failure'); } }, async ({ url, post }) => {
  const response = await post(lead, { Origin: new URL(url).origin });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, code: 'STORAGE_FAILED' });
});

await check({ env, saveRequest: async () => { assert.fail('Failed Telegram deliveries must not be reported as locally saved'); }, fetch: async () => { throw new Error('test-secret must not leak'); } }, async ({ post }) => {
  const response = await post();
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { ok: false, code: 'DELIVERY_FAILED' });
});

const localProject = await mkdtemp(join(tmpdir(), 'pile-local-request-check-'));
try {
  await mkdir(join(localProject, 'scripts'));
  await copyFile(new URL('./request.mjs', import.meta.url), join(localProject, 'scripts/request.mjs'));
  const { createRequestHandler: copiedHandler } = await import(pathToFileURL(join(localProject, 'scripts/request.mjs')).href);
  await check({ env: {}, now: () => 1000 }, async ({ url, post }) => {
    const origin = { Origin: new URL(url).origin };
    assert.equal((await post({ ...lead, name: '  Анна  Мария ', phone: '8 (999) 123-45-67' }, origin)).status, 200);
    assert.equal((await post({ name: 'O’Neil', phone: '+79991234567' }, origin)).status, 200);
    const lines = (await readFile(join(localProject, '.local/requests.ndjson'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(lines, [
      { name: 'Анна Мария', phone: '+79991234567', description: lead.description, receivedAt: '1970-01-01T00:00:01.000Z' },
      { name: 'O’Neil', phone: '+79991234567', description: '', receivedAt: '1970-01-01T00:00:01.000Z' },
    ]);
    assert.equal((await stat(join(localProject, '.local'))).mode & 0o777, 0o700);
    assert.equal((await stat(join(localProject, '.local/requests.ndjson'))).mode & 0o777, 0o600);
  }, copiedHandler);
} finally {
  await rm(localProject, { recursive: true, force: true });
}

await check({ env, fetch: async () => ({ ok: true, json: async () => ({ ok: false }) }) }, async ({ post }) => {
  assert.equal((await post()).status, 502, 'Telegram API rejection must not report success');
});

let time = 0;
await check({ env, fetch: deliver, now: () => time }, async ({ post }) => {
  for (let index = 0; index < 5; index++) assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 429);
  time += 600001;
  assert.equal((await post()).status, 200, 'Rate limit must expire');
});

console.log('Проверено: локальное сохранение в закрытый файл, строгая валидация полей, Telegram через заглушку, размер, origin, ошибки хранения/доставки и лимит запросов. Реальные сообщения не отправлялись.');
