// The vector and floating-point instructions of AVX, AVX2 and FMA, as WebAssembly's 128-bit vectors.
//
// A 256-bit register is two halves, and most instructions do the same to each. An entry in the table says
// which operands an instruction has and what makes one half of its result. Approximate instructions, such
// as rcpps, aren't here, because no two processors have to agree on them.

const V128 = 0x7b;
const table = new Map();
// Forms: d is the register in the first field, v the one in the prefix, m the register or memory operand,
// i a byte at the end, r a register in that byte. G is a general register in the first field, and g one
// where m would be.
const put = (map, pp, op, form, name, half, more = {}) => table.set(map * 0x1000 + pp * 0x100 + op, { form, name, half, ...more });

export function lookup(map, pp, op, W, group) {
  const it = table.get(map * 0x1000 + pp * 0x100 + op) ?? table.get(map * 0x1000 + pp * 0x100 + op + 0x10000 * (group + 1));
  return it?.wide === undefined || it.wide === W ? it : table.get(-(map * 0x1000 + pp * 0x100 + op));
}

// Whether an instruction also has the older form, without a VEX prefix, that only knows 128 bits. Without a
// prefix of its own (pp 0), one on whole numbers would use the registers of MMX.
export const isOld = (map, pp, op) => map === 1 ? pp ? op >= 0x10 && op <= 0x17 || op >= 0x28 && op <= 0x2f || op >= 0x50 && op <= 0x7f && op !== 0x77 || op === 0xc2 || op >= 0xc4 && op <= 0xc6 || op >= 0xd0 && !(pp === 2 && op !== 0xe6)
  : op >= 0x10 && op <= 0x17 || op === 0x28 || op === 0x29 || op === 0x2e || op === 0x2f || op >= 0x50 && op <= 0x5f || op === 0xc2 || op === 0xc6
  : pp === 1 && (map === 2 ? op <= 0x0b || op === 0x17 || op >= 0x1c && op <= 0x1e || op >= 0x20 && op <= 0x25 || op >= 0x28 && op <= 0x2b || op >= 0x30 && op <= 0x35 || op >= 0x37 && op <= 0x40 : op >= 0x08 && op <= 0x0f || op >= 0x14 && op <= 0x17 || op >= 0x20 && op <= 0x22);

// Everything in the table, for test/vectors.mjs.
export const every = () => [...table].map(([key, it]) => { const n = Math.abs(key), group = n >> 16; return { map: n >> 12 & 15, pp: n >> 8 & 15, op: n & 255, group: group - 1, W: key < 0, ...it }; });

/* ---- Pieces ---- */

const local = (e, name) => e.get(name, V128);
const shuffle = (e, order) => e.simd(0x0d, ...order);
const constant = (e, bytes) => e.simd(0x0c, ...bytes);
const fill = (e, unit, value) => constant(e, [...Array(16)].map((_, i) => Number(BigInt.asUintN(8, BigInt(value) >> BigInt(8 * (i % unit))))));
const two = (code) => (e, it, h) => { e.lane(it.args[1], h, it.size); e.lane(it.args[2], h, it.size); e.simd(code); };
const swapped = (code) => (e, it, h) => { e.lane(it.args[2], h, it.size); e.lane(it.args[1], h, it.size); e.simd(code); };
const one = (code) => (e, it, h) => { e.lane(it.args[1], h, it.size); e.simd(code); };
const picks = (order) => (e, it, h) => { e.lane(it.args[1], h, it.size); e.lane(it.args[2], h, it.size); shuffle(e, order(Number(it.args[3]?.v ?? 0), h)); };
const units = (unit, list) => list.flatMap((n) => [...Array(unit)].map((_, k) => n * unit + k));

// A number of `size` bytes in the lowest place. What is above it doesn't matter.
function low(e, a, size) {
  if (a.kind === 'mem') { const at = e.address(a); return size === 2 ? e.op(0x2f, 0, ...uleb(at)).simd(0x10) : e.simd({ 4: 0x5c, 8: 0x5d, 16: 0 }[size], 0, ...uleb(at)); }
  return local(e, 'l' + a.r);
}
const uleb = (n) => { const out = []; n >>>= 0; do { const b = n & 127; n >>>= 7; out.push(n ? b | 128 : b); } while (n); return out; };

/* ---- Whole numbers ---- */

for (const [op, code] of Object.entries({ 0x64: 0x27, 0x65: 0x31, 0x66: 0x3b, 0x63: 0x65, 0x67: 0x66, 0x6b: 0x85, 0xd5: 0x95, 0xd8: 0x73, 0xd9: 0x93, 0xdc: 0x70, 0xdd: 0x90, 0xe8: 0x72, 0xe9: 0x92, 0xec: 0x6f, 0xed: 0x8f, 0xe0: 0x7b, 0xe3: 0x9b, 0xea: 0x96, 0xee: 0x98, 0xf5: 0xba }))
  put(1, 1, Number(op), 'dvm', 'vint' + op, two(code));
for (const [op, code] of Object.entries({ 0x2b: 0x86, 0x37: 0xd9, 0x38: 0x76, 0x39: 0xb6, 0x3a: 0x97, 0x3b: 0xb7, 0x3c: 0x78, 0x3d: 0xb8, 0x3e: 0x99, 0x3f: 0xb9, 0x40: 0xb5 }))
  put(2, 1, Number(op), 'dvm', 'vint2' + op, two(code));
