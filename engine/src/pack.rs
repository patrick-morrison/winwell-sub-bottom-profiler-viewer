//! Packs `.raw` files, each channel kept to about a third of its size and sample for sample.
//!
//! Each sample is predicted from the samples before it and from the previous ping, and only
//! the error is stored, with an adaptive range coder. Unpacking gives back a valid `.raw`
//! file. The high-frequency channel is left out unless asked for, and then comes back as zeros.
use crate::raw::{Error, FILE_HEADER, PING_HEADER};

const MAGIC: &[u8; 4] = b"SBPK";
/// Samples used from the same ping, from the previous ping, and signal-strength classes.
const BACK: usize = 16;
const ACROSS: usize = 5;
const TERMS: usize = BACK + ACROSS;
const CLASSES: usize = 7;
const Q: u32 = 14;
const CONTEXTS: usize = 40;
const UNARY: usize = 24;

struct Enc { low: u64, range: u32, cache: u8, pending: u64, out: Vec<u8> }
impl Enc {
    fn new() -> Self { Enc { low: 0, range: u32::MAX, cache: 0, pending: 1, out: vec![] } }
    fn shift(&mut self) {
        if (self.low as u32) < 0xFF00_0000 || self.low >> 32 != 0 {
            let carry = (self.low >> 32) as u8;
            let mut b = self.cache;
            while self.pending > 0 { self.out.push(b.wrapping_add(carry)); b = 0xFF; self.pending -= 1; }
            self.cache = (self.low >> 24) as u8;
        }
        self.pending += 1;
        self.low = (self.low << 8) & 0xFFFF_FFFF;
    }
}
struct Dec<'a> { code: u32, range: u32, b: &'a [u8], at: usize }
impl<'a> Dec<'a> {
    fn new(b: &'a [u8]) -> Self {
        let mut d = Dec { code: 0, range: u32::MAX, b, at: 0 };
        for _ in 0..5 { d.code = d.code << 8 | d.next(); }
        d
    }
    #[inline] fn next(&mut self) -> u32 { let v = self.b.get(self.at).copied().unwrap_or(0); self.at += 1; v as u32 }
}
/// One interface for both directions, so the two can never drift apart.
trait Coder {
    /// Codes one bit with an adaptive probability. When decoding, `v` is ignored.
    fn bit(&mut self, p: &mut u16, v: bool) -> bool;
    fn flat(&mut self, v: u32, n: u32) -> u32;
}
#[inline] fn learn(p: &mut u16, one: bool) { if one { *p -= *p >> 5; } else { *p += (65535 - *p) >> 5; } }
#[inline] fn split(range: u32, p: u16) -> u32 { (range >> 16) * (p as u32).clamp(64, 65472) }
impl Coder for Enc {
    fn bit(&mut self, p: &mut u16, v: bool) -> bool {
        let s = split(self.range, *p);
        if v { self.low += s as u64; self.range -= s; } else { self.range = s; }
        learn(p, v);
        while self.range < 1 << 24 { self.range <<= 8; self.shift(); }
        v
    }
    fn flat(&mut self, v: u32, n: u32) -> u32 {
        for i in (0..n).rev() {
            self.range >>= 1;
            if v >> i & 1 == 1 { self.low += self.range as u64; }
            while self.range < 1 << 24 { self.range <<= 8; self.shift(); }
        }
        v
    }
}
impl Coder for Dec<'_> {
    #[inline]
    fn bit(&mut self, p: &mut u16, _: bool) -> bool {
        let s = split(self.range, *p);
        let v = self.code >= s;
        if v { self.code -= s; self.range -= s; } else { self.range = s; }
        learn(p, v);
        while self.range < 1 << 24 { self.range <<= 8; self.code = self.code << 8 | self.next(); }
        v
    }
    #[inline]
    fn flat(&mut self, _: u32, n: u32) -> u32 {
        let mut v = 0;
        for _ in 0..n {
            self.range >>= 1;
            let one = self.code >= self.range;
            if one { self.code -= self.range; }
            v = v << 1 | one as u32;
            while self.range < 1 << 24 { self.range <<= 8; self.code = self.code << 8 | self.next(); }
        }
        v
    }
}

