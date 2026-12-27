// Turns an x86-64 program that Rattle compiled into one WebAssembly module, before it runs.
//
// Every machine function becomes one WebAssembly function that works on the same stack, data and registers.
// Registers are locals inside a function and globals between functions. A program that waits for input has
// to give the browser its thread back, so the host ends all running calls there. Nothing is lost, because
// the stack and the return addresses on it are in memory. Functions that can be waiting have a second form,
// which starts after any of their calls.
import { readElf, analyse } from './program.js';
import { emit, fused, fused64 } from './vectors.js';

export const BASE = 0x10000;
const I32 = 0x7f, I64 = 0x7e, V128 = 0x7b;
const AX = 0, CX = 1, DX = 2, SP = 4;
// Flags. L is SF != OF, which is "less" after a comparison.
const Z = 1, C = 2, S = 4, O = 8, P = 16, L = 32, ALL = 63;

const u = (n) => { const out = []; n >>>= 0; do { const b = n & 127; n >>>= 7; out.push(n ? b | 128 : b); } while (n); return out; };
const s64 = (n) => { const out = []; n = BigInt.asIntN(64, BigInt(n)); for (;;) { const b = Number(n & 127n); n >>= 7n; if (n === 0n && !(b & 64) || n === -1n && b & 64) return out.push(b), out; out.push(b | 128); } };

/* ---- Which flags matter ---- */

const COND_USES = [O, C, Z, C | Z, S, P, L, L | Z];

function flagsOf(it) {
  const n = it.args[1]?.kind === 'imm' ? Number(it.args[1].v) & (it.size === 8 ? 63 : 31) : -1;
  if (it.entry) return it.entry.flags ? [ALL, 0] : [0, 0];
  switch (it.op) {
    case 'add': case 'sub': case 'cmp': case 'neg': case 'xadd': case 'cmpxchg':
    case 'and': case 'or': case 'xor': case 'test': return [ALL, 0];
    case 'adc': case 'sbb': return [ALL, C];
    case 'inc': case 'dec': return [ALL & ~C, 0];
    case 'shl': case 'shr': case 'sar': return n === 0 ? [0, 0] : n > 0 ? [ALL, 0] : [0, 0, ALL];
    case 'rol': case 'ror': return n > 0 ? [C | O | L, 0] : [0, 0, n < 0 ? C | O | L : 0];
    case 'imul': case 'imul3': case 'imul1': case 'mul': return [ALL, 0];
    case 'bt': case 'bts': case 'btr': case 'btc': return [C, 0];
    case 'popcnt': case 'tzcnt': case 'lzcnt': case 'andn': case 'blsr': case 'blsi': case 'blsmsk': case 'bzhi': return [ALL, 0];
    case 'jcc': case 'set': case 'cmov': return [0, COND_USES[it.cond >> 1]];
    // Rattle's functions neither take nor return flags.
    case 'call': case 'callr': case 'syscall': case 'ret': case 'div': case 'idiv': return [ALL, 0];
  }
  return [0, 0];
}

function markFlags(blocks, next) {
  const enter = new Map(blocks.map((b) => [b.start, 0]));
  for (let changed = true; changed;) {
    changed = false;
    for (let i = blocks.length; i--;) {
      const b = blocks[i];
      let live = 0;
      for (const to of next(b)) live |= enter.get(to) ?? 0;
      for (let k = b.code.length; k--;) {
        const it = b.code[k], [kills, uses, may = 0] = it.flags ??= flagsOf(it);
        it.live = live & (kills | may);
        live = live & ~kills | uses;
        if (it.live && /^(call|callr|syscall|div|idiv)$/.test(it.op)) throw new Error('flags read after a call');
      }
      if (live !== enter.get(b.start)) { enter.set(b.start, live); changed = true; }
    }
  }
}

/* ---- Which registers matter ---- */

// Registers have numbers: 0 to 15 are the general ones, and then come the lower and the upper halves of the
// vector ones. A WebAssembly global has the same number.
const NAMES = [...Array(48).keys()].map((n) => 'rlh'[n >> 4] + (n & 15)), EVERY = NAMES.map((_, n) => n);

// Which registers a function's own code reads or writes.
function registersOf(f) {
  const touched = new Set([SP]), written = new Set([SP]);
  const read = (n) => touched.add(n), write = (n) => { touched.add(n); written.add(n); };
  for (const b of f.blocks) for (const it of b.code) {
    // The older vector instructions, and those that only write a general register, leave the upper halves alone.
    const vector = (n, act) => { act(16 + n); if (!it.old) act(32 + n); };
    it.args.forEach((a, i) => {
      if (!a) return;
      if (a.kind === 'mem') { if (a.base >= 0) read(a.base); if (a.index >= 0) a.isVector ? vector(a.index, read) : read(a.index); }
      if (a.kind === 'reg' || a.kind === 'high') (i === 0 && !/^(cmp|test|push|bt|callr|jmpr|mul|imul1|div|idiv)$/.test(it.op) || /^(xchg|xadd|mulx)$/.test(it.op) ? write : read)(a.r);
      if (a.kind === 'x') vector(a.r, i === 0 || it.op === 'vgather' ? write : read);
    });
    if (it.index >= 0) read(it.index);
    if (/^(mul|imul1|div|idiv|signs|mulx|extend|cmpxchg)$/.test(it.op)) { write(AX); write(DX); }
    if (/^(movs|stos)$/.test(it.op)) { write(AX); write(CX); write(6); write(7); }
    if (it.op === 'syscall') for (const n of [0, 1, 2, 6, 7, 8, 9, 10, 11]) write(n);
  }
  return { touched, written };
}

// The same with everything that it calls. Through a pointer, that can be anything.
function reach(functions) {
  const by = new Map(functions.map((f) => [f.start, f]));
  for (const f of functions) {
    f.registers = registersOf(f);
    const { touched, written } = f.registers, code = f.blocks.flatMap((b) => b.code);
    f.calls = [...new Set(code.filter((it) => (it.op === 'call' || it.op === 'jmp' || it.op === 'jcc') && it.to !== f.start && by.has(it.to)).map((it) => it.to))].map((at) => by.get(at));
    const isOpen = code.some((it) => it.op === 'callr' || it.op === 'syscall' || it.op === 'jmpr' && !it.targets);
    f.touches = new Set(isOpen ? EVERY : touched);
    f.writes = new Set(isOpen ? EVERY : written);
    if (code.some((it) => it.op === 'vzeroupper')) for (let n = 32; n < 48; n++) { f.touches.add(n); f.writes.add(n); }
  }
  const callers = new Map(functions.map((f) => [f, []]));
  for (const f of functions) for (const to of f.calls) callers.get(to).push(f);
  const work = [...functions], waiting = new Set(work);
  while (work.length) {
    const f = work.pop();
    waiting.delete(f);
    for (const g of callers.get(f)) {
      const before = g.touches.size + g.writes.size;
      for (const n of f.touches) g.touches.add(n);
      for (const n of f.writes) g.writes.add(n);
      if (g.touches.size + g.writes.size !== before && !waiting.has(g)) { waiting.add(g); work.push(g); }
    }
  }
}

