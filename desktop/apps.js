// The small programs' windows. Rattle works out what they show: desk/src/sum.rt, mines.rt and sha256.rt.
import { make, openWindow, calls, ready } from './desktop.js';
import { calculate, mines, fingerprint, moves, about, task, deskMemory, verify } from './programs.js';
import { sizeText } from './files.js';

const number = new Intl.NumberFormat('en-US');

export function openSums() {
  const win = openWindow('sums', 'Calculator', 380, 560);
  const input = make('input', { type: 'text', maxLength: 4000, value: '', placeholder: '2^1000', autocomplete: 'off', spellcheck: false });
  input.setAttribute('aria-label', 'Sum');
  input.inputMode = 'none';
  const value = make('output'), note = make('p', { className: 'sum-note' });
  const show = () => {
    const text = input.value.trim().replaceAll('\u00d7', '*').replaceAll('\u00f7', '/').replaceAll('\u2212', '-');
    value.className = '';
    if (!text) { value.textContent = '0'; note.textContent = 'Nothing is rounded: whole numbers can be of any size, and fractions stay fractions.'; return; }
    try {
      const it = calculate(text), digits = it.value.replace(/\D/g, '').length;
      value.textContent = it.fraction ? `${it.value}\u2026` : it.value;
      value.className = digits > 60 ? 'long' : digits > 14 ? 'wide' : '';
      note.textContent = it.fraction && it.fraction.length < 90 ? `exactly ${it.fraction}` : digits > 14 ? `${number.format(digits)} digits` : '';
    } catch (error) { note.textContent = error.message; }
  };
  const press = (key) => {
    if (key === 'C') input.value = '';
    else if (key === '\u232b') input.value = input.value.slice(0, -1);
    else if (key === '=') { if (!value.className && value.textContent && !note.textContent.endsWith('.')) input.value = value.textContent.replace('\u2026', ''); } else input.setRangeText(key, input.selectionStart, input.selectionEnd, 'end');
    show();
  };
  const keys = make('div', { className: 'keys' }, ...['C', '(', ')', '\u232b', '^', '!', '%', '\u00f7', '7', '8', '9', '\u00d7', '4', '5', '6', '\u2212', '1', '2', '3', '+', '0', '.', '='].map((key) =>
    make('button', { type: 'button', textContent: key, className: key === '=' ? 'equals' : /[\d.]/.test(key) ? 'digit' : '', onpointerdown: (event) => event.preventDefault(), onclick: () => press(key) })));
  win.body.classList.add('sums');
  win.body.append(input, value, note, keys);
  input.addEventListener('input', show);
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') press('='); if (event.key === 'Escape') { press('C'); event.stopPropagation(); } });
  show();
  if (!matchMedia('(pointer: coarse)').matches) input.focus();
}

