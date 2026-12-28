//! Average pings into voxels, fill narrow gaps between lines, pick the bed, then cut out
//! points, surfaces and plans.
use crate::raw::{RawFile, START_SAMPLE};
use std::collections::HashMap;

pub const NO_BED: u16 = u16::MAX;

#[derive(Clone, Debug)]
pub struct Spec {
    /// Voxel width and height, m.
    pub cell: f64,
    pub dz: f64,
    /// Fill gaps between lines up to this far, m.
    pub reach: f64,
    /// Depth range kept, m.
    pub from: f64,
    pub to: f64,
    /// East, north of the south-west corner, then of the north-east corner.
    pub area: [f64; 4],
}

pub struct Builder {
    spec: Spec, nx: usize, ny: usize, nz: usize,
    sum: Vec<f32>, hits: Vec<u32>,
    beds: HashMap<usize, Vec<f32>>,
    pub lines: usize, pub pings: usize,
}

/// Voxels are u8: 0 is no data, 1 to 255 is log strength. Depth runs fastest, then east, then north.
pub struct Volume { pub spec: Spec, pub nx: usize, pub ny: usize, pub nz: usize, pub vox: Vec<u8>, pub bed: Vec<u16>, pub info: String }

fn peak(v: &[f32]) -> f32 { v.iter().cloned().fold(0.0, f32::max) }
fn middle(mut v: Vec<f32>) -> f32 { v.sort_by(f32::total_cmp); v.get(v.len() / 2).copied().unwrap_or(0.0) }
/// First return that counts as the bed. `usual` is the usual peak nearby: without it, a buried
/// object that echoes louder than the bed would be picked in its place.
fn first_return(v: &[f32], usual: f32) -> Option<usize> {
    let m = peak(v).min(usual);
    if m > 0.0 { v.iter().position(|a| *a >= 0.4 * m) } else { None }
}

impl Builder {
    pub fn new(spec: Spec) -> Result<Self, String> {
        let a = spec.area;
        if !(spec.cell > 0.0 && spec.dz > 0.0 && spec.reach >= 0.0 && spec.to > spec.from && a[2] >= a[0] && a[3] >= a[1]) { return Err("the volume settings do not make sense".into()); }
        let (nx, ny) = (((a[2] - a[0]) / spec.cell).ceil() as usize + 1, ((a[3] - a[1]) / spec.cell).ceil() as usize + 1);
        let nz = ((spec.to - spec.from) / spec.dz).round().max(1.0) as usize;
        if nx as f64 * ny as f64 * nz as f64 > 120e6 { return Err(format!("{nx} × {ny} × {nz} voxels is too many. Use a smaller area or larger voxels")); }
        Ok(Builder { nx, ny, nz, sum: vec![0.0; nx * ny * nz], hits: vec![0; nx * ny], beds: HashMap::new(), lines: 0, pings: 0, spec })
    }
    fn cell(&self, e: f64, n: f64) -> Option<usize> {
        let a = self.spec.area;
        if !(e >= a[0] && e <= a[2] && n >= a[1] && n <= a[3]) { return None; }
        Some(((n - a[1]) / self.spec.cell).round() as usize * self.nx + ((e - a[0]) / self.spec.cell).round() as usize)
    }
    pub fn touches(&self, track: &[[f64; 3]]) -> bool { track.iter().any(|q| self.cell(q[0], q[1]).is_some()) }

    pub fn add_line(&mut self, f: &RawFile, track: &[[f64; 3]], strength: &[Vec<f32>]) {
        let (nz, s, dz) = (self.nz, self.spec.clone(), f.dz());
        let spans: Vec<(usize, usize)> = (0..nz).map(|k| {
            let d = s.from + k as f64 * s.dz;
            let a = (d / dz + START_SAMPLE).round().max(0.0) as usize;
            (a, (((d + s.dz) / dz + START_SAMPLE).round() as usize).max(a + 1))
        }).collect();
        let mut cols = vec![];
        for (q, e) in track.iter().zip(strength) {
            let Some(c) = self.cell(q[0], q[1]) else { continue };
            let col: Vec<f32> = spans.iter().map(|&(a, b)| if b > e.len() { 0.0 } else { e[a..b].iter().sum::<f32>() / (b - a) as f32 }).collect();
            for (a, b) in self.sum[c * nz..(c + 1) * nz].iter_mut().zip(&col) { *a += b; }
            self.hits[c] += 1;
            self.pings += 1;
            cols.push((c, col));
        }
        let usual = middle(cols.iter().map(|q| peak(&q.1)).collect());
        let mut picks: HashMap<usize, (f32, u32)> = HashMap::new();
        for (c, col) in cols { if let Some(k) = first_return(&col, usual) { let p = picks.entry(c).or_default(); p.0 += k as f32; p.1 += 1; } }
        for (c, (a, n)) in picks { self.beds.entry(c).or_default().push(a / n as f32 * s.dz as f32); }
        self.lines += 1;
    }

