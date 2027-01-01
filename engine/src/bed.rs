//! Where the riverbed or seabed is in each ping, and how far lines must move for it to agree where they cross.
use crate::raw::{Ping, RawFile};
use std::collections::BTreeMap;

/// The first echo reaching this share of the usual peak is the bed.
const SHARE: f32 = 0.4;

fn middle(v: &mut [f32]) -> f32 { let n = v.len() / 2; if v.is_empty() { 0.0 } else { *v.select_nth_unstable_by(n, f32::total_cmp).1 } }

/// A bed picked closer to the transducer than this, m, may be the outgoing pulse.
pub const CLOSE: f64 = 0.7;
/// The same where recording starts further down: this close to its start, if that is within reach of the pulse.
pub fn close(f: &RawFile) -> f64 { if f.start > 2.0 { 0.0 } else { CLOSE.max(f.start + 0.3) } }

/// The sample at the transducer itself.
pub fn transducer(f: &RawFile, p: &Ping) -> f64 { if f.corrected { f.zero - p.height / f.dz() } else { f.zero } }

/// The first sample past the outgoing pulse. The pulse rings on for a metre or more and can be louder than the bed,
/// so this looks for the quiet water between the two. 0 if recording started below the pulse, more than 2 m down.
fn past_pulse(f: &RawFile, e: &[Vec<f32>]) -> usize {
    if f.start > 2.0 || e.is_empty() { return 0; }
    let step = (e.len() / 200).max(1);
    let p: Vec<f32> = (0..f.samples).map(|k| middle(&mut e.iter().step_by(step).map(|q| q[k]).collect::<Vec<_>>()) + 1.0).collect();
    let mut after = p.clone();
    for k in (0..p.len().saturating_sub(1)).rev() { after[k] = after[k].max(after[k + 1]); }
    let (mut before, mut deep, mut at, mut loud) = (0f32, 0f32, 0, 0f32);
    for k in 0..p.len() { before = before.max(p[k]); let d = before.min(after[k]) / p[k]; if d > deep { (deep, at, loud) = (d, k, before); } }
    if deep < 4.0 || loud < 0.3 * after[0] { return 0; }
    let top = (0..=at).max_by(|a, b| p[*a].total_cmp(&p[*b])).unwrap_or(0);
    // The pulse is loudest at the transducer. Anything loudest further down is the bed.
    let deepest = if f.start > 0.3 { 0.3 } else { 1.0 - f.start };
    if (top as f64 - if f.corrected { 0.0 } else { crate::raw::START_SAMPLE }) * f.dz() > deepest { return 0; }
    (top..=at).find(|k| p[*k] <= 2.0 * p[at]).unwrap_or(at)
}

/// Where the outgoing pulse has died away, and the bed in every ping, in samples.
pub fn pick(f: &RawFile, e: &[Vec<f32>]) -> (usize, Vec<f32>) { pick_at(f, e, SHARE) }
/// The same, with another share of the usual peak to look for.
pub fn pick_at(f: &RawFile, e: &[Vec<f32>], share: f32) -> (usize, Vec<f32>) {
    let skip = past_pulse(f, e);
    let peaks: Vec<f32> = e.iter().map(|p| p[skip.min(p.len())..].iter().cloned().fold(0.0, f32::max)).collect();
    let usual = middle(&mut peaks.clone());
    let mut raw: Vec<f32> = e.iter().zip(&peaks).map(|(p, m)| (skip + p[skip.min(p.len())..].iter().position(|v| *v >= share * m.min(usual)).unwrap_or(0)) as f32).collect();
    // A shoal of fish can outlast that. Where the pick is well above the line's own bed, and there is quiet water under it
    // before an echo at the bed, the bed is the one below. Something standing on the bed has no such gap, and stays.
    let (away, gap, thin) = ((0.6 / f.dz()) as usize, (0.3 / f.dz()) as usize, raw.iter().step_by(8).cloned().collect::<Vec<_>>());
    for (i, p) in e.iter().enumerate() {
        let k = i / 8;
        let bed = middle(&mut thin[k.saturating_sub(50)..(k + 51).min(thin.len())].to_vec()) as usize;
        let (at, from) = (raw[i] as usize, bed.saturating_sub(away));
        if at >= from { continue; }
        let lim = share * peaks[i].min(usual);
        let Some(low) = (from..(bed + away).min(p.len())).find(|k| p[*k] >= lim) else { continue };
        let (mut run, mut most) = (0, 0);
        for v in &p[at..low] { run = if *v < lim { run + 1 } else { 0 }; most = most.max(run); }
        if most >= gap { raw[i] = low as f32; }
    }
    // Shorter strays: anything 30 cm from the middle value of the pings around it takes that value.
    let near = |v: &[f32], half: usize| -> Vec<f32> { (0..v.len()).map(|i| middle(&mut v[i.saturating_sub(half)..(i + half + 1).min(v.len())].to_vec())).collect() };
    let far = 0.3 / f.dz() as f32;
    let tidy: Vec<f32> = raw.iter().zip(near(&raw, 30)).map(|(v, m)| if (v - m).abs() > far { m } else { *v }).collect();
    (skip, near(&tidy, 2))
}