/* ---- One function ---- */

const LOADS = { 1: 0x31, 2: 0x33, 4: 0x35, 8: 0x29 }, SIGNED = { 1: 0x30, 2: 0x32, 4: 0x34 }, STORES = { 1: 0x3c, 2: 0x3d, 4: 0x3e, 8: 0x37 };
const MASK = { 1: 0xffn, 2: 0xffffn, 4: 0xffffffffn };

class Emitter {
  constructor(program, f, middles) {
    this.program = program; this.f = f; this.middles = middles;
    this.out = []; this.depth = 0; this.params = middles ? 1 : 0;
    this.types = [];
    this.names = new Map();
    const { touched, written } = f.registers;
    this.touched = touched; this.written = written;
    for (const n of touched) this.local(NAMES[n], n < 16 ? I64 : V128);
  }
  local(name, type) {
    let n = this.names.get(name);
    if (n === undefined) { n = this.params + this.types.length; this.types.push(type); this.names.set(name, n); }
    return n;
  }
  op(...bytes) { for (const b of bytes) this.out.push(b); return this; }
  simd(code, ...rest) { return this.op(0xfd, ...u(code), ...rest); }
  get(name, type = I64) { return this.op(0x20, ...u(this.local(name, type))); }
  set(name, type = I64) { return this.op(0x21, ...u(this.local(name, type))); }
  tee(name, type = I64) { return this.op(0x22, ...u(this.local(name, type))); }
  i64(n) { return this.op(0x42, ...s64(n)); }
  i32(n) { return this.op(0x41, ...s64(n | 0)); }
  zeroV() { return this.simd(0x0c, ...new Array(16).fill(0)); }
  open(kind) { this.op(kind, 0x40); return this.depth++; }
  close() { this.op(0x0b); this.depth--; }
  br(label, code = 0x0c) { this.op(code, ...u(this.depth - 1 - label)); }

  // Written registers go to the globals, and come back. `which` says which ones the other side cares about.
  save(which = null) { for (const n of this.written) if (!which || which.has(n)) this.get(NAMES[n], n < 16 ? I64 : V128).op(0x24, ...u(n)); }
  load(which = null) { for (const n of this.touched) if (!which || which.has(n)) this.op(0x23, ...u(n)).set(NAMES[n], n < 16 ? I64 : V128); }

  /* Memory. Leaves an i32 on the stack and returns the offset that goes into the instruction. */
  address(m) {
    const disp = m.disp + (m.fixed ? BASE : 0);
    if (m.base < 0 && m.index < 0) { this.i32(disp); return 0; }
    if (m.base >= 0) this.get('r' + m.base).op(0xa7);
    if (m.index >= 0) {
      this.get('r' + m.index).op(0xa7);
      if (m.scale) this.i32(m.scale).op(0x74);
      if (m.base >= 0) this.op(0x6a);
    }
    if (disp >= 0) return disp;
    this.i32(disp).op(0x6a);
    return 0;
  }
  full(m) {
    const disp = m.disp + (m.fixed ? BASE : 0);
    let any = false;
    if (m.base >= 0) { this.get('r' + m.base); any = true; }
    if (m.index >= 0) { this.get('r' + m.index); if (m.scale) this.i64(m.scale).op(0x86); if (any) this.op(0x7c); any = true; }
    if (disp || !any) { this.i64(disp); if (any) this.op(0x7c); }
  }
  // Puts an operand on the stack as an i64, with zeros above its size.
  read(a, s, signed = false) {
    if (a.kind === 'imm') return this.i64(s === 8 ? a.v : signed ? BigInt(a.v) : BigInt(a.v) & MASK[s]);
    if (a.kind === 'mem') { const at = this.address(a); return this.op(signed && s < 8 ? SIGNED[s] : LOADS[s], 0, ...u(at)); }
    this.get('r' + a.r);
    if (a.kind === 'high') this.i64(8).op(0x88);
    return this.fit(s, signed);
  }
  fit(s, signed = false) {
    if (s === 8) return this;
    if (signed) return this.op({ 1: 0xc2, 2: 0xc3, 4: 0xc4 }[s]);
    if (s === 4) return this.op(0xa7, 0xad);
    return this.i64(MASK[s]).op(0x83);
  }
  // Writes local `from`, which has zeros above its size.
  write(a, s, from) {
    if (a.kind === 'mem') { const at = this.address(a); return this.get(from).op(STORES[s], 0, ...u(at)); }
    const r = 'r' + a.r;
    if (s >= 4) return this.get(from).set(r);
    const shift = a.kind === 'high' ? 8 : 0;
    this.get(r).i64(~(MASK[s] << BigInt(shift))).op(0x83).get(from);
    if (shift) this.i64(shift).op(0x86);
    return this.op(0x84).set(r);
  }
  sign(s) { if (s < 8) this.fit(s, true); return this.i64(0).op(0x53); }