struct Models { unary: Vec<u16>, top: Vec<u16>, same: Vec<u16>, byte: Vec<u16> }
impl Models {
    fn new() -> Self { Models { unary: vec![32768; CONTEXTS * UNARY], top: vec![32768; CONTEXTS * 4], same: vec![32768; PING_HEADER * 2], byte: vec![32768; PING_HEADER * 256] } }
}

/// Codes one prediction error. `m` is the size expected from its neighbours, times 16.
#[inline]
fn error<C: Coder>(c: &mut C, t: &mut Models, m: u32, e: i32) -> i32 {
    let m = m + 6;
    let lg = 31 - m.leading_zeros();
    let ctx = ((lg * 2 + (m >> (lg - 1) & 1)) as usize - 4).min(CONTEXTS - 1);
    let k = lg.saturating_sub(5);
    let u = e.unsigned_abs();
    let want = u >> k;
    let mut q = 0u32;
    while (q as usize) < UNARY && c.bit(&mut t.unary[ctx * UNARY + q as usize], want > q) { q += 1; }
    if q as usize == UNARY { q = UNARY as u32 + c.flat(want.wrapping_sub(UNARY as u32), 18); }
    let mut v = q;
    if k > 0 {
        v = v << 1 | c.bit(&mut t.top[ctx * 4 + q.min(3) as usize], u >> (k - 1) & 1 == 1) as u32;
        v = v << (k - 1) | c.flat(u & ((1 << (k - 1)) - 1), k - 1);
    }
    if v == 0 { return 0; }
    if c.flat((e < 0) as u32, 1) == 1 { (v as i32).wrapping_neg() } else { v as i32 }
}

/// The samples a prediction may use, padded so that no index needs checking.
const PAD: usize = BACK;
#[inline]
fn class(x: &[i32], p: &[i32], i: usize) -> usize {
    let s = x[i - 1].unsigned_abs() + x[i - 2].unsigned_abs() + p[i].unsigned_abs() + p[i + 1].unsigned_abs();
    ((32 - (s >> 6).leading_zeros()) as usize).min(CLASSES - 1)
}
#[inline]
fn predict(w: &[i32; TERMS], x: &[i32], p: &[i32], i: usize) -> i32 {
    let mut s = 1i64 << (Q - 1);
    for (a, b) in w[..BACK].iter().zip(&x[i - BACK..i]) { s += *a as i64 * *b as i64; }
    for (a, b) in w[BACK..].iter().zip(&p[i - 2..i + 3]) { s += *a as i64 * *b as i64; }
    ((s >> Q) as i32).clamp(-32768, 32767)
}

/// Least-squares weights for each strength class.
fn fit(rows: &[Vec<i32>]) -> Vec<[i32; TERMS]> {
    let mut a = vec![[[0f64; TERMS + 1]; TERMS]; CLASSES];
    for n in 1..rows.len() {
        if rows.len() > 600 && n % (rows.len() / 300) > 1 { continue; }
        let (x, p) = (&rows[n], &rows[n - 1]);
        for i in PAD..x.len() - PAD {
            let m = &mut a[class(x, p, i)];
            let mut t = [0f64; TERMS + 1];
            for k in 0..BACK { t[k] = x[i - BACK + k] as f64; }
            for k in 0..ACROSS { t[BACK + k] = p[i - 2 + k] as f64; }
            t[TERMS] = x[i] as f64;
            // Quiet samples matter as much as loud ones, since cost goes with the logarithm.
            let e = 1.0 / (100.0 + t.iter().map(|v| v * v).sum::<f64>());
            for r in 0..TERMS { let f = t[r] * e; for c in r..=TERMS { m[r][c] += f * t[c]; } }
        }
    }
    a.iter_mut().map(|m| {
        for r in 0..TERMS { for c in 0..r { m[r][c] = m[c][r]; } }
        for r in 0..TERMS { m[r][r] = m[r][r] * (1.0 + 1e-6) + 1e-6; }
        for r in 0..TERMS {
            let d = m[r][r];
            for c in r..=TERMS { m[r][c] /= d; }
            let row = m[r];
            for q in 0..TERMS { if q != r { let f = m[q][r]; for c in r..=TERMS { m[q][c] -= f * row[c]; } } }
        }
        let mut w = [0i32; TERMS];
        for r in 0..TERMS { w[r] = (m[r][TERMS] * (1 << Q) as f64).round().clamp(-524288.0, 524287.0) as i32; }
        w
    }).collect()
}

