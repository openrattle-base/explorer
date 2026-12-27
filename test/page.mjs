// Opens the desktop in a real browser, plays each game for a few seconds, and saves pictures:
//   node test/page.mjs BROWSER FOLDER [GAME ...]      (node desktop/serve.mjs has to be running)
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [, , browser, out, ...games] = process.argv, wait = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(out, { recursive: true });
const child = spawn(browser, ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'page-'))}`, '--window-size=1440,900', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let bad = 0;
try {
  let page;
  for (let i = 0; i < 100 && !page; i++) { await wait(300); page = (await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => [])).find((it) => it.type === 'page'); }
  const socket = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map();
  await new Promise((r) => { socket.onopen = r; });
  let last = 0;
  socket.onmessage = ({ data }) => {
    const it = JSON.parse(data);
    if (it.id) { waiting.get(it.id)(it); waiting.delete(it.id); }
    if (it.method === 'Runtime.exceptionThrown') { bad++; console.log('ERROR', it.params.exceptionDetails.exception?.description ?? it.params.exceptionDetails.text); }
    if (it.method === 'Log.entryAdded' && it.params.entry.level === 'error') console.log('LOG', it.params.entry.text, it.params.entry.url ?? '');
  };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++last, r); socket.send(JSON.stringify({ id: last, method, params })); });
  const run = async (expression) => { const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description); return result.result.value; };
  const picture = async (name) => writeFileSync(join(out, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  const key = (type, code, windowsVirtualKeyCode) => send('Input.dispatchKeyEvent', { type, code, key: code, windowsVirtualKeyCode });
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  await send('Page.navigate', { url: 'http://localhost:8080/desktop/' });
  for (let i = 0; i < 100 && await run(`document.getElementById('tray-ms')?.textContent`) !== 'ready' && !await run(`document.querySelectorAll('.win').length`); i++) await wait(200);
  await wait(1500);
  await picture('desktop');
  const NAMES = { world: 'Fang World', asteroids: 'Asteroids 3D', starlane: 'Starlane', skyhop: 'Skyhop', invaders: 'Invaders' };
  for (const id of games) {
    const name = NAMES[id], from = Date.now(), rate = `document.querySelector('.game .game-bar b')?.textContent`;
    await run(`[...document.querySelectorAll('#start-apps button')].find((b) => b.textContent === ${JSON.stringify(name)}).click()`);
    while (!await run(rate)) { if (Date.now() - from > 90000) throw new Error(`${name}: ${await run(`document.querySelector('.game-note')?.textContent`)}`); await wait(100); }
    const first = Date.now() - from, rates = [];
    await wait(1000); await picture(`${id}-1`);
    await key('rawKeyDown', 'Enter', 13); await wait(200); await key('keyUp', 'Enter', 13);
    for (let i = 0; i < 8; i++) {
      const code = ['ArrowUp', 'ArrowRight', 'Space', 'ArrowLeft'][i % 4];
      await key('rawKeyDown', code, 0); await wait(900); rates.push(await run(rate)); await key('keyUp', code, 0);
    }
    await picture(id);
    console.log(`${name}: first picture after ${(first / 1000).toFixed(1)} s; ${rates.slice(2).join(' | ')}`);
    await run(`document.querySelector('.game').closest('.win').querySelector('button[aria-label="Close"]').click()`);
    await wait(400);
  }
} catch (error) { bad++; console.log('ERROR', error.message); } finally { child.kill(); }
process.exit(bad ? 1 : 0);
