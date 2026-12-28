//! Reader for Innomar `.raw` files (signature `SES\x0e`).
//!
//! Layout, worked out from the 2025 Swan River files. Little-endian throughout.
//!   file header   128 bytes
//!   then per ping 320-byte header, `ns` i16 low-frequency samples, `ns` i16 high-frequency samples
//! Fields marked (?) are inferred and not confirmed by the maker.

use std::{fmt, fs, path::Path};

pub const FILE_HEADER: usize = 128;
pub const PING_HEADER: usize = 320;
/// Samples at or beyond this value have hit the recorder's limit.
pub const CLIP: i16 = 32760;

#[derive(Debug)]
pub struct Error(pub String);
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str(&self.0) }
}
impl std::error::Error for Error {}

#[derive(Clone, Debug, Default)]
pub struct Ping {
    pub date: String,
    pub time: String,
    pub utc: String,
    /// GNSS fix quality as in NMEA GGA. 4 = RTK fixed.
    pub fix: u8,
    pub height: f64,
    pub heading: f64,
    /// Decimal degrees. The file gives no hemisphere: south is worked out from the northing, east is assumed.
    pub lon: f64,
    pub lat: f64,
    pub easting: f64,
    pub northing: f64,
    pub number: u16,
    /// Recorder clock, milliseconds.
    pub clock_ms: u32,
    pub lf: Vec<i16>,
    pub hf: Vec<i16>,
}

#[derive(Clone, Debug, Default)]
pub struct RawFile {
    pub name: String,
    pub samples: usize,
    pub sample_rate: f64,
    pub sound_speed: f64,
    pub lf_hz: u32,
    pub hf_hz: u32,
    pub pings: Vec<Ping>,
    pub trailing_bytes: usize,
}

impl RawFile {
    /// Depth covered by one sample, metres (two-way time).
    pub fn dz(&self) -> f64 { self.sound_speed / self.sample_rate / 2.0 }
}

fn u16_at(b: &[u8], o: usize) -> u16 { u16::from_le_bytes([b[o], b[o + 1]]) }
fn u32_at(b: &[u8], o: usize) -> u32 { u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]) }
fn text(b: &[u8], from: usize, len: usize) -> String {
    let s = &b[from..from + len];
    let end = s.iter().position(|&c| c == 0).unwrap_or(len);
    String::from_utf8_lossy(&s[..end]).trim().to_string()
}
fn num(b: &[u8], from: usize, len: usize) -> f64 { text(b, from, len).parse().unwrap_or(f64::NAN) }
fn samples(b: &[u8]) -> Vec<i16> { b.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect() }

pub fn read(path: &Path) -> Result<RawFile, Error> {
    let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let b = fs::read(path).map_err(|e| Error(format!("{}: {e}", path.display())))?;
    parse(&name, &b)
}

pub fn parse(name: &str, b: &[u8]) -> Result<RawFile, Error> {
    let bad = |m: &str| Error(format!("{name}: {m}"));
    if crate::pack::is_packed(b) { return parse(name, &crate::pack::unpack(b).map_err(|e| bad(&e.0))?); }
    if b.len() < FILE_HEADER + PING_HEADER { return Err(bad("too short to hold a ping")); }
    if &b[..3] != b"SES" { return Err(bad("not an SES raw file")); }
    let h = &b[FILE_HEADER..];
    let ns = u32_at(h, 268) as usize;
    if ns == 0 || ns > 100_000 || ns != u32_at(h, 272) as usize { return Err(bad("unexpected sample count")); }
    let rec = PING_HEADER + 4 * ns;
    let mut f = RawFile {
        name: name.into(), samples: ns,
        sample_rate: u32_at(h, 256) as f64, sound_speed: u16_at(h, 238) as f64,
        lf_hz: u32_at(h, 203), hf_hz: u32_at(h, 218),
        trailing_bytes: (b.len() - FILE_HEADER) % rec, ..Default::default()
    };
    if !(1000.0..1e7).contains(&f.sample_rate) || !(1300.0..1700.0).contains(&f.sound_speed) {
        return Err(bad("sample rate or sound speed out of range; the layout may differ"));
    }
    for (i, r) in h.chunks_exact(rec).enumerate() {
        if u32_at(r, 268) as usize != ns { return Err(bad(&format!("sample count changes at ping {i}"))); }
        let s = &r[PING_HEADER..];
        let deg = |v: f64| (v / 100.0).trunc() + (v % 100.0) / 60.0;
        let (lon, mut lat, northing) = (deg(num(r, 20, 12)), deg(num(r, 32, 12)), num(r, 104, 12));
        let north = lat * 110_800.0;
        if (northing - (1e7 - north)).abs() < (northing - north).abs() { lat = -lat; }
        f.pings.push(Ping {
            lon, lat,
            date: text(r, 0, 11), time: text(r, 11, 9), utc: text(r, 44, 12),
            fix: text(r, 56, 4).parse().unwrap_or(0),
            height: num(r, 68, 12), heading: num(r, 80, 12),
            easting: num(r, 92, 12), northing,
            number: u16_at(r, 253), clock_ms: u32_at(r, 280),
            lf: samples(&s[..2 * ns]), hf: samples(&s[2 * ns..]),
        });
    }
    Ok(f)
}

