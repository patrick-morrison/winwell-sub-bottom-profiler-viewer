// Makes an example's sections ahead of time at its usual settings, so each opens from a small file. Run after changing the filters:
//   node engine/sections.mjs examples/applecross
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
const folder = process.argv[2], x = (await WebAssembly.instantiate(await readFile(new URL('../sbp.wasm', import.meta.url)))).instance.exports;
const put = b => { const p = x.alloc(b.length); new Uint8Array(x.memory.buffer, p, b.length).set(b); return p; };
const out = ok => { const b = x.memory.buffer.slice(x.out_ptr(), x.out_ptr() + x.out_len()); if (!ok) throw new Error(new TextDecoder().decode(b)); return new Uint8Array(b); };
// The Four Barges settings: band, ringing, spikes, stack, noise, unused, even out, median, sharpen and threshold.
const filters = [5, 15, 0, 0, 1, 0, 0, 0, 3, 1, 0.05]; let total = 0;
await mkdir(`${folder}/sections`, { recursive: true });
for (const { file, pings } of JSON.parse(await readFile(`${folder}/lines.json`))) {
  let b = await readFile(`${folder}/${file}`); if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
  out(x.open(put(b), b.length)); const made = gzipSync(out(x.section(put(new Uint8Array(new Float64Array(filters).buffer)), 0, Math.min(1200, pings), 0, 1)), { level: 9 });
  await writeFile(`${folder}/sections/${file.replace(/\.\w+$/, '')}.gz`, made); total += made.length;
}
console.log(`${(total / 1e6).toFixed(1)} MB of sections`);
