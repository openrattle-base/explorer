// A window for Anthropic's verified ray tracer. The picture is cut into strips, and each processor core runs
// the program on the next one.
import { make, openWindow } from './desktop.js';
import { program, about, runnerUrl, base } from './programs.js';
import { scene, view, readPicture } from './scenes.js';
import { save } from './viewer.js';

const SCENES = { stairs: 'Staircase', town: 'Island town' }, SIZES = { 320: 'Small', 640: 'Medium', 1280: 'Large' };
const isPhone = matchMedia('(pointer: coarse)').matches, number = new Intl.NumberFormat('en-US');
const cores = Math.max(1, Math.min(isPhone ? 3 : 8, (navigator.hardwareConcurrency || 4) - 1));

const turn = ([x, y, z], angle) => [x * Math.cos(angle) + z * Math.sin(angle), y, z * Math.cos(angle) - x * Math.sin(angle)];
const mix = (a, b, t) => a.map((n, i) => n + (b[i] - n) * t);

export function openRay() {
  const win = openWindow('ray', 'Ray tracer', 900, 640), canvas = make('canvas', { width: 640, height: 360, tabIndex: 0 }), note = make('p', { className: 'ray-note' });
  canvas.setAttribute('aria-label', 'The picture. Drag to look around.');
  note.setAttribute('role', 'status');
  let name = 'stairs', width = isPhone ? 320 : 640, kept = {}, module = null, workers = [], job = null, last = 0, turned = 0, walked = 0, light = 0, isClosed = false;

  const settings = () => {
    const { camera, sun } = view(kept[name]), middle = camera.corner.map((n, i) => n + camera.right[i] / 2 + camera.down[i] / 2), size = Math.hypot(...middle), ahead = turn(middle, turned);
    const it = { camera: { eye: camera.eye.map((n, i) => n + ahead[i] / size * walked), corner: turn(camera.corner, turned), right: turn(camera.right, turned), down: camera.down }, sun };
    // The sun goes around, and towards noon it is whiter and the sky brighter.
    const rise = Math.abs(light) / 100, center = turn(sun.center, -light / 100 * 1.1);
    it.sun = { center: [center[0], sun.center[1] + 9000 * rise, center[2]], color: mix(sun.color, [255, 214, 170], rise), sky: mix(sun.sky, [20, 34, 60], rise) };
    return it;
  };

  const make1 = () => { const it = new Worker(runnerUrl(), { type: 'module' }); it.isFree = true; return it; };
  function render(wide, isDraft = false) {
    if (!module || !kept[name] || isClosed) return;
    // Workers in the middle of a large strip start again, so that a change shows at once.
    if (job && !job.isDraft) workers = workers.map((it) => { if (it.isFree) return it; it.terminate(); return make1(); });
    const height = wide * 9 / 16, count = Math.min(isDraft ? cores : cores * 3, height), rows = [...Array(count + 1)].map((_, i) => Math.round(height * i / count));
    const mine = job = { id: ++last, wide, height, isDraft, from: performance.now(), next: 0, left: count, rows, settings: settings(), kept: kept[name], canvas: make('canvas', { width: wide, height }), cores: Math.min(cores, count) };
    // The middle first, because that is where people look.
    mine.order = [...Array(count).keys()].sort((a, b) => Math.abs(a - count / 2) - Math.abs(b - count / 2));
    if (!isDraft) note.textContent = `Rendering ${wide} \u00d7 ${height}...`;
    workers.forEach(feed);
  }
  function feed(worker) {
    const mine = job;
    if (!worker.isFree || !mine || mine.next >= mine.order.length) return;
    const strip = mine.order[mine.next++], from = mine.rows[strip], to = mine.rows[strip + 1], out = [];
    worker.isFree = false;
    worker.onmessage = ({ data }) => {
      if (data.output) out.push(data.output);
      if (data.failed) { note.textContent = `The ray tracer stopped: ${data.failed}.`; job = null; worker.isFree = true; }
      if (data.done === undefined) return;
      worker.isFree = true;
      if (job === mine) {
        const all = new Uint8Array(out.reduce((n, b) => n + b.length, 0));
        let at = 0;
        for (const b of out) { all.set(b, at); at += b.length; }
        const picture = readPicture(all);
        if (picture) mine.canvas.getContext('2d').putImageData(picture, 0, from);
        // A draft shows when it is whole, and a real picture strip by strip.
        if (!mine.isDraft && picture) { grow(mine); canvas.getContext('2d').putImageData(picture, 0, from); }
        if (!--mine.left) finish(mine);
      }
      feed(worker);
    };
    worker.onerror = (event) => { note.textContent = `The ray tracer could not start: ${event.message}`; };
    worker.postMessage({ start: { module, about: about.ray, args: ['ray'], input: scene(mine.kept, { width: mine.wide, height: mine.height, from, to, ...mine.settings }) } });
  }
  // The canvas takes the new size, with the old picture on it until the new one covers it.
  function grow({ wide, height }) {
    if (canvas.width === wide) return;
    const old = make('canvas', { width: canvas.width, height: canvas.height });
    old.getContext('2d').drawImage(canvas, 0, 0);
    Object.assign(canvas, { width: wide, height });
    canvas.getContext('2d').drawImage(old, 0, 0, wide, height);
  }
  function finish(mine) {
    if (mine.isDraft) {
      grow(mine);
      canvas.getContext('2d').drawImage(mine.canvas, 0, 0);
      job = null;
      if (isAsked) { isAsked = false; render(DRAFT, true); } else if (!isHeld) render(width);
      return;
    }
    job = null;
    const seconds = (performance.now() - mine.from) / 1000;
    note.textContent = `${mine.wide} \u00d7 ${mine.height} with 256 light paths for each pixel, ${number.format(mine.wide * mine.height * 256)} in all, in ${seconds.toFixed(1)} s on ${mine.cores} ${mine.cores === 1 ? 'core' : 'cores'} of your computer.`;
  }

  const DRAFT = 128;
  let isHeld = false, isAsked = false;
  // While something moves there are small pictures, one after another.
  const change = () => { if (job?.isDraft) isAsked = true; else render(DRAFT, true); };
  canvas.addEventListener('pointerdown', (event) => { isHeld = true; canvas.setPointerCapture(event.pointerId); });
  canvas.addEventListener('pointermove', (event) => { if (!isHeld || !event.movementX) return; turned = Math.max(-1.2, Math.min(1.2, turned + event.movementX / canvas.clientWidth * 0.8)); change(); });
  for (const kind of ['pointerup', 'pointercancel']) canvas.addEventListener(kind, () => { if (!isHeld) return; isHeld = false; if (!job) change(); });
  const walk = (far) => { walked = Math.max(-6000, Math.min(12000, walked + far)); change(); };
  let wheel = 0;
  canvas.addEventListener('wheel', (event) => { event.preventDefault(); wheel += event.deltaY; if (Math.abs(wheel) > 60) { walk(-Math.sign(wheel) * 600); wheel = 0; } }, { passive: false });
  canvas.addEventListener('keydown', (event) => { const act = { ArrowLeft: () => { turned -= 0.06; change(); }, ArrowRight: () => { turned += 0.06; change(); }, ArrowUp: () => walk(600), ArrowDown: () => walk(-600) }[event.key]; if (act) { event.preventDefault(); act(); } });

  const pick = (options, now, act) => {
    const it = make('div', { className: 'levels' }, ...Object.entries(options).map(([key, text]) => make('button', { type: 'button', textContent: text, onclick: (event) => { for (const b of it.children) b.setAttribute('aria-pressed', b === event.target); act(key); } })));
    [...it.children][Object.keys(options).indexOf(String(now))].setAttribute('aria-pressed', true);
    return it;
  };
  const sun = make('input', { type: 'range', min: -100, max: 100, value: 0, oninput: () => { light = Number(sun.value); isHeld = true; change(); }, onchange: () => { isHeld = false; if (!job) change(); } });
  sun.setAttribute('aria-label', 'Sun');
  const reset = () => { turned = walked = light = 0; sun.value = 0; };
  const load = async (key) => { kept[key] ??= new Uint8Array(await (await fetch(`${base()}/${key}.scene`)).arrayBuffer()); };
  win.body.classList.add('ray');
  win.body.append(make('div', { className: 'mines-bar' }, pick(SCENES, name, async (key) => { await load(key); name = key; reset(); render(DRAFT, true); }), pick(SIZES, width, (key) => { width = Number(key); render(width); }), make('label', {}, 'Sun ', sun),
    make('button', { type: 'button', className: 'plain', textContent: 'Reset', onclick: () => { reset(); change(); } }), make('button', { type: 'button', className: 'plain', textContent: 'Save as PNG', onclick: () => canvas.toBlob((blob) => save(`rattle-${name}.png`, blob)) })),
  make('div', { className: 'ray-room' }, canvas), note, make('p', { className: 'ray-about', innerHTML: 'Drag the picture to look around, and scroll to walk. The program is Anthropic\u2019s <a href="https://github.com/anthropics/rattle/tree/main/rattle/examples/ray_tracer" target="_blank" rel="noopener">verified ray tracer</a>, with their scenes. The Rattle compiler checked its proof that it follows the physics of light it was specified with. Our translation to WebAssembly is tested against Linux, and not proved.' }));
  win.onClose = () => { isClosed = true; job = null; workers.forEach((it) => it.terminate()); };
  note.textContent = 'Loading...';
  (async () => {
    try {
      [module] = await Promise.all([program('ray'), load(name)]);
      if (isClosed) return;
      workers = [...Array(cores)].map(make1);
      render(DRAFT, true);
    } catch (error) { note.textContent = error.message; }
  })();
}