    /// Points from an ASCII export. `scale` turns its depths into metres.
    pub fn add_points(&mut self, pts: &[[f64; 4]], scale: f64) {
        for p in pts {
            let (Some(c), d) = (self.cell(p[0], p[1]), p[2].abs() * scale) else { continue };
            if d < self.spec.from || d >= self.spec.to { continue; }
            let k = (((d - self.spec.from) / self.spec.dz) as usize).min(self.nz - 1);
            let v = &mut self.sum[c * self.nz + k];
            *v = v.max(p[3] as f32);
            self.hits[c] = 1;
        }
        self.lines += 1;
    }

    pub fn finish(mut self, note: &str) -> Result<Volume, String> {
        let (nx, ny, nz, s) = (self.nx, self.ny, self.nz, self.spec.clone());
        let surveyed = self.hits.iter().filter(|h| **h > 0).count();
        if surveyed == 0 { return Err("no data falls inside this area and depth range".into()); }
        for (c, h) in self.hits.iter().enumerate() { if *h > 1 { for v in &mut self.sum[c * nz..(c + 1) * nz] { *v /= *h as f32; } } }

        // Where lines cross, how closely do they agree on the bed?
        let mut gaps: Vec<f32> = self.beds.values().filter(|v| v.len() > 1).flat_map(|v| v.windows(2).map(|w| (w[0] - w[1]).abs())).collect();
        gaps.sort_by(f32::total_cmp);
        let agree = gaps.get(gaps.len() / 2).map_or("null".into(), |g| format!("{:.1}", g * 100.0));

        // Percentiles for the log scale, from surveyed cells only.
        let mut all: Vec<f32> = self.sum.iter().step_by(1 + self.sum.len() / 4_000_000).filter(|v| **v > 0.0).cloned().collect();
        if all.is_empty() { return Err("every reading here is zero".into()); }
        all.sort_by(f32::total_cmp);
        let pct = |p: f64| all[((all.len() - 1) as f64 * p) as usize].max(1.0).ln();
        let lo = pct(0.4);
        let hi = pct(0.9995).max(lo + 0.1);

        let r = (s.reach / s.cell).ceil() as isize;
        let ring: Vec<(isize, isize, f64)> = (-r..=r).flat_map(|y| (-r..=r).map(move |x| (x, y, ((x * x + y * y) as f64).sqrt() * s.cell))).filter(|q| q.2 <= s.reach).collect();
        let usual = middle((0..nx * ny).filter(|c| self.hits[*c] > 0).map(|c| peak(&self.sum[c * nz..(c + 1) * nz])).collect());
        let (mut vox, mut first) = (vec![0u8; nx * ny * nz], vec![None; nx * ny]);
        let mut col = vec![0f32; nz];
        for y in 0..ny { for x in 0..nx {
            let near: Vec<(usize, f64)> = ring.iter().filter_map(|&(dx, dy, d)| {
                let (i, j) = (x as isize + dx, y as isize + dy);
                if i < 0 || j < 0 || i >= nx as isize || j >= ny as isize { return None; }
                let c = j as usize * nx + i as usize;
                (self.hits[c] > 0).then_some((c, d))
            }).collect();
            let Some(close) = near.iter().map(|n| n.1).min_by(f64::total_cmp) else { continue };
            // Narrow where data are dense, wider only where the nearest line is far away.
            let sig = (close * 0.7).max(s.cell * 0.8);
            col.fill(0.0);
            let mut sum = 0f32;
            for (c, d) in near {
                let g = ((-0.5 * (d / sig).powi(2)).exp() * (self.hits[c] as f64).sqrt().min(4.0)) as f32;
                if g < 1e-3 { continue; }
                sum += g;
                for (a, b) in col.iter_mut().zip(&self.sum[c * nz..(c + 1) * nz]) { *a += b * g; }
            }
            if sum <= 0.0 { continue; }
            let o = y * nx + x;
            for v in &mut col { *v /= sum; }
            first[o] = first_return(&col, usual);
            for (a, v) in vox[o * nz..(o + 1) * nz].iter_mut().zip(&col) { *a = 1 + ((v.max(1.0).ln() - lo) / (hi - lo) * 254.0).clamp(0.0, 254.0) as u8; }
        } }
        // Bed: the first return, without picks far from those within about 1.5 m, then a 5 x 5 median.
        let near = |f: &Vec<Option<usize>>, c: usize, r: usize, step: usize| -> Option<usize> {
            let (x, y) = (c % nx, c / nx);
            let mut v: Vec<usize> = (y.saturating_sub(r)..(y + r + 1).min(ny)).step_by(step).flat_map(|j| (x.saturating_sub(r)..(x + r + 1).min(nx)).step_by(step).map(move |i| j * nx + i)).filter_map(|q| f[q]).collect();
            v.sort_unstable();
            v.get(v.len() / 2).copied()
        };
        let wide = ((1.5 / s.cell).round() as usize).max(2);
        let odd = (0.3 / s.dz).round() as usize;
        let kept: Vec<Option<usize>> = (0..nx * ny).map(|c| {
            let (k, m) = (first[c]?, near(&first, c, wide, (wide / 5).max(1))?);
            Some(if k.abs_diff(m) > odd { m } else { k })
        }).collect();
        let bed = (0..nx * ny).map(|c| if vox[c * nz] == 0 { NO_BED } else { near(&kept, c, 2, 1).map_or(NO_BED, |k| k as u16) }).collect();
        let info = format!("{{\"version\":1,\"nx\":{nx},\"ny\":{ny},\"nz\":{nz},\"cell\":{},\"dz\":{},\"reach\":{},\"from\":{},\"to\":{},\"area\":[{:.2},{:.2},{:.2},{:.2}],\"lines\":{},\"pings\":{},\"crossed_pct\":{:.0},\"bed_agreement_cm\":{agree},\"crossings\":{},\"note\":\"{}\"}}",
            s.cell, s.dz, s.reach, s.from, s.to, s.area[0], s.area[1], s.area[2], s.area[3], self.lines, self.pings, 100.0 * surveyed as f64 / (nx * ny) as f64, gaps.len(), note.replace(['"', '\\'], ""));
        Ok(Volume { spec: s, nx, ny, nz, vox, bed, info })
    }
}

