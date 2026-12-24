// CORE=./dist/core node --test demo/app.test.js
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from './app.js';

const base = mkdtempSync(join(tmpdir(), 'rx-')), root = join(base, 'files');
mkdirSync(join(root, 'many'), { recursive: true });
mkdirSync(join(root, 'a/b/c'), { recursive: true });
mkdirSync(join(base, 'secret'));
writeFileSync(join(base, 'secret/key.txt'), 'x');
symlinkSync(join(base, 'secret'), join(root, 'link'));
for (let i = 1; i <= 500; i++) writeFileSync(join(root, 'many', `file ${i}.txt`), 'x'.repeat(i));
writeFileSync(join(root, 'a/b/c/Needle.md'), 'x');

const app = createApp({ corePath: process.env.CORE, root, about: { size: '1' } });
const server = createServer(app);
await new Promise((done) => server.listen(0, '127.0.0.1', done));
let ip = 0;
const get = async (query, who = `t${ip++}`) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/explorer/list?${new URLSearchParams(query)}`, { headers: { 'x-real-ip': who } });
  return { status: res.status, ...(await res.json()) };
};
test.after(() => { app.stop(); server.close(); server.closeAllConnections(); });

test('lists, sorts, filters and searches', async () => {
  const all = await get({ path: 'many' });
  assert.equal(all.count, 500);
  assert.deepEqual(all.rows.slice(0, 11).map((r) => r[0]).at(-1), 'file 11.txt');
  assert.equal(all.rows.length, 200);
  assert.ok(Math.abs(all.rows[0][3] - Date.now()) < 60000);
  assert.equal((await get({ path: 'many', start: 400 })).rows.length, 100);
  assert.equal((await get({ path: 'many', column: 1, descending: 1 })).rows[0][2], 500);
  assert.equal((await get({ path: 'many', filter: 'FILE 49' })).shown, 11);
  assert.deepEqual((await get({ path: '', search: 'needle' })).rows.map((r) => r[0]), ['a/b/c/Needle.md']);
});

test('says what runs', async () => {
  const it = await (await fetch(`http://127.0.0.1:${server.address().port}/api/explorer/about`)).json();
  assert.ok(it.cores >= 1 && it.memory > 0.1 && it.served > 0);
});

test('stays inside its folder', async () => {
  for (const path of ['..', '../secret', 'a/../../secret', '/etc', 'link', 'many\0', 'nope', 'many/file 1.txt', 'C:\\']) assert.equal((await get({ path })).status, 404, path);
  assert.deepEqual((await get({ path: '', search: 'key' })).rows, []);
  for (const bad of [{ column: 9 }, { start: -1 }, { start: 1.5 }, { filter: 'x'.repeat(101) }, { search: 'a\0b' }]) assert.equal((await get({ path: '', ...bad })).status, 400);
});

test('serves many visitors at once, each their own view', async () => {
  const wanted = Array.from({ length: 60 }, (_, i) => ({ path: ['many', 'a', 'a/b', 'a/b/c', '', 'a'][i % 6], filter: i % 6 ? '' : `file ${1 + i / 6}`, column: i % 4 }));
  const got = await Promise.all(wanted.map((q) => get(q)));
  got.forEach((it, i) => { if (it.status === 503) return; assert.equal(it.status, 200, it.error); assert.equal(it.path, wanted[i].path); if (wanted[i].filter) assert.ok(it.rows.every((r) => r[0].startsWith(wanted[i].filter))); });
});

test('slows down one visitor who asks too much', async () => {
  const all = await Promise.all(Array.from({ length: 150 }, () => get({ path: 'a' }, 'greedy')));
  assert.equal(all.filter((r) => r.status === 429).length >= 60, true);
  assert.ok(all.some((r) => r.status === 503) && all.filter((r) => r.status === 200).length >= 30);
  assert.equal((await get({ path: 'a' }, 'other')).status, 200);
});
