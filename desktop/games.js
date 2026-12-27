// Windows for FangEngine's games. A game reads twenty bytes for each picture, the time that passed and what
// is held down, and answers with the picture. It never sees a clock, a key or the page.
import { make, openWindow } from './desktop.js';
import { program, about, base, runnerUrl } from './programs.js';

const isPhone = matchMedia('(pointer: coarse)').matches;
const WORLD = { FANG_CARS: '1', FANG_HOUSES: '1', FANG_RELIEF: '1' };
// Keys and buttons: the table of fang/src/host.rs.
const LEFT = 1, RIGHT = 2, UP = 4, DOWN = 8, SHIFT = 16, FIRE = 32, ENTER = 64, BRAKE = 128;
const KEYS = { ArrowLeft: LEFT, ArrowRight: RIGHT, ArrowUp: UP, ArrowDown: DOWN, KeyW: UP, KeyS: DOWN, KeyA: 2 ** 31 + LEFT, KeyD: 2 ** 32 + RIGHT, ShiftLeft: SHIFT, ShiftRight: SHIFT, Space: FIRE, Enter: ENTER, KeyX: BRAKE,
  KeyC: 2 ** 8, KeyQ: 2 ** 9, KeyE: 2 ** 10, Minus: 2 ** 11, Equal: 2 ** 12, KeyO: 2 ** 13, KeyF: 2 ** 16, KeyG: 2 ** 17, KeyR: 2 ** 18, KeyV: 2 ** 19, KeyB: 2 ** 20 };

export const GAMES = {
  world: { name: 'Fang World', env: WORLD, mouse: true, keys: [['WASD', 'walk'], ['Mouse', 'look'], ['F', 'get in or out'], ['G', 'go to the airfield'], ['O', 'zombies'], ['C', 'fly freely'], ['Enter', 'another world']], pads: [['F', 2 ** 16], ['G', 2 ** 17], ['O', 2 ** 13], ['Run', FIRE]] },
  asteroids: { name: 'Asteroids 3D', keys: [['Arrows', 'steer'], ['Shift', 'thrust'], ['Space', 'fire'], ['X', 'brake'], ['Enter', 'again']], pads: [['Thrust', SHIFT], ['Fire', FIRE], ['Again', ENTER]] },
  starlane: { name: 'Starlane', keys: [['Arrows', 'fly'], ['Space', 'fire'], ['Shift', 'boost'], ['Enter', 'again']], pads: [['Boost', SHIFT], ['Fire', FIRE], ['Again', ENTER]] },
  skyhop: { name: 'Skyhop', keys: [['Arrows', 'walk'], ['Space', 'jump'], ['Enter', 'again']], pads: [['Jump', FIRE], ['Again', ENTER]] },
  invaders: { name: 'Invaders', keys: [['Arrows', 'move'], ['Space', 'fire'], ['Enter', 'again']], pads: [['Fire', FIRE], ['Again', ENTER]] },
};

