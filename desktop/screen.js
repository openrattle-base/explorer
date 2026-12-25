// A terminal's screen: text with a cursor, colors and the usual escape sequences.
const MOST_ROWS = 4000, decoder = () => new TextDecoder();

export class Screen {
  constructor(room) {
    this.room = room;
    this.list = document.createElement('div');
    this.list.className = 'rows';
    room.append(this.list);
    this.rows = [{ text: [], style: [] }];
    this.x = this.y = this.top = 0;
    this.columns = 80;
    this.least = 0; // programs expect 80, also on a phone
    this.height = 24;
    this.style = '';
    this.dirty = new Set([0]);
    this.held = '';
    this.decoders = [decoder(), decoder()];
    this.onDraw = () => {};
  }
  // How many characters fit.
  measure() {
    const probe = Object.assign(document.createElement('span'), { textContent: '0'.repeat(50) });
    this.list.append(probe);
    const { width, height } = probe.getBoundingClientRect();
    probe.remove();
    if (!width) return;
    this.columns = Math.max(20, Math.floor((this.room.clientWidth - 28) / (width / 50)));
    this.height = Math.max(4, Math.floor((this.room.clientHeight - 20) / height));
  }
  row(y) { while (this.rows.length <= y) { this.dirty.add(this.rows.length); this.rows.push({ text: [], style: [] }); } return this.rows[y]; }
  down() {
    this.y++;
    this.row(this.y);
    this.top = Math.max(this.top, this.y - this.height + 1);
    if (this.rows.length <= MOST_ROWS) return;
    const extra = this.rows.length - MOST_ROWS;
    this.rows.splice(0, extra);
    this.y -= extra; this.top = Math.max(0, this.top - extra);
    this.isMoved = true;
  }
  put(c) {
    if (this.x >= Math.max(this.columns, this.least)) { this.x = 0; this.down(); }
    const row = this.row(this.y);
    while (row.text.length < this.x) { row.text.push(' '); row.style.push(''); }
    row.text[this.x] = c;
    row.style[this.x++] = this.style;
    this.dirty.add(this.y);
  }
  write(bytes, stream = 1) {
    let text = this.held + (typeof bytes === 'string' ? bytes : this.decoders[stream - 1].decode(bytes, { stream: true }));
    this.held = '';
    // Of a very long output only the end can be seen.
    if (text.length > 1 << 20) text = text.slice(-(1 << 20));
    for (let i = 0; i < text.length;) {
      const code = text.codePointAt(i), c = String.fromCodePoint(code);
      if (code === 27) {
        const it = /^\x1b(?:\[([?>=]?[\d;]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][0-9A-B]|[=>78cM])/.exec(text.slice(i, i + 300));
        if (it) { if (it[2]) this.control(it[2], it[1]); i += it[0].length; continue; }
        if (text.length - i < 40) { this.held = text.slice(i); break; }
        i++;
        continue;
      }
      i += c.length;
      if (code === 10) { this.x = 0; this.down(); }
      else if (code === 13) this.x = 0;
      else if (code === 8) this.x = Math.max(0, this.x - 1);
      else if (code === 9) this.x = Math.min(this.columns - 1, (this.x >> 3) + 1 << 3);
      else if (code >= 32 && code !== 127) this.put(c);
    }
    this.plan();
  }
  control(kind, text) {
    if (/^[?>=]/.test(text)) return;
    const n = text.split(';').map(Number), a = n[0] || 1, row = this.row(this.y), clear = (from, to) => { for (let y = from; y < to; y++) { this.rows[y] = { text: [], style: [] }; this.dirty.add(y); } };
    switch (kind) {
      case 'A': this.y = Math.max(this.top, this.y - a); break;
      case 'B': this.y = Math.min(this.top + this.height - 1, this.y + a); this.row(this.y); break;
      case 'C': this.x = Math.min(this.columns - 1, this.x + a); break;
      case 'D': this.x = Math.max(0, this.x - a); break;
      case 'G': this.x = Math.min(this.columns, a) - 1; break;
      case 'H': case 'f': this.y = this.top + Math.min(this.height, a) - 1; this.x = Math.min(this.columns, n[1] || 1) - 1; this.row(this.y); break;
      case 'J':
        if (n[0] === 2 || n[0] === 3) { if (this.rows.slice(this.top).some((r) => r.text.length)) { this.y += 0; clear(this.top, this.rows.length); } } else if (!n[0]) { row.text.length = Math.min(row.text.length, this.x); row.style.length = row.text.length; this.dirty.add(this.y); clear(this.y + 1, this.rows.length); }
        break;
      case 'K':
        if (n[0] === 2) clear(this.y, this.y + 1); else if (!n[0]) { row.text.length = Math.min(row.text.length, this.x); row.style.length = row.text.length; this.dirty.add(this.y); }
        break;
      case 'm': this.color(n);
    }
  }
  color(n) {
    let it = this.now ?? {};
    for (let i = 0; i < n.length; i++) {
      const c = n[i], ground = c >= 40 && c < 50 || c >= 100 ? 'back' : 'front';
      if (!c) it = {};
      else if (c === 1) it = { ...it, bold: true }; else if (c === 2) it = { ...it, dim: true }; else if (c === 4) it = { ...it, line: true }; else if (c === 7) it = { ...it, swap: true };
      else if (c === 22) it = { ...it, bold: false, dim: false }; else if (c === 24) it = { ...it, line: false }; else if (c === 27) it = { ...it, swap: false };
      else if (c === 38 || c === 48) {
        const many = n[i + 1] === 5 ? 2 : 4, to = n[i + 1] === 5 ? palette(n[i + 2]) : `rgb(${n.slice(i + 2, i + 5).map((v) => v & 255).join()})`;
        it = { ...it, [ground]: to }; i += many;
      } else if (c === 39 || c === 49) it = { ...it, [ground]: '' };
      else if (c >= 30 && c < 48) it = { ...it, [ground]: palette(c % 10) }; else if (c >= 90 && c < 108) it = { ...it, [ground]: palette(c % 10 + 8) };
    }
    this.now = it;
    const front = it.swap ? it.back || 'var(--term)' : it.front, back = it.swap ? it.front || 'var(--term-text)' : it.back;
    this.style = [front && `color:${front}`, back && `background:${back}`, it.bold && 'font-weight:700', it.dim && 'opacity:.6', it.line && 'text-decoration:underline'].filter(Boolean).join(';');
  }
  plan() { if (!this.isPlanned) { this.isPlanned = true; requestAnimationFrame(() => { this.isPlanned = false; this.draw(); }); } }
  draw() {
    const isAtEnd = this.room.scrollTop + this.room.clientHeight > this.room.scrollHeight - 60, { list } = this;
    if (this.isMoved) { this.isMoved = false; list.replaceChildren(); this.dirty = new Set(this.rows.keys()); }
    while (list.children.length < this.rows.length) { this.dirty.add(list.children.length); list.append(document.createElement('div')); }
    for (const y of this.dirty) {
      const { text, style } = this.rows[y] ?? { text: [], style: [] }, el = list.children[y];
      if (!el) continue;
      el.replaceChildren();
      for (let i = 0; i < text.length;) {
        let end = i + 1;
        while (end < text.length && style[end] === style[i]) end++;
        const part = text.slice(i, end).join('');
        if (style[i]) { const span = document.createElement('span'); span.style.cssText = style[i]; span.textContent = part;
          // Half blocks fill their whole cell, whatever the font and the space between lines.
          if (/^\u2580+$/.test(part)) { const { color, background } = span.style; span.className = 'half'; span.style.background = `linear-gradient(${color || 'currentColor'} 50%, ${background || 'transparent'} 50%)`; }
          el.append(span); } else el.append(part);
        i = end;
      }
    }
    this.dirty.clear();
    this.onDraw();
    if (isAtEnd) this.room.scrollTop = this.room.scrollHeight;
  }
}

const NAMED = ['#5c6785', '#ff6b6e', '#5fd38d', '#ffd528', '#7aa2ff', '#d59bff', '#4fd6e0', '#e8edf9', '#8b97b8', '#ff9092', '#8be8b0', '#ffe37a', '#a3bfff', '#e6c2ff', '#8aeaf0', '#fff'];
function palette(n) {
  if (n < 16) return NAMED[n];
  if (n > 231) return `rgb(${Array(3).fill(8 + (n - 232) * 10).join()})`;
  return `rgb(${[36, 6, 1].map((d) => Math.floor((n - 16) / d) % 6).map((v) => v && 55 + 40 * v).join()})`;
}
