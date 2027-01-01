// Words and settings kept inside a PNG, so that a picture can say what it is and be opened again.
const bytes = t => new TextEncoder().encode(t), RECIPE = 'winwell-sbp-figure';
/** One named part of a PNG file, with its length and checksum. */
function part(name, body) {
  const c = new Uint8Array(body.length + 12), v = new DataView(c.buffer); v.setUint32(0, body.length); c.set(bytes(name), 4); c.set(body, 8);
  let r = -1; for (const x of c.subarray(4, body.length + 8)) { r ^= x; for (let i = 0; i < 8; i++) r = r >>> 1 ^ (r & 1 ? 0xedb88320 : 0); } v.setUint32(body.length + 8, ~r >>> 0); return c;
}
/** Adds the resolution to a PNG, so Word and others place it at its real size, its caption, and the settings that made it if there are any. */
export async function finish(blob, dpi, recipe, about, version) {
  const b = new Uint8Array(await blob.arrayBuffer()), size = new Uint8Array(9), v = new DataView(size.buffer), n = Math.round(dpi / 0.0254); v.setUint32(0, n); v.setUint32(4, n); size[8] = 1;
  return new Blob([b.subarray(0, 33), part('pHYs', size), ...Object.entries({ Description: about, Software: version }).filter(q => q[1]).map(([k, v]) => part('iTXt', bytes(`${k}\0\0\0\0\0${v}`))), ...(recipe ? [part('iTXt', bytes(`${RECIPE}\0\0\0\0\0${recipe}`))] : []), b.subarray(33)], { type: 'image/png' });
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