/// What part of a volume to show.
#[derive(Clone, Copy, Debug)]
pub struct Cut {
    /// Weakest strength kept, 1 to 255.
    pub level: u8,
    /// Depth range below the bed, m.
    pub top: f64,
    pub bottom: f64,
    /// Drop connected bodies smaller than this many voxels.
    pub speck: usize,
}

impl Volume {
    /// "SBPV", u32 length of the JSON, JSON padded to 4 bytes, bed (u16 per column), voxels.
    pub fn save(&self) -> Vec<u8> {
        let mut j = self.info.clone().into_bytes();
        while j.len() % 4 != 0 { j.push(b' '); }
        let mut o = b"SBPV".to_vec();
        o.extend((j.len() as u32).to_le_bytes()); o.extend(&j);
        for b in &self.bed { o.extend(b.to_le_bytes()); }
        o.extend(&self.vox);
        o
    }
    pub fn load(b: &[u8]) -> Result<Volume, String> {
        let bad = || "not a complete .sbpv volume".to_string();
        if b.len() < 8 || &b[..4] != b"SBPV" { return Err(bad()); }
        let n = u32::from_le_bytes([b[4], b[5], b[6], b[7]]) as usize;
        let info = String::from_utf8(b.get(8..8 + n).ok_or_else(bad)?.to_vec()).map_err(|_| bad())?.trim().to_string();
        let get = |k: &str| -> Result<f64, String> {
            let s = info.split(&format!("\"{k}\":")).nth(1).ok_or_else(bad)?;
            s[..s.find([',', '}', ']']).ok_or_else(bad)?].trim_start_matches('[').parse().map_err(|_| bad())
        };
        let (nx, ny, nz) = (get("nx")? as usize, get("ny")? as usize, get("nz")? as usize);
        let area: Vec<f64> = info.split("\"area\":[").nth(1).and_then(|s| s.split(']').next()).ok_or_else(bad)?.split(',').filter_map(|v| v.parse().ok()).collect();
        let columns = nx.checked_mul(ny).ok_or_else(bad)?;
        let size = columns.checked_mul(nz).and_then(|v| v.checked_add(columns * 2)).ok_or_else(bad)?;
        let d = &b[8 + n..];
        if d.len() != size || columns == 0 { return Err(bad()); }
        Ok(Volume { nx, ny, nz, bed: d[..columns * 2].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect(), vox: d[columns * 2..].to_vec(),
            spec: Spec { cell: get("cell")?, dz: get("dz")?, reach: get("reach")?, from: get("from")?, to: get("to")?, area: area.try_into().map_err(|_| bad())? }, info })
    }

