// The Save figure window: a map, a section, both or the 3D view, at a set size and resolution, with a live preview.
import { drawSection, ruler, nice, metres } from './figure.js';
import { CREDIT } from './photo.js';
import { paintLabels } from './labels.js';

const $ = id => document.getElementById(id), INK = '#17202a', MOST = 8192;
/** Opening sizes, cm. Changes are kept for each kind until the page closes. */
const SIZES = { section: [17, 8], map: [17, 12], both: [17, 19], site: [17, 11] };

const bytes = t => new TextEncoder().encode(t), RECIPE = 'winwell-sbp-figure';
/** One named part of a PNG file, with its length and checksum. */
function part(name, body) {
  const c = new Uint8Array(body.length + 12), v = new DataView(c.buffer); v.setUint32(0, body.length); c.set(bytes(name), 4); c.set(body, 8);
  let r = -1; for (const x of c.subarray(4, body.length + 8)) { r ^= x; for (let i = 0; i < 8; i++) r = r >>> 1 ^ (r & 1 ? 0xedb88320 : 0); } v.setUint32(body.length + 8, ~r >>> 0); return c;
}
/** Adds the resolution to a PNG, so Word and others place it at its real size, and the settings that made it if there are any. */
async function finish(blob, dpi, recipe) {
  const b = new Uint8Array(await blob.arrayBuffer()), size = new Uint8Array(9), v = new DataView(size.buffer), n = Math.round(dpi / 0.0254); v.setUint32(0, n); v.setUint32(4, n); size[8] = 1;
  return new Blob([b.subarray(0, 33), part('pHYs', size), ...(recipe ? [part('iTXt', bytes(`${RECIPE}\0\0\0\0\0${recipe}`))] : []), b.subarray(33)], { type: 'image/png' });
}
/** The settings kept in a PNG saved from here, or null. */
export async function recipeIn(file) {
  const b = new Uint8Array(await file.arrayBuffer()), v = new DataView(b.buffer), key = `${RECIPE}\0\0\0\0\0`; if (b.length < 45 || v.getUint32(0) !== 0x89504e47) return null;
  for (let i = 8; i + 12 <= b.length;) {
    const n = v.getUint32(i); if (i + 12 + n > b.length) return null;
    if (String.fromCharCode(...b.subarray(i + 4, i + 8)) === 'iTXt') { const t = new TextDecoder().decode(b.subarray(i + 8, i + 8 + n)); if (t.startsWith(key)) try { return JSON.parse(t.slice(key.length)); } catch { return null; } }
    i += 12 + n;
  }
  return null;
}

