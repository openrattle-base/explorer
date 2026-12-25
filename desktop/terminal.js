// The terminal's window. The shell in it is a Rattle program, desk/src/shell.rt. It asks this file to run other
// programs, and each of those gets a worker of its own.
import { make, openWindow } from './desktop.js';
import { program, about, runnerUrl, base } from './programs.js';
import { Screen } from './screen.js';
import { openView } from './viewer.js';
import { scene } from './scenes.js';

const encoder = new TextEncoder(), decoder = new TextDecoder(), number = new Intl.NumberFormat('en-US');
const modules = new Map(), sessions = [];

const README = `This is a shell written in Rattle, with files that live in this page's memory.
Nothing is sent anywhere, and closing the window forgets all of it.

The programs in /programs are finished Linux programs, which this page translates to
WebAssembly when you run them. All but mandelbrot are Anthropic's own Rattle examples.

  compress < poem.txt > poem.z        a zlib whose answers are proved correct
  decompress < poem.z
  ray < town.scene > town.ppm         a ray tracer, also proved correct
  open town.ppm
  mandelbrot                          a zoom in colors, by us

Drop a file on this window to put it here. If it is a Linux program that Rattle
built, type ./ and its name to run it.
`;
const POEM = `A snake lay coiled inside a word,
and no one saw it, no one heard.
It did not bite. It did not hide.
It shook its tail at those outside.

A careful snake has this to teach:
be loud before you come in reach.
A line that rattles, plain and clear,
has kept more feet from harm than fear.
`;

let files = null;
// What is on a new terminal's disk.
async function disk() {
  const get = async (path) => { const it = await fetch(`${base()}/${path}`); if (!it.ok) throw new Error(`${path} can't be loaded`); return new Uint8Array(await it.arrayBuffer()); };
  const [compress, decompress, ray, mandelbrot, stairs, town] = await Promise.all(['compress', 'decompress', 'ray', 'mandelbrot', 'stairs.scene', 'town.scene'].map(get)), size = { width: 320, height: 180 };
  return [['/home/readme.txt', encoder.encode(README)], ['/home/poem.txt', encoder.encode(POEM)], ['/home/stairs.scene', scene(stairs, size)], ['/home/town.scene', scene(town, size)], ['/programs/compress', compress], ['/programs/decompress', decompress], ['/programs/mandelbrot', mandelbrot], ['/programs/ray', ray]];
}

// Takes messages of known parts out of a stream of bytes.
function parts(read) {
  let list = [], size = 0, need = 0;
  const take = (n) => {
    const out = new Uint8Array(n);
    for (let at = 0; at < n;) { const it = list[0].subarray(0, n - at); out.set(it, at); at += it.length; it.length === list[0].length ? list.shift() : list[0] = list[0].subarray(it.length); }
    size -= n;
    return out;
  };
  const steps = read();
  need = steps.next().value;
  return (bytes) => { list.push(bytes); size += bytes.length; while (size >= need) need = steps.next(take(need)).value; };
}
const u32 = (b) => new DataView(b.buffer).getUint32(0, true);

