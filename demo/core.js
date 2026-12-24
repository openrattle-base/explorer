// Talks to one running core, one request at a time.
import { spawn } from 'node:child_process';

export function startCore(path) {
  const child = spawn(path, [], { stdio: ['pipe', 'pipe', 'ignore'], env: {} });
  const waiting = [];
  let buffer = Buffer.alloc(0), dead = false;
  const end = () => { dead = true; for (const it of waiting.splice(0)) it.reject(new Error('the core stopped')); };
  child.on('exit', end).on('error', end);
  child.stdin.on('error', end);
  child.stdout.on('data', (part) => {
    buffer = buffer.length ? Buffer.concat([buffer, part]) : part;
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const answer = buffer.subarray(4, 4 + buffer.readUInt32LE(0));
      buffer = buffer.subarray(4 + answer.length);
      const it = waiting.shift();
      const ms = Number(process.hrtime.bigint() - it.start) / 1e6;
      if (answer[0]) it.reject(Object.assign(new Error(answer.subarray(1).toString()), { refused: true }));
      else it.resolve({ data: answer.subarray(1), ms });
    }
  });
  return {
    get dead() { return dead; },
    pid: child.pid,
    stop: () => child.kill(),
    call(kind, ...parts) {
      if (dead) return Promise.reject(new Error('the core stopped'));
      const body = Buffer.concat([Buffer.from(kind), ...parts.map((p) => Buffer.from(p))]);
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      return new Promise((resolve, reject) => {
        waiting.push({ resolve, reject, start: process.hrtime.bigint() });
        child.stdin.write(Buffer.concat([head, body]));
      });
    },
  };
}

const EPOCH = 11644473600000n;

export function readRows(data) {
  const rows = [];
  let at = 4;
  for (let n = data.readUInt32LE(0); n--;) {
    const size = data.readUInt32LE(at + 20);
    rows.push([data.toString('utf8', at + 24, at + 24 + size), data.readUInt32LE(at) & 16 ? 1 : 0, Number(data.readBigUInt64LE(at + 4)),
      Number(data.readBigUInt64LE(at + 12) / 10000n - EPOCH)]);
    at += 24 + size;
  }
  return rows;
}
