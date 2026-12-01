import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { pipeline } from 'node:stream';
import { createGzip } from 'node:zlib';
import { createRequestHandler } from './request.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
try {
  const localEnv = parseEnv(await readFile(join(projectRoot, '.env'), 'utf8'));
  for (const [key, value] of Object.entries(localEnv)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const build = spawnSync(process.execPath, [join(projectRoot, 'scripts/build.mjs')], {
  cwd: projectRoot,
  stdio: 'inherit',
});

if (build.error || build.status !== 0) {
  console.error('Не удалось собрать сайт. Исправьте ошибку сборки и повторите запуск.');
  process.exit(build.status || 1);
}

const publicRoot = await realpath(join(projectRoot, 'dist'));
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4173);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT должен быть целым числом от 1 до 65535.');
  process.exit(1);
}

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

function sendText(request, response, status, message) {
  const body = `${message}\n`;
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

function staysInside(filePath) {
  const remainder = relative(publicRoot, filePath);
  return remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder);
}

function acceptsGzip(header = '') {
  const encodings = header.toLowerCase().split(',').map((entry) => entry.split(';').map((part) => part.trim()));
  const encoding = encodings.find(([name]) => name === 'gzip') || encodings.find(([name]) => name === '*');
  const quality = encoding?.slice(1).find((part) => part.startsWith('q='));
  return Boolean(encoding) && (!quality || Number(quality.slice(2)) > 0);
}

const handleRequest = createRequestHandler();
const server = createServer(async (request, response) => {
  if ((request.url || '').split('?')[0] === '/api/request') {
    await handleRequest(request, response);
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    sendText(request, response, 405, 'Поддерживаются только запросы GET и HEAD.');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent((request.url || '/').split('?')[0]);
  } catch {
    sendText(request, response, 400, 'Некорректный адрес страницы.');
    return;
  }

  if (!pathname.startsWith('/') || pathname.includes('\\') || pathname.includes('\0') || pathname.split('/').includes('..')) {
    sendText(request, response, 400, 'Некорректный адрес страницы.');
    return;
  }

  try {
    let filePath = resolve(publicRoot, `.${pathname}`);
    if (!staysInside(filePath)) {
      sendText(request, response, 404, 'Страница не найдена. Вернитесь на главную: /');
      return;
    }

    let info = await stat(filePath);
    if (info.isDirectory()) {
      filePath = join(filePath, 'index.html');
    }
    filePath = await realpath(filePath);
    if (!staysInside(filePath)) {
      sendText(request, response, 404, 'Страница не найдена. Вернитесь на главную: /');
      return;
    }
    info = await stat(filePath);
    if (!info.isFile()) {
      sendText(request, response, 404, 'Страница не найдена. Вернитесь на главную: /');
      return;
    }

    const extension = extname(filePath).toLowerCase();
    const compressible = ['.html', '.css', '.js', '.mjs', '.json', '.svg', '.xml', '.txt'].includes(extension);
    const gzip = compressible && acceptsGzip(request.headers['accept-encoding']);
    response.writeHead(200, {
      'Content-Type': mimeTypes[extension] || 'application/octet-stream',
      ...(compressible ? { Vary: 'Accept-Encoding' } : {}),
      ...(gzip ? { 'Content-Encoding': 'gzip' } : { 'Content-Length': info.size }),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    const streams = gzip ? [createReadStream(filePath), createGzip(), response] : [createReadStream(filePath), response];
    pipeline(...streams, (error) => { if (error) response.destroy(); });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      sendText(request, response, 404, 'Страница не найдена. Вернитесь на главную: /');
      return;
    }
    console.error('Ошибка чтения файла:', error.message);
    sendText(request, response, 500, 'Не удалось прочитать страницу. Повторите запрос.');
  }
});

server.on('error', error => {
  console.error(`Не удалось запустить сервер: ${error.message}`);
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`Сайт доступен по адресу http://${host}:${port}`);
  console.log('После изменения контента или исходников перезапустите сервер для пересборки.');
});