  flag(bit) { return this.get('f' + bit, I32); }
  setFlag(bit) { return this.set('f' + bit, I32); }
  // Flags from locals a, b and r. `kind` is add, sub or logic.
  setFlags(live, s, kind, borrow = false) {
    const a = 'a', b = 'b', r = 'r';
    if (live & Z) (kind === 'sub' && !borrow ? this.get(a).get(b).op(0x51) : this.get(r).op(0x50)).setFlag(Z);
    if (live & C) {
      if (kind === 'logic') this.i32(0);
      else if (kind === 'sub') { this.get(a).get(b).op(0x54); if (borrow) this.get(a).get(b).op(0x51).get('borrow', I32).op(0x71, 0x72); }
      else { this.get(r).get(a).op(0x54); if (borrow) this.get(r).get(a).op(0x51).get('borrow', I32).op(0x71, 0x72); }
      this.setFlag(C);
    }
    if (live & S) this.get(r).sign(s).setFlag(S);
    if (live & P) this.get(r).i64(255).op(0x83, 0x7b, 0xa7).i32(1).op(0x71, 0x45).setFlag(P);
    const over = () => {
      if (kind === 'sub') this.get(a).get(b).op(0x85).get(a).get(r).op(0x85, 0x83);
      else this.get(a).get(r).op(0x85).get(b).get(r).op(0x85, 0x83);
    };
    if (live & O) (kind === 'logic' ? this.i32(0) : (over(), this.sign(s))).setFlag(O);
    if (live & L) {
      if (kind === 'logic') this.get(r).sign(s);
      else if (kind === 'sub' && !borrow) { this.get(a).fit(s, true).get(b).fit(s, true).op(0x53); } else { over(); this.get(r).op(0x85).sign(s); }
      this.setFlag(L);
    }
  }
  condition(cond) {
    const k = cond >> 1;
    if (k === 0) this.flag(O);
    if (k === 1) this.flag(C);
    if (k === 2) this.flag(Z);
    if (k === 3) this.flag(C).flag(Z).op(0x72);
    if (k === 4) this.flag(S);
    if (k === 5) this.flag(P);
    if (k === 6) this.flag(L);
    if (k === 7) this.flag(L).flag(Z).op(0x72);
    if (cond & 1) this.op(0x45);
  }

  /* Calls */
  push() { this.get('r4').i64(8).op(0x7d).set('r4'); }
  callTo(it) {
    if (it.op === 'callr') this.read(it.args[0], 8).set('to');
    this.push();
    this.get('r4').op(0xa7).i64(BASE + it.next).op(0x37, 0, 0);
    // If the program can wait in there, the globals have to be complete: this function then goes on from them.
    const to = it.op === 'call' ? this.program.at(it.to) : null;
    this.save(to && !to.isWaiting ? to.touches : null);
    if (to) this.op(0x10, ...u(this.program.indexOf(it.to))); else this.through();
    this.load(to?.writes);
  }
  through() { this.get('to').op(0xa7).i32(BASE + this.program.elf.text).op(0x6b).op(0x11, 0, 0); }
  tail(to) { this.save(); this.op(0x10, ...u(this.program.indexOf(to))).op(0x0f); }

  /* Vectors */
  lane(a, half, L) {
    if (a.kind === 'mem') {
      if (half && L === 16) return this.zeroV();
      const at = this.address(a);
      return this.simd(0, 0, ...u(at + 16 * half));
    }
    return this.get((half ? 'h' : 'l') + a.r, V128);
  }
  each(it, d, body) {
    const wide = it.size === 32;
    body(0); this.set('v0', V128);
    if (wide) { body(1); this.set('v1', V128); }
    this.get('v0', V128).set('l' + d.r, V128);
    if (it.old) return;
    wide ? this.get('v1', V128) : this.zeroV();
    this.set('h' + d.r, V128);
  }

