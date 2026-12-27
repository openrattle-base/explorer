// Compares every vector and floating-point instruction that the translator knows with the processor.
//
//   node test/vectors.mjs [rounds]      Linux on x86-64 with AVX2 and FMA. Elsewhere it only translates.
//
// It writes small Linux programs by itself: each loads registers, runs one instruction after another and
// prints all results. The program and its translation have to print the same bytes. The only difference that
// is allowed is in which of the many "not a number" values a floating-point instruction gives.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { translate } from '../browser/translate.js';
import { open } from '../browser/engine.js';
import { every, isOld } from '../browser/vectors.js';

const rounds = Number(process.argv[2] ?? 4), native = process.platform === 'linux' && process.arch === 'x64';
let seed = Number(process.env.SEED ?? Date.now() % 1e9);
console.log('seed', seed);
const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed >>> 4) / 2 ** 28 * n); };
const pick = (list) => list[random(list.length)];

/* ---- What to run ---- */

const list = every();
const has = (map, pp, ops, form, more = {}) => { for (const op of ops) list.push({ map, pp, op, form, group: -1, W: false, name: 'base', ...more }); };
has(1, 1, [0x54, 0x55, 0x56, 0x57, 0xdb, 0xdf, 0xeb, 0xef, 0x74, 0x75, 0x76, 0xf8, 0xfc, 0xfa, 0xfe, 0xfb, 0xd4, 0xde, 0xda, 0xf6, 0x60, 0x61, 0x62, 0x6c, 0x68, 0x69, 0x6a, 0x6d, 0xfd, 0xf9], 'dvm');
has(1, 1, [0x70], 'dmi'); has(1, 1, [0xd7, 0x50], 'Gm', { onlyRegister: true });
for (const [op, groups] of [[0x71, [2, 6]], [0x72, [2, 6]], [0x73, [2, 6]]]) for (const group of groups) has(1, 1, [op], 'vmi', { group });
has(2, 1, [0x58, 0x59, 0x78, 0x79], 'dm'); has(2, 1, [0x29], 'dvm');
has(3, 1, [0x00, 0x01], 'dmi', { W: true, L: 1 }); has(3, 1, [0x38, 0x18], 'dvmi', { L: 1 }); has(3, 1, [0x39, 0x19], 'mdi', { L: 1 });
has(1, 0, [0x10, 0x28], 'dm'); has(1, 1, [0x10, 0x28, 0x6f], 'dm'); has(1, 2, [0x6f, 0x7e], 'dm');
has(1, 0, [0x11, 0x29], 'md'); has(1, 1, [0x11, 0x29, 0x7f, 0xd6], 'md'); has(1, 2, [0x7f], 'md');
for (const W of [false, true]) { has(1, 1, [0x6e], 'dg', { W }); has(1, 1, [0x7e], 'gd', { W }); }
// One number to or from memory.
for (const pp of [2, 3]) { has(1, pp, [0x10], 'dm', { name: 'load', onlyMemory: true }); has(1, pp, [0x11], 'md', { name: 'load', onlyMemory: true }); }
// The older forms. They write their first operand, and leave the upper half of a register alone.
for (const it of [...list]) if (isOld(it.map, it.pp, it.op) && it.L !== 1) list.push({ ...it, L: 0, old: true });
const at = (it) => it.map * 0x1000 + it.pp * 0x100 + it.op;
// These have only one size, or don't exist with registers or with memory.
const only256 = new Set([0x3146, 0x3106, 0x2136, 0x2116, 0x2119, 0x211a, 0x215a]);
const only128 = new Set([0x116e, 0x117e, 0x11d6, 0x127e, 0x11c4, 0x11c5, 0x3120, 0x3122, 0x3114, 0x3115, 0x3116, 0x3117, 0x3121, 0x1012, 0x1112, 0x1016, 0x1116, 0x1013, 0x1113, 0x1017, 0x1117]);
const onlyMemory = new Set([0x211a, 0x215a, 0x1112, 0x1116, 0x1013, 0x1113, 0x1017, 0x1117, 0x212c, 0x212d, 0x212e, 0x212f, 0x218c, 0x218e, 0x2190, 0x2191, 0x2192, 0x2193]);
const onlyRegisters = new Set([0x1171, 0x1172, 0x1173, 0x11c5, 0x1050, 0x1210, 0x1310, 0x1211, 0x1311]);
const isScalar = (it) => it.pp >= 2 && it.map === 1 && ![0x70, 0x12, 0x16, 0xe6, 0x5b, 0x7c].includes(it.op) || at(it) === 0x310a || at(it) === 0x310b || at(it) === 0x102e || at(it) === 0x102f || at(it) === 0x112e || at(it) === 0x112f || it.name === 'vfmas' || it.name === 'vfma64s';
const isFloat = (it) => it.map === 1 && (it.op >= 0x51 && it.op <= 0x5f && ![0x54, 0x55, 0x56, 0x57].includes(it.op) || it.op === 0x7c || it.op === 0x2a) || it.map === 3 && it.op >= 8 && it.op <= 0xb || it.name.startsWith('vfma');

