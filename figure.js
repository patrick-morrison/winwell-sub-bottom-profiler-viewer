// Draws one section in the style of the 4 Barges report: white ground, depth lines, scale bar, compass ends.
import { palettes, colour, reportColour, REPORT_REF } from './palettes.js';

const nice = v => { const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].map(k => k * p).reduce((a, b) => Math.abs(b - v) < Math.abs(a - v) ? b : a); };
const compass = d => ['North', 'NE', 'East', 'SE', 'South', 'SW', 'West', 'NW'][Math.round(((d % 360) + 360) % 360 / 45) % 8];
const NOTHING = 0xffe6e2de; // pale grey, where a line has no pings
const metres = v => v < 1 ? `${Math.round(v * 100)} cm` : `${+v.toFixed(1)} m`;

/** Images hold strength as bytes on a log scale; this turns a byte back into strength. */
export const strength = Float32Array.from({ length: 256 }, (_, i) => Math.expm1(i / 255 * Math.log(32768)));

/** Strength that counts as strong: the 97th percentile of a depth range. */
export function reference(s, from, to) {
  const n = new Uint32Array(256), a = Math.max(0, Math.floor(from / s.dz + s.skip)) * s.cols, b = Math.min(s.rows, Math.ceil(to / s.dz + s.skip)) * s.cols;
  for (let i = a; i < b; i += 3) n[s.img[i]]++;
  let all = 0, k = 255; n[0] = 0; for (const v of n) all += v;
  for (let t = 0; k > 1 && (t += n[k]) < all * 0.03;) k--;
  return Math.max(1, strength[k]);
}

