//! Average pings into voxels, fill narrow gaps between lines, pick the bed, then cut out
//! points, surfaces and plans.
use crate::raw::RawFile;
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
    /// Share of the usual peak strength that the first echo must reach to count as the bed.
    pub pick: f64,
}
/// The share used unless another is asked for.
pub const PICK: f64 = 0.4;
/// Depths below the bed the viewer can show, m, the same as the ends of its From and To sliders.
const SHOWN: (f64, f64) = (-1.0, 4.0);

pub struct Builder {
    pub spec: Spec, nx: usize, ny: usize, nz: usize,
    /// Where each column's samples start in `sum`, in columns. Only columns with data take up memory.
    slot: Vec<u32>, sum: Vec<f32>, hits: Vec<u32>,
    /// The bed each line found in each column, in metres below the top of the volume, with the line's number.
    beds: HashMap<usize, Vec<(u32, f32)>>,
    /// Pings in a column that recorded only some of its boxes: from, to and how many. Most columns have none.
    parts: HashMap<usize, Vec<(u32, u32, u32)>>,
    pub lines: usize, pub pings: usize,
}

/// Voxels are u8: 0 is no data, 1 to 255 is log strength. Depth runs fastest.
/// Only columns near a line are stored, in order: `cols` says which column each one is, and `slot`
/// where to find a column. The first one stored stays empty and stands for all those without data.
pub struct Volume { pub spec: Spec, pub nx: usize, pub ny: usize, pub nz: usize, pub vox: Vec<u8>, pub slot: Vec<u32>, pub cols: Vec<u32>, pub bed: Vec<u16>, pub info: String,
    /// Log strength of voxel values 1 and 255.
    pub log: [f32; 2] }

fn peak(v: &[f32]) -> f32 { v.iter().cloned().fold(0.0, f32::max) }
/// First return that counts as the bed. `usual` is the usual peak nearby: without it, a buried
/// object that echoes louder than the bed would be picked in its place.
fn first_return(v: &[f32], usual: f32, share: f64) -> Option<usize> {
    let m = peak(v).min(usual);
    if m > 0.0 { v.iter().position(|a| *a >= share as f32 * m) } else { None }
}

/// A step that visits all of `n` places once, landing far from the last few each time.
fn stride(n: usize) -> usize {
    let gcd = |mut a: usize, mut b: usize| { while b > 0 { (a, b) = (b, a % b); } a };
    let mut s = ((n as f64 * 0.618_034) as usize).max(1);
    while gcd(s, n) > 1 { s += 1; }
    s
}

/// Where to find each column, given which columns are stored.
fn slots(cols: &[u32], n: usize) -> Vec<u32> { let mut s = vec![0; n]; for (i, c) in cols.iter().enumerate().skip(1) { s[*c as usize] = i as u32; } s }

impl Builder {
    pub fn new(spec: Spec) -> Result<Self, String> {
        let a = spec.area;
        if ![spec.cell, spec.dz, spec.reach, spec.from, spec.to].iter().chain(&a).all(|v| v.is_finite()) { return Err("the volume settings do not make sense".into()); }
        if spec.reach > spec.cell * 50.0 { return Err(format!("gaps can be filled up to 50 boxes away, which is {} m here", spec.cell * 50.0)); }
        if !(spec.cell > 0.0 && spec.dz > 0.0 && spec.reach >= 0.0 && spec.to > spec.from && a[2] >= a[0] && a[3] >= a[1]) { return Err("the volume settings do not make sense".into()); }
        let (nx, ny) = (((a[2] - a[0]) / spec.cell).ceil() as usize + 1, ((a[3] - a[1]) / spec.cell).ceil() as usize + 1);
        let nz = ((spec.to - spec.from) / spec.dz).round().max(1.0) as usize;
        if nx as f64 * ny as f64 > 16e6 { return Err(format!("{nx} × {ny} voxels is too many. Use a smaller area or larger voxels")); }
        Ok(Builder { nx, ny, nz, slot: vec![u32::MAX; nx * ny], sum: vec![], hits: vec![0; nx * ny], beds: HashMap::new(), parts: HashMap::new(), lines: 0, pings: 0, spec })
    }
    fn cell(&self, e: f64, n: f64) -> Option<usize> {
        let a = self.spec.area;
        if !(e >= a[0] && e <= a[2] && n >= a[1] && n <= a[3]) { return None; }
        Some(((n - a[1]) / self.spec.cell).round() as usize * self.nx + ((e - a[0]) / self.spec.cell).round() as usize)
    }
    /// Where a column's samples lie in `sum`, making room for them the first time.
    fn room(&mut self, c: usize) -> std::ops::Range<usize> {
        if self.slot[c] == u32::MAX { self.slot[c] = (self.sum.len() / self.nz) as u32; self.sum.resize(self.sum.len() + self.nz, 0.0); }
        let s = self.slot[c] as usize * self.nz;
        s..s + self.nz
    }
    /// Notes `n` pings in a column that recorded only from box `lo` up to box `hi`.
    fn part(&mut self, c: usize, lo: u32, hi: u32, n: u32) {
        let v = self.parts.entry(c).or_default();
        match v.iter_mut().find(|q| (q.0, q.1) == (lo, hi)) { Some(q) => q.2 += n, None => v.push((lo, hi, n)) }
    }
    /// The boxes of a column that anything recorded.
    fn heard(&self, c: usize) -> (usize, usize) {
        let Some(v) = self.parts.get(&c) else { return (0, self.nz) };
        if v.iter().map(|q| q.2).sum::<u32>() < self.hits[c] { return (0, self.nz); }
        (v.iter().map(|q| q.0).min().unwrap() as usize, v.iter().map(|q| q.1).max().unwrap() as usize)
    }
    pub fn touches(&self, track: &[[f64; 3]]) -> bool { track.iter().any(|q| self.cell(q[0], q[1]).is_some()) }

    /// `bed` is the sample where the bed starts in each ping, from `Filters::bed`.
    /// `lower` is how much deeper this line lies than the rest, m. It is taken off.
    pub fn add_line(&mut self, line: u32, f: &RawFile, track: &[[f64; 3]], strength: &[Vec<f32>], bed: &[f32], lower: f64) {
        let (nz, s, dz) = (self.nz, self.spec.clone(), f.dz());
        let zero = f.zero + lower / dz;
        let spans: Vec<(usize, usize)> = (0..nz).map(|k| {
            let d = s.from + k as f64 * s.dz;
            let (a, b) = ((d / dz + zero).round(), ((d + s.dz) / dz + zero).round());
            // Nothing was recorded above the first sample.
            if b <= 0.0 { return (0, 0); }
            (a.max(0.0) as usize, (b as usize).max(a.max(0.0) as usize + 1))
        }).collect();
        // The boxes that were recorded at all. Recordings can start late, or end short of the others.
        let boxes = |(top, end): (usize, usize)| {
            let heard = |&(a, b): &(usize, usize)| b > a && a >= top && b <= end;
            (spans.iter().position(heard).unwrap_or(nz), spans.iter().rposition(heard).map_or(0, |k| k + 1))
        };
        let (mut known, mut picks) = (((0, 0), boxes((0, 0))), HashMap::<usize, (f64, u32)>::new());
        for (i, ((q, e), b)) in track.iter().zip(strength).zip(bed).enumerate() {
            let own = f.pings.get(i).and_then(|p| p.own).unwrap_or((0, e.len()));
            if own != known.0 { known = (own, boxes(own)); }
            let (lo, hi) = known.1;
            if lo >= hi { continue; }
            let Some(c) = self.cell(q[0], q[1]) else { continue };
            let col: Vec<f32> = spans.iter().map(|&(a, b)| if b > e.len() || b == 0 { 0.0 } else { e[a..b].iter().sum::<f32>() / (b - a) as f32 }).collect();
            let at = self.room(c);
            for (a, b) in self.sum[at].iter_mut().zip(&col) { *a += b; }
            self.hits[c] += 1;
            if (lo, hi) != (0, nz) { self.part(c, lo as u32, hi as u32, 1); }
            self.pings += 1;
            let p = picks.entry(c).or_default();
            p.0 += (*b as f64 - zero) * dz - s.from; p.1 += 1;
        }
        for (c, (a, n)) in picks { self.beds.entry(c).or_default().push((line, (a / n as f64) as f32)); }
        self.lines += 1;
    }

