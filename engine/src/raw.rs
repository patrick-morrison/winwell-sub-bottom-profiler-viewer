//! Reader for Innomar `.raw` files (signature `SES\x0e`).
//!
//! Layout, worked out from the 2025 Swan River files and a set from a second system.
//! Little-endian throughout.
//!   file header   128 bytes
//!   then per ping 320-byte header, `ns` i16 low-frequency samples, `ns` i16 high-frequency samples
//! The second set came from a four-transducer system with corrected positions. It holds the text fields
//! in another order, decimal degrees, a height for every ping, and no recorder clock.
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
    /// Metres below the transducer where recording starts.
    pub start: f64,
    /// Which sample lies at zero depth. Negative when recording starts deeper than that.
    pub zero: f64,
    /// Positions and heights were corrected for every ping, so depths are from the height datum.
    pub corrected: bool,
}

impl RawFile {
    /// Depth covered by one sample, metres (two-way time).
    pub fn dz(&self) -> f64 { self.sound_speed / self.sample_rate / 2.0 }
    /// How long the line took. Files corrected for position have no recorder clock, only the time of day to the second.
    pub fn seconds(&self) -> f64 {
        let (Some(a), Some(b)) = (self.pings.first(), self.pings.last()) else { return 0.0 };
        if a.clock_ms != b.clock_ms { return b.clock_ms.wrapping_sub(a.clock_ms) as f64 / 1000.0; }
        let day = |t: &str| t.trim().split(':').try_fold(0.0, |s, v| v.parse::<f64>().ok().map(|v| s * 60.0 + v));
        match (day(&a.time), day(&b.time)) { (Some(a), Some(b)) => (b - a).rem_euclid(86_400.0), _ => 0.0 }
    }
    /// Sets the zero of the depths, using another sound speed if one is given. Where the file has a
    /// corrected height for every ping, samples also move up or down to take out the boat's motion.
    /// Checked against ISE's own export of the same lines, which it matches to within 1 cm.
    fn level(&mut self, sound: f64) {
        let first = self.start / self.dz();
        if sound > 0.0 { self.sound_speed = sound; }
        self.zero = if self.corrected { 0.0 } else { START_SAMPLE } - first;
        if !self.corrected { return; }
        let mut h: Vec<f64> = self.pings.iter().map(|p| p.height).filter(|h| h.is_finite()).collect();
        h.sort_by(f64::total_cmp);
        let (Some(usual), dz) = (h.get(h.len() / 2).copied(), self.dz()) else { return };
        self.zero += usual / dz;
        for p in &mut self.pings {
            let by = ((usual - p.height) / dz).round();
            if !by.is_finite() { continue; }
            for s in [&mut p.lf, &mut p.hf] {
                let (n, k) = (s.len(), (by.abs() as usize).min(s.len()));
                if by > 0.0 { s.copy_within(..n - k, k); s[..k].fill(0); } else { s.copy_within(k.., 0); s[n - k..].fill(0); }
            }
        }
    }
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

pub fn parse(name: &str, b: &[u8]) -> Result<RawFile, Error> { parse_at(name, b, 0.0) }
/// The same, with a sound speed to use in place of the file's own. 0 keeps the file's.
pub fn parse_at(name: &str, b: &[u8], sound: f64) -> Result<RawFile, Error> { let mut f = parse_as_stored(name, b)?; f.level(sound); Ok(f) }
/// Samples exactly as they are in the file.
pub fn parse_as_stored(name: &str, b: &[u8]) -> Result<RawFile, Error> {
    let bad = |m: &str| Error(format!("{name}: {m}"));
    if crate::pack::is_packed(b) { return parse_as_stored(name, &crate::pack::unpack(b).map_err(|e| bad(&e.0))?); }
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
        trailing_bytes: (b.len() - FILE_HEADER) % rec, start: u32_at(h, 125) as f64,
        // A heading here, with decimals, where the other layout has the single-digit fix quality.
        corrected: text(h, 56, 11).contains('.'), ..Default::default()
    };
    if !(1000.0..1e7).contains(&f.sample_rate) || !(1300.0..1700.0).contains(&f.sound_speed) {
        return Err(bad("sample rate or sound speed out of range; the layout may differ"));
    }
    if f.start > 1000.0 { return Err(bad("recording start out of range; the layout may differ")); }
    let (fix, height, heading) = if f.corrected { (68, 80, 56) } else { (56, 68, 80) };
    for (i, r) in h.chunks_exact(rec).enumerate() {
        if u32_at(r, 268) as usize != ns { return Err(bad(&format!("sample count changes at ping {i}"))); }
        let s = &r[PING_HEADER..];
        let deg = |v: f64| (v / 100.0).trunc() + (v % 100.0) / 60.0;
        let (x, y, northing) = (num(r, 20, 12), num(r, 32, 12), num(r, 104, 12));
        // Degrees and minutes run together, or decimal degrees, and south may have lost its sign.
        // The one that agrees with the northing is right.
        let off = |lat: f64| (northing - if lat < 0.0 { 1e7 + lat * 110_800.0 } else { lat * 110_800.0 }).abs();
        let whole = off(y.abs()).min(off(-y.abs())) < off(deg(y.abs())).min(off(-deg(y.abs())));
        let (lon, lat) = if whole { (x, y.abs()) } else { (deg(x), deg(y.abs())) };
        let lat = if off(-lat) < off(lat) { -lat } else { lat };
        f.pings.push(Ping {
            lon, lat,
            date: text(r, 0, 11), time: text(r, 11, 9), utc: text(r, 44, 12),
            fix: text(r, fix, 4).parse().unwrap_or(0),
            height: num(r, height, 12), heading: num(r, heading, 12),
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
    if f.corrected { return p.iter().map(|q| [q.easting, q.northing, q.height]).collect(); }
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

/// Moves a track from the antenna to the transducer, `ahead` along the way the boat was going and `right` to starboard.
/// The way it was going is taken from at least a metre either side.
pub fn seat(t: &mut [[f64; 3]], ahead: f64, right: f64) {
    if ahead == 0.0 && right == 0.0 { return; }
    let p = t.to_vec();
    let far = |i: usize, j: usize| (p[j][0] - p[i][0]).hypot(p[j][1] - p[i][1]) >= 1.0;
    let (mut a, mut b) = (0, 0);
    for i in 0..p.len() {
        while a + 1 < i && far(a + 1, i) { a += 1; }
        b = b.max(i);
        while b + 1 < p.len() && !far(b, i) { b += 1; }
        let (e, n) = (p[b][0] - p[a][0], p[b][1] - p[a][1]);
        let h = e.hypot(n);
        if h > 0.0 { t[i][0] += (ahead * e + right * n) / h; t[i][1] += (ahead * n - right * e) / h; }
    }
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
    fn a_line_without_a_clock_is_timed_by_the_day() {
        let at = |t: &str| Ping { time: t.into(), ..Default::default() };
        assert_eq!(RawFile { pings: vec![at("23:59:50"), at("00:00:12")], ..Default::default() }.seconds(), 22.0);
        assert_eq!(RawFile { pings: vec![at(""), at("")], ..Default::default() }.seconds(), 0.0);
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

    /// Like files from the second system: other field order, decimal degrees, heights, recording from 1 m.
    #[test]
    fn corrected_files_are_levelled() {
        let (ns, bed) = (600usize, 300usize);
        let mut b = vec![0u8; FILE_HEADER];
        b[..4].copy_from_slice(b"SES\x0e");
        for i in 0..5usize {
            let up = [0i64, 10, -10, 0, 5][i]; // samples the boat is above its usual height
            let mut h = vec![0u8; PING_HEADER];
            let mut put = |o: usize, s: &[u8]| h[o..o + s.len()].copy_from_slice(s);
            put(0, b"02.01.2020"); put(11, b"01:02:03"); put(44, b"010203.250"); put(56, b"143.000000"); put(68, b"4");
            put(80, format!("{:.6}", -0.6 + up as f64 * 0.0078125).as_bytes());
            put(20, b"116.00000000"); put(32, b"-30.50000000"); put(92, format!("400000.{i}0000").as_bytes()); put(104, b"6620600.0000");
            put(125, &1u32.to_le_bytes()); put(203, &12_500u32.to_le_bytes()); put(218, &100_000u32.to_le_bytes());
            put(238, &1500u16.to_le_bytes()); put(256, &96_000u32.to_le_bytes());
            put(268, &(ns as u32).to_le_bytes()); put(272, &(ns as u32).to_le_bytes());
            b.extend(h);
            for _ in 0..2 { for k in 0..ns as i64 { b.extend((if k == bed as i64 + up { 9000i16 } else { 1 }).to_le_bytes()); } }
        }
        let f = parse("t", &b).unwrap();
        assert!(f.corrected && f.pings[0].fix == 4 && f.pings[0].heading == 143.0);
        assert!((f.pings[0].lon - 116.0).abs() < 1e-9 && (f.pings[0].lat + 30.5).abs() < 1e-9);
        assert!(f.pings.iter().all(|p| p.lf[bed] == 9000), "the bed should be level");
        // 1 m to the start of recording, 300 samples of 7.8125 mm, and the transducer 0.6 m below the datum.
        assert!(((bed as f64 - f.zero) * f.dz() - (1.0 + 300.0 * 0.0078125 + 0.6)).abs() < 1e-6);
        assert_eq!(track(&f)[3][0], 400000.3);
        // A faster sound speed stretches the echo time but leaves the height alone.
        let g = parse_at("t", &b, 1575.0).unwrap();
        assert!(((bed as f64 - g.zero) * g.dz() - ((1.0 + 300.0 * 0.0078125) * 1.05 + 0.6)).abs() < 1e-6);
        assert_eq!(parse_as_stored("t", &b).unwrap().pings[1].lf[bed + 10], 9000);
    }

    #[test]
    fn the_transducer_is_placed_from_the_antenna() {
        // Heading east, so ahead is east and starboard is south.
        let mut t: Vec<[f64; 3]> = (0..100).map(|i| [i as f64 * 0.05, 7.0, 0.0]).collect();
        seat(&mut t, 1.0, 2.0);
        assert!(t.iter().enumerate().all(|(i, q)| (q[0] - i as f64 * 0.05 - 1.0).abs() < 1e-9 && (q[1] - 5.0).abs() < 1e-9));
    }

    #[test]
    fn envelope_of_a_tone_is_flat() {
        let x: Vec<f32> = (0..400).map(|i| 10_000.0 * (i as f32 * 0.9).sin()).collect();
        for v in &envelope(&x)[50..350] { assert!((v - 10_000.0).abs() < 300.0, "{v}"); }
    }
}
