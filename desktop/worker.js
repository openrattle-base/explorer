// Runs the file core, one copy for each window, and gives it the folders it asks for.
import { start, records, readRows } from '../browser/engine.js';
import { samples } from './samples.js';

const MOST = 200_000, encoder = new TextEncoder();
const roots = new Map(), sessions = new Map();
let module, about, calls = 0;

const clean = (name) => name.replaceAll('\\', '\u29f5');
const report = (text) => postMessage({ progress: text });

/* A folder that the visitor chose, through the browser's directory handle. */
function chosen(handle) {
  const handles = new Map([['', handle]]), folders = new Map(), files = new Map();
  let total = 0;
  async function list(path) {
    if (folders.has(path)) return;
    const from = handles.get(path), entries = [], batch = [];
    if (!from) return;
    const flush = async () => { for (const it of await Promise.all(batch.splice(0))) if (it) entries.push(it); };
    for await (const it of from.values()) {
      if (++total > MOST) break;
      const name = clean(it.name), full = path ? `${path}/${name}` : name;
      if (it.kind === 'directory') { handles.set(full, it); entries.push([name, 1, 0, 0]); } else {
        files.set(full, it);
        batch.push(it.getFile().then((f) => [name, 0, f.size, f.lastModified], () => null));
        if (batch.length === 128) { await flush(); report(`Reading names: ${total.toLocaleString('en-US')} so far`); }
      }
    }
    await flush();
    folders.set(path, entries);
  }
  return {
    folders,
    list,
    // Everything below a folder, before a search.
    async all(path) {
      const waiting = [path];
      while (waiting.length && total < MOST) {
        const at = waiting.pop();
        await list(at).catch(() => folders.set(at, []));
        for (const [name, isFolder] of folders.get(at) ?? []) if (isFolder) waiting.push(at ? `${at}/${name}` : name);
      }
    },
    fresh(path) { total -= folders.get(path)?.length ?? 0; folders.delete(path); },
    file: (path) => files.get(path)?.getFile(),
  };
}

/* The same from a list of files, for browsers without directory handles. */
function listed(list) {
  const folders = new Map([['', []]]), files = new Map();
  const folder = (path) => {
    if (!folders.has(path)) { const at = path.lastIndexOf('/'); folder(path.slice(0, Math.max(at, 0))).push([path.slice(at + 1), 1, 0, 0]); folders.set(path, []); }
    return folders.get(path);
  };
  for (const f of list) {
    const parts = (f.webkitRelativePath || `files/${f.name}`).split('/').slice(1).map(clean), path = parts.join('/');
    files.set(path, f);
    folder(parts.slice(0, -1).join('/')).push([parts.at(-1), 0, f.size, f.lastModified]);
  }
  return fixed(folders, files);
}
const fixed = (folders, files = new Map()) => ({ folders, list: async () => {}, all: async () => {}, fresh() {}, file: async (path) => files.get(path) });

// What the core's system calls get.
const blocks = new WeakMap();
function folderFor(path) {
  const at = path.indexOf(':\\'), root = roots.get(path.slice(0, at)), entries = root?.folders.get(path.slice(at + 2).replace(/\\$/, '').replaceAll('\\', '/'));
  if (!entries) return null;
  if (!blocks.has(entries)) blocks.set(entries, records(entries));
  return blocks.get(entries);
}

function ask(core, request) {
  const from = performance.now(), answer = core.call(request), ms = performance.now() - from;
  if (answer[0]) throw new Error(new TextDecoder().decode(answer.subarray(1)));
  return { answer, view: new DataView(answer.buffer, answer.byteOffset + 1), ms };
}
const text = (kind, value) => encoder.encode(kind + value);

async function list({ session, root, path, search, filter, column, descending, start: first, count, fresh }) {
  const place = roots.get(root);
  if (!place) throw new Error('That folder is no longer open.');
  if (fresh && !search) place.fresh(path);
  search ? await place.all(path) : await place.list(path);
  let it = sessions.get(session);
  if (!it) sessions.set(session, it = { core: start(module, about, folderFor) });
  const key = JSON.stringify([root, path, search]), full = `${root}:\\${path.replaceAll('/', '\\')}`;
  try {
    if (it.key !== key || fresh) {
      it.key = it.shows = '';
      // The records are made first, so that the time is the core's own.
      folderFor(full);
      const { view, ms } = ask(it.core, search ? text('w', `${full}\0${search}`) : text('W', full));
      Object.assign(it, { key, count: view.getUint32(0, true), bytes: Number(view.getBigUint64(8, true)), readMs: ms, readAt: ++calls });
    }
    const shows = JSON.stringify([column, descending, filter]);
    if (it.shows !== shows) {
      const body = encoder.encode(filter), request = new Uint8Array(3 + body.length);
      request.set([86, column, descending]);
      request.set(body, 3);
      const { view, ms } = ask(it.core, request);
      Object.assign(it, { shows, shown: view.getUint32(0, true), viewMs: ms, viewAt: ++calls });
    }
  } catch (error) { if (!/directory|os error/.test(error.message)) sessions.delete(session); throw error; }
  const range = new Uint8Array(9), view = new DataView(range.buffer);
  range[0] = 82;
  view.setUint32(1, first, true);
  view.setUint32(5, count, true);
  const rows = readRows(ask(it.core, range).answer).map((r) => [r.name.replaceAll('\\', '/'), r.isFolder ? 1 : 0, r.size, r.modified]);
  return { rows, count: it.count, bytes: it.bytes, shown: it.shown, readMs: it.readMs, viewMs: it.viewMs, readAt: it.readAt, viewAt: it.viewAt };
}

const TASKS = {
  begin(it) { ({ module, about } = it); roots.set('samples', fixed(samples())); },
  list,
  choose({ root, handle, files }) { roots.set(root, handle ? chosen(handle) : listed(files)); },
  file: ({ root, path }) => roots.get(root)?.file(path),
  end({ session }) { sessions.delete(session); },
  usage: () => ({ copies: sessions.size, bytes: [...sessions.values()].reduce((n, it) => n + it.core.memory, 0) }),
};

let turn = Promise.resolve();
onmessage = ({ data }) => {
  turn = turn.then(() => TASKS[data.task](data)).then((result) => postMessage({ id: data.id, result }), (error) => postMessage({ id: data.id, error: error.message }));
};
