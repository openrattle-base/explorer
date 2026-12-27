// Finds a program's functions and basic blocks, by following its code from where it starts.
import { decode } from './decode.js';

export function readElf(file) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (view.getUint32(0) !== 0x7f454c46 || file[4] !== 2 || view.getUint16(16, true) !== 3 || view.getUint16(18, true) !== 62) throw new Error('not a position independent x86-64 program');
  const long = (at) => Number(view.getBigUint64(at, true));
  const parts = [];
  for (let i = 0, at = long(32); i < view.getUint16(56, true); i++, at += 56)
    parts.push({ type: view.getUint32(at, true), flags: view.getUint32(at + 4, true), offset: long(at + 8), address: long(at + 16), inFile: long(at + 32), inMemory: long(at + 40) });
  const loads = parts.filter((p) => p.type === 1), size = Math.max(...loads.map((p) => p.address + p.inMemory));
  const image = new Uint8Array(size);
  for (const p of loads) image.set(file.subarray(p.offset, p.offset + p.inFile), p.address);
  const code = loads.find((p) => p.flags & 1);
  // Addresses of functions that the program keeps in its data.
  const pointers = [], inside = new DataView(image.buffer), dynamic = parts.find((p) => p.type === 2);
  let table = 0, bytes = 0;
  for (let at = dynamic?.address ?? size; at + 16 <= size; at += 16) {
    const tag = Number(inside.getBigUint64(at, true)), v = Number(inside.getBigUint64(at + 8, true));
    if (!tag) break;
    if (tag === 7) table = v;
    if (tag === 8) bytes = v;
  }
  for (let at = table; at < table + bytes; at += 24) {
    if (Number(inside.getBigUint64(at + 8, true)) !== 8) throw new Error('unknown relocation');
    pointers.push(Number(inside.getBigUint64(at + 16, true)));
  }
  const starts = new Set();
  for (let i = 0, at = long(40); i < view.getUint16(60, true); i++, at += 64)
    if (view.getUint32(at + 4, true) === 2)
      for (let s = long(at + 24), end = s + long(at + 32); s < end; s += 24)
        if ((file[s + 4] & 15) === 2 && view.getUint16(s + 6, true)) starts.add(long(s + 8));
  if (!starts.size) throw new Error('the program has no symbols');
  return { image, entry: long(24), text: code.address, textEnd: code.address + code.inFile, pointers, starts };
}

const ends = new Set(['jmp', 'jmpr', 'ret', 'trap']);

export function analyse(elf) {
  const { image } = elf, view = new DataView(image.buffer);
  const isCode = (a) => elf.starts.has(a);
  const functions = new Map(), queue = [elf.entry, ...elf.pointers.filter(isCode)];
  while (queue.length) {
    const start = queue.pop();
    if (functions.has(start)) continue;
    functions.set(start, null);
    const code = new Map(), leaders = new Set([start]), work = [start], jumps = [], from = new Map();
    while (work.length) {
      let at = work.pop();
      const recent = [];
      while (!code.has(at)) {
        let it;
        try { it = decode(image, view, at); } catch (error) { throw new Error(`${error.message}, reached from ${(from.get(recent[0]?.at ?? at) ?? start).toString(16)}`); }
        code.set(at, it);
        recent.push(it);
        // Code addresses taken with lea are functions that are called through a pointer.
        if (it.op === 'lea' && it.args[1].fixed && isCode(it.args[1].disp)) it.pointer = it.args[1].disp;
        if (it.op === 'call') { queue.push(it.to); leaders.add(it.next); }
        if (it.op === 'callr' || it.op === 'syscall') leaders.add(it.next);
        if (it.op === 'jmp' || it.op === 'jcc') jumps.push(it);
        if (it.op === 'jcc') { leaders.add(it.next); }
        if (it.op === 'jmpr') { it.targets = jumpTable(view, recent, it); for (const t of it.targets ?? []) { leaders.add(t); work.push(t); from.set(t, at); } }
        if (it.op === 'jmp' || it.op === 'jcc') { leaders.add(it.to); work.push(it.to); }
        if (ends.has(it.op)) break;
        at = it.next;
      }
    }
    functions.set(start, { start, code, leaders });
    for (const it of jumps) if (isCode(it.to)) queue.push(it.to);
    for (const it of code.values()) if (it.pointer) queue.push(it.pointer);
  }
  return split(functions);
}

