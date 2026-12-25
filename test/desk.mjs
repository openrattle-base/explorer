// Tests the desktop's logic. On Linux every request goes to the program itself and to its translation for
// the browser, and both have to give the same bytes. Elsewhere only the translation runs.
//
//   node test/desk.mjs dist/desk [seconds]
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { translate } from '../browser/translate.js';
import { start } from '../browser/engine.js';

const [, , path, seconds = '20'] = process.argv;
const t = translate(new Uint8Array(readFileSync(path))), web = start(new WebAssembly.Module(t.wasm), t);
let seed = Number(process.env.SEED ?? Date.now() % 1e9), compared = 0;
console.log('seed', seed);
const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed >>> 4) / 2 ** 28 * n); };
const pick = (list) => list[random(list.length)];
const check = (ok, ...what) => { if (!ok) throw new Error(what.map((w) => typeof w === 'string' ? w : JSON.stringify(w)).join(' ').slice(0, 900)); };

let child, got = Buffer.alloc(0), wake = () => {};
if (process.platform === 'linux') {
  child = spawn(path, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdout.on('data', (d) => { got = Buffer.concat([got, d]); wake(); });
  child.on('exit', () => { got = null; wake(); });
}
async function call(...parts) {
  const request = Buffer.concat(parts.map((p) => Buffer.from(p))), answer = Buffer.from(web.call(request));
  if (child) {
    const head = Buffer.alloc(4);
    head.writeUInt32LE(request.length);
    child.stdin.write(Buffer.concat([head, request]));
    while (got && (got.length < 4 || got.length < 4 + got.readUInt32LE(0))) await new Promise((r) => { wake = r; });
    check(got, 'the Linux program ended');
    const n = 4 + got.readUInt32LE(0), same = got.subarray(4, n);
    got = got.subarray(n);
    check(answer.equals(same), 'different answers to', request.toString('latin1').slice(0, 200));
    compared++;
  }
  return answer;
}
const i32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeInt32LE(v | 0, 4 * i)); return b; };

async function hashes() {
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, random(5000), 1 << 20]) {
    const bytes = randomBytes(n);
    await call('HS');
    for (let at = 0; at < n;) { const size = Math.min(n - at, 1 + random(pick([10, 200, 1 << 20]))); await call('HB', bytes.subarray(at, at + size)); at += size; }
    const it = await call('HE');
    check(it.subarray(1).toString('hex') === createHash('sha256').update(bytes).digest('hex'), 'wrong hash of', n, 'bytes');
  }
}