    /// Points from an ASCII export. `scale` turns its depths into metres.
    pub fn add_points(&mut self, pts: &[[f64; 4]], scale: f64) {
        for p in pts {
            let (Some(c), d) = (self.cell(p[0], p[1]), p[2].abs() * scale) else { continue };
            if d < self.spec.from || d >= self.spec.to { continue; }
            let k = (((d - self.spec.from) / self.spec.dz) as usize).min(self.nz - 1);
            // Exports write 0 where the survey never went.
            if !(p[3] > 0.0) { continue; }
            self.hits[c] = 1;
            let at = self.room(c).start + k;
            self.sum[at] = self.sum[at].max(p[3] as f32);
        }
        self.lines += 1;
    }

    /// The whole volume. The viewer does the same steps over several workers: each takes some of the
    /// lines, passes on what falls in each strip of the site, then fills one strip.
    pub fn finish(mut self, note: &str) -> Result<Volume, String> {
        self.settle();
        let spread = self.spread(0, self.ny);
        let part = self.fill(0, self.ny, &spread)?;
        Volume::join(self.spec, vec![part], &spread, note)
    }
    /// How many columns have data in each row.
    pub fn rows(&self) -> Vec<u32> { self.hits.chunks(self.nx).map(|r| r.iter().filter(|h| **h > 0).count() as u32).collect() }
    /// Rows of neighbours that a strip needs on each side to fill its gaps.
    fn margin(&self) -> usize { (self.spec.reach / self.spec.cell).ceil() as usize }

    /// What a strip needs from this builder: its rows and their margin, for `take`.
    pub fn share(&self, a: usize, b: usize) -> Vec<u8> {
        let (nx, nz, m) = (self.nx, self.nz, self.margin());
        let cols: Vec<usize> = (a.saturating_sub(m) * nx..(b + m).min(self.ny) * nx).filter(|c| self.hits[*c] > 0).collect();
        let mut beds: Vec<(usize, u32, f32)> = self.beds.iter().filter(|(c, _)| (a.saturating_sub(m) * nx..(b + m).min(self.ny) * nx).contains(c)).flat_map(|(c, v)| v.iter().map(|q| (*c, q.0, q.1))).collect();
        beds.sort_unstable_by_key(|q| (q.0, q.1));
        // The counts go with one strip only, so that they are added up once.
        let whole = a == 0;
        let mut parts: Vec<[u32; 4]> = cols.iter().filter_map(|c| self.parts.get(c).map(|v| v.iter().map(|q| [*c as u32, q.0, q.1, q.2]))).flatten().collect();
        parts.sort_unstable();
        let mut o = Vec::with_capacity(20 + cols.len() * (8 + nz * 4) + beds.len() * 12 + parts.len() * 16);
        for v in [cols.len(), beds.len(), parts.len(), if whole { self.lines } else { 0 }, if whole { self.pings } else { 0 }] { o.extend((v as u32).to_le_bytes()); }
        for c in &cols { o.extend((*c as u32).to_le_bytes()); o.extend(self.hits[*c].to_le_bytes()); }
        for (c, l, v) in beds { o.extend((c as u32).to_le_bytes()); o.extend(l.to_le_bytes()); o.extend(v.to_le_bytes()); }
        for c in &cols { let s = self.slot[*c] as usize * nz; for v in &self.sum[s..s + nz] { o.extend(v.to_le_bytes()); } }
        for v in parts.iter().flatten() { o.extend(v.to_le_bytes()); }
        o
    }
    /// Adds what another builder of the same volume shared.
    pub fn take(&mut self, b: &[u8]) -> Result<(), String> {
        let bad = || "a part of the volume did not arrive whole".to_string();
        let word = |i: usize| u32::from_le_bytes(b[i..i + 4].try_into().unwrap());
        if b.len() < 20 { return Err(bad()); }
        let (n, m, r, nz) = (word(0) as usize, word(4) as usize, word(8) as usize, self.nz);
        if b.len() != 20 + n * (8 + nz * 4) + m * 12 + r * 16 { return Err(bad()); }
        self.lines += word(12) as usize; self.pings += word(16) as usize;
        let (beds, sums) = (20 + n * 8, 20 + n * 8 + m * 12);
        for i in 0..n {
            let c = word(20 + i * 8) as usize;
            if c >= self.hits.len() { return Err(bad()); }
            self.hits[c] += word(24 + i * 8);
            let at = self.room(c);
            for (v, q) in self.sum[at].iter_mut().zip(b[sums + i * nz * 4..][..nz * 4].chunks_exact(4)) { *v += f32::from_le_bytes([q[0], q[1], q[2], q[3]]); }
        }
        for i in 0..r { let p = sums + n * nz * 4 + i * 16; self.part(word(p) as usize, word(p + 4), word(p + 8), word(p + 12)); }
        for i in 0..m { let p = beds + i * 12; self.beds.entry(word(p) as usize).or_default().push((word(p + 4), f32::from_bits(word(p + 8)))); }
        Ok(())
    }
    /// Turns the sums into means, once everything has been added.
    pub fn settle(&mut self) {
        for (c, h) in self.hits.iter().enumerate() { if *h > 1 {
            let s = self.slot[c] as usize * self.nz;
            let col = &mut self.sum[s..s + self.nz];
            match self.parts.get(&c) {
                None => for v in col { *v /= *h as f32; },
                // Each box is shared out among the pings that were recording at its depth.
                Some(p) => {
                    let all = h - p.iter().map(|q| q.2).sum::<u32>();
                    for (k, v) in col.iter_mut().enumerate() { *v /= (all + p.iter().filter(|q| (q.0..q.1).contains(&(k as u32))).map(|q| q.2).sum::<u32>()).max(1) as f32; }
                }
            }
        } }
    }
    /// The range of strengths in some rows, from surveyed cells only.
    pub fn spread(&self, a: usize, b: usize) -> Spread {
        let mut o = Spread { all: vec![0; Spread::BINS], peaks: vec![0; Spread::BINS], gaps: vec![], lines: self.lines, pings: self.pings };
        for c in (a * self.nx..b * self.nx).filter(|c| self.hits[*c] > 0) {
            let s = self.slot[c] as usize * self.nz;
            let col = &self.sum[s..s + self.nz];
            for v in col { if *v > 0.0 { o.all[Spread::bin(*v)] += 1; } }
            o.peaks[Spread::bin(peak(col))] += 1;
        }
        // Where lines cross, how closely do they agree on the bed?
        for (c, v) in &self.beds { if (a * self.nx..b * self.nx).contains(c) && v.len() > 1 {
            let mut v = v.clone();
            v.sort_unstable_by_key(|q| q.0);
            o.gaps.extend(v.windows(2).map(|w| (w[0].1 - w[1].1).abs()));
        } }
        o
    }
    /// Fills narrow gaps between lines and puts the strengths of some rows on the log scale.
    pub fn fill(&self, a: usize, b: usize, spread: &Spread) -> Result<Part, String> {
        let (nx, ny, nz, s) = (self.nx, self.ny, self.nz, &self.spec);
        let at = |c: usize| { let s = self.slot[c] as usize * nz; s..s + nz };
        let ([lo, hi], usual) = (spread.log(), Spread::at(&spread.peaks, 0.5));
        let r = self.margin() as isize;
        let ring: Vec<(isize, isize, f64)> = (-r..=r).flat_map(|y| (-r..=r).map(move |x| (x, y, ((x * x + y * y) as f64).sqrt() * s.cell))).filter(|q| q.2 <= s.reach).collect();
        // Columns within reach of a surveyed one, in order.
        let mut within = vec![false; (b - a) * nx];
        for c in (a.saturating_sub(r as usize) * nx..(b + r as usize).min(ny) * nx).filter(|c| self.hits[*c] > 0) { for &(dx, dy, _) in &ring {
            let (i, j) = ((c % nx) as isize + dx, (c / nx) as isize + dy);
            if i >= 0 && i < nx as isize && j >= a as isize && j < b as isize { within[(j as usize - a) * nx + i as usize] = true; }
        } }
        let cols: Vec<u32> = (0..within.len()).filter(|c| within[*c]).map(|c| (c + a * nx) as u32).collect();
        if cols.len() as f64 * nz as f64 > 400e6 { return Err("the survey is too large for voxels this small".into()); }
        let (mut vox, mut first) = (vec![0u8; cols.len() * nz], vec![u32::MAX; cols.len()]);
        let (mut col, mut short, scale) = (vec![0f32; nz], vec![], 254.0 / (hi - lo));
        for (q, o) in cols.iter().map(|c| *c as usize).enumerate() {
            let (x, y) = (o % nx, o / nx);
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
            // Boxes that a neighbour never recorded take nothing from it.
            let (mut sum, mut low, mut by) = (0f32, 0f32, 0f32);
            short.clear();
            for &(c, d) in &near {
                // Across a gap this makes the bed a straight ramp from one line to the next.
                let w = if close > s.cell * 1.5 { (1.0 / (d * d)) as f32 } else { (-0.5 * (d / sig).powi(2)).exp() as f32 };
                if w > 1e-3 { if let Some(v) = self.beds.get(&c) { by += w; low += w * v.iter().map(|q| q.1).sum::<f32>() / v.len() as f32; } }
                let g = ((-0.5 * (d / sig).powi(2)).exp() * (self.hits[c] as f64).sqrt().min(4.0)) as f32;
                if g < 1e-3 { continue; }
                sum += g;
                for (a, b) in col.iter_mut().zip(&self.sum[at(c)]) { *a += b * g; }
                let (lo, hi) = self.heard(c);
                if (lo, hi) != (0, nz) { if short.is_empty() { short.resize(nz, 0f32); } for v in &mut short[..lo] { *v += g; } for v in &mut short[hi..] { *v += g; } }
            }
            if sum <= 0.0 { continue; }
            if short.is_empty() { for v in &mut col { *v /= sum; } } else { for (v, q) in col.iter_mut().zip(&short) { let w = sum - q; *v = if w > sum * 1e-4 { *v / w } else { 0.0 }; } }
            // Lines bring their own bed. Points from an export have none, so it is looked for here.
            let k = if self.beds.is_empty() { first_return(&col, usual, s.pick) } else { (by > 0.0).then(|| (low / by / s.dz as f32).round()).filter(|k| *k >= 0.0 && *k < nz as f32).map(|k| k as usize) };
            if let Some(k) = k { first[q] = k as u32; }
            for (a, v) in vox[q * nz..(q + 1) * nz].iter_mut().zip(&col) { *a = 1 + ((v.max(1.0).ln() - lo) * scale).clamp(0.0, 254.0) as u8; }
        }
        Ok(Part { cols, first, vox })
    }
}

