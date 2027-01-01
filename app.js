import { drawSection, measured, reference, relief, heights, strength, metres } from './figure.js';
import { palettes, colour, onBlack } from './palettes.js';
import { sections, trim, utm } from './cuts.js';
import { methods, caption } from './methods.js';
import { makeSaver } from './save.js';
import { recipeIn } from './png.js';
import { makeLabels, press, soon as atFrame } from './labels.js';
import { phone, pinch, makePhone } from './phone.js';
import { TILES, CLOSEST, CREDIT, photoOver } from './photo.js';

const $ = id => document.getElementById(id), val = id => +$(id).value, all = q => [...document.querySelectorAll(q)];

// ---- engine -------------------------------------------------------------
// The map and 3D code are large, so they arrive after the page does.
let maplibregl = null, makeSite = null;
const once = f => { let p = null; return () => p ||= f().catch(e => { p = null; throw e; }); };
const mapCode = once(async () => { maplibregl = await import('./vendor/maplibre/maplibre-gl.mjs'); if (window.__TAURI__) maplibregl.setWorkerUrl(new URL('vendor/maplibre/maplibre-gl-worker.mjs', import.meta.url).href); }), siteCode = once(async () => { ({ makeSite } = await import('./site3d.js')); });
/** A small file from the server, downloaded once. */
const files = new Map(), small = (url, as = 'json') => files.get(url)?.() ?? (files.set(url, once(async () => { const r = await fetch(url); if (!r.ok) throw new Error('Could not download the example'); return r[as](); })), files.get(url)());
// One worker owns the volume. A few more prepare sections ahead of time.
function engine() {
  let w = null, n = 0, settings = null; const waiting = new Map(), send = (what, args, give = []) => new Promise((yes, no) => { waiting.set(++n, { yes, no }); w.postMessage({ n, what, args }, give); });
  // It starts when first needed. Import settings from before then are passed on.
  return (what, args, give) => {
    if (!w && what === 'tune') { settings = args; return Promise.resolve(); }
    if (!w) {
      w = new Worker(`worker.js${new URL(import.meta.url).search}`); w.onerror = e => say(`The reader stopped: ${e.message}`, true);
      w.onmessage = ({ data: d }) => { const p = waiting.get(d.n); waiting.delete(d.n); d.error ? p.no(new Error(d.error)) : p.yes(d.r); }; if (settings) send('tune', settings);
    }
    return send(what, args, give);
  };
}
const ask = engine(), pool = Array.from({ length: Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 2)) }, () => ({ ask: engine(), busy: false }));
function say(t, bad) { $('status').textContent = t; $('status').classList.toggle('bad', !!bad); }
/** The spinner over the 3D view. */
function busy(t) { $('busy').hidden = !t; if (t) $('busy').lastElementChild.textContent = t; }
const attempt = f => async (...a) => { try { return await f(...a); } catch (e) { console.error(e); say(e.message, true); } };
/** Runs f now, and once more at the end if it was asked again meanwhile. */
function latest(f) {
  let running = null, again = false;
  return () => { if (running) again = true; else running = (async () => { try { do { again = false; await f(); } while (again); } catch (e) { console.error(e); say(e.message, true); } finally { running = null; } })(); return running; };
}
/** At most once per screen refresh. */
function frameOnce(f) { let due = false; return () => { if (due) return; due = true; atFrame(() => { due = false; f(); }); }; }
function download(url, name) { if (desk?.export) return desk.export(url, name); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); if (url.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(url), 5000); }
const slug = s => s.replace(/[^\w\-]+/g, '_');

// ---- state --------------------------------------------------------------
let desk = null, loads = 0; // where work is kept, in the desktop app, and how many lots of files are being opened
const WORK = window.__TAURI__ ? 'project' : 'workspace';
const lines = [];
let now = null, frame = null, home = null, tool = '', draft = null;
let map = null, fit = null, crossMap = null, spans = [], tapes = [];
let sea = false, seaMap = null, lift = 0, seaWay = null; // how positive numbers in the multibeam are read, and whether the bed bears that out
let volume = null, site = null, wantBuild = false, stock = null, example = '', saved = null, listed = null;
/** The stamp on the page's files. `git log -S<version> -- index.html` finds the commit it came from. */
const VERSION = new URL(import.meta.url).searchParams.get('v') || 'unstamped', today = () => { const t = new Date(); return [t.getFullYear(), t.getMonth() + 1, t.getDate()].map(v => String(v).padStart(2, '0')).join('-'); };
const siteName = () => $('site').value.trim() || 'Site';
/** Import settings. 0 leaves it to the file. */
const START = { sound: 0, low: 5, high: 15, pick: 40, unit: 0, cell: 0, ahead: 0, right: 0, level: 0 }, LIMITS = { level: [0, 1], ahead: [-20, 20], right: [-20, 20], sound: [1300, 1700], low: [1, 30], high: [2, 35], pick: [5, 95], unit: [0.01, 1], cell: [0.05, 5] };
let tuned = { ...START };
/** What files open with. An example brings its own distance from the antenna to the transducer, and how much deeper each line lies. */
const base = () => ({ ...START, ...(stock?.offset && { ahead: stock.offset[0], right: stock.offset[1] }), ...(stock?.matched && { level: 1 }) });
/** The import settings of a workspace or figure. One that does not mention line depths was made before they could be matched. */
const importOf = t => ({ ...base(), level: 0, ...t });
async function tune(t) {
  tuned = { ...START }; for (const [k, [a, b]] of Object.entries(LIMITS)) { const v = +t?.[k]; if (v >= a && v <= b) tuned[k] = v; } if (tuned.high <= tuned.low) { tuned.low = START.low; tuned.high = START.high; }
  showTuned(); await Promise.all([ask, ...pool.map(w => w.ask)].map(a => a('tune', { sound: tuned.sound, ahead: tuned.ahead, right: tuned.right })));
}
function showTuned() { for (const e of all('[data-tune]')) { const v = tuned[e.dataset.tune]; if (e !== document.activeElement || e.tagName === 'SELECT') e.value = e.tagName === 'SELECT' ? v : v || ''; } }
// These need the low channel. The high one lies outside the band, and has too few samples in a cycle for the others.
const LOW = ['f-band', 'f-rise'], low = id => $(id).checked && !val('hf');
const filters = () => [low('f-band') ? tuned.low : 0, low('f-band') ? tuned.high : 0, $('f-ring').checked ? 401 : 0, $('f-spike').checked ? 4 : 0, val('f-stack'), val('f-noise'), val('f-gain'), val('f-agc'), val('f-median'), low('f-rise') ? 1 : 0, val('f-cut') / 100, val('f-water'), val('f-swell'), val('f-multi') / 100];
const filterKey = () => JSON.stringify([filters(), val('hf'), tuned.sound, tuned.unit, tuned.cell]);
const view = () => document.body.dataset.view;

function show(v) {
  document.body.dataset.view = v;
  for (const b of all('nav button')) b.setAttribute('aria-pressed', b.dataset.go === v);
  if (v === 'lines') { map?.resize(); paint(); if (lines.length) pump(); } tellHow();
}
const go = attempt(async v => { if (v === 'site') { show('site'); await ensureVolume(); showFence(); overhead(); } else show(lines.length ? 'lines' : 'start'); });
for (const b of all('nav button')) b.onclick = () => go(b.dataset.go);

// Drag the edges between the list, map and section. The sizes are remembered.
for (const [id, name, across] of [['grip-side', '--side', true], ['grip-map', '--map', false]]) {
  const g = $(id), box = $('lines'), keep = v => { try { v ? localStorage.setItem(name, v) : localStorage.removeItem(name); } catch { /* storage is off */ } }; let on = false;
  try { const v = localStorage.getItem(name); if (v) box.style.setProperty(name, v); } catch { /* storage is off */ }
  g.onpointerdown = e => { on = true; g.classList.add('on'); g.setPointerCapture(e.pointerId); e.preventDefault(); };
  g.onpointermove = e => { if (!on) return; const r = box.getBoundingClientRect(); box.style.setProperty(name, across ? `${Math.round(Math.max(130, Math.min(r.width * 0.5, e.clientX - r.left)))}px` : `${Math.max(10, Math.min(80, (e.clientY - r.top) / r.height * 100)).toFixed(1)}%`); };
  g.onpointerup = g.onpointercancel = () => { if (!on) return; on = false; g.classList.remove('on'); keep(box.style.getPropertyValue(name)); };
  g.ondblclick = () => { box.style.removeProperty(name); keep(''); };
}

