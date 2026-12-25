// Runs the terminal's shell and Anthropic's examples on Linux and translated for the browser. Everything they
// print has to be the same. Elsewhere than on Linux only the translations run.
//
//   node test/programs.mjs [seconds] [shell]
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { deflateSync, inflateSync } from 'node:zlib';
import { translate } from '../browser/translate.js';
import { open } from '../browser/engine.js';
import { scene } from '../desktop/scenes.js';

const [, , seconds = '20', shellPath = 'programs/shell'] = process.argv, isLinux = process.platform === 'linux';
let seed = Number(process.env.SEED ?? Date.now() % 1e9), compared = 0;
console.log('seed', seed);
const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed >>> 4) / 2 ** 28 * n); };
const pick = (list) => list[random(list.length)];

const loaded = new Map();
function run(path, args, input) {
  if (!loaded.has(path)) { const about = translate(new Uint8Array(readFileSync(path))); loaded.set(path, { about, module: new WebAssembly.Module(about.wasm) }); }
  const { about, module } = loaded.get(path), out = [];
  let at = 0;
  const it = open(module, about, { args: [path, ...args], write: (stream, b) => { if (stream === 1) out.push(b); }, read(most) { const part = input.subarray(at, at + Math.min(most, 65536)); at += part.length; return part; } });
  while (it.run()) {
    if (it.rest === Infinity) throw new Error(`${path} waits for something`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, it.rest); // It sleeps.
  }
  const mine = Buffer.concat(out);
  if (isLinux) {
    const real = spawnSync(path, args, { input, maxBuffer: 1 << 29 });
    if (real.error) throw real.error;
    if (real.status !== it.status) throw new Error(`${path}: Linux ended with ${real.status ?? real.signal}, and the translation with ${it.status}`);
    if (!mine.equals(real.stdout)) { let i = 0; while (mine[i] === real.stdout[i]) i++; throw new Error(`${path} ${args}: different output at ${i}\nLinux: ${real.stdout.subarray(i - 200 < 0 ? 0 : i - 200, i + 100)}\ntranslation: ${mine.subarray(i - 200 < 0 ? 0 : i - 200, i + 100)}\ninput: ${Buffer.from(input).subarray(0, 3000)}`); }
    compared++;
  }
  return { out: mine, status: it.status };
}
const check = (ok, what) => { if (!ok) throw new Error(what); };

/* zlib, also against the zlib in Node. */
const texts = [Buffer.alloc(0), Buffer.from('a'), Buffer.alloc(100_000, 'ab'), readFileSync('README.md'), readFileSync('programs/desk_core'), Buffer.from(Array.from({ length: 70_000 }, () => random(256)))];
const until = (share) => Date.now() + Number(seconds) * 1000 * share;
let count = 0;
const zlib = (data, level) => {
  const packed = run('programs/compress', [String(level)], data).out;
  check(inflateSync(packed).equals(data), 'Node reads something else in the compressed data');
  check(run('programs/decompress', [], packed).out.equals(data), 'the data came back changed');
  check(run('programs/decompress', [], deflateSync(data, { level: Math.min(level, 9) })).out.equals(data), "it can't read what Node compressed");
  // Damaged data gets the same answer on both sides.
  const bad = Buffer.from(packed);
  if (bad.length) bad[random(bad.length)] ^= 1 << random(8);
  run('programs/decompress', [], bad);
  count++;
};
for (const data of texts) for (const level of [0, 1, 6, 10]) zlib(data, level);
for (const end = until(0.25); Date.now() < end;) { const from = pick(texts), a = random(from.length + 1); zlib(from.subarray(a, a + random(5000)), random(11)); }
console.log(`zlib: ${count} texts, compressed and back`);

/* The ray tracer, with the camera and the sun anywhere. */
count = 0;
const kept = ['stairs', 'town'].map((n) => new Uint8Array(readFileSync(`programs/scenes/${n}.scene`))), near = (n, by) => n + random(2 * by + 1) - by;
for (const it of kept) run('programs/ray', [], scene(it, { width: 160, height: 90 }));
for (const end = until(0.35); Date.now() < end; count++) {
  const width = 16 + random(60), height = 9 + random(30);
  const point = (p, by) => p.map((n) => near(n, by));
  run('programs/ray', [], scene(pick(kept), { width, height, camera: { eye: point([0, 3000, 19000], 3000), corner: point([-6000, 7000, -20000], 3000), right: point([16000, 0, 1000], 3000), down: point([0, -9400, 0], 900) }, sun: { center: point([-28000, 14000, 6000], 4000), color: [random(256), random(256), random(256)] } }));
}
console.log(`ray tracer: ${count + 2} pictures`);

run('programs/mandelbrot', ['12'], Buffer.alloc(0));

/* The shell, with lines that make sense and some that don't. */
count = 0;
const NAMES = ['a.txt', 'b', 'notes/x.txt', 'notes', '/home/a.txt', '../home/b', 'c d', '~', '/', '..', 'missing', '*.txt', 'notes/*', '/programs'];
const name = () => { const n = pick(NAMES); return n.includes(' ') ? pick([`"${n}"`, `'${n}'`, n]) : n; };
const word = () => pick(['snake', 'hello', '"two words"', '12', '-7', "it's", '$x', '\u015feker', '\\*', '9999999999999999999', '', '--', '-n', '|', '#']);
const commands = [() => `echo ${word()} ${word()} ${word()}`, () => `seq ${random(40)}`, () => `seq ${random(9)} ${random(300)}`, () => `ls ${pick(['', '-l', name(), `-l ${name()}`])}`, () => `cat ${name()} ${pick(['', name()])}`, () => `calc ${random(1e6)} ${pick(['+', '-', '*', '/', '^', '%'])} ${random(60)}`, () => `factor ${random(1e9)}`,
  () => `mkdir ${name()}`, () => `touch ${name()}`, () => `cp ${name()} ${name()}`, () => `mv ${name()} ${name()}`, () => `rm ${pick(['', '-r '])}${name()}`, () => `cd ${name()}`, () => 'pwd', () => `tree ${pick(['', name()])}`, () => `find ${pick(['', 'a', 'txt'])}`, () => `grep ${pick(['', '-i ', '-v ', '-n ', '-in '])}${word()} ${name()}`,
  () => `sha256 ${name()}`, () => `wc ${name()}`, () => `head -n ${random(9)} ${name()}`, () => `tail -${random(9)} ${name()}`, () => `hex ${name()}`, () => 'history', () => 'help', word, () => `./${name()}`];
const filters = ['sort', 'sort -n', 'sort -r', 'uniq', 'uniq -c', 'rev', 'wc', 'hex', 'sha256', 'head -n 3', 'tail -2', 'grep 1', 'grep -v 2', 'cat'];
const line = () => pick(commands)() + (random(3) ? '' : ` | ${pick(filters)}`) + (random(4) ? '' : ` | ${pick(filters)}`) + (random(3) ? '' : ` ${pick(['>', '>>', '<'])} ${name()}`) + (random(6) ? '' : `${pick([' ; ', ' && ', ' || '])}${pick(commands)()}`);
let lines = 0;
for (const end = until(0.4); Date.now() < end; count++) {
  const list = ['seq 30 > a.txt', 'echo hello snake > b', 'mkdir notes', 'echo x > notes/x.txt', ...Array.from({ length: 60 }, line)];
  lines += list.length;
  run(shellPath, [], Buffer.from(list.join('\n') + '\n'));
}
console.log(`shell: ${lines} lines in ${count} sessions`);
console.log(isLinux ? `${compared} runs were the same on Linux and translated.` : 'There was no Linux to compare with.');