for (const [op, code] of Object.entries({ 0x1c: 0x60, 0x1d: 0x80, 0x1e: 0xa0 })) put(2, 1, Number(op), 'dm', 'vabs' + op, one(code));
// The even lanes of 32 bits, multiplied to 64.
const even = (code) => (e, it, h) => { for (const a of [it.args[1], it.args[2]]) { e.lane(a, h, it.size); e.zeroV(); shuffle(e, units(4, [0, 2, 4, 4])); } e.simd(code); };
put(1, 1, 0xf4, 'dvm', 'vmulu32', even(0xde));
put(2, 1, 0x28, 'dvm', 'vmuls32', even(0xdc));
// The high halves of products of 16 bits.
const high16 = (first, second) => (e, it, h) => { for (const code of [first, second]) two(code)(e, it, h); shuffle(e, units(2, [1, 3, 5, 7, 9, 11, 13, 15])); };
put(1, 1, 0xe4, 'dvm', 'vmulhu16', high16(0xbe, 0xbf));
put(1, 1, 0xe5, 'dvm', 'vmulhs16', high16(0xbc, 0xbd));
// Bytes without a sign times bytes with one, added in pairs and kept within 16 bits.
put(2, 1, 0x04, 'dvm', 'vmaddubs', (e, it, h) => {
  const part = (shift) => {
    e.lane(it.args[1], h, it.size); if (!shift) e.i32(8).simd(0x8b); e.i32(8).simd(0x8d);
    e.lane(it.args[2], h, it.size); if (!shift) e.i32(8).simd(0x8b); e.i32(8).simd(0x8c); e.simd(0x95);
  };
  part(false); part(true); e.simd(0x8f);
});
put(2, 1, 0x0b, 'dvm', 'vmulhrs', (e, it, h) => {
  // Two products of 0x8000 give 0x8000 here, where WebAssembly's own instruction gives 0x7fff.
  for (const [mul] of [[0xbc], [0xbd]]) { two(mul)(e, it, h); fill(e, 4, 0x4000); e.simd(0xae).i32(15).simd(0xac); }
  shuffle(e, units(2, [0, 2, 4, 6, 8, 10, 12, 14]));
});
const pairs = (unit, code) => (e, it, h) => {
  const n = 16 / unit, evens = [...Array(n)].map((_, i) => 2 * i);
  for (const add of [0, 1]) { e.lane(it.args[1], h, it.size); e.lane(it.args[2], h, it.size); shuffle(e, units(unit, evens.map((i) => i + add))); }
  e.simd(code);
};
put(2, 1, 0x01, 'dvm', 'vhadd16', pairs(2, 0x8e));
put(2, 1, 0x02, 'dvm', 'vhadd32', pairs(4, 0xae));
put(1, 3, 0x7c, 'dvm', 'vhaddps', pairs(4, 0xe4));
put(1, 1, 0x7c, 'dvm', 'vhaddpd', pairs(8, 0xf0));
put(1, 2, 0x70, 'dmi', 'vshufhw', (e, it, h) => { e.lane(it.args[1], h, it.size); e.zeroV(); const n = Number(it.args[2].v); shuffle(e, units(2, [0, 1, 2, 3, ...[0, 2, 4, 6].map((s) => 4 + (n >> s & 3))])); });
put(1, 3, 0x70, 'dmi', 'vshuflw', (e, it, h) => { e.lane(it.args[1], h, it.size); e.zeroV(); const n = Number(it.args[2].v); shuffle(e, units(2, [...[0, 2, 4, 6].map((s) => n >> s & 3), 4, 5, 6, 7])); });

// Narrow numbers become wide ones. The upper half of the result comes from further up in the operand.
[[1, 2], [1, 4], [1, 8], [2, 4], [2, 8], [4, 8]].forEach(([from, to], i) => {
  for (const signed of [true, false]) put(2, 1, (signed ? 0x20 : 0x30) + i, 'dm', `v${signed ? 's' : 'z'}x${from}${to}`, (e, it, h) => {
    const first = h * 16 / to;
    const order = [...Array(16)].map((_, k) => { const unit = first + Math.floor(k / to), b = signed ? k % to - (to - from) : k % to; return b >= 0 && b < from ? unit * from + b : 16; });
    local(e, 'v2').zeroV(); shuffle(e, order);
    if (signed) e.i32(8 * (to - from)).simd({ 2: 0x8c, 4: 0xac, 8: 0xcc }[to]);
  }, { before: (e, it) => { low(e, it.args[1], it.size * from / to); e.set('v2', V128); } });
});

// Shifts by a number in a register, which can be past the lane's size.
const shiftBy = (unit, code, kind) => (e, it, h) => {
  const bits = 8 * unit;
  e.lane(it.args[1], h, it.size);
  if (kind === 'sar') return e.get('t').i64(bits - 1).get('t').i64(bits).op(0x54, 0x1b).op(0xa7).simd(code);
  e.get('t').op(0xa7).simd(code).zeroV().get('t').i64(bits).op(0x54).op(0x1b);
};
for (const [op, unit, code, kind] of [[0xd1, 2, 0x8d], [0xd2, 4, 0xad], [0xd3, 8, 0xcd], [0xe1, 2, 0x8c, 'sar'], [0xe2, 4, 0xac, 'sar'], [0xf1, 2, 0x8b], [0xf2, 4, 0xab], [0xf3, 8, 0xcb]])
  put(1, 1, op, 'dvm', 'vshift' + op, shiftBy(unit, code, kind), { before: (e, it) => { low(e, it.args[2], 16).simd(0x1d, 0).set('t'); } });
// The same with a fixed number, for the arithmetic ones and whole bytes.
const groupOf = (op, n) => 0x10000 * (n + 1) + op;
for (const [op, unit, code] of [[0x71, 2, 0x8c], [0x72, 4, 0xac]])
  put(1, 1, groupOf(op, 4), 'vmi', 'vsar' + unit, (e, it, h) => { e.lane(it.args[1], h, it.size); e.i32(Math.min(Number(it.args[2].v) & 255, 8 * unit - 1)).simd(code); });