    /// The volume with everything outside the cut set to 0, except the thin weak rim that lets
    /// surfaces be placed between voxels.
    pub fn cut(&self, c: Cut) -> Vec<u8> {
        let nz = self.nz;
        let mut o = vec![0u8; self.vox.len()];
        let (top, bottom) = ((c.top / self.spec.dz).round() as i64, (c.bottom / self.spec.dz).round() as i64);
        for (q, b) in self.bed.iter().enumerate() {
            if *b == NO_BED { continue; }
            let a = (*b as i64 + top).clamp(0, nz as i64) as usize;
            let z = (*b as i64 + bottom).clamp(a as i64, nz as i64) as usize;
            o[q * nz + a..q * nz + z].copy_from_slice(&self.vox[q * nz + a..q * nz + z]);
        }
        if c.speck > 1 {
            let (nx, ny) = (self.nx, self.ny);
            let mut seen = vec![false; o.len()];
            let (mut body, mut todo) = (vec![], vec![]);
            for s in 0..o.len() {
                if seen[s] || o[s] < c.level { continue; }
                body.clear(); todo.push(s); seen[s] = true;
                while let Some(i) = todo.pop() {
                    body.push(i);
                    let (z, x, y) = (i % nz, i / nz % nx, i / nz / nx);
                    let mut go = |ok: bool, j: usize| if ok && !seen[j] && o[j] >= c.level { seen[j] = true; todo.push(j); };
                    go(z > 0, i.wrapping_sub(1)); go(z + 1 < nz, i + 1);
                    go(x > 0, i.wrapping_sub(nz)); go(x + 1 < nx, i + nz);
                    go(y > 0, i.wrapping_sub(nz * nx)); go(y + 1 < ny, i + nz * nx);
                }
                if body.len() < c.speck { for i in &body { o[*i] = 0; } }
            }
        }
        o
    }

    /// Metres from the middle of the area: east, up (depth is negative), south.
    fn place(&self, x: f32, y: f32, z: f32) -> [f32; 3] {
        let c = self.spec.cell as f32;
        [(x - (self.nx - 1) as f32 / 2.0) * c, -(self.spec.from as f32 + (z + 0.5) * self.spec.dz as f32), -(y - (self.ny - 1) as f32 / 2.0) * c]
    }

    /// Five numbers per point: position, strength 0 to 1, depth below the bed.
    pub fn points(&self, c: Cut) -> Vec<f32> {
        let (f, nz, mut o) = (self.cut(c), self.nz, vec![]);
        for (i, v) in f.iter().enumerate() {
            if *v < c.level.max(1) { continue; }
            let (z, q) = (i % nz, i / nz);
            o.extend(self.place((q % self.nx) as f32, (q / self.nx) as f32, z as f32));
            o.extend([(*v - 1) as f32 / 254.0, (z as f32 - self.bed[q] as f32) * self.spec.dz as f32]);
        }
        o
    }

