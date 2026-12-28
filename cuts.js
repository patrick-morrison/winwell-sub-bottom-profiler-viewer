// Lays out sections across a volume that came without survey lines, such as an ASCII export.

/** Whether a place in the volume holds data. */
const holds = (i, bed) => (e, n) => { const x = Math.round((e - i.area[0]) / i.cell), y = Math.round((n - i.area[1]) / i.cell); return x >= 0 && y >= 0 && x < i.nx && y < i.ny && Number.isFinite(bed[y * i.nx + x]); };

/** The part of a straight line, from a to b, that crosses data. */
export function trim(i, bed, a, b) {
  const has = holds(i, bed), n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / i.cell)), at = k => [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n];
  let p = 0, q = n; while (p <= n && !has(...at(p))) p++; while (q > p && !has(...at(q))) q--;
  return q > p ? [at(p), at(q)] : null;
}

/** Evenly spaced sections along and across the data, lined up with its longest side. */
export function sections(i, bed) {
  const edge = []; for (let y = 0; y < i.ny; y++) { const r = bed.subarray(y * i.nx, (y + 1) * i.nx), p = r.findIndex(Number.isFinite), q = r.findLastIndex(Number.isFinite); if (p >= 0) for (const x of [p, q]) edge.push([i.area[0] + x * i.cell, i.area[1] + y * i.cell]); }
  if (!edge.length) return { step: 0, cuts: [] };
  const box = deg => { const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180), b = [Infinity, Infinity, -Infinity, -Infinity]; for (const [e, n] of edge) { const u = (e - i.area[0]) * c + (n - i.area[1]) * s, v = (n - i.area[1]) * c - (e - i.area[0]) * s; b[0] = Math.min(b[0], u); b[1] = Math.min(b[1], v); b[2] = Math.max(b[2], u); b[3] = Math.max(b[3], v); } return { b, c, s, size: (b[2] - b[0]) * (b[3] - b[1]) }; };
  // Turned only where that fits the data clearly better than east and north do.
  let best = box(0); const square = best.size * 0.9; for (let d = 1; d < 90; d++) { const t = box(d); if (t.size < Math.min(square, best.size)) best = t; }
  const { b, c, s } = best, w = b[2] - b[0], h = b[3] - b[1], step = [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100].find(k => k >= i.cell && (w + h) / k <= 50) || 200;
  const set = (name, across, from, to, lo, hi) => {
    const n = Math.max(1, Math.floor((hi - lo) / step)), first = (lo + hi) / 2 - (n - 1) / 2 * step, out = [];
    for (let k = 0; k < n; k++) {
      const place = t => { const [u, v] = across ? [first + k * step, t] : [t, first + k * step]; return [i.area[0] + u * c - v * s, i.area[1] + u * s + v * c]; };
      let t = trim(i, bed, place(from), place(to)); if (!t || Math.hypot(t[1][0] - t[0][0], t[1][1] - t[0][1]) < Math.max(1, (to - from) / 10)) continue;
      const e = t[1][0] - t[0][0], q = t[1][1] - t[0][1]; if (Math.abs(e) >= Math.abs(q) ? e < 0 : q < 0) t = [t[1], t[0]];
      out.push(t);
    }
    return out.map(([a, z], k) => ({ name: `${name} ${k + 1}`, path: [a, z] }));
  };
  const u = set(w >= h ? 'Along' : 'Across', false, b[0], b[2], b[1], b[3]), v = set(w >= h ? 'Across' : 'Along', true, b[1], b[3], b[0], b[2]);
  return { step, cuts: w >= h ? [...u, ...v] : [...v, ...u] };
}

/** East and north to longitude and latitude, WGS84 UTM. */
export function utm(zone, south) {
  const n = 1 / (2 * 298.257223563 - 1), A = 0.9996 * 6378137 / (1 + n) * (1 + n * n / 4 + n ** 4 / 64);
  const B = [n / 2 - 2 * n * n / 3 + 37 * n ** 3 / 96, n * n / 48 + n ** 3 / 15, 17 * n ** 3 / 480], D = [2 * n - 2 * n * n / 3 - 2 * n ** 3, 7 * n * n / 3 - 8 * n ** 3 / 5, 56 * n ** 3 / 15];
  return (e, north) => {
    const x = (north - (south ? 1e7 : 0)) / A, y = (e - 5e5) / A; let p = x, q = y;
    B.forEach((k, j) => { const m = 2 * (j + 1); p -= k * Math.sin(m * x) * Math.cosh(m * y); q -= k * Math.cos(m * x) * Math.sinh(m * y); });
    const c = Math.asin(Math.sin(p) / Math.cosh(q)); let lat = c; D.forEach((k, j) => { lat += k * Math.sin(2 * (j + 1) * c); });
    return [zone * 6 - 183 + Math.atan2(Math.sinh(q), Math.cos(p)) * 180 / Math.PI, lat * 180 / Math.PI];
  };
}