// ---- files --------------------------------------------------------------
const addFiles = async list => { loads++; try { $('need').close(); say(''); await takeFiles(list); askFor(); } finally { loads--; } };
const takeFiles = attempt(async list => {
  const all = [...list], extra = []; list = [];
  // Workspaces, labels and figures made here go on after the survey files.
  for (const f of all) {
    if (/\.png$/i.test(f.name)) { const w = await recipeIn(f); if (!w) throw new Error(`${f.name} has no figure settings in it`); extra.push({ recipe: w }); }
    else if (/\.((geo)?json|sbproj)$/i.test(f.name)) { const t = await f.text(); let w = null; try { w = JSON.parse(t); } catch { /* reported by readWorkspace */ } if (Array.isArray(w?.features)) extra.push({ rows: labelsInPoints(w) }); else readWorkspace(t); }
    else if (/\.(csv|txt)$/i.test(f.name) && labelsInTable(await f.slice(0, 2000).text())) extra.push({ rows: labelsInTable(await f.text()) });
    else list.push(f);
  }
  waiting.push(...extra);
  if (!list.length) {
    const name = saved?.example || extra.find(q => q.recipe)?.recipe.example, x = !lines.length && name && (await listed).find(q => q.name === name);
    if (x) await [...$('examples').children].find(b => b.textContent === x.name).onclick(); else if (lines.length) await settle(); return;
  }
  const whole = new Set(list.filter(f => /\.raw$/i.test(f.name)).map(f => stem(f.name))); // a packed copy beside its .raw is the same line
  const ignored = [], raw = list.filter(f => /\.raw$/i.test(f.name) || /\.sbpk$/i.test(f.name) && !whole.has(stem(f.name))).sort((a, b) => a.name.localeCompare(b.name)), text = list.filter(f => /\.(txt|xyz|asc|csv|pts)$/i.test(f.name));
  const other = list.filter(f => /\.sbpv$/i.test(f.name)).slice(0, 1), ascii = []; let seaFile = null;
  // Four numbers a row is a sub-bottom export; three is multibeam.
  for (const f of text) {
    const rows = (await f.slice(0, 4000).text()).split('\n').slice(0, -1).map(cells).filter(p => p.length > 2 && p.every(q => q !== '' && Number.isFinite(+q)));
    if (rows.length) { if (rows[0].length >= 4 && !/\.pts$/i.test(f.name)) ascii.push(f); else if (seaFile) ignored.push(f); else seaFile = f; } else ignored.push(f);
  }
  if (!other.length) other.push(...ascii);
  skipped = ignored.length ? `${ignored.map(f => f.name).join(', ')} ${ignored.length > 1 ? 'were' : 'was'} left out, with no rows of numbers that fit here` : '';
  if (!raw.length && !other.length && !seaFile) throw new Error('No .raw or X Y Z text files there');
  desk?.mayAdd?.();
  if (raw.length) await addRaw(raw);
  if (seaFile) await addSea(seaFile);
  if (other.length) await openVolume(other, (other.length > 1 ? other[0].name.replace(/[_ ]*\d{8}_\d{6}.*$/, '') : other[0].name).replace(/\.\w+$/, '').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()));
  if (skipped && !raw.length) say(skipped, true);
  if (lines.length) await settle();
});
async function addSea(file) {
  say('Reading the multibeam'); await readSea(file); seaName = file.name; seaFile = file; desk?.added?.('sea', [file]);
  if (!lines.length && !volume) return say('Multibeam is ready. Now add lines from the same site.');
  if (lines.length) await gridSea();
  if (volume) { await seaIn3D(); $('s-sea').checked = !$('s-seabox').hidden; cut(); }
  const ok = seaMap || (volume && !$('s-seabox').hidden); say(ok ? 'Multibeam added' : 'That multibeam does not cover this site', !ok);
}
/** Moves a line's positions from the antenna to the transducer. Distance along the line stays as it was, so labels keep to their echoes. */
function seat(l) {
  const { path: p, fixes: f } = l.own, { ahead, right } = tuned; if (l.corrected || (!ahead && !right)) { l.path = p; l.fixes = f; return; }
  const far = (i, j) => Math.hypot(p[j][1] - p[i][1], p[j][2] - p[i][2]) >= 1; const by = p.map((q, i) => {
    let a = i, b = i; while (a > 0 && !far(a, i)) a--; while (b < p.length - 1 && !far(b, i)) b++;
    const e = p[b][1] - p[a][1], n = p[b][2] - p[a][2], h = Math.hypot(e, n); return h ? [(ahead * e + right * n) / h, (ahead * n - right * e) / h] : [0, 0]; });
  l.path = p.map((q, i) => [q[0], q[1] + by[i][0], q[2] + by[i][1]]);
  l.fixes = f.map((q, i) => [q[0], q[1] + by[i][0] / 111320 / Math.cos(q[2] * Math.PI / 180), q[2] + by[i][1] / 110900, q[3] + by[i][0], q[4] + by[i][1]]);
}
function makeLine(id, name, file, m) {
  const a = m.fixes[0], b = m.fixes.at(-1); let run = 0;
  const path = m.fixes.map((f, k) => { if (k) run += Math.hypot(f[3] - m.fixes[k - 1][3], f[4] - m.fixes[k - 1][4]); return [run, f[3], f[4]]; });
  const head = name.match(/_(T\d+)\.\w+$/)?.[1]; // one of several transducers side by side
  // Corrected eastings and northings are better than the longitude and latitude stored beside them.
  if (m.corrected && a) { const to = utm(Math.floor((a[1] + 180) / 6) + 1, a[2] < 0); m.fixes = m.fixes.map(f => [f[0], ...to(f[3], f[4]), f[3], f[4]]); }
  const l = { id, file, name, zero: 4, start: 0, run: m.time ? [name.match(/\d{8}_(\d{6})/)?.[1] || m.time.replaceAll(':', ''), head].filter(Boolean).join(' ') : name, on: m.length > 3, labels: [], measures: [], crop: null, path, ...m, length: Math.max(m.length, 0.1), bearing: a && b ? Math.atan2(b[3] - a[3], b[4] - a[4]) * 180 / Math.PI : 0 }; l.own = { path, fixes: l.fixes }; l.datum = l.zero; l.born = { dz: l.dz, zero: l.zero }; l.known = m.lower; l.lower = 0; seat(l); return l;
}
let skipped = ''; // text files that came with a survey and were no use
let unread = ''; // files that could not be read, said again once the first 3D is built
async function addRaw(given) {
  const raw = given.filter((f, i) => given.findIndex(q => q.name === f.name) === i);
  if (!lines.length || isCut()) await tune(saved?.import || desk?.import);
  if (isCut()) { lines.length = 0; figures = []; now = home = owed = null; document.body.classList.remove('cuts'); }
  const bad = [], todo = raw.filter(f => !lines.some(l => l.name === f.name)), first = lines.length ? Math.max(...lines.map(l => l.id)) + 1 : 1; let next = 0, done = 0;
  await Promise.all(pool.map(async w => {
    while (next < todo.length) {
      const i = next++, file = todo[i], id = first + i;
      try {
        lines.push(makeLine(id, file.name, file, await w.ask('add', { id, file })));
      } catch (e) { bad.push(`${file.name}: ${e.message}`); }
      say(`Reading ${++done} of ${todo.length}`);
    }
  }));
  if (!lines.length) throw new Error(bad[0] || 'Nothing could be read');
  desk?.added?.('line', todo.filter(f => lines.some(l => l.name === f.name)));
  if (tuned.level) await rematch();
  if ($('site').value === 'Site name') $('site').value = stem(lines[0].name).replace(/[_ ]*\d{8}_\d{6}.*$/, '').replace(/^SBET$/, '').replace(/_/g, ' ').replace(/\w\S*/g, w => w[0] + w.slice(1).toLowerCase()) || 'Site';
  unread = bad.length ? `${bad.length} file${bad.length > 1 ? 's' : ''} could not be read. ${bad[0]}` : '';
  const odd = (k, w) => { const l = lines.filter(l => l[k]); return l.length ? `${l.length === 1 ? `Run ${l[0].run}` : `${l.length} files`} ${w}` : ''; };
  unread = [unread, skipped, odd('partial', 'ended partway through a ping, so may be cut short'), odd('no_height', 'had pings with no height, where the boat\'s motion stays in')].filter(Boolean).join('. ');
  openLines(); offerHow(); say(unread, unread);
  await drawMap(); await gridSea(); await settle(); wantBuild = true; pump();
}
/** Runs that began at the same time on different days get the day as well. */
function sayDay() {
  const same = {}; for (const l of lines) (same[l.run] ||= []).push(l);
  for (const s of Object.values(same)) if (s.length > 1) for (const l of s) { const d = l.name.match(/(\d{4})(\d\d)(\d\d)_\d{6}/); if (d) l.run = `${+d[3]} ${new Date(+d[1], d[2] - 1).toLocaleString('en-AU', { month: 'short' })} ${l.run}`; }
}
function openLines(start) {
  if (!isCut()) { lines.sort((a, b) => a.name.localeCompare(b.name)); sayDay(); } all('nav button').forEach(b => { b.disabled = false; });
  crossMap = null; fitCoordinates(); show('lines'); listLines(); pick(now || lines.find(l => l.run === start) || [...lines].filter(l => l.on).sort((a, b) => crossing(b) - crossing(a))[0] || lines[0]);
}
for (const id of ['files', 'files2', 'files3', 'loadwork', 'loadwork2']) $(id).onchange = e => { addFiles(e.target.files); e.target.value = ''; };
/** How much deeper each line lies than the rest, m, from the bed where lines cross. On a tidal site this is the tide. Nothing for a line that meets too few others. */
let matched = null; // the middle gap where lines cross, before and after
async function lowness() {
  matched = null; if (!tuned.level || isCut()) return lines.map(() => 0);
  // An example's lines come with theirs, worked out for its usual settings.
  if (stock?.matched && lines.every(l => l.known != null) && ['sound', 'ahead', 'right'].every(k => tuned[k] === base()[k])) { matched = stock.matched; return lines.map(l => l.known); }
  const same = desk?.sameKey?.(lines.map(l => l.name), ['depths', tuned.sound, tuned.ahead, tuned.right]), had = same && await desk.made(same).then(f => f && f.text()).then(t => t && JSON.parse(t)).catch(() => null);
  if (had && lines.every(l => stem(l.name) in had.lower)) { matched = had.matched; return lines.map(l => had.lower[stem(l.name)]); }
  const all = [...lines], traces = []; let next = 0, done = 0;
  await Promise.all(pool.map(async w => { while (next < all.length) { const n = next++, { id, file } = all[n]; traces[n] = await w.ask('trace', { line: { id, file } }); say(`Matching line depths, ${++done} of ${all.length}`); } }));
  const r = [...new Float64Array(await ask('shifts', { traces: await new Blob([new Uint32Array([all.length, ...traces.map(t => t.byteLength)]), ...traces]).arrayBuffer() }))];
  [matched] = [r.splice(-3)]; say(''); if (same) desk.keepMade(same, async () => JSON.stringify({ matched, lower: Object.fromEntries(all.map((l, i) => [stem(l.name), r[i]])) })); return lines.map(l => r[all.indexOf(l)]);
}
/** Sets a line's depths for the sound speed in use and how much deeper it lies. Echo times stay, so what is marked on it stays with its echoes. */
function redepth(l, lower) {
  const { dz, zero } = l, first = l.start * 2 * l.rate / l.sound; l.dz = (tuned.sound || l.sound) / l.rate / 2;
  if (l.corrected) l.datum = (l.datum + first) * dz / l.dz - first; // a corrected height is already in metres
  l.lower = lower; l.zero = l.datum + lower / l.dz; for (const s of [l.image, l.close]) if (s && !s.gaps) s.skip = l.zero; l.under = l.refKey = null;
  if (l.dz === dz && l.zero === zero) return; const f = d => (d / dz + zero - l.zero) * l.dz, tidy = v => Math.abs(v - Math.round(v * 100) / 100) < 1e-5 ? Math.round(v * 100) / 100 : v;
  for (const p of [...l.labels.flatMap(q => q.at ? [q, q.at] : [q]), ...l.measures.flatMap(q => [q.a, q.b])]) p.d = f(p.d);
  if (l.crop) { l.crop.from = tidy(f(l.crop.from)); l.crop.to = tidy(f(l.crop.to)); } if (l === now && home && l.dz !== dz) home = home.map(d => tidy(f(d)));
}
async function rematch() { const low = await lowness(); lines.forEach((l, i) => { l.loose = low[i] == null || Number.isNaN(low[i]); redepth(l, low[i] || 0); }); showTapes(); }
let drags = 0;
addEventListener('dragenter', e => { e.preventDefault(); drags++; document.body.classList.add('dragging'); });
addEventListener('dragleave', () => { if (--drags <= 0) { drags = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => {
  e.preventDefault(); drags = 0; document.body.classList.remove('dragging');
  const roots = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean), flat = [...e.dataTransfer.files], out = [];
  const walk = async n => { if (n.isFile) out.push(await new Promise((y, x) => n.file(y, x))); else { const r = n.createReader(); for (;;) { const k = await new Promise((y, x) => r.readEntries(y, x)); if (!k.length) break; for (const c of k) await walk(c); } } };
  if (roots.length) { for (const r of roots) await walk(r); addFiles(out); } else addFiles(flat);
});

function listLines() {
  $('list').replaceChildren(...lines.map(l => {
    if (l.cut) return cutRow(l);
    const li = document.createElement('li'), c = document.createElement('input'), b = document.createElement('button'), s = document.createElement('span');
    c.type = 'checkbox'; c.checked = l.on; c.title = 'Use in 3D'; c.setAttribute('aria-label', `Use ${l.run} in 3D`); c.onchange = () => { l.on = c.checked; crossMap = null; li.classList.toggle('off', !l.on); paintTracks(); total(); };
    b.textContent = l.run; s.textContent = `${Math.round(l.length)} m`; b.append(s); b.onclick = () => pick(l); li.classList.toggle('off', !l.on); li.append(c, b); l.row = li; return li;
  })); total();
}
function total() { tellBar(); if (isCut()) { $('summary').textContent = volume.step ? `${lines.length} sections, ${metres(volume.step)} apart` : `${lines.length} line${lines.length > 1 ? 's' : ''}, ${Math.round(lines.reduce((a, l) => a + l.length, 0))} m`; return; } const on = lines.filter(l => l.on); $('summary').textContent = `${plural(on.length, 'line')}, ${(on.reduce((a, l) => a + l.length, 0) / 1000).toFixed(1)} km`; }
function pick(l) {
  if (now) now.row?.setAttribute('aria-current', false);
  if (carried) carry(null, true); now = l; draft = grab = pan = null; l.row?.setAttribute('aria-current', true); l.row?.scrollIntoView({ block: 'nearest' });
  evenUp(l); setDepth(); marks(); paintNow(); $('secbox').classList.toggle('waiting', !l.image); pump(); detail(); paint(); showFence(); tellBar();
}
/** Says which line is open, on the bar a phone has. */
function tellBar() { if (now) bars.bar(capital(called(now)), `${Math.round(now.length)} m, ${lines.indexOf(now) + 1} of ${lines.length}`, lines.indexOf(now), lines.length); }
function step(by) { if (now) pick(lines[Math.max(0, Math.min(lines.length - 1, lines.indexOf(now) + by))]); }

// ---- sections cut from a volume -----------------------------------------
// An ASCII export has no survey lines, so sections are cut from its volume and treated as lines.
const isCut = () => !!lines[0]?.cut, sectioned = () => !!volume && (volume.source === 'lines' || isCut());
const called = l => l.cut && !l.track ? l.run : `run ${l.run}`;
let local = false, toLL = null, volumeFiles = [];
const deepest = l => (l.samples - l.zero) * l.dz;
const georef = (e, n) => [0, ...toLL(e, n), e, n];
const corners = () => { const [w, s, e, n] = volume.info.area; return [[w, s], [e, s], [w, n], [e, n]].map(q => georef(...q)); };
const cells = l => (!l.includes('.') && /[;\s]/.test(l.trim()) ? l.replace(/(\d),(?=\d)/g, '$1.') : l).trim().split(/[\s,;]+/); // as in worker.js
/** The files do not say which UTM zone they are in. Coordinates too small for UTM are drawn without a photo. */
function setZone() {
  const [e, n] = volume.info.area, [z, h] = $('zone').value.split(' '); local = !(e >= 1e5 && e < 1e6 && n >= 1e4 && n < 1e7);
  toLL = local ? (x, y) => [(x - e) / 111320, (y - n) / 110574] : utm(+z, h === 'S'); document.body.classList.toggle('local', local);
}
/** The UTM zone raw files place themselves in: the one where their east and north match their longitude and latitude. Empty where none does. */
function ownZone() {
  const f = lines.find(l => !l.cut)?.own.fixes[0]; if (!f) return ''; const z = Math.floor((f[1] + 180) / 6) + 1, south = f[2] < 0;
  const k = [z, z - 1, z + 1].find(k => { const [lon, lat] = utm(k, south)(f[3], f[4]); return Math.abs(lon - f[1]) < 1e-4 && Math.abs(lat - f[2]) < 1e-4; }); return k ? `${k} ${south ? 'S' : 'N'}` : '';
}
const zoneFrom = () => lines.length && !isCut() ? 'worked out from the files' : 'chosen in the viewer';
const zoneNow = () => lines.length && !isCut() ? ownZone() : local ? '' : $('zone').value;
function rezone() { setZone(); for (const l of lines) l.fixes = l.path.map(p => georef(p[1], p[2])); fitCoordinates(); }
$('zone').append(...['S', 'N'].flatMap(h => Array.from({ length: 60 }, (_, i) => new Option(`${i + 1} ${h}`)))); $('zone').value = '50 S';
try { const z = localStorage.getItem('zone'); if (z) $('zone').value = z; } catch { /* storage is off */ }
$('zone').onchange = attempt(async () => { try { localStorage.setItem('zone', $('zone').value); } catch { /* storage is off */ } spans = []; paintRules(); rezone(); await drawMap(); await gridSea(); slice(); overhead(); });
function makeCut(name, path, drawn) {
  const i = volume.info, length = path.reduce((a, p, k) => a + (k && Math.hypot(p[0] - path[k - 1][0], p[1] - path[k - 1][1])), 0), id = Math.max(0, ...lines.map(l => l.id)) + 1;
  return { ...makeLine(id, name, null, { fixes: path.map(p => georef(...p)), time: '', length, pings: Math.max(50, Math.ceil(length / i.cell * 2)), samples: Math.ceil(i.to / i.dz), dz: i.dz, zero: 0 }), on: true, cut: { path }, drawn };
}
/** Some exports hold the survey lines themselves, so those are the sections. Named by time where the file name gives one. */
function trackLines(t) {
  const name = q => { const n = stem(volumeFiles[q.file]?.name || `Line ${q.file + 1}`), m = n.match(/\d{8}_(\d{6})/); return m ? m[1] : n; }, seen = {};
  return t.map(q => { const n = name(q), k = seen[n] = (seen[n] || 0) + 1; return { name: k > 1 ? `${n} part ${k}` : n, path: q.path }; }).sort((a, b) => a.name.localeCompare(b.name));
}
/** Replaces the sections with a new set for the volume just opened. */
function cutUp() {
  const { info: i, bed } = volume, { step, cuts } = i.tracks ? { step: 0, cuts: trackLines(i.tracks) } : sections(i, bed), d = [...bed].filter(Number.isFinite).sort((p, q) => p - q), q = p => d[Math.floor((d.length - 1) * p)];
  lines.length = 0; now = null; volume.step = step; setZone(); for (const c of cuts) lines.push({ ...makeCut(c.name, c.path), track: !!i.tracks }); if (!lines.length) return;
  const first = lines.filter(l => l.name.startsWith(lines[0].name.split(' ')[0])); lines[0].middle = first[first.length >> 1].run; document.body.classList.add('cuts');
  home = [Math.max(0, Math.floor(i.from * 2) / 2, Math.floor((q(0.02) - 0.7) * 2) / 2), Math.min(Math.ceil(i.to * 2) / 2, Math.ceil((q(0.98) + 2) * 2) / 2)];
}
function cutRow(l) {
  const li = document.createElement('li'), b = document.createElement('button'), s = document.createElement('span'); b.textContent = l.run; s.textContent = `${Math.round(l.length)} m`; b.append(s); b.onclick = () => pick(l); li.append(b); l.row = li;
  if (l.drawn) { const x = document.createElement('button'); x.className = 'x'; x.textContent = '×'; x.title = 'Remove this section'; x.setAttribute('aria-label', `Remove ${l.run}`); x.onclick = () => { const i = lines.indexOf(l); lines.splice(i, 1); listLines(); paintTracks(); pick(l === now ? lines[Math.min(i, lines.length - 1)] : now); }; li.append(x); }
  return li;
}
function setDrawing(on) { drawing = on; if (on && measuring) setMeasuring(false); $('m-cut').setAttribute('aria-pressed', on); if (map) map.getCanvas().style.cursor = on ? 'crosshair' : ''; say(on ? 'Drag across the map to cut a section' : ''); }
$('m-cut').onclick = () => { if (map) setDrawing(!drawing); };
/** A section drawn on the map, from two places in longitude and latitude. */
function addCut(r) {
  const t = trim(volume.info, volume.bed, ...r.map(q => fit.en(...q))); if (!t || Math.hypot(t[1][0] - t[0][0], t[1][1] - t[0][1]) < 2 * volume.info.cell) return say('That does not cross the data. Drag across the coloured area.', true);
  const l = makeCut(`Section ${1 + Math.max(0, ...lines.filter(q => q.drawn).map(q => +q.name.split(' ')[1] || 0))}`, t, true); lines.push(l); setDrawing(false); listLines(); paintTracks(); pick(l);
}

// ---- section images -----------------------------------------------------
const ready = l => l?.image?.key === filterKey();
/** Gives every idle worker the nearest line that is not prepared yet. */
/** An example's section, made ahead of time at its usual settings. */
async function readySection(l) { const b = await small(l.ready, 'blob'); return new Response(b.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); }
let early = false; // an example shows its first line and map before it looks ahead to other lines
function pump() {
  if (building) return;
  const key = filterKey(), at = lines.indexOf(now);
  for (const w of pool) {
    if (w.busy) continue;
    let best = null, d = Infinity;
    lines.forEach((l, i) => { const k = l === now ? -1 : Math.abs(i - at) + (i < at ? 0.5 : 0) + (l.on ? 0 : 1e4); if (l.image?.key !== key && l.asked !== key && k < d && (!l.file?.url || k < 5) && (!early || l === now)) { best = l; d = k; } });
    // Ready-made ones come a couple at a time, nearest first, so a slow connection finishes each sooner.
    if (best && best !== now && best.ready && pool.filter(q => q.busy).length > 1) return;
    if (!best) { if (early) return; if (wantBuild && !pool.some(q => q.busy)) { wantBuild = false; ensureVolume(); } return; }
    const l = best, cols = Math.min(1200, l.pings), i = l.cut && volume.info; l.asked = key; w.busy = true;
    const read = () => w.ask('section', { line: { id: l.id, file: l.file }, filters: filters(), hf: val('hf'), width: cols });
    (i ? ask('cut', { ...l.cut, width: cols }) : l.ready && key === stock?.filters ? readySection(l).catch(read) : read())
      .then(b => { if (l.asked !== key) return; l.image = { key, img: new Uint8Array(b), cols, rows: i ? i.nz : l.samples, dz: l.dz, skip: i ? -i.from / i.dz : l.zero, gaps: !!i, a: 0, b: l.length }; if (l === now) { $('secbox').classList.remove('waiting'); if (!home) firstDepth(l.image); paint(); showFence(); } })
      .catch(e => { if (l === now) say(e.message, true); }).finally(() => { w.busy = false; pump(); });
  }
}
/** Sharper columns for a cropped part. The whole-line image stands in until they arrive. */
const detail = latest(async () => {
  const l = now, c = l?.crop, key = filterKey(); if (!c || l.cut || c.b - c.a > 0.7 * l.length) return;
  const m = (c.b - c.a) * 0.25, a = Math.max(0, c.a - m), b = Math.min(l.length, c.b + m); if (l.close?.key === key && l.close.a <= c.a && l.close.b >= c.b && l.close.b - l.close.a < 2.5 * (c.b - c.a)) return;
  const cols = Math.min(1600, Math.max(50, Math.round(l.pings * (b - a) / l.length))), w = pool.find(q => !q.busy) || pool[0];
  const img = new Uint8Array(await w.ask('section', { line: { id: l.id, file: l.file }, filters: filters(), hf: val('hf'), width: cols, a: a / l.length, b: b / l.length }));
  if (key === filterKey()) { l.close = { key, img, cols, rows: l.samples, dz: l.dz, skip: l.zero, a, b }; if (l === now) paint(); }
});
/** Opening depth range: around the sharpest jump from quiet to loud below 0.5 m. */
function firstDepth(s) {
  const d = [], w = Math.round(0.3 / s.dz), a = Math.max(w, Math.ceil(0.5 / s.dz + s.skip));
  for (let x = 0; x < s.cols; x += 8) {
    let best = 0, at = 0, sum = 0; const v = y => strength[s.img[Math.max(0, y) * s.cols + x]];
    for (let y = a - w; y < a; y++) sum += v(y);
    for (let y = a; y < s.rows; y++) { const e = v(y), r = e / (sum / w + 30) * Math.sqrt(e); if (r > best) { best = r; at = y; } sum += e - v(y - w); }
    d.push((at - s.skip) * s.dz);
  }
  // Without filters, the outgoing pulse rings on to about a metre and can be louder than the bed.
  d.sort((p, q) => p - q); const deep = d.filter(v => v > 1.2), use = deep.length > d.length / 2 ? deep : d, q = p => use[Math.floor((use.length - 1) * p)];
  home = [Math.max(0.5, Math.floor((q(0.1) - 0.7) * 2) / 2), Math.min(Math.floor((s.rows - s.skip) * s.dz), Math.ceil((q(0.9) + 2) * 2) / 2)]; setDepth();
}
const range = () => now.crop || { a: 0, b: now.length, from: home[0], to: home[1] };
function setDepth() { if (!now || !home) return; const r = range(); $('from').value = +r.from.toFixed(2); $('to').value = +r.to.toFixed(2); }

/** The strength below which echoes are hidden, the same on lines and in 3D. The 3D's scale starts above the weakest echoes, so the first quarter of the slider brings those in on lines. Until there is a 3D to set it, a quarter of what counts as strong. */
const cutAt = (g, level) => { const t = (level - 1) / 254; return t < 0.01 ? 0 : Math.exp(g[0] + t * (g[1] - g[0])) * Math.min(1, t * 4) ** 2; };
function hidden(ref) { const g = volume?.info.log || stock?.log; return g ? cutAt(g, limits().level) : ref / 4; }
/** Which way the part of a line on show runs, degrees from north. Parts too short to tell take the whole line's. */
function heading(l, { a, b }) { const p = place(l, Math.max(0, a)), q = place(l, Math.min(l.length, b)); return Math.hypot(q[0] - p[0], q[1] - p[1]) < 1 ? l.bearing : Math.atan2(q[0] - p[0], q[1] - p[1]) * 180 / Math.PI; }
/** Where each label on screen sits from its point, so they hold still as a view slides. */
const settled = new WeakMap();
/** How far apart the ends of a measurement are over the ground. */
const straight = (l, q) => { const [a, b] = [place(l, q.a.m), place(l, q.b.m)]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
function options(l, scale, bare) {
  const r = l.crop && !bare ? l.crop : { a: 0, b: l.length, from: home[0], to: home[1] }, s = l.image, k = `${s.key} ${home}`;
  if (l.refKey !== k) { l.ref = reference(s, ...home); l.refKey = k; }
  return { ...r, scale, bare, bearing: heading(l, r), ref: l.ref, gain: val('gain'), even: $('l-even').checked, fixed: kind() === 'raw' && $('f-way').value === 'report', hide: hidden(l.ref), palette: $('palette').value, labels: (bare || $('l-show').value !== 'none' ? l.labels : []).filter(q => !q.hide && !changing(l, q)).concat(typing?.l === l && typing.text.trim() && !bare ? [typing] : []), near: bare ? [] : [...($('l-show').value === 'all' ? nearby(l) : []), ...drafts().filter(t => t.l === l && t.text)], active: draft || grab?.key, last: bare ? null : settled, measures: [...(bare || $('l-show').value !== 'none' ? l.measures : []).filter(q => !q.hide), ...(draft && l === now ? [draft] : [])], straight: q => straight(l, q), seabed: $('l-sea').checked && !bare ? profile(l) : null, title: `${siteName()}, ${called(l)}`, axis: `Depth${depthFrom(l) && ` below ${depthFrom(l)}`}` };
}
const sharp = (l, o) => l.close?.key === l.image.key && l.close.a <= o.a + 1e-6 && l.close.b >= o.b - 1e-6 ? l.close : l.image;
const paint = frameOnce(() => {
  tellHow(); showNames();
  const c = $('sec'), k = devicePixelRatio; if (!now?.image || !home || !c.clientWidth || view() !== 'lines') return;
  const w = Math.round(c.clientWidth * k), h = Math.round(c.clientHeight * k); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const o = options(now, k); suit(); frame = drawSection(c, sharp(now, o), o); frame.k = k; const t = draft && !from && !anchor && !grab?.moved && frame.names.find(q => q.key === draft); $('keep').hidden = !t; if (t) { // on the far side of the text from the line, clear of its ends, or beside it at the edge of the panel
    const [x, y, u, v] = t.box.map(q => q / k), top = draft.by?.d > 0 ? y + v + 5 : y - 30, fits = top > 2 && top < c.clientHeight - 28; $('keep').style.left = `${fits ? x + u / 2 : x + u + 90 < c.clientWidth ? x + u + 44 : x - 44}px`; $('keep').style.top = `${fits ? top : y - 1}px`; }
});
new ResizeObserver(paint).observe($('secbox'));
for (const id of ['palette', 'gain', 'l-sea', 'l-show', 'site']) $(id).addEventListener('input', () => { paint(); showFence(); });
for (const id of ['from', 'to']) $(id).addEventListener('input', () => {
  if (!home || $('from').value === '' || $('to').value === '' || val('to') < val('from') + 0.1) return;
  const r = range(), put = (k, i) => { if (Math.abs(val(k) - r[k]) < 0.006) return; if (now.crop) now.crop[k] = val(k); else home[i] = val(k); }; put('from', 0); put('to', 1); paint(); showFence();
});
// Every filter, switched off. Files open like this, so that Hide weak can bring back their points.
const OFF = { 'f-band': false, 'f-ring': false, 'f-spike': false, 'f-median': 1, 'f-stack': 1, 'f-rise': false, 'f-cut': 0, 'f-noise': 0, 'f-agc': 0, 'f-water': 0, 'f-multi': 0, 'f-swell': 0, 'f-gain': 0 }, STEPS = Object.keys(OFF);
// Presets: the closest match to the original ISE grid of the James Matthews, and Figure 13 of the Four Barges report.
const WAYS = {
  none: {}, matthews: { 'f-median': 3, 'f-cut': 1, 'b-cell': 0.15, 'b-reach': 0.3, 'v-stretch': 8 },
  report: { 'f-band': true, 'f-median': 3, 'f-rise': true, 'f-cut': 5, 'b-cell': 0.1, 'b-reach': 0.6, 'v-stretch': 3 },
};
const startWay = () => stock ? 'report' : 'none', held = id => $(id).type === 'checkbox' ? $(id).checked : +$(id).value;
/** Every setting of one preset. */
const wayOf = k => ({ ...OFF, ...WAYS[k] });
function setWay(way) {
  for (const [k, v] of Object.entries(wayOf(way))) { const e = $(k); if (e.type === 'checkbox') e.checked = v; else e.value = v; }
  for (const k of STEPS) $(k).dispatchEvent(new Event('input')); cutSoon();
}
$('f-way').onchange = () => { chosen = false; setWay($('f-way').value); };
const nameWay = () => { if (['f-water', 'f-multi', 'f-swell', 'f-gain'].some(k => +$(k).value)) $('more-f').open = true; $('f-way').value = Object.keys(WAYS).find(k => { const w = wayOf(k); return STEPS.every(q => held(q) === w[q]); }) || 'own'; $('how-way').textContent = kind() === 'raw' ? `: ${$('f-way').value === 'none' ? 'none' : $('f-way').selectedOptions[0].textContent.split(',')[0].toLowerCase()}` : ''; };
for (const k of STEPS) $(k).addEventListener('input', nameWay);
for (const e of $('parts').querySelectorAll('[id^=f-],#hf')) {
  const o = e.parentElement.querySelector('output'), tell = () => { if (o) o.textContent = /^f-(stack|median)$/.test(e.id) ? (+e.value > 1 ? e.value : 'off') : e.id === 'f-cut' ? (+e.value ? `${e.value}%` : 'off') : +e.value ? `${e.value}${{ 'f-agc': ' m', 'f-multi': '%', 'f-swell': ' s', 'f-gain': ' dB' }[e.id] || '×'}` : 'off'; };
  tell(); e.addEventListener('input', () => { tell(); if (e.id === 'hf') { for (const k of LOW) $(k).disabled = !!val('hf'); if ($('status').classList.contains('bad')) say(''); } if (view() !== 'site') pump(); if (lines.length) soon(); detail(); });
}
addEventListener('pointerdown', e => { if (!$('filters').contains(e.target)) $('filters').open = false; });

// ---- section tools ------------------------------------------------------
for (const b of all('[data-tool]')) b.onclick = () => setTool(tool === b.dataset.tool ? '' : b.dataset.tool);
/** Dragging on a section does nothing until a tool is chosen. */
function setTool(t) { tool = t; $('sec').classList.toggle('armed', !!t); for (const q of all('[data-tool]')) q.setAttribute('aria-pressed', q.dataset.tool === t); }
function marks() { $('full').disabled = !now?.crop; $('clear').disabled = !now?.labels.length && !now?.measures.length; }
/** Widens a view to fill the panel at one scale along and down, as far as the line and its depths go. */
function fill(l, c) {
  const e = $('sec'), shape = Math.max(0.2, (e.clientWidth - 72) / Math.max(1, e.clientHeight - 50)), w = c.b - c.a, h = c.to - c.from, W = Math.min(l.length, Math.max(w, h * shape)), H = Math.min(deepest(l), Math.max(h, w / shape));
  const a = Math.max(0, Math.min(l.length - W, (c.a + c.b - W) / 2)), from = Math.max(0, Math.min(deepest(l) - H, (c.from + c.to - H) / 2)); return { a, b: a + W, from, to: from + H };
}
/** With 1:1 on, a line opens close enough to fill the panel, on its labels if it has any and its middle if not. */
function evenUp(l) { if (!$('l-even').checked || l.crop || !home || view() !== 'lines') return; const at = [...l.labels, ...l.measures.map(middle)].map(q => q.m), mid = at.length ? (Math.min(...at) + Math.max(...at)) / 2 : l.length / 2, c = fill(l, { a: mid, b: mid, from: home[0], to: home[1] }); if (c.b - c.a < l.length * 0.98) l.crop = { ...c, auto: true }; }
$('l-even').addEventListener('input', () => { if (!now || !home) return; for (const l of lines) if (l.crop?.auto) l.crop = null; if ($('l-even').checked && now.crop) crop(now.crop); else { evenUp(now); crop(now.crop); } });
function crop(c) { if (c && !c.auto && $('l-even').checked) c = fill(now, c); now.crop = c; setDepth(); marks(); paintNow(); paint(); detail(); }
$('full').onclick = () => crop(null); $('sec').ondblclick = () => { if (tool !== 'label' && now?.crop) crop(null); };
$('clear').onclick = () => { draft = null; const l = now, n = l.labels.length + l.measures.length; canUndo(l, `${inWords([[l.labels.length, 'label'], [l.measures.length, 'measurement']].filter(q => q[0]).map(q => plural(...q)))} removed`); l.labels = []; l.measures = []; marks(); paint(); showSide(); };
/** Offers to put back the labels and measurements a line has now, for a while after they are removed. */
function canUndo(l, text) {
  const was = { labels: l.labels, measures: l.measures }; offerUndo(text, () => { for (const k of ['labels', 'measures']) l[k] = [...was[k], ...l[k].filter(q => !was[k].includes(q))]; if (lines.includes(l)) pick(l); marks(); paint(); showSide(); });
}
function offerUndo(text, back) { const e = $('undo'); clearTimeout(offerUndo.t); e.hidden = false; e.firstChild.textContent = text; e.lastChild.textContent = 'Undo'; e.lastChild.onclick = () => { e.hidden = true; back(); }; offerUndo.t = setTimeout(() => { e.hidden = true; }, 9000); }
/** Where the pointer is: pixels in the box, metres along, metres deep. */
function under(e, clamp) {
  if (!frame || !now?.image) return null; const r = $('sec').getBoundingClientRect(), k = frame.k; let x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k;
  if (clamp) { x = Math.max(frame.l, Math.min(frame.l + frame.w, x)); y = Math.max(frame.t, Math.min(frame.t + frame.h, y)); } else if (x < frame.l || y < frame.t || x > frame.l + frame.w || y > frame.t + frame.h) return null;
  return { m: frame.m(x), d: frame.d(y), x: x / k, y: y / k };
}
let from = null, grab = null, pan = null;
/** The label or measurement under the pointer. */
/** A finger is less exact than a mouse, so it catches things from further off. */
const finger = e => e.pointerType === 'touch' ? 1.8 : 1;
/** The label or measurement under the pointer, or with `close` one that is on another line or in the 3D. */
function itemAt(e, close) { const r = $('sec').getBoundingClientRect(), k = frame?.k || 1, x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k; return now?.image && frame?.names.findLast(({ box: b, ...q }) => !q.key.of === !close && ((x > b[0] && x < b[0] + b[2] && y > b[1] && y < b[1] + b[3]) || Math.hypot(q.x - x, q.y - y) < 8 * k * finger(e))); }
/** The end of a measurement, or the point of a label, under the pointer. */
function endAt(e) { const over = itemAt(e); const r = $('sec').getBoundingClientRect(), k = frame?.k || 1, x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k; if (over && !over.key.a) return !tool && Math.hypot(over.x - x, over.y - y) < 9 * k * finger(e) ? { key: over.key, end: 'point' } : null; for (const { key, ends } of now?.image && frame ? [...frame.names].reverse() : []) { const i = ends && !key.of ? ends.findIndex(p => Math.hypot(p[0] - x, p[1] - y) < 11 * k * finger(e)) : -1; if (i >= 0) return { key, end: 'ab'[i] }; } return null; }
/** A point pulled level with, or straight below, the other end when it is nearly there. */
function square(o, p) { const k = frame.k, x = Math.abs(frame.x(o.m) - frame.x(p.m)), y = Math.abs(frame.y(o.d) - frame.y(p.d)); return { ...p, ...(y < 6 * k && x > 4 * y && { d: o.d }), ...(x < 6 * k && y > 4 * x && { m: o.m }) }; }
const fitIn = (a, b, hi) => { const w = Math.min(b - a, hi); a = Math.max(0, Math.min(hi - w, a)); return [a, a + w]; };
/** Moves a zoomed view r by metres along and down, as far as the ends of the line. */
function shift(r, m, d) { const [a, b] = fitIn(r.a + m, r.b + m, now.length), [from, to] = fitIn(r.from + d, r.to + d, deepest(now)); crop({ ...r, a, b, from, to }); }
/** The same, by pixels. */
const slide = (r, x, y) => shift(r, x * frame.k / frame.w * (r.b - r.a), y * frame.k / frame.h * (r.to - r.from));
/** Shows k times as much of the line around a point. */
function zoomAt(p, k) {
  const r = { ...range() }, z = (v, lo, hi) => [v - (v - lo) * k, v + (hi - v) * k]; if ((r.b - r.a) * k < 0.5 && k < 1) return; [r.a, r.b] = fitIn(...z(p.m, r.a, r.b), now.length); [r.from, r.to] = fitIn(...z(p.d, r.from, r.to), deepest(now));
  crop(r.b - r.a >= now.length * 0.999 && r.to - r.from >= home[1] - home[0] ? null : r);
}
const middle = q => q.a ? { m: (q.a.m + q.b.m) / 2, d: (q.a.d + q.b.d) / 2 } : q;
// A new measurement is temporary. It goes when you measure again, press Escape or change line, unless it is kept.
$('k-keep').onclick = () => { if (draft) { if ($('f-rise').checked && kind() === 'raw' && Math.abs(draft.a.d - draft.b.d) > 0.02) say('Sharpen layers is on, so this is not a true thickness. Turn it off to measure one.'); now.measures.push(draft); reveal(); } draft = null; marks(); paint(); };
$('k-drop').onclick = () => { draft = null; paint(); };
/** A measurement started from the menu: it follows the pointer until the next click. */
let anchor = null;
/** A label whose point follows the pointer until the next click. Escape puts it back. */
let carried = null;
function carry(q, back) { if (carried && back) Object.assign(carried.q, carried.was); if (carried && !q) showSide(); carried = q && { q, was: spotOf(q) }; $('sec').classList.toggle('armed', !!q || !!tool); paint(); }
function hang(p) { if (p || anchor) draft = null; anchor = p && { l: now, p }; $('sec').classList.toggle('armed', !!p || !!tool); paint(); }
let pressed = null;
$('sec').onpointerdown = e => {
  const p = under(e); pressed = null; if (!p || e.button || e.ctrlKey) return;
  if (carried) return carry(null);
  if (anchor) { const a = anchor; hang(null); if (a.l === now) { draft = { a: spotOf(a.p), b: spotOf(square(a.p, p)) }; paint(); } return; }
  const end = (!tool || tool === 'measure') && endAt(e); if (end) { grab = { ...end, x: e.clientX, y: e.clientY, was: end.end === 'point' ? spotOf(end.key) : { ...end.key[end.end] } }; $('sec').setPointerCapture(e.pointerId); return; }
  if (tool === 'zoom' || tool === 'measure') { from = p; $('sec').setPointerCapture(e.pointerId); return; }
  const q = !tool && itemAt(e); if (q) { grab = { ...q, p, x: e.clientX, y: e.clientY, was: q.key.a ? { m: 0, d: 0, ...q.key.by } : { m: frame.m(q.cx), d: frame.d(q.cy) } }; $('sec').setPointerCapture(e.pointerId); return; }
  pressed = { x: e.clientX, y: e.clientY }; if (!tool && now.crop) { pan = { x: e.clientX, y: e.clientY, r: { ...now.crop } }; $('sec').setPointerCapture(e.pointerId); }
};
$('sec').onpointermove = e => {
  if (pan) { $('sec').style.cursor = 'grabbing'; $('tip').style.display = 'none'; showSpot(null); slide(pan.r, pan.x - e.clientX, pan.y - e.clientY); return; }
  if (grab) {
    if (!grab.moved && Math.hypot(e.clientX - grab.x, e.clientY - grab.y) < 4) return; grab.moved = true; const q = grab.key, k = frame.k, m = grab.was.m + (e.clientX - grab.x) * k / frame.w * (range().b - range().a), d = grab.was.d + (e.clientY - grab.y) * k / frame.h * (range().to - range().from);
    if (grab.end) { const r = range(), at = (v, lo, hi) => Math.max(lo, Math.min(hi, v)); if (grab.end === 'point') Object.assign(q, { m: at(m, r.a, r.b), d: at(d, r.from, r.to) }); else q[grab.end] = spotOf(square(q[grab.end === 'a' ? 'b' : 'a'], { m: at(m, r.a, r.b), d: at(d, r.from, r.to) })); $('tip').style.display = 'none'; paint(); return; }
    // A measurement moves straight off its line: up and down, or sideways if it is a tall one.
    if (!q.a) q.at = { m, d }; else { const tall = Math.abs(frame.y(q.a.d) - frame.y(q.b.d)) > Math.abs(frame.x(q.a.m) - frame.x(q.b.m)); q.by = tall ? { m, d: 0 } : { m: 0, d }; } paint(); return;
  }
  const p = under(e, from), t = $('tip'); t.style.display = p && !from ? 'block' : 'none'; showSpot(p); if (!p) return;
  if (carried) { Object.assign(carried.q, spotOf(p)); t.style.display = 'none'; paint(); return; }
  if (anchor) { if (anchor.l !== now) return hang(null); draft = { a: anchor.p, b: square(anchor.p, p) }; t.style.display = 'none'; paint(); return; }
  if (from && tool === 'measure') { draft = { a: from, b: square(from, p) }; paint(); return; }
  if (from) { const b = $('box').style; b.display = 'block'; b.left = `${Math.min(from.x, p.x)}px`; b.top = `${Math.min(from.y, p.y)}px`; b.width = `${Math.abs(p.x - from.x)}px`; b.height = `${Math.abs(p.y - from.y)}px`; return; }
  const end = (!tool || tool === 'measure') && endAt(e), on = end || (!tool && itemAt(e)); $('sec').style.cursor = end ? 'pointer' : on ? 'move' : !tool && now.crop ? 'grab' : ''; $('sec').title = end ? end.end === 'point' ? 'Drag to move the point' : 'Drag this end to adjust it' : on && on.key !== draft ? 'Drag to move it. Click to change or remove it.' : ''; if (on) { t.style.display = 'none'; return; }
  const by = !tool && itemAt(e, true)?.key; if (by) $('sec').style.cursor = 'pointer'; t.textContent = by?.name ? `${by.name} is typing this` : by ? `On ${by.line ? called(by.line) : 'the 3D'}, ${metres(by.far)} from this line` : `${p.m.toFixed(1)} m along, ${p.d.toFixed(2)} m deep${bedSays(...place(now, p.m).slice(0, 2), p.d, now)}`; t.style.left = `${Math.max(0, Math.min(p.x + 14, $('sec').clientWidth - t.offsetWidth - 4))}px`; t.style.top = `${Math.min(p.y + 14, $('sec').clientHeight - 26)}px`;
};
$('sec').onpointerup = e => {
  // A click on a label from somewhere else opens its menu. Dragging there still moves the view.
  const by = !tool && !grab && !e.button && pressed && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < 4 && itemAt(e, true); pressed = null; if (by) { pan = null; return labelMenu(by.key.of, e, by.key); }
  if (pan) { pan = null; $('sec').style.cursor = now.crop ? 'grab' : ''; return; }
  if (grab) { const g = grab; grab = null; if (g.moved) { showSide(); paint(); } else if (g.key !== draft && !tool) openMenu(e, now, middle(g.key), g.key); return; }
  const p = under(e, true), a = from; from = null; $('box').style.display = 'none'; if (!a || !p) return;
  const w = Math.abs(p.x - a.x), h = Math.abs(p.y - a.y);
  if (tool === 'measure') { draft = null; if (Math.hypot(w, h) > 4) draft = { a: spotOf(a), b: spotOf(square(a, p)) }; paint(); return; }
  if (Math.max(w, h) < 8) return; setTool(''); const r = range();
  // A thin drag crops one way only.
  crop({ a: w < 12 ? r.a : Math.min(a.m, p.m), b: w < 12 ? r.b : Math.max(a.m, p.m), from: h < 12 ? r.from : Math.min(a.d, p.d), to: h < 12 ? r.to : Math.max(a.d, p.d) });
};
$('sec').onpointercancel = () => { if (from) draft = null; from = grab = pan = null; $('box').style.display = 'none'; paint(); };
$('sec').onpointerleave = () => { $('tip').style.display = 'none'; showSpot(null); };
$('sec').addEventListener('wheel', e => {
  const p = under(e); if (!p) return; e.preventDefault();
  if (e.ctrlKey || e.metaKey) zoomAt(p, Math.exp(Math.max(-40, Math.min(40, e.deltaY)) * 0.01)); else if (now.crop) slide({ ...now.crop }, e.deltaX, e.deltaY);
}, { passive: false });
$('sec').onclick = e => {
  const p = under(e); if (tool !== 'label' || !p || $('secbox').querySelector(':scope>input')) return;
  const i = document.createElement('input'), l = now; i.placeholder = 'Label, then Enter'; i.setAttribute('aria-label', 'Label text'); i.style.left = `${Math.min(p.x, $('sec').clientWidth - 180)}px`; i.style.top = `${p.y}px`; $('secbox').append(i); i.focus();
  let done = false; i.oninput = () => typed({ l, m: p.m, d: p.d, text: i.value }); const end = keep => { if (done) return; done = true; typed(null); if (keep && i.value.trim()) reveal(); if (keep && i.value.trim()) l.labels.push({ m: p.m, d: p.d, text: i.value.trim() }); i.remove(); marks(); paint(); };
  i.onkeydown = k => { if (k.key === 'Enter') end(true); if (k.key === 'Escape') end(false); }; i.onblur = () => end(true);
};

/** The label being typed here, { l, m, d, text }, and those others in the space are typing, which have a name too. They show as they are typed. */
let typing = null, drafts = () => []; function typed(v) { typing = v; paint(); showNames(); }
/** Whether a label is being changed, so that only the new words show. */
const changing = (l, q) => [typing, ...drafts()].some(t => t && t.l === l && Math.abs(t.m - q.m) < 0.011 && Math.abs(t.d - q.d) < 0.011);
// Right-click on a section: type a label straight away, or pick one of the others. On a label, change or remove it.
let shut = null;
press($('sec'), e => itemAt(e) || itemAt(e, true) || under(e), (k, e) => {
  from = grab = pan = null; const q = itemAt(e), by = !q && itemAt(e, true); if (by) return labelMenu(by.key.of, e, by.key);
  const on = q?.key === draft ? null : q?.key, p = on ? middle(on) : under(e); if (p) openMenu(e, now, p, on);
}, () => !tool && !anchor && !carried);
/** Hides one label or measurement everywhere, or shows it again. It stays in the list and in exports. */
function setHide(q, hide) { if (hide) q.hide = true; else delete q.hide; if (spans.includes(q) && map?.getSource('rule')) paintRules(); if (tapes.includes(q)) showTapes(); paint(); showNames(); showSide(); }
const dropMark = (l, q) => { canUndo(l, q.a ? 'Measurement removed' : 'Label removed'); l.labels = l.labels.filter(k => k !== q); l.measures = l.measures.filter(k => k !== q); marks(); paint(); };
/** The menu for a point on a line, or for the label or measurement there. */
/** `from` is a place in the 3D that the point came from, with its own heading and choices: { title, at, d, more }. A tape in the 3D is on no line. */
function openMenu(e, l, { m, d }, item, from) {
  shut?.(true); hang(null); setTool(''); $('tip').style.display = 'none';
  let at = [0, 0, NaN, NaN]; const p = { m, d }, menu = $('menu'), form = $('m-form'), text = $('m-text'), flat = spans.includes(item), ruled = !!item?.a || flat, here = view() === 'lines' && l === now;
  const type = () => { form.hidden = false; $('m-add').hidden = true; text.focus(); text.select(); };
  form.hidden = !item; $('m-add').hidden = !!item || !l; $('m-who').hidden = !from; $('m-who').textContent = from?.title || ''; $('m-from').replaceChildren(...(from?.more || []).map(([t, go]) => Object.assign(document.createElement('button'), { type: 'button', textContent: t, onclick: () => { shut?.(true); go(); } }))); $('m-remove').hidden = !item; $('m-remove').textContent = ruled ? 'Remove measurement' : 'Remove label'; $('m-hide').hidden = !item; $('m-hide').textContent = `${item?.hide ? 'Show' : 'Hide'} ${ruled ? 'measurement' : 'label'}`; $('m-ok').textContent = item ? 'Save' : 'Add'; $('m-ruler').hidden = $('m-zoom').hidden = !here || !!item; $('m-point').hidden = !here || !item || ruled;
  text.value = item?.text || ''; text.placeholder = ruled ? 'Name it' : 'Label'; $('m-place').hidden = ruled;
  const where = () => {
    if (flat) { $('m-deep').textContent = `${ruleText(item)}, on the map`; return; } at = from || !l ? inSpace(from?.at || mid3(shownTape(item))) : place(l, p.m); const [east, north, lon, lat] = at, under = l && depthFrom(l) ? ` below the ${depthFrom(l)}` : ' deep', zone = zoneNow(); $('m-deep').textContent = item && !l ? `${p.d.toFixed(2)} m deep` : !l ? `${(from?.d ?? p.d).toFixed(2)} m deep. No line within ${NEAR} m to put a label on.` : from && !item ? `${from.d.toFixed(2)} m deep${bedSays(east, north, from.d)}. A label goes on ${called(l)}, ${metres(from.far)} away.` : `${p.d.toFixed(2)} m${under}${bedSays(east, north, p.d, l)}, ${p.m.toFixed(1)} m along`; $('m-grid').textContent = zone ? `UTM zone ${zone}, datum not given in the file${ours() && l ? '. This is where the GPS antenna was' : ''}` : '';
    $('m-ll').textContent = `${lat.toFixed(6)}, ${lon.toFixed(6)}`; $('m-en').textContent = `${east.toFixed(1)}, ${north.toFixed(1)}`;
  };
  where(); // A place that moves, such as a fingertip, takes what is being typed along with it, until Enter.
  if (from) from.move = (to, deep) => { const q = nearLine(...to); l = q?.l || null; from.at = to; from.d = p.d = deep; from.far = q?.far; p.m = q?.m ?? 0; $('m-add').hidden = !l || !form.hidden; where(); };
  menu.hidden = false;
  menu.style.left = `${Math.max(4, Math.min(e.clientX, innerWidth - menu.offsetWidth - 4))}px`; menu.style.top = `${Math.max(4, Math.min(e.clientY, innerHeight - menu.offsetHeight - 4))}px`; if (item) type(); else menu.focus();
  const draft = () => !from && l && !ruled && typed({ l, m: p.m, d: p.d, text: text.value }); text.oninput = draft;
  shut = keep => { shut = null; menu.hidden = true; if (typing) typed(null); const t = text.value.trim(); if (!keep || form.hidden) return; if (ruled) { if (t) item.text = t; else delete item.text; } else if (!t) return; else if (item) item.text = t; else if (l) { reveal(); l.labels.push({ ...p, text: t }); } if (flat) paintRules(); marks(); paint(); showNames(); };
  $('m-add').onclick = type; form.onsubmit = k => { k.preventDefault(); if (item || l) shut?.(true); };
  $('m-remove').onclick = () => { shut?.(false); l ? dropMark(l, item) : flat ? dropSpan(item) : dropTape(item); };
  $('m-hide').onclick = () => { shut?.(true); const hide = !item.hide; setHide(item, hide); if (hide) offerUndo(`${ruled ? 'Measurement' : 'Label'} hidden`, () => setHide(item, false)); };
  // Typing with the menu open starts a label.
  menu.onkeydown = k => { k.stopPropagation(); if (k.key === 'Escape') shut?.(false); if (form.hidden && k.key.length === 1 && k.key !== ' ' && !k.ctrlKey && !k.metaKey && !k.altKey) type(); };
  $('m-point').onclick = () => { shut?.(true); carry(item); };
  $('m-ruler').onclick = () => { shut?.(true); hang(p); };
  $('m-zoom').onclick = () => {
    shut?.(true); const r = range(), w = Math.max(0.5, (r.b - r.a) / 3), h = Math.max(0.2, (r.to - r.from) / 3), a = Math.max(0, Math.min(l.length - w, p.m - w / 2)), d = Math.max(r.from, Math.min(r.to - h, p.d - h / 2)); crop({ a, b: a + w, from: d, to: d + h });
  };
  for (const [id, i, j, n] of [['m-copyll', 3, 2, 7], ['m-copyen', 0, 1, 2]]) $(id).onclick = attempt(async () => { const a = at[i].toFixed(n), b = at[j].toFixed(n); shut?.(true); const t = `${a}, ${b}, ${p.d.toFixed(2)}`; await navigator.clipboard.writeText(t); say(`Copied ${t}`); setTimeout(() => { if ($('status').textContent === `Copied ${t}`) say(''); }, 3000); });
}
const lineOf = q => lines.find(l => l.labels.includes(q) || l.measures.includes(q));
/** The menu of a label or measurement anywhere. `by` is how it shows on the line in view, when it belongs to another or to the 3D. */
const labelMenu = (q, e, by) => {
  const more = (l, at, d) => by && { title: `On ${l ? called(l) : 'the 3D'}, ${metres(by.far)} from this line`, at, d, more: [l ? ['Go to its line', () => toLabel(q)] : ['Show in 3D', () => go('site')]] };
  if (spans.includes(q)) return openMenu(e, null, { m: 0, d: 0 }, q); if (tapes.includes(q)) { const [x, y, d] = mid3(shownTape(q)); return openMenu(e, null, { m: 0, d }, q, more(null, [x, y], d)); } const l = lineOf(q); if (l) { const p = middle(q); openMenu(e, l, p, q, more(l, place(l, p.m).slice(0, 2), p.d)); }
};

// ---- measurements across the 3D ----
// A tape runs between two places in the site, each [east, north, depth], and belongs to no line. Its length is the true one, whatever the vertical stretch.
/** How far below the bed a place is, m, by the bed of the 3D. NaN where there is none. */
function belowBed(e, n, d) {
  const i = sectioned() && volume.bed && volume.info; if (!i) return NaN; const x = Math.round((e - i.area[0]) / i.cell), y = Math.round((n - i.area[1]) / i.cell);
  return x >= 0 && y >= 0 && x < i.nx && y < i.ny ? d - volume.bed[y * i.nx + x] : NaN;
}
/** The same in words, to follow a depth. Echoes go up and back down again, so the bed shows a second time at about twice its depth. */
function bedSays(e, n, d, l) {
  const v = belowBed(e, n, d); if (!Number.isFinite(v)) return ''; if (Math.abs(v) < 0.05) return ', at the bed';
  return `, ${Math.abs(v).toFixed(2)} m ${v > 0 ? 'below' : 'above'} the bed${echoes(l) && Math.abs(d - 2 * (d - v) - l.lower) < 0.25 ? '. This may be a repeat echo of the bed' : ''}`;
}
const echoes = l => l && !l.cut && !l.corrected;
/** What a line's depths are measured from. */
const depthFrom = l => !l.cut ? l.corrected ? 'height datum' : 'transducer' : '';
const exact = v => Math.round(v * 1e4) / 1e4, NEAR = 2, CLOSE = 1, mid3 = t => t.a.map((v, i) => (v + t.b[i]) / 2), tapeText = t => `${t.text ? `${t.text}, ` : ''}${metres(Math.hypot(...t.a.map((v, i) => v - t.b[i])))}`;
const inSpace = ([e, n]) => { const [lon, lat] = fit && !(local && isCut()) ? fit.ll(e, n) : [NaN, NaN]; return [e, n, lon, lat]; };
/** What a label or measurement goes by in a figure, which stays the same when it is renamed or moved. */
const newId = () => crypto.randomUUID().slice(0, 13), idFor = q => q.id ||= newId(), idOk = v => typeof v === 'string' && /^[\w-]{1,40}$/.test(v) && v, kept1 = q => ({ ...(q.hide === true && { hide: true }), ...(idOk(q.id) && { id: q.id }) });
function tapesIn(a) { return (Array.isArray(a) ? a : []).filter(t => nums(t?.a, 3) && nums(t?.b, 3)).map(t => ({ a: t.a.map(exact), b: t.b.map(exact), ...(t.text && { text: String(t.text).trim().slice(0, 200) }), ...kept1(t) })); }
let looseTapes = () => [], looseLabels = () => []; // ones still being made
/** Tapes are kept in depths at the files' own sound speed, like labels in a workspace, so they move with the echoes when another is set. */
const deeper = () => tuned.sound && lines[0]?.sound ? tuned.sound / lines[0].sound : 1, atDepth = (t, by) => by === 1 ? t : { ...t, a: [t.a[0], t.a[1], t.a[2] * by], b: [t.b[0], t.b[1], t.b[2] * by] };
const shownTape = t => tapes.includes(t) ? atDepth(t, deeper()) : t;
const tapesSeen = () => tapes.filter(t => !t.hide).map(shownTape);
function showTapes() { site?.setTapes(tapesSeen()); showNames(); showSide(); paint(); }
function dropTape(t) { const at = tapes.indexOf(t); tapes = tapes.filter(q => q !== t); offerUndo('Measurement removed', () => { tapes.splice(at, 0, t); showTapes(); }); showTapes(); }
/** The spot on a line nearest to a place east and north, and how far off it is. Nothing if that is not under `within`. */
function beside(l, e, n, within) {
  let best = null; for (let i = 1; i < l.path.length; i++) { const [s, x, y] = l.path[i - 1], [t, u, v] = l.path[i], dx = u - x, dy = v - y, f = Math.max(0, Math.min(1, ((e - x) * dx + (n - y) * dy) / (dx * dx + dy * dy || 1))), far = Math.hypot(e - x - f * dx, n - y - f * dy); if (far < (best?.far ?? within)) best = { l, far, m: (s + f * (t - s)) * l.length / l.path.at(-1)[0] }; } return best;
}
/** Where a finger from a to b, each [east, north, depth], meets a line's section. At 0 that is at a and at 1 at b. Of several between lo and hi it is the one nearest to b. */
function through(l, a, b, lo, hi) {
  let best = null; const ux = b[0] - a[0], uy = b[1] - a[1]; for (let i = 1; i < l.path.length; i++) { const [s, x, y] = l.path[i - 1], [t, u, v] = l.path[i], dx = u - x, dy = v - y, c = ux * dy - uy * dx; if (Math.abs(c) < 1e-12) continue; const k = ((x - a[0]) * dy - (y - a[1]) * dx) / c, f = ((x - a[0]) * uy - (y - a[1]) * ux) / c; if (f >= 0 && f <= 1 && k >= lo && k <= hi && !(Math.abs(k - 1) >= Math.abs((best?.k ?? Infinity) - 1))) best = { l, k, m: (s + f * (t - s)) * l.length / l.path.at(-1)[0], d: a[2] + k * (b[2] - a[2]) }; } return best;
}
const shades = new WeakMap(); // how each label shows on each line it is close to, kept so it holds still on screen
/** Labels and measurements from other lines and the 3D that lie within CLOSE of a line, set down where they are nearest to it. One that the line already has by the same name is left out, and so are hidden ones unless `all`. */
function nearby(l, all) {
  const mine = shades.get(l) || shades.set(l, new Map()).get(l), out = [], show = (of, line, far, v) => { let g = mine.get(of); if (!g) mine.set(of, g = { of }); delete g.text; out.push(Object.assign(g, { line, far }, v)); };
  const both = (q, line, a, b, text) => { const u = beside(l, a[0], a[1], CLOSE), v = u && beside(l, b[0], b[1], CLOSE); if (v) show(q, line, Math.max(u.far, v.far), { a: { m: u.m, d: a[2] }, b: { m: v.m, d: b[2] }, text }); };
  for (const o of lines) if (o !== l && o.on) {
    for (const q of o.labels) { if (q.hide && !all) continue; const [e, n] = place(o, q.m), at = beside(l, e, n, CLOSE); if (at && !l.labels.some(k => !k.hide && k.text === q.text && Math.abs(k.m - at.m) < CLOSE && Math.abs(k.d - q.d) < CLOSE)) show(q, o, at.far, { m: at.m, d: q.d, text: q.text }); }
    for (const q of o.measures) if (all || !q.hide) both(q, o, [...place(o, q.a.m).slice(0, 2), q.a.d], [...place(o, q.b.m).slice(0, 2), q.b.d], measured(q));
  }
  for (const t of tapes) if (all || !t.hide) { const s = shownTape(t); both(t, null, s.a, s.b, tapeText(s)); } return out;
}
/** The nearest spot on a line to a place east and north, and how far off it is. Lines in the 3D come first. Nothing if none is within NEAR. */
function nearLine(e, n) {
  for (const from of [lines.filter(l => l.on), lines]) {
    let best = null; for (const l of from) best = beside(l, e, n, best?.far ?? NEAR) || best;
    if (best) return best;
  }
  return null;
}
/** The menu for a place in the 3D that someone is pointing at. What it gives back can move that place while the menu is open. */
function spotMenu(e, { title, at, d }, more) { const q = nearLine(...at), from = { title, at, d, far: q?.far, more }; openMenu(e, q?.l || null, { m: q?.m ?? 0, d }, null, from); return from; }
addEventListener('pointerdown', e => { if (shut && !$('menu').contains(e.target)) shut(true); }, true); addEventListener('resize', () => shut?.(true)); addEventListener('blur', () => shut?.(true));
/** East, north, longitude and latitude, `m` metres along a line. */
function place(l, m) {
  const p = l.path, s = m * p.at(-1)[0] / l.length; let i = 1; while (i < p.length - 1 && p[i][0] < s) i++;
  const [a, b] = [p[i - 1], p[i]], t = b[0] > a[0] ? Math.max(0, Math.min(1, (s - a[0]) / (b[0] - a[0]))) : 0; const mix = (u, v) => u + t * (v - u), f = l.fixes[i - 1], g = l.fixes[i]; return [mix(a[1], b[1]), mix(a[2], b[2]), mix(f[1], g[1]), mix(f[2], g[2])];
}
/** One line as it is on screen, with as many columns as the figure has room for. */
async function forFigure(k, wide) {
  const l = now; for (let t = 0; !ready(l) && t < 600; t++) await new Promise(r => setTimeout(r, 50)); if (!l.image) throw new Error('This line is not ready yet');
  const o = { ...options(l, k), labels: l.labels, measures: l.measures, near: $('l-show').value === 'all' ? nearby(l, true) : [] }; let image = sharp(l, o); const cols = Math.min(8000, wide, Math.round(l.pings * (o.b - o.a) / l.length));
  if (!l.cut && cols > image.cols * (o.b - o.a) / (image.b - image.a)) image = { cols, rows: l.samples, dz: l.dz, skip: l.zero, a: o.a, b: o.b, img: new Uint8Array(await (pool.find(q => !q.busy) || pool[0]).ask('section', { line: { id: l.id, file: l.file }, filters: filters(), hf: val('hf'), width: cols, a: o.a / l.length, b: o.b / l.length })) };
  return { image, options: o };
}
const openSaver = makeSaver({
  map: () => map, maplibre: () => maplibregl, site: () => volume && site, has3D: () => !document.querySelector('[data-go=site]').disabled, view, go, latest, fence: () => putFence(), download, say, spanText, spans: () => spans, labels: k => namedOn(k === 'site' ? 's-show' : 'm-show', true), items: couldShow, idOf: idFor, inSite: keeps => inSite(tapes.filter(keeps), true), ropes: keeps => tapes.filter(keeps).map(shownTape), marked: () => !!now && (now.labels.length > 0 || now.measures.length > 0 || $('l-show').value === 'all'), lineLabels: () => now?.labels || [], cropNow: () => now?.crop && { ...now.crop }, shift, zoomAt, section: forFigure, title: () => now ? `${siteName()}, ${called(now)}` : siteName(),
  made: `Winwell sub-bottom profiling viewer ${VERSION}`, hasPhoto: () => map?.getLayoutProperty('photo', 'visibility') !== 'none', hasSea: () => !!seaMap, photoIn3D: () => !$('g-credit').hidden,
  figures: () => figures, listed: () => showSide(), recipe, look, see, line: () => now && stem(now.name), lineName: () => now && { text: called(now), file: stem(now.name) }, lineIn3D: () => sectioned() && $('s-fence').checked, called: k => ({ section: capital(called(now)), map: 'Map', both: `Map and ${called(now)}`, site: '3D view' }[k]),
  kept: `Added to Figures. Save the ${WORK} to keep it.`,
  caption: (kind, on) => caption(facts(), { kind, ...on, slice: on.slice && map?.getLayer('slice') && val('slice') ? [val('slice'), val('slice') + Math.max(0.1, volume.info.dz)] : null, photo: kind === 'site' ? !$('g-credit').hidden : on.photo && map?.getLayoutProperty('photo', 'visibility') !== 'none', bed: kind === 'site' ? !!volume?.sea && $('s-sea').checked : on.bed && !!seaMap, centre: map && fit ? fit.en(map.getCenter().lng, map.getCenter().lat) : null, site: siteName(), line: now && !(kind === 'site' && !(sectioned() && $('s-fence').checked)) && { ...now, run: called(now), from: place(now, range().a), to: place(now, range().b) }, stretch: val('v-stretch'), from: kind === 'site' && site ? site.facing : null, version: VERSION }),
  name: (kind, own) => own ? `${slug(siteName())}_${slug(own)}.png` : `${slug(siteName())}_${{ section: slug(now?.run || ''), map: 'map', both: `map_${slug(now?.run || '')}`, site: '3d' }[kind]}.png`,
});

$('save-open').onclick = () => openSaver(); $('newfigure').onclick = () => openSaver(null);

// ---- side panel ---------------------------------------------------------
// The lines, every label on them and the figures saved so far.
let sideWas = '', sideOn = null; const seen = new WeakMap(); let count = 0;
const EYE = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M1.5 10S4.5 4.5 10 4.5 18.5 10 18.5 10 15.5 15.5 10 15.5 1.5 10 1.5 10Z"/><circle cx="10" cy="10" r="2.6"/><path class="bar" d="M3.5 17 16.5 3"/></svg>';
/** A number for each thing listed, so a row is made again when its thing is replaced by another that reads the same. */
const nth = o => { if (!seen.has(o)) seen.set(o, ++count); return seen.get(o); };
for (const b of all('[data-side]')) b.onclick = () => { for (const q of all('[data-side]')) q.setAttribute('aria-pressed', q === b); $('list').hidden = b.dataset.side !== 'lines'; $('labels').hidden = b.dataset.side !== 'labels'; $('figures').hidden = b.dataset.side !== 'figures'; $('tracks').hidden = b.dataset.side !== 'lines'; showSide(); };
function showSide() {
  const marked = lines.flatMap(l => [...l.labels, ...l.measures].map(q => ({ l, q }))), key = JSON.stringify([local, now?.id, marked.map(({ l, q }) => [l.id, l.run, q, nth(q)]), tapes, spanKey(), figures.map(f => [f.name, f.kind, f.line, nth(f)])]); if (key === sideWas) return; sideWas = key; const moved = sideOn !== now; sideOn = now;
  const row = (text, small, here, open, remove, menu, q) => {
    const li = document.createElement('li'), b = document.createElement('button'), s = document.createElement('span'), x = document.createElement('button'); s.textContent = small; b.append(text, s); b.onclick = open;
    x.className = 'x'; x.textContent = '×'; x.title = 'Remove'; x.setAttribute('aria-label', `Remove ${text}`); x.onclick = remove; if (menu) li.oncontextmenu = e => { e.preventDefault(); menu(e); }; li.append(b, x);
    if (q) {
      const o = document.createElement('button'); o.className = 'x eye'; o.innerHTML = EYE; li.classList.toggle('off', !!q.hide); o.title = q.hide ? 'Show' : 'Hide'; o.setAttribute('aria-label', `Show ${text}`); o.setAttribute('aria-pressed', !q.hide);
      o.onclick = () => { const i = [...li.parentNode.children].indexOf(li); setHide(q, !q.hide); $('labels').querySelectorAll('li')[i]?.querySelector('.eye').focus({ preventScroll: true }); }; x.before(o);
    }
    if (here) { li.setAttribute('aria-current', true); li.title = 'On the line you have open'; } return li;
  };
  const runOf = f => { const l = lines.find(l => stem(l.name) === f.line); return l ? `, ${called(l)}` : ''; };
  const fill = (id, rows) => { const e = $(id); e.querySelector('ul').replaceChildren(...rows); e.querySelector('p').hidden = rows.length > 0; if (moved) e.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' }); };
  fill('labels', marked.map(({ l, q }) => row(...sayMark(l, q), l === now, () => toLabel(q), () => dropMark(l, q), e => labelMenu(q, e), q)).concat(tapes.map(t => row(...sayTape(t), false, async () => { await go('site'); }, () => dropTape(t), e => labelMenu(t, e), t))).concat(spans.map(r => row(...saySpan(r), false, async () => { await go('lines'); map?.easeTo({ center: [(r[0][0] + r[1][0]) / 2, (r[0][1] + r[1][1]) / 2] }); }, () => dropSpan(r), e => labelMenu(r, e), r))));
  fill('figures', figures.map(f => row(f.name, { section: 'Section', map: 'Map', both: 'Map and section', site: '3D view' }[f.kind] + runOf(f), !!now && f.line === stem(now.name), () => openSaver(f), () => { figures = figures.filter(k => k !== f); showSide(); })));
  $('labels').querySelector('.row').hidden = !marked.length && !tapes.length && !spans.length; $('labels-geo').disabled = local && isCut(); $('labels-geo').title = $('labels-geo').disabled ? 'These files are on a local grid, so the labels have no place on a map' : 'Points for QGIS and other mapping software';
}

// ---- workspace ----------------------------------------------------------
// Everything done to a site, without the survey data itself.
const KEPT = ['l-even', 'gain', 'palette', 'l-sea', 'l-show', 'hf', ...STEPS, 'b-area', 'b-cell', 'b-reach', 'v-level', 'v-c0', 'v-c1', 'v-d0', 'v-d1', 'v-top', 'v-bottom', 'v-speck', 'v-stretch', 'v-size', 'v-opacity', 'v-colour', 'v-palette', 'm-shape', 'm-palette', 'm-opacity', 'm-nudge', 's-points', 's-surface', 's-bed', 's-fence', 's-sea', 's-photo', 's-show', 'm-show', 'g-opacity'];
/** Which labels to show was once a tick in each view. */
const modern = o => o && !('l-show' in o) ? { ...o, ...('l-near' in o && { 'l-show': o['l-near'] ? 'all' : 'line' }), ...('m-labels' in o && { 'm-show': o['m-labels'] ? 'all' : 'none' }), ...('s-labels' in o && { 's-show': o['s-labels'] ? 'all' : 'none' }) } : o;
/** Filters that older workspaces and figures do not mention, which were made without them. */
const LATER = { 'f-water': '0', 'f-multi': '0', 'f-swell': '0', 'f-gain': '0' };
const stem = n => n.replace(/\.\w+$/, ''), spotOf = p => ({ m: p.m, d: p.d });
let keepLevel = null, figures = [];
const capital = t => t[0].toUpperCase() + t.slice(1), settings = () => Object.fromEntries(KEPT.map(k => [k, $(k).type === 'checkbox' ? $(k).checked : $(k).value]));
/** What is on screen for a kind of figure. `closer` gives how much the figure zooms the map in, so it comes back the same in any window. */
function look(kind, closer) {
  const f = { import: tuned, settings: settings(), depths: home, sea: $('m-sea').checked, slice: val('slice'), ...(!isCut() && { off: lines.filter(l => !l.on).map(l => stem(l.name)) }) };
  if (kind === 'section') { delete f.off; return { ...f, line: stem(now.name), crop: now.crop || $('l-even').checked ? { ...range() } : null }; }
  if (kind === 'site') return { ...f, eye: site.eye, ...(now && { line: stem(now.name) }) };
  const c = map.getCenter(), at = fit ? fit.en(c.lng, c.lat) : null;
  return { ...f, line: stem(now.name), crop: now.crop || $('l-even').checked ? { ...range() } : null, map: { ...(at ? { at } : { ll: [c.lng, c.lat] }), zoom: map.getZoom() + closer(), bearing: map.getBearing(), pitch: map.getPitch() } };
}
/** A label or measurement in words, for a list, and where it is. */
const sayMark = (l, q) => [q.text || 'Measurement', `${l.run}, ${q.a ? measured({ ...q, text: '' }, straight(l, q)) : `${q.d.toFixed(2)} m`}`], sayTape = t => [t.text || 'Measurement', `3D, ${tapeText({ ...shownTape(t), text: '' })}`], saySpan = r => [r.text || 'Measurement', `Map, ${ruleText(r)}`];
/** Every label and measurement a kind of figure could show, hidden ones too, with the ticks in the figure window that show it. */
function couldShow(kind) {
  const out = new Map(), add = (q, [text, small], tick) => { const had = out.get(q); if (had) had.ticks.push(tick); else out.set(q, { q, text, small, ticks: [tick] }); };
  if (now && (kind === 'section' || kind === 'both')) {
    for (const q of [...now.labels, ...now.measures]) add(q, sayMark(now, q), q.a ? 'save-measures' : 'save-labels');
    if ($('l-show').value === 'all') for (const q of nearby(now, true)) add(q.of, q.line ? sayMark(q.line, q.of) : sayTape(q.of), q.a ? 'save-measures' : 'save-labels');
  }
  if (kind !== 'section') for (const q of namedOn(kind === 'site' ? 's-show' : 'm-show', true)) add(q.key, sayMark(q.l, q.key), 'save-names');
  if (kind === 'site') for (const t of tapes) add(t, sayTape(t), 'save-names'); else if (kind !== 'section') for (const r of spans) add(r, saySpan(r), 'save-measures');
  return [...out.values()];
}
const marksOf = l => ({ labels: l.labels, measures: l.measures });
/** Labels and measurements from a file, leaving out any that make no sense. */
function marksIn(q) {
  const ok = p => p && Number.isFinite(p.m) && Number.isFinite(p.d), words = t => String(t).trim().slice(0, 200);
  return { labels: (q.labels || []).filter(p => ok(p) && p.text).map(p => ({ ...spotOf(p), text: words(p.text), ...(ok(p.at) && { at: spotOf(p.at) }), ...kept1(p) })), measures: (q.measures || []).filter(p => ok(p?.a) && ok(p?.b)).map(p => ({ a: spotOf(p.a), b: spotOf(p.b), ...(p.text && { text: words(p.text) }), ...(ok(p.by) && { by: spotOf(p.by) }), ...kept1(p) })) };
}
/** A figure as text to go inside its PNG, with the labels and measurements it shows. Those unticked in it are left out. A section takes only those lines whose labels show on it, and nothing from the map. */
function recipe(f) {
  const from = new Set(f.kind === 'section' && modern(f.settings)['l-show'] === 'all' ? nearby(now, true).map(q => q.line) : []), on = q => f.picks?.[q.id] !== false;
  const use = lines.filter(l => (l.labels.length || l.measures.length) && (l === now || (f.kind !== 'section' ? l.on : from.has(l))));
  return JSON.stringify({ figure: f, site: siteName(), example, files: filesOpen(), lines: Object.fromEntries(use.map(l => [stem(l.name), { labels: l.labels.filter(on), measures: l.measures.filter(on) }])), ...(f.kind !== 'section' && f.kind !== 'site' && spansOut(spans.filter(on))) });
}
/** Puts a saved figure's line, settings and view back on screen. */
async function see(f, closer) {
  const mine = () => lines.find(l => stem(l.name) === f.line); if (!mine() && f.kind !== 'site') throw new Error(`This figure needs ${f.line}, which is not open`);
  { const t = importOf(f.import); if (Object.keys(START).some(k => t[k] !== tuned[k])) await importAgain(t); }
  if (f.off && !isCut()) { const off = new Set(f.off); if (lines.some(l => l.on === off.has(stem(l.name)))) { for (const l of lines) l.on = !off.has(stem(l.name)); crossMap = null; listLines(); paintTracks(); } }
  const had = settings(); setAll(Object.fromEntries(Object.entries({ ...LATER, 'l-show': 'line', ...modern(f.settings) }).filter(([k, v]) => had[k] !== v))); if ('v-level' in f.settings) { if (volume) chosen = true; else keepLevel = f.settings['v-level']; }
  if (f.depths) home = [...f.depths]; const l = mine(); if (l) { if (f.kind !== 'site') l.crop = f.crop && { ...f.crop }; pick(l); }
  $('m-sea').checked = f.sea; seaShown(); $('slice').value = f.slice; slice();
  if (f.kind === 'site') { await go('site'); for (let t = 0; !$('busy').hidden && t < 1200; t++) await new Promise(r => setTimeout(r, 50)); if (site && f.eye) site.eye = f.eye; desk?.moved?.(); return; }
  await go('lines'); await mapReady; const m = f.map; if (m) map.jumpTo({ center: m.at && fit ? fit.ll(...m.at) : m.ll || map.getCenter(), zoom: m.zoom - closer(), bearing: m.bearing, pitch: m.pitch }); desk?.moved?.();
}
const nums = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite) ? v : null;
/** Where things were dragged to in a figure. */
function readMoved(v) {
  const pair = q => nums(q, 2);
  const each = (o, f) => Object.fromEntries(Object.entries(o || {}).map(([k, q]) => [k, f(q)]).filter(q => q[1])), spot = q => Number.isFinite(q?.m) && Number.isFinite(q?.d) ? spotOf(q) : null, out = { labels: each(v.labels, spot), measures: each(v.measures, spot), places: each(v.places, pair), names: each(v.names, pair) };
  for (const k in out) if (!Object.keys(out[k]).length) delete out[k]; return out;
}
/** A figure from a workspace file, with anything out of range dropped. */
function readFigure(q) {
  const num = (v, a, b, or) => Number.isFinite(v) && v >= a && v <= b ? v : or, text = (t, n) => typeof t === 'string' ? t.slice(0, n) : '';
  if (!q || !['section', 'map', 'both', 'site'].includes(q.kind)) return null; const c = q.crop, m = q.map, e = q.eye;
  return {
    name: text(q.name, 90) || 'Figure', kind: q.kind, w: num(q.w, 4, 60, 17), h: num(q.h, 3, 60, 12), dpi: [150, 300, 600].includes(q.dpi) ? q.dpi : 300, text: num(q.text, 5, 20, 8), title: text(q.title, 120), ticks: Object.fromEntries(Object.entries(q.ticks || {}).map(([k, v]) => [k, !!v])),
    import: { ...q.import }, settings: { ...q.settings }, depths: nums(q.depths, 2)?.[1] > q.depths?.[0] ? q.depths : null, sea: q.sea !== false, slice: num(q.slice, 0, 2, 0), ...(Array.isArray(q.off) && { off: q.off.map(String) }), ...(q.moved && { moved: readMoved(q.moved) }), ...(Array.isArray(q.only) && { only: q.only.map(t => text(String(t), 200)) }), ...(q.picks && typeof q.picks === 'object' && { picks: Object.fromEntries(Object.entries(q.picks).filter(([k]) => idOk(k)).map(([k, v]) => [k, !!v])) }), line: text(q.line, 300),
    crop: c && nums([c.a, c.b, c.from, c.to], 4) && c.b > c.a && c.to > c.from ? { a: c.a, b: c.b, from: c.from, to: c.to } : null,
    map: m && (nums(m.at, 2) || (nums(m.ll, 2) && Math.abs(m.ll[1]) <= 90)) ? { ...(nums(m.at, 2) ? { at: m.at } : { ll: m.ll }), zoom: num(m.zoom, 0, 30, 18), bearing: num(m.bearing, -360, 360, 0), pitch: num(m.pitch, 0, 85, 0) } : null,
    eye: e && nums(e.from, 3) && nums(e.at, 3) ? { set: ['home', 'top', 'side'].includes(e.set) ? e.set : '', from: e.from, at: e.at } : null,
  };
}
function workspace() {
  return { workspace: 1, about: `Made with the Winwell sub-bottom profiling viewer ${VERSION}. Under lines, m is metres along the line and d is metres below where its depths start, usually the transducer. files lists the survey files it belongs to.`, utm_zone: zoneNow(), site: siteName(), example, import: tuned, depths: home, current: stem(now.name), settings: settings(), ...spansOut(), ...(tapes.length && { tapes: tapesIn(tapes) }), figures, files: filesOpen(),
    ...(isCut() && { zone: $('zone').value, drawn: lines.filter(l => l.drawn).map(l => ({ name: l.name, path: l.cut.path })) }),
    lines: { ...owed?.lines, ...Object.fromEntries(lines.map(l => [stem(l.name), { on: l.on, crop: l.crop, ...(!l.cut && { lower: l.lower, sound: tuned.sound }), ...marksOf(l) }])) } };
}
$('savework').onclick = () => {
  if (!now) return; if (desk?.save) return desk.save(); const w = workspace();
  download(URL.createObjectURL(new Blob([JSON.stringify(w, null, 1)], { type: 'application/json' })), `${slug(siteName())}_workspace.json`); kept = work(); const t = tally(Object.values(w.lines), figures.length, tapes.length + spans.length); say(`Workspace saved${t && ` with ${t}`}`);
};
// ---- labels and figures dropped back in ----
let waiting = [];
/** Adds labels and measurements a line does not have yet. A label already at that point takes the new text. `ids` is told of any that go by another id here. */
function addMarks(l, labels, measures = [], ids = {}) {
  const near = (a, b) => Math.abs(a.m - b.m) < 0.011 && Math.abs(a.d - b.d) < 0.011, n = { added: 0, changed: 0, same: 0 }; for (const q of [...labels, ...measures]) settleId(q, [...l.labels, ...l.measures].find(k => q.a ? k.a && near(k.a, q.a) && near(k.b, q.b) : !k.a && near(k, q)), ids);
  for (const q of labels) { const old = l.labels.find(k => near(k, q)); if (!old) { l.labels.push(q); n.added++; } else if (old.text !== q.text) { old.text = q.text; n.changed++; } else n.same++; }
  for (const q of measures) { const old = l.measures.find(k => near(k.a, q.a) && near(k.b, q.b)); if (!old) { l.measures.push(q); n.added++; } else if (q.text && old.text !== q.text) { old.text = q.text; n.changed++; } else n.same++; } return n;
}
/** Gives something from a file the id of what it matches here, or a new one if its own is taken. */
function settleId(q, old, ids) {
  const was = q.id; if (old) { if (was) q.id = idFor(old); } else if (was && [...lines.flatMap(l => [...l.labels, ...l.measures]), ...tapes, ...spans].some(k => k.id === was)) q.id = newId(); if (was && q.id !== was) ids[was] = q.id;
}
/** Rows of a CSV, with quoted text put back together. */
function readCsv(t, by) {
  const rows = [[]]; let cell = '', quoted = false; const end = () => { rows.at(-1).push(cell); cell = ''; };
  for (let i = 0; i < t.length; i++) { const c = t[i]; if (quoted) { if (c !== '"') cell += c; else if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else if (c === '"') quoted = true; else if (c === by) end(); else if (c === '\n') { end(); rows.push([]); } else if (c !== '\r') cell += c; }
  end(); return rows.filter(r => r.some(c => c.trim()));
}
/** Labels from a table with a heading row, or null if it is not one. Spreadsheets may swap the commas for semicolons or tabs. */
function labelsInTable(t) {
  t = t.replace(/^\ufeff/, ''); const head = t.split('\n', 1)[0], by = [',', ';', '\t'].find(c => head.split(c).length > 1); if (!by || !/(^|[,;\t"])label["\s]*([,;\t]|$)/i.test(head)) return null;
  const [names, ...rows] = readCsv(t, by), keys = names.map(n => n.trim().toLowerCase()); return rows.map(r => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ''])));
}
const labelsInPoints = w => w.features.filter(f => ['Point', 'LineString'].includes(f?.geometry?.type)).map(({ properties, geometry: g }) => { const [lon, lat] = g.type === 'Point' ? g.coordinates : g.coordinates[0]; return { ...properties, longitude: lon, latitude: lat }; });
/** Puts labels on their lines. One without a line goes on the nearest line within 2 m. */
function placeLabels(rows) {
  const num = v => v === '' || v == null ? NaN : +String(v).replace(',', '.'), n = { added: 0, changed: 0, same: 0, lost: 0 }; let other = 0;
  for (const r of rows) {
    const text = String(r.label ?? '').trim().slice(0, 200), hide = /^yes$/i.test(r.hidden) && { hide: true }, d = num(r.depth_m), end = { m: num(r.to_along_m), d: num(r.to_depth_m) }, ruled = Number.isFinite(end.m) && Number.isFinite(end.d), name = String(r.line ?? '').trim(); if (Number.isFinite(end.d) && !Number.isFinite(end.m)) { n.lost++; continue; } let l = lines.find(l => stem(l.name) === stem(name) || l.name === name), m = num(r.along_m);
    if (!l || !(m >= 0 && m <= l.length)) {
      let [e, k] = [num(r.east_m), num(r.north_m)]; const lo = num(r.longitude), la = num(r.latitude); if (!(Number.isFinite(e) && Number.isFinite(k)) && fit && Number.isFinite(lo) && Number.isFinite(la)) [e, k] = fit.en(lo, la);
      let best = NEAR; const from = l ? [l] : name && !isCut() ? [] : lines; l = null;
      for (const q of from) for (let i = 1; i < q.path.length; i++) { const [s, x, y] = q.path[i - 1], [t, u, v] = q.path[i], dx = u - x, dy = v - y, f = Math.max(0, Math.min(1, ((e - x) * dx + (k - y) * dy) / (dx * dx + dy * dy || 1))), far = Math.hypot(e - x - f * dx, k - y - f * dy); if (far < best) { best = far; l = q; m = (s + f * (t - s)) * q.length / q.path.at(-1)[0]; } }
    }
    if (!l || !(text || ruled) || !Number.isFinite(d)) { n.lost++; continue; }
    // Depths hang on the sound speed and on how far the line was moved, so say if either has changed since.
    if (!l.cut && (Math.abs(num(r.sound_speed_m_s) - (tuned.sound || l.sound)) > 0.5 || Math.abs(num(r.line_moved_up_m) - l.lower) > 0.02)) other++; const k = ruled ? addMarks(l, [], [{ a: { m, d }, b: end, ...(text && { text }), ...hide }]) : addMarks(l, [{ m, d, text, ...hide }]); for (const q in k) n[q] += k[q];
  }
  marks(); paint(); showSide(); const said = [[n.added, 'added'], [n.changed, 'changed'], [n.same, 'already here'], [n.lost, 'not matched to a line']].filter(q => q[0]).map(q => `${q[0]} ${q[1]}`).join(', '); say(`Labels: ${said || 'none in that file'}${other ? `. ${other} had another sound speed or line depth when exported, so check where they sit` : ''}`, !!n.lost || !said || !!other);
}
/** Lists the figure in a PNG, with the labels it was made with, and gives it back to be opened. */
function takeFigure(w) {
  const f = readFigure(w.figure), ids = {}, here = [], there = new Set(), know = q => q.id && there.add(q.id); if (!f) throw new Error('The figure settings in that PNG could not be read');
  for (const [k, q] of Object.entries(w.lines || {})) { const l = lines.find(l => stem(l.name) === k); if (l && q) { const k = marksIn(q), had = [...l.labels, ...l.measures]; here.push(...had); addMarks(l, k.labels, k.measures, ids); k.labels.forEach(know); k.measures.forEach(know); } }
  if (w.map) here.push(...spans); for (const r of spansIn(w)) { const old = spans.find(q => JSON.stringify(q) === JSON.stringify(r)); settleId(r, old, ids); know(r); if (!old) spans.push(r); } if (map?.getSource('rule')) paintRules();
  // What is here and not in the PNG was not in the picture.
  if (f.picks) f.picks = { ...Object.fromEntries(Object.entries(f.picks).map(([k, v]) => [ids[k] || k, v])), ...Object.fromEntries(here.filter(q => !there.has(q.id)).map(q => [idFor(q), false])) };
  const same = figures.find(q => JSON.stringify(readFigure(q)) === JSON.stringify(f)); marks(); paint(); if (same) return same;
  const first = f.name; for (let i = 2; figures.some(q => q.name === f.name); i++) f.name = `${first} ${i}`; figures.push(f); showSide(); return f;
}
/** Applies whatever came with the survey files, or was dropped before them. */
async function settle() {
  const w = waiting, open = []; waiting = []; if (saved) await applyWorkspace(); if (owed) takeOwed();
  for (const q of w) { if (q.rows) { placeLabels(q.rows); continue; } const t = importOf(q.recipe.figure?.import); if (Object.keys(START).some(k => t[k] !== tuned[k])) await importAgain(t); open.push(takeFigure(q.recipe)); } if (open.length === 1) openSaver(open[0]); else if (open.length) say(`${open.length} figures added under Figures`);
}

/** Every label and kept measurement, with its line and where it is. A measurement runs on to the `to` columns. A local grid has no longitude and latitude. */
function labelRows() {
  const to = (v, n) => +v.toFixed(n);
  const on = ([e, n, lon, lat], to_ = '') => ({ [`${to_}east_m`]: to(e, 2), [`${to_}north_m`]: to(n, 2), ...(!(local && isCut()) && { [`${to_}longitude`]: to(lon, 7), [`${to_}latitude`]: to(lat, 7) }) }), none = Object.fromEntries(Object.keys(on([0, 0, 0, 0], 'to_')).map(k => [k, '']));
  const bed = (at, d) => { const v = belowBed(at[0], at[1], d); return Number.isFinite(v) ? to(v, 2) : ''; }, zone = zoneNow();
  const how = l => l && !l.cut ? { sound_speed_m_s: tuned.sound || l.sound, line_moved_up_m: to(l.lower, 3), transducer_ahead_m: l.corrected ? '' : tuned.ahead, transducer_right_m: l.corrected ? '' : tuned.right } : { sound_speed_m_s: '', line_moved_up_m: '', transducer_ahead_m: '', transducer_right_m: '' };
  const row = ({ text: label = '', hide }, l, a, b, [u, v]) => ({ label, line: l ? stem(l.name) : '', depth_m: to(a.d, 2), below_bed_m: bed(u, a.d), depth_from: l ? depthFrom(l) : lines[0] ? depthFrom(lines[0]) : '', utm_zone: zone, utm_zone_from: zone && zoneFrom(), datum: zone && 'not given in the files', along_m: l ? to(a.m, 2) : '', ...on(u), to_depth_m: b ? to(b.d, 2) : '', to_below_bed_m: b ? bed(v, b.d) : '', to_along_m: b && l ? to(b.m, 2) : '', ...(b ? on(v, 'to_') : none), straight_length_m: b ? to(Math.hypot(v[0] - u[0], v[1] - u[1], b.d - a.d), 2) : '', length_along_line_m: b && l ? to(Math.abs(b.m - a.m), 2) : '', ...how(l), hidden: hide ? 'yes' : '', made_with: `Winwell viewer ${VERSION}, ${today()}` });
  const marked = lines.flatMap(l => [...l.labels.map(q => row(q, l, q, null, [place(l, q.m)])), ...l.measures.map(q => row(q, l, q.a, q.b, [place(l, q.a.m), place(l, q.b.m)]))]);
  return marked.concat(tapes.map(shownTape).map(t => row(t, null, { d: t.a[2] }, { d: t.b[2] }, [inSpace(t.a), inSpace(t.b)])), spans.map(r => ({ ...row(r, null, { d: 0 }, { d: 0 }, [...r].map(q => [...fit.en(...q), ...q])), depth_m: '', below_bed_m: '', depth_from: '', to_depth_m: '', to_below_bed_m: '' })));
}
/** Depths below the bed need the 3D, which gives the bed. It is built first if it has not been yet. */
const bedFirst = async () => { if (!sectioned() && lines.some(l => l.on) && (lines.some(l => l.labels.length || l.measures.length) || tapes.length)) { say('Finding the bed'); await ensureVolume(); } };
function saveLabels(text, type, end, n) { download(URL.createObjectURL(new Blob([text], { type })), `${slug(siteName())}_labels.${end}`); say(`${n} labels and measurements exported${ours() ? '. Positions are the GPS antenna\'s, as no distance to the transducer is set' : ''}`); }
/** Whether positions are still the antenna's. */
const ours = () => !isCut() && !tuned.ahead && !tuned.right && lines.some(l => !l.corrected);
// The mark at the start tells Excel the text is UTF-8.
$('labels-csv').onclick = async () => { await bedFirst(); const r = labelRows(), cell = v => /[",\r\n]/.test(v) ? `"${String(v).replaceAll('"', '""')}"` : v; saveLabels(`\ufeff${[Object.keys(r[0]), ...r.map(Object.values)].map(q => q.map(cell).join(',')).join('\r\n')}\r\n`, 'text/csv', 'csv', r.length); };
// A measurement straight down is a point, as a line with no length is not a valid one.
// Depth goes with the text, as GeoJSON takes a third coordinate to be a height above sea level.
$('labels-geo').onclick = async () => {
  await bedFirst();
  const r = labelRows(), shape = (lon, lat, x, y) => x === '' || (x === lon && y === lat) ? { type: 'Point', coordinates: [lon, lat] } : { type: 'LineString', coordinates: [[lon, lat], [x, y]] };
  saveLabels(JSON.stringify(FC(r.map(({ longitude, latitude, to_longitude, to_latitude, ...q }) => ({ type: 'Feature', properties: Object.fromEntries(Object.entries(q).filter(([, v]) => v !== '')), geometry: shape(longitude, latitude, to_longitude, to_latitude) }))), null, 1), 'application/geo+json', 'geojson', r.length);
};
/** Where each line ran. Coordinates are the transducer's if its distance from the antenna is set. */
$('tracks-geo').onclick = () => {
  const on = lines.filter(l => l.fixes?.length > 1), f = on.map(l => ({ type: 'Feature', properties: { line: stem(l.name), ...(l.date && { date: /^\d\d\.\d\d\.\d{4}$/.test(l.date) ? l.date.split('.').reverse().join('-') : l.date, start: l.time }), length_m: +l.length.toFixed(1), ...(l.pings && !l.cut && { pings: l.pings }), length_of: l.cut || l.corrected ? 'as in the file' : 'GPS antenna\'s track', ...(zoneNow() && { utm_zone: zoneNow(), utm_zone_from: zoneFrom(), datum: 'not given in the files' }), position_of: l.cut || l.corrected ? 'as in the file' : tuned.ahead || tuned.right ? 'transducer' : 'GPS antenna', ...(!l.cut && !l.corrected && { transducer_ahead_m: tuned.ahead, transducer_right_m: tuned.right }), made_with: `Winwell viewer ${VERSION}, ${today()}` }, geometry: { type: 'LineString', coordinates: l.fixes.map(q => [+q[1].toFixed(7), +q[2].toFixed(7)]) } }));
  download(URL.createObjectURL(new Blob([JSON.stringify(FC(f), null, 1)], { type: 'application/geo+json' })), `${slug(siteName())}_lines.geojson`); say(`${on.length} line${on.length === 1 ? '' : 's'} exported`);
};
function readWorkspace(t) { let w = null; try { w = JSON.parse(t); } catch { /* reported below */ } if (w?.workspace !== 1 || !w.lines || typeof w.lines !== 'object') throw new Error('That is not a workspace saved from this viewer'); saved = w; }
function setAll(o) { for (const k of KEPT) if (k in o) { const e = $(k); if (e.type === 'checkbox') e.checked = !!o[k]; else e.value = o[k]; e.dispatchEvent(new Event('input', { bubbles: true })); } }
async function applyWorkspace() {
  const w = saved, ok = (...v) => v.every(Number.isFinite), names = Object.keys(w.lines), cuts = 'zone' in w; let hit = 0;
  // One from another survey changes nothing here. It keeps waiting for its own files.
  if (names.length && (isCut() ? !cuts : !lines.some(l => w.lines[stem(l.name)]))) return;
  saved = null; { const t = 'This replaces the labels and figures you have now. Carry on?'; if ((unsaved() || desk?.named()) && !(desk ? await desk.sure(t, 'Replace') : confirm(t))) return; }
  { const t = importOf(w.import); if (Object.keys(START).some(k => t[k] !== tuned[k])) await importAgain(t); }
  if (isCut()) {
    if (w.zone && w.zone !== $('zone').value) { $('zone').value = w.zone; rezone(); }
    for (const q of w.drawn || []) if (q.path?.length > 1 && ok(...q.path.flat()) && !lines.some(l => l.name === q.name)) lines.push(makeCut(String(q.name), q.path, true));
  }
  for (const l of lines) {
    const q = w.lines[stem(l.name)]; if (q) { hit++; dress(l, q, w); }
  }
  if (!hit && names.length) { saved = w; return; }
  owed = { w, lines: isCut() ? {} : Object.fromEntries(Object.entries(w.lines).filter(([k]) => !lines.some(l => stem(l.name) === k)).map(([k, q]) => [k, { sound: +w.import?.sound || 0, ...q }])) };
  if (w.site) $('site').value = String(w.site); if (w.depths && ok(...w.depths) && w.depths[1] > w.depths[0]) home = [w.depths[0], w.depths[1]];
  // Workspaces from before these filters existed keep the look they were saved with. Sharpening was once two filters.
  setAll({ ...(w.settings && !('f-cut' in w.settings) && { 'f-median': 1, 'f-rise': false, 'f-cut': 0 }), ...(w.settings && LATER), ...modern(w.settings), ...(w.settings && 'f-post' in w.settings && { 'f-rise': !!(w.settings['f-post'] || w.settings['f-rise']) }) }); if (!$('b-area').value) $('b-area').value = stock ? 'site' : 'all';
  if (!volume) keepLevel = w.settings?.['v-level'] ?? null; if (Array.isArray(w.figures)) figures = w.figures.map(readFigure).filter(Boolean);
  tapes = tapesIn(w.tapes); showTapes();
  spans = spansIn(w); if (map?.getSource('rule')) paintRules();
  crossMap = null; listLines(); paintTracks(); pick(lines.find(l => stem(l.name) === w.current) || now); if (view() === 'site') ensureVolume();
  if (await desk?.opened() !== false) kept = work(); const t = tally(lines, figures.length, tapes.length + spans.length); say(`${capital(WORK)} opened${t && ` with ${t}`}`);
}
/** Puts a line back as a workspace has it. Its depths are carried over to the sound speed and line matching in use now. */
function dress(l, q, w) {
  const c = q.crop, was = tuned.sound, low = l.lower, then = +(q.sound ?? w.import?.sound), sound = then >= LIMITS.sound[0] && then <= LIMITS.sound[1] ? then : 0, lower = Number.isFinite(q.lower) ? q.lower : low;
  const move = !l.cut && (sound !== was || lower !== low), view = home; if (move) { tuned.sound = sound; redepth(l, lower); }
  l.on = q.on !== false; l.crop = c && [c.a, c.b, c.from, c.to].every(Number.isFinite) && c.b > c.a && c.to > c.from ? { a: c.a, b: c.b, from: c.from, to: c.to } : null; Object.assign(l, marksIn(q));
  if (move) { tuned.sound = was; redepth(l, low); home = view; }
}

// ---- what a workspace still needs ----
// A workspace holds no survey data, so it says which files to add. Labels on lines that are not open yet are kept until they are.
let owed = null, seaName = '', seaFile = null, kept = '', putOff = 0;
const work = () => JSON.stringify([lines.filter(l => l.labels.length || l.measures.length).map(l => [l.name, l.labels.map(q => [q.m, q.text, q.hide]), l.measures.map(q => [q.a.m, q.b.m, q.text, q.hide])]), figures, tapes.map(t => [t.a, t.b, t.text, t.hide]), spanKey()]);
if (!window.__TAURI__) addEventListener('beforeunload', e => { if (unsaved()) { e.preventDefault(); e.returnValue = ''; } });
const unsaved = () => (figures.length > 0 || tapes.length > 0 || spans.length > 0 || lines.some(l => l.labels.length || l.measures.length)) && work() !== kept;
const plural = (n, t) => `${n} ${t}${n === 1 ? '' : 's'}`, inWords = a => a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0] || '';
/** What some lines and figures hold, such as "3 labels and 1 figure". */
function tally(of, figs, more = 0) { const m = of.map(q => marksIn(q || {})), sum = k => m.reduce((a, q) => a + q[k].length, 0); return inWords([[sum('labels'), 'label'], [sum('measures') + more, 'measurement'], [figs, 'figure']].filter(q => q[0]).map(q => plural(...q))); }
/** The survey files in use, by name, with any that are still missing. */
function filesOpen() {
  const f = owed?.w.files, gone = needs().filter(q => !q.have && !q.sea).map(q => q.name);
  return { lines: isCut() ? [] : [...lines.map(l => l.name), ...gone], grid: isCut() ? volumeFiles.map(q => q.name) : [], sea: seaName || (typeof f?.sea === 'string' ? f.sea : '') };
}
/** Every survey file that what was opened goes with, and whether it is here. */
function needs() {
  const out = new Map(), names = v => Array.isArray(v) ? v.filter(n => typeof n === 'string' && n) : [], w = saved || owed?.w;
  const line = (k, name = k) => out.set(k, { name, have: lines.some(l => !l.cut && stem(l.name) === k) }), want = (f, keys, cuts) => {
    if (cuts || names(f?.grid).length) for (const n of names(f?.grid).length ? names(f.grid) : ['The ASCII export it was made from']) out.set(n, { name: n, have: isCut() });
    else { for (const k of keys) line(k); for (const n of names(f?.lines)) line(stem(n), n); }
    if (typeof f?.sea === 'string' && f.sea) out.set(f.sea, { name: f.sea, have: sea, sea: true });
  };
  if (w) want(w.files, Object.keys(w.lines), 'zone' in w);
  for (const { recipe: r, rows } of waiting) { if (r) want(r.files, [...Object.keys(r.lines || {}), r.figure?.line].filter(Boolean)); else for (const q of rows) if (q.line) line(stem(String(q.line))); }
  return [...out.values()].sort((a, b) => a.have - b.have);
}
/** Gives lines added since the workspace opened what it holds for them. */
function takeOwed() {
  const got = lines.filter(l => !l.cut && owed.lines[stem(l.name)]), saved = !unsaved(), t = tally(got.map(l => owed.lines[stem(l.name)]), 0); if (!got.length) return;
  for (const l of got) { dress(l, owed.lines[stem(l.name)], owed.w); delete owed.lines[stem(l.name)]; }
  if (saved) kept = work(); crossMap = null; listLines(); paintTracks(); now.row?.setAttribute('aria-current', true); marks(); paint(); showSide(); if (t) say(`${t} added from the ${WORK}`);
}
/** Lists the files a workspace is waiting for. `open` is false where only the button in the side panel should change. */
function askFor(open = true) {
  const all = needs(), gone = all.filter(q => !q.have), other = !!saved && lines.length > 0, first = !lines.length && (!!saved || waiting.length > 0); if (!gone.length && !saved) owed = null;
  const b = $('owed'), files = n => `${plural(n, 'file')}`; b.hidden = other || first || !gone.length; b.textContent = `${files(gone.length)} missing`; if (b.hidden) putOff = 0;
  if (!first && !other && (b.hidden || !open || gone.length === putOff)) { $('need').close(); return; }
  const w = saved || owed?.w, name = String(w?.site || waiting.find(q => q.recipe)?.recipe.site || ''), bad = $('status').classList.contains('bad') ? $('status').textContent : '';
  const holds = w ? first || other ? tally(Object.values(w.lines), figuresIn(w).length, (w.map?.length || 0) + (w.tapes?.length || 0)) : tally(Object.values(owed.lines), figuresIn(w).filter(f => owed.lines[f.line]).length) : '';
  const these = all.length === 1 ? 'this file' : 'these files';
  $('need-head').textContent = other ? `This ${WORK} is from another survey` : first ? 'Now add the survey files' : `${files(gone.length)} still missing`;
  $('need-what').textContent = other ? `${name || 'It'} has ${holds || 'settings only'} and goes with ${w.example ? 'the example' : these}. Start again to close what is open and load it.${unsaved() ? ` Save what is open first, as it has changes.` : ''}`
    : first ? w ? `${name || `This ${WORK}`} has ${holds || 'its settings'} ready. A ${WORK} does not hold the survey itself, so add ${these} and everything goes back in place.` : 'What you opened goes on top of a survey. Add the survey it was made from.'
      : holds ? `${holds} will come back when you add ${gone.length > 1 ? 'them' : 'it'}.` : `Everything else in the ${WORK} is open.`;
  $('need-list').replaceChildren(...(other && w.example ? [] : all).map(q => { const li = document.createElement('li'), i = document.createElement('i'), s = document.createElement('small'); li.classList.toggle('have', q.have && !other); i.textContent = q.have && !other ? '✓' : ''; s.textContent = q.sea ? 'multibeam' : ''; li.append(i, q.name, s); return li; }));
  $('need-count').textContent = other || !all.length ? '' : `${all.length - gone.length} of ${all.length} added`; $('need-bad').textContent = bad; $('need-bad').hidden = !bad;
  $('need-add').hidden = other; $('need-fresh').hidden = !other; $('need-close').textContent = first || other ? 'Cancel' : 'Carry on without'; if (!$('need').open) $('need').showModal(); $('need-list').scrollTop = 0;
}
const figuresIn = w => Array.isArray(w.figures) ? w.figures.map(readFigure).filter(Boolean) : [];
/** Without its survey a workspace is let go. With some of it open, the side panel keeps a way back to the list. */
function leaveNeed() { $('need').close(); if (saved || !lines.length) { saved = null; waiting = []; say(''); desk?.dropped(); } else putOff = needs().filter(q => !q.have).length; askFor(false); }
$('need-close').onclick = leaveNeed; $('need').addEventListener('cancel', e => { if (e.target !== $('need')) return; e.preventDefault(); leaveNeed(); });
$('owed').onclick = () => { putOff = 0; askFor(); };
$('need-fresh').onclick = () => { if (desk?.again()) return; try { sessionStorage.setItem('workspace', JSON.stringify(saved)); location.reload(); } catch { say('Refresh the page, then load the workspace again', true); leaveNeed(); } };

// ---- map ----------------------------------------------------------------
/** Least-squares plane from metres to degrees, so no projection library is needed at site scale. */
function fitCoordinates() {
  const p = isCut() ? corners() : lines.flatMap(l => l.fixes); if (p.length < 3) { fit = null; return; }
  const m = i => p.reduce((a, q) => a + q[i], 0) / p.length, [x0, y0, u0, v0] = [m(3), m(4), m(1), m(2)]; let xx = 0, xy = 0, yy = 0, xu = 0, yu = 0, xv = 0, yv = 0;
  for (const q of p) { const x = q[3] - x0, y = q[4] - y0, u = q[1] - u0, v = q[2] - v0; xx += x * x; xy += x * y; yy += y * y; xu += x * u; yu += y * u; xv += x * v; yv += y * v; }
  const D = xx * yy - xy * xy; if (D < 1e-6) { fit = null; return; }
  const [a, b, c, d] = [(xu * yy - yu * xy) / D, (yu * xx - xu * xy) / D, (xv * yy - yv * xy) / D, (yv * xx - xv * xy) / D];
  fit = { ll: (e, n) => [u0 + a * (e - x0) + b * (n - y0), v0 + c * (e - x0) + d * (n - y0)], en: (lo, la) => { const u = lo - u0, v = la - v0, q = a * d - b * c; return [x0 + (u * d - v * b) / q, y0 + (v * a - u * c) / q]; } };
}
const FC = f => ({ type: 'FeatureCollection', features: f }), LINE = (c, p = {}) => ({ type: 'Feature', properties: p, geometry: { type: 'LineString', coordinates: c } });
const paintTracks = () => { showNames(); map?.getSource('tracks')?.setData(FC(lines.filter(l => l.fixes.length > 1).map(l => LINE(l.fixes.map(f => [f[1], f[2]]), { id: l.id, on: l.on })))); };
const FADE = k => ['case', ['get', 'on'], 0.85 * k, 0.25 * k];
const paintNow = frameOnce(() => {
  if (!map?.getLayer('now') || !now) return; const c = now.crop;
  map.setFilter('now', ['==', ['get', 'id'], now.id]); map.setPaintProperty('now', 'line-width', c ? 1.5 : 3);
  const n = 40; map.getSource('part').setData(FC(c && fit ? [LINE(Array.from({ length: n + 1 }, (_, i) => along(now, c.a + (c.b - c.a) * i / n)))] : []));
});
/** Longitude and latitude a distance along a line. */
function along(l, m) { const p = l.path, f = l.fixes; let i = 1; while (i < p.length - 1 && p[i][0] < m) i++; const d = p[i][0] - p[i - 1][0], t = d ? Math.max(0, Math.min(1, (m - p[i - 1][0]) / d)) : 0; return [f[i - 1][1] + t * (f[i][1] - f[i - 1][1]), f[i - 1][2] + t * (f[i][2] - f[i - 1][2])]; }
let mapReady = null;
/** Where the lines mostly are, leaving out the last few per cent each way, so a long turn does not shrink the site on the map. */
function busiest() {
  const p = lines.filter(l => l.on).flatMap(l => l.path), side = i => { const v = p.map(q => q[i]).sort((a, b) => a - b), at = f => v[Math.round((v.length - 1) * f)]; return [at(0.03), at(0.97)]; }, [x, y] = [side(1), side(2)];
  return [x[0], y[0], x[1], y[1]];
}
async function drawMap() {
  await mapCode();
  const b = new maplibregl.LngLatBounds(), a = isCut() ? volume.info.area : fit && lines.some(l => l.on) ? stock ? area('site') : busiest() : null, m = a && Math.max(a[2] - a[0], a[3] - a[1]) * (stock ? 0 : 0.06);
  if (a?.every(Number.isFinite)) { b.extend(fit.ll(a[0] - m, a[1] - m)); b.extend(fit.ll(a[2] + m, a[3] + m)); } else for (const l of lines) for (const f of l.fixes) b.extend([f[1], f[2]]);
  const padding = isCut() ? { top: 84, bottom: 34, left: 20, right: 20 } : 20, photo = () => map.setLayoutProperty('photo', 'visibility', isCut() && local ? 'none' : 'visible');
  if (map) { await mapReady; photo(); paintTracks(); paintNow(); map.fitBounds(b, { padding, animate: false }); return; }
  let ready; mapReady = new Promise(r => { ready = r; });
  map = new maplibregl.Map({
    container: 'map', bounds: b, fitBoundsOptions: { padding }, maxZoom: 24, attributionControl: { compact: false }, canvasContextAttributes: { preserveDrawingBuffer: true },
    style: { version: 8, sources: { photo: { type: 'raster', tileSize: 256, maxzoom: CLOSEST, tiles: [TILES], attribution: CREDIT } }, layers: [{ id: 'ground', type: 'background', paint: { 'background-color': '#dfe5e8' } }, { id: 'photo', type: 'raster', source: 'photo', paint: { 'raster-saturation': -0.35 } }] },
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true })); map.addControl(new maplibregl.ScaleControl(), 'bottom-left');
  map.on('error', e => { if (e.sourceId !== 'photo') console.warn(e.error?.message); });
  await new Promise(r => { map.once('style.load', r); });
  for (const s of ['tracks', 'part', 'rule', 'spot']) map.addSource(s, { type: 'geojson', data: FC([]) });
  const O = '#ff6a3d', round = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'tracks', type: 'line', source: 'tracks', paint: { 'line-color': '#fff', 'line-width': 1.2, 'line-opacity': FADE(1) } });
  map.addLayer({ id: 'now', type: 'line', source: 'tracks', filter: ['==', ['get', 'id'], -1], layout: round, paint: { 'line-color': O, 'line-width': 3 } });
  map.addLayer({ id: 'part', type: 'line', source: 'part', layout: round, paint: { 'line-color': O, 'line-width': 5 } });
  map.addLayer({ id: 'rule', type: 'line', source: 'rule', layout: round, paint: { 'line-color': '#fff', 'line-width': 5 } });
  map.addLayer({ id: 'rule2', type: 'line', source: 'rule', layout: round, paint: { 'line-color': '#17202a', 'line-width': 2 } });
  map.addLayer({ id: 'hit', type: 'line', source: 'tracks', paint: { 'line-width': 12, 'line-opacity': 0 } });
  map.addLayer({ id: 'spot', type: 'circle', source: 'spot', paint: { 'circle-radius': 6, 'circle-color': O, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.on('click', 'hit', e => { const l = lines.find(q => q.id === e.features[0].properties.id); if (l && !measuring && !drawing) pick(l); });
  map.on('mouseenter', 'hit', () => { if (!measuring && !drawing) map.getCanvas().style.cursor = 'pointer'; }); map.on('mouseleave', 'hit', () => { if (!measuring && !drawing) map.getCanvas().style.cursor = ''; });
  map.addLayer({ id: 'rule3', type: 'circle', source: 'rule', paint: { 'circle-radius': 5, 'circle-color': '#fff', 'circle-stroke-color': '#17202a', 'circle-stroke-width': 2 } });
  let a0 = null, held = null; const at = e => [e.lngLat.lng, e.lngLat.lat], down = e => { if ((measuring || drawing) && !(e.points?.length > 1)) { e.preventDefault(); held = endOn(e); if (!held) a0 = at(e); } }, over = e => { if (held) { held.r[held.i] = at(e); paintRules(); return; } if (measuring && !a0) map.getCanvas().style.cursor = endOn(e) ? 'pointer' : 'crosshair'; if (a0) paintRules([a0, at(e)]); }, up = e => { if (held) { held = null; showSide(); return; } if (!a0) return; const r = [a0, at(e)]; a0 = null; if (drawing) { paintRules(); addCut(r); return; } if (distance(r) > 0.05) { spans.push(r); if (spans.length === 1) say('Click a measurement to name it'); } paintRules(); showSide(); };
  map.on('mousedown', down); map.on('mousemove', over); map.on('mouseup', up); map.on('touchstart', down); map.on('touchmove', over); map.on('touchend', up);
  mapNames = makeLabels($('map'), $('map').querySelector('.maplibregl-control-container'), () => [...($('m-show').value !== 'none' ? namedOn('m-show') : []), ...looseLabels().map(q => ({ ...q, at: q.at.length > 2 ? q.at : inSpace(q.at) }))].filter(q => Number.isFinite(q.at[3])).map(q => ({ ...q, ...map.project(q.at.slice(2)) })), k => !measuring && !drawing && toLabel(k), labelMenu, () => tags.filter(t => t.getElement().isConnected).map(t => { const p = map.project(t.getLngLat()), e = t.getElement(); return [p.x - e.offsetWidth / 2 - 2, p.y + e.off - 2 - e.offsetHeight, e.offsetWidth + 4, e.offsetHeight + 4]; }));
  map.on('render', () => { spaceTags(); mapNames(); }); ready(); photo(); paintTracks(); paintNow(); showNames();
}
// Labels from the sections, on the map and in the 3D. Lines left out of the 3D keep theirs to themselves, unless one is open.
let mapNames = null, siteNames = null;
function named(all) { return (now ? [now, ...lines.filter(l => l !== now && l.on)] : []).flatMap(l => l.labels.filter(q => (all || !q.hide) && !changing(l, q)).map(q => ({ key: q, l, text: q.text, at: place(l, q.m), d: q.d }))); }
/** Those a view has asked for: every line's, or the open line's. Hidden ones only come with `all`. */
function namedOn(id, all) { const n = named(all); return $(id).value === 'line' ? n.filter(q => q.l === now) : n; }
/** The labels and some measurements in the 3D, where they are in space. `all` takes in hidden labels. */
function inSite(t, all) { return [...(sectioned() ? namedOn('s-show', all) : []), ...t.map(t => { const s = shownTape(t), [e, n, d] = mid3(s); return { key: t, text: tapeText(s), at: [e, n], d }; })]; }
/** Labels put on, or asked for, while they are hidden bring this line's back. */
function reveal() { if ($('l-show').value === 'none') { $('l-show').value = 'line'; paint(); } }
/** Hides the labels in the view on screen, or puts them back as they were. */
const shownAs = {}; function flipLabels() {
  const ids = (view() === 'site' ? ['s-show'] : ['l-show', 'm-show']).filter(id => !$(id).closest('label').hidden), off = ids.some(id => $(id).value !== 'none'); if (!ids.length) return;
  for (const id of ids) { if (off) shownAs[id] = $(id).value; $(id).value = off ? 'none' : shownAs[id] && shownAs[id] !== 'none' ? shownAs[id] : 'all'; $(id).dispatchEvent(new Event('input', { bubbles: true })); } say(off ? 'Labels hidden. Press L to show them' : '');
}
const showNames = frameOnce(() => { const any = named(true).length > 0; showSide(); $('namebox').hidden = !any && !spans.length; $('s-namebox').hidden = !any || !sectioned(); $('showbox').hidden = !any && !tapes.length && !lines.some(l => l.measures.length); mapNames?.(); site?.stir(); });
$('m-show').addEventListener('input', () => { if (map?.getSource('rule')) paintRules(); mapNames?.(); }); $('s-show').addEventListener('input', () => { siteNames?.(); site?.stir(); });
/** Opens the line a label is on, with the label in sight. */
function toLabel(q) {
  if (!lineOf(q)) return false;
  const l = lineOf(q); if (!l) return false; reveal(); pick(l); if (q.hide) say('That one is hidden. Press its eye in the list to show it'); const c = l.crop, p = middle(q); if (c && (p.m < c.a || p.m > c.b || p.d < c.from || p.d > c.to)) crop(null);
  if (view() === 'site' && !$('s-fence').checked) { $('s-fence').checked = true; showFence(); cutSoon(); } return true;
}
const spotAt = frameOnce(() => map?.getSource('spot')?.setData(FC(spot && now ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: along(now, spot.m) } }] : [])));
let spot = null; function showSpot(p) { if (!p && !spot) return; spot = p; spotAt(); }

