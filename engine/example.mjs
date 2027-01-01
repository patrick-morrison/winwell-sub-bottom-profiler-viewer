// Makes an example's files ahead of time at its usual settings, so it opens quickly: how deep each line lies, every section, and the 3D.
// Run after changing the engine or the example's settings:
//   node engine/example.mjs applecross [folder to write to instead]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url), at = p => new URL(p, root), name = process.argv[2];
const x = (await WebAssembly.instantiate(await readFile(at('sbp.wasm')))).instance.exports, example = JSON.parse(await readFile(at('examples/index.json'))).find(e => e.folder === name);
const to = process.argv[3] || fileURLToPath(at(`examples/${name}`)); await mkdir(`${to}/sections`, { recursive: true });
const put = b => { const p = x.alloc(b.length); new Uint8Array(x.memory.buffer, p, b.length).set(b); return p; }, nums = v => put(new Uint8Array(new Float64Array(v).buffer));
const out = ok => { const b = x.memory.buffer.slice(x.out_ptr(), x.out_ptr() + x.out_len()); if (!ok) throw new Error(new TextDecoder().decode(b)); return new Uint8Array(b); };
// The Four Barges settings: band, ringing, spikes, stack, noise, gain, even out, median, sharpen, threshold, water, swell and repeats.
const filters = [5, 15, 0, 0, 1, 0, 0, 0, 3, 1, 0.05, 0, 0, 0], lines = JSON.parse(await readFile(at(`examples/${name}/lines.json`))); let total = 0;
const open = async ({ file }) => { let b = await readFile(at(`examples/${name}/${file}`)); if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b); return JSON.parse(new TextDecoder().decode(out(x.open(put(b), b.length)))); };
x.tune(0); x.offset(...example.offset);

const traces = [];
for (const l of lines) {
  // What the list says about a line comes from the engine too, in the order it is already in.
  const d = await open(l); for (const k of Object.keys(l)) if (k in d) l[k] = d[k];
  traces.push(out(x.trace()));
  const made = gzipSync(out(x.section(nums(filters), 0, Math.min(1200, l.pings), 0, 1)), { level: 9 });
  await writeFile(`${to}/sections/${l.file.replace(/\.\w+$/, '')}.gz`, made); total += made.length;
}
const all = Buffer.concat([Buffer.from(new Uint32Array([lines.length, ...traces.map(t => t.length)]).buffer), ...traces]);
const low = [...new Float64Array(out(x.shifts(put(all), all.length)).buffer)], matched = low.splice(-3, 3).slice(0, 2).map(v => +v.toFixed(4)); low.forEach((v, i) => { low[i] = v || 0; });
lines.forEach((l, i) => { l.lower = example.matched ? +low[i].toFixed(4) : 0; });
await writeFile(`${to}/lines.json`, JSON.stringify(lines));

// From 6 to 9 m or whatever the example shows, with voxels of 10 cm by 2 cm and gaps of 60 cm filled.
const spec = [0.1, 0.02, 0.6, ...example.depths, ...example.area, 0.4]; out(x.grid_begin(nums(spec)));
for (const [i, l] of lines.entries()) { await open(l); out(x.grid_add(nums(filters), 0, i, l.lower)); }
const rows = out(x.grid_rows()).length / 4, share = out(x.grid_share(0, rows)); out(x.grid_begin(nums(spec))); out(x.grid_take(put(share), share.length));
const ranges = out(x.grid_spread(0, rows)), part = out(x.grid_fill(put(ranges), ranges.length, 0, rows)), columns = x.out_split();
const names = lines.map(l => l.file.replace(/\.\w+$/, '')), [ahead, right] = example.offset;
const more = new TextEncoder().encode(`, lines matched in depth, ${[...new Set(lines.map(l => l.sound))].join(' and ')} m/s, transducer ${ahead} m ahead of and ${right} m to starboard of the GPS antenna, depths below the transducer, UTM zone 50 S, ${names.length} files from ${names[0]} to ${names.at(-1)}, made with engine/example.mjs`);
out(x.grid_begin(nums(spec))); out(x.grid_part(put(part), part.length, columns)); const info = JSON.parse(new TextDecoder().decode(out(x.grid_join(nums(filters), 0, put(ranges), ranges.length, put(more), more.length))));
await writeFile(`${to}/volume.sbpv.gz`, gzipSync(out(x.save()), { level: 9 }));
console.log(`${(total / 1e6).toFixed(1)} MB of sections. For index.json: "log": ${JSON.stringify(info.log)}, "matched": ${JSON.stringify(matched)}. Crossing lines agree to ${info.bed_agreement_cm} cm`);