put(1, 1, groupOf(0x73, 3), 'vmi', 'vbytesright', (e, it, h) => { const n = Number(it.args[2].v) & 255; e.lane(it.args[1], h, it.size); e.zeroV(); shuffle(e, [...Array(16)].map((_, i) => i + n < 16 ? i + n : 16)); });
put(1, 1, groupOf(0x73, 7), 'vmi', 'vbytesleft', (e, it, h) => { const n = Number(it.args[2].v) & 255; e.lane(it.args[1], h, it.size); e.zeroV(); shuffle(e, [...Array(16)].map((_, i) => i >= n ? i - n : 16)); });
// Every lane by a number of its own.
function own(unit, kind) {
  const lanes = 16 / unit, shift = unit === 4 ? { shl: 0x74, shr: 0x76, sar: 0x75 } : { shl: 0x86, shr: 0x88 };
  const get = unit === 4 ? 0x1b : 0x1d, set = unit === 4 ? 0x1c : 0x1e, type = unit === 4 ? 0x7f : 0x7e, max = 8 * unit;
  const c = (e, n) => unit === 4 ? e.i32(n) : e.i64(n), name = 'n' + unit;
  return (e, it, h) => {
    e.lane(it.args[1], h, it.size); e.set('v2', V128); e.lane(it.args[2], h, it.size); e.set('v3', V128);
    e.zeroV();
    for (let i = 0; i < lanes; i++) {
      local(e, 'v3').simd(get, i).set(name, type);
      local(e, 'v2').simd(get, i);
      if (kind === 'sar') { e.get(name, type); c(e, max - 1).get(name, type); c(e, max).op(0x49, 0x1b, shift.sar); } else { e.get(name, type).op(shift[kind]); c(e, 0).get(name, type); c(e, max).op(unit === 4 ? 0x49 : 0x54, 0x1b); }
      e.simd(set, i);
    }
  };
}
put(2, 1, 0x47, 'dvm', 'vshlv32', own(4, 'shl'), { wide: false }); table.set(-0x2147, { form: 'dvm', name: 'vshlv64', half: own(8, 'shl') });
put(2, 1, 0x45, 'dvm', 'vshrv32', own(4, 'shr'), { wide: false }); table.set(-0x2145, { form: 'dvm', name: 'vshrv64', half: own(8, 'shr') });
put(2, 1, 0x46, 'dvm', 'vsarv32', own(4, 'sar'));

/* ---- Choosing and moving lanes ---- */

// Sixteen bytes in any order. A place with its top bit set gives a zero, and so does one past 15 here.
put(2, 1, 0x00, 'dvm', 'vshuf8', (e, it, h) => { e.lane(it.args[1], h, it.size); e.lane(it.args[2], h, it.size); fill(e, 1, 0x8f); e.simd(0x4e).simd(0x0e); });
// By the top bit of each lane of a fourth register.
const blend = (unit, code) => (e, it, h) => { e.lane(it.args[2], h, it.size); e.lane(it.args[1], h, it.size); e.lane(it.args[3], h, it.size); e.i32(8 * unit - 1).simd(code).simd(0x52); };
put(3, 1, 0x4c, 'dvmr', 'vblendv8', blend(1, 0x6c));
put(3, 1, 0x4a, 'dvmr', 'vblendv32', blend(4, 0xac));
put(3, 1, 0x4b, 'dvmr', 'vblendv64', blend(8, 0xcc));
const fixed = (unit) => picks((n, h) => [...Array(16)].map((_, k) => { const lane = Math.floor(k / unit) + (unit === 2 ? 0 : h * 16 / unit); return n >> lane & 1 ? 16 + k : k; }));
put(3, 1, 0x02, 'dvmi', 'vblend32', fixed(4)); put(3, 1, 0x0c, 'dvmi', 'vblendps', fixed(4));
put(3, 1, 0x0d, 'dvmi', 'vblendpd', fixed(8)); put(3, 1, 0x0e, 'dvmi', 'vblend16', fixed(2));
put(3, 1, 0x0f, 'dvmi', 'valign', (e, it, h) => {
  const n = Number(it.args[3].v) & 255;
  if (n >= 32) return e.zeroV();
  if (n < 16) { e.lane(it.args[2], h, it.size); e.lane(it.args[1], h, it.size); } else { e.lane(it.args[1], h, it.size); e.zeroV(); }
  shuffle(e, [...Array(16)].map((_, i) => i + n % 16));
});
const shufps = picks((n) => units(4, [n & 3, n >> 2 & 3, 4 + (n >> 4 & 3), 4 + (n >> 6 & 3)]));
put(1, 0, 0xc6, 'dvmi', 'vshufps', shufps);
put(1, 1, 0xc6, 'dvmi', 'vshufpd', picks((n, h) => units(8, [n >> 2 * h & 1, 2 + (n >> 2 * h + 1 & 1)])));
put(1, 0, 0x14, 'dvm', 'vunpacklops', picks(() => units(4, [0, 4, 1, 5]))); put(1, 0, 0x15, 'dvm', 'vunpackhips', picks(() => units(4, [2, 6, 3, 7])));
put(1, 1, 0x14, 'dvm', 'vunpacklopd', picks(() => units(8, [0, 2]))); put(1, 1, 0x15, 'dvm', 'vunpackhipd', picks(() => units(8, [1, 3])));
const spread = (unit, order) => (e, it, h) => { e.lane(it.args[1], h, it.size); e.zeroV(); shuffle(e, units(unit, typeof order === 'function' ? order(Number(it.args[2].v), h) : order)); };
put(1, 2, 0x12, 'dm', 'vmovsldup', spread(4, [0, 0, 2, 2])); put(1, 2, 0x16, 'dm', 'vmovshdup', spread(4, [1, 1, 3, 3])); put(1, 3, 0x12, 'dm', 'vmovddup', spread(8, [0, 0]));
put(3, 1, 0x04, 'dmi', 'vpermilps', spread(4, (n) => [n & 3, n >> 2 & 3, n >> 4 & 3, n >> 6 & 3])); put(3, 1, 0x05, 'dmi', 'vpermilpd', spread(8, (n, h) => [n >> 2 * h & 1, n >> 2 * h + 1 & 1]));
// Any of the four halves, or zeros, in each half of the result.
const halves = { form: 'dvmi', name: 'vperm128', before: (e, it) => { for (const h of [0, 1]) { e.lane(it.args[2], h, 32); e.set('v' + (2 + h), V128); } },
  half: (e, it, h) => { const n = Number(it.args[3].v) >> 4 * h & 15; if (n & 8) e.zeroV(); else if (n & 2) local(e, 'v' + (2 + (n & 1))); else e.lane(it.args[1], n & 1, 32); } };