// Measuring on the map.
let measuring = false, drawing = false, tags = [];
/** In metres on the survey's own grid, so that a length on screen is the one in the export. */
const distance = ([a, b]) => { if (!fit) return new maplibregl.LngLat(...a).distanceTo(new maplibregl.LngLat(...b)); const [e, n] = fit.en(...a), [x, y] = fit.en(...b); return Math.hypot(x - e, y - n); };
/** A measurement on the map: two places, which may have a name. */
function spanOf(r, text, id, hide) { return Object.assign(r.map(q => [...q]), text && { text: String(text).trim().slice(0, 200) }, id && { id }, hide && { hide: true }); }
/** Those in a file, leaving out any that make no sense. */
function spansIn(w) { return (Array.isArray(w.map) ? w.map : []).map((r, i) => nums(r?.[0], 2) && nums(r[1], 2) && r.length === 2 && spanOf(r, w.map_names?.[i], idOk(w.map_ids?.[i]), w.map_hidden?.[i] === true)).filter(Boolean); }
function spanText(r) { return `${r.text ? `${r.text}, ` : ''}${ruleText(r)}`; }
function spansOut(of = spans) { return { map: of, ...(of.some(r => r.text) && { map_names: of.map(r => r.text || '') }), ...(of.some(r => r.id) && { map_ids: of.map(r => r.id || '') }), ...(of.some(r => r.hide) && { map_hidden: of.map(r => !!r.hide) }) }; }
function spanKey() { return spans.map(r => [...r, r.text, r.hide]); }
function ruleText(r) { const [a, b] = r, w = Math.cos(a[1] * Math.PI / 180), d = distance(r), t = (Math.atan2((b[0] - a[0]) * w, b[1] - a[1]) * 180 / Math.PI + 360) % 360; return `${d < 100 ? d.toFixed(2) : d.toFixed(0)} m, ${String(Math.round(t) % 360).padStart(3, '0')}° true`; }
/** The end of a measurement under the pointer on the map. */
function endOn(e) { if (!measuring) return null; for (const r of spans) { const i = r.findIndex(q => { const p = map.project(q); return Math.hypot(p.x - e.point.x, p.y - e.point.y) < 11; }); if (i >= 0) return { r, i }; } return null; }
function paintRules(extra) {
  const kept = $('m-show').value === 'none' ? [] : spans.filter(q => !q.hide), r = extra ? [...kept, extra] : kept; map.getSource('rule').setData(FC(r.map(q => LINE(q))));
  while (tags.length > r.length) tags.pop().remove();
  r.forEach((q, i) => { const mid = [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2]; if (!tags[i]) { const e = document.createElement('div'); let d = null; e.className = 'length'; e.title = 'Click to name or remove'; e.onpointerdown = k => { d = [k.clientX, k.clientY]; }; const open = k => { const near = !d || Math.hypot(k.clientX - d[0], k.clientY - d[1]) < 5; d = null; if (near && spans.includes(e.of)) { k.preventDefault(); k.stopPropagation(); labelMenu(e.of, k); } }; e.onclick = e.oncontextmenu = open; tags[i] = new maplibregl.Marker({ element: e, anchor: 'bottom', offset: [0, -6] }).setLngLat(mid).addTo(map); } const t = tags[i].setLngLat(mid).getElement(); t.of = q; t.textContent = spanText(q); }); spaceTags(); mapNames?.();
}
/** Moves the text of a measurement up or down where it would cover another's. */
function spaceTags() {
  const put = []; for (const t of tags) { const e = t.getElement(), p = map.project(t.getLngLat()), w = e.offsetWidth, h = e.offsetHeight, y = [0, -1, 1, -2, 2, -3, 3].map(n => n * (h + 3) - 6).find(y => !put.some(q => Math.abs(q[0] - p.x) < (q[2] + w) / 2 && Math.abs(q[1] - p.y - y) < h + 1)) ?? -6; put.push([p.x, p.y + y, w]); if (e.off !== y) { e.off = y; t.setOffset([0, y]); } }
}
function setMeasuring(on) { if (on) setDrawing(false); measuring = on; $('m-measure').setAttribute('aria-pressed', measuring); map.getCanvas().style.cursor = measuring ? 'crosshair' : ''; }
function dropSpan(r) { const at = spans.indexOf(r); spans = spans.filter(q => q !== r); offerUndo('Measurement removed', () => { spans.splice(at, 0, r); paintRules(); showSide(); }); paintRules(); showSide(); }
$('m-measure').onclick = () => { if (!map) return; if ($('m-show').value === 'none') { $('m-show').value = 'line'; paintRules(); } setMeasuring(!measuring); };
/** Lays a picture over an area given as east and north corners. */
function overlay(id, picture, e, before) {
  const url = picture.toDataURL(), coordinates = [[e[0], e[3]], [e[2], e[3]], [e[2], e[1]], [e[0], e[1]]].map(q => fit.ll(...q));
  if (map.getSource(id)) map.getSource(id).updateImage({ url, coordinates }); else { map.addSource(id, { type: 'image', url, coordinates }); map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } }, before); }
}
const slice = latest(async () => {
  const ok = sectioned() && fit && map?.getLayer('now'), top = val('slice'), thick = Math.max(0.1, volume?.info.dz || 0); $('slicebox').hidden = !ok; if (map?.getLayer('tracks')) map.setPaintProperty('tracks', 'line-opacity', FADE(ok && top ? 0.3 : 1));
  $('sliceout').textContent = top ? `${Math.round(top * 100)}–${Math.round((top + thick) * 100)} cm` : 'off';
  if (ok && top) {
    const { nx, ny, cell, area: a } = volume.info, b = new Uint8Array(await ask('plan', { top, bottom: top + thick })), c = document.createElement('canvas'); c.width = nx; c.height = ny; const g = c.getContext('2d'), im = g.createImageData(nx, ny);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const v = b[(ny - 1 - y) * nx + x], t = v / 255; if (v) im.data.set([...colour(palettes.magma, t), 255 * Math.min(1, 0.25 + t * 1.3)], (y * nx + x) * 4); }
    g.putImageData(im, 0, 0); overlay('slice', c, [a[0] - cell / 2, a[1] - cell / 2, a[0] + (nx - 0.5) * cell, a[1] + (ny - 0.5) * cell], 'now');
  }
  if (map?.getLayer('slice')) map.setLayoutProperty('slice', 'visibility', ok && top ? 'visible' : 'none');
});
$('slice').oninput = slice;

