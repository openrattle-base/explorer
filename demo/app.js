// The live demo's API. Visitors look through one folder of sample files, and can change nothing.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { startCore, readRows } from './core.js';

const CORES = 4, ROWS = 200, FRESH_MS = 1500;

export function createApp({ corePath, root, about, now = Date.now }) {
  root = realpathSync(root);
  const cores = new Map(); // What it has read -> a core that is ready with it.
  const visitors = new Map();
  let served = 0, calls = 0, waiting = 0;

  function allow(ip, cost) {
    const at = now(), it = visitors.get(ip) ?? { left: 80, at };
    it.left = Math.min(80, it.left + (at - it.at) / 1000 * 20);
    it.at = at;
    visitors.set(ip, it);
    if (visitors.size > 5000) for (const [key, value] of visitors) if (at - value.at > 60000) visitors.delete(key);
    if (it.left < cost) return false;
    it.left -= cost;
    return true;
  }

  // Only real folders below the root, whatever the text says.
  function folderOf(text) {
    const parts = text.split('/').filter(Boolean);
    if (text.length > 1000 || text.includes('\0') || parts.some((p) => p === '..' || p === '.')) return null;
    try {
      const full = realpathSync(join(root, ...parts));
      if (full !== root && !full.startsWith(root + sep)) return null;
      return statSync(full).isDirectory() ? { full, path: parts.join('/') } : null;
    } catch { return null; }
  }

  async function read(it, folder, query) {
    const { data, ms } = query ? await it.core.call('l', folder.full, '\0', query) : await it.core.call('L', folder.full);
    Object.assign(it, { count: data.readUInt32LE(0), folders: data.readUInt32LE(4), bytes: Number(data.readBigUInt64LE(8)), readMs: ms, readAt: now(), readId: ++calls, view: '' });
  }

  async function answer(folder, q) {
    const key = `${folder.path}\0${q.search}`;
    let it = cores.get(key);
    if (it?.core.dead) { cores.delete(key); it = null; }
    if (!it) {
      it = { core: startCore(corePath), turn: Promise.resolve() };
      while (cores.size >= CORES) {
        const [oldest, value] = cores.entries().next().value;
        cores.delete(oldest);
        value.turn.finally(() => value.core.stop());
      }
    }
    cores.delete(key);
    cores.set(key, it); // The last one in the map was used most recently.
    const mine = it.turn.then(async () => {
      if (!it.readAt || q.fresh && now() - it.readAt > FRESH_MS) await read(it, folder, q.search);
      const view = JSON.stringify([q.column, q.descending, q.filter]);
      if (it.view !== view) {
        const { data, ms } = await it.core.call('V', [q.column, q.descending], q.filter);
        Object.assign(it, { view, shown: data.readUInt32LE(0), viewMs: ms, viewId: ++calls });
      }
      const range = Buffer.alloc(8);
      range.writeUInt32LE(q.start, 0);
      range.writeUInt32LE(ROWS, 4);
      const { data } = await it.core.call('R', range);
      return { path: folder.path, count: it.count, folders: it.folders, bytes: it.bytes, shown: it.shown, start: q.start, rows: readRows(data), readMs: it.readMs, viewMs: it.viewMs, readAt: it.readId, viewAt: it.viewId };
    });
    it.turn = mine.catch(() => {});
    return mine;
  }

  // What the running cores hold in memory, from the kernel's own count.
  function memory() {
    let kb = 0;
    for (const it of cores.values()) try { kb += Number(readFileSync(`/proc/${it.core.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]); } catch { /* It just stopped. */ }
    return kb / 1024;
  }

  function send(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  }

  const app = async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method !== 'GET') return send(res, 405, { error: 'only GET' });
    if (url.pathname === '/api/explorer/about') return send(res, 200, { ...about, served, cores: cores.size, memory: memory() });
    if (url.pathname !== '/api/explorer/list') return send(res, 404, { error: 'not found' });
    const get = (name) => url.searchParams.get(name) ?? '';
    // A search or a fresh reading is more work than a page of rows.
    if (!allow(req.headers['x-real-ip'] ?? req.socket.remoteAddress, get('search') || get('fresh') === '1' ? 5 : 1)) return send(res, 429, { error: 'Too many requests. Wait a moment.' });
    const start = Number(get('start') || 0), column = Number(get('column') || 0);
    const folder = folderOf(get('path'));
    if (!folder) return send(res, 404, { error: 'There is no such folder.' });
    if (![0, 1, 2, 3].includes(column) || !Number.isInteger(start) || start < 0 || start > 1e9 || get('filter').length > 100 || get('search').length > 100 || get('search').includes('\0'))
      return send(res, 400, { error: 'bad request' });
    if (waiting >= 30) return send(res, 503, { error: 'The demo is busy. Try again in a moment.' });
    waiting++;
    try {
      const body = await answer(folder, { column, descending: get('descending') === '1' ? 1 : 0, filter: get('filter'), search: get('search'), start, fresh: get('fresh') === '1' });
      served++;
      send(res, 200, body);
    } catch (error) { send(res, error.refused ? 400 : 500, { error: error.message }); } finally { waiting--; }
  };
  app.stop = () => { for (const it of cores.values()) it.core.stop(); };
  return app;
}
