// The Save figure window: a map, a section, both or the 3D view, at a set size and resolution, with a live preview.
import * as maplibregl from './vendor/maplibre/maplibre-gl.mjs';
import { drawSection, ruler, nice, metres } from './figure.js';
import { CREDIT } from './photo.js';

const $ = id => document.getElementById(id), INK = '#17202a', MOST = 8192;
/** Opening sizes, cm. Changes are kept for each kind until the page closes. */
const SIZES = { section: [17, 8], map: [17, 12], both: [17, 19], site: [17, 11] };

/** Adds the resolution to a PNG, so Word and others place it at its real size. */
async function withResolution(blob, dpi) {
  const b = new Uint8Array(await blob.arrayBuffer()), c = new Uint8Array(21), v = new DataView(c.buffer), n = Math.round(dpi / 0.0254);
  v.setUint32(0, 9); c.set([112, 72, 89, 115], 4); v.setUint32(8, n); v.setUint32(12, n); c[16] = 1;
  let r = -1; for (const x of c.subarray(4, 17)) { r ^= x; for (let i = 0; i < 8; i++) r = r >>> 1 ^ (r & 1 ? 0xedb88320 : 0); } v.setUint32(17, ~r >>> 0);
  return new Blob([b.subarray(0, 33), c, b.subarray(33)], { type: 'image/png' });
}