    /// Every voxel at or above a level, wherever it lies, with its index for `bodies`.
    pub fn base(&self, level: u8) -> (Vec<f32>, Vec<u32>) {
        let nz = self.nz;
        let (mut o, mut at) = (vec![], vec![]);
        for (i, v) in self.vox.iter().enumerate() {
            let (z, q) = (i % nz, i / nz);
            if *v < level.max(1) || self.bed[q] == NO_BED { continue; }
            o.extend(self.place((q % self.nx) as f32, (q / self.nx) as f32, z as f32));
            o.extend([(*v - 1) as f32 / 254.0, (z as f32 - self.bed[q] as f32) * self.spec.dz as f32]);
            at.push(i as u32);
        }
        (o, at)
    }
    /// For each voxel in `at`: how big a connected body it belongs to within the cut, as
    /// 1 + log2 of the voxel count, or 0 outside the cut.
    pub fn bodies(&self, c: Cut, at: &[u32]) -> Vec<u8> {
        let f = self.cut(Cut { speck: 0, ..c });
        let (nx, ny, nz) = (self.nx, self.ny, self.nz);
        let mut class = vec![0u8; f.len()];
        let (mut body, mut todo) = (vec![], vec![]);
        for s in at.iter().map(|s| *s as usize) {
            if class[s] != 0 || f[s] < c.level { continue; }
            body.clear(); todo.push(s); class[s] = 255;
            while let Some(i) = todo.pop() {
                body.push(i);
                let (z, x, y) = (i % nz, i / nz % nx, i / nz / nx);
                let mut go = |ok: bool, j: usize| if ok && class[j] == 0 && f[j] >= c.level { class[j] = 255; todo.push(j); };
                go(z > 0, i.wrapping_sub(1)); go(z + 1 < nz, i + 1);
                go(x > 0, i.wrapping_sub(nz)); go(x + 1 < nx, i + nz);
                go(y > 0, i.wrapping_sub(nz * nx)); go(y + 1 < ny, i + nz * nx);
            }
            let k = 1 + body.len().ilog2() as u8;
            for i in &body { class[*i] = k; }
        }
        at.iter().map(|i| class[*i as usize]).collect()
    }

    /// Closed surface around everything stronger than the cut level (surface nets).
    /// Vertices are position and depth below the bed.
    pub fn surface(&self, c: Cut) -> (Vec<f32>, Vec<u32>) {
        let (nx, ny, nz) = (self.nx, self.ny, self.nz);
        let f = self.soften(&self.cut(c));
        let lv = c.level as f32 - 0.5;
        let at = |x: usize, y: usize, z: usize| f[(y * nx + x) * nz + z] as f32;
        let (mut pos, mut idx) = (vec![], vec![]);
        let mut slab = [vec![u32::MAX; nx * nz], vec![u32::MAX; nx * nz]];
        for y in 0..ny.saturating_sub(1) {
            slab.swap(0, 1);
            for x in 0..nx - 1 { for z in 0..nz - 1 {
                let v: [f32; 8] = std::array::from_fn(|i| at(x + (i & 1), y + (i >> 1 & 1), z + (i >> 2)));
                let inside = v.iter().filter(|a| **a > lv).count();
                slab[1][x * nz + z] = u32::MAX;
                if inside == 0 || inside == 8 { continue; }
                let (mut p, mut n) = ([0f32; 3], 0f32);
                for a in 0..8usize { for bit in 0..3 {
                    let b = a | 1 << bit;
                    if b == a || (v[a] > lv) == (v[b] > lv) { continue; }
                    let t = (lv - v[a]) / (v[b] - v[a]);
                    for k in 0..3 { p[k] += (a >> k & 1) as f32 + if k == bit { t } else { 0.0 }; }
                    n += 1.0;
                } }
                let (px, py, pz) = (x as f32 + p[0] / n, y as f32 + p[1] / n, z as f32 + p[2] / n);
                let b = self.bed[y * nx + x].min(self.bed[y * nx + x + 1]).min(self.bed[(y + 1) * nx + x]).min(self.bed[(y + 1) * nx + x + 1]);
                slab[1][x * nz + z] = (pos.len() / 4) as u32;
                pos.extend(self.place(px, py, pz));
                pos.push(if b == NO_BED { 0.0 } else { (pz - b as f32) * self.spec.dz as f32 });
                let me = |s: usize, x: usize, z: usize| slab[s][x * nz + z];
                let mut quad = |q: [u32; 4], flip: bool| if q.iter().all(|i| *i != u32::MAX) {
                    let [a, b, c, d] = q;
                    idx.extend(if flip { [a, c, b, a, d, c] } else { [a, b, c, a, c, d] });
                };
                let s0 = v[0] > lv;
                if s0 != (v[1] > lv) && y > 0 && z > 0 { quad([me(1, x, z), me(0, x, z), me(0, x, z - 1), me(1, x, z - 1)], s0); }
                if s0 != (v[2] > lv) && x > 0 && z > 0 { quad([me(1, x, z), me(1, x, z - 1), me(1, x - 1, z - 1), me(1, x - 1, z)], s0); }
                if s0 != (v[4] > lv) && x > 0 && y > 0 { quad([me(1, x, z), me(1, x - 1, z), me(0, x - 1, z), me(0, x, z)], s0); }
            } }
        }
        (pos, idx)
    }

