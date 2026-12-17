import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('./dist/', import.meta.url));
const installer = fileURLToPath(new URL('../../release/ShotCheck-0.1.2-arm64.dmg', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
createServer(async (request, response) => {
  try {
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    const isDownload = pathname === '/download/ShotCheck-0.1.2-arm64.dmg';
    const target = isDownload ? installer : path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!isDownload && !target.startsWith(root)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    const file = await stat(target);
    if (!file.isFile()) throw new Error('Not a file');
    response.writeHead(200, {
      'Content-Type': isDownload ? 'application/x-apple-diskimage' : types[path.extname(target)] ?? 'application/octet-stream',
      'Content-Length': file.size,
      'X-Content-Type-Options': 'nosniff',
      ...(isDownload ? { 'Content-Disposition': 'attachment; filename="ShotCheck-0.1.2-arm64.dmg"' } : {}),
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(target).on('error', () => response.destroy()).pipe(response);
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain' }).end('File not found. Build the desktop installer with npm run dist if you are downloading ShotCheck.');
  }
}).listen(4174, '127.0.0.1', () => console.log('ShotCheck website: http://127.0.0.1:4174'));