/** s: image {img, cols, rows, dz, skip, gaps, a, b} covering a to b metres, with zero depth `skip` rows down. 0 means nothing was recorded there. `gaps` is for sections cut from a volume, which are full of such places. On a line they are stretches with no pings, and show in grey. o.even uses one scale along and down. o.fixed keeps the report's 15 colours at the strengths they had there. o: what to show, o.a to o.b metres and o.from to o.to deep. o.show turns off the compass ends, scale bar or depth lines. */
/** Where the text of a measurement goes, as x, y, width and height. */
export function rulerBox(g, k, a, b, text, by = [0, 0], [l, r, low = Infinity] = [0, g.canvas.width]) {
  const was = g.font; g.font = `600 ${12 * k}px system-ui, sans-serif`; const w = g.measureText(text).width + 14 * k; g.font = was;
  const on = v => Math.max(l, Math.min(r, v + by[0])), x = Math.max(l + w / 2 + 6 * k, Math.min(r - w / 2 - 6 * k, (on(a[0]) + on(b[0])) / 2)), below = by[1] > 0 && by[1] + Math.max(a[1], b[1]) + 29 * k <= low, y = by[1] + (below ? Math.max(a[1], b[1]) + 18 * k : Math.min(a[1], b[1]) - 18 * k);
  return [x - w / 2, (below ? y : Math.max(20 * k, y)) - 11 * k, w, 22 * k];
}
/** How much taller than true something is drawn, in words, or nothing if it is true. */
export const stretched = v => Math.abs(v - 1) < 0.05 ? '' : `, height ×${v < 10 ? +v.toFixed(1) : Math.round(v)}`;
export function drawSection(cv, s, o) {
  const g = cv.getContext('2d', { willReadFrequently: true }), W = cv.width, H = cv.height, k = o.scale;
  const show = { ends: true, scale: true, depths: true, ...o.show }, head = o.title || show.ends ? 36 : 14;
  const put = [], plate = (...b) => { g.fillStyle = '#fff'; g.fillRect(...b); g.save(); g.strokeStyle = '#adb5bd'; g.lineWidth = k; g.strokeRect(...b); g.restore(); put.push(b); };
  const pad = o.bare ? { l: 0, r: 0, t: 0, b: 0 } : { l: (o.axis && W > 480 * k && H > 170 * k ? 74 : 58) * k, r: 14 * k, t: head * k, b: 14 * k }, long = o.b - o.a; let w = W - pad.l - pad.r, h = H - pad.t - pad.b;
  if (o.even && !o.bare) { const m = Math.min(w / long, h / (o.to - o.from)), x = w - m * long, y = h - m * (o.to - o.from); w -= x; h -= y; pad.l += x / 2; pad.r += x / 2; pad.t += y / 2; pad.b += y / 2; }
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const tall = h / (o.to - o.from) / (w / long); // how much taller than true it is drawn
  const frame = { ...pad, w, h, tall, names: [], plates: [], x: m => pad.l + (m - o.a) / long * w, y: d => pad.t + (d - o.from) / (o.to - o.from) * h, m: x => o.a + (x - pad.l) / w * long, d: y => o.from + (y - pad.t) / h * (o.to - o.from) };
  const pw = Math.max(1, Math.round(w)), ph = Math.max(1, Math.round(h)), im = g.createImageData(pw, ph), px = new Uint32Array(im.data.buffer);
  const p = palettes[o.palette], ref = o.ref * 10 ** -o.gain, lut = new Uint32Array(256), blank = o.bare ? 0 : 0xffffffff, top = Math.max(ref, o.hide * 2);
  for (let i = 0; i < 256; i++) { const t = strength[i]; if (t < o.hide || !i) { lut[i] = blank; continue; } const [r, q, b] = (o.palette === 'report15' ? reportColour(t * 10 ** o.gain * (o.fixed ? 1 : REPORT_REF / o.ref)) : colour(p, Math.min(1, (t - o.hide) / (top - o.hide)))).map(Math.round); lut[i] = (255 << 24 | b << 16 | q << 8 | r) >>> 0; }
  const col = Int32Array.from({ length: pw }, (_, x) => { const c = Math.floor((o.a + (x + 0.5) / pw * long - s.a) / (s.b - s.a) * s.cols); return c < 0 || c >= s.cols ? -1 : c; }), first = o.from / s.dz + s.skip, perY = (o.to - o.from) / ph / s.dz;
  if (!s.gaps) { lut[1] = blank; if (!o.bare) { const none = new Map(), empty = c => { for (let q = 0; q < s.rows; q++) if (s.img[q * s.cols + c]) return false; return true; }; for (let x = 0; x < pw; x++) { const c = col[x]; if (c < 0) continue; if (!none.has(c)) none.set(c, empty(c)); if (none.get(c)) col[x] = -2; } } }
  for (let y = 0; y < ph; y++) {
    const a = Math.floor(first + y * perY), b = Math.max(a + 1, Math.floor(first + (y + 1) * perY)), row = y * pw;
    if (a < 0 || b > s.rows) { px.fill(blank, row, row + pw); continue; }
    for (let x = 0; x < pw; x++) { const c = col[x]; let v = 0; if (c >= 0) for (let q = a; q < b; q++) { const e = s.img[q * s.cols + c]; if (e > v) v = e; } px[row + x] = c === -2 ? NOTHING : lut[v]; }
  }
  g.putImageData(im, Math.round(pad.l), Math.round(pad.t));
  if (o.bare) return frame;
  if (o.seabed) { // multibeam riverbed: white edge so it reads over any colour
    g.save(); g.beginPath(); g.rect(pad.l, pad.t, w, h); g.clip(); g.lineJoin = 'round';
    for (const [c, t] of [['#fff', 4.5], ['#d1007a', 2]]) { g.strokeStyle = c; g.lineWidth = t * k; g.beginPath(); let on = false; for (const [m, d] of o.seabed) { if (!Number.isFinite(d)) { on = false; continue; } on ? g.lineTo(frame.x(m), frame.y(d)) : g.moveTo(frame.x(m), frame.y(d)); on = true; } g.stroke(); }
    g.restore();
  }
  g.font = `${12 * k}px system-ui, sans-serif`; g.textBaseline = 'middle'; g.lineWidth = k;
  const step = nice((o.to - o.from) / Math.max(2, Math.min(5, h / 24 / k)));
  for (let d = Math.ceil(o.from / step) * step; d <= o.to + 1e-6; d += step) {
    const y = frame.y(d);
    if (show.depths) { g.strokeStyle = '#17202a55'; g.beginPath(); g.moveTo(pad.l, y); g.lineTo(pad.l + w, y); g.stroke(); }
    g.fillStyle = '#17202a'; g.textAlign = 'right'; g.fillText(`${+d.toFixed(2) || 0} m`, pad.l - 7 * k, y);
  }
  if (pad.l > 70 * k) { g.save(); g.translate(pad.l - 64 * k, pad.t + h / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText(o.axis, 0, 0); g.restore(); }
  g.strokeStyle = '#17202a'; g.strokeRect(pad.l, pad.t, w, h);
  let room = w; if (show.ends) { room -= 2 * Math.max(...[180, 0].map(q => g.measureText(`← ${compass(o.bearing + q)}`).width)) + 20 * k; g.textAlign = 'left'; g.fillText(`← ${compass(o.bearing + 180)}`, pad.l, pad.t - 18 * k); g.textAlign = 'right'; g.fillText(`${compass(o.bearing)} →`, pad.l + w, pad.t - 18 * k); }
  g.textAlign = 'center'; g.font = `600 ${14 * k}px system-ui, sans-serif`; if (o.title) {
    // A long title is set smaller to fit between the ends. If that is not enough it loses the site's name, and after that it is cut short.
    let t = o.title, wide = g.measureText(t).width; const run = t.split(', ').pop(); if (wide * 0.75 > room && run !== t) { t = `${run[0].toUpperCase()}${run.slice(1)}`; wide = g.measureText(t).width; } if (wide > room) { const s = Math.max(0.75, room / wide); g.font = `600 ${14 * k * s}px system-ui, sans-serif`; while (t.length > 4 && g.measureText(t).width > room) t = `${t.slice(0, -2).trimEnd()}…`; }
    g.fillText(t, pad.l + w / 2, pad.t - 18 * k);
  }
  // Marks that belong to another line or to the 3D, and only pass close by, are drawn dashed.
  const near = o.near || [], DASH = [4 * k, 3 * k];
  const spans = [...near.filter(q => q.a && Math.min(q.a.d, q.b.d) >= o.from && Math.max(q.a.d, q.b.d) <= o.to), ...(o.measures || [])].filter(({ a, b, by }) => Math.max(a.m, b.m) + (by?.m || 0) >= o.a && Math.min(a.m, b.m) + (by?.m || 0) <= o.b).map(q => {
    const { a, b, by } = q, at = [[frame.x(a.m), frame.y(a.d)], [frame.x(b.m), frame.y(b.d)], q.of ? q.text : measured(q, o.straight?.(q)), by && [frame.x(by.m) - frame.x(0), frame.y(by.d) - frame.y(0)], [pad.l, pad.l + w, pad.t + h]], [u, v, , [mx, my] = [0, 0]] = at;
    put.push(rulerBox(g, k, ...at), [Math.min(u[0], v[0]) + mx, Math.min(u[1], v[1]) + my - 5 * k, Math.abs(u[0] - v[0]), Math.abs(u[1] - v[1]) + 10 * k]); return { q, at };
  });
  const inside = (v, a, b) => Math.max(a, Math.min(Math.max(a, b), v)), seen = [...(o.labels || []), ...near.filter(q => !q.a)].filter(l => l.d >= o.from && l.d <= o.to && l.m >= o.a && l.m <= o.b), broad = l => g.measureText(l.text).width + 14 * k;
  const across = (l, tw) => inside(l.at ? frame.x(l.at.m) : frame.x(l.m), pad.l + tw / 2 + 4 * k, pad.l + w - tw / 2 - 4 * k), down = v => inside(v, pad.t + 13 * k, pad.t + h - 13 * k), meets = ([x, y, u, v], e = 0) => put.some(([bx, by, bw, bh]) => bx < x + u + e && bx + bw > x - e && by < y + v + e && by + bh > y - e);
  /** The height of a label moved by hand, above or below its own point if it would cover it. */
  const level = (l, tw) => { const y = frame.y(l.d), v = down(frame.y(l.at.d)); if (Math.abs(across(l, tw) - frame.x(l.m)) > tw / 2 + 4 * k || Math.abs(v - y) > 16 * k) return v; const up = v <= y ? -1 : 1, t = y + up * 22 * k; return t === down(t) ? t : down(y - up * 22 * k); };
  g.font = `${12 * k}px system-ui, sans-serif`; for (const l of seen) if (l.at) { const tw = broad(l); put.push([across(l, tw) - tw / 2, level(l, tw) - 11 * k, tw, 22 * k]); }
  if (o.last) for (const l of seen) put.push([frame.x(l.m) - 4 * k, frame.y(l.d) - 4 * k, 8 * k, 8 * k]);
  /** The first free corner for a box, then the first free place above or below one. */
  const corner = (id, bw, bh, order) => { const own = o.places?.[id]; if (own) { const b = [inside(pad.l + own[0] * w, pad.l, pad.l + w - bw), inside(pad.t + own[1] * h, pad.t, pad.t + h - bh), bw, bh]; frame.plates.push({ id, box: b }); return b; } const all = order.map(c => [c[1] === 'l' ? pad.l + 10 * k : pad.l + w - bw - 10 * k, c[0] === 'b' ? pad.t + h - bh - 8 * k : pad.t + 8 * k, bw, bh]); const b = [0, 1, 2, 3].flatMap(n => all.map(([x, y, u, v], i) => [x, y + (order[i][0] === 'b' ? -1 : 1) * n * (v + 5 * k), u, v])).find(b => !meets(b)) || all[0]; frame.plates.push({ id, box: b }); return b; };
  if (show.scale) { const bar = nice(long / 7), bw = bar / long * w, says = `${metres(bar)}${stretched(tall)}`, wide = Math.max(bw + 24 * k, g.measureText(says).width + 16 * k), spot = corner('scale', wide, 30 * k, ['br', 'bl', 'tr', 'tl']), bx = spot[0] + (wide - bw) / 2, by = spot[1] + 22 * k; plate(...spot);
  g.strokeStyle = '#17202a'; g.lineWidth = 1.5 * k; g.beginPath(); g.moveTo(bx, by - 4 * k); g.lineTo(bx, by + 4 * k); g.moveTo(bx, by); g.lineTo(bx + bw, by); g.moveTo(bx + bw, by - 4 * k); g.lineTo(bx + bw, by + 4 * k); g.stroke();
  g.textAlign = 'center'; g.fillStyle = '#17202a'; g.font = `${12 * k}px system-ui, sans-serif`; g.fillText(says, bx + bw / 2, by - 11 * k); }
  if (o.seabed) { g.textAlign = 'left'; g.strokeStyle = '#d1007a'; g.lineWidth = 2 * k; const spot = corner('legend', 104 * k, 22 * k, ['bl', 'br', 'tl', 'tr']), x = spot[0], y = spot[1] + 14 * k; plate(...spot); g.beginPath(); g.moveTo(x + 8 * k, y - 3 * k); g.lineTo(x + 28 * k, y - 3 * k); g.stroke(); g.fillStyle = '#17202a'; g.fillText('Multibeam', x + 35 * k, y - 2 * k); g.textAlign = 'center'; }
  g.textAlign = 'center';
  // Measurements sit behind the labels, apart from the one being drawn or moved.
  const measure = list => { g.save(); g.beginPath(); g.rect(pad.l, pad.t, w, h); g.clip(); for (const { q, at } of list) { const { a, b, by } = q, x = by?.m || 0, y = by?.d || 0, box = ruler(g, k, ...at, q.of && DASH); frame.names.push({ key: q, ends: [a, b].map(p => [frame.x(p.m + x), frame.y(p.d + y)]), x: frame.x((a.m + b.m) / 2 + x), y: frame.y((a.d + b.d) / 2 + y), box }); } g.restore(); g.textAlign = 'center'; };
  measure(spans.filter(s => s.q !== o.active));
  const named = [], leads = [], crosses = ([bx, by, bw, bh], u, v, x, y) => { for (let t = 0.05; t < 1; t += 0.05) { const p = u + (x - u) * t, q = v + (y - v) * t; if (p > bx && p < bx + bw && q > by && q < by + bh) return true; } return false; };
  for (const l of seen) put.push([frame.x(l.m) - 4 * k, frame.y(l.d) - 4 * k, 8 * k, 8 * k]);
  // On a short screen the text of a measurement comes first: labels keep off it, and one whose point is under it waits until there is room.
  const tight = o.last && h < 230 * k, tags = tight ? frame.names.filter(q => q.ends).map(q => q.box) : [];
  for (const l of seen) {
    if (tags.some(([u, v, bw, bh]) => frame.x(l.m) > u && frame.x(l.m) < u + bw && frame.y(l.d) > v && frame.y(l.d) < v + bh)) continue;
    const x = frame.x(l.m), y = frame.y(l.d), tw = broad(l), side = y < pad.t + h * 0.6 ? -1 : 1;
    let lx = across(l, tw), ly = l.at ? level(l, tw) : down(y + side * 40 * k);
    // Where the screen is short, labels moved by hand can end up on top of each other. Those are placed like the rest.
    const hand = l.at && !(tight && [...named, ...tags].some(([u, v, bw, bh]) => u < lx + tw / 2 && u + bw > lx - tw / 2 && v < ly + 11 * k && v + bh > ly - 11 * k));
    // Labels take the nearest free spot, clear of each other and of what they point at, unless they were moved by hand.
    if (!hand) {
      const was = o.last?.get(l), home = lx, cost = ([u, v, n]) => (n < 0 ? -90 * k : 0) + Math.hypot(u - x, v - y) + ((v < y) === (side < 0) ? 0 : 90 * k) + 120 * k * (named.filter(b => crosses(b, u, v, x, y)).length + leads.filter(q => crosses([u - tw / 2, v - 11 * k, tw, 22 * k], ...q)).length);
      const spots = [0, -0.3, 0.3, -0.6, 0.6, -1.1, 1.1].flatMap(over => Array.from({ length: 16 }, (_, n) => [inside(home + over * tw, pad.l + tw / 2 + 4 * k, pad.l + w - tw / 2 - 4 * k), y + (n < 8 ? side : -side) * (36 + 12 * (n % 8)) * k, n])).concat(was ? [[x + was[0] * k, y + was[1] * k, -1]] : []).filter(([u]) => u === inside(u, pad.l + tw / 2 + 4 * k, pad.l + w - tw / 2 - 4 * k)).filter(([u, v]) => v === down(v) && !meets([u - tw / 2, v - 11 * k, tw, 22 * k], 4 * k));
      if (spots.length) { [lx, ly] = spots.reduce((a, b) => cost(b) < cost(a) ? b : a); o.last?.set(l, [(lx - x) / k, (ly - y) / k]); }
      // On screen, one with no room keeps only its dot until there is. A figure always has them all, to be moved by hand.
      else if (o.last) { g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 4 * k, 0, 7); g.fill(); g.fillStyle = '#17202a'; g.beginPath(); g.arc(x, y, 2.5 * k, 0, 7); g.fill(); frame.names.push({ key: l, x, y, cx: x, cy: y, dot: true, box: [x - 7 * k, y - 7 * k, 14 * k, 14 * k] }); continue; }
    }
    named.push([lx - tw / 2, ly - 11 * k, tw, 22 * k]); leads.push([lx, ly, x, y]);
    if (!hand) put.push([lx - tw / 2, ly - 11 * k, tw, 22 * k]);
    g.strokeStyle = '#17202a'; g.lineWidth = 1.3 * k; if (l.of) g.setLineDash(DASH); g.beginPath(); g.moveTo(lx, ly); g.lineTo(x, y); g.stroke(); g.setLineDash([]);
    g.fillStyle = l.of ? '#fff' : '#17202a'; g.beginPath(); g.arc(x, y, (l.of ? 3.2 : 2.5) * k, 0, 7); g.fill(); if (l.of) g.stroke(); frame.names.push({ key: l, x, y, cx: lx, cy: ly, box: [lx - tw / 2, ly - 11 * k, tw, 22 * k] });
  }
  g.lineWidth = 1.3 * k; g.strokeStyle = '#17202a'; for (const { key: l, cx, cy, box: b } of frame.names.filter(q => !q.dot)) { if (l.a) continue; g.fillStyle = l.of ? 'rgba(255,255,255,.82)' : '#fff'; g.fillRect(...b); if (l.of) g.setLineDash(DASH); g.strokeRect(...b); g.setLineDash([]); g.fillStyle = l.of ? '#4a5560' : '#17202a'; g.fillText(l.text, cx, cy + k); }
  measure(spans.filter(s => s.q === o.active));
  return frame;
}
export { nice, metres };