put(3, 1, 0x46, halves.form, halves.name, halves.half, halves); put(3, 1, 0x06, halves.form, halves.name, halves.half, halves);
// Eight lanes in any order: a byte shuffle in each half, and a choice between them.
const eight = { before: (e, it) => { for (const h of [0, 1]) { e.lane(it.args[2], h, 32); e.set('v' + (2 + h), V128); } },
  half: (e, it, h) => {
    e.lane(it.args[1], h, 32); fill(e, 4, 7); e.simd(0x4e).set('v4', V128);
    // The bytes of lane n are 4n to 4n + 3. Past 15, a swizzle gives zeros.
    local(e, 'v4'); fill(e, 4, 0x04040404); e.simd(0xb5); fill(e, 4, 0x03020100); e.simd(0x6e).set('v4', V128);
    local(e, 'v2'); local(e, 'v4').simd(0x0e);
    local(e, 'v3'); local(e, 'v4'); fill(e, 1, 16); e.simd(0x71).simd(0x0e).simd(0x50);
  } };
put(2, 1, 0x36, 'dvm', 'vpermd', eight.half, eight); put(2, 1, 0x16, 'dvm', 'vpermps', eight.half, eight);
put(2, 1, 0x0c, 'dvm', 'vpermilpsv', (e, it, h) => { e.lane(it.args[1], h, it.size); e.lane(it.args[2], h, it.size); fill(e, 4, 3); e.simd(0x4e); fill(e, 4, 0x04040404); e.simd(0xb5); fill(e, 4, 0x03020100); e.simd(0x6e).simd(0x0e); });
for (const [op, unit] of [[0x18, 4], [0x19, 8]]) put(2, 1, op, 'dm', 'vbroadcasts' + op, (e) => local(e, 'v2'), { before: (e, it) => { low(e, it.args[1], unit); e.zeroV(); shuffle(e, units(unit, Array(16 / unit).fill(0))); e.set('v2', V128); } });
for (const op of [0x1a, 0x5a]) put(2, 1, op, 'dm', 'vbroadcast128', (e) => local(e, 'v2'), { before: (e, it) => { low(e, it.args[1], 16); e.set('v2', V128); } });

// One lane in and out.
const insert = (unit, code) => ({ before: (e, it) => { const n = Number(it.args[3].v) & (16 / unit - 1); e.read(it.args[2], unit).set('t').lane(it.args[1], 0, 16); e.get('t'); if (unit < 8) e.op(0xa7); e.simd(code, n).set('v2', V128); }, half: (e, it, h) => h ? e.zeroV() : local(e, 'v2') });
const PLACE = { 1: 0x17, 2: 0x1a, 4: 0x1c, 8: 0x1e };
for (const [map, op, unit] of [[1, 0xc4, 2], [3, 0x20, 1]]) { const it = insert(unit, PLACE[unit]); put(map, 1, op, 'dvgi', 'vinsert' + unit, it.half, { ...it, unit }); }
{ const a = insert(4, PLACE[4]), b = insert(8, PLACE[8]); put(3, 1, 0x22, 'dvgi', 'vinsert4', a.half, { ...a, unit: 4, wide: false }); table.set(-0x3122, { form: 'dvgi', name: 'vinsert8', ...b, unit: 8 }); }
const extract = (unit) => (e, it) => { const n = Number(it.args[2].v) & (16 / unit - 1); local(e, 'l' + it.args[1].r).simd({ 1: 0x16, 2: 0x19, 4: 0x1b, 8: 0x1d }[unit], n); if (unit < 8) e.op(0xad); e.set('r'); e.write(it.args[0], it.args[0].kind === 'mem' ? unit : 8, 'r'); };
for (const [op, unit] of [[0x14, 1], [0x15, 2], [0x17, 4]]) put(3, 1, op, 'gdi', 'vextract' + unit, null, { whole: extract(unit), unit });
put(3, 1, 0x16, 'gdi', 'vextract4', null, { whole: extract(4), unit: 4, wide: false }); table.set(-0x3116, { form: 'gdi', name: 'vextract8', whole: extract(8), unit: 8 });
put(1, 1, 0xc5, 'Gmi', 'vextractw', null, { whole: extract(2) });
put(3, 1, 0x21, 'dvmi', 'vinsertps', (e, it, h) => {
  if (h) return e.zeroV();
  const n = Number(it.args[3].v) & 255, from = it.args[2].kind === 'mem' ? 0 : n >> 6;
  e.lane(it.args[1], 0, 16); local(e, 'v2'); shuffle(e, units(4, [0, 1, 2, 3].map((i) => i === (n >> 4 & 3) ? 4 + from : i)));
  if (n & 15) { e.zeroV(); shuffle(e, units(4, [0, 1, 2, 3].map((i) => n >> i & 1 ? 4 : i))); }
}, { before: (e, it) => { low(e, it.args[2], it.args[2].kind === 'mem' ? 4 : 16); e.set('v2', V128); } });