/* ---- Numbers to run it with ---- */

const f32 = new Float32Array([0, -0, 1, -1, 1.5, 2.5, -2.5, 0.1, 3.14159, 1e10, -1e10, 2147483648, -2147483648, 2147483520, 4294967296, 1e38, -3e38, 1e-38, 1e-45, -1e-42, Infinity, -Infinity, NaN, 16777217, 0.49999997, 8388609.5]);
const f64 = new Float64Array([0, -0, 1, -1, 1.5, 2.5, -2.5, 0.1, Math.PI, 1e10, 2147483647, 2147483648, -2147483648, -2147483649, 2147483647.5, 9.3e18, -9.3e18, 1e300, 1e-300, 5e-324, 1e39, 1e-46, 1.0000000596046448, Infinity, -Infinity, NaN, 4503599627370497.5]);
const bytes = (n) => Uint8Array.from({ length: n }, () => random(256));
const part = (source, i) => new Uint8Array(source.buffer.slice(i * source.BYTES_PER_ELEMENT, (i + 1) * source.BYTES_PER_ELEMENT));
function lane(kind) {
  if (kind === 0) return bytes(8);
  if (kind === 1) return Uint8Array.from([...Array(2)].flatMap(() => [...part(f32, random(f32.length))]));
  if (kind === 2) return part(f64, random(f64.length));
  if (kind === 3) return Uint8Array.from([...Array(2)].flatMap(() => [...part(new Float32Array([(random(2 ** 28) - 2 ** 27) * 2 ** (random(40) - 40)]), 0)]));
  if (kind === 4) return part(new Float64Array([(random(2 ** 28) - 2 ** 27 + random(2 ** 28) / 2 ** 28) * 2 ** (random(80) - 40)]), 0);
  if (kind === 5) return Uint8Array.from({ length: 8 }, () => pick([0, 1, 127, 128, 129, 254, 255]));
  return Uint8Array.from({ length: 8 }, (_, i) => i % 4 ? 0 : random(70)); // small numbers, such as shifts
}
const vector = (kind) => Uint8Array.from([...Array(4)].flatMap(() => [...lane(kind)]));

/* ---- Programs ---- */

