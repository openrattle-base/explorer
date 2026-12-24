// Loads a translated Rattle program in a browser and answers its system calls.
//
// It is to the browser what host/engine.c is to Windows. The program can read what it is sent, list the
// folders that `folders` gives it, and answer. There is no other way out of it.

export const BASE = 0x10000;
const PAGE = 65536, STACK = 2 << 20;
const ENOENT = 2n, EIO = 5n, EBADF = 9n, ENOMEM = 12n, EFAULT = 14n, EINVAL = 22n, ENOSYS = 38n;
const WAIT = { wait: true }, END = { end: true };
const up = (n, to) => Math.ceil(n / to) * to;

// `folders(path)` returns a list of blocks of FILE_FULL_DIR_INFO records, or null.
export function start(module, about, folders = () => null) {
  let memory, bytes, view, input = new Uint8Array(0), at = 0, output = [], stopped = null, mapped = 0, calls = 0, waiting;
  const open = new Map(), decoder = new TextDecoder();
  let free = []; // [start, end] of unused pages, in order
  const fresh = () => { if (bytes?.buffer !== memory.buffer) { bytes = new Uint8Array(memory.buffer); view = new DataView(memory.buffer); } };

  function map(size) {
    size = up(size, 4096);
    let i = free.findIndex(([a, b]) => b - a >= size);
    if (i < 0) {
      const last = free.at(-1), end = memory.buffer.byteLength, from = last?.[1] === end ? last[0] : end;
      // Growing in larger steps keeps this rare.
      const pages = Math.ceil(Math.max(from + size - end, 4 << 20) / PAGE);
      try { memory.grow(pages); } catch { return -ENOMEM; }
      fresh();
      give(end, memory.buffer.byteLength, false);
      i = free.length - 1;
    }
    const start = free[i][0];
    if ((free[i][0] += size) === free[i][1]) free.splice(i, 1);
    mapped += size;
    return BigInt(start);
  }
  function give(start, end, used = true) {
    // Pages are zero when the program gets them.
    if (used) { bytes.fill(0, start, end); mapped -= end - start; }
    let i = free.findIndex(([a]) => a > start);
    if (i < 0) i = free.length;
    free.splice(i, 0, [start, end]);
    if (free[i + 1]?.[0] === end) { free[i][1] = free[i + 1][1]; free.splice(i + 1, 1); }
    if (free[i - 1]?.[1] === start) { free[i - 1][1] = free[i][1]; free.splice(i, 1); }
  }

  function system_call(number, a, b, c) {
    calls++;
    fresh();
    const x = Number(a), y = Number(b), z = Number(c);
    switch (Number(number)) {
      case 0: { // read
        if (x === 0) {
          if (at === input.length) { waiting = [b, c]; throw WAIT; }
          const part = input.subarray(at, at + z);
          bytes.set(part, y);
          at += part.length;
          return BigInt(part.length);
        }
        const blocks = open.get(x);
        if (!blocks) return -EBADF;
        const block = blocks.shift();
        if (!block) return 0n;
        if (block.length > z) return -EINVAL;
        bytes.set(block, y);
        return BigInt(block.length);
      }
      case 1: // write
        if (x === 1) output.push(bytes.slice(y, y + z));
        else if (x !== 2) return -EBADF;
        return c;
      case 3: return open.delete(x) ? 0n : -EBADF; // close
      case 9: return map(y); // mmap
      case 11: give(x, x + up(y, 4096)); return 0n; // munmap
      case 13: case 24: case 28: return 0n; // rt_sigaction, sched_yield, madvise
      case 14: return y >= stack && y < stack + STACK ? -EINVAL : -EFAULT; // rt_sigprocmask, a question about the stack
      case 25: { // mremap
        const to = map(z);
        if (to > 0n) { bytes.copyWithin(Number(to), x, x + Math.min(y, z)); give(x, x + up(y, 4096)); }
        return to;
      }
      case 97: view.setBigUint64(y, BigInt(STACK - PAGE), true); view.setBigUint64(y + 8, BigInt(STACK - PAGE), true); return 0n; // getrlimit
      case 99: bytes.fill(0, x, x + 112); bytes[x + 35] = 0x40; bytes[x + 104] = 1; return 0n; // sysinfo: 1 GiB
      case 257: { // openat
        const path = decoder.decode(bytes.slice(y, bytes.indexOf(0, y))), found = folders(path);
        if (!found) return -ENOENT;
        let n = 3;
        while (open.has(n)) n++;
        open.set(n, [...found]);
        return BigInt(n);
      }
      case 60: case 231: throw END;
    }
    return -ENOSYS;
  }

  const { exports: it } = new WebAssembly.Instance(module, { host: { system_call } });
  memory = it.memory;
  fresh();
  const stack = memory.buffer.byteLength;
  memory.grow(STACK / PAGE);
  fresh();

  // Runs until the program waits. A finished call leaves the address it returns to under the stack's top.
  function run(address) {
    try {
      for (;;) {
        const f = it.table.get(address - about.text);
        if (!f) throw new Error(`the program can't go on at ${(address - BASE).toString(16)}`);
        f();
        fresh();
        address = Number(view.getBigUint64(Number(it.rsp.value) - 8, true));
      }
    } catch (error) {
      if (error === WAIT) return;
      stopped = error === END ? new Error('the program ended') : error;
      throw stopped;
    }
  }

  // What Linux puts on a new program's stack: its arguments, variables and facts about the system.
  const top = stack + STACK - 16384, name = top + 128;
  view.setBigUint64(top, 1n, true);
  view.setBigUint64(top + 8, BigInt(name), true);
  bytes.set(new TextEncoder().encode('core\0core\0'), name);
  it.rsp.value = BigInt(top);
  run(about.entry);

  return {
    get memory() { return memory.buffer.byteLength; },
    get mapped() { return mapped; },
    get systemCalls() { return calls; },
    // Sends a message and returns the answer, both without their length.
    call(request) {
      if (stopped) throw stopped;
      input = new Uint8Array(4 + request.length);
      new DataView(input.buffer).setUint32(0, request.length, true);
      input.set(request, 4);
      output = [];
      // The waiting read gets its first bytes and goes on.
      fresh();
      at = 0;
      it.rax.value = system_call(0n, 0n, ...waiting);
      run(Number(it.rcx.value));
      const size = output.reduce((n, o) => n + o.length, 0), all = new Uint8Array(size);
      let to = 0;
      for (const o of output) { all.set(o, to); to += o.length; }
      if (size < 5 || new DataView(all.buffer).getUint32(0, true) !== size - 4) throw stopped = new Error("the program's answer is malformed");
      return all.subarray(4);
    },
  };
}

