//! Signal filters, always applied in this order whatever order they are given in:
//!   band > ringing > envelope > despike > median > stack > noise > post or rise, with cut > gain > agc
use crate::raw::{add_shifted, envelope, RawFile};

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
    /// Extra gain with depth, dB per metre.
    pub gain: f64,
    /// Even out strength down each ping over this window, m.
    pub agc: f64,
    /// Take the middle value of this many neighbouring pings.
    pub median: usize,
    /// Average over one cycle of the signal, then subtract most of the echo one cycle above.
    pub post: bool,
    /// Drop everything weaker than this share of full scale. With `post` that is judged on the average over
    /// one cycle, before the echo above is subtracted.
    pub cut: f64,
    /// Keep only how much the echo strengthens with depth, like ISE's Algo1P. Used in place of `post`.
    pub rise: bool,
}
/// The strongest value a file can hold.
const FULL: f64 = 32768.0;
/// How much of the echo above `post` subtracts. This and the windows were fitted to ISE's own
/// exports (Envelope + Post, thresholds at 5) of five lines.
const POST: f32 = 0.8;

pub const HELP: &str = "  Filters (ascii, section and grid), off unless given:
        --band 5-15     keep only these frequencies, kHz
        --ringing 401   remove echoes that repeat ping after ping, using this many pings
        --despike 4     drop one-ping spikes this many times stronger than their neighbours
        --stack 5       average this many neighbouring pings
        --median 3      take the middle value of this many neighbouring pings
        --post          sharpen layers, like ISE's Envelope + Post
        --rise          show the tops of layers, where the echo strengthens, like ISE's Algo1P
        --cut 5         drop everything under this percentage of full scale
        --noise 1.5     subtract this many times the background noise
        --gain 6        extra gain with depth, dB per metre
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
            "--ringing" => self.ringing = n(val()?)? as usize, "--stack" => self.stack = n(val()?)? as usize,
            "--despike" => self.despike = n(val()?)?, "--noise" => self.noise = n(val()?)?,
            "--median" => self.median = n(val()?)? as usize, "--post" => self.post = true, "--rise" => self.rise = true, "--cut" => self.cut = n(val()?)? / 100.0,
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
        if self.stack > 1 { v.push(format!("stack {}", self.stack)); }
        if self.median > 1 { v.push(format!("median {}", self.median)); }
        if self.rise { v.push("layer tops".into()); } else if self.post { v.push("post-filter".into()); }
        if self.cut > 0.0 { v.push(format!("cut {}%", (self.cut * 1000.0).round() / 10.0)); }
        if self.noise > 0.0 { v.push(format!("noise {}", self.noise)); }
        if self.gain > 0.0 { v.push(format!("gain {} dB/m", self.gain)); }
        if self.agc > 0.0 { v.push(format!("agc {} m", self.agc)); }
        if v.is_empty() { "none".into() } else { v.join(", ") }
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
            for p in &mut e {
                let mut q = p.clone();
                q.sort_by(f32::total_cmp);
                let level = q[ns / 8] * self.noise as f32;
                for v in p { *v = (*v - level).max(0.0); }
            }
        }
        // Too few samples in a cycle of the high channel for this to mean anything.
        let cycle = (f.sample_rate / if hf { f.hf_hz } else { f.lf_hz } as f64).round() as isize;
        let fits = (3..200).contains(&cycle);
        let (post, rise) = (self.post && !self.rise && fits, self.rise && fits);
        if post || rise || self.cut > 0.0 {
            let (floor, up) = ((self.cut * FULL) as f32, cycle / 2);
            for p in &mut e {
                let mut c = vec![0f64; ns + 1];
                for k in 0..ns { c[k + 1] = c[k] + p[k] as f64; }
                let mean = |a: isize, b: isize| { let (a, b) = (a.clamp(0, ns as isize) as usize, b.clamp(0, ns as isize) as usize); if b > a { ((c[b] - c[a]) / (b - a) as f64) as f32 } else { 0.0 } };
                for k in 0..ns as isize {
                    let v = &mut p[k as usize];
                    if rise {
                        // Fitted to one ping that ISE had exported with Envelope + Algo1P.
                        let (w, on) = ((cycle * 5 + 3) / 7, (cycle * 3 + 3) / 7);
                        let at = |c: isize| mean(c - w / 2, c - w / 2 + w);
                        let s = at(k + on);
                        *v = if s < floor { 0.0 } else { (s - at(k + on - w)).max(0.0) };
                        continue;
                    }
                    let s = if post { mean(k - up, k - up + cycle) } else { *v };
                    *v = if s < floor { 0.0 } else if post { (s - POST * mean(k - up - 1 - cycle * 4 / 7, k - up - 1)).max(0.0) } else { s };
                }
            }
        }
        if self.gain > 0.0 {
            for p in &mut e { for (k, v) in p.iter_mut().enumerate() { *v *= 10f32.powf((self.gain * k as f64 * f.dz() / 20.0) as f32); } }
        }
        if self.agc > 0.0 {
            let half = ((self.agc / f.dz() / 2.0) as usize).max(1);
            for p in &mut e {
                let mut c = vec![0f64; ns + 1];
                for k in 0..ns { c[k + 1] = c[k] + p[k] as f64; }
                let whole = c[ns] / ns as f64;
                for k in 0..ns {
                    let (a, b) = (k.saturating_sub(half), (k + half + 1).min(ns));
                    let m = (c[b] - c[a]) / (b - a) as f64;
                    // The added share of the ping mean stops silence being blown up into signal.
                    p[k] = (p[k] as f64 * 1000.0 / (m + 0.1 * whole + 1e-6)) as f32;
                }
            }
        }
        e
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
    fn median_post_and_cut() {
        let spike = file(|i, k| tone(10.0, k) * if i == 5 { 6.0 } else { 1.0 }, 11);
        assert!((Filters { median: 3, ..Default::default() }.apply(&spike, false)[5][150] - 5000.0).abs() < 300.0);
        // Noise is judged before the cut, which would otherwise leave none to judge.
        let hum = file(|_, k| tone(10.0, k) * if k > 200 { 0.5 } else { 1.0 }, 1);
        let quiet = |noise| Filters { cut: 0.1, noise, ..Default::default() }.apply(&hum, false)[0][100];
        assert!(quiet(1.0) < quiet(0.0) - 2000.0);
        // A steady level goes, and a step in strength stays where it is.
        let step = Filters { post: true, ..Default::default() }.apply(&file(|_, k| tone(10.0, k) * if k > 200 { 2.0 } else { 0.4 }, 1), false);
        let top = (100..300).max_by(|a, b| step[0][*a].total_cmp(&step[0][*b])).unwrap();
        assert!(top.abs_diff(204) < 4 && step[0][150] < 0.25 * 2000.0 && step[0][280] < 0.25 * 10_000.0, "{top} {} {}", step[0][150], step[0][280]);
        // What strengthens shows where it does so, and what holds steady or weakens does not.
        let rise = Filters { rise: true, ..Default::default() }.apply(&file(|_, k| tone(10.0, k) * if (150..250).contains(&k) { 2.0 } else { 0.4 }, 1), false);
        let top = (50..350).max_by(|a, b| rise[0][*a].total_cmp(&rise[0][*b])).unwrap();
        assert!(top.abs_diff(150) < 4 && rise[0][150] > 4000.0 && rise[0][200] < 800.0 && rise[0][250] < 800.0, "{top} {} {}", rise[0][200], rise[0][250]);
        let weak = Filters { cut: 0.05, ..Default::default() }.apply(&file(|_, k| tone(10.0, k) * if k > 200 { 0.2 } else { 1.0 }, 1), false);
        assert!(weak[0][300] == 0.0 && weak[0][100] > 4500.0);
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