  instruction(it) {
    const { op, size: s, args: [d, a, b], live = 0 } = it;
    const same = d && a && d.kind === 'reg' && a.kind === 'reg' && d.r === a.r;
    switch (op) {
      case 'nop': return;
      case 'mov': this.read(a, s).set('r'); return this.write(d, s, 'r');
      case 'movzx': this.read(a, it.from).set('r'); return this.write(d, s, 'r');
      case 'movsx': this.read(a, it.from, true).fit(s).set('r'); return this.write(d, s, 'r');
      case 'lea': this.full(a); this.fit(s).set('r'); return this.write(d, s, 'r');
      case 'xchg': this.read(d, s).set('a').read(a, s).set('b'); this.write(d, s, 'b'); return this.write(a, s, 'a');
      case 'push': this.read(d, 8).set('r'); this.push(); return this.get('r4').op(0xa7).get('r').op(0x37, 0, 0);
      case 'pop': this.get('r4').op(0xa7, 0x29, 0, 0).set('r').get('r4').i64(8).op(0x7c).set('r4'); return this.write(d, 8, 'r');
      case 'add': case 'sub': case 'cmp': case 'and': case 'or': case 'xor': case 'test': case 'adc': case 'sbb': {
        const carry = op === 'adc' || op === 'sbb', kind = op === 'add' || op === 'adc' ? 'add' : op === 'sub' || op === 'cmp' || op === 'sbb' ? 'sub' : 'logic';
        if (op === 'xor' && same) this.i64(0).set('a').i64(0).set('b').i64(0).set('r');
        else {
          if (carry) this.flag(C).set('borrow', I32);
          this.read(d, s).set('a').read(a, s).set('b');
          if (op !== 'cmp' || live & ~(Z | C | L)) {
            this.get('a').get('b').op({ add: 0x7c, adc: 0x7c, sub: 0x7d, cmp: 0x7d, sbb: 0x7d, and: 0x83, test: 0x83, or: 0x84, xor: 0x85 }[op]);
            if (carry) this.get('borrow', I32).op(0xad, kind === 'add' ? 0x7c : 0x7d);
            if (kind !== 'logic') this.fit(s);
            this.set('r');
          }
        }
        this.setFlags(live, s, kind, carry);
        if (op !== 'cmp' && op !== 'test') this.write(d, s, 'r');
        return;
      }
      case 'inc': case 'dec':
        this.read(d, s).set('a').i64(1).set('b').get('a').i64(1).op(op === 'inc' ? 0x7c : 0x7d).fit(s).set('r');
        this.setFlags(live, s, op === 'inc' ? 'add' : 'sub');
        return this.write(d, s, 'r');
      case 'neg':
        this.i64(0).set('a').read(d, s).set('b').get('a').get('b').op(0x7d).fit(s).set('r');
        this.setFlags(live, s, 'sub');
        return this.write(d, s, 'r');
      case 'not': this.read(d, s).i64(-1).op(0x85).fit(s).set('r'); return this.write(d, s, 'r');
      case 'shl': case 'shr': case 'sar': {
        const fixed = a.kind === 'imm', bits = 8 * s, mask = s === 8 ? 63 : 31, n = fixed ? Number(a.v) & mask : 0;
        if (fixed && !n) return s === 4 && d.kind === 'reg' ? (this.read(d, 4).set('r'), this.write(d, 4, 'r')) : undefined;
        if (live & (O | L) && !(fixed && (op === 'sar' || n === 1))) throw new Error('overflow after a shift');
        this.read(d, s, op === 'sar').set('a');
        fixed ? this.i64(n) : this.read(a, 8).i64(mask).op(0x83);
        this.set('b').get('a').get('b').op({ shl: 0x86, shr: 0x88, sar: 0x87 }[op]).fit(s).set('r');
        const flags = () => {
          this.setFlags(live & (Z | S | P), s, 'logic');
          if (live & C) { this.get('a'); if (op === 'shl') this.i64(bits).get('b').op(0x7d); else this.get('b').i64(1).op(0x7d); this.op(0x88).i64(1).op(0x83, 0xa7).setFlag(C); }
          if (live & (O | L)) {
            if (op === 'sar') this.i32(0);
            else if (op === 'shr') this.get('a').sign(s);
            else this.get('a').get('r').op(0x85).sign(s);
            this.set('over', I32);
            if (live & O) this.get('over', I32).setFlag(O);
            if (live & L) this.get('r').sign(s).get('over', I32).op(0x73).setFlag(L);
          }
        };
        if (live && !fixed) { this.get('b').op(0x50, 0x45); this.open(0x04); flags(); this.close(); } else if (live) flags();
        return this.write(d, s, 'r');
      }
      case 'rol': case 'ror': {
        if (live) throw new Error('flags after a rotation');
        if (s < 4) {
          const n = Number(a.v) & (8 * s - 1), left = op === 'rol' ? n : (8 * s - n) & (8 * s - 1);
          if (a.kind !== 'imm') throw new Error('unknown rotation');
          this.read(d, s).set('a').get('a').i64(left).op(0x86).get('a').i64(8 * s - left).op(0x88, 0x84).fit(s).set('r');
        } else if (s === 4) this.read(d, 4).op(0xa7).read(a, 8).op(0xa7, op === 'rol' ? 0x77 : 0x78, 0xad).set('r');
        else this.read(d, 8).read(a, 8).op(op === 'rol' ? 0x89 : 0x8a).set('r');
        return this.write(d, s, 'r');
      }
      case 'rorx':
        if (s === 4) this.read(a, 4).op(0xa7).i32(Number(b.v)).op(0x78, 0xad); else this.read(a, 8).i64(b.v).op(0x8a);
        this.set('r'); return this.write(d, s, 'r');
      case 'shlx': case 'shrx': case 'sarx':
        this.read(a, s, op === 'sarx').read(b, 8).i64(s === 8 ? 63 : 31).op(0x83, { shlx: 0x86, shrx: 0x88, sarx: 0x87 }[op]).fit(s).set('r');
        return this.write(d, s, 'r');
      case 'imul': case 'imul3': {
        const [x, y] = op === 'imul' ? [d, a] : [a, b];
        if (live & (Z | S | P)) throw new Error('unknown flags after a multiplication');
        this.read(x, s, true).set('a').read(y, s, true).set('b').get('a').get('b').op(0x7e).set('r');
        if (live) {
          if (s === 8) this.get('a').get('b').op(0x10, ...u(this.program.helper('mulhs'))).get('r').i64(63).op(0x87, 0x52);
          else this.get('r').get('r').fit(s, true).op(0x52);
          this.set('over', I32);
          if (live & L) throw new Error('unknown flags after a multiplication');
          if (live & O) this.get('over', I32).setFlag(O);
          if (live & C) this.get('over', I32).setFlag(C);
        }
        this.get('r').fit(s).set('r');
        return this.write(d, s, 'r');
      }
      case 'mul': case 'imul1': case 'mulx': {
        const signed = op === 'imul1', by = op === 'mulx' ? b : d;
        if (s < 4 || live & ~(C | O)) throw new Error('unknown multiplication');
        this.get('r' + (op === 'mulx' ? DX : AX)).fit(s, signed).set('a').read(by, s, signed).set('b').get('a').get('b').op(0x7e).set('r');
        if (s === 8) this.get('a').get('b').op(0x10, ...u(this.program.helper(signed ? 'mulhs' : 'mulhu'))).set('t');
        else this.get('r').i64(32).op(0x88).set('t').get('r').fit(4).set('r');
        if (live) {
          signed ? this.get('t').fit(s, true).get('r').fit(s, true).i64(63).op(0x87, 0x52) : this.get('t').op(0x50, 0x45);
          this.set('over', I32);
          if (live & O) this.get('over', I32).setFlag(O);
          if (live & C) this.get('over', I32).setFlag(C);
        }
        if (op === 'mulx') { this.write(a, s, 'r'); return this.write(d, s, 't'); }
        this.get('r').set('r0');
        return this.get('t').set('r2');
      }
      case 'div': case 'idiv': {
        if (s < 4) throw new Error('unknown division');
        const signed = op === 'idiv';
        this.read(d, s, signed).set('b');
        if (s === 8) {
          this.get('r2').get('r0').get('b').op(0x10, ...u(this.program.helper(signed ? 'idiv' : 'div'))).set('r');
          this.get('r0').get('r').get('b').op(0x7e, 0x7d).set('r2');
          return this.get('r').set('r0');
        }
        this.get('r2').i64(32).op(0x86).get('r0').fit(4).op(0x84).set('a');
        this.get('a').get('b').op(signed ? 0x7f : 0x80).set('r');
        // x86 stops when the quotient doesn't fit.
        this.get('r').get('r').fit(4, signed).op(0x52); this.open(0x04); this.op(0); this.close();
        this.get('a').get('b').op(signed ? 0x81 : 0x82).fit(4).set('r2');
        return this.get('r').fit(4).set('r0');
      }
      case 'extend': return this.get('r0').fit(s / 2, true).fit(s).set('r').write({ kind: 'reg', r: AX }, s, 'r');
      case 'signs': return this.get('r0').fit(s, true).i64(63).op(0x87).fit(s).set('r').write({ kind: 'reg', r: DX }, s, 'r');
      case 'bswap':
        this.read(d, 8).set('a').get('a').i64(8).op(0x88).i64(0x00ff00ff00ff00ffn).op(0x83).get('a').i64(0x00ff00ff00ff00ffn).op(0x83).i64(8).op(0x86, 0x84).set('a');
        this.get('a').i64(16).op(0x88).i64(0x0000ffff0000ffffn).op(0x83).get('a').i64(0x0000ffff0000ffffn).op(0x83).i64(16).op(0x86, 0x84).i64(32).op(0x89);
        if (s === 4) this.i64(32).op(0x88);
        this.set('r'); return this.write(d, s, 'r');
      case 'bt': case 'bts': case 'btr': case 'btc': {
        if (d.kind === 'mem' && a.kind !== 'imm') throw new Error('unknown bit test');
        this.read(d, s).set('a').read(a, s).i64(8 * s - 1).op(0x83).set('b');
        if (live & C) this.get('a').get('b').op(0x88).i64(1).op(0x83, 0xa7).setFlag(C);
        if (op === 'bt') return;
        this.get('a').i64(1).get('b').op(0x86);
        if (op === 'btr') this.i64(-1).op(0x85, 0x83); else this.op(op === 'bts' ? 0x84 : 0x85);
        this.set('r'); return this.write(d, s, 'r');
      }
      case 'popcnt': case 'tzcnt': case 'lzcnt':
        this.read(a, s).set('a').get('a');
        if (op === 'popcnt') this.op(0x7b);
        else if (op === 'tzcnt') { if (s < 8) this.i64(1n << BigInt(8 * s)).op(0x84); this.op(0x7a); } else { this.op(0x79); if (s < 8) this.i64(64 - 8 * s).op(0x7d); }
        this.set('r');
        if (live & Z) this.get(op === 'popcnt' ? 'a' : 'r').op(0x50).setFlag(Z);
        if (live & C) (op === 'popcnt' ? this.i32(0) : this.get('a').op(0x50)).setFlag(C);
        if (live & ~(Z | C)) throw new Error('unknown flags after a count');
        return this.write(d, s, 'r');
      case 'andn': this.read(a, s).i64(-1).op(0x85).read(b, s).op(0x83).set('r'); this.setFlags(live, s, 'logic'); return this.write(d, s, 'r');
      case 'blsr': case 'blsi': case 'blsmsk':
        this.read(a, s).set('a').get('a');
        if (op === 'blsi') this.i64(0).get('a').op(0x7d, 0x83); else this.get('a').i64(1).op(0x7d, op === 'blsr' ? 0x83 : 0x85);
        this.fit(s).set('r'); this.setFlags(live & ~C, s, 'logic');
        if (live & C) { this.get('a').op(0x50); if (op === 'blsi') this.op(0x45); this.setFlag(C); }
        return this.write(d, s, 'r');
      case 'bzhi':
        if (live) throw new Error('flags after bzhi');
        this.read(a, s).set('a').read(b, 1).set('b').get('a').get('a').i64(1).get('b').op(0x86).i64(1).op(0x7d, 0x83).get('b').i64(8 * s).op(0x5a, 0x1b).set('r');
        return this.write(d, s, 'r');
      case 'set': this.condition(it.cond); this.op(0xad).set('r'); return this.write(d, 1, 'r');
      case 'cmov': this.read(a, s).read(d, s); this.condition(it.cond); this.op(0x1b).set('r'); return this.write(d, s, 'r');
      case 'xadd':
        this.read(d, s).set('a').read(a, s).set('b').get('a').get('b').op(0x7c).fit(s).set('r');
        this.setFlags(live, s, 'add'); this.write(a, s, 'a'); return this.write(d, s, 'r');
      case 'cmpxchg':
        // One thread runs the program, so a locked instruction is an ordinary one.
        this.get('r0').fit(s).set('a').read(d, s).set('b').get('a').get('b').op(0x7d).fit(s).set('r').read(a, s).set('t');
        this.setFlags(live, s, 'sub');
        this.get('a').get('b').op(0x51); this.open(0x04); this.write(d, s, 't'); this.op(0x05); this.write({ kind: 'reg', r: AX }, s, 'b'); return this.close();
      case 'stos': case 'movs': {
        if (it.rep) { this.open(0x02); this.get('r1').op(0x50); this.br(this.depth - 1, 0x0d); }
        const loop = this.open(0x03);
        this.get('r7').op(0xa7);
        op === 'stos' ? this.get('r0') : this.get('r6').op(0xa7, LOADS[s], 0, 0);
        this.op(STORES[s], 0, 0).get('r7').i64(s).op(0x7c).set('r7');
        if (op === 'movs') this.get('r6').i64(s).op(0x7c).set('r6');
        if (it.rep) { this.get('r1').i64(1).op(0x7d).tee('r1').op(0x50, 0x45); this.br(loop, 0x0d); }
        this.close();
        if (it.rep) this.close();
        return;
      }
      case 'call': case 'callr': return this.callTo(it);
      case 'syscall':
        // The host finds where to go on in rcx, where the processor puts it too.
        this.i64(BASE + it.next).set('r1').i64(0x202).set('r11');
        this.save();
        this.get('r0').get('r7').get('r6').get('r2').get('r10').op(0x10, 0).set('r0');
        return;
    }
    if (it.entry) return emit(this, it);
    if (op[0] === 'v') return this.vector(it);
    throw new Error(`no translation for ${op}`);
  }
  vector(it) {
    const { op, size: s, args: [d, a, b] } = it;
    const two = { vand: 0x4e, vor: 0x50, vxor: 0x51, veq8: 0x23, veq16: 0x2d, veq32: 0x37, veq64: 0xd6, vsub8: 0x71, vadd8: 0x6e, vsub16: 0x91, vadd16: 0x8e, vsub32: 0xb1, vadd32: 0xae, vsub64: 0xd1, vadd64: 0xce, vmaxu8: 0x79, vminu8: 0x77, vgt8: 0x27 }[op];
    if (two) return this.each(it, d, (h) => { this.lane(a, h, s); this.lane(b, h, s); this.simd(two); });
    const clear = () => it.old ? undefined : this.zeroV().set('h' + d.r, V128);
    switch (op) {
      case 'vzeroupper':
        for (let r = 0; r < 16; r++) {
          if (this.touched.has(32 + r)) this.zeroV().set('h' + r, V128);
          this.zeroV().op(0x24, ...u(32 + r));
        }
        return;
      case 'vmov':
        if (d.kind === 'x') return this.each(it, d, (h) => this.lane(a, h, s));
        for (let h = 0; h < s / 16; h++) { const at = this.address(d); this.get((h ? 'h' : 'l') + a.r, V128).simd(0x0b, 0, ...u(at + 16 * h)); }
        return;
      case 'vload':
        if (a.kind === 'mem') { const at = this.address(a); this.simd(s === 8 ? 0x5d : 0x5c, 0, ...u(at)); } else this.i64(0).set('t').get('l' + a.r, V128).i64(0).simd(0x1e, 1);
        this.set('l' + d.r, V128); return clear();
      case 'vstore':
        if (d.kind !== 'mem') { this.get('l' + a.r, V128).i64(0).simd(0x1e, 1).set('l' + d.r, V128); return clear(); }
        { const at = this.address(d); return this.get('l' + a.r, V128).simd(0x1d, 0).op(STORES[s], 0, ...u(at)); }
      case 'vfromgpr':
        this.read(a, s).set('t').zeroV().get('t').simd(0x1e, 0).set('l' + d.r, V128);
        return clear();
      case 'vtogpr': this.get('l' + a.r, V128).simd(0x1d, 0).fit(s).set('r'); return this.write(d, s, 'r');
      case 'vandn': return this.each(it, d, (h) => { this.lane(b, h, s); this.lane(a, h, s); this.simd(0x4f); });
      case 'vmask8': case 'vmask64': {
        const code = op === 'vmask8' ? 0x64 : 0xc4;
        this.get('l' + a.r, V128).simd(code);
        if (s === 32) this.get('h' + a.r, V128).simd(code).i32(op === 'vmask8' ? 16 : 2).op(0x74, 0x72);
        this.op(0xad).set('r'); return this.write(d, 4, 'r');
      }
      case 'vshuf32': {
        const n = Number(b.v), order = [0, 1, 2, 3].flatMap((i) => [0, 1, 2, 3].map((k) => (n >> 2 * i & 3) * 4 + k));
        return this.each(it, d, (h) => { this.lane(a, h, s); this.zeroV(); this.simd(0x0d, ...order); });
      }
      case 'vunpacklo8': case 'vunpacklo16': case 'vunpacklo32': case 'vunpacklo64': case 'vunpackhi8': case 'vunpackhi16': case 'vunpackhi32': case 'vunpackhi64': {
        const unit = Number(op.slice(9)) / 8, first = op[7] === 'l' ? 0 : 8;
        const order = [...Array(16)].map((_, i) => first + (Math.floor(i / unit) % 2) * 16 + Math.floor(i / unit / 2) * unit + i % unit);
        return this.each(it, d, (h) => { this.lane(a, h, s); this.lane(b, h, s); this.simd(0x0d, ...order); });
      }
      case 'vsad': return this.each(it, d, (h) => {
        this.lane(a, h, s); this.lane(b, h, s); this.simd(0x73); this.lane(b, h, s); this.lane(a, h, s); this.simd(0x73).simd(0x50);
        // Sixteen differences to two sums.
        this.simd(0x7d).simd(0x7f).set('v2', V128).get('v2', V128).get('v2', V128).i32(32).simd(0xcd).simd(0xce).i64(0xffffffffn).simd(0x12).simd(0x4e);
      });
      case 'vshr16': case 'vshl16': case 'vshr32': case 'vshl32': case 'vshr64': case 'vshl64': {
        const bits = Number(op.slice(4)), n = Number(b.v);
        return this.each(it, d, (h) => n >= bits ? this.zeroV() : this.lane(a, h, s).i32(n).simd({ vshr16: 0x8d, vshl16: 0x8b, vshr32: 0xad, vshl32: 0xab, vshr64: 0xcd, vshl64: 0xcb }[op]));
      }
      case 'vbroadcast': {
        const unit = it.unit;
        if (a.kind === 'mem') { const at = this.address(a); this.simd({ 1: 7, 2: 8, 4: 9, 8: 10 }[unit], 0, ...u(at)); } else this.get('l' + a.r, V128).zeroV().simd(0x0d, ...[...Array(16)].map((_, i) => i % unit));
        this.set('v0', V128);
        return this.each(it, d, () => this.get('v0', V128));
      }
      case 'vperm64': {
        const n = Number(b.v);
        this.lane(a, 0, s); this.set('v2', V128); this.lane(a, 1, s); this.set('v3', V128);
        return this.each(it, d, (h) => {
          const order = [0, 1].flatMap((i) => { const q = n >> (2 * i + 4 * h) & 3; return [...Array(8)].map((_, k) => q * 8 + k); });
          this.get('v2', V128).get('v3', V128).simd(0x0d, ...order);
        });
      }
      case 'vinsert': {
        const high = Number(it.args[3].v) & 1;
        this.lane(b, 0, 16); this.set('v2', V128);
        return this.each(it, d, (h) => h === high ? this.get('v2', V128) : this.lane(a, h, 32));
      }
      case 'vextract': {
        this.get((Number(b.v) & 1 ? 'h' : 'l') + a.r, V128).set('v0', V128);
        if (d.kind === 'mem') { const at = this.address(d); return this.get('v0', V128).simd(0x0b, 0, ...u(at)); }
        this.get('v0', V128).set('l' + d.r, V128); return clear();
      }
    }
    throw new Error(`no translation for ${op}`);
  }

