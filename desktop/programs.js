// The page's Rattle programs: the file core, which runs in a worker, the desktop's logic, and the ones that
// the terminal and the ray tracer load when they open.
import { start } from '../browser/engine.js';

const encoder = new TextEncoder(), decoder = new TextDecoder();
export const used = { calls: 0, ms: 0, slowest: 0 };
export let about = null;
let desk, worker, folder = '', runner = null;
export const base = () => folder, runnerUrl = () => runner;
const waiting = new Map();
let last = 0;
let onProgress = () => {};

const compile = (name) => WebAssembly.compileStreaming(fetch(`${folder}/${name}.wasm?v=${about[name].wasmSha256.slice(0, 12)}`));
const compiled = new Map();
// A program that isn't needed at the start.
export function program(name) {
  if (!compiled.has(name)) compiled.set(name, compile(name).catch((error) => { compiled.delete(name); throw error; }));
  return compiled.get(name);
}

export async function load(url, workerUrl, runnerAt) {
  folder = url;
  runner = runnerAt;
  about = await (await fetch(`${url}/about.json`)).json();
  const [files, logic] = await Promise.all([compile('explorer_core'), compile('desk_core')]);
  desk = start(logic, about.desk_core);
  worker = new Worker(workerUrl, { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.progress) return onProgress(data.progress);
    const it = waiting.get(data.id);
    waiting.delete(data.id);
    data.error === undefined ? it.resolve(data.result) : it.reject(new Error(data.error));
  };
  worker.onerror = (event) => { for (const it of waiting.values()) it.reject(new Error(event.message || 'The file core did not start.')); waiting.clear(); };
  await task('begin', { module: files, about: about.explorer_core });
}

export const task = (name, details = {}) => new Promise((resolve, reject) => { waiting.set(++last, { resolve, reject }); worker.postMessage({ task: name, id: last, ...details }); });
export const showProgress = (act) => { onProgress = act; };
export const deskMemory = () => desk.memory;

function call(request) {
  const from = performance.now(), answer = desk.call(request), ms = performance.now() - from;
  used.calls++;
  used.ms += ms;
  used.slowest = Math.max(used.slowest, ms);
  if (answer[0]) throw new Error(decoder.decode(answer.subarray(1)));
  return answer.subarray(1);
}
function numbers(part, kind, list) {
  const out = new Uint8Array(2 + 4 * list.length), view = new DataView(out.buffer);
  out[0] = part.charCodeAt(0);
  out[1] = kind.charCodeAt(0);
  list.forEach((n, i) => view.setInt32(2 + 4 * i, Math.round(n), true));
  return call(out);
}

// windows.rt: tells it what happened and returns where everything is now.
export const moves = { count: 0, ms: 0 };
export function windows(kind, ...list) {
  const before = used.ms, it = numbers('W', kind, list);
  moves.count++;
  moves.ms += used.ms - before;
  const view = new DataView(it.buffer, it.byteOffset), n = (i) => view.getInt32(4 * i, true), out = [];
  for (let i = 0, at = 7; i < n(6); i++, at += 8) out.push({ id: n(at), app: n(at + 1), mode: n(at + 2), isHidden: n(at + 3) === 1, isFront: n(at + 3) === 2, x: n(at + 4), y: n(at + 5), width: n(at + 6), height: n(at + 7) });
  return { wantsNew: n(0) === 1, snap: n(1) && { x: n(2), y: n(3), width: n(4), height: n(5) }, windows: out };
}
// mines.rt
export function mines(kind, ...list) {
  const it = numbers('M', kind, list), view = new DataView(it.buffer, it.byteOffset);
  return { width: view.getInt32(0, true), height: view.getInt32(4, true), state: view.getInt32(8, true), left: view.getInt32(12, true), squares: it.slice(16) };
}
// sum.rt
export function calculate(text) {
  const [value, fraction] = decoder.decode(call(encoder.encode('C' + text))).split('\0');
  return { value, fraction };
}
// sha256.rt
let hashing = Promise.resolve();
export function fingerprint(blob, onPart = () => {}) {
  const run = async () => {
    const PART = 1 << 20;
    let ms = 0;
    call(encoder.encode('HS'));
    for (let at = 0; at < blob.size; at += PART) {
      const part = new Uint8Array(await blob.slice(at, at + PART).arrayBuffer()), request = new Uint8Array(2 + part.length);
      request.set([72, 66]);
      request.set(part, 2);
      const before = used.ms;
      call(request);
      ms += used.ms - before;
      onPart(Math.min(1, (at + PART) / blob.size));
      if ((at / PART) % 8 === 7) await new Promise((r) => setTimeout(r));
    }
    return { hash: [...call(encoder.encode('HE'))].map((b) => b.toString(16).padStart(2, '0')).join(''), ms };
  };
  // One file at a time, because the program keeps one unfinished hash.
  const mine = hashing.then(run);
  hashing = mine.catch(() => {});
  return mine;
}

// Translates a program again, here, and compares the result with the module that is running.
export async function verify(name, onStep) {
  const get = async (file) => new Uint8Array(await (await fetch(`${folder}/${file}`)).arrayBuffer());
  const elf = await get(name);
  onStep(`Downloaded the Linux program that Rattle built: ${elf.length.toLocaleString('en-US')} bytes.`);
  const { hash } = await fingerprint(new Blob([elf]));
  if (hash !== about[name].sha256) throw new Error(`Its SHA-256 is ${hash}, and not ${about[name].sha256}.`);
  onStep(`SHA-256 is ${hash}, the same as in the public build record.`);
  const { translate } = await import(verify.translator);
  await new Promise((r) => setTimeout(r, 30));
  const from = performance.now(), it = translate(elf), ms = performance.now() - from;
  onStep(`Translated ${it.instructions.toLocaleString('en-US')} machine instructions to WebAssembly here, in ${ms.toFixed(0)} ms.`);
  const running = await get(`${name}.wasm`);
  if (running.length !== it.wasm.length || running.some((b, i) => b !== it.wasm[i])) throw new Error('The result is not what this page runs.');
  onStep(`All ${running.length.toLocaleString('en-US')} bytes are the same as in the module this page runs.`);
}
verify.translator = '../browser/translate.js';
