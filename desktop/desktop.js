// Draws the desktop: windows, a task bar and a start menu. Rattle programs decide what is in them.
// This file sends what the pointer did to one of them and puts the windows where it says.
import { openFiles, places, folderIcon, fileIcon, extension, COLORS, sizeText, day } from './files.js';
import { load, task, windows } from './programs.js';
import { ICONS } from './icons.js';
import { openSums, openMines, openPrint, openActivity, openAbout } from './apps.js';
import { openTerminal, drop } from './terminal.js';
import { openRay } from './ray.js';
import { GAMES, openGame } from './games.js';

export const $ = (id) => document.getElementById(id);
export const make = (tag, props = {}, ...children) => { const it = Object.assign(document.createElement(tag), props); it.append(...children); return it; };
const small = () => matchMedia('(max-width: 640px)').matches;
const number = new Intl.NumberFormat('en-US');
const desk = $('desk');

/* ---- Windows ---- */

const wins = new Map(), APPS = new Map();
let layout = { windows: [] };
const appNumber = (id) => [...APPS.keys()].indexOf(id);

// Everything that happens to a window goes through here.
export function send(kind, ...list) {
  layout = windows(kind, ...list);
  const still = new Set();
  layout.windows.forEach((it, order) => {
    still.add(it.id);
    const win = wins.get(it.id);
    if (!win) return;
    const { el } = win;
    el.hidden = it.isHidden;
    el.classList.toggle('front', it.isFront);
    el.classList.toggle('full', it.mode === 1);
    el.classList.toggle('placed', it.mode !== 0);
    Object.assign(el.style, { left: `${it.x}px`, top: `${it.y}px`, width: `${it.width}px`, height: `${it.height}px`, zIndex: 10 + order });
  });
  for (const [id, win] of wins) if (!still.has(id)) { wins.delete(id); win.onClose?.(); win.el.remove(); }
  $('snap').hidden = !layout.snap;
  if (layout.snap) Object.assign($('snap').style, { left: `${layout.snap.x + 6}px`, top: `${layout.snap.y + 6}px`, width: `${layout.snap.width - 12}px`, height: `${layout.snap.height - 12}px`, zIndex: 8 + layout.windows.length });
  if (kind !== 'X') drawTasks();
  return layout;
}
const front = () => layout.windows.find((it) => it.isFront);

export function openWindow(app, title, width, height, options = {}) {
  const el = make('section', { className: 'win' });
  el.setAttribute('aria-label', title);
  const name = make('span', { textContent: title });
  const button = (label, path, act, cls = '') => {
    const it = make('button', { type: 'button', title: label, className: cls, innerHTML: `<svg viewBox="0 0 10 10"><path d="${path}"/></svg>`, onclick: act });
    it.setAttribute('aria-label', label);
    return it;
  };
  send('O', appNumber(app), options.keep ? 1 : 0, width, height);
  const { id } = layout.windows.at(-1), win = { id, app, el, ...options };
  wins.set(id, win);
  const bar = make('div', { className: 'win-title' }, make('i', { className: 'app-icon', innerHTML: ICONS[app] }), name,
    button('Minimize', 'M0 5h10', () => send('H', id)), button('Maximize', 'M.5.5h9v9h-9z', () => send('M', id), 'max'), button('Close', 'M0 0l10 10M10 0L0 10', () => send('C', id)));
  const body = make('div', { className: 'win-body' });
  // Pulled by its title it moves, and by an edge or a corner it changes size.
  el.append(bar, body, ...[1, 2, 4, 8, 5, 6, 9, 10].map((edges) => { const it = make('i', { className: `edge e${edges}` }); it.onpointerdown = (event) => pull(id, edges, event); return it; }));
  Object.assign(win, { body, title: (text) => { name.textContent = text; el.setAttribute('aria-label', text); }, close: () => send('C', id) });
  el.addEventListener('pointerdown', () => { if (front()?.id !== id) send('F', id); }, true);
  bar.addEventListener('dblclick', (event) => { if (!event.target.closest('button') && !small()) send('M', id); });
  bar.addEventListener('pointerdown', (event) => { if (!event.target.closest('button')) pull(id, 0, event); });
  desk.append(el);
  send('F', id);
  return win;
}

function pull(id, edges, down) {
  if (down.button || small()) return;
  const target = down.currentTarget, box = desk.getBoundingClientRect(), at = (event) => [event.clientX - box.left, event.clientY - box.top];
  target.setPointerCapture(down.pointerId);
  send('P', id, edges, ...at(down));
  document.body.classList.add('pulling');
  let next = null;
  const move = (event) => {
    if (!next) requestAnimationFrame(() => { if (next) send('X', ...next); next = null; });
    next = at(event);
  };
  const up = () => {
    target.removeEventListener('pointermove', move);
    document.body.classList.remove('pulling');
    if (next) send('X', ...next);
    next = null;
    send('U');
  };
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', up, { once: true });
  target.addEventListener('pointercancel', up, { once: true });
}