// Halves of a register, to and from memory.
for (const pp of [0, 1]) {
  put(1, pp, 0x12, 'dvm', 'vmovlow', (e, it, h) => { if (h) return e.zeroV(); local(e, 'v2'); e.lane(it.args[1], 0, 16); shuffle(e, units(8, [it.args[2].kind === 'mem' ? 0 : 1, 3])); }, { before: (e, it) => { low(e, it.args[2], it.args[2].kind === 'mem' ? 8 : 16); e.set('v2', V128); } });
  put(1, pp, 0x16, 'dvm', 'vmovhigh', (e, it, h) => { if (h) return e.zeroV(); e.lane(it.args[1], 0, 16); local(e, 'v2'); shuffle(e, units(8, [0, 2])); }, { before: (e, it) => { low(e, it.args[2], it.args[2].kind === 'mem' ? 8 : 16); e.set('v2', V128); } });
  for (const [op, n] of [[0x13, 0], [0x17, 1]]) put(1, pp, op, 'md', 'vstorehalf', null, { whole: (e, it) => { const at = e.address(it.args[0]); local(e, 'l' + it.args[1].r).simd(0x1d, n).op(0x37, 0, ...uleb(at)); } });
}
// Only the lanes whose top bit is set are read or written.
for (const [ops, unit] of [[[0x2c, 0x2e], 4], [[0x2d, 0x2f], 8], [[0x8c, 0x8e], 0]]) {
  const size = (it) => unit || (it.W ? 8 : 4);
  const each = (e, it, act) => { const u = size(it); for (let i = 0; i < it.size / u; i++) { e.lane(it.args[1], Math.floor(i * u / 16), it.size); e.simd(u === 4 ? 0x1b : 0x1d, i % (16 / u)); if (u === 4) e.i32(0).op(0x48); else e.i64(0).op(0x53); e.open(0x04); act(u, i, i % (16 / u), i * u >= 16); e.close(); } };
  put(2, 1, ops[0], 'dvm', 'vmaskload', (e, it, h) => local(e, 'v' + (2 + h)), { before: (e, it) => { e.zeroV().set('v2', V128).zeroV().set('v3', V128); each(e, it, (u, i, lane, h) => { local(e, h ? 'v3' : 'v2'); const at = e.address(it.args[2]); e.op(u === 4 ? 0x28 : 0x29, 0, ...uleb(at + i * u)).simd(PLACE[u], lane).set(h ? 'v3' : 'v2', V128); }); } });
  put(2, 1, ops[1], 'mvd', 'vmaskstore', null, { whole: (e, it) => each(e, it, (u, i, lane, h) => { const at = e.address(it.args[0]); local(e, (h ? 'h' : 'l') + it.args[2].r).simd(u === 4 ? 0x1b : 0x1d, lane).op(u === 4 ? 0x36 : 0x37, 0, ...uleb(at + i * u)); }) });
}
// Lanes from addresses of their own. The mask is zero afterwards.
for (const [op, index, W, value] of [[0x90, 4, false, 4], [0x90, 4, true, 8], [0x91, 8, false, 4], [0x91, 8, true, 8], [0x92, 4, false, 4], [0x92, 4, true, 8], [0x93, 8, false, 4], [0x93, 8, true, 8]]) {
  const whole = (e, it) => {
    const [d, m, mask] = it.args, n = it.size / Math.max(index, value);
    for (let i = 0; i < n; i++) {
      const inMask = i * value >= 16 ? 'h' : 'l', inIndex = i * index >= 16 ? 'h' : 'l';
      local(e, inMask + mask.r).simd(value === 4 ? 0x1b : 0x1d, i % (16 / value)); if (value === 4) e.i32(0).op(0x48); else e.i64(0).op(0x53);
      e.open(0x04);
      local(e, inMask + d.r);
      e.full({ ...m, index: -1 }); local(e, inIndex + m.index).simd(index === 4 ? 0x1b : 0x1d, i % (16 / index)); if (index === 4) e.op(0xac); e.i64(m.scale).op(0x86, 0x7c, 0xa7).op(value === 4 ? 0x28 : 0x29, 0, 0);
      e.simd(PLACE[value], i % (16 / value)).set(inMask + d.r, V128);
      e.close();
    }
    if (n * value <= 16) e.zeroV().set('h' + d.r, V128);
    if (n * value === 8) local(e, 'l' + d.r).zeroV(), shuffle(e, units(8, [0, 2])), e.set('l' + d.r, V128);
    e.zeroV().set('l' + mask.r, V128).zeroV().set('h' + mask.r, V128);
  };
  const it = { form: 'dmv', name: 'vgather', whole, wide: W, vectorIndex: true };
  if (W) table.set(-(0x2100 + op), it); else table.set(0x2100 + op, it);
}
// Flags: Z if they share no bit, and C if all of the second's bits are in the first.
put(2, 1, 0x17, 'dm', 'vtest', null, { reads: true, flags: 3, whole: (e, it) => {
  const all = (code) => { for (let h = 0; h < it.size / 16; h++) { e.lane(it.args[1], h, it.size); e.lane(it.args[0], h, it.size); e.simd(code).simd(0x53); if (h) e.op(0x72); } e.op(0x45); };
  if (it.live & 1) { all(0x4e); e.setFlag(1); }
  if (it.live & 2) { all(0x4f); e.setFlag(2); }
  for (const bit of [4, 8, 16, 32]) if (it.live & bit) e.i32(0).setFlag(bit);
} });
put(1, 0, 0x50, 'Gm', 'vmask32', null, { whole: (e, it) => { local(e, 'l' + it.args[1].r).simd(0xa4); if (it.size === 32) local(e, 'h' + it.args[1].r).simd(0xa4).i32(4).op(0x74, 0x72); e.op(0xad).set('r'); e.write(it.args[0], 4, 'r'); } });

/* ---- Floating point ---- */