// ---- multibeam ----------------------------------------------------------
const mid = v => { v = v.filter(Number.isFinite).sort((a, b) => a - b); return v[v.length >> 1]; };
const heightAt = (s, e, n) => { const x = Math.round((e - s.area[0]) / s.cell), y = Math.round((n - s.area[1]) / s.cell); return x < 0 || y < 0 || x >= s.nx || y >= s.ny ? NaN : s.z[y * s.nx + x]; };
async function gridSea() {
  seaMap = sea && lines.length ? await ask('seagrid', { area: area('all') }) : null; for (const l of lines) l.under = null;
  for (const id of ['seabox', 'sealine']) $(id).hidden = !seaMap; 
  if (seaMap && fit && map?.getLayer('tracks')) { const { area: a, nx, ny, cell } = seaMap; overlay('sea', relief(seaMap, $('m-palette').value), [a[0] - cell / 2, a[1] - cell / 2, a[0] + (nx - 0.5) * cell, a[1] + (ny - 0.5) * cell], 'tracks'); }
  seaShown(); paint();
}
const seaShown = () => { if (map?.getLayer('sea')) map.setLayoutProperty('sea', 'visibility', seaMap && $('m-sea').checked ? 'visible' : 'none'); };
$('m-sea').onchange = seaShown;
/** The multibeam under a line, moved up or down as a whole to sit on this line's own riverbed. */
function profile(l) {
  if (!seaMap) return null; const s = l.image, key = `${s.key} ${home}`; if (l.under?.key === key) return l.under.p;
  const p = l.path, total = p.at(-1)?.[0], out = []; l.under = { key, p: null }; if (!total) return null;
  for (let i = 1; i < p.length; i++) { const n = Math.max(1, Math.round((p[i][0] - p[i - 1][0]) / 0.2)); for (let k = 0; k < n; k++) { const q = p[i].map((v, c) => p[i - 1][c] + k / n * (v - p[i - 1][c])); out.push([q[0] / total * l.length, -heightAt(seaMap, q[1], q[2])]); } }
  // First return in each column, against the usual strength of the bed.
  const a = Math.max(0, Math.round(home[0] / s.dz + s.skip)), b = Math.min(s.rows, Math.round(home[1] / s.dz + s.skip)), cols = out.map(q => Math.min(s.cols - 1, Math.floor(q[0] / l.length * s.cols))), v = (y, c) => strength[s.img[y * s.cols + c]];
  const peaks = cols.map(c => { let m = 0; for (let y = a; y < b; y++) m = Math.max(m, v(y, c)); return m; }), usual = mid([...peaks]);
  const gap = mid(out.map((q, i) => { const lim = tuned.pick / 100 * Math.min(usual, peaks[i]); for (let y = a; y < b; y++) if (v(y, cols[i]) >= lim) return (y - s.skip) * s.dz - q[1]; return NaN; }));
  return l.under.p = Number.isFinite(gap) ? out.map(q => [q[0], q[1] + gap]) : null;
}
$('m-palette').oninput = attempt(async () => { const p = $('m-palette').value; if (volume?.sea) site.seaPaint(p, relief(volume.sea, p)); if (seaMap) { const { area: a, nx, ny, cell } = seaMap; overlay('sea', relief(seaMap, p), [a[0] - cell / 2, a[1] - cell / 2, a[0] + (nx - 0.5) * cell, a[1] + (ny - 0.5) * cell], 'tracks'); } cutSoon(); });
const readSea = async file => { const { positive } = await ask('seabed', { file }); sea = true; seaWay = positive ? { depths: true, sure: false } : null; };
async function seaIn3D() {
  let s = sea ? await ask('seagrid', { area: volume.info.area }) : null, box = $('s-seabox'), i = volume.info; volume.seaNote = ''; volume.sea = null; box.hidden = true; site.setSea(null); if (!s) return;
  const gaps = way => { const o = []; for (let y = 0; y < i.ny; y += 3) for (let x = 0; x < i.nx; x += 3) o.push(-volume.bed[y * i.nx + x] - way * heightAt(s, i.area[0] + x * i.cell, i.area[1] + y * i.cell)); return o; }, loose = o => { const m = mid(o); return mid(o.map(g => Math.abs(g - m))); };
  let gap = gaps(1);
  // Positive numbers can be depths or heights. The way up that follows this bed more closely is used.
  if (seaWay) { const as = loose(gap), other = loose(gaps(-1)); if (other < as * 0.7) { await ask('seaturn'); seaWay.depths = !seaWay.depths; await gridSea(); s = await ask('seagrid', { area: i.area }); gap = gaps(1); } seaWay.sure = Math.min(as, other) < Math.max(as, other) * 0.7; }
  lift = mid(gap); if (!Number.isFinite(lift)) return; box.hidden = false; volume.sea = s; volume.seaRange = heights(s); site.setSea(s, lift, volume.seaRange); site.seaPaint($('m-palette').value, relief(s, $('m-palette').value));
  volume.seaNote = `Multibeam moved ${lift < 0 ? 'down' : 'up'} ${Math.abs(lift).toFixed(2)} m to sit on this riverbed. The two then differ by ${Math.round(mid(gap.map(g => Math.abs(g - lift))) * 100)} cm (median).${seaWay ? ` Its numbers are positive, and read as ${seaWay.depths ? 'depths' : 'heights'}${seaWay.sure ? ', which fits this bed best' : '. This bed is too even to check that'}.` : ''}`; about();
}

