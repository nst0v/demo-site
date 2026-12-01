import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const server = spawn(process.execPath, ['scripts/serve.mjs'], {
  cwd: root,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SITE_URL: '', TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

function get(path, encoding, method = 'GET') {
  return new Promise((resolve, reject) => {
    const connection = request({ hostname: '127.0.0.1', port, path, method, headers: encoding ? { 'Accept-Encoding': encoding } : {} }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    connection.on('error', reject);
    connection.end();
  });
}

try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Сервер проверки не запустился')), 10000);
    server.stdout.on('data', (chunk) => { if (chunk.toString().includes('Сайт доступен')) { clearTimeout(timeout); resolve(); } });
    server.once('error', (error) => { clearTimeout(timeout); reject(error); });
    server.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Сервер завершился: ${code}`)); });
  });
  for (const path of ['/', '/assets/site.css', '/assets/site.js', '/assets/logo/favicon.svg', '/robots.txt', '/sitemap.xml']) {
    const plain = await get(path);
    const compressed = await get(path, 'br, gzip');
    assert.equal(plain.status, 200);
    assert.equal(compressed.status, 200);
    assert.equal(compressed.headers['content-encoding'], 'gzip');
    assert.equal(compressed.headers.vary, 'Accept-Encoding');
    assert.equal(compressed.headers['content-length'], undefined);
    assert.deepEqual(gunzipSync(compressed.body), plain.body, `Сжатие изменило ${path}`);
    const head = await get(path, 'gzip', 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-encoding'], 'gzip');
    assert.equal(head.headers['content-length'], undefined);
    assert.equal(head.body.length, 0);
  }
  assert.equal((await get('/', 'gzip;q=0, *;q=1')).headers['content-encoding'], undefined);
  assert.equal((await get('/', '*')).headers['content-encoding'], 'gzip');
  assert.equal((await get('/assets/images/avito-mark.webp', 'gzip')).headers['content-encoding'], undefined);
  const api = await get('/api/request', 'gzip');
  assert.equal(api.status, 200);
  assert.equal(api.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(api.body), { configured: false });
  assert.equal((await get('/..%2F.env', 'gzip')).status, 400);
  console.log('Проверено: gzip без изменения HTML/CSS/JS/SVG/XML/TXT, HEAD, negotiation, изображения и API, защита путей. Реальные заявки не отправлялись.');
} finally {
  if (server.exitCode === null) {
    server.kill('SIGTERM');
    await once(server, 'exit');
  }
}