/// Position of every ping. The receiver updates about once a second, so positions are
/// interpolated on the recorder clock between the pings where the fix changes.
pub fn track(f: &RawFile) -> Vec<[f64; 3]> {
    let p = &f.pings;
    let mut k: Vec<usize> = vec![];
    for i in 0..p.len() {
        if p[i].easting.is_finite() && p[i].northing.is_finite() && k.last().map_or(true, |&j| p[j].utc != p[i].utc) { k.push(i); }
    }
    let at = |i: usize| [p[i].easting, p[i].northing, p[i].height];
    if k.is_empty() { return vec![[f64::NAN; 3]; p.len()]; }
    let mut j = 0;
    (0..p.len()).map(|i| {
        while j + 1 < k.len() && k[j + 1] <= i { j += 1; }
        if i <= k[0] || j + 1 == k.len() { return at(k[j]); }
        let (a, b) = (k[j], k[j + 1]);
        let span = p[b].clock_ms.wrapping_sub(p[a].clock_ms) as f64;
        let t = if span > 0.0 { (p[i].clock_ms.wrapping_sub(p[a].clock_ms) as f64 / span).clamp(0.0, 1.0) } else { 0.0 };
        let (u, v) = (at(a), at(b));
        [0, 1, 2].map(|q| u[q] + t * (v[q] - u[q]))
    }).collect()
}

/// out[i] += c * x[i + shift], where that sample exists. Written this way so it vectorises.
pub(crate) fn add_shifted(out: &mut [f32], x: &[f32], shift: isize, c: f32) {
    let n = x.len();
    if shift.unsigned_abs() >= n { return; }
    let k = shift.unsigned_abs();
    let (o, i) = if shift >= 0 { (&mut out[..n - k], &x[k..]) } else { (&mut out[k..], &x[..n - k]) };
    for (a, b) in o.iter_mut().zip(i) { *a += c * b; }
}

/// Signal strength (envelope) from a windowed Hilbert filter.
pub fn envelope(x: &[f32]) -> Vec<f32> {
    const M: i32 = 31;
    let pi = std::f32::consts::PI;
    let mut h = vec![0f32; x.len()];
    for k in (-M..=M).filter(|k| k % 2 != 0) {
        let w = 0.54 + 0.46 * (pi * k as f32 / (M + 1) as f32).cos();
        add_shifted(&mut h, x, -k as isize, 2.0 / (pi * k as f32) * w);
    }
    h.iter().zip(x).map(|(a, b)| (a * a + b * b).sqrt()).collect()
}

/// Four samples at the start of the record lie above the zero of ISE's ASCII exports.
/// The same offset is kept so depths agree with them.
pub const START_SAMPLE: f64 = 4.0;
pub fn depth(sample: usize, dz: f64) -> f64 { (sample as f64 - START_SAMPLE) * dz }

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_file(pings: usize) -> Vec<u8> {
        let ns = 4u32;
        let mut b = vec![0u8; FILE_HEADER];
        b[..4].copy_from_slice(b"SES\x0e");
        for i in 0..pings {
            let mut h = vec![0u8; PING_HEADER];
            let mut put = |o: usize, s: &[u8]| h[o..o + s.len()].copy_from_slice(s);
            put(0, b"31.05.2025"); put(11, b"14:32:39"); put(56, b"4");
            put(44, format!("06324{}.00", i / 2).as_bytes());
            put(68, b"0.759"); put(20, b"11551.673861"); put(32, b"3202.7286838"); put(80, b"357.394");
            put(92, format!("{}.00", 100 + i / 2).as_bytes()); put(104, b"6453956.44");
            put(203, &10_000u32.to_le_bytes()); put(218, &100_000u32.to_le_bytes());
            put(238, &1500u16.to_le_bytes()); put(256, &70_275u32.to_le_bytes());
            put(268, &ns.to_le_bytes()); put(272, &ns.to_le_bytes()); put(280, &(i as u32 * 25).to_le_bytes());
            b.extend(h);
            for v in [1i16, -2, 3, -4, 5, 6, 7, 8] { b.extend(v.to_le_bytes()); }
        }
        b
    }

    #[test]
    fn reads_fields_and_both_channels() {
        let f = parse("t", &sample_file(3)).unwrap();
        assert_eq!((f.pings.len(), f.samples, f.lf_hz, f.hf_hz, f.trailing_bytes), (3, 4, 10_000, 100_000, 0));
        assert_eq!(f.pings[0].lf, [1, -2, 3, -4]);
        assert_eq!(f.pings[0].hf, [5, 6, 7, 8]);
        assert_eq!((f.pings[0].fix, f.pings[0].heading), (4, 357.394));
        assert!((f.pings[0].lon - 115.861231).abs() < 1e-5 && (f.pings[0].lat + 32.045478).abs() < 1e-5);
        assert!((f.dz() - 0.010672).abs() < 1e-5);
    }

    #[test]
    fn positions_move_smoothly_between_fixes() {
        let t = track(&parse("t", &sample_file(5)).unwrap());
        assert_eq!(t.iter().map(|p| p[0]).collect::<Vec<_>>(), [100.0, 100.5, 101.0, 101.5, 102.0]);
    }

    #[test]
    fn refuses_other_files_and_reports_cut_ones() {
        assert!(parse("t", &[0u8; 1000]).is_err());
        let mut b = sample_file(3);
        b.truncate(b.len() - 10);
        let f = parse("t", &b).unwrap();
        assert_eq!(f.pings.len(), 2);
        assert!(f.trailing_bytes > 0);
    }

    #[test]
    fn envelope_of_a_tone_is_flat() {
        let x: Vec<f32> = (0..400).map(|i| 10_000.0 * (i as f32 * 0.9).sin()).collect();
        for v in &envelope(&x)[50..350] { assert!((v - 10_000.0).abs() < 300.0, "{v}"); }
    }
}