/* ---- Folder records, as Windows writes them ---- */

const EPOCH = 11644473600000, BLOCK = 65536;

// `entries` are [name, isFolder, bytes, milliseconds since 1970].
export function records(entries) {
  const blocks = [];
  let block = new Uint8Array(BLOCK), view = new DataView(block.buffer), at = 0, last = -1;
  const finish = () => { if (last >= 0) { view.setUint32(last, 0, true); blocks.push(block.subarray(0, at)); } };
  for (const [name, isFolder, size, modified] of entries) {
    const bytes = name.length * 2, need = 68 + bytes;
    if (need > BLOCK) continue;
    let from = up(at, 8);
    if (from + need > BLOCK) { finish(); block = new Uint8Array(BLOCK); view = new DataView(block.buffer); from = at = 0; last = -1; }
    if (last >= 0) view.setUint32(last, from - last, true);
    view.setBigUint64(from + 24, BigInt(Math.max(0, Math.round((modified || 0) + EPOCH))) * 10000n, true);
    view.setBigUint64(from + 40, BigInt(size || 0), true);
    view.setUint32(from + 56, isFolder ? 16 : 128, true);
    view.setUint32(from + 60, bytes, true);
    for (let i = 0; i < name.length; i++) view.setUint16(from + 68 + 2 * i, name.charCodeAt(i), true);
    last = from;
    at = from + need;
  }
  finish();
  return blocks;
}

export function readRows(answer) {
  const view = new DataView(answer.buffer, answer.byteOffset, answer.byteLength), decoder = new TextDecoder(), rows = [];
  let at = 5;
  for (let n = view.getUint32(1, true); n--;) {
    const size = view.getUint32(at + 20, true);
    rows.push({ name: decoder.decode(answer.subarray(at + 24, at + 24 + size)), isFolder: !!(view.getUint32(at, true) & 16),
      size: Number(view.getBigUint64(at + 4, true)), modified: Number(view.getBigUint64(at + 12, true) / 10000n) - EPOCH });
    at += 24 + size;
  }
  return rows;
}
