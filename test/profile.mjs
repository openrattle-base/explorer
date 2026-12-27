// Which functions of a game take the time, translated:   node test/profile.mjs PROGRAM FILE.cpuprofile
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { readElf, analyse } from '../browser/program.js';

const [, , program, file] = process.argv;
const names = new Map(execFileSync('nm', ['-C', program], { maxBuffer: 1 << 28 }).toString().split('\n').map((l) => [parseInt(l.slice(0, 16), 16), l.slice(19)]));
const functions = analyse(readElf(new Uint8Array(readFileSync(program)))), profile = JSON.parse(readFileSync(file)), time = new Map();
const each = (profile.endTime - profile.startTime) / profile.samples.length / 1000, count = new Map();
for (const id of profile.samples) count.set(id, (count.get(id) ?? 0) + 1);
for (const n of profile.nodes) {
  const m = /^wasm-function\[(\d+)\]/.exec(n.callFrame.functionName), i = m ? Number(m[1]) - 9 : -1, f = functions[i];
  const name = m ? f ? `${names.get(f.start) ?? '?'}  (${f.blocks.reduce((k, b) => k + b.code.length, 0)} instructions${f.blocks.some((b) => b.code.some((it) => it.op === 'call' || it.op === 'callr')) ? '' : ', a leaf'})` : `helper ${m[1]}` : `js ${n.callFrame.functionName}`;
  time.set(name, (time.get(name) ?? 0) + (count.get(n.id) ?? 0) * each);
}
const all = [...time.values()].reduce((a, b) => a + b, 0);
for (const [name, ms] of [...time].sort((a, b) => b[1] - a[1]).slice(0, 32)) console.log(`${(ms / all * 100).toFixed(1).padStart(5)} %  ${name}`);
