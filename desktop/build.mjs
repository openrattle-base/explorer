// Translates the two programs for the browser:   node desktop/build.mjs [FOLDER]
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { translate } from '../browser/translate.js';

const here = new URL('.', import.meta.url), out = process.argv[2] ? new URL(`file:///${process.argv[2].replaceAll('\\', '/').replace(/^\//, '')}/`) : new URL('programs/', here);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
mkdirSync(out, { recursive: true });
const about = JSON.parse(readFileSync(new URL('../programs/proof.json', here)));
for (const name of ['explorer_core', 'desk_core']) {
  const from = new URL(`../programs/${name}`, here), elf = readFileSync(from), hash = sha(elf);
  if (hash !== about[name].sha256) throw new Error(`${name} is not the file that was proved`);
  const { wasm, ...rest } = translate(new Uint8Array(elf));
  Object.assign(about[name], { size: elf.length, wasmSize: wasm.length, wasmSha256: sha(wasm), ...rest });
  writeFileSync(new URL(`${name}.wasm`, out), wasm);
  copyFileSync(from, new URL(name, out));
}
writeFileSync(new URL('about.json', out), JSON.stringify(about, null, 1));
console.log(about);