const FLOATS = [{ unit: 4, add: 0xe4, sub: 0xe5, mul: 0xe6, div: 0xe7, sqrt: 0xe3, pmin: 0xea, pmax: 0xeb, eq: 0x41 }, { unit: 8, add: 0xf0, sub: 0xf1, mul: 0xf2, div: 0xf3, sqrt: 0xef, pmin: 0xf6, pmax: 0xf7, eq: 0x47 }];
// One number: the rest of the lanes come from the second operand, and the upper half is zero.
const single = (unit, make) => ({ before: (e, it) => { e.lane(it.args[1], 0, 16); make(e, it); shuffle(e, [...Array(16)].map((_, i) => i < unit ? 16 + i : i)); e.set('v2', V128); }, half: (e, it, h) => h ? e.zeroV() : local(e, 'v2') });
const both = (pp, op, form, name, packed, alone) => {
  const f = FLOATS[pp & 1];
  if (pp < 2) return put(1, pp, op, form, name, packed(f));
  const it = single(f.unit, alone(f)); put(1, pp, op, 'dvm' + (form.endsWith('i') ? 'i' : ''), name + 's', it.half, it);
};
for (const pp of [0, 1, 2, 3]) {
  const f = pp & 1 ? 1 : 0;
  for (const [op, name] of [[0x58, 'add'], [0x59, 'mul'], [0x5c, 'sub'], [0x5e, 'div']])
    both(pp, op, 'dvm', `v${name}f${f}`, (k) => two(k[name]), (k) => (e, it) => { e.lane(it.args[1], 0, 16); low(e, it.args[2], k.unit).simd(k[name]); });
  // The second operand wins if either is not a number, or both are zeros.
  for (const [op, name] of [[0x5d, 'pmin'], [0x5f, 'pmax']])
    both(pp, op, 'dvm', `v${name}f${f}`, (k) => swapped(k[name]), (k) => (e, it) => { low(e, it.args[2], k.unit); e.lane(it.args[1], 0, 16); e.simd(k[name]); });
  both(pp, 0x51, 'dm', 'vsqrt' + f, (k) => one(k.sqrt), (k) => (e, it) => low(e, it.args[2], k.unit).simd(k.sqrt));
  // What a comparison's number means. Odd ones past 3 are true for what is not a number.
  const test = (n, k, a, b) => (e) => {
    const c = k.eq, ops = { eq: c, ne: c + 1, lt: c + 2, gt: c + 3, le: c + 4, ge: c + 5 }, by = (name) => { a(e); b(e); e.simd(ops[name]); }, not = () => e.simd(0x4d);
    const ordered = () => { a(e); a(e); e.simd(ops.eq); b(e); b(e); e.simd(ops.eq); e.simd(0x4e); };
    switch (n & 15) {
      case 0: return by('eq'); case 1: return by('lt'); case 2: return by('le'); case 3: ordered(); return not(); case 4: return by('ne');
      case 5: by('lt'); return not(); case 6: by('le'); return not(); case 7: return ordered();
      case 8: by('eq'); ordered(); not(); return e.simd(0x50); case 9: by('ge'); return not(); case 10: by('gt'); return not(); case 11: return e.zeroV();
      case 12: by('ne'); ordered(); return e.simd(0x4e); case 13: return by('ge'); case 14: return by('gt'); default: e.zeroV(); return not();
    }
  };
  both(pp, 0xc2, 'dvmi', 'vcmp' + f, (k) => (e, it, h) => test(Number(it.args[3].v), k, () => e.lane(it.args[1], h, it.size), () => e.lane(it.args[2], h, it.size))(e),
    (k) => (e, it) => test(Number(it.args[3].v), k, () => e.lane(it.args[1], 0, 16), () => low(e, it.args[2], k.unit))(e));
}
// One number from another register, with the rest from the second operand.
for (const [pp, unit] of [[2, 4], [3, 8]]) {
  const it = single(unit, (e, x) => low(e, x.args[2], unit));
  put(1, pp, 0x10, 'dvm', 'vmoves', it.half, it);
  put(1, pp, 0x11, 'mvd', 'vmoves', it.half, it);
}
const ROUND = [[0x6a, 0x68, 0x67, 0x69], [0x94, 0x75, 0x74, 0x7a]], rounding = (n) => n & 4 ? 0 : n & 3;
for (const f of [0, 1]) {
  put(3, 1, 0x08 + f, 'dmi', 'vround' + f, (e, it, h) => { e.lane(it.args[1], h, it.size); e.simd(ROUND[f][rounding(Number(it.args[2].v))]); });
  const it = single(FLOATS[f].unit, (e, x) => low(e, x.args[2], FLOATS[f].unit).simd(ROUND[f][rounding(Number(x.args[3].v))]));
  put(3, 1, 0x0a + f, 'dvmi', 'vrounds' + f, it.half, it);
}
// Between kinds of numbers.
const only = (make) => ({ before: (e, it) => { make(e, it); e.set('v2', V128); }, half: (e, it, h) => h ? e.zeroV() : local(e, 'v2') });
{ let it = single(8, (e, x) => low(e, x.args[2], 4).simd(0x5f)); put(1, 2, 0x5a, 'dvm', 'vfloattodouble', it.half, it);
  it = single(4, (e, x) => low(e, x.args[2], 8).simd(0x5e)); put(1, 3, 0x5a, 'dvm', 'vdoubletofloat', it.half, it); }