/** app: what the window needs from the rest of the page. */
export function makeSaver(app) {
  const box = $('save'), stage = $('save-stage'), form = box.querySelector('form'), kind = () => $('save-kind').value, on = id => $(id).checked && !$(id).closest('label').hidden;
  let holder = null, map = null, turn = 0, before = '';
  /** Puts the view being drawn on the page behind, so that it is set up and up to date. */
  async function turnTo() {
    const v = kind() === 'site' ? 'site' : 'lines'; if (app.view() !== v) { if (v === 'site') stage.replaceChildren('Preparing the 3D view'); await app.go(v); }
    if (v === 'site') { for (let t = 0; !$('busy').hidden && t < 1200; t++) await new Promise(r => setTimeout(r, 50)); if (!app.site()) throw new Error('The 3D view could not be made'); app.fence(); }
  }

  /** Everything measured in points of a 12-point-text page; `k` turns that into pixels. */
  function page() { const [w, h] = ['save-w', 'save-h'].map(id => +$(id).value / 2.54), dpi = +$('save-dpi').value, k = +$('save-text').value / 72 * dpi / 12; return { dpi, k, w: w * dpi / k, h: h * dpi / k, W: Math.round(w * dpi), H: Math.round(h * dpi) }; }

  /** The map again, out of sight, at the size and sharpness of the figure. */
  async function drawMap(w, h, k) {
    const from = app.map(), at = from.getContainer(), style = from.getStyle(), photo = on('save-photo');
    style.layers = style.layers.filter(l => !['hit', 'spot', 'rule', 'rule2'].includes(l.id));
    for (const l of style.layers) {
      const hide = { photo: !photo, tracks: !on('save-lines'), now: !on('save-now'), part: !on('save-now'), sea: !on('save-sea'), slice: !on('save-slice') }[l.id];
      if (hide) l.layout = { ...l.layout, visibility: 'none' };
      if (!photo && l.id === 'ground') l.paint = { 'background-color': '#fff' };
      if (!photo && l.id === 'tracks') l.paint = { ...l.paint, 'line-color': INK };
    }
    const view = { center: from.getCenter(), bearing: from.getBearing(), pitch: from.getPitch(), zoom: from.getZoom() + Math.log2(Math.min(w / at.clientWidth, h / at.clientHeight)) };
    holder ||= document.body.appendChild(Object.assign(document.createElement('div'), { id: 'save-map' })); holder.style.width = `${w}px`; holder.style.height = `${h}px`;
    if (!map) map = new maplibregl.Map({ container: holder, style, ...view, pixelRatio: k, maxZoom: 26, interactive: false, attributionControl: false, fadeDuration: 0, maxCanvasSize: [MOST, MOST], canvasContextAttributes: { preserveDrawingBuffer: true } });
    else { map.setPixelRatio(k); map.setStyle(style); map.jumpTo(view); }
    await new Promise(done => { const t = setTimeout(done, 15000); map.once('idle', () => { clearTimeout(t); done(); }); map.triggerRepaint(); });
    const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k); const g = c.getContext('2d'); g.drawImage(map.getCanvas(), 0, 0, c.width, c.height);
    const px = q => { const p = map.project(q); return [p.x * k, p.y * k]; }; if (on('save-measures')) for (const r of app.spans()) ruler(g, k, px(r[0]), px(r[1]), app.ruleText(r));
    g.strokeStyle = g.fillStyle = INK; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    if (on('save-scale')) {
      const per = map.unproject([0, h / 2]).distanceTo(map.unproject([100, h / 2])) / 100 / k, bar = nice(c.width / 6 * per), long = bar / per, x = 22 * k, y = c.height - 22 * k;
      g.fillStyle = '#fff'; g.fillRect(x - 10 * k, y - 22 * k, long + 20 * k, 32 * k); g.fillStyle = INK; g.lineWidth = 2 * k; g.beginPath(); g.moveTo(x, y); g.lineTo(x + long, y); g.stroke(); g.font = `${12 * k}px system-ui, sans-serif`; g.fillText(metres(bar), x + long / 2, y - 7 * k);
    }
    if (on('save-north')) { g.save(); g.translate(c.width - 32 * k, 32 * k); g.fillStyle = '#fff'; g.beginPath(); g.arc(0, 0, 20 * k, 0, 7); g.fill(); g.rotate(-map.getBearing() * Math.PI / 180); g.fillStyle = INK; g.beginPath(); g.moveTo(0, -15 * k); g.lineTo(6 * k, 0); g.lineTo(-6 * k, 0); g.fill(); g.font = `600 ${12 * k}px system-ui, sans-serif`; g.fillText('N', 0, 12 * k); g.restore(); }
    if (photo && app.hasPhoto()) { g.font = `${8 * k}px system-ui, sans-serif`; g.textAlign = 'right'; g.shadowColor = '#000'; g.shadowBlur = 3 * k; g.fillStyle = '#fff'; g.fillText(CREDIT, c.width - 7 * k, c.height - 7 * k); g.shadowBlur = 0; }
    return c;
  }
  async function drawLine(w, h, k, sharp) {
    const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k); const { image, options: o } = await app.section(k, sharp ? c.width : 0);
    if (!on('save-labels')) o.labels = []; if (!on('save-measures')) o.measures = []; if (!on('save-bed')) o.seabed = null;
    o.title = on('save-titled') ? $('save-title').value.trim() || o.title : ''; o.show = { ends: on('save-ends'), scale: on('save-scale'), depths: on('save-depths') };
    drawSection(c, image, o); return c;
  }
  async function draw({ w, h, k }, sharp) {
    await turnTo(); const what = kind(); if (what === 'map') return drawMap(w, h, k); if (what === 'section') return drawLine(w, h, k, sharp);
    if (what === 'site') return app.site().image({ w, h, k, scale: on('save-scale'), credit: app.photoIn3D() ? CREDIT : '' });
    const gap = 10, top = Math.round((h - gap) / 2), parts = [await drawMap(w, top, k), await drawLine(w, h - gap - top, k, sharp)], c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(parts[0], 0, 0); g.drawImage(parts[1], 0, c.height - parts[1].height);
    if (on('save-letters')) { g.font = `600 ${15 * k}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; for (const [t, y] of [['a', 0], ['b', c.height - parts[1].height]]) { g.fillStyle = '#fff'; g.fillRect(0, y, 26 * k, 26 * k); g.fillStyle = INK; g.fillText(t, 13 * k, y + 13 * k); } }
    return c;
  }

  const show = app.latest(async () => {
    if (!box.open) return; const mine = ++turn, p = page(), big = Math.max(p.W, p.H) > MOST, ok = form.checkValidity() && !big;
    $('save-px').textContent = big ? `${p.W} × ${p.H} px is too large. Lower the size or resolution to stay under ${MOST} px.` : `${p.W} × ${p.H} px`; $('save-px').classList.toggle('warn', big); $('save-go').disabled = !ok; if (!ok) return;
    try {
      const room = Math.min((stage.clientWidth - 6) / p.w, (stage.clientHeight - 6) / p.h), c = await draw({ ...p, k: Math.min(p.k, room * devicePixelRatio) });
      if (mine !== turn || !box.open) return; c.style.width = `${p.w * room}px`; c.style.height = `${p.h * room}px`; stage.replaceChildren(c); fit();
    } catch (x) { console.error(x); if (mine === turn && box.open) { stage.replaceChildren(); $('save-px').textContent = x.message; $('save-px').classList.add('warn'); } }
  });
  /** Shows only the settings that apply to this kind of figure. */
  function fit() {
    const what = kind(), has = { section: what !== 'map' && what !== 'site', map: what === 'map' || what === 'both', both: what === 'both' }, there = { 'save-sea': app.map()?.getLayer('sea'), 'save-slice': app.map()?.getLayer('slice'), 'save-photo': app.hasPhoto(), 'save-bed': app.hasSea() };
    for (const e of box.querySelectorAll('[data-for]')) { const id = e.querySelector('input')?.id; e.hidden = !e.dataset.for.split(' ').some(k => has[k]) || (id in there && !there[id]); }
    $('save-hint').textContent = what === 'site' ? 'Shows the view you have now in 3D.' : 'Shows the part of the map and section you have on screen.';
  }
  const size = () => { [$('save-w').value, $('save-h').value] = SIZES[kind()]; };
  $('save-kind').onchange = () => { size(); fit(); };
  form.oninput = e => { if (e.target.id === 'save-w' || e.target.id === 'save-h') SIZES[kind()] = [+$('save-w').value, +$('save-h').value]; show(); };
  form.onchange = () => show();
  form.onsubmit = async e => {
    e.preventDefault(); const p = page(), go = $('save-go'); go.disabled = true; go.textContent = 'Saving';
    try { const c = await draw(p, true), b = await new Promise(r => c.toBlob(r, 'image/png')); if (!b) throw new Error('That picture is too large for this browser. Lower the size or resolution.'); app.download(URL.createObjectURL(await withResolution(b, p.dpi)), app.name(kind())); close(); app.say('Figure saved'); }
    catch (x) { console.error(x); $('save-px').textContent = x.message; $('save-px').classList.add('warn'); } finally { go.disabled = false; go.textContent = 'Save PNG'; }
  };
  function close() { box.close(); }
  box.onclose = () => { turn++; map?.remove(); holder?.remove(); map = holder = null; stage.replaceChildren(); if (app.view() !== before) app.go(before); };
  $('save-close').onclick = close; box.addEventListener('keydown', e => e.stopPropagation());
  new ResizeObserver(() => show()).observe(stage);
  return () => {
    const in3D = app.view() === 'site'; for (const o of $('save-kind').options) o.disabled = o.value === 'site' ? !app.has3D() : !app.map(); before = app.view();
    if (in3D || kind() === 'site') $('save-kind').value = in3D ? 'site' : 'section'; $('save-title').placeholder = app.title(); size(); fit(); box.showModal(); show();
  };
}