/// One strip of a finished volume. `first` is each column's first return, or MAX.
pub struct Part { pub cols: Vec<u32>, pub first: Vec<u32>, pub vox: Vec<u8> }

/// How strong the readings are, counted in bins 0.2% wide so that strips can be added together.
pub struct Spread { all: Vec<u32>, peaks: Vec<u32>, gaps: Vec<f32>, lines: usize, pings: usize }
impl Spread {
    const BINS: usize = 1 << 17;
    fn bin(v: f32) -> usize { (v.max(0.0).to_bits() >> 14) as usize }
    fn at(bins: &[u32], share: f64) -> f32 {
        let n: u64 = bins.iter().map(|v| *v as u64).sum();
        let (want, mut seen) = ((n.max(1) - 1) as f64 * share, 0);
        for (i, v) in bins.iter().enumerate() { seen += *v as u64; if seen as f64 > want { return f32::from_bits((i as u32) << 14 | 1 << 13); } }
        0.0
    }
    /// Ends of the log scale.
    fn log(&self) -> [f32; 2] { let p = |s| Self::at(&self.all, s).max(1.0).ln(); let lo = p(0.4); [lo, p(0.9995).max(lo + 0.1)] }
    pub fn write(&self) -> Vec<u8> {
        let mut o = vec![];
        for v in [self.gaps.len() as u32, self.lines as u32, self.pings as u32] { o.extend(v.to_le_bytes()); }
        for v in self.all.iter().chain(&self.peaks) { o.extend(v.to_le_bytes()); }
        for v in &self.gaps { o.extend(v.to_le_bytes()); }
        o
    }
    /// Several, one after another, as one.
    pub fn read(b: &[u8]) -> Result<Spread, String> {
        let mut o = Spread { all: vec![0; Self::BINS], peaks: vec![0; Self::BINS], gaps: vec![], lines: 0, pings: 0 };
        let w: Vec<u32> = b.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        let mut w = &w[..];
        while !w.is_empty() {
            let n = 3 + 2 * Self::BINS + w[0] as usize;
            if w.len() < n { return Err("a part of the volume did not arrive whole".into()); }
            o.lines += w[1] as usize; o.pings += w[2] as usize;
            for (a, v) in o.all.iter_mut().zip(&w[3..]) { *a += v; }
            for (a, v) in o.peaks.iter_mut().zip(&w[3 + Self::BINS..]) { *a += v; }
            o.gaps.extend(w[3 + 2 * Self::BINS..n].iter().map(|v| f32::from_bits(*v)));
            w = &w[n..];
        }
        Ok(o)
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
    /// Puts finished strips together, in order from the south, and picks the bed.
    pub fn join(s: Spec, parts: Vec<Part>, spread: &Spread, note: &str) -> Result<Volume, String> {
        let Builder { nx, ny, nz, .. } = Builder::new(s.clone())?;
        let surveyed: u64 = spread.peaks.iter().map(|v| *v as u64).sum();
        if surveyed == 0 { return Err("no data falls inside this area and depth range".into()); }
        if spread.all.iter().all(|v| *v == 0) { return Err("every reading here is zero".into()); }
        let count: usize = parts.iter().map(|p| p.cols.len()).sum();
        if count as f64 * nz as f64 > 400e6 { return Err("the survey is too large for voxels this small".into()); }
        let (mut cols, mut vox, mut first) = (vec![u32::MAX], Vec::with_capacity((count + 1) * nz), vec![None; nx * ny]);
        vox.resize(nz, 0u8);
        for p in parts {
            for (c, k) in p.cols.iter().zip(&p.first) { if *k != u32::MAX { first[*c as usize] = Some(*k as usize); } }
            cols.extend(p.cols); vox.extend(p.vox);
        }
        let slot = slots(&cols, nx * ny);
        // Bed: the first return, without picks far from those within about 1.5 m, then a 5 x 5 median.
        let mut v: Vec<usize> = vec![];
        let mut near = |f: &Vec<Option<usize>>, c: usize, r: usize, step: usize| -> Option<usize> {
            let (x, y) = (c % nx, c / nx);
            v.clear();
            v.extend((y.saturating_sub(r)..(y + r + 1).min(ny)).step_by(step).flat_map(|j| (x.saturating_sub(r)..(x + r + 1).min(nx)).step_by(step).map(move |i| j * nx + i)).filter_map(|q| f[q]));
            if v.is_empty() { return None; }
            let m = v.len() / 2;
            Some(*v.select_nth_unstable(m).1)
        };
        let wide = ((1.5 / s.cell).round() as usize).max(2);
        let odd = (0.3 / s.dz).round() as usize;
        let kept: Vec<Option<usize>> = (0..nx * ny).map(|c| {
            let (k, m) = (first[c]?, near(&first, c, wide, (wide / 5).max(1))?);
            Some(if k.abs_diff(m) > odd { m } else { k })
        }).collect();
        let bed = (0..nx * ny).map(|c| if vox[slot[c] as usize * nz] == 0 { NO_BED } else { near(&kept, c, 2, 1).map_or(NO_BED, |k| k as u16) }).collect();
        let mut gaps = spread.gaps.clone();
        gaps.sort_by(f32::total_cmp);
        let agree = gaps.get(gaps.len() / 2).map_or("null".into(), |g| format!("{:.1}", g * 100.0));
        let [lo, hi] = spread.log();
        let info = format!("{{\"version\":1,\"nx\":{nx},\"ny\":{ny},\"nz\":{nz},\"cell\":{},\"dz\":{},\"reach\":{},\"pick\":{},\"from\":{},\"to\":{},\"area\":[{:.2},{:.2},{:.2},{:.2}],\"lines\":{},\"pings\":{},\"crossed_pct\":{:.0},\"bed_agreement_cm\":{agree},\"log\":[{lo:.4},{hi:.4}],\"crossings\":{},\"note\":\"{}\"}}",
            s.cell, s.dz, s.reach, s.pick, s.from, s.to, s.area[0], s.area[1], s.area[2], s.area[3], spread.lines, spread.pings, 100.0 * surveyed as f64 / (nx * ny) as f64, gaps.len(), note.replace(['"', '\\'], ""));
        Ok(Volume { spec: s, nx, ny, nz, vox, slot, cols, bed, info, log: [lo, hi] })
    }
    /// "SBP2", u32 length of the JSON, JSON padded to 4 bytes, bed (u16 per column), u32 count of
    /// columns stored, which ones they are (u32 each), then their voxels.
    pub fn save(&self) -> Vec<u8> {
        let mut j = self.info.clone().into_bytes();
        while j.len() % 4 != 0 { j.push(b' '); }
        let mut o = b"SBP2".to_vec();
        o.extend((j.len() as u32).to_le_bytes()); o.extend(&j);
        for b in &self.bed { o.extend(b.to_le_bytes()); }
        o.extend((self.cols.len() as u32 - 1).to_le_bytes());
        for c in &self.cols[1..] { o.extend(c.to_le_bytes()); }
        o.extend(&self.vox[self.nz..]);
        o
    }
    pub fn load(b: &[u8]) -> Result<Volume, String> {
        let bad = || "not a complete .sbpv volume".to_string();
        if b.len() < 8 || !matches!(&b[..4], b"SBPV" | b"SBP2") { return Err(bad()); }
        let n = u32::from_le_bytes([b[4], b[5], b[6], b[7]]) as usize;
        let info = String::from_utf8(b.get(8..8 + n).ok_or_else(bad)?.to_vec()).map_err(|_| bad())?.trim().to_string();
        let get = |k: &str| -> Result<f64, String> {
            let s = info.split(&format!("\"{k}\":")).nth(1).ok_or_else(bad)?;
            s[..s.find([',', '}', ']']).ok_or_else(bad)?].trim_start_matches('[').parse().map_err(|_| bad())
        };
        let (nx, ny, nz) = (get("nx")? as usize, get("ny")? as usize, get("nz")? as usize);
        let area: Vec<f64> = info.split("\"area\":[").nth(1).and_then(|s| s.split(']').next()).ok_or_else(bad)?.split(',').filter_map(|v| v.parse().ok()).collect();
        // Volumes saved by earlier versions lack the scale, so take a usual one.
        let log: Vec<f32> = info.split("\"log\":[").nth(1).and_then(|s| s.split(']').next()).map(|s| s.split(',').filter_map(|v| v.parse().ok()).collect()).unwrap_or_default();
        let columns = nx.checked_mul(ny).ok_or_else(bad)?;
        let d = &b[8 + n..];
        if columns == 0 || nz == 0 || d.len() < columns.checked_mul(2).ok_or_else(bad)? { return Err(bad()); }
        let (beds, d) = d.split_at(columns * 2);
        let (mut cols, mut vox) = (vec![u32::MAX], vec![0u8; nz]);
        if b[3] == b'2' {
            let count = u32::from_le_bytes(d.get(..4).ok_or_else(bad)?.try_into().unwrap()) as usize;
            if Some(d.len()) != count.checked_mul(4 + nz).and_then(|v| v.checked_add(4)) { return Err(bad()); }
            cols.extend(d[4..4 + count * 4].chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])));
            if cols[1..].iter().any(|c| *c as usize >= columns) { return Err(bad()); }
            vox.extend(&d[4 + count * 4..]);
        } else {
            // The first kind held every column, with or without data.
            if Some(d.len()) != columns.checked_mul(nz) { return Err(bad()); }
            for (c, v) in d.chunks_exact(nz).enumerate().filter(|(_, v)| v[0] > 0) { cols.push(c as u32); vox.extend(v); }
        }
        Ok(Volume { nx, ny, nz, bed: beds.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect(), vox, slot: slots(&cols, columns), cols,
            spec: Spec { cell: get("cell")?, dz: get("dz")?, reach: get("reach")?, from: get("from")?, to: get("to")?, area: area.try_into().map_err(|_| bad())?, pick: get("pick").unwrap_or(PICK) }, info, log: log.try_into().unwrap_or([3.0, 9.0]) })
    }

    /// The volume with everything outside the cut set to 0, except the thin weak rim that lets
    /// surfaces be placed between voxels.
    pub fn cut(&self, c: Cut) -> Vec<u8> {
        let nz = self.nz;
        let mut o = vec![0u8; self.vox.len()];
        let (top, bottom) = ((c.top / self.spec.dz).round() as i64, (c.bottom / self.spec.dz).round() as i64);
        for (q, c) in self.cols.iter().enumerate().skip(1) {
            let b = &self.bed[*c as usize];
            if *b == NO_BED { continue; }
            let a = (*b as i64 + top).clamp(0, nz as i64) as usize;
            let z = (*b as i64 + bottom).clamp(a as i64, nz as i64) as usize;
            o[q * nz + a..q * nz + z].copy_from_slice(&self.vox[q * nz + a..q * nz + z]);
        }
        if c.speck > 1 {
            let mut seen = vec![false; o.len()];
            let (mut body, mut todo) = (vec![], vec![]);
            for s in 0..o.len() {
                if seen[s] || o[s] < c.level { continue; }
                body.clear(); todo.push(s); seen[s] = true;
                while let Some(i) = todo.pop() {
                    body.push(i);
                    for j in self.beside(i) { if !seen[j] && o[j] >= c.level { seen[j] = true; todo.push(j); } }
                }
                if body.len() < c.speck { for i in &body { o[*i] = 0; } }
            }
        }
        o
    }

    /// The voxels touching a stored one. Those outside the volume come back as the empty column.
    fn beside(&self, i: usize) -> [usize; 6] {
        let (nx, nz) = (self.nx, self.nz);
        let (z, c) = (i % nz, self.cols[i / nz] as usize);
        let at = |ok: bool, c: usize| if ok { self.slot[c] as usize * nz + z } else { z };
        [if z > 0 { i - 1 } else { i }, if z + 1 < nz { i + 1 } else { i },
            at(c % nx > 0, c.wrapping_sub(1)), at(c % nx + 1 < nx, c + 1), at(c >= nx, c.wrapping_sub(nx)), at(c / nx + 1 < self.ny, c + nx)]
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
            let (z, q) = (i % nz, self.cols[i / nz] as usize);
            o.extend(self.place((q % self.nx) as f32, (q / self.nx) as f32, z as f32));
            o.extend([(*v - 1) as f32 / 254.0, (z as f32 - self.bed[q] as f32) * self.spec.dz as f32]);
        }
        o
    }

    /// Every voxel in the depths that can be shown whose strength is in `from..to`, weakest first,
    /// with its index for `bodies`. Four u16 each: east, north and depth index, then strength.
    /// Those of one strength are in scattered order, so that the first few are a fair sample of them.
    pub fn base(&self, from: u8, to: u16) -> (Vec<u16>, Vec<u32>) {
        let (nz, from) = (self.nz, from.max(1) as u16);
        let at_depth = |d: f64| (d / self.spec.dz).round() as i64;
        let (first, last) = (at_depth(SHOWN.0), at_depth(SHOWN.1));
        let each = |f: &mut dyn FnMut(usize, usize, usize, u16)| for (k, c) in self.cols.iter().enumerate().skip(1) {
            let q = *c as usize;
            if self.bed[q] == NO_BED { continue; }
            let b = self.bed[q] as i64;
            let (a, z) = ((b + first).clamp(0, nz as i64) as usize, (b + last).clamp(0, nz as i64) as usize);
            for i in k * nz + a..k * nz + z { let v = self.vox[i] as u16; if v >= from && v < to { f(i, q, i % nz, v); } }
        };
        let mut next = [0usize; 256];
        each(&mut |_, _, _, v| next[v as usize] += 1);
        let counts = next;
        let (mut n, mut start) = (0, [0usize; 256]);
        for (s, k) in start.iter_mut().zip(counts) { *s = n; n += k; }
        let step = counts.map(stride);
        next = [0; 256];
        let (mut o, mut at) = (vec![0u16; n * 4], vec![0u32; n]);
        each(&mut |i, q, z, v| {
            let s = v as usize;
            let k = start[s] + next[s];
            next[s] = (next[s] + step[s]) % counts[s];
            o[k * 4..k * 4 + 4].copy_from_slice(&[(q % self.nx) as u16, (q / self.nx) as u16, z as u16, v]);
            at[k] = i as u32;
        });
        (o, at)
    }
    /// For each voxel in `at`: how big a connected body it belongs to within the cut, as
    /// 1 + log2 of the voxel count, or 0 outside the cut.
    pub fn bodies(&self, c: Cut, at: &[u32]) -> Vec<u8> {
        let f = self.cut(Cut { speck: 0, ..c });
        let mut class = vec![0u8; f.len()];
        let (mut body, mut todo) = (vec![], vec![]);
        for s in at.iter().map(|s| *s as usize) {
            if class[s] != 0 || f[s] < c.level { continue; }
            body.clear(); todo.push(s); class[s] = 255;
            while let Some(i) = todo.pop() {
                body.push(i);
                for j in self.beside(i) { if class[j] == 0 && f[j] >= c.level { class[j] = 255; todo.push(j); } }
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
        let (mut pos, mut idx) = (vec![], vec![]);
        let mut slab = [vec![u32::MAX; nx * nz], vec![u32::MAX; nx * nz]];
        for y in 0..ny.saturating_sub(1) {
            slab.swap(0, 1);
            slab[1].fill(u32::MAX);
            for x in 0..nx - 1 {
              let four: [usize; 4] = std::array::from_fn(|i| self.slot[(y + (i >> 1)) * nx + x + (i & 1)] as usize * nz);
              if four == [0; 4] { continue; }
              for z in 0..nz - 1 {
                let v: [f32; 8] = std::array::from_fn(|i| f[four[i & 3] + z + (i >> 2)] as f32);
                let inside = v.iter().filter(|a| **a > lv).count();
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
        for way in 0..3 {
            let b = a.clone();
            for i in self.nz..b.len() { let n = self.beside(i); a[i] = ((b[n[way * 2]] as u16 + 2 * b[i] as u16 + b[n[way * 2 + 1]] as u16 + 2) / 4) as u8; }
        }
        a
    }

    /// An upright section along a path, `n` columns wide, one row per voxel of depth.
    /// Bytes are on the same scale as a line's section, with 0 for no data.
    pub fn slab(&self, path: &[[f64; 2]], n: usize) -> Vec<u8> {
        let (nz, c, [lo, hi]) = (self.nz, &self.spec, self.log);
        let lut: Vec<u8> = (0..256).map(|v| if v == 0 { 0 } else { (((lo + (v - 1) as f32 / 254.0 * (hi - lo)).exp().ln_1p() * 255.0 / 32768f32.ln()) + 0.5).clamp(1.0, 255.0) as u8 }).collect();
        let mut img = vec![0u8; n * nz];
        let long: Vec<f64> = path.windows(2).map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1])).collect();
        let (total, mut k, mut gone) = (long.iter().sum::<f64>(), 0, 0.0);
        if long.is_empty() { return img; }
        for i in 0..n {
            let m = (i as f64 + 0.5) / n as f64 * total;
            while k + 1 < long.len() && gone + long[k] < m { gone += long[k]; k += 1; }
            let (a, b, t) = (path[k], path[k + 1], if long[k] > 0.0 { (m - gone) / long[k] } else { 0.0 });
            let (x, y) = ((a[0] + t * (b[0] - a[0]) - c.area[0]) / c.cell, (a[1] + t * (b[1] - a[1]) - c.area[1]) / c.cell);
            let near: Vec<(usize, f32)> = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)].iter().filter_map(|(dx, dy)| {
                let (p, q) = (x.floor() + dx, y.floor() + dy);
                if p < 0.0 || q < 0.0 || p >= self.nx as f64 || q >= self.ny as f64 { return None; }
                let (o, w) = (q as usize * self.nx + p as usize, ((1.0 - (x - p).abs()) * (1.0 - (y - q).abs())) as f32);
                let o = self.slot[o] as usize;
                (o > 0 && w > 0.0).then_some((o, w))
            }).collect();
            let all: f32 = near.iter().map(|q| q.1).sum();
            if all < 0.4 { continue; }
            for z in 0..nz { img[z * n + i] = lut[(near.iter().map(|(o, w)| self.vox[o * nz + z] as f32 * w).sum::<f32>() / all).round() as usize]; }
        }
        img
    }

    /// Strongest return in a depth range below the bed, one byte per column, south row first.
    pub fn plan(&self, top: f64, bottom: f64) -> Vec<u8> {
        let (t, b, nz) = ((top / self.spec.dz).round() as i64, (bottom / self.spec.dz).round() as i64, self.nz as i64);
        self.bed.iter().zip(&self.slot).map(|(k, s)| {
            if *k == NO_BED { return 0; }
            let c = &self.vox[*s as usize * self.nz..][..self.nz];
            let a = (*k as i64 + t).clamp(0, nz);
            c[a as usize..(*k as i64 + b).clamp(a, nz) as usize].iter().cloned().max().unwrap_or(0)
        }).collect()
    }
}

