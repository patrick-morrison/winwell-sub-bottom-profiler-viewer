// Draws one section in the style of the 4 Barges report: white ground, depth lines, scale bar, compass ends.
import { palettes, colour } from './palettes.js';

const nice = v => { const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].map(k => k * p).reduce((a, b) => Math.abs(b - v) < Math.abs(a - v) ? b : a); };
const compass = d => ['North', 'NE', 'East', 'SE', 'South', 'SW', 'West', 'NW'][Math.round(((d % 360) + 360) % 360 / 45) % 8];
const metres = v => v < 1 ? `${Math.round(v * 100)} cm` : `${+v.toFixed(1)} m`;

/** Images hold strength as bytes on a log scale; this turns a byte back into strength. */
export const strength = Float32Array.from({ length: 256 }, (_, i) => Math.expm1(i / 255 * Math.log(32768)));

/** Strength that counts as strong: the 97th percentile of a depth range. */
export function reference(s, from, to) {
  const n = new Uint32Array(256), a = Math.max(0, Math.floor(from / s.dz + s.skip)) * s.cols, b = Math.min(s.rows, Math.ceil(to / s.dz + s.skip)) * s.cols;
  for (let i = a; i < b; i += 3) n[s.img[i]]++;
  let all = 0, k = 255; if (s.gaps) n[0] = 0; for (const v of n) all += v;
  for (let t = 0; k > 1 && (t += n[k]) < all * 0.03;) k--;
  return Math.max(1, strength[k]);
}