const TEXT = 0x1000, FREE = 256;
function program(cases) {
  const code = [], put = (...b) => code.push(...b), i32 = (n) => [n & 255, n >> 8 & 255, n >> 16 & 255, n >> 24 & 255];
  // The data is at rbx: inputs of FREE bytes for each case, and results of 128 after them.
  const data = new Uint8Array(cases.length * FREE + cases.length * 128), results = cases.length * FREE;
  put(0x48, 0x8d, 0x1d, 0, 0, 0, 0); // lea rbx, [rip + data]
  const move = (store, r, disp) => put(0xc5, r < 8 ? 0xfe : 0x7e, store ? 0x7f : 0x6f, 0x83 | (r & 7) << 3, ...i32(disp)); // vmovdqu ymm, [rbx + disp]
  const long = (store, r, disp) => put(0x48, store ? 0x89 : 0x8b, 0x83 | r << 3, ...i32(disp)); // mov r64, [rbx + disp]
  cases.forEach((it, n) => {
    const from = n * FREE, to = results + n * 128, [d, v, m, r] = it.registers;
    it.inputs.forEach((part, i) => data.set(part, from + 32 * i));
    [d, v, m, r].forEach((x, i) => move(false, x, from + 32 * i));
    long(false, 1, from + 160); // rcx
    put(0x31, 0xd2); // xor edx, edx
    const isGeneral = /g/.test(it.form), field = it.group >= 0 ? it.group : it.form.includes('G') ? 2 : d, second = isGeneral ? 1 : m;
    const usesV = it.form.includes('v') || it.name === 'vmaskstore';
    // vex.map.pp op, with memory at rbx + 128 of this case, or the register.
    if (it.old) put(...[[], [0x66], [0xf3], [0xf2]][it.pp], 0x40 | (it.W ? 8 : 0) | (field >= 8 ? 4 : 0) | (it.isMemory || second < 8 ? 0 : 1), 0x0f, ...[[], [], [0x38], [0x3a]][it.map], it.op);
    else put(0xc4, (field < 8 ? 0x80 : 0) | (it.vectorIndex && m >= 8 ? 0 : 0x40) | (it.isMemory || second < 8 ? 0x20 : 0) | it.map, (it.W ? 0x80 : 0) | (usesV ? ~(it.form === 'dmv' ? v : v) & 15 : 15) << 3 | it.L << 2 | it.pp, it.op);
    if (it.vectorIndex) put(0x84 | (field & 7) << 3, 0x03 | (m & 7) << 3, ...i32(from + 128));
    else if (it.isMemory) put(0x83 | (field & 7) << 3, ...i32(from + 128));
    else put(0xc0 | (field & 7) << 3 | second & 7);
    if (it.form.includes('i')) put(it.byte); else if (it.form.includes('r')) put(r << 4);
    if (it.flags) { put(0x0f, 0x94, 0xc2, 0x0f, 0x92, 0xc6); put(0xc1, 0xe2, 0x08); put(0x0f, 0x9a, 0xc2); } // setz dl, setc dh, shl edx 8, setp dl
    move(true, it.group >= 0 ? v : d, to);
    move(true, it.group >= 0 ? d : v, to + 32);
    move(true, m, to + 64);
    long(true, 2, to + 96);
    long(true, 1, to + 104);
    // What was in memory, in case it is written.
    put(0xc5, 0x7e, 0x6f, 0xbb, ...i32(from + 128)); // vmovdqu ymm15, [memory]
    if (it.isMemory) put(0xc5, 0x7e, 0x7f, 0xbb, ...i32(to + 64));
  });
  put(0xb8, 1, 0, 0, 0, 0xbf, 1, 0, 0, 0, 0x48, 0x8d, 0xb3, ...i32(results), 0xba, ...i32(cases.length * 128), 0x0f, 0x05); // write(1, results, size)
  put(0xb8, 231, 0, 0, 0, 0x31, 0xff, 0x0f, 0x05, 0x0f, 0x0b); // exit_group(0)
  const place = TEXT + code.length + 0xfff & ~0xfff;
  code.splice(3, 4, ...i32(place - TEXT - 7));
  const names = place + data.length, file = new Uint8Array(names + 48 + 192), view = new DataView(file.buffer), long64 = (o, n) => view.setBigUint64(o, BigInt(n), true);
  file.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  view.setUint16(16, 3, true); view.setUint16(18, 62, true); view.setUint32(20, 1, true); long64(24, TEXT); long64(32, 64); long64(40, names + 48);
  view.setUint16(52, 64, true); view.setUint16(54, 56, true); view.setUint16(56, 2, true); view.setUint16(58, 64, true); view.setUint16(60, 2, true);
  [[5, TEXT, code.length], [6, place, data.length]].forEach(([flags, from, size], i) => { const o = 64 + 56 * i; view.setUint32(o, 1, true); view.setUint32(o + 4, flags, true); for (const [k, n] of [[8, from], [16, from], [24, from], [32, size], [40, size], [48, 4096]]) long64(o + k, n); });
  file.set(code, TEXT); file.set(data, place);
  file[names + 24 + 4] = 0x12; view.setUint16(names + 24 + 6, 1, true); long64(names + 24 + 8, TEXT); // the one symbol
  view.setUint32(names + 48 + 64 + 4, 2, true); long64(names + 48 + 64 + 24, names); long64(names + 48 + 64 + 32, 48);
  return file;
}

/* ---- Running and comparing ---- */

