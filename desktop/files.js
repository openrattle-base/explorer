// The Files window. It asks the file core for the rows in sight, 200 at a time, and draws them.
import { task, showProgress } from './programs.js';

const ROW = 30, PAGE = 200;
const FOLDERS = ['100,000 files', '10,000 photos', 'Documents', 'Hard to sort', 'Rattle standard library'];
export const folderIcon = '<svg class="rx-icon" viewBox="0 0 16 16"><path fill="#f5b82e" d="M1 3.5A1.5 1.5 0 0 1 2.5 2h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 15 5.3v7.2a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12.5z"/><path fill="#ffd25e" d="M1 6.4h14v6.1a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12.5z"/></svg>';
export const fileIcon = (color) => `<svg class="rx-icon" viewBox="0 0 16 16"><path fill="#fff" stroke="#a9afbd" d="M3 1.5h6.5L13 5v9.5H3z"/><path fill="${color}" d="M5 8h6v1.3H5zm0 2.6h4.4v1.3H5z"/></svg>`;
export const COLORS = { pdf: '#d0282b', jpg: '#0b7a43', png: '#0b7a43', heic: '#0b7a43', svg: '#0b7a43', psd: '#0b7a43', mp3: '#8a3ffc', mp4: '#8a3ffc', zip: '#b7791f', docx: '#1f4fff', xlsx: '#0b7a43', rt: '#004cff', rs: '#b7410e' };

const format = new Intl.NumberFormat('en-US');
export const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
export function sizeText(n) {
  if (n < 1024) return `${n} bytes`;
  let unit = -1;
  while (n >= 1024 && unit < 3) { n /= 1024; unit++; }
  return `${n.toPrecision(n >= 1000 ? 4 : 3)} ${['KB', 'MB', 'GB', 'TB'][unit]}`;
}
export const extension = (name) => { const at = name.lastIndexOf('.'); return at > 0 ? name.slice(at + 1).toLowerCase() : ''; };

const TEMPLATE = `    <div class="rx-bar">
      <button data-id="back" aria-label="Back"><svg viewBox="0 0 20 20"><path d="M16 10H4m5-5-5 5 5 5"/></svg></button>
      <button data-id="up" aria-label="Up one folder"><svg viewBox="0 0 20 20"><path d="M10 16V4m-5 5 5-5 5 5"/></svg></button>
      <button data-id="fresh" aria-label="Read the folder again"><svg viewBox="0 0 20 20"><path d="M16 10a6 6 0 1 1-2-4.5M16 3v3.5h-3.5"/></svg></button>
      <div class="rx-path" data-id="path"></div>
      <form class="rx-find" data-id="form" role="search"><input data-id="filter" type="search" maxlength="100" placeholder="Filter, or Enter to search" aria-label="Filter this folder, or press Enter to search below it" autocomplete="off"></form>
    </div>
    <div class="rx-body">
      <nav class="rx-side" data-id="side" aria-label="Folders"></nav>
      <div class="rx-main">
        <div class="rx-head" data-id="head"><button data-column="0">Name</button><button data-column="2">Date modified</button><button data-column="3">Type</button><button data-column="1">Size</button></div>
        <div class="rx-list" data-id="list" tabindex="0" role="listbox" aria-label="Files"><div data-id="space"></div><p class="rx-note" data-id="note" role="status"></p></div>
      </div>
    </div>
    <div class="rx-foot"><span data-id="count"></span><span data-id="time"></span></div>
`;

// The folders that are open in the page: the samples, and those that the visitor chose.
export const places = new Map([['samples', { name: 'Samples', folders: FOLDERS }]]);
let sessions = 0;