/// The numbers in a row of text, split by spaces, tabs, commas or semicolons. A comma inside a number is a decimal point
/// where something else splits the row and there are no points in it.
pub fn cells(l: &str) -> Vec<Option<f64>> {
    let l = l.trim();
    let point = !l.contains('.') && l.contains(|c: char| c == ';' || c.is_whitespace());
    let b = l.as_bytes();
    let digit = |i: Option<usize>| i.and_then(|i| b.get(i)).is_some_and(u8::is_ascii_digit);
    let t: String = l.char_indices().map(|(i, c)| if c == ',' && point && digit(i.checked_sub(1)) && digit(Some(i + 1)) { '.' } else { c }).collect();
    t.split(|c: char| c.is_whitespace() || c == ',' || c == ';').filter(|s| !s.is_empty()).map(|s| s.parse::<f64>().ok()).collect()
}
/// How many rows of a file couldn't be read, leaving out blank ones and any heading above the first good row.
pub fn unread(t: &str) -> usize {
    t.lines().filter(|l| !l.trim().is_empty()).map(|l| { let v = cells(l); v.len() >= 4 && v[..4].iter().all(Option::is_some) }).skip_while(|good| !good).filter(|good| !good).count()
}
/// ASCII exports: X Y Z M per line. Returns the points, the factor that turns Z into metres, and whether that is unsure.
/// Exports from 2025 step 0.1 or 0.11 because they are in decimetres. A grid in metres with boxes 10 cm deep steps the same.
/// One less than half a metre deep in all would be no survey, so that one is in metres. Any other could be either.
pub fn read_ascii(t: &str) -> Result<(Vec<[f64; 4]>, f64, bool), String> {
    let p: Vec<[f64; 4]> = t.lines().filter_map(|l| {
        let v = cells(l);
        Some([(*v.first()?)?, (*v.get(1)?)?, (*v.get(2)?)?, (*v.get(3)?)?])
    }).filter(|q| q.iter().all(|v| v.is_finite())).collect();
    if p.len() < 10 { return Err("no X Y Z strength rows found".into()); }
    let r = |q: usize| p.iter().fold((f64::MAX, f64::MIN), |m, v| (m.0.min(v[q]), m.1.max(v[q])));
    let (x, y, far) = (r(0), r(1), r(2));
    // A whole survey within half of one unit, at places a longitude and latitude could have.
    if x.0 >= -180.0 && x.1 <= 360.0 && y.0 >= -90.0 && y.1 <= 90.0 && x.1 - x.0 < 0.5 && y.1 - y.0 < 0.5 { return Err("the first two columns look like degrees. They need to be east and north in metres".into()); }
    let mut z: Vec<i64> = p.iter().take(400_000).map(|q| (q[2].abs() * 1000.0).round() as i64).collect();
    z.sort_unstable(); z.dedup();
    let mut d: Vec<i64> = z.windows(2).map(|w| w[1] - w[0]).collect();
    d.sort_unstable();
    let step = d.get(d.len() / 2).copied().unwrap_or(0);
    let either = (90..=125).contains(&step);
    let deep = z[z.len() - 1] - z[0];
    let tenths = either && deep >= 5000;
    // Steps of 1 to 5 over more than 50 would be a very deep and coarse grid in metres, and an ordinary one in centimetres.
    let hundredths = (900..=5250).contains(&step) && deep >= 50_000;
    let k = if hundredths { 0.01 } else if tenths { 0.1 } else { 1.0 };
    if (far.1 - far.0) * k > 1000.0 || far.0.abs().max(far.1.abs()) * k > 12_000.0 { return Err(format!("the third column runs from {} to {}, too far to be depths in metres. Check its units and the decimal separator", far.0, far.1)); }
    Ok((p, k, tenths || hundredths))
}

