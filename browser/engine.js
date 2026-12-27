// Loads a translated Rattle program in a browser and answers its system calls.
//
// It is to the browser what host/engine.c is to Windows. The program can read what it is sent, list the
// folders that `folders` gives it, and answer. There is no other way out of it.

export const BASE = 0x10000;
const PAGE = 65536, STACK = 2 << 20;
const ENOENT = 2n, EBADF = 9n, EAGAIN = 11n, ENOMEM = 12n, EFAULT = 14n, EINVAL = 22n, ENOTTY = 25n, ENOSYS = 38n, ETIMEDOUT = 110n;
const SWITCH = { switch: true }, END = { end: true };
const up = (n, to) => Math.ceil(n / to) * to;

// A running program. `read(most)` returns bytes, none at the end of the input, or null if they aren't there
// yet. `write(stream, bytes)` gets its output. `folders(path)` returns a list of blocks of
// FILE_FULL_DIR_INFO records, or null.
//
// All of its threads run on this one, and take turns when one has to wait.
export function open(module, about, { args = ['program'], env = {}, read, write, folders = () => null }) {
  let memory, bytes, view, mapped = 0, calls = 0, status = null, stopped = null;
  const files = new Map(), decoder = new TextDecoder(), encoder = new TextEncoder();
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

  /* Threads. One that waits has `ready`, which returns its system call's result, or undefined for not yet. */
  let threads = [{ id: 1, area: 0, ready: null }], current = threads[0], last = 1;
  const keep = (thread) => { thread.area ||= Number(map(4096)); it.keep(thread.area); };
  function pause(ready, next = null) {
    current.ready = ready;
    if (next) threads = [next, ...threads.filter((t) => t !== next)];
    else if (threads.length > 1) threads = [...threads.filter((t) => t !== current), current];
    throw SWITCH;
  }
  function clone(flags, childStack) {
    if (!(flags & 0x100)) return -ENOSYS;
    const child = { id: ++last, area: 0, ready: () => 0n }, { id } = child;
    keep(child);
    fresh();
    view.setBigUint64(child.area + 32, childStack, true);
    // The new thread goes first. Most end before they have to wait, so their stacks can be used again.
    return pause(() => BigInt(id), child);
  }
  function futex(at, kind, value, timeout) {
    if (kind === 0 || kind === 9) {
      if (view.getUint32(at, true) !== value) return -EAGAIN;
      const me = current;
      me.sleeps = at;
      const until = timeout ? performance.now() + Number(view.getBigInt64(Number(timeout), true)) * 1000 + Number(view.getBigInt64(Number(timeout) + 8, true)) / 1e6 : Infinity;
      me.until = until;
      return pause(() => me.sleeps ? performance.now() >= until ? (me.sleeps = 0, -ETIMEDOUT) : undefined : 0n);
    }
    if (kind !== 1 && kind !== 10) return -ENOSYS;
    let woken = 0;
    for (const t of threads) if (t.sleeps === at && woken < value) { t.sleeps = 0; t.until = Infinity; woken++; }
    return BigInt(woken);
  }
  function time(at) {
    const now = performance.timeOrigin + performance.now();
    view.setBigInt64(at, BigInt(Math.floor(now / 1000)), true);
    view.setBigInt64(at + 8, BigInt(Math.floor(now % 1000 * 1e6)), true);
    return 0n;
  }
  function sleep(at) {
    const me = current, until = me.until = performance.now() + Number(view.getBigInt64(at, true)) * 1000 + Number(view.getBigInt64(at + 8, true)) / 1e6;
    return pause(() => performance.now() >= until ? (me.until = Infinity, 0n) : undefined);
  }

  function input(to, most) {
    const part = most ? read(most) : new Uint8Array(0);
    if (!part) return undefined;
    fresh();
    bytes.set(part, to);
    return BigInt(part.length);
  }

  function system_call(number, a, b, c, d) {
    calls++;
    fresh();
    const x = Number(a), y = Number(b), z = Number(c);
    switch (Number(number)) {
      case 0: { // read
        if (x === 0) return input(y, z) ?? pause(() => input(y, z));
        const blocks = files.get(x);
        if (!blocks) return -EBADF;
        const block = blocks.shift();
        if (!block) return 0n;
        if (block.length > z) return -EINVAL;
        bytes.set(block, y);
        return BigInt(block.length);
      }
      case 1: // write
        if (x !== 1 && x !== 2) return -EBADF;
        write(x, bytes.slice(y, y + z));
        return c;
      case 3: return files.delete(x) ? 0n : -EBADF; // close
      case 9: return map(y); // mmap
      case 11: give(x, x + up(y, 4096)); return 0n; // munmap
      case 10: case 13: case 28: case 131: return 0n; // mprotect, rt_sigaction, madvise, sigaltstack
      case 24: return threads.length > 1 ? pause(() => 0n) : 0n; // sched_yield
      case 14: return y >= stack && y < stack + STACK ? -EINVAL : -EFAULT; // rt_sigprocmask, a question about the stack
      case 16: return -ENOTTY; // ioctl
      case 25: { // mremap
        const to = map(z);
        if (to > 0n) { bytes.copyWithin(Number(to), x, x + Math.min(y, z)); give(x, x + up(y, 4096)); }
        return to;
      }
      case 35: return sleep(x); // nanosleep
      case 39: return 1n; // getpid
      case 56: return clone(x, b);
      case 97: view.setBigUint64(y, BigInt(STACK - PAGE), true); view.setBigUint64(y + 8, BigInt(STACK - PAGE), true); return 0n; // getrlimit
      case 99: bytes.fill(0, x, x + 112); bytes[x + 35] = 0x40; bytes[x + 104] = 1; return 0n; // sysinfo: 1 GiB
      case 186: return BigInt(current.id); // gettid
      case 202: return futex(x, y & 127, z >>> 0, d);
      case 204: bytes.fill(0, z, z + y); bytes[z] = 1; return 8n; // sched_getaffinity: one processor
      case 228: return time(y); // clock_gettime
      case 230: return sleep(z); // clock_nanosleep
      case 257: { // openat
        const path = decoder.decode(bytes.slice(y, bytes.indexOf(0, y))), found = folders(path);
        if (!found) return -ENOENT;
        let n = 3;
        while (files.has(n)) n++;
        files.set(n, [...found]);
        return BigInt(n);
      }
      case 318: for (let i = 0; i < y; i += 65536) crypto.getRandomValues(bytes.subarray(x + i, x + Math.min(y, i + 65536))); return b; // getrandom
      case 60: if (threads.length > 1) { threads = threads.filter((t) => t !== current); if (current.area) give(current.area, current.area + 4096); current = null; throw SWITCH; } // exit
      // falls through
      case 231: status = x & 255; throw END;
    }
    return -ENOSYS;
  }

  const { exports: it } = new WebAssembly.Instance(module, { host: { system_call } });
  memory = it.memory;
  fresh();
  const stack = memory.buffer.byteLength;
  memory.grow(STACK / PAGE);
  fresh();

  // What Linux puts on a new program's stack: its arguments, variables and facts about the system.
  const words = [...args, ...Object.entries(env).map(([k, v]) => `${k}=${v}`)].map((a) => encoder.encode(a)), size = words.reduce((n, w) => n + w.length + 1, 0);
  const strings = stack + STACK - up(size + 16, 16), top = strings - up(8 * (words.length + 5), 16);
  view.setBigUint64(top, BigInt(args.length), true);
  let place = strings;
  words.forEach((w, i) => { bytes.set(w, place); view.setBigUint64(top + 8 + 8 * (i < args.length ? i : i + 1), BigInt(place), true); place += w.length + 1; });
  it.rsp.value = BigInt(top);

  // Runs the current thread until it waits. A finished call leaves the address it returns to under the stack's top.
  function follow(address) {
    for (;;) {
      const f = it.table.get(address - about.text);
      if (!f) throw new Error(`the program can't go on at ${(address - BASE).toString(16)}`);
      f();
      fresh();
      address = Number(view.getBigUint64(Number(it.rsp.value) - 8, true));
    }
  }
  let next = about.entry;
  // Runs until every thread waits, and returns whether the program can go on later.
  function run() {
    if (stopped) throw stopped;
    try {
      for (;;) {
        if (next === null) {
          let result;
          const thread = threads.find((t) => (result = t.ready?.()) !== undefined);
          if (!thread) {
            if (threads.every((t) => t.sleeps && t.until === Infinity)) throw new Error('all threads of the program wait for each other');
            return true;
          }
          if (thread !== current) it.restore(thread.area);
          current = thread;
          thread.ready = null;
          it.rax.value = result;
          next = Number(it.rcx.value);
        }
        const address = next;
        next = null;
        try { follow(address); } catch (error) { if (error !== SWITCH) throw error; }
        fresh();
        // Another thread will use the registers.
        if (current && (threads.length > 1 || current.area)) keep(current);
      }
    } catch (error) {
      if (error === END) return false;
      throw stopped = error;
    }
  }

  return {
    run,
    // The program's answer to the system when it ends.
    get status() { return status; },
    // Milliseconds until a sleeping thread goes on, or Infinity.
    get rest() { return Math.max(0, Math.min(...threads.map((t) => t.until ?? Infinity)) - performance.now()); },
    get memory() { return memory.buffer.byteLength; },
    get mapped() { return mapped; },
    get systemCalls() { return calls; },
  };
}

// A program that answers one message after another, each after its length.
export function start(module, about, folders) {
  let input = new Uint8Array(0), at = 0, output = [], stopped = null;
  const it = open(module, about, {
    args: ['core'],
    folders,
    read(most) {
      if (at === input.length) return null;
      const part = input.subarray(at, at + most);
      at += part.length;
      return part;
    },
    write(stream, part) { if (stream === 1) output.push(part); },
  });
  const go = () => {
    try { if (it.run()) return; } catch (error) { throw stopped = error; }
    throw stopped = new Error('the program ended');
  };
  go();
  return {
    get memory() { return it.memory; },
    get mapped() { return it.mapped; },
    get systemCalls() { return it.systemCalls; },
    // Sends a message and returns the answer, both without their length.
    call(request) {
      if (stopped) throw stopped;
      input = new Uint8Array(4 + request.length);
      new DataView(input.buffer).setUint32(0, request.length, true);
      input.set(request, 4);
      output = [];
      at = 0;
      go();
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