  /* Control */
  isHere(at) { return this.byStart.has(at); }
  next = (b) => {
    const last = b.code.at(-1), out = [];
    if (last.op === 'jcc') out.push(last.to, last.next);
    else if (last.op === 'jmp') out.push(last.to);
    else if (last.targets) out.push(...last.targets);
    else if (last.op !== 'ret' && last.op !== 'trap' && last.op !== 'jmpr') out.push(b.end);
    return out.filter((a) => this.isHere(a));
  };
  // The end of a block. `go` writes a jump to another block.
  finish(b, go) {
    const last = b.code.at(-1), to = (at) => this.isHere(at) ? go(at) : this.tail(at);
    if (last.op === 'jcc') { this.condition(last.cond); this.open(0x04); to(last.to); this.op(0x05); to(last.next); return this.close(); }
    if (last.op === 'jmp') return to(last.to);
    if (last.op === 'ret') { this.get('r4').i64(8).op(0x7c).set('r4'); this.save(); return this.op(0x0f); }
    if (last.op === 'trap') return this.op(0);
    if (last.op === 'jmpr' && !last.targets) { this.read(last.args[0], 8).set('to'); this.save(); this.through(); return this.op(0x0f); }
    if (last.op === 'jmpr') {
      const list = [...new Set(last.targets)], base = this.depth;
      for (let i = 0; i <= list.length; i++) this.open(0x02);
      this.get('r' + last.index).op(0xa7);
      if (last.step) this.i32(BASE + last.table).op(0x6b).i32(last.step).op(0x6e);
      this.op(0x0e, ...u(last.targets.length), ...last.targets.flatMap((t) => u(list.indexOf(t))), ...u(list.length));
      for (const t of list) { this.close(); to(t); }
      this.close(); this.op(0);
      return base;
    }
    return to(b.end);
  }
  body(b) { for (const it of b.code) if (it.op !== 'jcc' && it.op !== 'jmp' && it.op !== 'jmpr' && it.op !== 'ret' && it.op !== 'trap') this.instruction(it); }

