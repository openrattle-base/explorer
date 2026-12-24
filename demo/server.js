import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createApp } from './app.js';

const { CORE = new URL('../dist/core', import.meta.url).pathname, FILES, PORT = 3199 } = process.env;
const build = readFileSync(new URL('../dist/build.txt', import.meta.url), 'utf8');
const about = Object.fromEntries(build.trim().split('\n').map((line) => line.split('=')));
about.sha256 = readFileSync(new URL('../dist/core.sha256', import.meta.url), 'utf8').split(' ')[0];
createServer(createApp({ corePath: CORE, root: FILES, about })).listen(Number(PORT), '127.0.0.1', () => console.log(`explorer demo on 127.0.0.1:${PORT}`));
