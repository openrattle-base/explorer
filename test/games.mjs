// Plays the same input on Linux and translated, and compares every picture. Then it says how long a picture takes.
//
//   node test/games.mjs PROGRAM FRAMES [NAME=VALUE ...]
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { translate } from '../browser/translate.js';
import { open } from '../browser/engine.js';

const [, , program, count = '300', ...rest] = process.argv, frames = Number(count), env = Object.fromEntries(rest.map((it) => it.split('=')));

// Keys that are held for a while, and a mouse that moves now and then.
let seed = 7;
const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
let keys = 0;
const inputs = [...Array(frames)].map((_, i) => {
  if (i % 20 === 0) keys = [4, 4 | 1, 4 | 2, 4 | 16, 16 | 32, 32, 8, 1 | 32, 2 | 32][random(9)];
  const it = new Uint8Array(20), view = new DataView(it.buffer);
  it[0] = 16;
  it[3] = 2;
  if (i % 50 < 25) { view.setInt16(4, random(17) - 8, true); view.setInt16(6, random(5) - 2, true); }
  view.setBigUint64(8, BigInt(keys), true);
  return it;
});

function pictures() {
  let head = null, size = 0, hash = createHash('sha256'), left = 0, held = [];
  const list = [], times = [];
  return { list, times, get head() { return head; }, add(part) {
    if (!head) {
      held.push(...part);
      if (held.length < 10) return;
      if (String.fromCharCode(...held.slice(0, 4)) !== 'FANG') throw new Error('this is not a game');
      head = [held[6] | held[7] << 8, held[8] | held[9] << 8];
      left = size = head[0] * head[1] * 4;
      part = Uint8Array.from(held.slice(10));
    }
    while (part.length) {
      const now = part.subarray(0, left);
      hash.update(now);
      part = part.subarray(now.length);
      if (!(left -= now.length)) { list.push(hash.digest('hex')); times.push(performance.now()); hash = createHash('sha256'); left = size; }
    }
  } };
}

function here() {
  const from = performance.now(), about = translate(new Uint8Array(readFileSync(program))), translated = performance.now() - from;
  const module = new WebAssembly.Module(about.wasm), out = pictures();
  let next = 0, mine = [];
  const it = open(module, about, { args: ['game'], env, read: (most) => { if (most === 4 || !mine.length) mine = inputs[next++] ?? []; const part = Uint8Array.from(mine.slice(0, most)); mine = mine.slice(part.length); return part; }, write(stream, bytes) { if (stream === 1) out.add(bytes); else process.stderr.write(bytes); } });
  const start = performance.now();
  while (it.run()) ;
  const each = out.times.map((t, i) => t - (i ? out.times[i - 1] : start)), ready = each.shift(), sorted = [...each].sort((a, b) => a - b);
  return { ...out, list: out.list, size: out.head, status: it.status, translated, ready, wasm: about.wasm.length, packed: brotliCompressSync(about.wasm, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length, instructions: about.instructions, memory: it.memory, median: sorted[sorted.length >> 1], slow: sorted[Math.floor(sorted.length * 0.95)], slowest: sorted.at(-1) };
}
function linux() {
  return new Promise((resolve, reject) => {
    const it = spawn(program, [], { env, stdio: ['pipe', 'pipe', 'inherit'] }), out = pictures(), from = performance.now();
    it.stdout.on('data', (part) => { try { out.add(part); } catch (error) { reject(error); } });
    it.on('error', reject);
    it.on('close', (code, signal) => resolve({ list: out.list, status: code ?? signal, each: (performance.now() - from) / out.list.length }));
    it.stdin.on('error', () => {});
    it.stdin.end(Buffer.concat(inputs));
  });
}

const mine = here(), ms = (n) => `${n.toFixed(1)} ms`;
console.log(`${program} ${rest.join(' ')}: ${mine.size.join(' x ')}, ${mine.instructions} instructions, ${mine.wasm} bytes of WebAssembly (${mine.packed} packed), translated in ${ms(mine.translated)}`);
console.log(`first picture after ${ms(mine.ready)}; then ${ms(mine.median)} each (median), ${ms(mine.slow)} (95 %), ${ms(mine.slowest)} (slowest); ${(mine.memory / 1048576).toFixed(0)} MB`);
if (mine.list.length !== frames) { console.log(`only ${mine.list.length} of ${frames} pictures, status ${mine.status}`); process.exitCode = 1; }
if (process.platform === 'linux') {
  const real = await linux(), first = real.list.findIndex((it, i) => it !== mine.list[i]);
  console.log(`Linux: ${ms(real.each)} each`);
  if (first >= 0 || real.list.length !== mine.list.length || real.status !== mine.status) { console.log(`DIFFERENT: picture ${first}, ${real.list.length} and ${mine.list.length} pictures, status ${real.status} and ${mine.status}`); process.exitCode = 1; } else console.log(`all ${real.list.length} pictures are the same, ${new Set(real.list).size} different ones`);
}