  emit() {
    const { blocks, start } = this.f;
    this.byStart = new Map(blocks.map((b) => [b.start, b]));
    markFlags(blocks, this.next);
    this.load();
    if (this.middles || !this.structured(start)) this.dispatch(start);
    this.op(0, 0x0b);
    const locals = [];
    for (const t of this.types) if (locals.at(-1)?.[1] === t) locals.at(-1)[0]++; else locals.push([1, t]);
    const head = [...u(locals.length), ...locals.flatMap(([n, t]) => [...u(n), t])];
    return { head, body: this.out };
  }

  // Any control flow at all: a loop around a switch.
  dispatch(start) {
    let from = [start], blocks = this.f.blocks;
    if (this.middles) from = this.middles;
    const seen = new Set(), work = [...from];
    while (work.length) { const at = work.pop(); if (seen.has(at)) continue; seen.add(at); work.push(...this.next(this.byStart.get(at))); }
    blocks = [...from, ...[...seen].filter((a) => !from.includes(a))].map((a) => this.byStart.get(a));
    const number = new Map(blocks.map((b, i) => [b.start, i]));
    const pc = () => this.middles ? 0 : this.local('pc', I32);
    const loop = this.open(0x03);
    for (let i = 0; i <= blocks.length; i++) this.open(0x02);
    this.op(0x20, ...u(pc()), 0x0e, ...u(blocks.length), ...blocks.flatMap((_, i) => u(i)), ...u(blocks.length));
    for (const b of blocks) {
      this.close();
      this.body(b);
      this.finish(b, (at) => { this.i32(number.get(at)).op(0x21, ...u(pc())); this.br(loop); });
    }
    this.close(); this.op(0); this.close();
  }

