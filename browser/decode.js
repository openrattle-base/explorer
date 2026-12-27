// Reads x86-64 machine code, one instruction at a time. It knows the instructions that Rattle's compiler
// writes, and throws on any other.

import { lookup, isOld } from './vectors.js';

const ALU = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp'];
const SHIFT = ['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'shl', 'sar'];

export function decode(bytes, view, start, base = 0) {
  let at = start, rex = 0, wide16 = false, rep = 0, lock = false;
  const u8 = () => bytes[at++];
  const i8 = () => (bytes[at++] << 24) >> 24;
  const i32 = () => { at += 4; return view.getInt32(at - 4, true); };
  const fail = () => { throw new Error(`unknown instruction at ${(base + start).toString(16)}: ${[...bytes.subarray(start, start + 12)].map((b) => b.toString(16).padStart(2, '0')).join(' ')}`); };
  for (;; at++) {
    const b = bytes[at];
    if (b === 0x66) wide16 = true;
    else if (b === 0xf2 || b === 0xf3) rep = b;
    else if (b === 0xf0) lock = true;
    else break;
  }
  if ((bytes[at] & 0xf0) === 0x40) rex = bytes[at++];
  let R = rex & 4 ? 8 : 0, X = rex & 2 ? 8 : 0, B = rex & 1 ? 8 : 0, W = !!(rex & 8);
  const size = () => W ? 8 : wide16 ? 2 : 4;
  const imm = (s) => s === 1 ? i8() : s === 2 ? (at += 2, view.getInt16(at - 2, true)) : i32();
  // Byte registers: without a REX prefix, 4 to 7 are the second bytes of the first four registers.
  const reg = (n, s) => s === 1 && !rex && n >= 4 && n < 8 && !vex ? { kind: 'high', r: n - 4 } : { kind: 'reg', r: n };
  let vex = false, field = 0, raw = 0, rm = null;
  function modrm(s) {
    const m = u8(), mod = m >> 6;
    raw = (m >> 3) & 7;
    field = raw + R;
    if (mod === 3) return rm = reg((m & 7) + B, s);
    const it = { kind: 'mem', base: -1, index: -1, scale: 0, disp: 0, rip: false };
    let low = m & 7;
    if (low === 4) {
      const sib = u8(), index = ((sib >> 3) & 7) + X;
      if (index !== 4) { it.index = index; it.scale = sib >> 6; }
      low = sib & 7;
      if (low === 5 && mod === 0) it.disp = i32();
      else it.base = low + B;
    } else if (low === 5 && mod === 0) { it.rip = true; it.disp = i32(); } else it.base = low + B;
    if (mod === 1) it.disp = i8();
    if (mod === 2) it.disp = i32();
    return rm = it;
  }
  const done = (op, s, args = [], more) => {
    for (const a of args) if (a?.rip) { a.rip = false; a.base = -1; a.fixed = true; a.disp += at; }
    return { op, size: s, args, at: start, next: at, lock, ...more };
  };
  const rmReg = (s) => { modrm(s); return [rm, reg(field, s)]; };
  const regRm = (s) => { modrm(s); return [reg(field, s), rm]; };
  const value = (v) => ({ kind: 'imm', v });

  // A vector instruction. `v` gives the register in the prefix. The older form of an instruction has none, and
  // leaves the upper half of the register alone, where the newer one writes zeros there.
  function vector(map, pp, op, L, v, old) {
    const g = W ? 8 : 4;
  const x = (r) => ({ kind: 'x', r });
  const xrm = () => { modrm(4); return rm.kind === 'mem' ? rm : x(rm.r); };
  const three = (name) => { const b = xrm(); return done(name, L, [x(field), x(v()), b], old); };
  const key = map * 0x1000 + pp * 0x100 + op;
  if (map === 1) {
    if (op === 0x77) return done(L === 32 ? 'vzeroall' : 'vzeroupper', L);
    if ((op === 0x10 || op === 0x28) && pp < 2 || op === 0x6f && pp) { const b = xrm(); return done('vmov', L, [x(field), b], old); }
    if ((op === 0x11 || op === 0x29) && pp < 2 || op === 0x7f && pp) { const b = xrm(); return done('vmov', L, [b, x(field)], old); }
    const inMemory = bytes[at] < 0xc0;
    if (inMemory && (key === 0x1310 || key === 0x1210)) return done('vload', pp === 3 ? 8 : 4, [xrm() && x(field), rm], old);
    if (inMemory && (key === 0x1311 || key === 0x1211)) return done('vstore', pp === 3 ? 8 : 4, [xrm(), x(field)]);
    if (key === 0x116e) { modrm(g); return done('vfromgpr', g, [x(field), rm], old); }
    if (key === 0x117e) { modrm(g); return done('vtogpr', g, [rm, x(field)]); }
    if (key === 0x127e) { const b = xrm(); return done('vload', 8, [x(field), b], old); }
    if (key === 0x11d6) { const b = xrm(); return done('vstore', 8, [b, x(field)], old); }
    const simple = { 0x54: 'and', 0xdb: 'and', 0x55: 'andn', 0xdf: 'andn', 0x56: 'or', 0xeb: 'or', 0x57: 'xor', 0xef: 'xor' }[op];
    if (simple && pp < 2) return three('v' + simple);
    const integer = { 0x74: 'eq8', 0x75: 'eq16', 0x76: 'eq32', 0xf8: 'sub8', 0xfc: 'add8', 0xfa: 'sub32', 0xfe: 'add32', 0xfb: 'sub64', 0xd4: 'add64', 0xde: 'maxu8', 0xda: 'minu8', 0xf6: 'sad', 0x60: 'unpacklo8', 0x61: 'unpacklo16', 0x62: 'unpacklo32', 0x6c: 'unpacklo64', 0x68: 'unpackhi8', 0x69: 'unpackhi16', 0x6a: 'unpackhi32', 0x6d: 'unpackhi64', 0xfd: 'add16', 0xf9: 'sub16', 0x64: 'gt8' }[op];
    if (integer && pp === 1) return three('v' + integer);
    if (key === 0x11d7) { const b = xrm(); return done('vmask8', L, [reg(field, 4), b]); }
    if (key === 0x1150) { const b = xrm(); return done('vmask64', L, [reg(field, 4), b]); }
    if (key === 0x1170) { const b = xrm(); return done('vshuf32', L, [x(field), b, value(u8())], old); }
    if (key === 0x1171 || key === 0x1172 || key === 0x1173) {
      const from = at, b = xrm(), n = value(u8()), name = { 0x1712: 'shr16', 0x1716: 'shl16', 0x1722: 'shr32', 0x1726: 'shl32', 0x1732: 'shr64', 0x1736: 'shl64' }[0x1000 + op * 16 + raw];
      if (name) return done('v' + name, L, [x(v()), b, n], old);
      at = from;
    }
  }
  if (map === 2) {
    if (key === 0x2158 || key === 0x2159 || key === 0x2178 || key === 0x2179) { const b = xrm(); return done('vbroadcast', L, [x(field), b], { unit: { 0x58: 4, 0x59: 8, 0x78: 1, 0x79: 2 }[op] }); }
    if (key === 0x2129) return three('veq64');
    if (key === 0x20f2) { modrm(g); return done('andn', g, [reg(field, g), reg(v(), g), rm]); }
    if (key === 0x20f3) { modrm(g); const name = [0, 'blsr', 'blsmsk', 'blsi'][raw]; return name ? done(name, g, [reg(v(), g), rm]) : fail(); }
    if (op === 0xf7 && pp) { modrm(g); return done([0, 'shl', 'sar', 'shr'][pp] + 'x', g, [reg(field, g), rm, reg(v(), g)]); }
    if (key === 0x23f6) { modrm(g); return done('mulx', g, [reg(field, g), reg(v(), g), rm]); }
    if (key === 0x20f5) { modrm(g); return done('bzhi', g, [reg(field, g), rm, reg(v(), g)]); }
  }
  if (map === 3) {
    if (key === 0x3100 || key === 0x3101) { const b = xrm(); return done('vperm64', L, [x(field), b, value(u8())]); }
    if (key === 0x3138 || key === 0x3118) { const b = xrm(); return done('vinsert', L, [x(field), x(v()), b, value(u8())]); }
    if (key === 0x3139 || key === 0x3119) { const b = xrm(); return done('vextract', 16, [b, x(field), value(u8())]); }
    if (key === 0x33f0) { modrm(g); return done('rorx', g, [reg(field, g), rm, value(u8())]); }
  }
  const entry = lookup(map, pp, op, W, bytes[at] >> 3 & 7);
  if (!entry) return fail();
  const general = /g/.test(entry.form);
  general ? modrm(entry.unit) : xrm();
  if (entry.vectorIndex) { if (rm.kind !== 'mem' || rm.index < 0 && X) return fail(); if (rm.index < 0) rm.index = 4; rm.isVector = true; }
  const last = /[ir]/.test(entry.form) ? u8() : 0;
  const operands = { d: () => x(field), v: () => x(v()), m: () => rm.kind === 'mem' ? rm : x(rm.r), g: () => rm, G: () => reg(field, 8), i: () => value(last), r: () => x(last >> 4) };
  return done(entry.name, L, [...entry.form].map((c) => operands[c]()), { entry, W, ...old });
  }

  if (bytes[at] === 0xc5 || bytes[at] === 0xc4) {
    vex = true;
    let map = 1, p2 = u8() === 0xc5 ? u8() : -1;
    if (p2 >= 0) R = p2 & 0x80 ? 0 : 8;
    else {
      const p1 = u8();
      p2 = u8();
      R = p1 & 0x80 ? 0 : 8; X = p1 & 0x40 ? 0 : 8; B = p1 & 0x20 ? 0 : 8;
      map = p1 & 31;
      W = !!(p2 & 0x80);
    }
    return vector(map, p2 & 3, u8(), p2 & 4 ? 32 : 16, () => (~p2 >> 3) & 15);
  }

  const op = u8();
  if (op < 0x40 && (op & 7) < 6) {
    const s = op & 1 ? size() : 1, name = ALU[op >> 3];
    if ((op & 7) < 2) return done(name, s, rmReg(s));
    if ((op & 7) < 4) return done(name, s, regRm(s));
    return done(name, s, [reg(0, s), value(imm(s))]);
  }
  if (op >= 0x50 && op < 0x58) return done('push', 8, [reg((op & 7) + B, 8)]);
  if (op >= 0x58 && op < 0x60) return done('pop', 8, [reg((op & 7) + B, 8)]);
  if (op >= 0x70 && op < 0x80) { const d = i8(); return done('jcc', 8, [], { cond: op & 15, to: at + d }); }
  if (op >= 0xb0 && op < 0xb8) return done('mov', 1, [reg((op & 7) + B, 1), value(i8())]);
  if (op >= 0xb8 && op < 0xc0) {
    const r = reg((op & 7) + B, 8);
    if (W) { at += 8; return done('mov', 8, [r, value(view.getBigInt64(at - 8, true))]); }
    return done('mov', size(), [r, value(imm(size()))]);
  }
  if (op >= 0x91 && op < 0x98) return done('xchg', size(), [reg(0, 8), reg((op & 7) + B, 8)]);
  switch (op) {
    case 0x63: modrm(4); return done('movsx', size(), [reg(field, 8), rm], { from: 4 });
    case 0x68: return done('push', 8, [value(i32())]);
    case 0x6a: return done('push', 8, [value(i8())]);
    case 0x69: case 0x6b: { const s = size(), [a, b] = regRm(s); return done('imul3', s, [a, b, value(op === 0x6b ? i8() : imm(s))]); }
    case 0x80: { modrm(1); return done(ALU[raw], 1, [rm, value(i8())]); }
    case 0x81: { const s = size(); modrm(s); return done(ALU[raw], s, [rm, value(imm(s))]); }
    case 0x83: { const s = size(); modrm(s); return done(ALU[raw], s, [rm, value(i8())]); }
    case 0x84: return done('test', 1, rmReg(1));
    case 0x85: return done('test', size(), rmReg(size()));
    case 0x86: return done('xchg', 1, rmReg(1));
    case 0x87: return done('xchg', size(), rmReg(size()));
    case 0x88: return done('mov', 1, rmReg(1));
    case 0x89: return done('mov', size(), rmReg(size()));
    case 0x8a: return done('mov', 1, regRm(1));
    case 0x8b: return done('mov', size(), regRm(size()));
    case 0x8d: return done('lea', size(), regRm(size()));
    case 0x90: return done('nop', 0);
    case 0x98: return done('extend', size());
    case 0x99: return done('signs', size());
    case 0xa8: return done('test', 1, [reg(0, 1), value(i8())]);
    case 0xa9: return done('test', size(), [reg(0, 8), value(imm(size()))]);
    case 0xc0: case 0xc1: case 0xd0: case 0xd1: case 0xd2: case 0xd3: {
      const s = op & 1 ? size() : 1;
      modrm(s);
      return done(SHIFT[raw], s, [rm, op < 0xc2 ? value(u8()) : op < 0xd2 ? value(1) : { kind: 'reg', r: 1 }]);
    }
    case 0xc3: return done('ret', 8);
    case 0xc6: modrm(1); return raw ? fail() : done('mov', 1, [rm, value(i8())]);
    case 0xc7: { const s = size(); modrm(s); return raw ? fail() : done('mov', s, [rm, value(imm(s))]); }
    case 0xcc: return done('trap', 0);
    case 0xe8: { const d = i32(); return done('call', 8, [], { to: at + d }); }
    case 0xe9: { const d = i32(); return done('jmp', 8, [], { to: at + d }); }
    case 0xeb: { const d = i8(); return done('jmp', 8, [], { to: at + d }); }
    case 0xf6: case 0xf7: {
      const s = op & 1 ? size() : 1;
      modrm(s);
      if (raw < 2) return done('test', s, [rm, value(imm(s))]);
      return done([0, 0, 'not', 'neg', 'mul', 'imul1', 'div', 'idiv'][raw], s, [rm]);
    }
    case 0xfe: modrm(1); return raw < 2 ? done(raw ? 'dec' : 'inc', 1, [rm]) : fail();
    case 0xff: {
      const s = size();
      modrm(s);
      if (raw < 2) return done(raw ? 'dec' : 'inc', s, [rm]);
      if (raw === 2) return done('callr', 8, [rm]);
      if (raw === 4) return done('jmpr', 8, [rm]);
      if (raw === 6) return done('push', 8, [rm]);
      return fail();
    }
    case 0xa4: case 0xa5: case 0xaa: case 0xab: return done(op < 0xa8 ? 'movs' : 'stos', op & 1 ? size() : 1, [], { rep: !!rep });
    case 0x0f: break;
    default: return fail();
  }
  const two = u8();
  if (two >= 0x40 && two < 0x50) return done('cmov', size(), regRm(size()), { cond: two & 15 });
  if (two >= 0x80 && two < 0x90) { const d = i32(); return done('jcc', 8, [], { cond: two & 15, to: at + d }); }
  if (two >= 0x90 && two < 0xa0) { modrm(1); return done('set', 1, [rm], { cond: two & 15 }); }
  if (two >= 0xc8 && two < 0xd0) return done('bswap', size(), [reg((two & 7) + B, 8)]);
  const map = two === 0x38 ? 2 : two === 0x3a ? 3 : 1, pp = rep ? rep === 0xf3 ? 2 : 3 : wide16 ? 1 : 0, code = map > 1 ? bytes[at] : two;
  if (isOld(map, pp, code)) {
    if (map > 1) at++;
    // What the newer form names in its prefix is the operand that is written.
    const isWritten = map === 1 && (code >= 0x71 && code <= 0x73 || code === 0x11 && pp > 1);
    return vector(map, pp, code, 16, () => isWritten ? rm.r : field, { old: true });
  }
  switch (two) {
    case 0x05: return done('syscall', 0);
    case 0x0b: return done('trap', 0);
    case 0x18: case 0x1f: modrm(4); return done('nop', 0);
    case 0x1e: modrm(4); return done('nop', 0);
    case 0xa3: return done('bt', size(), rmReg(size()));
    case 0xab: return done('bts', size(), rmReg(size()));
    case 0xb3: return done('btr', size(), rmReg(size()));
    case 0xbb: return done('btc', size(), rmReg(size()));
    case 0xba: { const s = size(); modrm(s); return raw < 4 ? fail() : done(['bt', 'bts', 'btr', 'btc'][raw - 4], s, [rm, value(u8())]); }
    case 0xaf: return done('imul', size(), regRm(size()));
    case 0xb0: case 0xb1: { const s = two & 1 ? size() : 1; return done('cmpxchg', s, rmReg(s)); }
    case 0xc0: case 0xc1: { const s = two & 1 ? size() : 1; return done('xadd', s, rmReg(s)); }
    case 0xb6: case 0xb7: { const f = two & 1 ? 2 : 1; modrm(f); return done('movzx', size(), [reg(field, 8), rm], { from: f }); }
    case 0xbe: case 0xbf: { const f = two & 1 ? 2 : 1; modrm(f); return done('movsx', size(), [reg(field, 8), rm], { from: f }); }
    case 0xb8: return rep === 0xf3 ? done('popcnt', size(), regRm(size())) : fail();
    case 0xbc: return rep === 0xf3 ? done('tzcnt', size(), regRm(size())) : fail();
    case 0xbd: return rep === 0xf3 ? done('lzcnt', size(), regRm(size())) : fail();
    case 0xae: modrm(4); return raw > 4 ? done('nop', 0) : fail();
  }
  return fail();
}