const widen = (code) => ({ before: (e, it) => { low(e, it.args[1], it.size / 2); e.set('v2', V128); }, half: (e, it, h) => { local(e, 'v2'); if (h) { e.zeroV(); shuffle(e, units(8, [1, 2])); } e.simd(code); } });
{ const a = widen(0x5f), b = widen(0xfe); put(1, 0, 0x5a, 'dm', 'vfloatstodoubles', a.half, a); put(1, 2, 0xe6, 'dm', 'vintstodoubles', b.half, b); }
const narrow = (make) => only((e, it) => { e.lane(it.args[1], 0, it.size); make(e); if (it.size === 32) { e.lane(it.args[1], 1, 32); make(e); shuffle(e, units(8, [0, 2])); } });
{ const it = narrow((e) => e.simd(0x5e)); put(1, 1, 0x5a, 'dm', 'vdoublestofloats', it.half, it); }
put(1, 0, 0x5b, 'dm', 'vintstofloats', one(0xfa));
// What doesn't fit becomes the least number, where WebAssembly's gives the nearest one.
const toInts = (round) => (e, it, h) => {
  e.lane(it.args[1], h, it.size); if (round) e.simd(0x6a); e.set('v4', V128);
  local(e, 'v4').simd(0xf8); fill(e, 4, 0x80000000); local(e, 'v4'); fill(e, 4, 0x4f000000); e.simd(0x43).simd(0x52);
};
put(1, 1, 0x5b, 'dm', 'vroundtoints', toInts(true)); put(1, 2, 0x5b, 'dm', 'vcuttoints', toInts(false));
for (const [pp, round] of [[1, false], [3, true]]) { const it = narrow((e) => { if (round) e.simd(0x94); e.set('v4', V128); local(e, 'v4').simd(0xfc); constant(e, [0, 0, 0, 0x80, 0, 0, 0, 0x80, 0, 0, 0, 0, 0, 0, 0, 0]); local(e, 'v4'); fill(e, 8, 0x41e0000000000000n); e.simd(0x49).zeroV(); shuffle(e, units(4, [0, 2, 4, 4])); e.simd(0x52); }); put(1, pp, 0xe6, 'dm', 'vdoublestoints' + pp, it.half, it); }
for (const [pp, f] of [[2, 0], [3, 1]]) {
  const from = (g) => single(f ? 8 : 4, (e, it) => { e.read(it.args[2], g, true).op(f ? 0xb9 : 0xb4).simd(f ? 0x14 : 0x13); });
  const a = from(4), b = from(8);
  put(1, pp, 0x2a, 'dvg', 'vfromint4', a.half, { ...a, unit: 4, wide: false }); table.set(-(0x1000 + pp * 0x100 + 0x2a), { form: 'dvg', name: 'vfromint8', ...b, unit: 8 });
  for (const [op, round] of [[0x2c, false], [0x2d, true]]) put(1, pp, op, 'Gm', 'vtoint', null, { whole: (e, it) => {
    const g = it.W ? 8 : 4, type = f ? 0x7c : 0x7d, name = 'float' + f;
    low(e, it.args[1], f ? 8 : 4); if (round) e.simd(f ? 0x94 : 0x6a); e.simd(f ? 0x21 : 0x1f, 0).set(name, type);
    // f64 holds every number that is compared here.
    const wide = () => { e.get(name, type); if (!f) e.op(0xbb); };
    e.get(name, type).op(0xfc, (g === 8 ? 4 : 0) + (f ? 2 : 0)); if (g === 4) e.op(0xad);
    e.i64(g === 8 ? -(2n ** 63n) : 0x80000000n); wide();
    e.op(0x44, ...new Uint8Array(new Float64Array([g === 8 ? 2 ** 63 : 2 ** 31]).buffer)).op(0x63, 0x1b).set('r'); e.write(it.args[0], g, 'r');
  } });
}
for (const f of [0, 1]) for (const op of [0x2e, 0x2f]) put(1, f, op, 'dm', 'vcompare', null, { reads: true, flags: 3, whole: (e, it) => {
  const type = f ? 0x7c : 0x7d, get = f ? 0x21 : 0x1f, [eq, ne, lt, gt, le, ge] = f ? [0x61, 0x62, 0x63, 0x64, 0x65, 0x66] : [0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x60];
  const a = 'x' + f, b = 'y' + f, by = (code) => e.get(a, type).get(b, type).op(code);
  local(e, 'l' + it.args[0].r).simd(get, 0).set(a, type); low(e, it.args[1], f ? 8 : 4).simd(get, 0).set(b, type);
  if (it.live & 1) { by(lt); by(gt); e.op(0x72, 0x45).setFlag(1); }
  if (it.live & 2) { by(ge); e.op(0x45).setFlag(2); }
  if (it.live & 16) { e.get(a, type).get(a, type).op(ne).get(b, type).get(b, type).op(ne, 0x72).setFlag(16); }
  for (const bit of [4, 8, 32]) if (it.live & bit) e.i32(0).setFlag(bit);
} });

/* a * b + c, rounded once. */
for (const [high, order] of [[0x90, [0, 2, 1]], [0xa0, [1, 0, 2]], [0xb0, [1, 2, 0]]])
  for (const [lowOp, minusProduct, minusSum] of [[8, 0, 0], [10, 0, 1], [12, 1, 0], [14, 1, 1], [6, 0, 2], [7, 0, 3]]) {
    const NAMES = ['a', 'b', 'c'];
    const parts = (e, it, h, alone) => order.forEach((n, i) => {
      const a = it.args[n];
      alone && n === 2 ? low(e, a, 4) : e.lane(a, h, alone ? 16 : it.size);
      if (i === 0 && minusProduct || i === 2 && minusSum === 1) e.simd(0xe1);
      // Every other lane is taken away: the even ones for 6, and the odd ones for 7.
      if (i === 2 && minusSum > 1) { constant(e, [...Array(16)].map((_, k) => k % 4 === 3 && Math.floor(k / 4) % 2 === minusSum - 2 ? 0x80 : 0)); e.simd(0x51); }
      e.set('m' + NAMES[i], V128);
    });
    table.set(0x2100 + high + lowOp, { form: 'dvm', name: 'vfma', wide: false, reads0: true, half: (e, it, h) => { parts(e, it, h, false); fma(e, 4); } });
    if (minusSum < 2) table.set(0x2100 + high + lowOp + 1, { form: 'dvm', name: 'vfmas', wide: false, reads0: true,
      before: (e, it) => { parts(e, it, 0, true); e.lane(it.args[0], 0, 16); fma(e, 2); shuffle(e, units(4, [4, 1, 2, 3])); e.set('v2', V128); }, half: (e, it, h) => h ? e.zeroV() : local(e, 'v2') });
  }

// The same for 64-bit numbers, one lane at a time through the helper `fused64`.
for (const [high, order] of [[0x90, [0, 2, 1]], [0xa0, [1, 0, 2]], [0xb0, [1, 2, 0]]])
  for (const [op, minusProduct, minusSum] of [[8, 0, 0], [10, 0, 1], [12, 1, 0], [14, 1, 1]]) {
    const lane = (e, it, h, i) => {
      order.forEach((n, k) => { it.args[n].kind === 'mem' ? low(e, { ...it.args[n], disp: it.args[n].disp + 16 * h + 8 * i }, 8).simd(0x21, 0) : local(e, (h ? 'h' : 'l') + it.args[n].r).simd(0x21, i); if (k === 0 && minusProduct || k === 2 && minusSum) e.op(0x9a); });
      e.op(0x10, ...uleb(e.program.helper('fused64')));
    };
    const packed = (e, it, h) => { if (h && it.size === 16) return e.zeroV(); lane(e, it, h, 0); e.simd(0x14); lane(e, it, h, 1); e.simd(0x22, 1); };
    table.set(-(0x2100 + high + op), { form: 'dvm', name: 'vfma64', half: packed });
    table.set(-(0x2100 + high + op + 1), { form: 'dvm', name: 'vfma64s', half: (e, it, h) => { if (h) return e.zeroV(); local(e, 'l' + it.args[0].r); lane(e, it, 0, 0); e.simd(0x22, 0); } });
  }