/* ---- Programs ---- */

// What the file core did for this page. Each entry is one real call, with its measured time.
export const ready = { at: 0 };
export const calls = [], seen = new Set();
function onCall(what, ms, items, id) {
  if (seen.has(id)) return;
  seen.add(id);
  calls.unshift({ what, ms, items });
  calls.length = Math.min(calls.length, 200);
  $('tray-ms').textContent = `${ms.toFixed(1)} ms`;
}

const once = (id, act) => () => { const old = layout.windows.find((it) => it.app === appNumber(id)); if (old) send('F', old.id); else act(); };
export const addApp = (id, name, open, { icon, alone = false } = {}) => { if (icon) ICONS[id] = icon; APPS.set(id, { name, open: alone ? once(id, open) : open }); };

function files(options = {}) {
  const win = openWindow('files', 'Files', 980, 620);
  const it = openFiles(win.body, { ...options, onCall, onTitle: win.title, onFile: properties, onChoose: choose });
  win.onClose = it.close;
}
addApp('files', 'Files', files);
addApp('term', 'Terminal', openTerminal);
addApp('ray', 'Ray tracer', openRay, { alone: true });
for (const [id, { name }] of Object.entries(GAMES)) addApp(id, name, () => openGame(id), { alone: true });
addApp('sums', 'Calculator', openSums, { alone: true });
addApp('mines', 'Mines', openMines, { alone: true });
addApp('print', 'Fingerprint', () => openPrint());
addApp('activity', 'Activity', openActivity, { alone: true });
addApp('about', 'About', openAbout, { alone: true });

// A folder on the visitor's own computer. Only the names, sizes and dates are read, and only by this page.
let chosen = 0;
async function choose(then = (place) => files({ place })) {
  let details, name;
  if (window.showDirectoryPicker) {
    const handle = await showDirectoryPicker().catch(() => null);
    if (!handle) return;
    details = { handle };
    name = handle.name;
  } else {
    const input = make('input', { type: 'file', webkitdirectory: true, multiple: true });
    await new Promise((resolve) => { input.onchange = resolve; input.click(); });
    if (!input.files.length) return;
    details = { files: [...input.files] };
    name = input.files[0].webkitRelativePath.split('/')[0] || 'Your files';
  }
  const place = `own${++chosen}`;
  await task('choose', { root: place, ...details });
  places.set(place, { name: name || 'Your folder', folders: [] });
  then(place);
}

function properties(place, path, [name, , size, time]) {
  if (place !== 'samples') return task('file', { root: place, path }).then((file) => file && openPrint(file));
  const win = openWindow('about', name.split('/').at(-1), 400, 300), line = (label, value) => make('p', {}, make('small', { textContent: `${label}: ` }), value);
  win.body.append(make('div', { className: 'pad' }, line('Place', path), line('Size', sizeText(size)), line('Modified', day.format(time)), make('p', { textContent: 'This is a sample: a name, a size and a date. Open a folder of your own to see real files.' })));
}

/* ---- Icons, task bar and clock ---- */

const appButton = (id, act) => make('button', { type: 'button', onclick: act }, make('i', { className: 'app-icon', innerHTML: ICONS[id] }), APPS.get(id).name);
function drawTasks() {
  const now = front();
  $('tasks').replaceChildren($('start-button'), ...[...APPS.keys()].flatMap((id) => {
    const app = appNumber(id), mine = layout.windows.some((it) => it.app === app && !(it.isHidden && wins.get(it.id)?.keep));
    // A game is in the task bar while it is open.
    if (GAMES[id] && !mine) return [];
    const it = appButton(id, () => { start(false); if (send('T', app).wantsNew) APPS.get(id).open(); });
    it.lastChild.remove();
    it.title = APPS.get(id).name;
    it.setAttribute('aria-label', APPS.get(id).name);
    it.className = `${mine ? 'open' : ''} ${now?.app === app ? 'front' : ''}`;
    return it;
  }));
}
const tick = () => { const d = new Date(); $('clock').textContent = `${d.toLocaleTimeString([], { timeStyle: 'short' })}\n${d.toLocaleDateString()}`; };

/* ---- Start menu ---- */