/// Codes the samples of one ping. `e` and `f` are the sizes of the errors in this ping and the last.
fn ping<C: Coder>(c: &mut C, t: &mut Models, w: &[[i32; TERMS]], x: &mut [i32], p: &[i32], e: &mut [u32], f: &[u32]) {
    for i in PAD..x.len() - PAD {
        let g = predict(&w[class(x, p, i)], x, p, i);
        let m = 3 * e[i - 1] + 2 * e[i - 2] + e[i - 3] + e[i - 4] + e[i - 5] + 2 * (f[i] + f[i + 1]) + f[i - 1] + f[i + 2] + f[i - 2] + f[i + 3];
        let d = error(c, t, m, x[i] - g);
        x[i] = g.wrapping_add(d) as i16 as i32;
        e[i] = d.unsigned_abs().min(65535);
    }
}
fn header<C: Coder>(c: &mut C, t: &mut Models, h: &mut [u8], last: &[u8]) {
    let mut before = 0;
    for i in 0..PING_HEADER {
        let same = !c.bit(&mut t.same[i * 2 + before], h[i] != last[i]);
        before = !same as usize;
        if same { h[i] = last[i]; continue; }
        let (v, mut n) = (h[i], 1usize);
        for b in (0..8).rev() { n = n << 1 | c.bit(&mut t.byte[i * 256 + n], v >> b & 1 == 1) as usize; }
        h[i] = n as u8;
    }
}

/// Packs a `.raw` file. Returns the packed file.
pub fn pack(b: &[u8], both: bool) -> Result<Vec<u8>, Error> {
    let f = crate::raw::parse_as_stored("file", b)?;
    if f.trailing_bytes != 0 { return Err(Error("the file ends part way through a ping".into())); }
    let (ns, np) = (f.samples, f.pings.len());
    let channels = 1 + both as usize;
    let mut o = MAGIC.to_vec();
    o.extend([1, channels as u8, 0, 0]);
    o.extend((ns as u32).to_le_bytes()); o.extend((np as u32).to_le_bytes());
    o.extend(&b[..FILE_HEADER]);
    let rows: Vec<Vec<Vec<i32>>> = (0..channels).map(|c| f.pings.iter().map(|p| {
        let mut v = vec![0; ns + 2 * PAD];
        for (a, s) in v[PAD..].iter_mut().zip(if c == 0 { &p.lf } else { &p.hf }) { *a = *s as i32; }
        v
    }).collect()).collect();
    let w: Vec<_> = rows.iter().map(|r| fit(r)).collect();
    for c in &w { for k in c { for v in k { o.extend(v.to_le_bytes()); } } }
    let (mut c, mut t) = (Enc::new(), (0..=channels).map(|_| Models::new()).collect::<Vec<_>>());
    let zero = vec![0; ns + 2 * PAD];
    let mut last = vec![0u8; PING_HEADER];
    let mut e = vec![(vec![0u32; ns + 2 * PAD], vec![0u32; ns + 2 * PAD]); channels];
    for n in 0..np {
        let at = FILE_HEADER + n * (PING_HEADER + 4 * ns);
        let mut h = b[at..at + PING_HEADER].to_vec();
        header(&mut c, &mut t[channels], &mut h, &last);
        last = h;
        for k in 0..channels {
            let mut x = rows[k][n].clone();
            let (now, old) = &mut e[k];
            ping(&mut c, &mut t[k], &w[k], &mut x, if n > 0 { &rows[k][n - 1] } else { &zero }, now, old);
            std::mem::swap(now, old);
        }
    }
    for _ in 0..5 { c.shift(); }
    o.extend(c.out);
    Ok(o)
}

pub fn is_packed(b: &[u8]) -> bool { b.starts_with(MAGIC) }

