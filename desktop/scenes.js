// Scenes for the ray tracer, in the format that its program reads: see claim/specs/Files.antt in Anthropic's
// ray tracer. The things in the two scenes are Anthropic's own, from rattle/examples/ray_tracer/scenes
// (Apache-2.0). The camera, the sun and the size can be changed here.

const NOISE = 65521;
let noise = null;

// The scene's random numbers: 16 for each of 65,521 pixels, after which they repeat.
function throws() {
  if (noise) return noise;
  noise = new Uint16Array(NOISE * 16);
  const G = 0x9e3779b97f4a7c15n, stir = (n) => BigInt.asUintN(64, (n ^ n >> 32n) * G);
  for (let i = 0; i < noise.length; i++) noise[i] = Number(stir(stir(stir(BigInt(i + 1)))) >> 40n) >>> 8;
  return noise;
}

// `kept` is a scene file's start: all of it but the random numbers. Rows `from` to `to` of the picture come
// out, as a picture of their own that uses the same rays and random numbers as the whole one.
export function scene(kept, { width, height, from = 0, to = height, camera, sun }) {
  const out = new Uint8Array(kept.length + NOISE * 32), view = new DataView(out.buffer);
  out.set(kept);
  view.setUint16(0, width, true);
  view.setUint16(2, to - from, true);
  const point = (at, p) => p.forEach((n, i) => view.setInt16(at + 2 * i, Math.max(-32768, Math.min(32767, Math.round(n))), true));
  const read = (at) => [0, 2, 4].map((i) => view.getInt16(at + i, true));
  if (camera) { point(4, camera.eye); point(10, camera.corner); point(16, camera.right); point(22, camera.down); }
  if (sun) { point(28, sun.center); out.set(sun.color, 36); if (sun.sky) out.set(sun.sky, 39); }
  if (from || to < height) {
    const corner = read(10), down = read(22);
    point(10, corner.map((n, i) => n + down[i] * from / height));
    point(22, down.map((n) => n * (to - from) / height));
  }
  const list = throws(), first = from * width % NOISE * 16, words = new Uint16Array(list.length);
  words.set(list.subarray(first));
  words.set(list.subarray(0, first), list.length - first);
  out.set(new Uint8Array(words.buffer), kept.length);
  return out;
}

export function view(kept) {
  const it = new DataView(kept.buffer, kept.byteOffset), read = (at) => [0, 2, 4].map((i) => it.getInt16(at + i, true));
  return { camera: { eye: read(4), corner: read(10), right: read(16), down: read(22) }, sun: { center: read(28), color: [...kept.slice(36, 39)], sky: [...kept.slice(39, 42)] } };
}

// A picture that a program printed: P6, width, height, 255 and three bytes for each pixel.
export function readPicture(bytes) {
  let at = 0;
  const word = () => {
    for (;;) { while (at < bytes.length && bytes[at] <= 32) at++; if (bytes[at] !== 35) break; while (at < bytes.length && bytes[at] !== 10) at++; }
    const from = at;
    while (at < bytes.length && bytes[at] > 32 && at - from < 12) at++;
    return String.fromCharCode(...bytes.subarray(from, at));
  };
  if (word() !== 'P6') return null;
  const width = Number(word()), height = Number(word()), most = Number(word());
  at++;
  if (!(width > 0 && height > 0 && width * height <= 1 << 26) || most !== 255 || bytes.length - at < width * height * 3) return null;
  const image = new ImageData(width, height);
  for (let i = 0, o = 0; i < width * height; i++, at += 3) { image.data[o++] = bytes[at]; image.data[o++] = bytes[at + 1]; image.data[o++] = bytes[at + 2]; image.data[o++] = 255; }
  return image;
}