// ---- volume -------------------------------------------------------------
/** Metre squares and how many lines cross each. */
function crossings() {
  const m = new Map(); for (const l of lines) if (l.on) { const seen = new Set(); for (let i = 1; i < l.path.length; i++) { const a = l.path[i - 1], b = l.path[i], n = Math.max(1, Math.ceil(b[0] - a[0])); for (let k = 0; k <= n; k++) seen.add(`${Math.round(a[1] + (b[1] - a[1]) * k / n)},${Math.round(a[2] + (b[2] - a[2]) * k / n)}`); } for (const s of seen) m.set(s, (m.get(s) || 0) + 1); }
  return m;
}
function crossing(l) { crossMap ||= crossings(); let s = 0; for (const f of l.fixes) s += crossMap.get(`${Math.round(f[3])},${Math.round(f[4])}`) || 0; return s / l.fixes.length; }
function area(kind) {
  const box = p => p.reduce((b, q) => [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])], [Infinity, Infinity, -Infinity, -Infinity]);
  if (kind === 'map' && fit && map) { const b = map.getBounds(); return box([[b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()], [b.getWest(), b.getNorth()], [b.getEast(), b.getSouth()]].map(q => fit.en(...q))); }
  if (kind === 'site' && stock) return stock.area;
  return box(lines.filter(l => l.on).flatMap(l => l.path.map(p => [p[1], p[2]])));
}
/** Square metres within reach of a line. */
let coverage = {};
function covered(on, a, reach) {
  const k = JSON.stringify([on.map(l => l.id), a, reach]); if (coverage.k === k) return coverage.m2;
  const w = a[2] - a[0], h = a[3] - a[1], g = Math.max(reach / 3, Math.sqrt(w * h / 4e6)), nx = Math.ceil(w / g) + 1, ny = Math.ceil(h / g) + 1, hit = new Uint8Array(nx * ny), r = Math.ceil(reach / g); let n = 0;
  for (const l of on) for (let i = 1; i < l.path.length; i++) {
    const p = l.path[i - 1], q = l.path[i], steps = Math.max(1, Math.ceil(Math.hypot(q[1] - p[1], q[2] - p[2]) / g));
    for (let s = 0; s < steps; s++) {
      const x = Math.round((p[1] + (q[1] - p[1]) * s / steps - a[0]) / g), y = Math.round((p[2] + (q[2] - p[2]) * s / steps - a[1]) / g);
      for (let v = Math.max(0, y - r); v <= Math.min(ny - 1, y + r); v++) for (let u = Math.max(0, x - r); u <= Math.min(nx - 1, x + r); u++) if (!hit[v * nx + u] && Math.hypot(u - x, v - y) * g <= reach + g / 2) { hit[v * nx + u] = 1; n++; }
    }
  }
  coverage = { k, m2: n * g * g }; return coverage.m2;
}
function volumePlan(on = lines.filter(l => l.on)) {
  // Every line is used, at the voxel size asked for unless that needs too much memory. Only ground near a line takes any.
  const a = area($('b-area').value), columns = c => (a[2] - a[0]) / c * (a[3] - a[1]) / c, voxels = c => Math.min(columns(c), covered(on, a, Math.max(c, val('b-reach'))) / c ** 2) * (home[1] - home[0]) / 0.02;
  const cell = [0.05, 0.1, 0.15, 0.2, 0.5, 1, 2, 5].find(c => c >= val('b-cell') && columns(c) < 6e6 && voxels(c) < 1.2e8) || 10;
  const spec = [cell, 0.02, Math.max(cell, val('b-reach')), home[0], home[1], ...a, tuned.pick / 100], key = JSON.stringify([on.map(l => l.id), spec, filterKey(), tuned.ahead, tuned.right, tuned.level]);
  return { a, spec, key };
}
/** Builds a volume with every worker at once. Stops with nothing if the filters change meanwhile, as that asks for another. */
let building = false;
async function grid(on, spec) {
  const key = filterKey(), f = filters(), hf = val('hf'), old = () => filterKey() !== key, all = (g, list = pool) => Promise.all(list.map(g)), t = performance.now(); let next = 0, done = 0; building = true;
  try {
    await all(w => w.ask('begin', { spec }));
    await all(async w => { while (next < on.length && !old()) { const n = next++, l = on[n]; await w.ask('line', { line: { id: l.id, file: l.file }, n, filters: f, hf, lower: l.lower }); done++; if (performance.now() - t > 400) busy(`Building 3D, ${Math.round(done / on.length * 90)}%`); } });
    if (old()) return null;
    // Strips with about as many surveyed columns each.
    const rows = (await all(w => w.ask('rows'))).map(b => new Uint32Array(b)), sum = rows[0].map((_, i) => rows.reduce((s, r) => s + r[i], 0)), total = sum.reduce((s, v) => s + v, 0), edges = [0]; let s = 0;
    sum.forEach((v, i) => { s += v; if (s >= total * edges.length / pool.length && edges.length < pool.length && i + 1 < sum.length) edges.push(i + 1); }); edges.push(sum.length);
    const strips = edges.slice(1).map((b, i) => ({ w: pool[i], a: edges[i], b, i })), shares = await all(w => w.ask('share', { edges }));
    const each = await all(({ w, a, b, i }) => { const mine = shares.map(q => q[i]); return w.ask('take', { spec, shares: mine, a, b }, mine); }, strips), ranges = await new Blob(each).arrayBuffer(); if (old()) return null;
    const parts = await all(({ w, a, b }) => w.ask('fill', { ranges, a, b }), strips); if (old()) return null;
    return await ask('join', { spec, parts, ranges, filters: f, hf, note: placed(on) }, parts.map(p => p.part));
  } finally { building = false; setTimeout(pump); }
}
/** How the lines were placed, for the note a volume keeps when it is saved. */
const placed = on => [matched?.[0] >= 0 && 'lines matched in depth', `${[...new Set(on.map(l => tuned.sound || l.sound))].join(' and ')} m/s`, (tuned.ahead || tuned.right) && !on.some(l => l.corrected) && `transducer ${tuned.ahead} m ahead of and ${tuned.right} m to starboard of the GPS antenna`, `depths below the ${on.some(l => l.corrected) ? 'height datum' : 'transducer'}`, ownZone() && `UTM zone ${ownZone()}`, on.length && `${on.length} file${on.length === 1 ? '' : 's'} from ${stem(on[0].name)} to ${stem(on.at(-1).name)}`, `made with the viewer, ${VERSION}`].filter(Boolean).map(t => `, ${t}`).join('');
let later = 0;
/** Builds the 3D again a moment after the last change. On Lines too, as it sets the scale for Hide weak. */
const soon = () => { clearTimeout(later); later = setTimeout(ensureVolume, 120); };
const volumeKey = () => volumePlan().key;
/** Builds the 3D again only if the lines, filters or area have changed. */
/** Volumes are built one at a time. One opened from a file is not replaced by a build asked for before it. */
let turn = Promise.resolve(), opened = 0;
const inTurn = f => { const p = turn.then(f); turn = p.catch(() => {}); return p; };
const ensureVolume = latest(async () => {
  const was = opened;
  const on = lines.filter(l => l.on && !l.cut); if (!on.length) return;
  if (!home) { busy('Reading the lines'); for (let t = 0; !home && t < 300; t++) await new Promise(r => setTimeout(r, 100)); if (!home) return busy(); }
  await inTurn(async () => {
  const { a, spec, key } = volumePlan(on); if (opened !== was) return; if (volume?.key === key) return busy();
  const made = stock && key === stock.key && a.every((v, i) => Math.abs(v - stock.area[i]) < 0.5); if (!volume) busy(made || desk?.made ? 'Loading 3D' : 'Building 3D');
  try {
    // An example brings its 3D ready made, for its own lines at the usual settings.
    if (made) await setVolume(await ask('load', { file: stock.file }), siteName(), 'lines', key);
    else {
      // In a shared space, one person's computer builds it and the others fetch that.
      const same = desk?.sameKey?.(on.map(l => l.name), [spec, filterKey(), tuned.ahead, tuned.right, tuned.level]), file = same && await desk.made(same); let info = file && await ask('load', { file }).catch(() => null); const fetched = !!info;
      if (!info) { if (!volume) busy('Building 3D'); info = await grid(on, spec); } if (!info) return; info.asked = val('b-cell'); await setVolume(info, siteName(), 'lines', key); if (same && !fetched) desk.keepMade(same, () => ask('save'));
    }
    { const w = widened(); say(w || unread, !w && unread); unread = ''; }
  } finally { busy(); }
  });
});
for (const id of ['b-area', 'b-cell', 'b-reach']) $(id).onchange = ensureVolume;
const openVolume = attempt(async (files, name) => {
  // With no raw lines there are sections to cut, so it opens on those. Beside raw lines it opens in 3D.
  const alone = !lines.length || isCut(), was = view(), title = $('site').value;
  opened++; wantBuild = false;
  if (alone) { figures = []; owed = null; show('lines'); $('site').value = name; $('secbox').classList.add('waiting'); say(`Opening ${name}`); } else { show('site'); busy('Opening'); }
  try {
    await inTurn(async () => { volumeFiles = files; await tune(alone ? saved?.import : { ...tuned, unit: 0, cell: 0 }); await setVolume(await (isSaved() ? ask('load', { file: files[0] }) : readAscii()), name, 'file'); });
    desk?.added?.(isSaved() ? 'volume' : 'grid', files); document.querySelector('[data-go=site]').disabled = false; if (!alone) return say(widened());
    if (!lines.length) { show('site'); return say(widened()); }
    openLines(lines[0].middle); if (!isSaved()) offerHow(); await drawMap(); await gridSea(); if (!val('slice')) $('slice').value = 0.3; slice(); say(''); await settle(); if (volume.info.unsure) say(widened());
  } catch (e) { show(was); $('site').value = title; throw e; } finally { busy(); $('secbox').classList.toggle('waiting', !!now && !now.image); }
});
const isSaved = () => /\.sbpv$/i.test(volumeFiles[0]?.name), readAscii = () => ask('ascii', { files: volumeFiles, unit: tuned.unit, cell: tuned.cell, pick: tuned.pick / 100 });
async function setVolume(info, name, source, key, again) {
  await siteCode(); if (!site) { site = makeSite($('gl'), $('site3d'), { names: () => [...inSite([...tapes.filter(t => !t.hide), ...looseTapes()]), ...looseLabels()], labelled: () => $('s-show').value !== 'none', drawn: () => siteNames?.() }); site.loose = () => looseTapes(); site.setTapes(tapesSeen()); siteNames = makeLabels($('site3d'), $('busy'), () => $('s-show').value !== 'none' ? site.spots($('gl').clientWidth, $('gl').clientHeight) : [], toLabel, labelMenu, () => { const e = $('legend'); return [[e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight]]; }); } const fresh = !volume || volume.name !== name; volume = { info, source, name, key, step: again && volume.step }; const own = source === 'lines';
  volume.bed = new Float32Array(await ask('bed')); if (!own && (!lines.length || isCut())) { if (again) for (const l of lines) Object.assign(l, { dz: info.dz, samples: Math.ceil(info.to / info.dz), pings: Math.max(50, Math.ceil(l.length / info.cell * 2)) }); else cutUp(); } site.setHome(key && key === stock?.key ? stock.view : null); site.setVolume(info, volume.bed);
  $('s-fencebox').hidden = $('linekeys').hidden = !sectioned(); if (!own) $('s-fence').checked = false;
  weak = 256; hist = new Uint32Array(await ask('histogram', { top: DEEP[0], bottom: DEEP[1] })); refined = ''; full = false;
  if (fresh) chosen = false;
  const b = new Uint32Array(await ask('histogram', { top: 0.15, bottom: val('v-bottom') })); let sum = 0; for (let i = 1; i < 256; i++) sum += b[i];
  lost = own && $('f-way').value !== 'none' && sum ? b[1] / sum : 0; $('lost').hidden = lost < 0.5; $('lost').textContent = `These filters leave ${Math.floor(lost * 100)}% of the readings below the bed too weak to draw, even with Hide weak at its lowest. Unprocessed keeps the most.`;
  if (!chosen) { chosen = keepLevel != null && !stock; $('v-level').value = keepLevel ?? (stock && $('f-way').value === 'report' ? stock.level : suited() ?? 0.3); suit.due = !chosen && !stock && !now?.ref; keepLevel = null; }
  await reach(limits().level);
  await seaIn3D(); about(); showFence(); cut(); slice();
}
// Hide weak suits itself to each volume until it is moved by hand.
let chosen = false, lost = 0;
/** The level that hides what is under a quarter of the strong echoes on the line in view, as the sections did before there was a 3D. Raised if that would draw over 12 million points. */
function suited() {
  const g = volume.info.log; if (!g || !now?.ref || !hist) return null; let k = 2, n = 0, i = 256; while (k < 255 && cutAt(g, k) < now.ref / 4) k++;
  while (i > k && (n += hist[--i]) < 12e6); return Math.max(k, i) / 255;
}
/** Does that once the first section has arrived, where the 3D came first. */
function suit() { if (!suit.due || chosen || !volume || !now?.ref) return; suit.due = false; $('v-level').value = suited() ?? val('v-level'); matchWeak(); reach(limits().level).then(cut); }
/** Both sliders are one setting. */
function matchWeak() {
  if (matchWeak.at === volume && matchWeak.was === $('v-level').value) return; matchWeak.at = volume; matchWeak.was = $('v-level').value;
  $('floor').disabled = !volume; $('floor').value = $('v-level').value; for (const id of ['floor', 'v-level']) $(id).nextElementSibling.textContent = `${Math.round(val('v-level') * 100)}%`; paint(); showFence();
}
$('v-level').addEventListener('input', () => { chosen = true; matchWeak(); });
$('floor').addEventListener('input', () => { $('v-level').value = $('floor').value; $('v-level').dispatchEvent(new Event('input')); });
for (const id of ['floor', 'v-level']) $(id).addEventListener('change', () => { if (lost >= 0.5 && val('v-level') < 0.02) say(`The filters hide ${Math.floor(lost * 100)}%`); });
// Every point can be drawn. They are fetched strongest first, down to where Hide weak is set, and further as it is lowered.
/** Depths below the bed that can be shown, m, as far as the From and To sliders go. */
const DEEP = [-1, 4];
let hist = null, weak = 256, full = false, reaching = Promise.resolve();
const BATCH = 8e6, millions = n => (n / 1e6).toFixed(n < 1e7 ? 1 : 0);
const reach = level => reaching = reaching.catch(() => {}).then(async () => {
  if (!hist) return;
  const v = volume, all = hist, count = (a, b) => { let n = 0; for (let i = a; i < b; i++) n += all[i]; return n; }, goal = count(level, 256), big = goal - count(weak, 256) > BATCH;
  while (weak > level && !full && v === volume && all === hist) {
    let to = weak, n = 0; while (to > level && (!n || n + all[to - 1] <= BATCH)) n += all[--to];
    let room; try { room = site.addPoints(await ask('base', { from: to, to: weak, first: weak === 256 ? 1 : 0 })); } catch { room = false; }
    if (!room) { full = true; return say(`This computer ran out of memory at ${millions(count(weak, 256))} of ${millions(goal)} million points. Raise Hide weak, or use fewer lines or larger boxes.`, true); }
    weak = to; if (big) say(weak > level ? `Drawing ${millions(count(weak, 256))} of ${millions(goal)} million points` : '');
  }
});
/** A warning when the voxels had to be larger than asked for. */
function widened() { const i = volume?.info, size = v => v < 1 ? `${Math.round(v * 100)} cm` : `${+v.toFixed(1)} m`; return i?.asked && i.cell > i.asked * 1.01 ? `Too big for ${size(i.asked)} boxes, so these are ${size(i.cell)}.` : i?.unsure ? `Depths read as ${i.unit < 0.05 ? 'centimetres' : 'decimetres'}, ${+i.from.toFixed(1)} to ${+i.to.toFixed(1)} m. If they are in metres, change Units in Processing.` : ''; }
function about() {
  const i = volume.info, own = i.pings > 0, wide = widened();
  $('coarse').hidden = !wide; $('coarse').textContent = wide && own ? `${wide} For finer ones, untick some lines, or zoom the map in and set Area to Map view.` : wide;
  $('volinfo').textContent = [`${(i.nx * i.cell).toFixed(0)} × ${(i.ny * i.cell).toFixed(0)} m, ${Math.round(i.cell * 100)} cm boxes.`, own ? `${i.pings.toLocaleString()} pings.` : '', i.bed_agreement_cm != null ? `Crossing lines agree on the bed to ${i.bed_agreement_cm} cm.` : '', i.note ? `${i.note[0].toUpperCase()}${i.note.slice(1)}.` : '', volume.seaNote].filter(Boolean).join(' ');
}
function limits() { const top = val('v-top'); return { level: Math.max(2, Math.round(val('v-level') * 255)), top, bottom: Math.max(top + 0.05, val('v-bottom')) }; }
/** Instant part of a cut, done by the graphics card. */
function cut() {
  if (!volume) return; const l = limits(), n = val('v-speck');
  site.show({ points: $('s-points').checked, surface: $('s-surface').checked, bed: $('s-bed').checked, sea: $('s-sea').checked && !$('s-seabox').hidden, fence: $('s-fence').checked, photo: $('s-photo').checked && !$('s-photobox').hidden, photoOpacity: val('g-opacity') });
  byDepth = $('v-colour').value === 'depth' || ($('s-surface').checked && !$('s-points').checked);
  site.style({ from: l.level, level: (l.level - 1) / 254 - 1e-4, tint: tint(l), deep: tint(l, true), top: l.top - 1e-3, bottom: l.bottom + 1e-3, speck: n, stretch: val('v-stretch'), size: val('v-size'), opacity: val('v-opacity'), palette: $('v-palette').value, by: $('v-colour').value });
  site.seaStyle({ shape: $('m-shape').value, opacity: val('m-opacity'), nudge: val('m-nudge') });
  tell(l, n); refine(); overhead(); tellHow();
}
/** The satellite photo at 0 m, half as wide again as the site. Fetched once it is asked for. */
let over = '';
const overhead = latest(async () => {
  const can = !!volume && !!fit && !(isCut() && local), was = $('s-photobox').hidden; $('s-photobox').hidden = !can; if (can === was) cutSoon();
  if (!can || !$('s-photo').checked || view() !== 'site') return;
  const { area: a, nx, ny, cell } = volume.info, [e, n, w, h] = [(a[0] + a[2]) / 2, (a[1] + a[3]) / 2, nx * cell * 1.5, ny * cell * 1.5], at = [[-1, 1], [1, 1], [-1, -1]].map(([x, y]) => fit.ll(e + x * w / 2, n + y * h / 2)), k = JSON.stringify([at, w, h]); if (over === k) return;
  over = k; site.setPhoto(null); const p = await photoOver(...at); if (p) site.setPhoto(p, w, h); else { over = ''; say('Could not load the satellite photo', true); }
});
/** Slower part: which bodies are specks, and the surfaces. */
let refined = '';
const refine = latest(async () => {
  const l = limits(); await reach(l.level); const k = JSON.stringify([volume.key, volume.name, l]); if (refined !== k) refined = site.setBodies(await ask('bodies', l)) ? k : '';
  const d = JSON.stringify([volume.key, volume.name, l.top, l.bottom]); if (spread.k !== d) { spread = { k: d, h: new Uint32Array(await ask('histogram', l)) }; paintKey(); }
  if ($('s-surface').checked) { const q = `${JSON.stringify([volume.key, volume.name, l])} ${val('v-speck')}`; if (volume.meshKey !== q) { const m = await ask('surface', { ...l, speck: 2 ** val('v-speck') }); site.setSurface(m); volume.meshKey = q; } }
});
const cm = v => `${Math.round(v * 100)} cm`;
function bar(palette, shift = t => t) { const c = document.createElement('canvas'); c.width = 256; c.height = 1; const g = c.getContext('2d'); for (let i = 0; i < 256; i++) { g.fillStyle = `rgb(${colour(palette, shift(i / 255)).map(Math.round)})`; g.fillRect(i, 0, 1, 1); } return c; }
function paintSeaKey() {
  if (!volume.seaRange) return; const p = $('m-palette').value, k = `${p} ${volume.seaRange}`; if (paintSeaKey.k === k) return; paintSeaKey.k = k;
  const d = document.createElement('div'); d.append(...[`${volume.seaRange[0].toFixed(1)} m`, 'Multibeam', `${volume.seaRange[1].toFixed(1)} m`].map(t => Object.assign(document.createElement('span'), { textContent: t }))); $('seakey').replaceChildren(bar(palettes[p === 'grey' ? 'greyOnBlack' : p]), d);
}
function tell(l, n) {
  matchWeak();
  for (const [id, t] of [['v-top', cm(l.top)], ['v-bottom', cm(l.bottom)], ['v-speck', n ? `<${2 ** n}` : 'off'], ['v-stretch', `${val('v-stretch')}×`], ['v-size', `${val('v-size')}×`], ['v-opacity', `${Math.round(val('v-opacity') * 100)}%`], ['m-opacity', `${Math.round(val('m-opacity') * 100)}%`], ['m-nudge', cm(val('m-nudge'))], ['g-opacity', `${Math.round(val('g-opacity') * 100)}%`]]) $(id).nextElementSibling.textContent = t;
  const photo = $('s-photo').checked && !$('s-photobox').hidden; $('g-more').hidden = $('g-credit').hidden = !photo;
  const seen = !$('s-seabox').hidden, on = seen && $('s-sea').checked; $('m-quick').hidden = !on; $('m-more').hidden = !seen; $('seakey').hidden = !on; if (on) paintSeaKey();
  const p = $('v-palette').value, only = $('s-surface').checked && !$('s-points').checked, depth = $('v-colour').value === 'depth' || only; $('v-colour').disabled = only; $('volname').textContent = $('s-fence').checked && now ? `${volume.name}, ${called(now)}` : volume.name;
  paintKey();
}
// The colour bar. Its two ends set which strengths, or depths, the palette runs between. They hide nothing.
// Until one is dragged it follows what is showing. Behind the bar is how much there is of each strength.
let byDepth = false, spread = { k: '', h: null };
const ENDS = [['c-low', 'v-c0', 'v-d0'], ['c-high', 'v-c1', 'v-d1']];
const onBar = v => byDepth ? (v - DEEP[0]) / (DEEP[1] - DEEP[0]) : v;
/** Where the palette starts and ends, as strength 0 to 1 or metres below the bed. */
function tint(l = limits(), deep = byDepth) {
  const set = ENDS.map(e => $(e[deep ? 2 : 1]).value), auto = deep ? [l.top, l.bottom] : [val('v-level'), 1], [a, b] = set.map((v, i) => v === '' ? auto[i] : +v), least = deep ? 0.1 : 0.02;
  return set[0] === '' ? [Math.min(a, b - least), b] : [a, Math.max(b, a + least)];
}
function paintKey() {
  const l = limits(), p = $('v-palette').value, pal = palettes[p === 'grey' ? 'greyOnBlack' : p], ends = tint(l), [a, b] = ends.map(onBar);
  const c = $('ramp'), g = c.getContext('2d'), W = c.width, H = c.height, h = !byDepth && spread.h, most = h ? Math.log1p(h.slice(2).reduce((m, v) => Math.max(m, v), 1)) : 1; g.clearRect(0, 0, W, H);
  for (let x = 0; x < W; x++) {
    const t = x / (W - 1), n = h ? Math.log1p(h[Math.max(2, Math.round(t * 255))]) / most : 0;
    g.fillStyle = `rgb(${colour(pal, onBlack(Math.min(1, Math.max(0, (t - a) / (b - a))))).map(Math.round)})`; g.fillRect(x, H - 8, 1, 8);
    if (h) { g.globalAlpha = t < val('v-level') ? 0.15 : 0.6; g.fillRect(x, (H - 10) * (1 - n), 1, (H - 10) * n); g.globalAlpha = 1; }
  }
  const say = v => byDepth ? cm(v) : `${Math.round(v * 100)}%`; ENDS.forEach(([e], i) => { $(e).value = onBar(ends[i]); $(e).setAttribute('aria-valuetext', say(ends[i])); });
  const [x, y, z] = $('ends').children; x.textContent = say(ends[0]); y.textContent = byDepth ? 'below bed' : 'strength'; z.textContent = say(ends[1]);
}
for (const [i, [end, ...to]] of ENDS.entries()) $(end).addEventListener('input', () => {
  const other = +$(ENDS[1 - i][0]).value, v = i ? Math.max(+$(end).value, other + 0.03) : Math.min(+$(end).value, other - 0.03); $(to[+byDepth]).value = byDepth ? DEEP[0] + v * (DEEP[1] - DEEP[0]) : v; cutSoon();
});
$('c-fit').onclick = () => {
  if (volume) cut(); const r = volume && site.inView(byDepth); if (!r) return say('Too few points on screen to fit the colours to');
  ENDS.forEach((e, i) => { $(e[byDepth ? 2 : 1]).value = r[i]; }); cutSoon();
};
$('key').addEventListener('dblclick', () => { for (const [, ...to] of ENDS) $(to[+byDepth]).value = ''; cutSoon(); });
const cutSoon = frameOnce(cut);
for (const id of ['v-level', 'v-top', 'v-bottom', 'v-speck', 'v-stretch', 'v-size', 'v-opacity', 'v-colour', 'v-palette', 'm-shape', 'm-opacity', 'm-nudge', 's-points', 's-surface', 's-bed', 's-sea', 's-photo', 'g-opacity']) $(id).addEventListener('input', cutSoon);
$('s-fence').addEventListener('input', () => { showFence(); cutSoon(); });
/** The current line as a curtain in the 3D. */
const putFence = () => {
  if (!site || !sectioned() || !$('s-fence').checked || !now?.image || !home || view() !== 'site') return;
  const c = document.createElement('canvas'); c.width = now.image.cols; c.height = 400; const o = options(now, 1, true); drawSection(c, now.image, o); site.setFence(now.path, c, o.from, o.to); $('volname').textContent = `${volume.name}, ${called(now)}`;
}, showFence = frameOnce(putFence);
$('v-top-view').onclick = () => site?.view('top', true); $('v-side-view').onclick = () => site?.view('side', true); $('v-reset').onclick = () => site?.view('home', true);
$('v-save').onclick = attempt(async () => download(URL.createObjectURL(new Blob([await ask('save')])), `${slug(volume.name)}.sbpv`));

