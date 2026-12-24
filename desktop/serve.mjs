// Serves the desktop on this computer:   node desktop/serve.mjs   then open http://localhost:8080/desktop/
import './build.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), port = Number(process.env.PORT ?? 8080);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.json': 'application/json', '.wasm': 'application/wasm' };
createServer(async (req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/') return res.writeHead(302, { location: '/desktop/' }).end();
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(root, path));
  const body = file.startsWith(root.endsWith(sep) ? root : root + sep) ? await readFile(file).catch(() => null) : null;
  body ? res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body) : res.writeHead(404).end('not found');
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/desktop/`));