export function openTerminal() {
  const win = openWindow('term', 'Terminal', 860, 540), room = make('div', { className: 'term' }), foot = make('p', { className: 'term-foot' });
  const input = make('input', { type: 'text', className: 'term-input', autocomplete: 'off', spellcheck: false, maxLength: 20000 });
  input.setAttribute('aria-label', 'Command');
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('enterkeyhint', 'send');
  win.body.classList.add('term-body');
  const screen = new Screen(room);
  screen.list.append();
  room.append(input);
  let shell = null, running = null, spare = null, isReady = false, isEnded = false, waiting = [], history = [], at = 0, kept = '', asked = null;

  screen.onDraw = () => { const line = screen.list.children[screen.y]; if (line) Object.assign(input.style, { top: `${line.offsetTop}px`, left: `calc(${screen.x}ch + 14px)`, width: `calc(100% - ${screen.x}ch - 28px)` }); };
  const type = (bytes) => shell.postMessage({ input: typeof bytes === 'string' ? encoder.encode(bytes) : bytes });
  const say = (text) => { foot.textContent = text; };
  const start = (worker, details) => worker.postMessage({ start: details });

  // A program that the shell asked for.
  async function run(flags, words, elf, given) {
    const key = [...new Uint8Array(await crypto.subtle.digest('SHA-256', elf))].map((b) => b.toString(16).padStart(2, '0')).join(''), known = modules.get(key), name = words[0].split('/').pop();
    const worker = spare ?? new Worker(runnerUrl(), { type: 'module' }), out = [];
    spare = null;
    const finish = (status, note) => {
      if (running !== mine) return;
      running = null;
      screen.least = 0;
      const size = out.reduce((n, b) => n + b.length, 0), answer = new Uint8Array(5 + size);
      answer[0] = status;
      new DataView(answer.buffer).setUint32(1, size, true);
      let to = 5;
      for (const b of out) { answer.set(b, to); to += b.length; }
      if (note) screen.write(`${screen.x ? '\r\n' : ''}\x1b[31m${name}: ${note}\x1b[0m\n`);
      else if (screen.x && !(flags & 2)) screen.write('\n');
      type(answer);
    };
    const mine = running = { worker, takesInput: !(flags & 1), stop() { worker.terminate(); finish(130, 'stopped'); } };
    worker.onmessage = ({ data }) => {
      if (data.translated) {
        modules.set(key, data.translated);
        say(`${name}: ${number.format(data.translated.about.instructions)} machine instructions of a Linux program became WebAssembly in ${data.translated.ms.toFixed(0)} ms, here.`);
      }
      if (data.output) data.stream === 1 && flags & 2 ? out.push(data.output) : screen.write(data.output, data.stream);
      if (data.failed !== undefined) { spare = worker; finish(126, data.failed); }
      if (data.done !== undefined) { spare = worker; say(`${name} ran for ${data.ms < 1000 ? `${data.ms.toFixed(0)} ms` : `${(data.ms / 1000).toFixed(1)} s`} and made ${number.format(data.calls)} system calls.`); finish(data.done); }
    };
    worker.onerror = (event) => { worker.terminate(); finish(126, event.message || 'the program could not start'); };
    screen.least = 80;
    if (!known) say(`Translating ${name}...`);
    start(worker, { module: known?.module, about: known?.about, program: known ? null : elf, args: words, input: flags & 1 ? given : null });
  }

  // The shell's messages. desk/src/shell.rt says what they are.
  const hear = parts(function* () {
    for (;;) {
      const kind = String.fromCharCode((yield 1)[0]), part = function* () { const n = u32(yield 4); return n ? yield n : new Uint8Array(0); };
      if (kind === 'L') { isReady = true; next(); }
      if (kind === 'O') { const name = decoder.decode(yield* part()), bytes = yield* part(); openView(name, bytes); }
      if (kind === 'T') { const list = []; for (let n = u32(yield 4); n; n--) list.push(decoder.decode(yield* part())); complete(list); }
      if (kind === 'R') {
        const flags = (yield 1)[0], words = [];
        for (let n = u32(yield 4); n; n--) words.push(decoder.decode(yield* part()));
        const elf = yield* part(), given = yield* part();
        run(flags, words, elf, given);
      }
    }
  });

  function next() {
    if (!isReady || !waiting.length || isEnded) return;
    const { line, file } = waiting.shift();
    isReady = false;
    if (file) { screen.write('\r\x1b[K'); type(encoder.encode(`\x01${file.name}\0${file.bytes.length}\n`)); return type(file.bytes); }
    screen.write(`${line}\n`);
    type(`${line}\n`);
  }
  const enter = (line) => {
    if (running) { if (running.takesInput) { screen.write(`${line}\n`); running.worker.postMessage({ input: encoder.encode(`${line}\n`) }); } return; }
    if (line.trim()) { history = history.filter((it) => it !== line); history.push(line); }
    at = history.length;
    waiting.push({ line });
    next();
  };
  function complete(list) {
    const { word, line } = asked ?? {};
    asked = null;
    if (!list.length || input.value !== line) return;
    let same = list[0];
    for (const it of list) while (!it.startsWith(same)) same = same.slice(0, -1);
    if (same.length > word.length || list.length === 1) input.value = line.slice(0, line.length - word.length) + same + (list.length === 1 && !same.endsWith('/') ? ' ' : '');
    else say(list.slice(0, 40).join('   '));
  }
  const stop = () => {
    if (running) return running.stop();
    screen.write(`${input.value}^C\n`);
    input.value = '';
    waiting = [{ line: '' }];
    next();
  };
  const KEYS = {
    Enter() { const line = input.value; input.value = ''; enter(line); },
    ArrowUp() { if (at === history.length) kept = input.value; if (at) input.value = history[--at]; requestAnimationFrame(() => input.setSelectionRange(9e6, 9e6)); },
    ArrowDown() { if (at < history.length) input.value = ++at === history.length ? kept : history[at]; },
    Tab() { if (running || !isReady || asked) return; const line = input.value; asked = { line, word: /[^ |<>;&]*$/.exec(line)[0] }; type(`\x03${line}\n`); },
  };
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const act = event.ctrlKey ? { c: input.selectionStart === input.selectionEnd && !String(getSelection()) ? stop : null, d: () => running?.takesInput && running.worker.postMessage({ end: true }), l: () => { screen.rows = screen.rows.slice(screen.y, screen.y + 1); screen.y = screen.top = 0; screen.isMoved = true; screen.plan(); } }[event.key.toLowerCase()] : !event.shiftKey && !event.altKey && KEYS[event.key];
    if (act) { event.preventDefault(); event.stopPropagation(); act(); }
  });
  input.addEventListener('paste', (event) => {
    const text = event.clipboardData.getData('text');
    if (!text.includes('\n')) return;
    event.preventDefault();
    const lines = (input.value + text).split(/\r?\n/);
    input.value = lines.pop();
    lines.forEach(enter);
  });
  room.addEventListener('click', () => { if (!String(getSelection())) input.focus({ preventScroll: true }); });

  // Things to try, which also stand in for the keys that phones don't have.
  const TRY = ['help', 'mandelbrot', 'cat poem.txt | sort', 'calc 2^200 / 3', 'compress < poem.txt | hex', 'ray < town.scene > town.ppm; open town.ppm', 'factor 1234567890'];
  const chip = (text, act, cls = '') => make('button', { type: 'button', textContent: text, className: cls, onpointerdown: (event) => event.preventDefault(), onclick: act });
  win.body.append(room, make('div', { className: 'term-try' }, chip('Tab', () => KEYS.Tab(), 'key'), chip('\u2191', () => KEYS.ArrowUp(), 'key'), chip('Stop', stop, 'key stop'), ...TRY.map((text) => chip(text, () => { if (!running) { input.value = ''; enter(text); } }))), foot);

  const put = (name, bytes) => { waiting.push({ file: { name, bytes } }); next(); };
  const session = { win, enter, put, get isBusy() { return !!running; } };
  sessions.push(session);
  const size = new ResizeObserver(() => { screen.measure(); screen.plan(); });
  size.observe(room);
  win.onClose = () => { isEnded = true; size.disconnect(); shell?.terminate(); running?.worker.terminate(); spare?.terminate(); running = null; sessions.splice(sessions.indexOf(session), 1); };
  if (!matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });

  (async () => {
    try {
      say('Loading the shell...');
      const [module, list] = await Promise.all([program('shell'), files ??= disk()]);
      if (isEnded) return;
      shell = new Worker(runnerUrl(), { type: 'module' });
      shell.onmessage = ({ data }) => {
        if (data.output) data.stream === 1 ? screen.write(data.output) : hear(data.output);
        if (data.done !== undefined) win.close();
        if (data.failed) { isEnded = true; screen.write(`\n\x1b[31mThe shell stopped: ${data.failed}\x1b[0m\n`); }
      };
      shell.onerror = (event) => { isEnded = true; screen.write(`The shell could not start: ${event.message}\n`); };
      start(shell, { module, about: about.shell, args: ['shell', '--host'] });
      screen.write('\x1b[1;33mRattle shell\x1b[0m. Type \x1b[1mhelp\x1b[0m, or read \x1b[1mreadme.txt\x1b[0m.\n\n');
      for (const [name, bytes] of list) { type(encoder.encode(`\x01${name}\0${bytes.length}\n`)); type(bytes.slice()); }
      type('\x02\n');
      say('Files here live in this page only. Drop one on this window to add it.');
    } catch (error) { files = null; say(error.message); }
  })();
  return session;
}

// A file that was dropped: into the terminal it was dropped on, or the newest one that is free.
export async function drop(file, on) {
  const bytes = new Uint8Array(await file.arrayBuffer()), isProgram = bytes.length > 64 && u32(bytes.slice(0, 4)) === 0x464c457f;
  if (!on && !isProgram) return false;
  const session = sessions.find((it) => it.win.el === on) ?? sessions.findLast((it) => !it.isBusy) ?? openTerminal(), name = file.name.replace(/[^\w.-]+/g, '-');
  session.put(name, bytes);
  if (isProgram) session.enter(`./${name}`);
  return true;
}