export function openGame(id) {
  const game = GAMES[id], win = openWindow(id, game.name, 920, 640), canvas = make('canvas', { width: 640, height: 360, tabIndex: 0 }), pen = canvas.getContext('2d');
  const note = make('p', { className: 'game-note', textContent: 'Loading...' }), rate = make('b'), room = make('div', { className: 'game-room' }, canvas, note);
  canvas.setAttribute('aria-label', `${game.name}. ${game.keys.map(([key, does]) => `${key}: ${does}`).join(', ')}.`);
  note.setAttribute('role', 'status');
  const held = new Map();
  let worker = null, size = null, isAsked = false, before = 0, look = [0, 0], buttons = 0, wheel = 0, isClosed = false, spare = null, shown = [], frame = 0;

  const say = (text) => { note.textContent = text; note.hidden = !text; };
  const isOn = () => !document.hidden && !win.el.hidden && win.el.classList.contains('front');
  // One picture is asked for at a time, and not more often than the screen shows them.
  function step(now) {
    frame = requestAnimationFrame(step);
    if (!size || isAsked) return;
    if (!isOn()) { before = 0; held.clear(); return; }
    const input = new Uint8Array(20), view = new DataView(input.buffer), part = (n) => Math.max(-32768, Math.min(32767, Math.round(n)));
    // A 120 Hz screen gets every second picture.
    if (before && now - before < 14) return;
    input[0] = before ? Math.max(1, Math.min(100, Math.round(now - before))) : 16;
    before = now;
    input[1] = buttons;
    view.setInt8(2, wheel);
    input[3] = 2;
    view.setInt16(4, part(look[0]), true);
    view.setInt16(6, part(look[1]), true);
    let keys = 0n;
    for (const it of held.values()) keys |= BigInt(it);
    view.setBigUint64(8, keys, true);
    look = [0, 0];
    wheel = 0;
    isAsked = true;
    worker.postMessage({ input, spare }, spare ? [spare] : []);
    spare = null;
  }
  function stopped(text) { size = null; cancelAnimationFrame(frame); worker?.terminate(); worker = null; say(text); room.append(again); again.hidden = false; }
  const again = make('button', { type: 'button', className: 'primary', textContent: 'Start again', hidden: true, onclick: () => { again.hidden = true; begin(); canvas.focus(); } });

  async function begin() {
    say('Loading...');
    try {
      const module = await program(id);
      if (isClosed) return;
      say('Starting...');
      isAsked = false;
      before = 0;
      worker = new Worker(runnerUrl(), { type: 'module' });
      worker.onerror = (event) => stopped(`It could not start: ${event.message}`);
      worker.onmessage = ({ data }) => {
        if (data.size) { size = data.size; [canvas.width, canvas.height] = size; canvas.style.setProperty('--shape', size[0] / size[1]); frame = requestAnimationFrame(step); return; }
        if (data.picture) {
          say('');
          isAsked = false;
          pen.putImageData(new ImageData(new Uint8ClampedArray(data.picture), ...size), 0, 0);
          spare = data.picture;
          const now = performance.now();
          shown = [...shown.filter((it) => now - it < 1000), now];
          rate.textContent = `${shown.length} pictures a second, ${data.ms.toFixed(0)} ms each`;
          return;
        }
        if (data.failed) stopped(`The game stopped: ${data.failed}.`);
        if (data.done !== undefined) stopped('The game ended.');
      };
      worker.postMessage({ start: { module, about: about[id], args: [id], env: game.env, isGame: true } });
    } catch (error) { stopped(error.message); }
  }

  canvas.addEventListener('keydown', (event) => {
    const key = KEYS[event.code];
    if (key === undefined || event.metaKey || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    held.set(event.code, key);
  });
  canvas.addEventListener('keyup', (event) => held.delete(event.code));
  canvas.addEventListener('blur', () => { held.clear(); buttons = 0; });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  const isLocked = () => document.pointerLockElement === canvas;
  canvas.addEventListener('pointerdown', (event) => {
    canvas.focus();
    if (!game.mouse) return;
    if (event.pointerType === 'mouse') { if (isLocked()) buttons |= [1, 4, 2][event.button] ?? 0; else canvas.requestPointerLock?.()?.catch?.(() => {}); } else canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointerup', (event) => { buttons &= ~([1, 4, 2][event.button] ?? 0); });
  canvas.addEventListener('pointermove', (event) => {
    if (!game.mouse || !(isLocked() || event.pointerType === 'touch')) return;
    const scale = canvas.width / canvas.clientWidth * (event.pointerType === 'touch' ? 2 : 1);
    look[0] += event.movementX * scale;
    look[1] += event.movementY * scale;
  });
  canvas.addEventListener('wheel', (event) => { if (!isLocked()) return; event.preventDefault(); wheel = Math.max(-100, Math.min(100, wheel - Math.sign(event.deltaY))); }, { passive: false });

  // Buttons on the picture, for fingers.
  if (isPhone) {
    const press = (text, key, cls = '') => {
      const it = make('button', { type: 'button', textContent: text, className: cls });
      it.addEventListener('pointerdown', (event) => { event.preventDefault(); it.setPointerCapture(event.pointerId); held.set(text, key); });
      for (const kind of ['pointerup', 'pointercancel']) it.addEventListener(kind, () => held.delete(text));
      return it;
    };
    room.append(make('div', { className: 'pad-move' }, press('\u25b2', UP, 'up'), press('\u25c0', LEFT, 'left'), press('\u25b6', RIGHT, 'right'), press('\u25bc', DOWN, 'down')), make('div', { className: 'pad-act' }, ...game.pads.map(([text, key]) => press(text, key))));
  }

  const keys = make('p', { className: 'game-keys' }, ...game.keys.flatMap(([key, does]) => [make('kbd', { textContent: key }), ` ${does} `]));
  win.body.classList.add('game');
  win.body.append(room, make('div', { className: 'game-bar' }, isPhone ? '' : keys, rate), make('p', { className: 'ray-about', innerHTML: `From <a href="https://github.com/Amir-BK/FangEngine" target="_blank" rel="noopener">FangEngine</a> by Amir Ben-Kiki (<a href="${base()}/fangengine-license.txt" target="_blank">MIT</a>, <a href="${base()}/fangengine-third-party-notices.txt" target="_blank">notices</a>). We built it with the Rattle compiler, which proved that the program is memory safe. Every picture is drawn on your processor, without your graphics card. Our translation to WebAssembly is tested against Linux, and not proved.` }));
  win.onClose = () => { isClosed = true; cancelAnimationFrame(frame); worker?.terminate(); if (isLocked()) document.exitPointerLock(); };
  begin();
  if (!isPhone) canvas.focus();
}
