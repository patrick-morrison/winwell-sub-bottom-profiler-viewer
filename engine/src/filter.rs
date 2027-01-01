//! Signal filters, always applied in this order whatever order they are given in:
//!   band > ringing > envelope > despike > median > stack > noise > water > multiples > swell > gain > rise, with cut > agc
use crate::{bed, raw::{add_shifted, envelope, RawFile}};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Filters {
    /// Keep only this frequency band, kHz.
    pub band: Option<(f64, f64)>,
    /// Subtract the average waveform of this many neighbouring pings. Removes ringing, which
    /// repeats exactly from ping to ping. Can weaken very flat real layers.
    pub ringing: usize,
    /// Replace a ping sample more than this many times stronger than both neighbours.
    pub despike: f64,
    /// Average this many neighbouring pings.
    pub stack: usize,
    /// Subtract this many times each ping's own background noise level.
    pub noise: f64,
    /// Subtract this many times the mean level of the water above the bed.
    pub water: f64,
    /// Take this share off echoes that repeat at twice the range of the bed.
    pub multiples: f64,
    /// Take out bobbing: move each ping so the bed follows its own average over this long, s.
    pub swell: f64,
    /// Extra gain with depth below the bed, dB per metre.
    pub gain: f64,
    /// Even out strength down each ping over this window, m.
    pub agc: f64,
    /// Take the middle value of this many neighbouring pings.
    pub median: usize,
    /// Drop everything weaker than this share of full scale. With `rise` that is judged on the echo itself,
    /// before the one above is subtracted.
    pub cut: f64,
    /// Keep only how much the echo strengthens with depth, like ISE's Algo 1P.
    pub rise: bool,
}
/// The strongest value a file can hold.
const FULL: f64 = 32768.0;

pub const HELP: &str = "  Filters (ascii, section, grid and score), off unless given:
        --band 5-15     keep only these frequencies, kHz
        --ringing 401   remove echoes that repeat ping after ping, using this many pings
        (--ringing, --stack and --median take an odd number, and an even one goes up by one)
        --despike 4     drop one-ping spikes this many times stronger than their neighbours
        --stack 5       average this many neighbouring pings
        --median 3      take the middle value of this many neighbouring pings
        --rise          sharpen layers: keep only how much the echo strengthens with depth. Our version of ISE's Algo 1P
        --cut 5         drop everything under this percentage of full scale
        --noise 1.5     subtract this many times the background noise
        --water 1       subtract this many times the level of the water above the bed
        --multiples 100 take this percentage off the bed's repeat echoes, at twice its range
        --swell 2       take out bobbing quicker than about this many seconds
        --gain 6        extra gain below the bed, dB per metre
        --agc 1.0       even out strength down each ping over this window, m";

