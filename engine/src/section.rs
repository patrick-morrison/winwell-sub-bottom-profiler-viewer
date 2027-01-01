//! A greyscale PNG of one line: distance across, depth down, strong returns dark.
use crate::filters;
use sbp_raw::raw;
use std::{io::Write, path::Path};

pub fn run(input: &Path, out: &Path, opts: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let (mut from, mut to, mut rest, mut i) = (0.0, f64::MAX, vec![], opts.iter());
    while let Some(k) = i.next() { match k.as_str() { "--from" => from = i.next().ok_or("--from needs a value")?.parse()?, "--to" => to = i.next().ok_or("--to needs a value")?.parse()?, _ => rest.push(k.clone()) } }
    let (flt, hf) = filters(&rest)?;
    let f = raw::read(input)?;
    if hf && raw::no_high(&f) { return Err(crate::NO_HIGH.into()); }
    crate::suit(&flt, std::slice::from_ref(&f), hf)?;
    let e = flt.apply(&f, hf);
    let row = |d: f64| ((d / f.dz() + f.zero).round().max(0.0) as usize).min(f.samples);
    let (top, end) = (if from > 0.0 { row(from) } else { 0 }, row(to));
    if end < top + 2 { return Err("nothing was recorded between those depths".into()); }
    if e.is_empty() { return Err("no pings".into()); }
    let step = e.len().div_ceil(2000);
    let (w, h) = (e.len().div_ceil(step), end - top);
    let mut img = vec![0f32; w * h];
    for (x, c) in e.chunks(step).enumerate() { for p in c { for (y, v) in p[top..end].iter().enumerate() { img[y * w + x] += v / c.len() as f32; } } }
    let mut s: Vec<f32> = img.clone();
    s.sort_by(f32::total_cmp);
    let at = |p: f64| s[((s.len() - 1) as f64 * p) as usize].max(1.0).ln();
    let (lo, hi) = (at(0.4), at(0.995).max(at(0.4) + 0.1));
    let px: Vec<u8> = img.iter().map(|v| 255 - ((v.max(1.0).ln() - lo) / (hi - lo) * 255.0).clamp(0.0, 255.0) as u8).collect();
    let about = format!("{} pings across, {:.2} to {:.2} m down, filters: {}", e.len(), (top as f64 - f.zero) * f.dz(), (end as f64 - f.zero) * f.dz(), flt.describe());
    crate::create(out)?.write_all(&png(w, h, &px, &format!("{}, {} channel, {about}, {} m/s. Made with sbp-raw {}", f.name, if hf { "high" } else { "low" }, f.sound_speed, env!("CARGO_PKG_VERSION"))))?;
    println!("{}: {about}", out.display());
    Ok(())
}

/// A greyscale picture, with words about it kept in the file.
fn png(w: usize, h: usize, px: &[u8], about: &str) -> Vec<u8> {
    let crc = |b: &[u8]| !b.iter().fold(!0u32, |mut c, v| { c ^= *v as u32; for _ in 0..8 { c = if c & 1 > 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 }; } c });
    let mut o = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |k: &[u8], d: &[u8]| {
        let b = [k, d].concat();
        o.extend((d.len() as u32).to_be_bytes()); o.extend(&b); o.extend(crc(&b).to_be_bytes());
    };
    chunk(b"IHDR", &[&(w as u32).to_be_bytes()[..], &(h as u32).to_be_bytes(), &[8, 0, 0, 0, 0]].concat());
    chunk(b"iTXt", &[&b"Description\0\0\0\0\0"[..], about.as_bytes()].concat());
    let rows: Vec<u8> = px.chunks(w).flat_map(|r| std::iter::once(0).chain(r.iter().cloned())).collect();
    let mut z = vec![0x78, 0x01];
    let n = rows.chunks(65535).count();
    for (i, c) in rows.chunks(65535).enumerate() {
        z.push((i + 1 == n) as u8); z.extend((c.len() as u16).to_le_bytes()); z.extend((!(c.len() as u16)).to_le_bytes()); z.extend(c);
    }
    let (a, b) = rows.iter().fold((1u32, 0u32), |(a, b), v| { let a = (a + *v as u32) % 65521; (a, (b + a) % 65521) });
    z.extend(((b << 16) | a).to_be_bytes());
    chunk(b"IDAT", &z); chunk(b"IEND", &[]);
    o
}
