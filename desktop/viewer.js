// Shows a file from the terminal in a window: a picture, a text or, for anything else, its size.
import { make, openWindow } from './desktop.js';
import { sizeText } from './files.js';
import { readPicture } from './scenes.js';

export const save = (name, blob) => { const link = make('a', { href: URL.createObjectURL(blob), download: name }); link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 60_000); };

export function openView(name, bytes) {
  const picture = readPicture(bytes), keep = make('button', { type: 'button', className: 'plain', textContent: 'Save a copy', onclick: () => save(name, new Blob([bytes])) });
  if (picture) {
    const { width, height } = picture, scale = Math.min(3, Math.max(1, Math.floor(860 / width))), win = openWindow('view', name, Math.min(1000, width * scale + 2), Math.min(700, height * scale + 90));
    const canvas = make('canvas', { width, height });
    canvas.getContext('2d').putImageData(picture, 0, 0);
    win.body.classList.add('view');
    win.body.append(make('div', { className: 'view-room' }, canvas), make('div', { className: 'view-foot' }, make('span', { textContent: `${width} \u00d7 ${height}` }), make('button', { type: 'button', className: 'plain', textContent: 'Save as PNG', onclick: () => canvas.toBlob((blob) => save(name.replace(/\.\w+$/, '') + '.png', blob)) })));
    return;
  }
  const win = openWindow('view', name, 640, 460), start = bytes.subarray(0, 200_000), isText = !start.some((b) => b < 9 || b > 13 && b < 27);
  win.body.classList.add('view');
  win.body.append(make('div', { className: 'view-room text' }, isText ? make('pre', { textContent: new TextDecoder().decode(start) }) : make('p', { textContent: `This is not a text or a picture. In the terminal, "hex ${name} | head" shows what is in it.` })), make('div', { className: 'view-foot' }, make('span', { textContent: sizeText(bytes.length) }), keep));
}