export function openMines() {
  const LEVELS = { Easy: [9, 9, 10], Medium: [16, 16, 40], Hard: [30, 16, 99] };
  const win = openWindow('mines', 'Mines', 520, 620);
  const field = make('div', { className: 'field' }), left = make('b'), time = make('b', { textContent: '0' }), state = make('p', { className: 'mines-state' });
  state.setAttribute('role', 'status');
  let now, from = 0, flags = false, level = 'Easy';
  const FLAG = '<svg viewBox="0 0 16 16"><path d="M5 2v12" stroke="#10131a" stroke-width="1.600"/><path fill="#d0282b" d="M5.500 2l7 3.200-7 3.300z"/></svg>', MINE = '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="4.500" fill="#10131a"/><path d="M8 1.500v13M1.500 8h13M3.500 3.500l9 9M12.500 3.500l-9 9" stroke="#10131a" stroke-width="1.300"/></svg>';
  function draw(it) {
    if (!now || now.squares.length !== it.squares.length) field.replaceChildren(...[...it.squares].map((_, i) => { const b = make('button', { type: 'button' }); b.dataset.i = i; return b; }));
    field.style.setProperty('--w', it.width);
    field.style.setProperty('--h', it.height);
    it.squares.forEach((s, i) => {
      if (now?.squares.length === it.squares.length && now.squares[i] === s) return;
      const el = field.children[i];
      el.className = s < 9 ? `open n${s}` : s === 12 ? 'hit' : '';
      el.innerHTML = s && s < 9 ? s : s === 10 ? FLAG : s === 11 || s === 12 ? MINE : s === 13 ? '\u00d7' : '';
      el.setAttribute('aria-label', `Row ${Math.floor(i / it.width) + 1}, column ${i % it.width + 1}: ${s < 9 ? s || 'empty' : s === 10 ? 'flag' : s > 10 ? 'mine' : 'closed'}`);
    });
    now = it;
    left.textContent = it.left;
    if (it.state) { state.textContent = it.state === 1 ? `Cleared in ${time.textContent} seconds.` : 'That was a mine.'; from = 0; }
  }
  const begin = () => { from = 0; now = null; time.textContent = '0'; state.textContent = 'Right click, or a long press, puts up a flag.'; draw(mines('N', ...LEVELS[level], crypto.getRandomValues(new Int32Array(1))[0])); };
  const act = (kind, i) => { if (now.state) return; if (!from) from = performance.now(); draw(mines(kind, i)); };
  let held = 0, wasHeld = false;
  field.addEventListener('pointerdown', (event) => { wasHeld = false; const i = event.target.closest('button')?.dataset.i; if (event.pointerType === 'touch' && i) held = setTimeout(() => { wasHeld = true; act('F', Number(i)); }, 380); });
  for (const kind of ['pointerup', 'pointercancel', 'pointermove']) field.addEventListener(kind, (event) => { if (kind !== 'pointermove' || Math.hypot(event.movementX, event.movementY) > 6) clearTimeout(held); });
  field.addEventListener('click', (event) => { const i = event.target.closest('button')?.dataset.i; if (i && !wasHeld) act(flags ? 'F' : 'O', Number(i)); });
  field.addEventListener('contextmenu', (event) => { event.preventDefault(); const i = event.target.closest('button')?.dataset.i; if (i && !wasHeld) act('F', Number(i)); });
  const pick = make('div', { className: 'levels' }, ...Object.keys(LEVELS).map((name) => make('button', { type: 'button', textContent: name, onclick: (event) => {
    level = name;
    for (const it of pick.children) it.setAttribute('aria-pressed', it === event.target);
    begin();
  } })));
  pick.firstChild.setAttribute('aria-pressed', true);
  const flagging = make('button', { type: 'button', className: 'plain', textContent: 'Flags: off', onclick: () => { flags = !flags; flagging.textContent = `Flags: ${flags ? 'on' : 'off'}`; } });
  win.body.classList.add('mines');
  win.body.append(make('div', { className: 'mines-bar' }, pick, make('span', {}, 'Mines ', left), make('span', {}, 'Time ', time), flagging, make('button', { type: 'button', className: 'plain', textContent: 'New game', onclick: begin })), make('div', { className: 'field-room' }, field), state);
  const timer = setInterval(() => { if (from) time.textContent = Math.floor((performance.now() - from) / 1000); }, 250);
  win.onClose = () => clearInterval(timer);
  begin();
}

export function openPrint(file) {
  const win = openWindow('print', file?.name ?? 'Fingerprint', 520, 380), pad = make('div', { className: 'pad print' });
  win.body.append(pad);
  const pick = () => { const input = make('input', { type: 'file', onchange: () => { if (input.files[0]) run(input.files[0]); } }); input.click(); };
  const again = (text) => make('button', { type: 'button', className: 'primary', textContent: text, onclick: pick });
  async function run(it) {
    win.title(it.name);
    const bar = make('progress', { max: 1, value: 0 });
    pad.replaceChildren(make('h2', { textContent: it.name }), make('p', { textContent: `${number.format(it.size)} bytes` }), bar);
    try {
      const { hash, ms } = await fingerprint(it, (part) => { bar.value = part; });
      const copy = make('button', { type: 'button', className: 'plain', textContent: 'Copy', onclick: () => navigator.clipboard.writeText(hash).then(() => { copy.textContent = 'Copied'; }) });
      bar.replaceWith(make('p', { className: 'hash' }, make('small', { textContent: 'SHA-256' }), make('code', { textContent: hash })), make('p', { textContent: `Rattle read it in ${ms.toFixed(1)} ms${ms > 1 ? `, ${sizeText(it.size / ms * 1000)} a second` : ''}. The file never left your computer.` }), make('p', {}, copy, ' ', again('Another file')));
    } catch (error) { bar.replaceWith(make('p', { textContent: `The file can't be read: ${error.message}` }), again('Another file')); }
  }
  if (file) return run(file);
  pad.append(make('h2', { textContent: 'A file\'s fingerprint' }), make('p', { textContent: 'Two files with the same SHA-256 are the same file. Check a download against the value its maker published, or drop a file anywhere on this desktop.' }), again('Choose a file'));
}