export function openFiles(root, { place = 'samples', path = '', search = '', find = '', onTitle = () => {}, onCall = () => {}, onFile = () => {}, onChoose = () => {} } = {}) {
const session = ++sessions;
root.classList.add('rx');
root.innerHTML = TEMPLATE;
const $ = (id) => root.querySelector(`[data-id="${id}"]`);
const list = $('list'), space = $('space'), note = $('note');
let select = '';
const state = { place, path: '', search: '', filter: '', column: 0, descending: 0 };
let shown = 0, pages = new Map(), wanted = 0, picked = -1, behind = [], number = 0, frame = 0;

async function fetchPage(start, fresh) {
  const mine = number;
  const { place, ...rest } = state;
  const body = await task('list', { session, root: place, ...rest, start, count: PAGE, fresh });
  if (mine !== number) return null;
  return body;
}

// Everything is new: another folder, order, filter or search.
async function load({ fresh = false, keep = false } = {}) {
  number++;
  const mine = number;
  showProgress((text) => { if (mine === number) note.textContent = text; });
  let slow = setTimeout(() => { if (mine === number) { note.textContent = state.search ? 'Searching...' : 'Reading...'; } }, 250);
  drawBar();
  try {
    const it = await fetchPage(0, fresh);
    if (!it) return;
    note.textContent = it.shown ? '' : state.search ? 'No file here has that in its name.' : it.count ? 'Nothing matches the filter. Press Enter to search the folders below.' : 'This folder is empty.';
    shown = it.shown;
    pages = new Map([[0, it.rows]]);
    picked = -1;
    space.style.height = `${shown * ROW + 8}px`;
    if (!keep) list.scrollTop = 0;
    $('count').textContent = `${format.format(it.shown)} item${it.shown === 1 ? '' : 's'}${it.shown === it.count ? '' : ` of ${format.format(it.count)}`}${it.bytes ? `  |  ${sizeText(it.bytes)}` : ''}`;
    $('time').innerHTML = `Rattle core: ${state.search ? 'searched' : 'read and sorted'} in <b>${it.readMs.toFixed(1)} ms</b>, this view in <b>${it.viewMs.toFixed(1)} ms</b>`;
    onCall(state.search ? `Search ${state.path || places.get(state.place).name} for "${state.search}"` : `Read ${state.path || places.get(state.place).name}`, it.readMs, it.count, it.readAt);
    onCall(`Sort${state.filter ? ' and filter' : ''} ${state.path || places.get(state.place).name}`, it.viewMs, it.shown, it.viewAt);
    if (select) { const at = it.rows.findIndex((r) => r[0] === select); select = ''; if (at >= 0) pick(at); }
    draw();
  } catch (error) {
    if (mine !== number) return;
    shown = 0;
    pages.clear();
    space.style.height = 0;
    note.textContent = error.message;
    draw();
  } finally { clearTimeout(slow); }
}

function rowAt(i) {
  const start = Math.floor(i / PAGE) * PAGE;
  const page = pages.get(start);
  if (page) return page[i - start];
  if (page === undefined) {
    // While the list moves fast, only the place where it stops is worth asking for.
    clearTimeout(wanted);
    wanted = setTimeout(async () => {
      const first = Math.floor(list.scrollTop / ROW / PAGE) * PAGE, last = Math.floor((list.scrollTop + list.clientHeight) / ROW / PAGE) * PAGE;
      for (const at of new Set([first, last])) {
        if (pages.has(at) || at >= shown) continue;
        pages.set(at, null);
        try {
          const it = await fetchPage(at);
          if (it) pages.set(at, it.rows);
        } catch (error) { pages.delete(at); $('time').textContent = error.message; }
        draw();
      }
    }, 60);
  }
  return null;
}

function draw() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const from = Math.max(0, Math.floor(list.scrollTop / ROW) - 4), to = Math.min(shown, Math.ceil((list.scrollTop + list.clientHeight) / ROW) + 4);
    const rows = [];
    for (let i = from; i < to; i++) {
      const it = rowAt(i), row = document.createElement('div');
      row.className = `rx-row${i === picked ? ' on' : ''}`;
      row.style.top = `${4 + i * ROW}px`;
      row.dataset.row = i;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === picked);
      if (it) {
        const [name, isFolder, size, time] = it, kind = extension(name);
        const cells = ['', (time ? day.format(time) : ''), isFolder ? 'Folder' : kind ? `${kind.toUpperCase()} file` : 'File', isFolder ? '' : sizeText(size)].map((text) => Object.assign(document.createElement('span'), { textContent: text }));
        cells[0].innerHTML = isFolder ? folderIcon : fileIcon(COLORS[kind] ?? '#7a8194');
        cells[0].append(Object.assign(document.createElement('b'), { textContent: name, title: name }));
        row.append(...cells);
      }
      rows.push(row);
    }
    space.replaceChildren(...rows);
  });
}

