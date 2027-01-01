// Runs the Rust engine off the main thread. One request at a time, in order.
let x, current = null;
let sea = null; // multibeam points, [east, north, height] end to end
const ready = WebAssembly.instantiateStreaming(fetch(`sbp.wasm${self.location.search}`)).catch(async () => WebAssembly.instantiate(await (await fetch(`sbp.wasm${self.location.search}`)).arrayBuffer())).then(m => { x = m.instance.exports; });
const text = new TextDecoder();
const put = b => { const p = x.alloc(b.length); new Uint8Array(x.memory.buffer, p, b.length).set(b); return p; };
const nums = v => put(new Uint8Array(new Float64Array(v).buffer));
const out = () => x.memory.buffer.slice(x.out_ptr(), x.out_ptr() + x.out_len());
const go = ok => { const o = out(); if (!ok) throw new Error(text.decode(o)); return o; };
const json = b => JSON.parse(text.decode(b));
/** Bytes of a dropped file, or of one on the server given as { url }. Gzipped files are opened too. */
async function bytes(file) {
  let b;
  if (file.url) { const r = await fetch(file.url); if (!r.ok) throw new Error('Could not download that file'); b = await r.blob(); } else b = file;
  const h = new Uint8Array(await b.slice(0, 2).arrayBuffer());
  if (h[0] === 0x1f && h[1] === 0x8b) return new Uint8Array(await new Response(b.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return new Uint8Array(await b.arrayBuffer());
}
async function open({ id, file }) {
  if (current === id) return;
  current = null;
  const b = await bytes(file);
  const r = go(x.open(put(b), b.length));
  current = id;
  return r;
}
const does = {
  async add(f) { current = null; return json(await open(f)); },
  async section({ line, filters, hf, width, a = 0, b = 1 }) { await open(line); return go(x.section(nums(filters), hf, width, a, b)); },
  // A volume is built by several workers. Each begins, adds lines, then shares what the others need of them.
  // Each then takes the shares for its own strip and fills it, and one joins the strips.
  begin: ({ spec }) => { go(x.grid_begin(nums(spec))); },
  async line({ line, n, filters, hf, lower }) { await open(line); go(x.grid_add(nums(filters), hf, n, lower)); },
  // The bed along a line, and from all of those how much deeper each line lies than the rest.
  async trace({ line }) { await open(line); return go(x.trace()); },
  shifts: ({ traces }) => go(x.shifts(put(new Uint8Array(traces)), traces.byteLength)),
  rows: () => go(x.grid_rows()),
  share: ({ edges }) => edges.slice(1).map((b, i) => go(x.grid_share(edges[i], b))),
  take({ spec, shares, a, b }) { go(x.grid_begin(nums(spec))); for (const s of shares) go(x.grid_take(put(new Uint8Array(s)), s.byteLength)); return go(x.grid_spread(a, b)); },
  fill({ ranges, a, b }) { const o = go(x.grid_fill(put(new Uint8Array(ranges)), ranges.byteLength, a, b)); return { part: o, columns: x.out_split() }; },
  join({ spec, parts, ranges, filters, hf, note }) {
    go(x.grid_begin(nums(spec))); for (const p of parts) go(x.grid_part(put(new Uint8Array(p.part)), p.part.byteLength, p.columns));
    const more = new TextEncoder().encode(note);
    return json(go(x.grid_join(nums(filters), hf, put(new Uint8Array(ranges)), ranges.byteLength, put(more), more.length)));
  },
  tune({ sound, ahead, right }) { current = null; x.tune(sound); x.offset(ahead, right); },
  async ascii({ files, unit, cell, pick }) { for (const [i, f] of files.entries()) { const b = await bytes(f); go(x.ascii_add(put(b), b.length, i === 0, unit)); } return json(go(x.ascii_finish(cell, pick))); },
  async load({ file }) { const b = await bytes(file); return json(go(x.load(put(b), b.length))); },
  base: ({ from, to, first }) => go(x.base(from, to, first)),
  bodies: ({ level, top, bottom }) => go(x.bodies(level, top, bottom)),
  surface({ level, top, bottom, speck }) { const o = go(x.surface(level, top, bottom, speck)), s = x.out_split(); return { pos: o.slice(0, s), idx: o.slice(s) }; },
  bed: () => go(x.bed()), save: () => go(x.save()),
  histogram: ({ top, bottom }) => go(x.histogram(top, bottom)),
  cut: ({ path, width }) => go(x.slab(nums(path.flat()), path.length, width)),
  plan: ({ top, bottom }) => go(x.plan(top, bottom)),
};
// Multibeam: X Y Z text, kept as in the file. `up` turns its numbers into heights, so deeper is lower: 1 for heights, -1 for depths.
// Mostly negative numbers are heights below a datum. Positive ones are usually depths, but can be heights above an ellipsoid.
let up = 1;
const cells = l => (!l.includes('.') && /[;\s]/.test(l.trim()) ? l.replace(/(\d),(?=\d)/g, '$1.') : l).trim().split(/[\s,;]+/);
does.seabed = async ({ file }) => {
  const t = text.decode(await bytes(file)), v = [];
  for (const l of t.split('\n')) { const p = cells(l); if (p.length < 3) continue; const a = +p[0], b = +p[1], c = +p[2]; if (a > 1e4 && b > 1e4 && Number.isFinite(c)) v.push(a, b, c); }
  if (v.length < 30) throw new Error('Multibeam needs a text file with east, north and height in metres on each row');
  sea = new Float64Array(v); let n = 0; for (let i = 2; i < v.length; i += 3) if (v[i] > 0) n++; const positive = n > v.length / 6; up = positive ? -1 : 1; return { points: v.length / 3, positive };
};
/** Reads the multibeam's numbers the other way up. */
does.seaturn = () => { up = -up; };
/** Multibeam gridded over an area, with gaps of up to three cells filled. */
does.seagrid = ({ area: a, cell = 0.2 }) => {
  if (!sea) return null;
  const nx = Math.ceil((a[2] - a[0]) / cell) + 1, ny = Math.ceil((a[3] - a[1]) / cell) + 1; if (nx * ny > 9e6) return does.seagrid({ area: a, cell: cell * 2 });
  const s = new Float32Array(nx * ny), n = new Uint16Array(nx * ny); let hit = 0;
  for (let i = 0; i < sea.length; i += 3) { const x = Math.round((sea[i] - a[0]) / cell), y = Math.round((sea[i + 1] - a[1]) / cell); if (x < 0 || y < 0 || x >= nx || y >= ny) continue; s[y * nx + x] += up * sea[i + 2]; n[y * nx + x]++; hit++; }
  if (hit < 30) return null;
  let z = new Float32Array(nx * ny); for (let i = 0; i < z.length; i++) z[i] = n[i] ? s[i] / n[i] : NaN;
  for (let k = 0; k < 3; k++) { const q = z.slice(); for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) { const o = y * nx + x; if (z[o] === z[o]) continue; let t = 0, c = 0; for (const j of [o - 1, o + 1, o - nx, o + nx, o - nx - 1, o - nx + 1, o + nx - 1, o + nx + 1]) if (z[j] === z[j]) { t += z[j]; c++; } if (c > 2) q[o] = t / c; } z = q; }
  return { nx, ny, cell, area: a, z };
};
let queue = ready;
onmessage = ({ data: { n, what, args } }) => {
  queue = queue.then(async () => {
    try {
      const r = await does[what](args || {});
      postMessage({ n, r }, [r, r?.pos, r?.idx, r?.part, ...(Array.isArray(r) ? r : [])].filter(b => b instanceof ArrayBuffer));
    } catch (e) { postMessage({ n, error: e.message || String(e) }); }
  });
};