/// How many pings there are in so many seconds.
pub fn pings_in(f: &RawFile, seconds: f64) -> usize {
    let (n, whole) = (f.pings.len(), f.seconds());
    if whole > 0.0 { ((seconds * (n - 1) as f64 / whole).round() as usize).clamp(1, n) } else { 1 }
}

/// Averaged twice over this many values, with the ends held level.
pub fn calm(v: &[f32], width: usize) -> Vec<f32> {
    let half = (width / 2) as isize;
    let once = |v: &[f32]| -> Vec<f32> {
        let n = v.len() as isize;
        let at = |i: isize| v[i.clamp(0, n - 1) as usize] as f64;
        let mut sum: f64 = (-half..=half).map(at).sum();
        (0..n).map(|i| { let o = (sum / (2 * half + 1) as f64) as f32; sum += at(i + half + 1) - at(i - half); o }).collect()
    };
    if v.is_empty() { vec![] } else { once(&once(v)) }
}

/// Width of the squares in which lines are compared, m.
pub const SQUARE: f64 = 0.25;
/// The bed along one line: the square east and north, and the mean depth there in metres.
pub type Trace = Vec<(i32, i32, f32)>;

pub fn trace(f: &RawFile, track: &[[f64; 3]], bed: &[f32]) -> Trace {
    let mut m: BTreeMap<(i32, i32), (f64, u32)> = BTreeMap::new();
    for (q, b) in track.iter().zip(bed) {
        if !(q[0].is_finite() && q[1].is_finite()) { continue; }
        let s = m.entry(((q[0] / SQUARE).round() as i32, (q[1] / SQUARE).round() as i32)).or_default();
        s.0 += (*b as f64 - f.zero) * f.dz(); s.1 += 1;
    }
    m.into_iter().map(|((x, y), (d, n))| (x, y, (d / n as f64) as f32)).collect()
}

/// Two lines over the same square, and how much deeper the first finds the bed.
pub fn meetings(lines: &[Trace]) -> Vec<(usize, usize, f64)> {
    let mut all: Vec<(i32, i32, usize, f32)> = lines.iter().enumerate().flat_map(|(i, t)| t.iter().map(move |q| (q.0, q.1, i, q.2))).collect();
    all.sort_unstable_by_key(|q| (q.0, q.1, q.2));
    let mut o = vec![];
    for g in all.chunk_by(|a, b| (a.0, a.1) == (b.0, b.1)) { for i in 0..g.len() { for j in i + 1..g.len().min(i + 9) {
        o.push((g[i].2, g[j].2, (g[i].3 - g[j].3) as f64));
    } } }
    o
}
/// Still this far apart once the tide is out, m, is one line on the bed and the other on something else.
pub const STRAY: f64 = 0.5;
/// The meetings that agree to within STRAY once each line has moved by its shift.
pub fn agreeing(m: &[(usize, usize, f64)], shift: &[f64]) -> Vec<(usize, usize, f64)> {
    m.iter().filter(|q| (q.2 - shift[q.0] + shift[q.1]).abs() < STRAY).copied().collect()
}
/// The middle and the 90th percentile gap, in metres, once each line has moved by its shift.
pub fn gaps(m: &[(usize, usize, f64)], shift: &[f64]) -> Option<(f64, f64)> {
    let mut g: Vec<f64> = m.iter().map(|q| (q.2 - shift[q.0] + shift[q.1]).abs()).collect();
    g.sort_unstable_by(f64::total_cmp);
    (!g.is_empty()).then(|| (g[g.len() / 2], g[g.len() * 9 / 10]))
}