// ---- processing ------------------------------------------------------------
/** What is on show: raw lines, an ASCII export or a saved volume. */
const kind = () => volume?.source === 'file' && (!lines.length || isCut() || view() === 'site') ? (isSaved() ? 'saved' : 'ascii') : 'raw';
/** How deep the bed is in the middle, where that is close enough to the transducer to be the outgoing pulse. */
function shallow() { const top = Math.max(0.7, ...lines.filter(l => l.on && l.start <= 2).map(l => l.start + 0.3)); if (!volume.bed) return 0; if (volume.middle == null) { const b = volume.bed.filter(Number.isFinite).sort(); volume.middle = b[b.length >> 1] ?? 0; } return volume.middle > 0 && volume.middle < top ? volume.middle : 0; }
function facts() {
  const k = kind(), i = k === 'raw' && volume?.source !== 'lines' ? null : volume?.info, on = k === 'raw' ? lines.filter(l => l.on) : [], f = filters(), pings = on.reduce((a, l) => a + l.pings, 0), kinds = v => [...new Set(v)].sort((a, b) => a - b).join(', ');
  return {
    kind: k, info: i, ahead: tuned.ahead, right: tuned.right, fits: stock?.offset, example: !!example, palette: $('palette').value, files: k === 'raw' ? on.length : volumeFiles.length, pings, high: +val('hf'), khz: kinds(on.map(l => (val('hf') ? l.hf : l.lf) / 1000)), corrected: on.some(l => l.corrected), start: kinds(on.map(l => l.start)), sound: kinds(on.map(l => tuned.sound || l.sound)), fileSound: kinds(on.map(l => l.sound)), soundSet: !!tuned.sound, days: [...new Set(on.map(l => l.date).filter(d => /^\d\d\.\d\d\.\d{4}$/.test(d)))].sort((a, b) => a.split('.').reverse().join('').localeCompare(b.split('.').reverse().join(''))), bright: ['magma', 'viridis', 'grey'].includes($('v-palette').value),
    lost: on.reduce((a, l) => a + (l.lost || 0), 0), bare: on.reduce((a, l) => a + (l.no_height || 0), 0), partial: on.filter(l => l.partial).length, blunt: !!f[9] && on.some(l => { const c = Math.round(l.rate / l.lf); return !(c >= 3 && c < 200); }), unread: i?.unread || 0, rtk: Math.round(on.reduce((a, l) => a + l.rtk * l.pings, 0) / Math.max(1, pings)), filters: { band: f[1] ? [f[0], f[1]] : null, ringing: f[2], spike: f[3], stack: f[4], noise: f[5], agc: f[7], median: f[8], rise: !!f[9], cut: f[10], gain: f[6], water: f[11], swell: f[12], multiples: f[13] },
    way: $('f-way').value, colour: `${$('palette').value !== 'report15' ? `Full colour is the 97th percentile of the line's strength` : $('f-way').value === 'report' && k === 'raw' ? 'The 15 colours change at the same strengths as in the report\'s Applecross sections' : 'The report\'s 15 colours, scaled to the 97th percentile of the line\'s strength'}${val('gain') ? `, ${val('gain') > 0 ? '÷' : '×'} ${(10 ** Math.abs(val('gain'))).toFixed(1)}` : ''}${$('palette').value !== 'report15' ? ', or twice the weakest shown if that is higher' : ''}. Echoes under ${Math.round(val('v-level') * 100)}% on the 3D's strength scale are hidden.`,
    area: i && `${(i.nx * i.cell).toFixed(0)} × ${(i.ny * i.cell).toFixed(0)} m`, from: i?.from, to: i?.to, cell: i?.cell ?? val('b-cell'), asked: i?.asked ?? val('b-cell'), matched: k === 'raw' && tuned.level ? matched : null, lowest: Math.max(0, ...on.map(l => Math.abs(l.lower))), dz: i?.dz ?? 0.02, reach: i?.reach ?? val('b-reach'), pick: i?.pick ? Math.round(i.pick * 100) : tuned.pick, agree: i?.bed_agreement_cm,
    shallow: k === 'raw' && i && !on.some(l => l.corrected || l.start > 2) && shallow(), unit: tuned.unit, zone: zoneNow(), zoneSet: isCut() || !lines.length, loose: on.filter(l => l.loose).length, seaWay, note: i?.note ? `${i.note[0].toUpperCase()}${i.note.slice(1)}.` : '', sections: isCut(), tracks: !!i?.tracks, step: volume?.step, top: val('v-top'), bottom: val('v-bottom'), level: Math.round(val('v-level') * 100), tint: tint().map(v => byDepth ? cm(v) : `${Math.round(v * 100)}%`), byDepth, speck: val('v-speck') && 2 ** val('v-speck'),
    photo: !$('g-credit').hidden, sea: (i && volume.sea?.cell) || seaMap?.cell || 0, lift: i && volume.sea ? lift + val('m-nudge') : null,
  };
}
/** The steps in the panel. Only what has changed is touched, so a control in use is left alone. */
const tellHow = frameOnce(() => {
  if (view() === 'start') return openHow(false); nameWay(); if ($('how').hidden) return;
  $('use-offset').hidden = !stock?.offset || (tuned.ahead === stock.offset[0] && tuned.right === stock.offset[1]); if (stock?.offset) $('use-offset').textContent = `Use ${stock.offset[0]} and ${stock.offset[1]} m`;
  const f = facts(), steps = methods(f), ol = $('how').querySelector('ol'); $('way').hidden = f.kind !== 'raw'; $('how-again').hidden = f.kind === 'saved'; all('[data-tune=sound]')[0].placeholder = f.fileSound || '';
  if (JSON.stringify(steps.map(s => [s.title, s.part])) !== tellHow.k) { tellHow.k = JSON.stringify(steps.map(s => [s.title, s.part])); $('parts').append(...ol.querySelectorAll('[id^=p-]')); ol.replaceChildren(...steps.map(howStep)); }
  steps.forEach((s, i) => { const li = ol.children[i], k = JSON.stringify([s.text, s.ref]); if (li.k === k) return; li.k = k; li.children[1].textContent = s.text; li.querySelector('.refs')?.remove(); if (s.ref) li.append(cite(s.ref)); });
});
const REPORT = 'https://winwellfoundation.org/wp-content/uploads/2026/02/4-Barges-Project-Final-Report.pdf';
function howStep(s) {
  const li = document.createElement('li'), b = document.createElement('b'); b.textContent = s.title; li.append(b, document.createElement('p')); if (s.part) li.append($(s.part)); return li;
}
function cite([what, page]) {
  const r = document.createElement('p'); r.className = 'refs'; r.append('As in ', Object.assign(document.createElement('a'), { href: `${REPORT}#page=${page}`, target: '_blank', rel: 'noopener', textContent: `Winton & Morrison 2025, p. ${page}`, title: 'Winton, T. & Morrison, P. 2025. Subsurface Acoustic Surveys of Swan and Canning River Shipwrecks. Winwell Foundation, for the Heritage Council of Western Australia.' }), `: ${what}`); return r;
}
/** Settings that need the files read again: sound speed, band, bed threshold, units. */
const retune = latest(async () => {
  const t = { ...tuned }, low = all('[data-tune=low]')[0], high = all('[data-tune=high]')[0]; high.setCustomValidity(+(high.value || START.high) > +(low.value || START.low) ? '' : 'This needs to be the higher number');
  for (const e of all('[data-tune]')) if (e.reportValidity()) t[e.dataset.tune] = +e.value || START[e.dataset.tune]; else return;
  if (Object.keys(START).some(k => t[k] !== tuned[k])) await importAgain(t);
});
for (const e of all('[data-tune]')) e.addEventListener('change', retune);
$('use-offset').onclick = () => { const [a, r] = stock.offset; all('[data-tune=ahead]')[0].value = a; all('[data-tune=right]')[0].value = r; retune(); };
const howOn = () => document.body.classList.contains('how');
function openHow(on, still = false) {
  const e = $('how'); if (on === howOn()) return; if (on) bars.sheet(false); e.style.top = `${document.querySelector('header').offsetHeight}px`; $('how-open').setAttribute('aria-expanded', on);
  // It slides, so it stays on the page until it is out of sight.
  if (on) { e.hidden = false; tellHow(); e.offsetWidth; } document.body.classList.toggle('still', still); document.body.classList.toggle('how', on);
  if (!on) Promise.allSettled(e.getAnimations().map(a => a.finished)).then(() => { if (!howOn()) e.hidden = true; });
}
/** Opens the panel the first time files are dropped in, where there is room for it. It does not slide then, so the map fits the space it ends up with. */
let offered = false;
function offerHow() { if (!offered && !phone.matches && innerWidth > 700) openHow(true, true); offered = true; }
$('how-open').onclick = () => openHow(!howOn()); $('how-close').onclick = () => { openHow(false); $('how-open').focus(); };
$('how').onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); openHow(false); $('how-open').focus(); } };
$('how').querySelector('form').onsubmit = e => e.preventDefault();
const bars = makePhone({ step, changed: () => { map?.resize(); paint(); }, closeHow: () => openHow(false) }); pinch($('sec'), true); pinch($('save-stage'));
$('how-reset').onclick = attempt(async () => {
  chosen = false; $('hf').value = 0; $('b-cell').value = 0.1; $('b-reach').value = 0.6; $('b-area').value = stock ? 'site' : 'all'; if (Object.keys(START).some(k => tuned[k] !== base()[k])) await importAgain(base()); setWay(startWay()); $('hf').dispatchEvent(new Event('input')); if (view() === 'site') ensureVolume();
});
/** Reads the same files again with other settings. Labels, measurements and zooms stay with the echoes they were put on. */
async function importAgain(t) {
  const k = kind(), was = tuned, key = filterKey(), tidy = v => Math.abs(v - Math.round(v * 100) / 100) < 1e-5 ? Math.round(v * 100) / 100 : v; if (k === 'saved') return;
  const move = (l, f) => { for (const p of [...l.labels.flatMap(q => q.at ? [q, q.at] : [q]), ...l.measures.flatMap(q => [q.a, q.b])]) p.d = f(p.d); if (l.crop) { l.crop.from = tidy(f(l.crop.from)); l.crop.to = tidy(f(l.crop.to)); } if (l === now && home) home = home.map(d => tidy(f(d))); };
  say('Reading again');
  try {
    await tune(t);
    if (k === 'ascii') {
      if (view() === 'site') busy('Reading again'); const unit = volume.info.unit || 1; let info; try { info = await readAscii(); } catch (e) { await tune(was); throw e; }
      if (isCut()) { for (const l of lines) move(l, d => d * info.unit / unit); tapes = tapes.map(t => atDepth(t, info.unit / unit)); showTapes(); }
      await setVolume(info, volume.name, 'file', undefined, true);
    } else {
      crossMap = null; for (const l of lines) seat(l); paintTracks(); paintNow(); await rematch();
    }
    for (const l of lines) { l.under = l.refKey = null; if (filterKey() !== key) l.image = l.asked = l.close = null; }
    say(''); if (lines.length) { listLines(); pick(now); slice(); } if (k === 'raw') { if (view() === 'site') ensureVolume(); else { wantBuild = true; pump(); } }
  } finally { busy(); showTuned(); }
}

