// Runs one Linux program that Rattle built, in a worker of its own, so that a program that never ends can be
// stopped. It gets no more than its words and its input, and can only print.
import { translate } from '../browser/translate.js';
import { open } from '../browser/engine.js';

const MOST = 128 << 20;
let now = null;

onmessage = ({ data }) => {
  if (data.input && now) { if (data.spare) now.spare = data.spare; now.waiting.push(data.input); return go(); }
  if (data.end && now) { now.isOver = true; return go(); }
  if (!data.start) return;
  try {
    let { module, about, program, args, env, input, isGame } = data.start;
    if (!module) {
      const from = performance.now(), { wasm, ...rest } = translate(program);
      about = rest;
      module = new WebAssembly.Module(wasm);
      postMessage({ translated: { module, about, ms: performance.now() - from, size: wasm.length } });
    }
    const mine = now = { waiting: input ? [input] : [], isOver: !!input || data.start.isOver, out: [], size: 0, total: 0, last: performance.now(), from: performance.now(), timer: 0 };
    const flush = mine.flush = () => { for (const it of mine.out) postMessage(it, [it.output.buffer]); mine.out = []; mine.size = 0; mine.last = performance.now(); };
    mine.it = open(module, about, {
      args,
      env,
      read(most) {
        const part = mine.waiting[0]?.subarray(0, most);
        if (!part) return mine.isOver ? new Uint8Array(0) : null;
        part.length === mine.waiting[0].length ? mine.waiting.shift() : mine.waiting[0] = mine.waiting[0].subarray(part.length);
        return part;
      },
      write(stream, bytes) {
        if (isGame) { if (stream === 1) draw(mine, bytes); return; }
        if ((mine.total += bytes.length) > MOST) throw new Error('it printed more than 128 MB, so it was stopped');
        mine.out.push({ stream, output: bytes });
        mine.size += bytes.length;
        if (mine.size > 1 << 18 || performance.now() - mine.last > 40) flush();
      },
    });
    go();
  } catch (error) { fail(error); }
};

// A game writes its size once, and then one picture after another. The page gets whole pictures.
function draw(mine, bytes) {
  if (!mine.picture) {
    const at = new DataView(bytes.buffer, bytes.byteOffset);
    if (bytes.length !== 10 || at.getUint32(0) !== 0x46414e47) throw new Error('this is not a game');
    const size = [at.getUint16(6, true), at.getUint16(8, true)];
    mine.picture = new Uint8Array(size[0] * size[1] * 4);
    mine.at = 0;
    return postMessage({ size });
  }
  while (bytes.length) {
    const part = bytes.subarray(0, mine.picture.length - mine.at);
    mine.picture.set(part, mine.at);
    mine.at += part.length;
    bytes = bytes.subarray(part.length);
    if (mine.at < mine.picture.length) return;
    const { buffer } = mine.picture;
    mine.picture = new Uint8Array(mine.spare ?? buffer.byteLength);
    mine.spare = null;
    mine.at = 0;
    postMessage({ picture: buffer, ms: performance.now() - mine.asked }, [buffer]);
  }
}

function go() {
  const mine = now;
  clearTimeout(mine.timer);
  mine.asked = performance.now();
  try {
    const isWaiting = mine.it.run();
    mine.flush();
    if (isWaiting) { if (mine.it.rest < Infinity) mine.timer = setTimeout(go, mine.it.rest); return; }
    now = null;
    postMessage({ done: mine.it.status, ms: performance.now() - mine.from, calls: mine.it.systemCalls });
  } catch (error) { mine.flush(); fail(error); }
}
function fail(error) {
  now = null;
  const text = error instanceof WebAssembly.RuntimeError ? `it stopped itself (${error.message})` : error instanceof RangeError ? 'it needs more memory than this browser gives' : error.message;
  postMessage({ failed: text });
}