function drawBar() {
  const parts = state.path.split('/').filter(Boolean);
  onTitle(state.search ? `Search: ${state.search}` : parts.at(-1) ?? places.get(state.place).name);
  $('path').replaceChildren(...[places.get(state.place).name, ...parts].flatMap((name, i) => {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: name });
    button.onclick = () => go(parts.slice(0, i).join('/'));
    return i ? [Object.assign(document.createElement('span'), { textContent: '\u203a' }), button] : [button];
  }));
  $('back').disabled = !behind.length;
  $('up').disabled = !parts.length;
  $('side').replaceChildren(...[...places].flatMap(([place, { name, folders }]) => ['', ...folders].map((path) => {
    const button = Object.assign(document.createElement('button'), { type: 'button', innerHTML: folderIcon });
    button.append(path || name);
    if (path) button.className = 'below';
    button.setAttribute('aria-current', !state.search && place === state.place && path === state.path);
    button.onclick = () => go(path, { place });
    return button;
  })), Object.assign(document.createElement('button'), { type: 'button', className: 'rx-own', textContent: 'Open your own folder', onclick: () => onChoose((place) => go('', { place })) }));
  for (const button of $('head').children) {
    const column = Number(button.dataset.column);
    button.textContent = button.textContent.replace(/ [\u2191\u2193]$/, '') + (column === state.column ? state.descending ? ' \u2193' : ' \u2191' : '');
    if (column === state.column) button.setAttribute('aria-sort', state.descending ? 'descending' : 'ascending');
    else button.removeAttribute('aria-sort');
  }
}

function go(path, { remember = true, place = state.place, search = '', find = '' } = {}) {
  select = find;
  if (remember && (path !== state.path || search !== state.search || place !== state.place)) behind.push({ place: state.place, path: state.path, search: state.search });
  Object.assign(state, { place, path, search, filter: find });
  if (find) Object.assign(state, { column: 0, descending: 0 });
  $('filter').value = search || find;
  load({ fresh: true });
}

function open(i) {
  const it = rowAt(i);
  if (!it) return;
  const path = [state.path, it[0]].filter(Boolean).join('/');
  if (it[1]) go(path);
  else onFile(state.place, path, it);
}

function pick(i) {
  if (!shown) return;
  picked = Math.max(0, Math.min(i, shown - 1));
  const top = picked * ROW;
  if (top < list.scrollTop) list.scrollTop = top;
  if (top + ROW + 8 > list.scrollTop + list.clientHeight) list.scrollTop = top + ROW + 8 - list.clientHeight;
  draw();
}

list.addEventListener('scroll', draw, { passive: true });
new ResizeObserver(draw).observe(list);
list.addEventListener('click', (event) => {
  const row = event.target.closest('.rx-row');
  if (!row) return;
  const i = Number(row.dataset.row);
  // Folders open with one tap on a touch screen, and with a double click elsewhere.
  if (matchMedia('(pointer: coarse)').matches || event.detail === 2) open(i);
  else pick(i);
});
list.addEventListener('keydown', (event) => {
  const page = Math.floor(list.clientHeight / ROW) - 1;
  const to = { ArrowDown: picked + 1, ArrowUp: picked - 1, PageDown: picked + page, PageUp: picked - page, Home: 0, End: shown - 1 }[event.key];
  if (to !== undefined) pick(to);
  else if (event.key === 'Enter' && picked >= 0) open(picked);
  else if (event.key === 'Backspace') $('up').click();
  else return;
  event.preventDefault();
});
$('head').addEventListener('click', (event) => {
  const column = Number(event.target.dataset.column);
  if (Number.isNaN(column)) return;
  state.descending = column === state.column ? 1 - state.descending : column === 1 || column === 2 ? 1 : 0;
  state.column = column;
  load();
});
let typing;
$('filter').addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    Object.assign(state, { filter: $('filter').value, search: '' });
    load();
  }, 80);
});
$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  clearTimeout(typing);
  const text = $('filter').value.trim();
  if (text) go(state.path, { search: text });
});
$('back').onclick = () => { const it = behind.pop(); if (it) go(it.path, { remember: false, place: it.place, search: it.search }); };
$('up').onclick = () => { if (state.path) go(state.path.split('/').slice(0, -1).join('/')); };
$('fresh').onclick = () => load({ fresh: true, keep: true });
go(path, { remember: false, search, find });
return { close: () => task('end', { session }) };
}