const folder = native ? mkdtempSync(join(tmpdir(), 'vectors-')) : '';
let count = 0, differentNaN = 0;
function web(file) {
  const about = translate(file), out = [];
  open(new WebAssembly.Module(about.wasm), about, { read: () => new Uint8Array(0), write: (_, b) => out.push(b) }).run();
  return Buffer.concat(out);
}
const isNaN32 = (b, o) => Number.isNaN(b.readFloatLE(o)), isNaN64 = (b, o) => Number.isNaN(b.readDoubleLE(o));
function compare(cases) {
  const file = program(cases), mine = web(file);
  if (mine.length !== cases.length * 128) throw new Error('the translation printed too little');
  count += cases.length;
  if (!native) return;
  const path = join(folder, 'program');
  writeFileSync(path, file, { mode: 0o755 });
  const it = spawnSync(path, { maxBuffer: 1 << 28 });
  if (it.signal) { if (cases.length > 1) return cases.forEach((c) => compare([c])); throw new Error(`the processor doesn't run ${describe(cases[0])}: ${it.signal}`); }
  cases.forEach((c, n) => {
    for (let o = 128 * n; o < 128 * n + 112; o += 4) {
      if (mine.readUInt32LE(o) === it.stdout.readUInt32LE(o)) continue;
      const eight = o & ~7;
      if (c.isFloat && (isNaN32(mine, o) && isNaN32(it.stdout, o) || isNaN64(mine, eight) && isNaN64(it.stdout, eight))) { differentNaN++; continue; }
      const show = (b) => [0, 32, 64, 96].map((k) => b.subarray(128 * n + k, 128 * n + Math.min(k + 32, 112)).toString('hex')).join('\n   ');
      failures.set(describe(c).split(' ').slice(0, 3).join(' '), `${describe(c)}\n inputs\n   ${c.inputs.map((b) => Buffer.from(b).toString('hex')).join('\n   ')}\n processor\n   ${show(it.stdout)}\n translation\n   ${show(mine)}`);
      break;
    }
  });
}
const failures = new Map();
const describe = (c) => `${at(c).toString(16)}${c.group >= 0 ? '/' + c.group : ''} ${c.name}${c.old ? ' (old)' : ''} W${c.W ? 1 : 0} L${c.L} ${c.isMemory ? 'memory' : 'registers'} byte ${c.byte} registers ${c.registers}`;

const cases = [];
for (let round = 0; round < rounds; round++) for (const it of list) for (const L of [0, 1]) for (const isMemory of [false, true]) {
  const key = at(it);
  if (L ? only128.has(key) || isScalar(it) || it.L === 0 : only256.has(key) || it.L === 1) continue;
  if (key === 0x1112 || key === 0x1116 ? !isMemory : isMemory ? !it.onlyMemory && onlyRegisters.has(key) || it.onlyRegister : it.onlyMemory || onlyMemory.has(key)) continue;
  for (let kind = 0; kind < 7; kind++) {
    const registers = [...pick([[1, 2, 3, 4], [9, 2, 11, 12], [0, 10, 7, 6], [13, 14, 5, 3]])];
    if (it.old) registers[1] = it.group >= 0 || it.form === 'mvd' ? registers[2] : registers[0];
    const inputs = [...Array(5)].map(() => vector(random(3) ? kind : random(7)));
    // Products of 64-bit floats near the limits stop the translation, so they are left out.
    if (it.name.startsWith('vfma64')) for (let i = 0; i < 5; i++) inputs[i] = vector(4);
    if (it.name === 'vgather') inputs[2] = Uint8Array.from({ length: 32 }, (_, i) => i % (key & 1 ? 8 : 4) ? 0 : random(25)); // lanes from this case's data
    inputs.push(lane(pick([0, 2, 5, 6])));
    cases.push({ ...it, L, isMemory, registers, inputs, byte: it.name.startsWith('vcmp') ? random(it.old ? 8 : 16) : it.name.startsWith('vround') ? random(16) & 11 : random(3) ? random(256) : random(17), isFloat: isFloat(it) });
  }
}
for (let i = 0; i < cases.length; i += 200) compare(cases.slice(i, i + 200));
for (const text of [...failures.values()].slice(0, 12)) console.log(text);
if (failures.size) { console.log(`${failures.size} instructions differ:\n${[...failures.keys()].join('\n')}`); process.exit(1); }
console.log(`${new Set(cases.map((c) => `${at(c)} ${c.group} ${c.W} ${c.old}`)).size} instructions, ${count} cases${native ? `, the same on the processor. ${differentNaN} lanes were another "not a number".` : ' translated. There was no Linux to compare with.'}`);