  // Loops and nested blocks, as in Ramsey's "Beyond Relooper". False if a loop has two ways in.
  structured(start) {
    const order = [], state = new Set(), stack = [[start, null]];
    while (stack.length) {
      const top = stack.at(-1);
      if (!top[1]) { if (state.has(top[0])) { stack.pop(); continue; } state.add(top[0]); top[1] = this.next(this.byStart.get(top[0])); }
      const to = top[1].pop();
      if (to === undefined) { order.push(top[0]); stack.pop(); } else if (!state.has(to)) stack.push([to, null]);
    }
    order.reverse();
    const number = new Map(order.map((a, i) => [a, i])), before = order.map(() => []);
    order.forEach((a, i) => { for (const to of this.next(this.byStart.get(a))) before[number.get(to)].push(i); });
    const over = [0];
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 1; i < order.length; i++) {
        let d = -1;
        for (let p of before[i]) if (over[p] !== undefined) { if (d < 0) d = p; else while (d !== p) { while (p > d) p = over[p]; while (d > p) d = over[d]; } }
        if (over[i] !== d) { over[i] = d; changed = true; }
      }
    }
    const rules = (d, i) => { while (i > d) i = over[i]; return i === d; };
    const loops = new Set(), merges = new Set(), inside = order.map(() => []);
    for (let i = 0; i < order.length; i++) {
      let forward = 0;
      for (const p of before[i]) if (p >= i) { if (!rules(i, p)) return false; loops.add(i); } else forward++;
      if (forward > 1) merges.add(i);
      if (i) inside[over[i]].push(i);
    }
    // Each arm of a switch gets its own place.
    for (const a of order) { const last = this.byStart.get(a).code.at(-1); if (last.targets) for (const t of last.targets) if (this.isHere(t)) merges.add(number.get(t)); }
    const labels = new Map();
    const tree = (i) => {
      if (loops.has(i)) labels.set(i, { loop: this.open(0x03) });
      const after = inside[i].filter((k) => merges.has(k));
      for (const k of [...after].reverse()) labels.set(k, { ...labels.get(k), block: this.open(0x02) });
      const b = this.byStart.get(order[i]);
      this.body(b);
      this.finish(b, (at) => {
        const k = number.get(at);
        if (k <= i) this.br(labels.get(k).loop);
        else if (merges.has(k)) this.br(labels.get(k).block);
        else tree(k);
      });
      for (const k of after) { this.close(); tree(k); }
      if (loops.has(i)) this.close();
    };
    tree(0);
    return true;
  }
}

/* ---- The module ---- */

// 64 by 64 bit products and 128 by 64 bit divisions, which WebAssembly doesn't have.
function helpers() {
  const g = (n) => [0x20, n], c = (n) => [0x42, ...s64(n)], set = (n) => [0x21, n];
  const LOW = c(0xffffffffn), hi = (n) => [...g(n), ...c(32), 0x88], lo = (n) => [...g(n), ...LOW, 0x83];
  const mulhu = [ // 2 = lo*lo >> 32 + hi*lo, 3 = its low half + lo*hi
    ...lo(0), ...lo(1), 0x7e, ...c(32), 0x88, ...hi(0), ...lo(1), 0x7e, 0x7c, ...set(2),
    ...lo(2), ...lo(0), ...hi(1), 0x7e, 0x7c, ...set(3),
    ...hi(0), ...hi(1), 0x7e, ...hi(2), 0x7c, ...hi(3), 0x7c];
  const mulhs = [...g(0), ...g(1), 0x10, 1, ...g(0), ...c(63), 0x87, ...g(1), 0x83, 0x7d, ...g(1), ...c(63), 0x87, ...g(0), 0x83, 0x7d];
  // (hi, lo, d): stops when the quotient needs more than 64 bits, as x86 does. 3 = the count.
  const div = [
    ...g(0), 0x50, 0x04, 0x40, ...g(1), ...g(2), 0x80, 0x0f, 0x0b,
    ...g(0), ...g(2), 0x5a, 0x04, 0x40, 0x00, 0x0b,
    ...c(64), ...set(3),
    0x03, 0x40, ...g(0), ...c(63), 0x88, ...set(4), ...g(0), ...c(1), 0x86, ...g(1), ...c(63), 0x88, 0x84, ...set(0), ...g(1), ...c(1), 0x86, ...set(1),
    ...g(4), 0x50, 0x45, ...g(0), ...g(2), 0x5a, 0x72, 0x04, 0x40, ...g(0), ...g(2), 0x7d, ...set(0), ...g(1), ...c(1), 0x84, ...set(1), 0x0b,
    ...g(3), ...c(1), 0x7d, 0x22, 3, 0x50, 0x45, 0x0d, 0, 0x0b, ...g(1)];
  const idiv = [...g(0), ...g(1), ...c(63), 0x87, 0x52, 0x04, 0x40, 0x00, 0x0b, ...g(1), ...g(2), 0x7f];
  return [[1, 2, mulhu], [1, 0, mulhs], [2, 2, div], [2, 0, idiv]].map(([type, locals, code]) => ({ type, bytes: [locals ? 1 : 0, ...(locals ? [locals, I64] : []), ...code, 0x0b] }));
}
const HELPERS = ['mulhu', 'mulhs', 'div', 'idiv', 'fused', 'fused64', 'keep', 'restore'];