/// Some exports are not grids but the pings of survey lines, one after another. Returns the path of
/// each line, thinned to a point every 25 cm, or nothing for a grid.
pub fn tracks(p: &[[f64; 4]]) -> Vec<Vec<[f64; 2]>> {
    let mut at: Vec<[f64; 2]> = p.iter().map(|q| [q[0], q[1]]).collect();
    at.dedup();
    let kinds = |f: &dyn Fn(&[f64; 2]) -> (i64, i64)| { let mut v: Vec<_> = at.iter().map(f).collect(); v.sort_unstable(); v.dedup(); v.len() };
    let r = |v: f64| (v * 1000.0).round() as i64;
    let (all, x, y) = (kinds(&|q| (r(q[0]), r(q[1]))), kinds(&|q| (r(q[0]), 0)), kinds(&|q| (r(q[1]), 0)));
    // Grids reuse a few eastings and northings. Lines hardly repeat them, and visit each place once.
    if all < 20 || x.max(y) * 4 < all || at.len() * 4 > all * 5 { return vec![]; }
    let gap = |a: &[f64; 2], b: &[f64; 2]| (a[0] - b[0]).hypot(a[1] - b[1]);
    let mut d: Vec<f64> = at.windows(2).map(|w| gap(&w[0], &w[1])).collect();
    d.sort_by(f64::total_cmp);
    let jump = (d[d.len() / 2] * 20.0).max(2.0);
    let mut out: Vec<Vec<[f64; 2]>> = vec![vec![at[0]]];
    for w in at.windows(2) {
        if gap(&w[0], &w[1]) > jump { out.last_mut().unwrap().push(w[0]); out.push(vec![w[1]]); }
        else if gap(out.last().unwrap().last().unwrap(), &w[1]) >= 0.25 { out.last_mut().unwrap().push(w[1]); }
    }
    out.last_mut().unwrap().push(at[at.len() - 1]);
    out.retain(|t| t.windows(2).map(|w| gap(&w[0], &w[1])).sum::<f64>() > 1.0);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn spec() -> Spec { Spec { cell: 0.1, dz: 0.02, reach: 0.3, from: 1.0, to: 3.0, area: [0.0, 0.0, 4.0, 3.0], pick: PICK } }
    /// Built in strips by several workers, a volume is the same as when built in one go.
    #[test]
    fn strips_join_into_the_same_volume() {
        let line = |n: usize| {
            let f = RawFile { samples: 300, sample_rate: 75_000.0, sound_speed: 1500.0, lf_hz: 10_000, ..Default::default() };
            let t: Vec<[f64; 3]> = (0..60).map(|i| { let q = i as f64 * 0.06; if n % 2 == 0 { [q, 0.3 + n as f64 * 0.4, 0.0] } else { [0.2 + n as f64 * 0.5, q * 0.8, 0.0] } }).collect();
            let e: Vec<Vec<f32>> = (0..60).map(|i| (0..300).map(|k| if k > 150 + n && k < 158 + n { 9000.0 } else { ((i * 7 + k * 13 + n * 31) % 97) as f32 * 8.0 }).collect()).collect();
            (f, t, e)
        };
        let lines: Vec<_> = (0..6).map(line).collect();
        let add = |b: &mut Builder, n: usize| b.add_line(n as u32, &lines[n].0, &lines[n].1, &lines[n].2, &[151.0 + n as f32; 60], 0.0);
        let mut b = Builder::new(spec()).unwrap();
        for n in 0..6 { add(&mut b, n); }
        let whole = b.finish("x").unwrap();
        let mut some: Vec<Builder> = (0..3).map(|_| Builder::new(spec()).unwrap()).collect();
        for n in [5, 2, 0, 4, 1, 3] { add(&mut some[n % 3], n); }
        assert_eq!(some.iter().map(|b| b.rows().len()).max(), Some(whole.ny));
        let edges = [0, 9, 20, whole.ny];
        let strips: Vec<Builder> = edges.windows(2).map(|w| { let mut s = Builder::new(spec()).unwrap(); for b in &some { s.take(&b.share(w[0], w[1])).unwrap(); } s.settle(); s }).collect();
        let spread = Spread::read(&strips.iter().zip(edges.windows(2)).flat_map(|(s, w)| s.spread(w[0], w[1]).write()).collect::<Vec<_>>()).unwrap();
        let parts = strips.iter().zip(edges.windows(2)).map(|(s, w)| s.fill(w[0], w[1], &spread).unwrap()).collect();
        let v = Volume::join(spec(), parts, &spread, "x").unwrap();
        assert!(v.info == whole.info && v.cols == whole.cols && v.bed == whole.bed, "{} {}", v.info, whole.info);
        assert!(v.info.contains("\"lines\":6,\"pings\":") && !v.info.contains("null"), "{}", v.info);
        assert!(v.vox.iter().zip(&whole.vox).all(|(a, b)| a.abs_diff(*b) < 2));
        assert!(Builder::new(spec()).unwrap().take(&[0; 24]).is_err());
    }
    /// A line that stopped recording at 2 m says nothing about what lies below, whether it is the same column or the next.
    #[test]
    fn what_was_never_recorded_is_not_taken_for_silence() {
        let f = RawFile { samples: 300, sample_rate: 75_000.0, sound_speed: 1500.0, lf_hz: 10_000, ..Default::default() };
        let t = |n: f64| -> Vec<[f64; 3]> { (0..41).map(|i| [i as f64 * 0.1, n, 0.0]).collect() };
        let e = |long: usize| vec![(0..long).map(|k| if (150..156).contains(&k) { 9000.0 } else if k >= 200 { 1000.0 } else { 50.0 }).collect::<Vec<f32>>(); 41];
        let build = |short: bool| {
            let mut b = Builder::new(spec()).unwrap();
            b.add_line(0, &f, &t(1.0), &e(300), &[150.0; 41], 0.0);
            if short { for n in 1..4 { b.add_line(n, &RawFile { samples: 200, ..f.clone() }, &t(1.0), &e(200), &[150.0; 41], 0.0); } b.add_line(4, &RawFile { samples: 200, ..f.clone() }, &t(1.1), &e(200), &[150.0; 41], 0.0); }
            // And the same by way of strips, as the page does it.
            let mut s = Builder::new(spec()).unwrap(); s.take(&b.share(0, b.ny)).unwrap(); let (v, w) = (b.finish("x").unwrap(), s.finish("x").unwrap()); assert!(v.vox == w.vox); v
        };
        let (one, all) = (build(false), build(true));
        let deep = |v: &Volume, row: usize| v.vox[v.slot[row * v.nx + 20] as usize * v.nz..][..v.nz][60..90].iter().map(|q| *q as f64).sum::<f64>() / 30.0;
        assert!((deep(&one, 10) - deep(&all, 10)).abs() < 2.0, "{} {}", deep(&one, 10), deep(&all, 10));
        assert!((deep(&one, 10) - deep(&all, 11)).abs() < 2.0, "{} {}", deep(&one, 10), deep(&all, 11));
    }
    /// Two lines 1 m apart along a slope of 20%, with a layer 1 m down that is twice as strong as the bed.
    #[test]
    fn the_bed_follows_a_slope_and_no_filter_moves_it() {
        let file = |n: usize| { let bed = 150 + n * 20; (bed, RawFile { samples: 400, sample_rate: 75_000.0, sound_speed: 1500.0, lf_hz: 10_000, start: 1.0, zero: 0.0,
            pings: (0..60).map(|_| crate::raw::Ping { lf: (0..400).map(|k| { let on = |a: usize, v: f32| if k >= a && k < a + 30 { v } else { 0.0 }; ((on(bed, 8000.0) + on(bed + 100, 16_000.0)) * (k as f32 * std::f32::consts::TAU * 10_000.0 / 75_000.0).sin()) as i16 }).collect(), ..Default::default() }).collect(), ..Default::default() }) };
        let build = |flt: crate::filter::Filters| {
            let mut b = Builder::new(Spec { reach: 1.0, from: 0.5, to: 3.5, ..spec() }).unwrap();
            for n in 0..2 { let (_, f) = file(n); let t: Vec<[f64; 3]> = (0..60).map(|i| [i as f64 * 0.06, 1.0 + n as f64, 0.0]).collect(); b.add_line(n as u32, &f, &t, &flt.apply(&f, false), &flt.bed(&f, false, PICK), 0.0); }
            b.finish("x").unwrap()
        };
        let plain = build(Default::default());
        let at = |v: &Volume, row: usize| 0.5 + v.bed[row * v.nx + 20] as f64 * 0.02;
        for row in 10..=20 { let want = 1.5 + (row - 10) as f64 * 0.02; assert!((at(&plain, row) - want).abs() < 0.05, "{row}: {} {want}", at(&plain, row)); }
        assert!(build(crate::filter::Filters { gain: 20.0, ..Default::default() }).bed == plain.bed);
    }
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

    #[test]
    fn zeros_outside_the_survey_are_not_data() {
        let mut b = Builder::new(Spec { area: [0.0, 0.0, 12.0, 3.0], ..spec() }).unwrap();
        let mut p = vec![];
        for i in 0..=120 { for j in 0..=30 { for k in 0..100 {
            let z = 1.01 + k as f64 * 0.02;
            p.push([i as f64 * 0.1, j as f64 * 0.1, -z, if i > 40 { 0.0 } else if (1.5..1.56).contains(&z) { 9000.0 } else { 20.0 }]);
        } } }
        b.add_points(&p, 1.0);
        let v = b.finish("test").unwrap();
        assert!((v.bed[15 * v.nx + 20] as f64 * 0.02 + 1.0 - 1.5).abs() < 0.05);
        assert_eq!(v.bed[15 * v.nx + 90], NO_BED);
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
    fn the_bed_threshold_can_be_moved() {
        // A faint layer at 1.2 m over a strong bed at 1.5 m.
        let bed = |pick: f64| {
            let mut b = Builder::new(Spec { pick, ..spec() }).unwrap();
            let p: Vec<[f64; 4]> = (0..=40).flat_map(|i| (0..=30).flat_map(move |j| (0..100).map(move |k| {
                let z = 1.01 + k as f64 * 0.02;
                [i as f64 * 0.1, j as f64 * 0.1, -z, if (1.5..1.56).contains(&z) { 9000.0 } else if (1.2..1.26).contains(&z) { 2700.0 } else { 20.0 }]
            }))).collect();
            b.add_points(&p, 1.0);
            let v = b.finish("test").unwrap();
            assert_eq!(Volume::load(&v.save()).unwrap().spec.pick, pick);
            v.bed[15 * v.nx + 20] as f64 * 0.02 + 1.0
        };
        assert!((bed(0.4) - 1.5).abs() < 0.03 && (bed(0.2) - 1.2).abs() < 0.03);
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
        let (p, at) = v.base(100, 256);
        assert_eq!(p.len(), at.len() * 4);
        let b = v.bodies(c, &at);
        assert_eq!(b.iter().filter(|k| **k > 0).count() * 5, v.points(c).len());
        assert_eq!(b.iter().filter(|k| **k > 6).count() * 5, v.points(Cut { speck: 64, ..c }).len());
    }

    #[test]
    fn no_point_is_left_out() {
        let v = scene();
        let shown = v.cut(Cut { level: 1, top: SHOWN.0, bottom: SHOWN.1, speck: 0 });
        let (p, at) = v.base(2, 256);
        assert_eq!(at.len(), shown.iter().filter(|k| **k >= 2).count());
        assert!(p.chunks_exact(4).zip(&at).all(|(p, i)| p[3] == v.vox[*i as usize] as u16 && p[2] as usize == *i as usize % v.nz));
        assert!(p.chunks_exact(4).zip(p.chunks_exact(4).skip(1)).all(|(a, b)| a[3] <= b[3]));
        let mut once = at.clone();
        once.sort_unstable(); once.dedup();
        assert_eq!(once.len(), at.len());
        // The first tenth of the commonest strength comes from all over the site.
        let common: Vec<u16> = p.chunks_exact(4).filter(|q| q[3] == p[3]).map(|q| q[0]).collect();
        let some = &common[..common.len() / 10];
        assert!(some.iter().min() == common.iter().min() && some.iter().max() == common.iter().max());
        // Fetched in two parts, it is the same list.
        let (mut a, b) = (v.base(2, 120), v.base(120, 256));
        a.0.extend(b.0); a.1.extend(b.1);
        assert!(a.0 == p && a.1 == at);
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
    fn a_section_cuts_through_the_cube() {
        let (v, n) = (scene(), 80);
        let s = v.slab(&[[0.0, 1.5], [1.0, 1.5], [4.0, 1.5]], n);
        let at = |x: f64, z: f64| s[((z - 1.0) / 0.02) as usize * n + (x / 4.0 * n as f64) as usize];
        assert_eq!(s.len(), n * v.nz);
        assert!(at(2.0, 1.53) > at(2.0, 2.25) && at(2.0, 2.25) > at(0.6, 2.25) + 50 && at(3.4, 2.25) < at(2.0, 2.25) - 50);
        // 9000 at the bed, on the scale used for a line's own section.
        assert!((at(1.0, 1.53) as f32 - 9000f32.ln_1p() * 255.0 / 32768f32.ln()).abs() < 12.0, "{}", at(1.0, 1.53));
        assert!(v.slab(&[[-3.0, 1.5], [-1.0, 1.5]], 10).iter().all(|b| *b == 0));
        assert_eq!(Volume::load(&v.save()).unwrap().slab(&[[0.0, 1.5], [4.0, 1.5]], n), s);
    }

    #[test]
    fn save_and_load_round_trip() {
        let v = scene();
        let w = Volume::load(&v.save()).unwrap();
        assert!(w.vox == v.vox && w.bed == v.bed && w.cols == v.cols && w.slot == v.slot && w.spec.area == v.spec.area);
        assert!(Volume::load(&v.save()[..5000]).is_err());
    }

    #[test]
    fn lines_are_told_from_grids() {
        let deep = |x: f64, y: f64| (0..5).map(move |k| [(x * 100.0).round() / 100.0, (y * 100.0).round() / 100.0, k as f64, 1.0]);
        let line = |x: f64| (0..1000).flat_map(move |i| deep(x + i as f64 * 0.02, 5.0 + i as f64 * 0.011));
        let t = tracks(&line(0.0).chain(line(100.0)).collect::<Vec<_>>());
        assert_eq!(t.len(), 2);
        assert!((t[0].windows(2).map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1])).sum::<f64>() - 22.8).abs() < 0.3);
        assert!(tracks(&(0..50).flat_map(|i| (0..40).flat_map(move |j| deep(i as f64 * 0.2, j as f64 * 0.2))).collect::<Vec<_>>()).is_empty());
    }

    #[test]
    fn decimetre_exports_are_spotted() {
        let row = |k: f64, s: f64| format!("392480.1 6453938.9 -{:.2} 1471", 10.0 + k * s);
        let t = |s: f64| (0..50).map(|k| row(k as f64, s)).collect::<Vec<_>>().join("\n");
        assert_eq!(read_ascii(&format!("X Y Z M\n{}", t(0.107))).unwrap().1, 0.1);
        let (_, k, unsure) = read_ascii(&t(0.03)).unwrap(); assert!(k == 1.0 && !unsure);
        // Steps of 0.1 could be either, which is said. Three metres of them are not three tenths of a metre of survey.
        assert!(read_ascii(&(0..90).map(|k| row(k as f64, 0.1)).collect::<Vec<_>>().join("\n")).unwrap().2);
        let (_, k, unsure) = read_ascii(&(0..30).map(|k| row(k as f64, 0.1)).collect::<Vec<_>>().join("\n")).unwrap(); assert!(k == 1.0 && !unsure);
        // The same survey written in centimetres, down to 9 m.
        let (_, k, unsure) = read_ascii(&(0..900).map(|k| row(k as f64, 1.0)).collect::<Vec<_>>().join("\n")).unwrap(); assert!(k == 0.01 && unsure);
        // Decimal commas, degrees, millimetres and broken rows.
        let comma: String = (0..30).map(|i| format!("458{i},12;6458999,5;{},25;100\n", 5 + i % 3)).collect();
        assert_eq!(read_ascii(&comma).unwrap().0[1], [4581.12, 6458999.5, 6.25, 100.0]);
        assert_eq!(cells("1,2,3,4"), cells("1, 2, 3, 4"));
        assert!(read_ascii(&(0..30).map(|i| format!("115.86{i} -32.04{i} 5 100\n")).collect::<String>()).unwrap_err().contains("degrees"));
        assert!(read_ascii(&(0..30).map(|i| format!("{i} {} {} 100\n", i * 2, 5990 + i * 60)).collect::<String>()).unwrap_err().contains("units"));
        assert_eq!(unread("X Y Z M\n1 2 3 4\n\n1 2 x 4\n1 2 3\n5 6 7 8\n"), 2);
    }
}