export function openActivity() {
  const win = openWindow('activity', 'Activity', 660, 540), stats = make('div', { className: 'stats' }), rows = make('tbody');
  win.body.append(make('div', { className: 'pad' }, stats, make('table', { className: 'calls', innerHTML: '<thead><tr><th>What the file core did</th><th>Items</th><th>Time</th></tr></thead>' }, rows)));
  const stat = (value, label) => make('div', {}, make('b', { textContent: value }), label);
  let shown = null;
  const draw = async () => {
    if (win.el.hidden || document.hidden) return;
    const it = await task('usage');
    stats.replaceChildren(stat(number.format(moves.count), 'window decisions by Rattle'), stat(`${(moves.ms / Math.max(moves.count, 1) * 1000).toFixed(0)} \u00b5s`, 'each, on average'), stat(it.copies, 'file cores running'), stat(sizeText(it.bytes + deskMemory()), 'memory they hold'), stat(number.format(performance.getEntriesByType('resource').filter((e) => e.startTime > ready.at).length), 'downloads since it started'));
    if (shown === calls[0]) return;
    shown = calls[0];
    rows.replaceChildren(...calls.map((c) => make('tr', {}, make('td', { textContent: c.what }), make('td', { textContent: number.format(c.items) }), make('td', { textContent: `${c.ms.toFixed(2)} ms` }))));
  };
  const timer = setInterval(draw, 500);
  win.onClose = () => clearInterval(timer);
  draw();
}

// A site that adds a program of its own can say so here.
export const ABOUT = { extra: '' };

export function openAbout() {
  const win = openWindow('about', 'About', 680, 640), steps = make('ol', { className: 'checks' });
  const { explorer_core: files, desk_core: desk } = about;
  const check = make('button', { type: 'button', className: 'primary', textContent: 'Check it here', onclick: async () => {
    check.disabled = true;
    steps.replaceChildren();
    try { for (const name of ['explorer_core', 'desk_core', 'shell', 'ray']) await verify(name, (text) => steps.append(make('li', { textContent: text }))); } catch (error) { steps.append(make('li', { className: 'bad', textContent: error.message })); }
    check.disabled = false;
  } });
  const pad = make('div', { className: 'pad' });
  pad.innerHTML = `<h2>Rattle Desktop</h2>
    <p>Programs written in Rattle run this desktop, inside your browser. They work without a server.</p>
    <h3>Written in Rattle</h3><p>Where every window is and what dragging, snapping and the task bar do. Reading, sorting, filtering and searching folders. The calculator's arithmetic, the mine field and SHA-256. The terminal's shell, with its files and pipes.</p>
    <h3>Written by Anthropic</h3><p>The ray tracer, and <code>compress</code> and <code>decompress</code> in the terminal, are examples from <a href="https://github.com/anthropics/rattle/tree/main/rattle/examples" target="_blank" rel="noopener">their Rattle repository</a> (Apache-2.0). We built them unchanged.</p>
    <h3>Written in JavaScript</h3><p>Drawing all of that, and the loader that answers the programs' system calls.</p>
    <h3>How it runs</h3><p>Anthropic's Rattle compiles only for Linux on x86-64. So our translator turns the finished Linux programs into WebAssembly. You can repeat that here and compare the result with what this page runs.</p>
    <p data-id="check"></p>
    <h3>What is proved</h3><p>${files.proved && desk.proved && about.shell.proved && about.mandelbrot.proved ? 'The Rattle compiler proved our own Linux programs memory safe. For Anthropic\u2019s, it checked proofs that their answers are right too.' : 'This copy has a test build in it that skipped the proof.'} The translator, the loader and the drawing are outside that proof. They are tested: Linux and WebAssembly give the same answers, byte for byte. That our own programs' answers are right is tested too, and not proved.</p>
    ${ABOUT.extra}
    <h3>Your files</h3><p>If you open a folder of your own, only this page sees its names, sizes and dates. Nothing is sent anywhere, and nothing can be changed.</p>
    <p><a href="https://github.com/openrattle-base/explorer" target="_blank" rel="noopener">Source, tests and the Windows app</a></p>
    <h3>Whose is it</h3><p>Rattle is Anthropic's research preview. OpenRattle is an independent community project at openrattle.dev, not affiliated with or endorsed by Anthropic or Microsoft.</p>`;
  pad.querySelector('[data-id=check]').replaceWith(check, steps);
  win.body.append(pad);
}