/** s: image {img, cols, rows, dz, skip, gaps, a, b} covering a to b metres, with zero depth `skip` rows down. With `gaps`, 0 means no data. o: what to show, o.a to o.b metres and o.from to o.to deep. o.show turns off the compass ends, scale bar or depth lines. */
export function drawSection(cv, s, o) {
  const g = cv.getContext('2d', { willReadFrequently: true }), W = cv.width, H = cv.height, k = o.scale;
  const show = { ends: true, scale: true, depths: true, ...o.show }, head = o.title || show.ends ? 36 : 14;
  const pad = o.bare ? { l: 0, r: 0, t: 0, b: 0 } : { l: 58 * k, r: 14 * k, t: head * k, b: 14 * k }, w = W - pad.l - pad.r, h = H - pad.t - pad.b, long = o.b - o.a;
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const frame = { ...pad, w, h, names: [], x: m => pad.l + (m - o.a) / long * w, y: d => pad.t + (d - o.from) / (o.to - o.from) * h, m: x => o.a + (x - pad.l) / w * long, d: y => o.from + (y - pad.t) / h * (o.to - o.from) };
  const pw = Math.max(1, Math.round(w)), ph = Math.max(1, Math.round(h)), im = g.createImageData(pw, ph), px = new Uint32Array(im.data.buffer);
  const p = palettes[o.palette], ref = o.ref * 10 ** -o.gain, lut = new Uint32Array(256), blank = o.bare ? 0 : 0xffffffff, top = Math.max(ref, o.hide * 2);
  for (let i = 0; i < 256; i++) { const t = strength[i]; if (t < o.hide || !i) { lut[i] = blank; continue; } const [r, q, b] = colour(p, Math.min(1, (t - o.hide) / (top - o.hide))).map(Math.round); lut[i] = (255 << 24 | b << 16 | q << 8 | r) >>> 0; }
  const col = Int32Array.from({ length: pw }, (_, x) => { const c = Math.floor((o.a + (x + 0.5) / pw * long - s.a) / (s.b - s.a) * s.cols); return c < 0 || c >= s.cols ? -1 : c; }), first = o.from / s.dz + s.skip, perY = (o.to - o.from) / ph / s.dz;
  for (let y = 0; y < ph; y++) {
    const a = Math.floor(first + y * perY), b = Math.max(a + 1, Math.floor(first + (y + 1) * perY)), row = y * pw;
    if (a < 0 || b > s.rows) { px.fill(blank, row, row + pw); continue; }
    for (let x = 0; x < pw; x++) { const c = col[x]; let v = 0; if (c >= 0) for (let q = a; q < b; q++) { const e = s.img[q * s.cols + c]; if (e > v) v = e; } px[row + x] = lut[v]; }
  }
  g.putImageData(im, Math.round(pad.l), Math.round(pad.t));
  if (o.bare) return frame;
  if (o.seabed) { // multibeam riverbed: white edge so it reads over any colour
    g.save(); g.beginPath(); g.rect(pad.l, pad.t, w, h); g.clip(); g.lineJoin = 'round';
    for (const [c, t] of [['#fff', 4.5], ['#d1007a', 2]]) { g.strokeStyle = c; g.lineWidth = t * k; g.beginPath(); let on = false; for (const [m, d] of o.seabed) { if (!Number.isFinite(d)) { on = false; continue; } on ? g.lineTo(frame.x(m), frame.y(d)) : g.moveTo(frame.x(m), frame.y(d)); on = true; } g.stroke(); }
    g.restore();
  }
  g.font = `${12 * k}px system-ui, sans-serif`; g.textBaseline = 'middle'; g.lineWidth = k;
  const step = nice((o.to - o.from) / 5);
  for (let d = Math.ceil(o.from / step) * step; d <= o.to + 1e-6; d += step) {
    const y = frame.y(d);
    if (show.depths) { g.strokeStyle = '#17202a55'; g.beginPath(); g.moveTo(pad.l, y); g.lineTo(pad.l + w, y); g.stroke(); }
    g.fillStyle = '#17202a'; g.textAlign = 'right'; g.fillText(`${d > 0.004 ? '−' : ''}${Math.abs(+d.toFixed(2))} m`, pad.l - 7 * k, y);
  }
  g.strokeStyle = '#17202a'; g.strokeRect(pad.l, pad.t, w, h);
  if (show.ends) { g.textAlign = 'left'; g.fillText(`← ${compass(o.bearing + 180)}`, pad.l, 18 * k); g.textAlign = 'right'; g.fillText(`${compass(o.bearing)} →`, pad.l + w, 18 * k); }
  g.textAlign = 'center'; g.font = `600 ${14 * k}px system-ui, sans-serif`; g.fillText(o.title, pad.l + w / 2, 18 * k);
  if (show.scale) { const bar = nice(long / 7), bw = bar / long * w, bx = pad.l + w - bw - 22 * k, by = pad.t + h - 16 * k;
  g.fillStyle = '#fff'; g.fillRect(bx - 10 * k, by - 21 * k, bw + 20 * k, 30 * k);
  g.strokeStyle = '#17202a'; g.lineWidth = 1.5 * k; g.beginPath(); g.moveTo(bx, by - 4 * k); g.lineTo(bx, by + 4 * k); g.moveTo(bx, by); g.lineTo(bx + bw, by); g.moveTo(bx + bw, by - 4 * k); g.lineTo(bx + bw, by + 4 * k); g.stroke();
  g.textAlign = 'center'; g.fillStyle = '#17202a'; g.font = `${12 * k}px system-ui, sans-serif`; g.fillText(metres(bar), bx + bw / 2, by - 11 * k); }
  if (o.seabed) { g.textAlign = 'left'; g.strokeStyle = '#d1007a'; g.lineWidth = 2 * k; const y = pad.t + h - 16 * k; g.fillStyle = '#fff'; g.fillRect(pad.l + 8 * k, y - 12 * k, 108 * k, 24 * k); g.beginPath(); g.moveTo(pad.l + 16 * k, y); g.lineTo(pad.l + 38 * k, y); g.stroke(); g.fillStyle = '#17202a'; g.fillText('Multibeam', pad.l + 45 * k, y + k); g.textAlign = 'center'; }
  g.save(); g.beginPath(); g.rect(pad.l, pad.t, w, h); g.clip();
  for (const { a, b } of o.measures || []) ruler(g, k, [frame.x(a.m), frame.y(a.d)], [frame.x(b.m), frame.y(b.d)], `${Math.abs(b.m - a.m).toFixed(2)} m along, ${Math.abs(b.d - a.d).toFixed(2)} m deep`);
  g.restore(); g.textAlign = 'center';
  for (const l of o.labels || []) {
    if (l.d < o.from || l.d > o.to || l.m < o.a || l.m > o.b) continue;
    const x = frame.x(l.m), y = frame.y(l.d), tw = g.measureText(l.text).width + 14 * k;
    const ly = y - pad.t > 60 * k ? y - 40 * k : y + 40 * k, lx = Math.min(pad.l + w - tw / 2 - 4 * k, Math.max(pad.l + tw / 2 + 4 * k, x));
    g.strokeStyle = '#17202a'; g.lineWidth = 1.3 * k; g.beginPath(); g.moveTo(lx, ly); g.lineTo(x, y); g.stroke();
    g.fillStyle = '#17202a'; g.beginPath(); g.arc(x, y, 2.5 * k, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.fillRect(lx - tw / 2, ly - 11 * k, tw, 22 * k); g.strokeRect(lx - tw / 2, ly - 11 * k, tw, 22 * k);
    g.fillStyle = '#17202a'; g.fillText(l.text, lx, ly + k); frame.names.push({ key: l, x, y, box: [lx - tw / 2, ly - 11 * k, tw, 22 * k] });
  }
  return frame;
}
export { nice, metres };

/** A measured line with its length. */
export function ruler(g, k, a, b, text) {
  for (const [c, t] of [['#fff', 5], ['#17202a', 2]]) { g.strokeStyle = c; g.lineWidth = t * k; g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); }
  for (const q of [a, b]) { g.beginPath(); g.arc(...q, 4 * k, 0, 7); g.fillStyle = '#fff'; g.fill(); g.stroke(); }
  g.font = `600 ${12 * k}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  const w = g.measureText(text).width + 14 * k, W = g.canvas.width, x = Math.min(W - w / 2 - 6 * k, Math.max(w / 2 + 6 * k, (a[0] + b[0]) / 2)), y = Math.max(20 * k, Math.min(a[1], b[1]) - 18 * k);
  g.fillStyle = '#17202a'; g.fillRect(x - w / 2, y - 11 * k, w, 22 * k); g.fillStyle = '#fff'; g.fillText(text, x, y + k); g.font = `${12 * k}px system-ui, sans-serif`;
}

/** The usual range of heights in a grid, ignoring the odd stray value. */
export function heights(s) { const v = Array.from(s.z).filter(Number.isFinite).sort((a, b) => a - b), lo = v[Math.floor(v.length * 0.02)]; return [lo, Math.max(lo + 0.1, v[Math.floor(v.length * 0.98)])]; }
/** Shaded relief of a height grid, north up, coloured from deep to shallow. */
export function relief(s, palette = 'viridis') {
  const { nx, ny, z, cell } = s, c = document.createElement('canvas'); c.width = nx; c.height = ny;
  const g = c.getContext('2d'), im = g.createImageData(nx, ny), [lo, hi] = heights(s), p = palettes[palette];
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const o = y * nx + x; if (!Number.isFinite(z[o])) continue;
    const d = (a, b) => Number.isFinite(z[a]) && Number.isFinite(z[b]) ? z[a] - z[b] : 0;
    const sx = x && x < nx - 1 ? d(o + 1, o - 1) / cell / 2 : 0, sy = y && y < ny - 1 ? d(o + nx, o - nx) / cell / 2 : 0, e = 4, q = Math.hypot(sx * e, sy * e, 1);
    const light = Math.max(0, (0.5 * sx * e - 0.5 * sy * e + 0.707) / q) / 0.707, rgb = colour(p, (z[o] - lo) / (hi - lo)), i = ((ny - 1 - y) * nx + x) * 4;
    im.data.set([...rgb.map(v => (v * 0.75 + 45) * Math.min(1.35, 0.35 + 0.65 * light)), 255], i);
  }
  g.putImageData(im, 0, 0); return c;
}