impl Filters {
    /// Takes one option if it is a filter. Returns false when the option is something else.
    pub fn take(&mut self, k: &str, mut val: impl FnMut() -> Result<String, String>) -> Result<bool, String> {
        let n = |s: String| s.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).ok_or(format!("{k} needs a number"));
        match k {
            "--band" => {
                let s = val()?;
                let (a, b) = s.split_once('-').and_then(|(a, b)| Some((a.parse::<f64>().ok()?, b.parse::<f64>().ok()?))).filter(|(a, b)| *a > 0.0 && b > a).ok_or("--band looks like 5-15")?;
                self.band = Some((a, b));
            }
            "--ringing" => self.ringing = n(val()?)? as usize | 1, "--stack" => self.stack = n(val()?)? as usize | 1,
            "--despike" => self.despike = n(val()?)?, "--noise" => self.noise = n(val()?)?,
            "--median" => self.median = n(val()?)? as usize | 1, "--rise" => self.rise = true, "--cut" => self.cut = n(val()?)? / 100.0,
            "--water" => self.water = n(val()?)?, "--multiples" => self.multiples = n(val()?)?.min(100.0) / 100.0, "--swell" => self.swell = n(val()?)?,
            "--gain" => self.gain = n(val()?)?, "--agc" => self.agc = n(val()?)?,
            _ => return Ok(false),
        }
        Ok(true)
    }
    pub fn describe(&self) -> String {
        let mut v = vec![];
        if let Some((a, b)) = self.band { v.push(format!("band {a}-{b} kHz")); }
        if self.ringing > 1 { v.push(format!("ringing {}", self.ringing)); }
        if self.despike > 0.0 { v.push(format!("despike {}", self.despike)); }
        if self.median > 1 { v.push(format!("median {}", self.median)); }
        if self.stack > 1 { v.push(format!("stack {}", self.stack)); }
        if self.noise > 0.0 { v.push(format!("noise {}", self.noise)); }
        if self.water > 0.0 { v.push(format!("water noise {}", self.water)); }
        if self.multiples > 0.0 { v.push(format!("multiples {}%", (self.multiples * 100.0).round())); }
        if self.swell > 0.0 { v.push(format!("swell {} s", self.swell)); }
        if self.gain > 0.0 { v.push(format!("gain {} dB/m", self.gain)); }
        if self.rise { v.push("sharpened".into()); }
        if self.cut > 0.0 { v.push(format!("cut {}%", (self.cut * 1000.0).round() / 10.0)); }
        if self.agc > 0.0 { v.push(format!("agc {} m", self.agc)); }
        if v.is_empty() { "none".into() } else { v.join(", ") }
    }

    /// Whether a cycle of the signal covers a number of samples that layers can be sharpened with.
    pub fn sharpens(f: &RawFile, hf: bool) -> Option<isize> {
        let cycle = (f.sample_rate / if hf { f.hf_hz } else { f.lf_hz } as f64).round() as isize;
        (3..200).contains(&cycle).then_some(cycle)
    }
    /// What these filters can't do to this file, as an error, and what they may spoil, as a warning.
    pub fn suits(&self, f: &RawFile, hf: bool) -> Result<Option<String>, String> {
        if self.rise && Self::sharpens(f, hf).is_none() { return Err(format!("{}: --rise needs 3 to 199 samples in a cycle of the signal, so it can't be used on this channel", f.name)); }
        let khz = if hf { f.hf_hz } else { f.lf_hz } as f64 / 1000.0;
        if let Some((_, b)) = self.band { if b * 2000.0 > f.sample_rate { return Err(format!("{}: --band is in kHz, and can go up to {:.0} for this file", f.name, f.sample_rate / 2000.0)); } }
        Ok(self.band.filter(|(a, b)| khz < a + 1.0 || khz > b - 1.0).map(|(a, b)| format!("the signal is {khz} kHz, at the edge of the {a}-{b} kHz band or outside it. That weakens it or takes it out")))
    }

    /// Filtered signal strength for every ping of a file.
    pub fn apply(&self, f: &RawFile, hf: bool) -> Vec<Vec<f32>> {
        let mut x: Vec<Vec<f32>> = f.pings.iter().map(|p| if hf { &p.hf } else { &p.lf }.iter().map(|v| *v as f32).collect()).collect();
        if x.is_empty() { return x; }
        let ns = f.samples;
        if let Some((a, b)) = self.band {
            let t = band_taps(a * 1000.0 / f.sample_rate, b * 1000.0 / f.sample_rate);
            for p in &mut x { *p = convolve(p, &t); }
        }
        if self.ringing > 1 {
            let m = running_mean(&x, self.ringing);
            for (p, q) in x.iter_mut().zip(&m) { for (a, b) in p.iter_mut().zip(q) { *a -= b; } }
        }
        let mut e: Vec<Vec<f32>> = x.iter().map(|p| envelope(p)).collect();
        if self.despike > 0.0 && e.len() > 2 {
            let src = e.clone();
            for i in 1..e.len() - 1 { for k in 0..ns {
                let n = src[i - 1][k].max(src[i + 1][k]);
                if src[i][k] > self.despike as f32 * n.max(1.0) { e[i][k] = n; }
            } }
        }
        if self.median > 1 && e.len() > 2 {
            let (src, half) = (e.clone(), self.median / 2);
            let mut near = Vec::with_capacity(self.median);
            for i in 0..e.len() {
                let rows = &src[i.saturating_sub(half)..(i + half + 1).min(src.len())];
                for k in 0..ns { near.clear(); near.extend(rows.iter().map(|r| r[k])); near.sort_unstable_by(f32::total_cmp); e[i][k] = near[(near.len() - 1) / 2]; }
            }
        }
        if self.stack > 1 { e = running_mean(&e, self.stack); }
        if self.noise > 0.0 {
            // The quiet end of each ping's own samples stands in for its noise, so pings
            // hit by propeller or bubble noise are turned down more than clean ones.
            for (i, p) in e.iter_mut().enumerate() {
                let (top, end) = f.heard(i);
                let mut q = p[top..end].to_vec();
                q.sort_by(f32::total_cmp);
                let level = q.get(q.len() / 8).copied().unwrap_or(0.0) * self.noise as f32;
                for v in p { *v = (*v - level).max(0.0); }
            }
        }
        if self.water > 0.0 || self.multiples > 0.0 || self.swell > 0.0 || self.gain > 0.0 { self.from_bed(f, &mut e); }
        // Too few samples in a cycle of the high channel for this to mean anything.
        let cycle = Self::sharpens(f, hf);
        let (rise, cycle) = (self.rise && cycle.is_some(), cycle.unwrap_or(0));
        if rise || self.cut > 0.0 {
            let floor = (self.cut * FULL) as f32;
            // Fitted to five section exports from ISE and checked on eight others. A layer lands where ISE
            // puts it, a few samples under the spot where the echo starts to rise.
            let of = |sevenths: isize| (cycle * sevenths + 3) / 7;
            let (w, lag, at) = (of(3), of(6), of(1));
            for p in &mut e {
                let mut c = vec![0f64; ns + 1];
                for k in 0..ns { c[k + 1] = c[k] + p[k] as f64; }
                let mean = |a: isize, b: isize| { let (a, b) = (a.clamp(0, ns as isize) as usize, b.clamp(0, ns as isize) as usize); if b > a { ((c[b] - c[a]) / (b - a) as f64) as f32 } else { 0.0 } };
                for k in 0..ns as isize {
                    let (v, a) = (&mut p[k as usize], k - at - w / 2);
                    let s = if rise { mean(a, a + w) } else { *v };
                    // Nothing lies above the first samples to compare them with.
                    *v = if s < floor || rise && a < lag { 0.0 } else if rise { (s - mean(a - lag, a - lag + w)).max(0.0) } else { s };
                }
            }
        }
        if self.agc > 0.0 {
            let half = ((self.agc / f.dz() / 2.0) as usize).max(1);
            for (i, p) in e.iter_mut().enumerate() {
                let (top, end) = f.heard(i);
                let mut c = vec![0f64; ns + 1];
                for k in top..end { c[k + 1] = c[k] + p[k] as f64; }
                let whole = (c[end] - c[top]) / (end - top).max(1) as f64;
                for k in top..end {
                    let (a, b) = (k.saturating_sub(half).max(top), (k + half + 1).min(end));
                    let m = (c[b] - c[a]) / (b - a) as f64;
                    // The added share of the ping mean stops silence being blown up into signal.
                    p[k] = (p[k] as f64 * 1000.0 / (m + 0.1 * whole + 1e-6)) as f32;
                }
            }
        }
        e
    }

    /// The bed in every ping, in samples, for depths below it. It is picked from the plain signal, so that no filter can move it
    /// but the one for swell, which moves the pings themselves.
    pub fn bed(&self, f: &RawFile, hf: bool, share: f64) -> Vec<f32> {
        bed::pick_at(f, &Filters { median: 3, swell: self.swell, ..Default::default() }.apply(f, hf), share as f32).1
    }
    /// The steps that need to know where the bed is.
    fn from_bed(&self, f: &RawFile, e: &mut [Vec<f32>]) {
        let (ns, dz) = (f.samples, f.dz());
        let (skip, mut bed) = bed::pick(f, e);
        if self.water > 0.0 {
            // From past the outgoing pulse to 30 cm above the bed.
            let (a, up) = (skip + (0.1 / dz) as usize, (0.3 / dz) as usize);
            for (i, (p, b)) in e.iter_mut().zip(&bed).enumerate() {
                let (top, end) = f.heard(i);
                let w = p.get(a.max(top)..(*b as usize).saturating_sub(up).min(end)).unwrap_or(&[]);
                if w.len() < 8 { continue; }
                let level = w.iter().sum::<f32>() / w.len() as f32 * self.water as f32;
                for v in p { *v = (*v - level).max(0.0); }
            }
        }
        if self.multiples > 0.0 {
            // The bed is heard again at twice its range, and once more after a bounce off the surface, which is further by
            // the depth of the transducer. Lined up on that, repeats stay level from ping to ping and real layers rarely do.
            let (lead, n) = ((0.2 / dz) as isize, (1.7 / dz) as usize);
            let from: Vec<isize> = bed.iter().zip(&f.pings).map(|(b, p)| { let t = bed::transducer(f, p); (2.0 * *b as f64 - t).round() as isize - lead }).collect();
            let lined: Vec<Vec<f32>> = e.iter().zip(&from).map(|(p, a)| (0..n as isize).map(|k| usize::try_from(a + k).ok().and_then(|i| p.get(i)).copied().unwrap_or(0.0)).collect()).collect();
            if from.iter().any(|a| *a < ns as isize) { for ((m, a), p) in running_mean(&lined, 201).iter().zip(&from).zip(e.iter_mut()) {
                let mut q = m.clone(); q.sort_unstable_by(f32::total_cmp);
                let quiet = q[n / 4];
                for (k, m) in m.iter().enumerate() { if let Some(v) = usize::try_from(a + k as isize).ok().and_then(|i| p.get_mut(i)) { *v = (*v - self.multiples as f32 * (m - quiet).max(0.0)).max(0.0); } }
            } }
        }
        if self.swell > 0.0 {
            let calm = bed::calm(&bed, bed::pings_in(f, self.swell));
            for ((p, b), c) in e.iter_mut().zip(&mut bed).zip(&calm) {
                // A boat does not bob that far that fast. This is a wrong pick.
                if (*b - c).abs() as f64 * dz > 0.3 { continue; }
                let mut o = vec![0f32; ns];
                add_shifted(&mut o, p, (*b - c).round() as isize, 1.0);
                *p = o; *b = *c;
            }
        }
        if self.gain > 0.0 { for (p, b) in e.iter_mut().zip(&bed) { for (k, v) in p.iter_mut().enumerate().skip(*b as usize) { *v *= 10f32.powf((self.gain * (k as f64 - *b as f64).max(0.0) * dz / 20.0) as f32); } } }
    }
}