/* The same sums with BigInt. */
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a; };
const make = (a, b) => { if (b < 0n) { a = -a; b = -b; } const g = gcd(a, b) || 1n; return [a / g, b / g]; };
function sum(depth) {
  if (depth === 0 || random(4) === 0) {
    const digits = pick([1, 1, 2, 5, 30, 90]), whole = [...Array(digits)].map(() => random(10)).join('');
    if (random(3)) return [whole, make(BigInt(whole), 1n)];
    const part = [...Array(1 + random(6))].map(() => random(10)).join('');
    return [`${whole}.${part}`, make(BigInt(whole + part), 10n ** BigInt(part.length))];
  }
  const [x, [a, b]] = sum(depth - 1);
  if (random(8) === 0) { const n = random(7) - 2; if (a || n > 0) { const p = (k) => k ** BigInt(Math.abs(n)); return [`(${x})^${n}`, n < 0 ? make(p(b), p(a)) : make(p(a), p(b))]; } }
  if (random(10) === 0) return [`(${x})%`, make(a, b * 100n)];
  if (random(10) === 0) return [`-(${x})`, make(-a, b)];
  const [y, [c, d]] = sum(depth - 1), op = pick('+-*/');
  if (op === '/' && !c) return [`(${x})`, [a, b]];
  return [`(${x}) ${op} (${y})`, { '+': () => make(a * d + c * b, b * d), '-': () => make(a * d - c * b, b * d), '*': () => make(a * c, b * d), '/': () => make(a * d, b * c) }[op]()];
}
function shown([a, b]) {
  const m = a < 0n ? -a : a, sign = a < 0n ? '-' : '';
  let rest = m % b, digits = '';
  for (let i = 0; rest && i < 40; i++) { rest *= 10n; digits += rest / b; rest %= b; }
  return `${sign}${m / b}${digits ? '.' + digits : ''}\0${rest ? `${sign}${m}/${b}` : ''}`;
}
const calculate = async (text) => { const it = await call('C', text); return (it[0] ? '! ' : '') + it.subarray(1); };
async function sums() {
  const factorial = (n) => { let out = 1n; for (let i = 2n; i <= n; i++) out *= i; return out; };
  for (const [text, want] of [['1/3 + 1/6', '0.5\0'], ['0.1 + 0.2', '0.3\0'], ['2^3^2', '512\0'], ['-2^2', '-4\0'], ['2(3+4)', '14\0'], ['200 + 10%', '200.1\0'], ['5!', '120\0'], ['1,000 * 2', '2000\0'], ['2^-3', '0.125\0'],
    ['2^1000', `${2n ** 1000n}\0`], ['1000!', `${factorial(1000n)}\0`], ['0^0', '1\0'], ['1/0', '! Nothing can be divided by zero.'], ['1 +', "! The sum isn't finished."], ['', "! The sum isn't finished."], ['2x', '! Something here is not part of a sum.'],
    ['9^9^9', '! The result is too large.'], ['('.repeat(200) + '1', '! The sum has too many levels.']]) {
    const it = await calculate(text);
    check(it === want, text.slice(0, 80), 'gave', it, 'and not', want);
  }
  for (let n = 60; n--;) { const [text, value] = sum(1 + random(5)); if (text.length > 4096) continue; const it = await calculate(text); check(it === shown(value) || it === '! The result is too large.', text, 'gave', it, 'and not', shown(value)); }
  for (let n = 40; n--;) await calculate([...Array(random(30))].map(() => pick('0123456789+-*/^!%(). x')).join(''));
}

async function mines() {
  const w = 5 + random(30), h = 5 + random(20), count = 1 + random(Math.floor(w * h / 3)), at = (it, i) => it[17 + i];
  let it = await call('MN', i32(w, h, count, random(1 << 30))), won = 0;
  const around = (i) => [-1, 0, 1].flatMap((v) => [-1, 0, 1].map((u) => [i % w + u, Math.floor(i / w) + v])).filter(([x, y]) => x >= 0 && y >= 0 && x < w && y < h).map(([x, y]) => y * w + x).filter((k) => k !== i);
  it = await call('MO', i32(random(w * h)));
  check(it.readInt32LE(9) !== 2, 'the first square was a mine');
  const flags = Math.min(count, w * h - 9);
  for (let n = 400; n-- && it.readInt32LE(9) === 0;) {
    const i = random(w * h);
    it = await call(at(it, i) === 9 && random(4) === 0 ? 'MF' : 'MO', i32(i));
    for (let k = 0; k < w * h; k++) if (at(it, k) === 0) check(around(k).every((o) => at(it, o) !== 9), 'a square next to 0 is closed');
    if (it.readInt32LE(9) === 2) {
      const isMine = (o) => [10, 11, 12].includes(at(it, o));
      let found = 0;
      for (let k = 0; k < w * h; k++) { if (isMine(k)) found++; if (at(it, k) < 9) check(around(k).filter(isMine).length === at(it, k), 'a wrong number of mines'); }
      check(found === flags, 'found', found, 'mines and not', flags);
    }
  }
  check((await call('MO', i32(-1)))[0] === 1 && (await call('MF', i32(w * h)))[0] === 1, 'a square outside the field');
}