// ---- keys ---------------------------------------------------------------
addEventListener('keydown', e => {
  if (!e.target.matches) return;
  if (e.key === 'Escape' && view() === 'lines' && !e.target.matches('input')) { if (drawing) setDrawing(false); else if (carried) carry(null, true); else if (anchor) hang(null); else if (draft) { draft = null; paint(); } else if (tool) setTool(''); else if (now?.crop) crop(null); }
  if (/^l$/i.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !document.querySelector('dialog[open]') && !e.target.matches('select, textarea, [contenteditable], input:not([type=range]):not([type=checkbox])')) return flipLabels();
  if (e.metaKey || e.ctrlKey || e.altKey || !/^Arrow/.test(e.key) || e.target.matches('select, input:not([type=range]):not([type=checkbox]):not([type=file])') || e.target.matches('input[type=range]:focus-visible')) return;
  const by = /Down|Right/.test(e.key) ? 1 : -1;
  if (view() === 'lines') { e.preventDefault(); step(by); }
  if (view() === 'site' && volume) {
    e.preventDefault();
    if (/Up|Down/.test(e.key)) { $('v-top').value = val('v-top') + by * 0.05; if (val('v-bottom') < val('v-top') + 0.1) $('v-bottom').value = val('v-top') + 0.1; cutSoon(); }
    else if (sectioned()) { if (!$('s-fence').checked) { $('s-fence').checked = true; showFence(); cutSoon(); } else step(by); }
  }
});
// A slider keeps the arrow keys only if it was reached with the keyboard.
addEventListener('pointerup', e => { if (e.target.matches?.('input[type=range], input[type=checkbox]')) e.target.blur(); });
// After a choice of labels, the arrow keys go back to stepping through lines.
for (const id of ['l-show', 'm-show', 's-show']) $(id).addEventListener('change', () => $(id).blur());