/** What a measurement on a section says. */
/** `straight` is how far apart the ends are, left out where that is much the same as along the track. */
export function measured({ a, b, text }, straight) { const m = Math.abs(b.m - a.m), d = Math.abs(b.d - a.d), size = [(m >= 0.005 || d < 0.005) && `${m.toFixed(2)} m along${straight < m * 0.98 ? ` the track (${straight.toFixed(2)} m straight)` : ''}`, d >= 0.005 && `${d.toFixed(2)} m vertical`].filter(Boolean).join(', '); return text ? `${text}, ${size}` : size; }
/** A measured line with its length. `by` moves it off the points it measures, with thin lines back to them. Returns the box of its text. */
/** `spot` puts the middle of its text somewhere of its own, with a line back to it. */
export function ruler(g, k, a, b, text, by, within, dash, spot) {
  const [p, q] = [a, b], box = rulerBox(g, k, a, b, text, by, within); if (spot) { box[0] = spot[0] - box[2] / 2; box[1] = spot[1] - box[3] / 2; const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (Math.hypot(spot[0] - m[0], spot[1] - m[1]) > 40 * k) for (const [c, t] of [['#fff', 3], ['#17202a', 1.2]]) { g.strokeStyle = c; g.lineWidth = t * k; g.beginPath(); g.moveTo(...m); g.lineTo(...spot); g.stroke(); } }
  if (by) { a = [a[0] + by[0], a[1] + by[1]]; b = [b[0] + by[0], b[1] + by[1]]; g.setLineDash([3 * k, 3 * k]); for (const [c, t] of [['#fff', 3], ['#17202a', 1.2]]) { g.strokeStyle = c; g.lineWidth = t * k; g.beginPath(); for (const [u, v] of [[p, a], [q, b]]) { g.moveTo(...u); g.lineTo(...v); } g.stroke(); } g.setLineDash([]); }
  for (const [c, t] of [['#fff', 5], ['#17202a', 2]]) { g.strokeStyle = c; g.lineWidth = t * k; if (dash && t === 2) g.setLineDash(dash); g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); g.setLineDash([]); }
  for (const q of [a, b]) { g.beginPath(); g.arc(...q, 4 * k, 0, 7); g.fillStyle = '#fff'; g.fill(); g.stroke(); }
  g.font = `600 ${12 * k}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (dash) { g.fillStyle = 'rgba(255,255,255,.82)'; g.fillRect(...box); g.lineWidth = 1.3 * k; g.strokeStyle = '#17202a'; g.setLineDash(dash); g.strokeRect(...box); g.setLineDash([]); g.fillStyle = '#4a5560'; } else { g.fillStyle = '#17202a'; g.fillRect(...box); g.fillStyle = '#fff'; } g.fillText(text, box[0] + box[2] / 2, box[1] + 12 * k); g.font = `${12 * k}px system-ui, sans-serif`; return box;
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