// Copies every register to or from the memory at an address, for a program with threads.
function copies() {
  const at = (i) => i < 16 ? 8 * i : 128 + 16 * (i - 16), all = [...Array(48).keys()];
  return [
    { type: 4, bytes: [0, ...all.flatMap((i) => [0x20, 0, 0x23, ...u(i), ...(i < 16 ? [0x37] : [0xfd, 0x0b]), 0, ...u(at(i))]), 0x0b] },
    { type: 4, bytes: [0, ...all.flatMap((i) => [0x20, 0, ...(i < 16 ? [0x29] : [0xfd, 0x00]), 0, ...u(at(i)), 0x24, ...u(i)]), 0x0b] },
  ];
}

export function translate(file) {
  const elf = readElf(file), functions = analyse(elf), first = 1 + HELPERS.length;
  const index = new Map(functions.map((f, i) => [f.start, first + i]));
  const program = {
    elf,
    indexOf(at) { const n = index.get(at); if (n === undefined) throw new Error(`no function at ${at.toString(16)}`); return n; },
    at: (start) => functions[index.get(start) - first],
    helper: (name) => 1 + HELPERS.indexOf(name),
  };
  // Who can be running when the program waits: whoever makes a system call or calls through a pointer, and their callers.
  const waits = new Set(functions.filter((f) => f.blocks.some((b) => b.code.some((it) => it.op === 'syscall'))).map((f) => f.start));
  for (let size = -1; size !== waits.size;) {
    size = waits.size;
    for (const f of functions) if (f.blocks.some((b) => b.code.some((it) => (it.op === 'call' || it.op === 'jmp' || it.op === 'jcc') && it.to !== f.start && waits.has(it.to)))) waits.add(f.start);
  }
  for (const f of functions) f.isWaiting = waits.has(f.start);
  reach(functions);
  const bodies = [...helpers(), fused(), fused64(), ...copies()];
  for (const f of functions) { const { head, body } = new Emitter(program, f).emit(); bodies.push({ type: 3, bytes: Uint8Array.from(head.concat(body)) }); }

  const table = functions.map((f) => [f.start, index.get(f.start)]);
  for (const f of functions) {
    if (!waits.has(f.start)) continue;
    const middles = [];
    for (const b of f.blocks) for (const it of b.code) if ((it.op === 'syscall' || it.op === 'callr' || it.op === 'call' && waits.has(it.to)) && f.blocks.some((x) => x.start === it.next)) middles.push(it.next);
    if (!middles.length) continue;
    const { head, body } = new Emitter(program, f, [...new Set(middles)]).emit(), me = 1 + bodies.length;
    bodies.push({ type: 4, bytes: Uint8Array.from(head.concat(body)) });
    [...new Set(middles)].forEach((at, i) => { table.push([at, 1 + bodies.length]); bodies.push({ type: 3, bytes: [0, 0x41, ...s64(i), 0x10, ...u(me), 0x0b] }); });
  }
  table.sort((a, b) => a[0] - b[0]);

  const image = elf.image;
  const name = (t) => { const b = new TextEncoder().encode(t); return [...u(b.length), ...b]; };
  const list = (items) => [u(items.length), ...items].flat();
  const chunks = [Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0)];
  const section = (id, parts) => { const size = parts.reduce((n, p) => n + p.length, 0); chunks.push(Uint8Array.from([id, ...u(size)])); for (const p of parts) chunks.push(p instanceof Uint8Array ? p : Uint8Array.from(p)); };
  const pages = Math.ceil((BASE + image.length) / 65536);
  section(1, [list([[0x60, 0, 0], [0x60, 2, I64, I64, 1, I64], [0x60, 3, I64, I64, I64, 1, I64], [0x60, 0, 0], [0x60, 1, I32, 0], [0x60, 5, I64, I64, I64, I64, I64, 1, I64], [0x60, 3, V128, V128, V128, 1, V128], [0x60, 3, 0x7c, 0x7c, 0x7c, 1, 0x7c]])]);
  section(2, [list([[...name('host'), ...name('system_call'), 0, 5]])]);
  section(3, [u(bodies.length), bodies.flatMap((b) => u(b.type))]);
  section(4, [list([[0x70, 0, ...u(elf.textEnd - elf.text)]])]);
  section(5, [list([[0, ...u(pages)]])]);
  section(6, [list([...Array(16).fill([I64, 1, 0x42, 0, 0x0b]), ...Array(32).fill([V128, 1, 0xfd, 0x0c, ...Array(16).fill(0), 0x0b])])]);
  section(7, [list([[...name('memory'), 2, 0], [...name('table'), 1, 0], [...name('rax'), 3, 0], [...name('rcx'), 3, 1], [...name('rsp'), 3, 4], [...name('keep'), 0, program.helper('keep')], [...name('restore'), 0, program.helper('restore')]])]);
  section(9, [list(table.map(([at, n]) => [0, 0x41, ...s64(at - elf.text), 0x0b, 1, ...u(n)]))]);
  const code = [Uint8Array.from(u(bodies.length))];
  for (const b of bodies) code.push(Uint8Array.from(u(b.bytes.length)), b.bytes instanceof Uint8Array ? b.bytes : Uint8Array.from(b.bytes));
  section(10, code);
  // The program's memory as it starts, without the zeros at its end.
  let used = image.length;
  while (used && !image[used - 1]) used--;
  section(11, [[1, 0, 0x41, ...s64(BASE), 0x0b, ...u(used)], image.subarray(0, used)]);
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return { wasm: out, entry: BASE + elf.entry, text: BASE + elf.text, end: BASE + image.length, functions: functions.length, waits: waits.size,
    instructions: functions.reduce((n, f) => n + f.blocks.reduce((m, b) => m + b.code.length, 0), 0) };
}