function layout(it) {
  check(it[0] === 0, 'refused', it.subarray(1).toString());
  const n = (i) => it.readInt32LE(1 + 4 * i), windows = [];
  for (let i = 0; i < n(6); i++) { const [id, app, mode, state, x, y, width, height] = [...Array(8)].map((_, k) => n(7 + 8 * i + k)); windows.push({ id, app, mode, state, x, y, width, height }); }
  return { wantsNew: n(0), snap: n(1), windows };
}
let kept = 0;
async function desktop() {
  let W = 1200, H = 700, now = layout(await call('WD', i32(W, H)));
  for (const it of now.windows) now = layout(await call('WC', i32(it.id)));
  now.windows = now.windows.filter(() => true);
  // One window through every step.
  const last = () => now.windows.at(-1), go = async (kind, ...n) => { now = layout(await call('W' + kind, i32(...n))); return now; };
  await go('O', 77, 0, 600, 400);
  const id = last().id;
  await go('P', id, 0, 400, 200); await go('X', 401, 201); check(last().x === now.windows.at(-1).x && last().mode === 0, 'moved too early');
  const x = last().x; await go('X', 450, 260); check(last().x === x + 50, 'not moved with the pointer', last());
  await go('X', 2, 350); check(now.snap === 2, 'no snap at the left'); await go('U'); check(last().mode === 2 && last().x === 0 && last().width === W / 2 && last().height === H, 'not on the left half', last());
  await go('P', id, 0, 300, 10); await go('X', 330, 60); check(last().mode === 0 && last().width === 600 && last().x === 30, 'did not get its size back', last()); await go('U');
  await go('P', id, 0, 300, 70); await go('X', W - 1, 3); await go('U'); check(last().mode === 5 && last().x === W / 2 && last().y === 0 && last().height === H / 2, 'not in the corner', last());
  await go('M', id); check(last().mode === 1 && last().width === W, 'not maximized'); await go('M', id); check(last().mode === 0, 'not restored');
  await go('T', 77); check(now.windows.at(-1).state === 1, 'not minimized'); await go('T', 77); check(last().state === 2, 'not back'); await go('T', 9); check(now.wantsNew === 1, 'no new window');
  // A new mode ends a drag, also one that hasn't moved yet.
  await go('S', id, 2); await go('P', id, 0, 300, 10); await go('S', id, 0); await go('X', 340, 60); await go('U'); check(last().height === 400, 'kept the size of the left half', last());
  // Anything at all, with what always has to be true.
  for (let n = 400; n--;) {
    const some = now.windows.length ? pick(now.windows).id : 1, X = random(W + 200) - 100, Y = random(H + 200) - 100, before = now.windows.length;
    const kind = pick('OFHCMSPXXXXXXUTD');
    if (kind === 'D') { W = 300 + random(2000); H = 240 + random(1200); await go('D', W, H); } else if (kind === 'O') {
      const it = await call('WO', i32(random(5), kept < 10 && random(6) === 0 ? kept++ >= 0 : 0, random(3000), random(2000)));
      if (it[0]) check(before === 64, 'refused a window'); else { now = layout(it); check(now.windows.length === before + 1, 'no window'); }
    } else await go(kind, ...{ F: [some], H: [some], C: [some], M: [some], S: [some, random(8)], P: [some, pick([0, 0, 1, 2, 4, 8, 5, 10]), X, Y], X: [X, Y], U: [], T: [random(5)] }[kind]);
    check(new Set(now.windows.map((w) => w.id)).size === now.windows.length, 'a window twice');
    const shown = now.windows.filter((w) => w.state !== 1);
    check(shown.every((w) => (w.state === 2) === (w === shown.at(-1))), 'the front window is not the top one');
    for (const w of now.windows) check(w.width >= (w.mode ? 1 : 280) && w.height >= (w.mode ? 1 : 200) && w.y >= 0 && w.y <= H - 38 && w.x <= W - (w.mode ? 1 : 80) && w.x + w.width >= (w.mode ? 1 : 80), 'out of reach', w, W, H);
  }
  // Numbers no pointer gives.
  for (let n = 60; n--;) layout(await call('W' + pick('DPXUFMSHT'), i32(...[...Array(4)].map(() => pick([0, 1, -1, 2 ** 31 - 1, -(2 ** 31), random(2 ** 28)])))));
  await go('U');
}

const until = Date.now() + Number(seconds) * 1000;
let rounds = 0;
try {
  await hashes();
  do { await sums(); await mines(); await desktop(); rounds++; } while (Date.now() < until);
  for (const bad of ['?', 'W', 'H', 'M', 'Wz', 'Hz', 'Mz']) check((await call(bad))[0] === 1, 'answered', bad);
} finally { child?.kill(); }
console.log(`${rounds} rounds passed${child ? `, and ${compared} answers were the same in both` : ', in the translation only'}`);