// Two 24-bit numbers have an exact product in 53 bits. The sum is rounded to 53 bits and then to 24, which
// differs from rounding once only if the first result lies in the middle of two floats, or is below the
// normal ones. Those go through the helper `fused`, which is exact.
function fma(e, lanes) {
  const wide = (name, h) => { local(e, name); if (h) { local(e, name); shuffle(e, units(8, [1, 1])); } return e.simd(0x5f); };
  const count = lanes / 2;
  for (let h = 0; h < count; h++) { wide('ma', h); wide('mb', h); e.simd(0xf2); wide('mc', h); e.simd(0xf0).set('s' + h, V128); }
  for (let h = 0; h < count; h++) {
    local(e, 's' + h); fill(e, 8, 0x1fffffffn); e.simd(0x4e); fill(e, 8, 0x10000000n); e.simd(0xd6);
    local(e, 's' + h).simd(0xec); fill(e, 8, 0x3810000000000000n); e.simd(0x49); local(e, 's' + h).zeroV().simd(0x48).simd(0x4e).simd(0x50);
    if (h) e.simd(0x50);
  }
  e.simd(0x53).op(0x04, V128); e.depth++;
  local(e, 'ma'); local(e, 'mb'); local(e, 'mc'); e.op(0x10, ...uleb(e.program.helper('fused')));
  e.op(0x05);
  local(e, 's0').simd(0x5e); if (count > 1) { local(e, 's1').simd(0x5e); shuffle(e, units(8, [0, 2])); }
  e.close();
}

// (a, b, c) of four floats. A sum in 53 bits that lost something is made odd, so that the second rounding
// sees it (Boldo and Melquiond, "Emulation of FMA and correctly rounded sums").
export function fused() {
  const out = [], op = (...b) => out.push(...b), simd = (code, ...rest) => op(0xfd, ...uleb(code), ...rest), get = (n) => op(0x20, n), set = (n) => op(0x21, n);
  const zero = () => simd(0x0c, ...Array(16).fill(0));
  const P = 3, C = 4, S = 5, B = 6, E = 7;
  for (const h of [0, 1]) {
    const wide = (n) => { get(n); if (h) { get(n); simd(0x0d, ...units(8, [1, 1])); } simd(0x5f); };
    wide(0); wide(1); simd(0xf2); set(P); wide(2); set(C);
    get(P); get(C); simd(0xf0); set(S);
    get(S); get(P); simd(0xf1); set(B);
    get(P); get(S); get(B); simd(0xf1); simd(0xf1); get(C); get(B); simd(0xf1); simd(0xf0); set(E);
    // One step towards what was lost, where the sum is even.
    get(S);
    get(E); get(S); simd(0x51); op(0x41, 63); simd(0xcc); simd(0x0c, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0); simd(0x50);
    get(E); zero(); simd(0x49); get(E); zero(); simd(0x4a); simd(0x50); simd(0x4e);
    get(S); simd(0x0c, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0); simd(0x4e); simd(0x0c, ...Array(16).fill(255)); simd(0xce); simd(0x4e);
    simd(0xce); simd(0x5e);
  }
  simd(0x0d, ...units(8, [0, 2]));
  return { type: 6, bytes: [1, 5, V128, ...out, 0x0b] };
}

// (a, b, c) of one 64-bit float each, by the same paper's algorithm 5. The product and the sums are pairs of
// numbers that hold them exactly. Stops at products that are too large or too small for that.
export function fused64() {
  const names = ['a', 'b', 'c'], out = [];
  const F = { '+': 0xa0, '-': 0xa1, '*': 0xa2 };
  const local = (n) => { if (!names.includes(n)) names.push(n); return names.indexOf(n); };
  const push = (x) => typeof x === 'number' ? out.push(0x44, ...new Uint8Array(new Float64Array([x]).buffer)) : Array.isArray(x) ? (push(x[1]), push(x[2]), out.push(F[x[0]])) : out.push(0x20, local(x));
  const set = (n, x) => { push(x); out.push(0x21, local(n)); };
  const sum = (high, rest, a, b) => { set(high, ['+', a, b]); set('w', ['-', high, a]); set(rest, ['+', ['-', a, ['-', high, 'w']], ['-', b, 'w']]); };
  const split = (n) => { set('w', ['*', n, 134217729]); set(n + '1', ['-', 'w', ['-', 'w', n]]); set(n + '2', ['-', n, n + '1']); };
  const size = (n) => { push(n); out.push(0x99); };
  set('p', ['*', 'a', 'b']);
  // Zeros and what is not finite need no care.
  push('a'); push(0); out.push(0x61); push('b'); push(0); out.push(0x61, 0x72);
  for (const n of ['a', 'b', 'c']) { size(n); push(Infinity); out.push(0x63, 0x45, 0x72); }
  out.push(0x04, 0x40); push(['+', 'p', 'c']); out.push(0x0f, 0x0b);
  size('a'); push(2 ** 990); out.push(0x64); size('b'); push(2 ** 990); out.push(0x64, 0x72); size('p'); push(2 ** 1000); out.push(0x64, 0x72); size('c'); push(2 ** 1000); out.push(0x64, 0x72); size('p'); push(2 ** -900); out.push(0x63, 0x72);
  out.push(0x04, 0x40, 0x00, 0x0b);
  split('a'); split('b');
  set('q', ['-', ['*', 'a2', 'b2'], ['-', ['-', ['-', 'p', ['*', 'a1', 'b1']], ['*', 'a2', 'b1']], ['*', 'a1', 'b2']]]);
  sum('t', 'u', 'c', 'q'); sum('v', 'x', 'p', 't'); sum('s', 'e', 'u', 'x');
  // The last sum, made odd if it lost something.
  push('e'); push(0); out.push(0x62); push('s'); out.push(0xbd, 0x42, 1, 0x83, 0x50, 0x71, 0x04, 0x40);
  push('s'); out.push(0xbd); push('e'); out.push(0xbd); push('s'); out.push(0xbd, 0x85, 0x42, 63, 0x87, 0x42, 1, 0x84, 0x7c, 0xbf, 0x21, local('s'), 0x0b);
  push(['+', 'v', 's']);
  return { type: 7, bytes: [1, names.length - 3, 0x7c, ...out, 0x0b] };
}

export function emit(e, it) {
  const { entry } = it;
  if (entry.whole) return entry.whole(e, it);
  entry.before?.(e, it);
  e.each(it, it.args[0], (h) => entry.half(e, it, h));
}
