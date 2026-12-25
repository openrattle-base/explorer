// Runs a Linux program that Rattle built, on any system with Node:
//
//   node browser/run.mjs PROGRAM [ARGUMENT ...]
import { readFileSync, readSync, writeSync } from 'node:fs';
import { translate } from './translate.js';
import { open } from './engine.js';

const [, , program, ...rest] = process.argv;
if (!program) { console.error('usage: node browser/run.mjs PROGRAM [ARGUMENT ...]'); process.exit(2); }
const about = translate(new Uint8Array(readFileSync(program)));
const all = (stream, bytes) => { for (let at = 0; at < bytes.length;) try { at += writeSync(stream, bytes, at); } catch (error) { if (error.code !== 'EAGAIN') throw error; } };
const it = open(new WebAssembly.Module(about.wasm), about, {
  args: [program, ...rest],
  read(most) {
    const part = new Uint8Array(Math.min(most, 1 << 20));
    for (;;) try { return part.subarray(0, readSync(0, part)); } catch (error) { if (error.code === 'EOF') return part.subarray(0, 0); if (error.code !== 'EAGAIN') throw error; }
  },
  write: all,
});
while (it.run()) await new Promise((r) => setTimeout(r, it.rest));
process.exitCode = it.status;