// lea T, [table]; movsxd A, [T + index * 4]; add A, T; jmp A, after a comparison that bounds the index.
function jumpTable(view, recent, jump) {
  const r = jump.args[0].r, n = recent.length;
  // A jump to an address from memory, such as a trait object's method, calls it and returns what it returns.
  if (jump.args[0].kind !== 'reg' || recent[n - 2]?.op !== 'add') return null;
  const row = jumpRow(recent, r);
  if (row) { Object.assign(jump, { index: r, table: row.table, step: 5 }); return row.targets; }
  let table = -1, index = -1, count = -1;
  for (let i = n - 2; i >= 0 && count < 0; i--) {
    const it = recent[i], [a, b] = it.args;
    if (index < 0 && it.op === 'movsx' && a.r === r && b.kind === 'mem' && b.scale === 2) index = b.index;
    else if (table < 0 && it.op === 'lea' && b.fixed) table = b.disp;
    else if (index >= 0 && it.op === 'cmp' && a.kind === 'reg' && a.r === index && b.kind === 'imm') count = Number(b.v) + 1;
  }
  if (count < 0) count = byteTable(view, table);
  if (table < 0 || count < 1 || count > 4096) throw new Error(`unknown jump table at ${jump.at.toString(16)}`);
  if (index === r) throw new Error('the jump table loses its index');
  jump.index = index;
  jump.table = table;
  const targets = [];
  for (let i = 0; i < count; i++) targets.push(table + view.getInt32(table + 4 * i, true));
  return targets;
}

// The other kind has no table, but a row of jumps of five bytes each, and the last one is for all larger numbers:
// mov M, last; cmp A, M; cmovae A, M; lea A, [A + A * 4]; lea T, [row]; add A, T; jmp A.
function jumpRow(recent, r) {
  const [set, compare, most, five, row, add] = recent.slice(-7, -1);
  if (add?.op !== 'add' || five?.op !== 'lea' || five.args[0].r !== r || five.args[1].base !== r || five.args[1].index !== r || five.args[1].scale !== 2 || five.args[1].disp) return null;
  const last = set.args[1]?.v;
  if (row.op !== 'lea' || !row.args[1].fixed || row.args[0].r !== add.args[1].r || most.op !== 'cmov' || most.cond !== 3 || most.args[0].r !== r || most.args[1].r !== set.args[0]?.r
    || compare.op !== 'cmp' || compare.args[0].r !== r || compare.args[1].kind !== 'reg' || compare.args[1].r !== set.args[0].r || set.op !== 'mov' || set.args[1].kind !== 'imm' || last < 0 || last > 4096) throw new Error(`unknown row of jumps at ${add.next.toString(16)}`);
  const table = row.args[1].disp;
  return { table, targets: Array.from({ length: Number(last) + 1 }, (_, i) => table + 5 * i) };
}

// An enum's tag needs no comparison. Its table then ends where its nearest target or the next table starts.
function byteTable(view, table) {
  let end = Infinity, n = 0;
  while (n < 256 && table + 4 * n < end) {
    const to = table + view.getInt32(table + 4 * n, true);
    if (to < 0 || to >= view.byteLength || Math.abs(to - table) > 65536) break;
    if (to > table) end = Math.min(end, to);
    n++;
  }
  return n;
}

// A jump to where another function starts leaves this one, so code that both reached belongs to the other.
function split(functions) {
  const out = [];
  for (const f of functions.values()) {
    const mine = new Set([f.start]), work = [f.start], code = [];
    while (work.length) {
      let at = work.pop();
      for (;;) {
        const it = f.code.get(at);
        if (it.seen === f.start) break;
        it.seen = f.start;
        code.push(it);
        const go = (to) => { if (to === f.start || !functions.has(to)) { mine.add(to); work.push(to); } };
        if (it.op === 'jmp' || it.op === 'jcc') go(it.to);
        if (it.targets) it.targets.forEach(go);
        if (ends.has(it.op)) break;
        if (f.leaders.has(it.next)) mine.add(it.next);
        at = it.next;
      }
    }
    code.sort((a, b) => a.at - b.at);
    const starts = [...mine].filter((a) => f.code.get(a)?.seen === f.start).sort((a, b) => a - b), blocks = [];
    let block = null;
    const set = new Set(starts);
    for (const it of code) {
      if (!block || set.has(it.at) || block.end !== it.at) blocks.push(block = { start: it.at, code: [], end: 0 });
      block.code.push(it);
      block.end = it.next;
    }
    out.push({ start: f.start, blocks });
  }
  return out.sort((a, b) => a.start - b.start);
}
