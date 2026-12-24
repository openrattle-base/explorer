// Sends the same requests to the Linux program and to its translation for the browser, and compares every
// byte of every answer. A folder is a file of records here, which the Linux program reads the same way.
//
//   node test/browser.mjs dist/core [seconds]
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decode } from '../browser/decode.js';
import { readElf, analyse } from '../browser/program.js';
import { translate } from '../browser/translate.js';
import { start, records } from '../browser/engine.js';

const [, , core, seconds = '40'] = process.argv, BLOCK = 65536;
const file = new Uint8Array(readFileSync(core));

/* Every instruction is as long as objdump says. */
const lengths = new Map();
for (const line of execFileSync('objdump', ['-d', '-w', '-M', 'intel', core], { maxBuffer: 1 << 28 }).toString().split('\n')) {
  const [at, bytes, text] = line.split('\t');
  if (text) lengths.set(parseInt(at, 16), bytes.trim().split(/\s+/).length);
}
let instructions = 0;
for (const f of analyse(readElf(file))) for (const b of f.blocks) for (const it of b.code) {
  instructions++;
  if (lengths.has(it.at) && lengths.get(it.at) !== it.next - it.at) throw new Error(`${it.at.toString(16)}: ${it.op} is ${it.next - it.at} bytes long`);
}
console.log(`${instructions} instructions read as objdump reads them`);

/* The same answers. */
const root = mkdtempSync(join(tmpdir(), 'records-')), path = join(root, 'records');
let seed = Number(process.env.SEED ?? Date.now() % 1e9);
console.log('seed', seed);
const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed >>> 4) / 2 ** 28 * n); };
const pick = (list) => list[random(list.length)];

const child = spawn(core, [], { stdio: ['pipe', 'pipe', 'inherit'] });
let got = Buffer.alloc(0), wake = () => {};
child.stdout.on('data', (d) => { got = Buffer.concat([got, d]); wake(); });
child.on('exit', () => { got = null; wake(); });
async function native(request) {
  const head = Buffer.alloc(4);
  head.writeUInt32LE(request.length);
  child.stdin.write(Buffer.concat([head, request]));
  while (got && (got.length < 4 || got.length < 4 + got.readUInt32LE(0))) await new Promise((r) => { wake = r; });
  if (!got) throw new Error('the Linux program ended');
  const n = 4 + got.readUInt32LE(0), answer = got.subarray(4, n);
  got = got.subarray(n);
  return answer;
}

let blocks = [];
const t = translate(file), module = new WebAssembly.Module(t.wasm);
const web = start(module, t, (p) => p === path ? blocks : null);
let compared = 0, bytes = 0, refused = 0;
async function same(request) {
  request = Buffer.from(request);
  const a = await native(request), b = Buffer.from(web.call(request));
  if (!a.equals(b)) {
    let i = 0;
    while (a[i] === b[i]) i++;
    throw new Error(`answers to ${request.subarray(0, 60).toString('latin1')} differ at ${i}: ${a.length} ${a.subarray(i, i + 40).toString('hex')} | ${b.length} ${b.subarray(i, i + 40).toString('hex')}`);
  }
  compared++; bytes += a.length; refused += a[0];
  return a;
}

const LETTERS = ['a', 'B', 'z', '9', '10', '007', ' ', '.', '_', '-', 'ı', 'İ', 'ş', 'ß', 'é', 'Ω', 'я', '文件', '😀', '\ud83d', '\udc00', '\u0130', 'ǅ', '~', '(1)'];
const name = () => { let s = ''; for (let n = 1 + random(pick([3, 8, 30, 200])); n--;) s += pick(LETTERS); return s + pick(['', '.txt', '.TXT', '.rs', '.jpg', '.']); };
const entries = (n) => [...Array(n)].map(() => [name(), random(6) === 0, pick([0, random(1000), random(2 ** 28) * random(2 ** 24)]), pick([0, 1.7e12 + random(2 ** 28) * 10, random(2 ** 28) * 9999])]);
function folder(blockList) {
  blocks = blockList.map((b) => { const whole = new Uint8Array(BLOCK); whole.set(b); return whole; });
  writeFileSync(path, Buffer.concat(blocks));
}
const u32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32LE(v >>> 0, 4 * i)); return b; };
const text = (kind, s) => Buffer.concat([Buffer.from(kind), Buffer.from(s)]);

const until = Date.now() + Number(seconds) * 1000;
try {
  await same(text('W', '/nowhere')); await same(text('W', '')); await same(text('?', 'x'));
  for (let round = 0; Date.now() < until; round++) {
    const count = round === 0 ? 100000 : pick([0, 1, 2, 5, 17, 33, 100, 1000, 5000]);
    folder(records(entries(count)));
    if (round % 3 === 2 && blocks.length) {
      // Damage some of it.
      for (let n = 1 + random(4); n--;) { const b = pick(blocks), v = new DataView(b.buffer), at = pick([0, 60, random(2000), random(BLOCK - 4)]); pick([() => { b[at] = random(256); }, () => v.setUint32(at, pick([0, 1, 67, 68, 65535, 0xffffffff, random(70000)]), true)])(); }
      writeFileSync(path, Buffer.concat(blocks));
    }
    const answer = await same(text('W', path)), rows = answer[0] ? 0 : answer.readUInt32LE(1);
    for (let n = 6; n--;) {
      await same(Buffer.concat([Buffer.from([86, random(5), random(2)]), Buffer.from(pick(['', '', name().slice(0, 1 + random(3)), 'A', '.TXT']))]));
      await same(Buffer.concat([Buffer.from('R'), u32(pick([0, random(rows + 2), rows]), pick([1, 50, 4096, 100000]))]));
      await same(Buffer.concat([Buffer.from('N'), u32(random(rows + 2)), Buffer.from(name().slice(0, 1 + random(3)))]));
    }
    await same(Buffer.concat([Buffer.from('w' + path), Buffer.from([0]), Buffer.from(pick(['a', '1', 'TXT', 'ş', name().slice(0, 2)]))])).catch((e) => { throw e; });
  }
} finally {
  child.kill();
  rmSync(root, { recursive: true });
}
console.log(`${compared} answers with ${bytes} bytes are the same, ${refused} of them refusals`);
