// Makes the demo's sample files:   node demo/make-files.js FOLDER
// They have names, sizes and dates but no contents, so 100,000 of them take almost no room on the disk.
import { closeSync, ftruncateSync, futimesSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = process.argv[2];
let seed = 20261224;
const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 4294967296 * n); };
const pick = (list) => list[random(list.length)];
function make(path, size = random(random(8) ? 900_000 : 90_000_000)) {
  mkdirSync(join(root, dirname(path)), { recursive: true });
  const file = openSync(join(root, path), 'w');
  ftruncateSync(file, size);
  const time = 1_640_000_000 + random(156_000_000);
  futimesSync(file, time, time);
  closeSync(file);
}
const words = 'invoice report photo song draft backup notes design budget meeting logo render sample archive plan holiday recipe contract poster screenshot'.split(' ');
const kinds = 'pdf docx xlsx png jpg mp3 mp4 zip txt json csv svg psd html'.split(' ');
for (let i = 1; i <= 100_000; i++) make(`100,000 files/${pick(words)} ${i}.${pick(kinds)}`);
for (let i = 1; i <= 10_000; i++) make(`10,000 photos/IMG_${String(i).padStart(5, '0')}.${pick(['jpg', 'jpg', 'jpg', 'heic', 'raw'])}`, 800_000 + random(6_000_000));
for (const year of [2023, 2024, 2025, 2026]) for (const month of ['01 January', '04 April', '07 July', '10 October'])
  for (let i = 0; i < 40; i++) make(`Documents/${year}/${month}/${pick(words)} ${i + 1}.${pick(kinds)}`);
make('Documents/2024/07 July/the hidden snake.txt', 255);
for (const name of ['file 1', 'file 2', 'file 9', 'file 10', 'file 11', 'file 100', 'File 3', 'FILE 20', 'file 007', '_first', '(copy)', 'İstanbul', 'ıspanak', 'şeker', 'Ürün 2', 'Ürün 12', 'éclair', '日本語', '😀 smile', 'v1.2.10', 'v1.2.9']) make(`Hard to sort/${name}.txt`, random(5000));
for (const line of readFileSync(new URL('rattle-files.txt', import.meta.url), 'utf8').trim().split('\n')) {
  const [size, path] = line.split('\t');
  make(`Rattle standard library/${path}`, Number(size));
}
