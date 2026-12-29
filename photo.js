// Satellite imagery: where it comes from, and one picture of it over an area.
export const TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', CLOSEST = 19;
export const CREDIT = 'Imagery: Esri, Maxar, Earthstar Geographics';

/** Longitude and latitude to a place on the square web map, 0 to 1 each way. */
const web = ([lo, la]) => { const s = Math.sin(la * Math.PI / 180); return [(lo + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)]; };
const load = url => new Promise(done => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => done(i); i.onerror = () => done(null); i.src = url; });
/** Whether there is imagery this close in. Where there is none, the server sends a tile that says so. */
async function held(z, x, y, w, h) {
  try { const r = await (await fetch(TILES.replace('/tile/{z}/{y}/{x}', `/tilemap/${z}/${y}/${x}/${w}/${h}`))).json(); return r.data?.length === w * h && r.data.every(Boolean); } catch { return true; }
}

/** Open water can be close to black. Brings a dark picture up to a mid tone and leaves any other as it is. */
function lift(g, w, h) {
  const im = g.getImageData(0, 0, w, h), p = im.data; let sum = 0; for (let i = 0; i < p.length; i += 4) sum += p[i] + p[i + 1] + p[i + 2];
  const mean = Math.max(1, sum / (p.length / 4 * 3)); if (mean >= 45) return;
  const k = Math.max(0.5, Math.log(45 / 255) / Math.log(mean / 255)), to = Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * (v / 255) ** k));
  for (let i = 0; i < p.length; i += 4) for (let c = 0; c < 3; c++) p[i + c] = to[p[i + c]]; g.putImageData(im, 0, 0);
}

/** A north-up picture between corners given as [longitude, latitude], squared to the survey's own grid. Null if none could be fetched. */
export async function photoOver(nw, ne, sw) {
  const [a, b, c] = [nw, ne, sw].map(web), d = [b[0] + c[0] - a[0], b[1] + c[1] - a[1]], across = Math.hypot(b[0] - a[0], b[1] - a[1]), down = Math.hypot(c[0] - a[0], c[1] - a[1]);
  const range = (k, n) => { const v = [a, b, c, d].map(p => p[k] * n); return [Math.floor(Math.min(...v)), Math.floor(Math.max(...v))]; };
  let z = Math.max(0, Math.min(CLOSEST, Math.floor(Math.log2(2048 / 256 / Math.max(across, down))))), n, x, y;
  for (; ; z--) { n = 2 ** z; x = range(0, n); y = range(1, n); if (z <= 1 || await held(z, x[0], y[0], x[1] - x[0] + 1, y[1] - y[0] + 1)) break; }
  const px = 256 * n, W = Math.max(1, Math.round(across * px)), H = Math.max(1, Math.round(down * px)), ux = (b[0] - a[0]) * px / W, uy = (b[1] - a[1]) * px / W, vx = (c[0] - a[0]) * px / H, vy = (c[1] - a[1]) * px / H, D = ux * vy - vx * uy;
  const o = document.createElement('canvas'), g = o.getContext('2d'); o.width = W; o.height = H; g.setTransform(vy / D, -uy / D, -vx / D, ux / D, 0, 0);
  const tiles = []; for (let j = y[0]; j <= y[1]; j++) for (let i = x[0]; i <= x[1]; i++) tiles.push(load(TILES.replace('{z}', z).replace('{y}', j).replace('{x}', i)).then(t => { if (t) g.drawImage(t, i * 256 - a[0] * px, j * 256 - a[1] * px, 256.5, 256.5); return !!t; }));
  if (!(await Promise.all(tiles)).some(Boolean)) return null; lift(g, W, H); return o;
}