/** app: what the window needs from the rest of the page. */
export function makeSaver(app) {
  const box = $('save'), stage = $('save-stage'), form = box.querySelector('form'), kind = () => $('save-kind').value, on = id => $(id).checked && !$(id).closest('label').hidden, TICKS = [...$('save-ticks').querySelectorAll('input'), $('save-recipe')].map(e => e.id), ready = ok => { $('save-go').disabled = $('save-keep').disabled = $('save-caption').disabled = !ok; };
  /** The labels a figure keeps, by their text, or null for all of them. */
  let only = null; const keeps = q => !only || only.includes(q.text);
  /** Where things were dragged to in this figure: labels and measurements by what they mark, the scale bar and legend as shares of the section. */
  let shifted = {}, sect = null, tags = { k: 1, list: [] }; const idOf = q => q.of ? `near ${idOf(q.of)}` : Array.isArray(q.a) ? [...q.a, ...q.b].map(v => v.toFixed(1)).join(' ') : q.a ? `${q.a.m.toFixed(1)} to ${q.b.m.toFixed(1)}` : `${q.text} ${q.m.toFixed(1)}`;
  /** Labels for a map or the 3D: the ones this figure keeps, where they were put. */
  const dress = list => list.filter(keeps).map(q => ({ ...q, put: shifted.names?.[idOf(q.key)] }));
  const placed = o => ({ ...o, places: shifted.places, labels: o.labels.map(q => ({ ...q, at: shifted.labels?.[idOf(q)] || q.at })), measures: o.measures.map(q => ({ ...q, by: shifted.measures?.[idOf(q)] || q.by })), near: (o.near || []).map(q => ({ ...q, ...(q.a ? { by: shifted.measures?.[idOf(q)] } : { at: shifted.labels?.[idOf(q)] }) })) });
  let holder = null, map = null, turn = 0, before = '', editing = null, opening = false, styled = '', shown = null;
  /** Puts the view being drawn on the page behind, so that it is set up and up to date. */
  async function turnTo() {
    const v = kind() === 'site' ? 'site' : 'lines'; if (app.view() !== v) { if (v === 'site') stage.replaceChildren('Preparing the 3D view'); await app.go(v); }
    if (v === 'site') { for (let t = 0; !$('busy').hidden && t < 1200; t++) await new Promise(r => setTimeout(r, 50)); if (!app.site()) throw new Error('The 3D view could not be made'); app.fence(); }
  }

  /** Everything measured in points of a 12-point-text page; `k` turns that into pixels. */
  function page() { const [w, h] = ['save-w', 'save-h'].map(id => +$(id).value / 2.54), dpi = +$('save-dpi').value, k = +$('save-text').value / 72 * dpi / 12; return { dpi, k, w: w * dpi / k, h: h * dpi / k, W: Math.round(w * dpi), H: Math.round(h * dpi) }; }

  /** How much closer the map of a figure is than the one on screen. */
  const closer = (w, h) => { const at = app.map().getContainer(); return Math.log2(Math.min(w / at.clientWidth, h / at.clientHeight)); };
  const half = h => Math.round((h - 10) / 2), mapZoom = () => { const p = page(); return closer(p.w, kind() === 'both' ? half(p.h) : p.h); };
  /** The map again, out of sight, at the size and sharpness of the figure. */
  async function drawMap(w, h, k) {
    const from = app.map(), style = from.getStyle(), photo = on('save-photo');
    style.layers = style.layers.filter(l => !['hit', 'spot', 'rule', 'rule2', 'rule3'].includes(l.id));
    for (const l of style.layers) {
      const hide = { photo: !photo, tracks: !on('save-lines'), now: !on('save-now'), part: !on('save-now'), sea: !on('save-sea'), slice: !on('save-slice') }[l.id];
      if (hide) l.layout = { ...l.layout, visibility: 'none' };
      if (!photo && l.id === 'ground') l.paint = { 'background-color': '#fff' };
      if (!photo && l.id === 'tracks') l.paint = { ...l.paint, 'line-color': INK };
    }
    const look = JSON.stringify(style), view = { center: from.getCenter(), bearing: from.getBearing(), pitch: from.getPitch(), zoom: from.getZoom() + closer(w, h) };
    holder ||= document.body.appendChild(Object.assign(document.createElement('div'), { id: 'save-map' })); holder.style.width = `${w}px`; holder.style.height = `${h}px`;
    if (!map) map = new (app.maplibre().Map)({ container: holder, style, ...view, pixelRatio: k, maxZoom: 26, interactive: false, attributionControl: false, fadeDuration: 0, maxCanvasSize: [MOST, MOST], canvasContextAttributes: { preserveDrawingBuffer: true } });
    else { if (map.getPixelRatio() !== k) map.setPixelRatio(k); map.resize(); if (look !== styled) map.setStyle(style); map.jumpTo(view); }
    styled = look;
    await new Promise(done => { const t = setTimeout(done, 15000); map.once('idle', () => { clearTimeout(t); done(); }); map.triggerRepaint(); });
    return stamp(w, h, k);
  }
  /** What the hidden map shows now, with everything drawn over it. */
  function stamp(w, h, k) {
    const photo = on('save-photo'), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k); const g = c.getContext('2d'); g.drawImage(map.getCanvas(), 0, 0, c.width, c.height);
    const px = q => { const p = map.project(q); return [p.x * k, p.y * k]; }; const busy = []; if (on('save-measures')) for (const r of app.spans()) busy.push(ruler(g, k, px(r[0]), px(r[1]), app.ruleText(r)).map(v => v / k));
    tags = { k, list: [] }; if (on('save-names')) tags.list = paintLabels(g, dress(app.labels()).map(q => { const p = map.project(q.at.slice(2)); return { ...q, x: p.x, y: p.y }; }), w, h, k, !photo || !app.hasPhoto(), busy);
    g.strokeStyle = g.fillStyle = INK; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    if (on('save-scale')) {
      const per = map.unproject([0, h / 2]).distanceTo(map.unproject([100, h / 2])) / 100 / k, bar = nice(c.width / 6 * per), long = bar / per, x = 22 * k, y = c.height - 22 * k;
      g.fillStyle = '#fff'; g.fillRect(x - 10 * k, y - 22 * k, long + 20 * k, 32 * k); g.fillStyle = INK; g.lineWidth = 2 * k; g.beginPath(); g.moveTo(x, y); g.lineTo(x + long, y); g.stroke(); g.font = `${12 * k}px system-ui, sans-serif`; g.fillText(metres(bar), x + long / 2, y - 7 * k);
    }
    if (on('save-north')) { g.save(); g.translate(c.width - 32 * k, 32 * k); g.fillStyle = '#fff'; g.beginPath(); g.arc(0, 0, 20 * k, 0, 7); g.fill(); g.rotate(-map.getBearing() * Math.PI / 180); g.fillStyle = INK; g.beginPath(); g.moveTo(0, -15 * k); g.lineTo(6 * k, 0); g.lineTo(-6 * k, 0); g.fill(); g.font = `600 ${12 * k}px system-ui, sans-serif`; g.fillText('N', 0, 12 * k); g.restore(); }
    if (photo && app.hasPhoto()) { g.font = `${8 * k}px system-ui, sans-serif`; g.textAlign = 'right'; g.shadowColor = '#000'; g.shadowBlur = 3 * k; g.fillStyle = '#fff'; g.fillText(CREDIT, c.width - 7 * k, c.height - 7 * k); g.shadowBlur = 0; }
    return c;
  }
  /** The part of the line on screen, with what this figure shows of it. */
  async function cut(k, wide) {
    const { image, options: o } = await app.section(k, wide);
    o.labels = on('save-labels') ? o.labels.filter(keeps) : []; o.active = o.last = null; o.near = o.near.filter(q => on(q.a ? 'save-measures' : 'save-labels') && (q.a || keeps(q))); if (!on('save-measures')) o.measures = []; if (!on('save-bed')) o.seabed = null;
    o.title = on('save-titled') ? $('save-title').value.trim() || o.title : ''; o.show = { ends: on('save-ends'), scale: on('save-scale'), depths: on('save-depths') };
    return { image, o };
  }
  async function drawLine(w, h, k, sharp) {
    const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k); const { image, o } = await cut(k, sharp ? c.width : 0);
    sect = { c, k, image, o, frame: drawSection(c, image, placed(o)) }; return c;
  }
  async function draw({ w, h, k }, sharp) {
    await turnTo(); const what = kind(); if (what === 'map') return drawMap(w, h, k); if (what === 'section') return drawLine(w, h, k, sharp);
    if (what === 'site') { const c = app.site().image({ w, h, k, scale: on('save-scale'), labels: on('save-names') && dress, credit: app.photoIn3D() ? CREDIT : '' }); tags = { k, list: c.names || [] }; return c; }
    const gap = 10, top = half(h), parts = [await drawMap(w, top, k), await drawLine(w, h - gap - top, k, sharp)], c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(parts[0], 0, 0); g.drawImage(parts[1], 0, c.height - parts[1].height);
    letter(g, k, 'a', 0); letter(g, k, 'b', c.height - parts[1].height); return c;
  }
  function letter(g, k, t, y) { if (!on('save-letters')) return; g.font = `600 ${15 * k}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillRect(0, y, 26 * k, 26 * k); g.fillStyle = INK; g.fillText(t, 13 * k, y + 13 * k); }

  // Dragging or scrolling the map in the preview moves the map on the page behind it, so the two stay together.
  // Only the map is drawn again on the way. The whole figure follows once it is still.
  let drag = null, settle = 0, due = false, hold = null;
  /** What is under the pointer on the section of the preview. */
  function thing(e) {
    const c = stage.querySelector('canvas'), what = kind(); if (!c || opening) return null; const r = c.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * c.width, Y = (e.clientY - r.top) / r.height * c.height, edge = what === 'section' ? 0 : what === 'both' && sect ? c.height - sect.c.height : Infinity; if (x < 0 || Y < 0 || x > c.width || Y > c.height) return null;
    if (Y < edge) { const s = tags.k, q = tags.list.findLast(({ box: b }) => x / s > b[0] - 2 && x / s < b[0] + b[2] + 2 && Y / s > b[1] - 2 && Y / s < b[1] + b[3] + 2); return q ? { x: x / s, y: Y / s, t: q, id: idOf(q.key), what: 'names' } : { x, y: Y }; }
    if (!sect) return null; const y = Y - edge, f = sect.frame, within = ({ box: b }) => x > b[0] && x < b[0] + b[2] && y > b[1] && y < b[1] + b[3];
    const q = sect.frame.names.findLast(within), p = !q && sect.frame.plates.find(within); return q ? { x, y, q, id: idOf(q.key), what: q.key.a ? 'measures' : 'labels' } : p ? { x, y, p, id: p.id, what: 'places' } : x > f.l && x < f.l + f.w && y > f.t && y < f.t + f.h ? { x, y, line: true } : { x, y };
  }
  const put = (what, id, v) => { const all = { ...shifted[what] }; if (v) all[id] = v; else delete all[id]; shifted = { ...shifted, [what]: all }; if (!Object.keys(all).length) delete shifted[what]; };
  /** Draws the section of the preview again with things where they are now. */
  function again() {
    const c = stage.querySelector('canvas'); if (!c) return; sect.frame = drawSection(sect.c, sect.image, placed(sect.o)); if (c !== sect.c) { const y = c.height - sect.c.height; c.getContext('2d').drawImage(sect.c, 0, y); letter(c.getContext('2d'), sect.k, 'b', y); }
  }
  /** The map of the preview again, from the hidden one. */
  function mapAgain() { if (!shown || !map) return; const g = shown.c.getContext('2d'); g.drawImage(stamp(shown.w, shown.h, shown.k), 0, 0); if (kind() === 'both') letter(g, shown.k, 'a', 0); }
  /** The section again after it was moved or zoomed. */
  const recut = app.latest(async () => { if (!sect || !box.open) return; Object.assign(sect, await cut(sect.k, 0)); again(); });
  function carryOn(e) {
    if (hold.what === 'names') {
      const c = stage.querySelector('canvas'), r = c.getBoundingClientRect(), s = c.width / r.width / tags.k, dx = (e.clientX - r.left) * s - hold.x, dy = (e.clientY - r.top) * s - hold.y, b = hold.t.box; if (!hold.on && Math.hypot(dx, dy) < 3) return; hold.on = true;
      put('names', hold.id, [b[0] + b[2] / 2 + dx - hold.t.x, b[1] + b[3] / 2 + dy - hold.t.y]); if (kind() === 'site') show(); else mapAgain(); return;
    }
    if (hold.line) { const c = stage.querySelector('canvas'), r = c.getBoundingClientRect(), s = c.width / r.width, f = sect.frame, v = hold.crop; if (v) { app.shift(v, -(e.clientX - hold.at[0]) * s / f.w * (v.b - v.a), -(e.clientY - hold.at[1]) * s / f.h * (v.to - v.from)); recut(); } return; }
    const t = thing(e); if (!t || t.what === 'names') return; const { frame: f } = sect, dx = t.x - hold.x, dy = t.y - hold.y; if (!hold.on && Math.hypot(dx, dy) < 4 * devicePixelRatio) return; hold.on = true;
    if (hold.what === 'places') put('places', hold.id, [(hold.p.box[0] + dx - f.l) / f.w, (hold.p.box[1] + dy - f.t) / f.h]);
    else if (hold.what === 'labels') put('labels', hold.id, { m: f.m(hold.q.cx + dx), d: f.d(hold.q.cy + dy) });
    else { const { a, b, by } = hold.q.key, tall = Math.abs(f.y(a.d) - f.y(b.d)) > Math.abs(f.x(a.m) - f.x(b.m)); put('measures', hold.id, tall ? { m: (by?.m || 0) + f.m(dx) - f.m(0), d: 0 } : { m: 0, d: (by?.d || 0) + f.d(dy) - f.d(0) }); }
    again();
  }
  stage.ondblclick = e => { const t = thing(e); if (!t?.what) return; put(t.what, t.id, null); if (t.what !== 'names') again(); else if (kind() === 'site') show(); else mapAgain(); };
  const spot = e => { if (!shown || !map || opening) return null; const r = shown.c.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * shown.w, y = (e.clientY - r.top) / r.height * shown.full; return x >= 0 && y >= 0 && x <= shown.w && y <= shown.h ? [x, y] : null; };
  function moved() {
    turn++; const from = app.map(); from.jumpTo({ center: map.getCenter(), zoom: map.getZoom() - closer(shown.w, shown.h) });
    if (!due) { due = true; map.once('render', () => { due = false; mapAgain(); }); } map.triggerRepaint();
    clearTimeout(settle); settle = setTimeout(() => { if (!drag) show(); }, 250);
  }
  stage.onpointerdown = e => {
    if (e.button || opening) return; const t = thing(e); if (t?.what || t?.line) { hold = t; hold.at = [e.clientX, e.clientY]; hold.crop = t.line && app.cropNow(); stage.setPointerCapture(e.pointerId); e.preventDefault(); return; }
    if (kind() === 'site' && e.target.tagName === 'CANVAS') { hold = { site: true, x: e.clientX, y: e.clientY }; stage.setPointerCapture(e.pointerId); e.preventDefault(); return; }
    const p = spot(e); if (!p) return; drag = p; stage.setPointerCapture(e.pointerId); e.preventDefault();
  };
  stage.onpointermove = e => {
    if (hold?.site) { const s = stage.clientHeight; app.site().turn((e.clientX - hold.x) / s * 3, (e.clientY - hold.y) / s * 3); hold.x = e.clientX; hold.y = e.clientY; show(); return; }
    if (hold) return carryOn(e);
    const c = stage.querySelector('canvas'); if (!drag) { c?.classList.toggle('move', !!spot(e) || !!thing(e)?.what || (!!thing(e)?.line && !!app.cropNow()) || (kind() === 'site' && !opening)); return; } if (!shown) return;
    const r = shown.c.getBoundingClientRect(), p = [(e.clientX - r.left) / r.width * shown.w, (e.clientY - r.top) / r.height * shown.full]; map.jumpTo({ center: map.unproject([shown.w / 2 - p[0] + drag[0], shown.h / 2 - p[1] + drag[1]]) }); drag = p; moved();
  };
  stage.onpointerup = stage.onpointercancel = () => { hold = null; if (!drag) return; drag = null; moved(); };
  stage.addEventListener('wheel', e => {
    if (kind() === 'site' && !opening && e.target.tagName === 'CANVAS') { e.preventDefault(); app.site().turn(0, 0, Math.exp(Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 20 : 1))) * (e.ctrlKey ? 0.01 : 0.003))); show(); return; }
    const t = thing(e); if (t && sect && !opening && (t.line || (t.what && t.what !== 'names'))) { e.preventDefault(); app.zoomAt({ m: sect.frame.m(t.x), d: sect.frame.d(t.y) }, Math.exp(Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 20 : 1))) * (e.ctrlKey ? 0.01 : 0.003))); recut(); return; }
    const p = spot(e); if (!p) return; e.preventDefault(); const by = Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 20 : 1))) * (e.ctrlKey ? 0.02 : 0.005), off = closer(shown.w, shown.h), at = map.unproject(p);
    map.jumpTo({ zoom: Math.max(1 + off, Math.min(Math.min(24 + off, 26), map.getZoom() - by)) }); const q = map.project(at); map.jumpTo({ center: map.unproject([shown.w / 2 + q.x - p[0], shown.h / 2 + q.y - p[1]]) }); moved();
  }, { passive: false });

  const show = app.latest(async () => {
    if (!box.open || opening) return; const mine = ++turn, p = page(), big = Math.max(p.W, p.H) > MOST, ok = form.checkValidity() && !big;
    $('save-px').textContent = big ? `${p.W} × ${p.H} px is too large. Lower the size or resolution to stay under ${MOST} px.` : `${p.W} × ${p.H} px`; $('save-px').classList.toggle('warn', big); ready(ok); if (!ok) return;
    try {
      const room = Math.min((stage.clientWidth - 6) / p.w, (stage.clientHeight - 6) / p.h), k = Math.min(p.k, room * devicePixelRatio), c = await draw({ ...p, k });
      if (mine !== turn || !box.open) return; c.style.width = `${p.w * room}px`; c.style.height = `${p.h * room}px`; stage.replaceChildren(c); shown = map && (kind() === 'map' || kind() === 'both') ? { c, k, w: p.w, h: kind() === 'both' ? half(p.h) : p.h, full: p.h } : null; fit();
    } catch (x) { console.error(x); if (mine === turn && box.open) { stage.replaceChildren(); $('save-px').textContent = x.message; $('save-px').classList.add('warn'); } }
  });
  /** Which line the figure shows. A title typed in can have it added. */
  function tellLine() {
    const l = kind() === 'site' && !app.lineIn3D() ? null : app.lineName(), t = $('save-title').value.trim(); $('save-line').hidden = !l; if (!l) return;
    const b = $('save-line').querySelector('b'); b.textContent = l.text; b.title = l.file; $('save-addline').hidden = kind() === 'map' || kind() === 'site' || !t || t.includes(l.text);
  }
  $('save-addline').onclick = () => { $('save-title').value = `${$('save-title').value.trim()}, ${app.lineName().text}`; tellLine(); show(); };
  /** A tick for each label that could be in this figure. */
  function pickLabels(what) {
    const near = what === 'map' || what === 'site' ? [] : app.lineLabels(), far = what === 'section' ? [] : app.labels(), names = [...new Set([...(on('save-labels') ? near : []), ...(on('save-names') ? far : [])].map(q => q.text))].sort((a, b) => a.localeCompare(b)), e = $('save-pick'); e.hidden = !names.length;
    e.querySelector('summary').textContent = only ? `Choose labels, ${names.filter(n => only.includes(n)).length} of ${names.length}` : 'Choose labels';
    e.querySelector('div').replaceChildren(...names.map(n => { const l = document.createElement('label'), i = document.createElement('input'); i.type = 'checkbox'; i.checked = !only || only.includes(n); i.onchange = () => { only = i.checked ? [...(only || names), n] : (only || names).filter(q => q !== n); if (names.every(q => only.includes(q))) only = null; }; l.append(i, n); return l; }));
  }
  /** Shows only the settings that apply to this kind of figure. */
  function fit() {
    const what = kind(), has = { section: what !== 'map' && what !== 'site', map: what === 'map' || what === 'both', both: what === 'both', site: what === 'site' }, there = { 'save-names': app.labels().length, 'save-sea': app.map()?.getLayer('sea'), 'save-slice': app.map()?.getLayer('slice'), 'save-photo': app.hasPhoto(), 'save-bed': app.hasSea() };
    for (const e of box.querySelectorAll('[data-for]')) { const id = e.querySelector('input')?.id; e.hidden = !e.dataset.for.split(' ').some(k => has[k]) || (id in there && !there[id]); }
    $('save-name').placeholder = app.called(what); tellLine(); pickLabels(what);
    $('save-names').nextElementSibling.textContent = what === 'site' ? 'Labels' : 'Map labels';
    const touch = matchMedia('(pointer:coarse)').matches; $('save-hint').textContent = `${what === 'site' ? 'Drag to turn the view' : 'Drag the picture to move it'}, and ${touch ? 'pinch' : 'scroll'} to zoom. Drag a label${what === 'section' || what === 'both' ? ', measurement, legend or scale bar' : ''} to move it in this figure only, and double-${touch ? 'tap' : 'click'} to put it back.`;
  }
  /** Labels start as they are on the view being saved. */
  const size = () => { [$('save-w').value, $('save-h').value] = SIZES[kind()]; $('save-names').checked = $(kind() === 'site' ? 's-labels' : 'm-labels').checked; };
  /** Says which saved figure is being changed, if any. */
  function list() {
    $('save-head').textContent = editing ? 'Edit figure' : 'New figure'; $('save-which').hidden = !editing; app.listed();
  }
  function fresh() { editing = null; only = null; shifted = {}; $('save-name').value = $('save-title').value = ''; list(); }
  /** A name typed in, if it is not the usual one. */
  const ownName = () => { const n = $('save-name').value.trim(); return n === app.called(kind()) ? '' : n; };
  /** Everything needed to make this figure again. */
  function note() {
    const f = app.figures(), first = $('save-name').value.trim() || app.called(kind()); let name = first; for (let i = 2; f.some(q => q !== editing && q.name === name); i++) name = `${first} ${i}`;
    return { name, kind: kind(), w: +$('save-w').value, h: +$('save-h').value, dpi: +$('save-dpi').value, text: +$('save-text').value, title: $('save-title').value.trim(), ticks: Object.fromEntries(TICKS.map(t => [t, $(t).checked])), ...(only && { only }), ...(Object.keys(shifted).length && { moved: shifted }), ...app.look(kind(), mapZoom) };
  }
  /** Puts the page back as it was for a saved figure, ready to change. */
  async function edit(f) {
    opening = true; turn++; shown = null; ready(false); stage.replaceChildren('Opening the figure');
    try {
      editing = f; only = f.only || null; shifted = f.moved || {}; $('save-kind').value = f.kind; SIZES[f.kind] = [f.w, f.h];
      for (const [k, v] of [['w', f.w], ['h', f.h], ['dpi', f.dpi], ['text', f.text], ['title', f.title], ['name', f.name]]) $(`save-${k}`).value = v;
      for (const t of TICKS) if (t in f.ticks) $(t).checked = f.ticks[t];
      list(); fit(); before = f.kind === 'site' ? 'site' : 'lines'; await show(); await app.see(f, mapZoom); opening = false; list(); fit(); show();
    } catch (x) { console.error(x); opening = false; fresh(); stage.replaceChildren(); $('save-px').textContent = x.message; $('save-px').classList.add('warn'); }
  }
  $('save-copy').onclick = () => { editing = null; $('save-name').value = ''; list(); };
  $('save-kind').onchange = () => { size(); fit(); };
  const naming = e => e.target.id === 'save-name';
  form.oninput = e => { if (naming(e)) return; if (e.target.id === 'save-title') tellLine(); if (e.target.id === 'save-w' || e.target.id === 'save-h') SIZES[kind()] = [+$('save-w').value, +$('save-h').value]; show(); };
  form.onchange = e => { if (!naming(e)) show(); };
  const fail = x => { console.error(x); $('save-px').textContent = x.message; $('save-px').classList.add('warn'); };
  /** Keeps the figure in the list. */
  form.onsubmit = e => {
    e.preventDefault(); if ($('save-keep').disabled) return;
    try { const f = app.figures(), q = note(); if (editing) { if (editing.id) q.id = editing.id; f[f.indexOf(editing)] = q; } else f.push(q); fresh(); close(); app.say(app.kept); } catch (x) { fail(x); }
  };
  /** Words for under the figure: what it shows and how it was made. */
  $('save-caption').onclick = async () => {
    const t = app.caption(kind(), { tall: kind() === 'section' || kind() === 'both' ? sect?.frame.tall : 0, photo: on('save-photo'), slice: on('save-slice'), bed: on('save-bed') }), b = $('save-caption');
    try { await navigator.clipboard.writeText(t); b.textContent = 'Copied'; } catch { prompt('Copy this caption', t); } setTimeout(() => { b.textContent = 'Copy caption'; }, 1500);
  };
  /** Downloads the picture. The window stays open. */
  $('save-go').onclick = async () => {
    if (!form.reportValidity()) return; const p = page(), go = $('save-go'); ready(false); go.textContent = 'Exporting';
    try {
      const c = await draw(p, true), b = await new Promise(r => c.toBlob(r, 'image/png')); if (!b) throw new Error('That picture is too large for this browser. Lower the size or resolution.');
      app.download(URL.createObjectURL(await finish(b, p.dpi, $('save-recipe').checked && app.recipe(note()))), app.name(kind(), ownName())); app.say('Figure exported');
    } catch (x) { fail(x); } finally { ready(true); go.textContent = 'Export PNG'; }
  };
  /** Runs straight away, since the browser can be slow to say the window has closed. Escape comes only by that way. */
  function tidy() { if (!before) return; const v = before; before = ''; turn++; map?.remove(); holder?.remove(); map = holder = shown = drag = null; styled = ''; clearTimeout(settle); stage.replaceChildren(); if (app.view() !== v) app.go(v); }
  function close() { box.close(); tidy(); }
  box.onclose = () => { if (!box.open) tidy(); };
  $('save-close').onclick = close; box.addEventListener('keydown', e => e.stopPropagation());
  new ResizeObserver(() => show()).observe(stage);
  return saved => {
    const in3D = app.view() === 'site'; for (const o of $('save-kind').options) o.disabled = o.value === 'site' ? !app.has3D() : !app.map(); before = app.view();
    $('save-title').placeholder = app.title(); if (saved) { if (!box.open) box.showModal(); edit(saved); return; }
    // A figure that was opened stays the one being edited while its line and view are still up.
    if (saved === null || !editing || !app.figures().includes(editing) || (editing.kind === 'site') !== in3D || (editing.line && editing.line !== app.line())) { fresh(); if (in3D || kind() === 'site') $('save-kind').value = in3D ? 'site' : 'section'; size(); }
    list(); fit(); box.showModal(); show();
  };
}