// ---- examples -----------------------------------------------------------
// The same version stamp as the code, so a browser never pairs new code with an old list.
const stamp = new URL(import.meta.url).search;
const there = p => ({ url: new URL(`examples/${p}`, location.href).href });
/** Opens straight away from small files. Each line's own data arrives when it is needed. */
async function openExample(x) {
  $('source').hidden = false; const [list, named] = await Promise.all([small(there(x.lines).url + stamp), small(there(x.labels).url + stamp)]);
  await tune({ ahead: x.offset[0], right: x.offset[1], level: x.matched ? 1 : 0 }); $('site').value = x.name; home = x.depths; $('hf').options[1].disabled = !!x.low; early = true;
  try {
    lines.push(...list.map(({ file, ...m }, i) => makeLine(i + 1, file, there(`${x.folder}/${file}`), m))); example = x.name; if (x.matched) { matched = x.matched; for (const l of lines) redepth(l, l.known); } for (const l of lines) Object.assign(l, marksIn(named.lines[stem(l.name)] || {}), { ready: readyAt(x, l.name) }); figures.push(...named.figures.map(f => readFigure({ ...named.shared, ...f })).filter(Boolean)); kept = work();
    // Its 3D comes ready made for the ground around the wreck, at its own settings.
    $('b-area').prepend(new Option(x.wreck, 'site')); stock = { file: there(x.volume + stamp), area: x.area, view: x.view, log: x.log, offset: x.offset, matched: x.matched };
    setWay('report'); setAll({ ...x.settings, 'b-area': 'site' }); stock.level = x.settings['v-level']; stock.filters = filterKey();
    openLines(x.start); document.body.classList.remove('opening'); say(''); stock.key = volumeKey();
    const seen = readSea(there(x.seabed + stamp));
    await drawMap(); $('mapwrap').classList.remove('waiting'); await seen; await gridSea();
  } finally { early = false; pump(); }
  await settle(); ensureVolume();
}
const readyAt = (x, name) => there(`${x.folder}/sections/${stem(name)}.gz${stamp}`).url;
setWay(startWay()); showTuned(); window.started = true;
// The buttons are part of the page, so it appears all at once. One pressed before this code arrived is disabled, and opens now.
listed = small(there(`index.json${stamp}`).url); listed.catch(() => {});
for (const b of $('examples').children) {
  b.onclick = async () => {
    b.disabled = true; opening(b);
    try { await openExample((await listed).find(x => x.name === b.textContent)); }
    catch (e) { console.error(e); say(e.message, true); if (!lines.length) { show('start'); $('source').hidden = true; } } finally { b.disabled = false; document.body.classList.remove('opening'); $('mapwrap').classList.remove('waiting'); }
  };
  if (b.disabled) b.onclick();
}
// A workspace carried over from a survey that was closed for it.
try { const t = sessionStorage.getItem('workspace'); sessionStorage.removeItem('workspace'); if (t) { readWorkspace(t); addFiles([]); } } catch (e) { console.error(e); }
// What comes next is fetched while the first page is read, smallest first.
(async () => {
  for (const x of await listed) await Promise.all([small(there(x.lines).url + stamp), small(there(x.labels).url + stamp), small(readyAt(x, `${x.first}.sbpk`), 'blob')]);
  await fetch(`sbp.wasm${stamp}`).then(r => r.blob()); await mapCode(); await siteCode();
})().catch(() => {});
if (window.__TAURI__) {
  const { makeDesk } = await import('./desktop.js');
  desk = makeDesk({ addFiles, addSea: attempt(async f => { await addSea(f); askFor(false); }), say, unsaved, site: siteName, lines: () => lines.length, busy: () => loads > 0, kept: () => { kept = work(); }, workspace: () => JSON.stringify(workspace(), null, 1),
    ready: () => !!now && !saved && !loads && !document.body.classList.contains('opening'), inUse: () => [...new Set([...lines.map(l => l.file), ...volumeFiles, seaFile].map(f => f?.id).filter(Number.isInteger))] });
  await desk.start();
}