fn running_mean(x: &[Vec<f32>], width: usize) -> Vec<Vec<f32>> {
    let (n, ns, half) = (x.len(), x[0].len(), width / 2);
    let mut sum = vec![0f64; ns];
    let (mut a, mut b) = (0, 0);
    (0..n).map(|i| {
        let (lo, hi) = (i.saturating_sub(half), (i + half + 1).min(n));
        while b < hi { for (s, v) in sum.iter_mut().zip(&x[b]) { *s += *v as f64; } b += 1; }
        while a < lo { for (s, v) in sum.iter_mut().zip(&x[a]) { *s -= *v as f64; } a += 1; }
        sum.iter().map(|s| (*s / (hi - lo) as f64) as f32).collect()
    }).collect()
}

fn band_taps(a: f64, b: f64) -> Vec<f32> {
    const M: i32 = 48;
    let pi = std::f64::consts::PI;
    let low = |f: f64, k: i32| if k == 0 { 2.0 * f } else { (2.0 * pi * f * k as f64).sin() / (pi * k as f64) };
    (-M..=M).map(|k| ((low(b.min(0.499), k) - low(a, k)) * (0.54 + 0.46 * (pi * k as f64 / M as f64).cos())) as f32).collect()
}

fn convolve(x: &[f32], t: &[f32]) -> Vec<f32> {
    let mut o = vec![0f32; x.len()];
    for (j, c) in t.iter().enumerate() { add_shifted(&mut o, x, j as isize - (t.len() / 2) as isize, *c); }
    o
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raw::Ping;

    fn file(f: impl Fn(usize, usize) -> f64, pings: usize) -> RawFile {
        RawFile { samples: 400, sample_rate: 70_275.0, sound_speed: 1500.0, lf_hz: 10_000,
            pings: (0..pings).map(|i| Ping { lf: (0..400).map(|k| f(i, k) as i16).collect(), ..Default::default() }).collect(), ..Default::default() }
    }
    fn tone(khz: f64, k: usize) -> f64 { 5000.0 * (std::f64::consts::TAU * khz * 1000.0 / 70_275.0 * k as f64).sin() }

    /// The same echoes, once in a plain record and once with the recording window moved 200 samples down a longer one.
    #[test]
    fn a_moved_window_does_not_change_the_filters() {
        let wave = |k: usize| ((if (150..180).contains(&k) { 9000.0 } else { 300.0 }) * (k as f32 * std::f32::consts::TAU * 10_000.0 / 75_000.0).sin()) as i16;
        let file = |lead: usize, ns: usize| RawFile { samples: ns, sample_rate: 75_000.0, sound_speed: 1500.0, lf_hz: 10_000, pings: (0..30).map(|_| crate::raw::Ping { lf: (0..ns).map(|k| if k >= lead && k < lead + 400 { wave(k - lead) } else { 0 }).collect(), own: (ns > 400).then_some((lead, lead + 400)), ..Default::default() }).collect(), ..Default::default() };
        for flt in [Filters { noise: 2.0, ..Default::default() }, Filters { agc: 1.0, ..Default::default() }] {
            let (a, b) = (flt.apply(&file(0, 400), false), flt.apply(&file(200, 600), false));
            let plain = Filters::default().apply(&file(0, 400), false);
            assert!(a[15] != plain[15]);
            // Away from the ends, where the envelope sees past the edge of the record.
            for k in 40..360 { let (x, y) = (a[15][k], b[15][k + 200]); assert!((x - y).abs() <= 0.02 * x.max(1.0) + 1.0, "{flt:?} {k}: {x} {y}"); }
        }
    }

    #[test]
    fn band_keeps_signal_and_drops_the_rest() {
        let b = Filters { band: Some((5.0, 15.0)), ..Default::default() };
        assert!((b.apply(&file(|_, k| tone(10.0, k), 1), false)[0][200] - 5000.0).abs() < 300.0);
        assert!(b.apply(&file(|_, k| tone(25.0, k), 1), false)[0][200] < 100.0);
    }

    #[test]
    fn ringing_goes_and_a_moving_echo_stays() {
        let echo = |i: usize, k: usize| if k.abs_diff(100 + i) < 12 { tone(10.0, k + 400 - i) } else { 0.0 };
        let r = Filters { ringing: 151, ..Default::default() }.apply(&file(|i, k| tone(8.0, k) + echo(i, k), 200), false);
        assert!(r[100][350] < 150.0, "ringing left {}", r[100][350]);
        assert!(r[100][200] > 3500.0, "echo left {}", r[100][200]);
    }

    #[test]
    fn stack_noise_and_agc() {
        let f = file(|i, k| if k > 300 { 0.0 } else { tone(10.0, k) * if i == 5 { 6.0 } else { 1.0 } }, 11);
        assert!(Filters { despike: 3.0, ..Default::default() }.apply(&f, false)[5][150] < 5500.0);
        assert!((Filters { stack: 11, ..Default::default() }.apply(&f, false)[5][150] - 5000.0 * 16.0 / 11.0).abs() < 400.0);
        let weak = file(|_, k| tone(10.0, k) * if k > 200 { 0.05 } else { 1.0 }, 3);
        let a = Filters { agc: 0.3, ..Default::default() }.apply(&weak, false);
        assert!(a[1][100] / a[1][350] < 6.0, "{} {}", a[1][100], a[1][350]);
    }

    #[test]
    fn median_rise_and_cut() {
        let spike = file(|i, k| tone(10.0, k) * if i == 5 { 6.0 } else { 1.0 }, 11);
        assert!((Filters { median: 3, ..Default::default() }.apply(&spike, false)[5][150] - 5000.0).abs() < 300.0);
        // Noise is judged before the cut, which would otherwise leave none to judge.
        let hum = file(|_, k| tone(10.0, k) * if k > 200 { 0.5 } else { 1.0 }, 1);
        let quiet = |noise| Filters { cut: 0.1, noise, ..Default::default() }.apply(&hum, false)[0][100];
        assert!(quiet(1.0) < quiet(0.0) - 2000.0);
        // What strengthens shows where it does so, and what holds steady or weakens does not.
        let rise = Filters { rise: true, ..Default::default() }.apply(&file(|_, k| tone(10.0, k) * if (150..250).contains(&k) { 2.0 } else { 0.4 }, 1), false);
        let top = (50..350).max_by(|a, b| rise[0][*a].total_cmp(&rise[0][*b])).unwrap();
        assert!((151..156).contains(&top) && rise[0][top] > 4000.0 && rise[0][..8].iter().all(|v| *v == 0.0) && rise[0][200] < 800.0 && rise[0][250] < 800.0, "{top} {} {}", rise[0][200], rise[0][250]);
        let weak = Filters { cut: 0.05, ..Default::default() }.apply(&file(|_, k| tone(10.0, k) * if k > 200 { 0.2 } else { 1.0 }, 1), false);
        assert!(weak[0][300] == 0.0 && weak[0][100] > 4500.0);
    }

    /// A bed at 200 that bobs by six samples, a layer 60 below it, hum in the water, and the bed again at twice its range.
    fn scene(bob: f64) -> RawFile {
        RawFile { zero: 0.0, ..file(move |i, k| {
            let b = (150.0 + bob * (i as f64 / 80.0 * std::f64::consts::TAU).sin()).round() as usize;
            tone(10.0, k) * if (b..b + 14).contains(&k) { 2.0 } else if (b + 60..b + 74).contains(&k) { 0.5 } else if (2 * b..2 * b + 14).contains(&k) { 0.4 } else { 0.05 }
        }, 400) }
    }
    fn at(p: &[f32], a: usize, b: usize) -> f32 { p[a..b].iter().cloned().fold(0.0, f32::max) }

    #[test]
    fn steps_that_start_from_the_bed() {
        let (f, d) = (scene(0.0), Filters::default());
        let plain = d.apply(&f, false);
        let gain = Filters { gain: 10.0, ..d.clone() }.apply(&f, false);
        assert_eq!(gain[200][..140], plain[200][..140]);
        let up = 20.0 * (gain[200][217] / plain[200][217]).log10() as f64;
        assert!((up - 10.0 * 67.0 * f.dz()).abs() < 0.3, "{up}");
        let water = Filters { water: 1.0, ..d.clone() }.apply(&f, false);
        assert!(at(&water[200], 40, 100) < 0.3 * at(&plain[200], 40, 100) && water[200][217] > 0.85 * plain[200][217]);
        let once = Filters { multiples: 1.0, ..d }.apply(&f, false);
        assert!(at(&once[200], 300, 314) < 0.4 * at(&plain[200], 300, 314), "{} {}", at(&once[200], 300, 314), at(&plain[200], 300, 314));
        assert_eq!(once[200][..270], plain[200][..270]);
    }

    #[test]
    fn swell_goes() {
        let mut f = scene(6.0);
        for (i, p) in f.pings.iter_mut().enumerate() { p.clock_ms = i as u32 * 25; }
        let spread = |e: &[Vec<f32>]| { let b = bed::pick(&f, e).1; let b = &b[100..300]; b.iter().cloned().fold(0.0, f32::max) - b.iter().cloned().fold(1e9, f32::min) };
        let (a, b) = (Filters::default().apply(&f, false), Filters { swell: 2.0, ..Default::default() }.apply(&f, false));
        assert!(spread(&a) >= 10.0 && spread(&b) <= 3.0, "{} {}", spread(&a), spread(&b));
    }

    #[test]
    fn options_parse() {
        let mut f = Filters::default();
        assert!(f.take("--band", || Ok("5-15".into())).unwrap());
        assert!(!f.take("--cell", || Ok("1".into())).unwrap());
        assert!(f.take("--stack", || Ok("x".into())).is_err());
        assert_eq!(f.band, Some((5.0, 15.0)));
    }
}