    /// One light 1-2-1 blur each way, so surfaces do not show voxel steps.
    fn soften(&self, f: &[u8]) -> Vec<u8> {
        let mut a = f.to_vec();
        for step in [1, self.nz, self.nz * self.nx] {
            let b = a.clone();
            if b.len() <= 2 * step { continue; }
            for i in step..b.len() - step { a[i] = ((b[i - step] as u16 + 2 * b[i] as u16 + b[i + step] as u16 + 2) / 4) as u8; }
        }
        a
    }

    /// Strongest return in a depth range below the bed, one byte per column, south row first.
    pub fn plan(&self, top: f64, bottom: f64) -> Vec<u8> {
        let (t, b, nz) = ((top / self.spec.dz).round() as i64, (bottom / self.spec.dz).round() as i64, self.nz as i64);
        self.bed.iter().zip(self.vox.chunks(self.nz)).map(|(k, c)| {
            if *k == NO_BED { return 0; }
            let a = (*k as i64 + t).clamp(0, nz);
            c[a as usize..(*k as i64 + b).clamp(a, nz) as usize].iter().cloned().max().unwrap_or(0)
        }).collect()
    }
}

/// ASCII exports: X Y Z M per line. Returns the points and the factor that turns Z into metres.
/// The 2025 exports step 0.1 or 0.11 because they are in decimetres.
pub fn read_ascii(t: &str) -> Result<(Vec<[f64; 4]>, f64), String> {
    let p: Vec<[f64; 4]> = t.lines().filter_map(|l| {
        let mut v = l.split([' ', ',', '\t', ';']).filter(|s| !s.is_empty()).map(|s| s.trim().parse::<f64>().ok());
        Some([v.next()??, v.next()??, v.next()??, v.next()??])
    }).collect();
    if p.len() < 10 { return Err("no X Y Z strength rows found".into()); }
    let mut z: Vec<i64> = p.iter().take(400_000).map(|q| (q[2].abs() * 1000.0).round() as i64).collect();
    z.sort_unstable(); z.dedup();
    let mut d: Vec<i64> = z.windows(2).map(|w| w[1] - w[0]).collect();
    d.sort_unstable();
    let step = d.get(d.len() / 2).copied().unwrap_or(0);
    Ok((p, if (90..=125).contains(&step) { 0.1 } else { 1.0 }))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn spec() -> Spec { Spec { cell: 0.1, dz: 0.02, reach: 0.3, from: 1.0, to: 3.0, area: [0.0, 0.0, 4.0, 3.0] } }
    /// Bed at 1.5 m; a buried 1 m cube centred on (2, 1.5) at 2.0 to 2.5 m; one lone speck.
    fn scene() -> Volume {
        let mut b = Builder::new(spec()).unwrap();
        let mut p = vec![];
        for i in 0..=40 { for j in 0..=30 { for k in 0..100 {
            let (x, y, z) = (i as f64 * 0.1, j as f64 * 0.1, 1.01 + k as f64 * 0.02);
            let cube = (x - 2.0).abs() < 0.51 && (y - 1.5).abs() < 0.51 && z > 2.0 && z < 2.5;
            let speck = i == 5 && j == 5 && k == 80;
            p.push([x, y, -z, if (1.5..1.56).contains(&z) { 9000.0 } else if cube || speck { 4000.0 } else { 20.0 }]);
        } } }
        b.add_points(&p, 1.0);
        b.finish("test").unwrap()
    }
    #[test]
    fn a_loud_buried_object_is_not_taken_for_the_bed() {
        let mut b = Builder::new(spec()).unwrap();
        let mut p = vec![];
        for i in 0..=40 { for j in 0..=30 { for k in 0..100 {
            let (x, z) = (i as f64 * 0.1, 1.01 + k as f64 * 0.02);
            p.push([x, j as f64 * 0.1, -z, if (1.5..1.56).contains(&z) { 3000.0 } else if (x - 2.0).abs() < 0.6 && (2.2..2.4).contains(&z) { 9000.0 } else { 20.0 }]);
        } } }
        b.add_points(&p, 1.0);
        let v = b.finish("test").unwrap();
        assert!(v.bed.iter().all(|k| (*k as f64 * 0.02 + 1.0 - 1.5).abs() < 0.05));
    }

    const C: Cut = Cut { level: 180, top: 0.2, bottom: 5.0, speck: 0 };

    #[test]
    fn bed_and_cube_come_back_the_right_size() {
        let v = scene();
        let mid = v.bed[15 * v.nx + 20] as f64 * 0.02 + 1.0;
        assert!((mid - 1.5).abs() < 0.03, "bed {mid}");
        let p = v.points(Cut { speck: 50, ..C });
        let (lo, hi) = p.chunks(5).fold(([f32::MAX; 3], [f32::MIN; 3]), |(a, b), q| (std::array::from_fn(|k| a[k].min(q[k])), std::array::from_fn(|k| b[k].max(q[k]))));
        for (k, want) in [(0, 1.0), (1, 0.48), (2, 1.0)] { assert!((hi[k] - lo[k] - want).abs() < 0.25, "axis {k}: {}", hi[k] - lo[k]); }
    }

    #[test]
    fn specks_go() {
        // Gridding spreads a lone voxel out and weakens it, so look a little lower.
        let (v, c) = (scene(), Cut { level: 130, ..C });
        let (all, kept) = (v.points(c).len(), v.points(Cut { speck: 50, ..c }).len());
        assert!(kept > 0 && all > kept && all - kept < 50 * 5, "{all} {kept}");
    }

    #[test]
    fn bodies_agree_with_specks() {
        let (v, c) = (scene(), Cut { level: 130, ..C });
        let (p, at) = v.base(100);
        assert_eq!(p.len(), at.len() * 5);
        let b = v.bodies(c, &at);
        assert_eq!(b.iter().filter(|k| **k > 0).count() * 5, v.points(c).len());
        assert_eq!(b.iter().filter(|k| **k > 6).count() * 5, v.points(Cut { speck: 64, ..c }).len());
    }

    #[test]
    fn surface_is_closed() {
        let (pos, idx) = scene().surface(Cut { speck: 50, ..C });
        assert!(!idx.is_empty() && idx.iter().all(|i| (*i as usize) < pos.len() / 4));
        let mut e: HashMap<(u32, u32), i32> = HashMap::new();
        for t in idx.chunks(3) { for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] { *e.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 }; } }
        assert!(e.values().all(|n| *n == 0), "open or badly wound edges");
    }

    #[test]
    fn save_and_load_round_trip() {
        let v = scene();
        let w = Volume::load(&v.save()).unwrap();
        assert!(w.vox == v.vox && w.bed == v.bed && w.spec.area == v.spec.area);
        assert!(Volume::load(&v.save()[..5000]).is_err());
    }

    #[test]
    fn decimetre_exports_are_spotted() {
        let row = |k: f64, s: f64| format!("392480.1 6453938.9 -{:.2} 1471", 10.0 + k * s);
        let t = |s: f64| (0..50).map(|k| row(k as f64, s)).collect::<Vec<_>>().join("\n");
        assert_eq!(read_ascii(&format!("X Y Z M\n{}", t(0.107))).unwrap().1, 0.1);
        assert_eq!(read_ascii(&t(0.03)).unwrap().1, 1.0);
    }
}