/// Unpacks to the bytes of a `.raw` file.
pub fn unpack(b: &[u8]) -> Result<Vec<u8>, Error> {
    let bad = || Error("the packed file is damaged".into());
    let long = |o: usize| b.get(o..o + 4).map(|v| u32::from_le_bytes(v.try_into().unwrap()));
    let (channels, ns, np) = (*b.get(5).ok_or_else(bad)? as usize, long(8).ok_or_else(bad)? as usize, long(12).ok_or_else(bad)? as usize);
    let mut at = 16 + FILE_HEADER;
    if !is_packed(b) || b[4] != 1 || !(1..=2).contains(&channels) || ns == 0 || ns > 100_000 || np > 10_000_000 || b.len() < at + channels * CLASSES * TERMS * 4 { return Err(bad()); }
    let rec = PING_HEADER + 4 * ns;
    // A ping never packs below a few bytes, so a larger claim means a damaged file.
    if np > b.len() { return Err(bad()); }
    let mut o = Vec::with_capacity(FILE_HEADER + np * rec);
    o.extend(&b[16..at]);
    let mut w = vec![vec![[0i32; TERMS]; CLASSES]; channels];
    for c in &mut w { for k in c { for v in k { *v = long(at).ok_or_else(bad)? as i32; at += 4; } } }
    let (mut c, mut t) = (Dec::new(&b[at..]), (0..=channels).map(|_| Models::new()).collect::<Vec<_>>());
    let (mut h, mut last) = (vec![0u8; PING_HEADER], vec![0u8; PING_HEADER]);
    let blank = (vec![0i32; ns + 2 * PAD], vec![0i32; ns + 2 * PAD], vec![0u32; ns + 2 * PAD], vec![0u32; ns + 2 * PAD]);
    let mut s = vec![blank; channels];
    for _ in 0..np {
        header(&mut c, &mut t[channels], &mut h, &last);
        std::mem::swap(&mut h, &mut last);
        o.extend(&last);
        for k in 0..channels {
            let (x, p, e, f) = &mut s[k];
            ping(&mut c, &mut t[k], &w[k], x, p, e, f);
            o.extend(x[PAD..PAD + ns].iter().flat_map(|v| (*v as i16).to_le_bytes()));
            std::mem::swap(x, p); std::mem::swap(e, f);
        }
        if channels == 1 { o.resize(o.len() + 2 * ns, 0); }
        if c.at > c.b.len() + 8 { return Err(bad()); }
    }
    Ok(o)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(np: usize, ns: usize) -> Vec<u8> {
        let mut b = vec![0u8; FILE_HEADER]; b[..4].copy_from_slice(b"SES\x0e");
        let mut r = 7u32; let mut rnd = || { r = r.wrapping_mul(1664525).wrapping_add(1013904223); (r >> 16) as i32 };
        for n in 0..np {
            let mut h = vec![0u8; PING_HEADER];
            h[238..240].copy_from_slice(&1500u16.to_le_bytes()); h[256..260].copy_from_slice(&70275u32.to_le_bytes());
            h[268..272].copy_from_slice(&(ns as u32).to_le_bytes()); h[272..276].copy_from_slice(&(ns as u32).to_le_bytes());
            h[253] = n as u8; h[280] = (n * 25) as u8;
            b.extend(h);
            for c in 0..2 { for i in 0..ns {
                let v = match (i + n) % 97 { 0 => 32767, 1 => -32768, _ => ((i as f64 * 0.9).sin() * 3000.0 / (1 + i / 40) as f64) as i32 + rnd() % (20 + c * 50) };
                b.extend((v as i16).to_le_bytes());
            } }
        }
        b
    }
    #[test]
    fn both_channels_come_back_exactly() {
        let b = sample(40, 200); let p = pack(&b, true).unwrap();
        assert!(p.len() < b.len()); assert!(unpack(&p).unwrap() == b);
    }
    #[test]
    fn one_channel_comes_back_with_the_other_blank() {
        let b = sample(40, 200); let mut want = b.clone();
        for n in 0..40 { let a = FILE_HEADER + n * (PING_HEADER + 800) + PING_HEADER + 400; want[a..a + 400].fill(0); }
        assert!(unpack(&pack(&b, false).unwrap()).unwrap() == want);
    }
    #[test]
    fn damage_does_not_crash() {
        let p = pack(&sample(20, 100), false).unwrap();
        for n in [0, 3, 10, 200, p.len() / 2] { let _ = unpack(&p[..n]); }
        let mut q = p.clone(); for i in (700..q.len()).step_by(31) { q[i] ^= 0x55; } let _ = unpack(&q);
        q[12..16].fill(255); assert!(unpack(&q).is_err());
    }
}