function start(open = $('start').hidden) {
  $('start').hidden = !open;
  $('start-button').setAttribute('aria-expanded', open);
  if (!open) return;
  $('start-find').value = '';
  find('');
  if (!matchMedia('(pointer: coarse)').matches) $('start-find').focus();
}
let asked = 0, typing;
async function find(text) {
  const mine = ++asked;
  $('start-apps').hidden = !!text;
  $('start-found').hidden = !text;
  if (!text) return;
  $('start-note').textContent = 'Searching...';
  try {
    const place = [...places.keys()].at(-1), { name } = places.get(place);
    const it = await task('list', { session: 'start', root: place, path: '', search: text, filter: '', column: 0, descending: 0, start: 0, count: 50, fresh: false });
    if (mine !== asked) return;
    onCall(`Search ${name} for "${text}"`, it.readMs, it.count, it.readAt);
    $('start-note').textContent = `${number.format(it.count)} found in ${name}. Rattle searched every folder in ${it.readMs.toFixed(0)} ms, here in your browser.`;
    $('start-list').replaceChildren(...it.rows.map((row) => {
      const at = row[0].lastIndexOf('/'), leaf = row[0].slice(at + 1), folder = row[0].slice(0, Math.max(at, 0));
      const button = make('button', { type: 'button', innerHTML: row[1] ? folderIcon : fileIcon(COLORS[extension(leaf)] ?? '#7a8194') }, make('span', { textContent: leaf }), make('small', { textContent: folder || name }));
      button.onclick = () => { start(false); files(row[1] ? { place, path: row[0] } : { place, path: folder, find: leaf }); };
      return button;
    }));
  } catch (error) { if (mine === asked) $('start-note').textContent = error.message; }
}

/* ---- The desktop's own menu ---- */

const WALLS = ['blue', 'night', 'paper'];
let wall = 0;
function menu(event) {
  if (event.target.closest('.win')) return;
  event.preventDefault();
  const item = (name, act) => { const it = make('button', { type: 'button', textContent: name, onclick: () => { $('menu').hidden = true; act(); } }); it.setAttribute('role', 'menuitem'); return it; };
  $('menu').replaceChildren(item('Open your own folder', () => choose()), item('Open a terminal', () => openTerminal()), item('Open 100,000 files', () => files({ path: '100,000 files' })), item('Next wallpaper', () => { document.body.dataset.wall = WALLS[wall = (wall + 1) % 3]; }), item('Activity', APPS.get('activity').open), item('About this desktop', APPS.get('about').open));
  $('menu').hidden = false;
  Object.assign($('menu').style, { left: `${Math.min(event.clientX, innerWidth - 220)}px`, top: `${Math.min(event.clientY, innerHeight - 200)}px` });
  $('menu').firstChild.focus();
}

export async function boot({ programs = 'programs', worker = new URL('worker.js', import.meta.url), runner = new URL('runner.js', import.meta.url) } = {}) {
  tick();
  setInterval(tick, 5000);
  try { await load(programs, worker, runner); } catch (error) {
    desk.append(make('p', { className: 'failed', textContent: `The desktop could not start: ${error.message}. It needs a browser from 2023 or later.` }));
    throw error;
  }
  const size = () => send('D', desk.clientWidth, desk.clientHeight);
  size();
  addEventListener('resize', size);
  const icon = (id) => appButton(id, () => { start(false); APPS.get(id).open(); }), own = () => make('button', { type: 'button', onclick: () => { start(false); choose(); } }, make('i', { className: 'app-icon', innerHTML: ICONS.own }), 'Your folder');
  $('icons').append(own(), ...[...APPS.keys()].map(icon));
  $('start-apps').append(...[...APPS.keys()].map(icon), own());
  $('start-find').addEventListener('input', (event) => { clearTimeout(typing); typing = setTimeout(() => find(event.target.value.trim()), 60); });
  $('start-find').addEventListener('keydown', (event) => { if (event.key === 'Enter') $('start-list').firstChild?.click(); });
  $('start-button').onclick = () => start();
  $('tray').onclick = () => { start(false); APPS.get('activity').open(); };
  desk.addEventListener('contextmenu', menu);
  addEventListener('pointerdown', (event) => {
    if (!event.target.closest('#menu')) $('menu').hidden = true;
    if (!event.target.closest('#start, #start-button')) start(false);
  });
  addEventListener('keydown', (event) => { if (event.key === 'Escape') { $('menu').hidden = true; start(false); } });
  // A program that is dropped runs, and any other file gets its fingerprint. The terminal takes all of them.
  addEventListener('dragover', (event) => event.preventDefault());
  addEventListener('drop', (event) => { event.preventDefault(); const on = event.target.closest('.win'); [...event.dataTransfer.files].slice(0, 4).reduce(async (before, file) => { await before; if (!await drop(file, on?.querySelector('.term') && on)) openPrint(file); }, null); });
  ready.at = performance.now();
  $('tray-ms').textContent = 'ready';
  files({ path: '100,000 files' });
}