/// How much deeper each of `n` lines lies than the rest, m, from where they cross. The middle line is at 0, and a line
/// that meets others in fewer than four squares is left there. On a tidal site this is the tide.
/// Every meeting counts at first, however far apart, so a tide of metres is found. Then the strays are left out and it is done again.
pub fn shifts(m: &[(usize, usize, f64)], n: usize) -> Vec<f64> {
    let wide = solved(m, n, 30);
    solved(&agreeing(m, &wide), n, 6)
}
/// Which group of lines that meet each other each line is in. 0 is a line that meets too few others to be matched to them.
/// Nothing ties one group's depths to another's.
pub fn groups(m: &[(usize, usize, f64)], n: usize) -> Vec<usize> {
    let mut met = vec![0u32; n];
    for q in m { met[q.0] += 1; met[q.1] += 1; }
    let tied = |i: usize| met[i] > 3;
    let mut g: Vec<usize> = (0..n).map(|i| if tied(i) { i + 1 } else { 0 }).collect();
    fn top(g: &mut [usize], mut i: usize) -> usize { while g[i] != i + 1 { let up = g[i] - 1; g[i] = g[up]; i = up; } i }
    for q in m { if tied(q.0) && tied(q.1) { let (a, b) = (top(&mut g, q.0), top(&mut g, q.1)); g[a.max(b)] = a.min(b) + 1; } }
    let mut seen = vec![];
    (0..n).map(|i| if g[i] == 0 { 0 } else { let t = top(&mut g, i); seen.iter().position(|s| *s == t).unwrap_or_else(|| { seen.push(t); seen.len() - 1 }) + 1 }).collect()
}
fn solved(m: &[(usize, usize, f64)], n: usize, rounds: usize) -> Vec<f64> {
    let (mut s, group) = (vec![0f64; n], groups(m, n));
    let m: Vec<_> = m.iter().filter(|q| group[q.0] > 0 && group[q.1] > 0).collect();
    if m.is_empty() { return s; }
    for _ in 0..rounds {
        // Least squares, with each gap weighted down by its size last time, so wrong picks count for little.
        let (mut a, mut b, mut all) = (vec![0f64; n * n], vec![0f64; n], 0.0);
        for (i, j, d) in m.iter().map(|q| (q.0, q.1, q.2)) {
            let w = 1.0 / (d - s[i] + s[j]).abs().max(0.01);
            a[i * n + i] += w; a[j * n + j] += w; a[i * n + j] -= w; a[j * n + i] -= w; b[i] += w * d; b[j] -= w * d; all += w;
        }
        // A light pull to 0, as only differences are known.
        for i in 0..n { a[i * n + i] += all * 1e-6 + 1e-9; }
        s = solve(a, b);
    }
    // Each group is set about its own middle line.
    let mids: Vec<f64> = (1..=group.iter().cloned().max().unwrap_or(0)).map(|g| {
        let mut v: Vec<f64> = (0..n).filter(|i| group[*i] == g).map(|i| s[i]).collect();
        v.sort_unstable_by(f64::total_cmp);
        v[v.len() / 2]
    }).collect();
    (0..n).map(|i| if group[i] > 0 { s[i] - mids[group[i] - 1] } else { 0.0 }).collect()
}
/// Cholesky, for a symmetric matrix.
fn solve(mut a: Vec<f64>, mut b: Vec<f64>) -> Vec<f64> {
    let n = b.len();
    for j in 0..n {
        for k in 0..j { let c = a[j * n + k]; if c != 0.0 { for i in j..n { a[i * n + j] -= a[i * n + k] * c; } } }
        let d = a[j * n + j].max(1e-12).sqrt();
        for i in j..n { a[i * n + j] /= d; }
    }
    for i in 0..n { for k in 0..i { b[i] -= a[i * n + k] * b[k]; } b[i] /= a[i * n + i]; }
    for i in (0..n).rev() { for k in i + 1..n { b[i] -= a[k * n + i] * b[k]; } b[i] /= a[i * n + i]; }
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bed_is_found_past_the_pulse() {
        let f = RawFile { samples: 600, sample_rate: 70_275.0, sound_speed: 1500.0, ..Default::default() };
        // A pulse louder than the bed, quiet water, a fish on a few pings, then the bed.
        let e: Vec<Vec<f32>> = (0..300).map(|i| (0..600).map(|k| if k < 60 { 30_000.0 } else if k < 140 { 30_000.0 * 0.92f32.powi(k - 60) } else if k >= 400 { 3000.0 } else if (100..110).contains(&i) && k > 250 && k < 270 { 2500.0 } else { 40.0 }).collect()).collect();
        let (skip, bed) = pick(&f, &e);
        assert!((100..200).contains(&skip), "{skip}");
        assert!(bed.iter().all(|b| *b == 400.0));
        // A shoal over many pings is passed by, and a wreck standing on the bed is not.
        let over = |top: usize, end: usize| -> Vec<Vec<f32>> { (0..900).map(|i| (0..600).map(|k| if k >= 400 { 3000.0 } else if (300..500).contains(&i) && k >= top && k < end { 2500.0 } else { 40.0 }).collect()).collect() };
        assert!(pick(&f, &over(200, 240)).1.iter().all(|b| *b == 400.0));
        assert_eq!(pick(&f, &over(250, 400)).1[400], 250.0);
        // With no pulse, a layer under the bed must not make the bed look like one.
        let quiet: Vec<Vec<f32>> = (0..300).map(|_| (0..600).map(|k| if (400..420).contains(&k) { 9000.0 } else if (500..520).contains(&k) { 4000.0 } else { 40.0 }).collect()).collect();
        assert!(pick(&f, &quiet).1.iter().all(|b| *b == 400.0));
        // Recording that starts below the pulse has nothing to skip.
        assert_eq!(pick(&RawFile { start: 1.0, ..f }, &e).0, 0);
    }

    #[test]
    fn a_rising_tide_is_taken_out() {
        // Twelve lines each way over a sloping bed, with the tide coming in and one bad stretch.
        let tide = |i: usize| i as f64 * 0.01;
        let lines: Vec<Trace> = (0..24).map(|i| (0..60).map(|k| {
            let (x, y) = if i % 2 == 0 { (k, i as i32 * 2) } else { (i as i32 * 2, k) };
            (x, y, (5.0 + x as f64 * 0.01 + y as f64 * 0.02 + tide(i) + if i == 7 && k < 6 { 0.3 } else { 0.0 }) as f32)
        }).collect()).collect();
        let m = meetings(&lines);
        let s = shifts(&m, 24);
        for i in 1..24 { assert!((s[i] - s[0] - tide(i)).abs() < 0.004, "{i} {}", s[i] - s[0]); }
        assert!(gaps(&m, &s).unwrap().0 < 0.002 && gaps(&m, &[0.0; 24]).unwrap().0 > 0.03);
        assert_eq!(shifts(&[], 2), [0.0, 0.0]);
        // Two groups that never cross, with a metre of tide between them, and a line alone.
        let m: Vec<_> = (0..10).flat_map(|_| [(0, 1, 0.2), (3, 4, 0.4)]).collect();
        assert_eq!(groups(&m, 5), [1, 1, 0, 2, 2]);
        let s = shifts(&m, 5);
        assert!((s[0] - s[1] - 0.2).abs() < 1e-3 && (s[3] - s[4] - 0.4).abs() < 1e-3 && s[2] == 0.0, "{s:?}");
    }

    #[test]
    fn a_tide_of_metres_is_taken_out() {
        // Two metres over the day, far more than STRAY, with one pick in ten on something 1.2 m above the bed.
        let tide = |i: usize| 1.0 - (i as f64 / 39.0 * std::f64::consts::PI).cos();
        for seed in 1..=8u64 {
            let mut r = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
            let mut wrong = || { r ^= r << 13; r ^= r >> 7; r ^= r << 17; r % 10 == 0 };
            let lines: Vec<Trace> = (0..40).map(|i| (0..90).map(|k| {
                let (x, y) = if i % 2 == 0 { (k, i as i32 * 2) } else { (i as i32 * 2, k) };
                (x, y, (7.0 + x as f64 * 0.01 + tide(i) - if wrong() { 1.2 } else { 0.0 }) as f32)
            }).collect()).collect();
            let m = meetings(&lines);
            let s = shifts(&m, 40);
            for i in 1..40 { assert!((s[i] - s[0] - tide(i)).abs() < 0.01, "set {seed}, line {i}: {} for {}", s[i] - s[0], tide(i)); }
            let kept = agreeing(&m, &s);
            assert!(kept.len() < m.len() && kept.len() * 10 > m.len() * 7, "{} of {}", kept.len(), m.len());
            assert!(gaps(&kept, &s).unwrap().1 < 0.01);
        }
    }
}
