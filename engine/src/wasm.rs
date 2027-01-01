//! Plain C-style exports for the web app. The page writes bytes into memory from `alloc`,
//! calls a function, then reads the reply at `out_ptr`, `out_len` bytes long.
//! Functions return 1 on success and 0 on failure, when the reply is the error text.
use crate::{bed, filter::Filters, raw, volume::*};
use std::cell::RefCell;

#[derive(Default)]
struct State { file: Option<raw::RawFile>, build: Option<Builder>, parts: Vec<Part>, vol: Option<Volume>, at: Vec<u32>, out: Vec<u8>, split: usize,
    // ASCII exports read so far: points in metres, survey lines by file, and what turns their depths into metres.
    pts: Vec<[f64; 4]>, tracks: Vec<(usize, Vec<[f64; 2]>)>, unit: f64, unsure: bool, unread: usize, files: usize,
    // Sound speed to use in place of the one in each raw file, m/s. 0 keeps the file's own.
    sound: f64,
    // Where the transducer is from the antenna, m ahead and to starboard.
    ahead: f64, right: f64 }
thread_local!(static S: RefCell<State> = RefCell::default());

fn run(f: impl FnOnce(&mut State) -> Result<Vec<u8>, String>) -> u32 {
    S.with(|s| {
        let s = &mut *s.borrow_mut();
        s.out = Vec::new();
        match f(s) { Ok(o) => { s.out = o; 1 } Err(e) => { s.out = e.into_bytes(); 0 } }
    })
}
fn bytes<T: Copy, const N: usize>(v: &[T], f: impl Fn(T) -> [u8; N]) -> Vec<u8> { v.iter().flat_map(|x| f(*x)).collect() }
unsafe fn take(p: *mut u8, n: usize) -> Vec<u8> { Vec::from_raw_parts(p, n, n) }
unsafe fn nums(p: *mut u8, n: usize) -> Vec<f64> { take(p, n * 8).chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect() }
fn filters(v: &[f64]) -> Filters {
    Filters { band: (v[1] > v[0]).then_some((v[0], v[1])), ringing: v[2] as usize, despike: v[3], stack: v[4] as usize, noise: v[5], gain: v[6], agc: v[7], median: v[8] as usize, rise: v[9] > 0.0, cut: v[10], water: v[11], swell: v[12], multiples: v[13] }
}

#[no_mangle] pub extern "C" fn alloc(n: usize) -> *mut u8 { let b = vec![0u8; n].into_boxed_slice(); Box::into_raw(b) as *mut u8 }
#[no_mangle] pub extern "C" fn out_ptr() -> *const u8 { S.with(|s| s.borrow().out.as_ptr()) }
#[no_mangle] pub extern "C" fn out_len() -> usize { S.with(|s| s.borrow().out.len()) }
#[no_mangle] pub extern "C" fn out_split() -> usize { S.with(|s| s.borrow().split) }

/// Sets the sound speed for raw files opened from here on. 0 keeps each file's own.
#[no_mangle] pub extern "C" fn tune(sound: f64) { S.with(|s| { let mut s = s.borrow_mut(); s.sound = sound; s.file = None; }) }
/// Sets where the transducer is from the antenna, for lines added to a volume from here on.
#[no_mangle] pub extern "C" fn offset(ahead: f64, right: f64) { S.with(|s| { let mut s = s.borrow_mut(); s.ahead = ahead; s.right = right; }) }
/// Reads a raw file and keeps it as the current one. Replies with its details as JSON.
#[no_mangle] pub unsafe extern "C" fn open(p: *mut u8, n: usize) -> u32 {
    let b = take(p, n);
    run(|s| {
        s.file = None;
        let f = raw::parse_at("file", &b, s.sound).map_err(|e| e.0)?;
        if f.pings.is_empty() { return Err("no pings in this file".into()); }
        if raw::lost(&f) == f.pings.len() { return Err("no GPS positions in this file, so it can't go on the map".into()); }
        let j = raw::details(&f);
        s.file = Some(f);
        Ok(j.into_bytes())
    })
}

/// Part of the current file, from `a` to `b` as fractions of its length, `width` columns wide.
/// Replies with one byte per pixel, row by row: 255 * ln(1 + strength) / ln(32768).
#[no_mangle] pub unsafe extern "C" fn section(p: *mut u8, hf: u32, width: usize, a: f64, b: f64) -> u32 {
    let v = nums(p, 14);
    run(|s| {
        let f = s.file.as_ref().ok_or("no file is open")?;
        let (e, t) = (filters(&v).apply(f, hf != 0), raw::track(f));
        let along = raw::along(&t);
        let holes = raw::holes(&along);
        let total = along[along.len() - 1];
        let n = width.clamp(1, 4000);
        let (mut img, mut hits) = (vec![0f32; n * f.samples], vec![0u32; n]);
        // Where pings recorded only part of the depth, each row counts its own.
        let part = f.pings.iter().any(|p| p.own.is_some());
        let mut each = vec![0u32; if part { n * f.samples } else { 0 }];
        for (i, c) in e.iter().enumerate() {
            let x = if total > 1.0 { along[i] / total } else { i as f64 / e.len() as f64 };
            let x = (x - a) / (b - a).max(1e-9);
            if !(0.0..=1.0).contains(&x) { continue; }
            let x = ((x * n as f64) as usize).min(n - 1);
            hits[x] += 1;
            let (top, end) = f.heard(i);
            for (y, v) in c.iter().enumerate().take(end).skip(top) { img[y * n + x] += v; if part { each[y * n + x] += 1; } }
        }
        let mut from = hits.iter().position(|h| *h > 0).ok_or("no pings in that part of the line")?;
        for x in 0..n {
            if hits[x] > 0 { for y in 0..f.samples { img[y * n + x] = if !part { img[y * n + x] / hits[x] as f32 } else if each[y * n + x] > 0 { img[y * n + x] / each[y * n + x] as f32 } else { f32::NAN }; } from = x; }
            else { for y in 0..f.samples { img[y * n + x] = img[y * n + from]; } }
        }
        // 0 says that nothing was recorded there, and 1 is the weakest echo.
        let k = 255.0 / 32768f32.ln();
        let mut o: Vec<u8> = img.iter().map(|v| if v.is_nan() { 0 } else { ((v.ln_1p() * k + 0.5) as u8).max(1) }).collect();
        for x in (0..n).filter(|x| hits[*x] == 0) {
            let m = ((x as f64 + 0.5) / n as f64 * (b - a) + a) * total;
            if holes.iter().any(|h| m > h.0 && m < h.1) { for y in 0..f.samples { o[y * n + x] = 0; } }
        }
        Ok(o)
    })
}

/// cell, dz, reach, from, to, the four area numbers, then the bed threshold.
#[no_mangle] pub unsafe extern "C" fn grid_begin(p: *mut u8) -> u32 {
    let v = nums(p, 10);
    run(|s| {
        s.vol = None; s.at.clear(); s.build = None; s.parts.clear();
        s.build = Some(Builder::new(Spec { cell: v[0], dz: v[1], reach: v[2], from: v[3], to: v[4], area: [v[5], v[6], v[7], v[8]], pick: v[9] })?);
        Ok(vec![])
    })
}
/// The bed along the open file, for `shifts`: square east, square north and depth, 12 bytes each.
#[no_mangle] pub extern "C" fn trace() -> u32 {
    run(|s| {
        let f = s.file.as_ref().ok_or("no file is open")?;
        let mut t = raw::track(f);
        if !f.corrected { raw::seat(&mut t, s.ahead, s.right); }
        let e = Filters { median: 3, ..Default::default() }.apply(f, false);
        Ok(bed::trace(f, &t, &bed::pick(f, &e).1).iter().flat_map(|q| [q.0.to_le_bytes(), q.1.to_le_bytes(), q.2.to_le_bytes()].concat()).collect())
    })
}
/// How much deeper each line lies than the rest, m, as f64. Takes the number of lines, the length in bytes of each one's
/// trace, then the traces. NaN is a line that meets too few others.
/// Three more numbers follow: the middle gap where lines cross, before and after, and how many groups of lines never cross.
#[no_mangle] pub unsafe extern "C" fn shifts(p: *mut u8, n: usize) -> u32 {
    let b = take(p, n);
    run(|_| {
        let word = |i: usize| b.get(i..i + 4).map(|c| c.try_into().unwrap()).ok_or("the lines did not arrive whole".to_string());
        let (n, mut lines, mut at) = (u32::from_le_bytes(word(0)?) as usize, vec![], 0);
        at += 4 + n * 4;
        for i in 0..n {
            let end = at + u32::from_le_bytes(word(4 + i * 4)?) as usize;
            let mut t: bed::Trace = vec![];
            while at < end { t.push((i32::from_le_bytes(word(at)?), i32::from_le_bytes(word(at + 4)?), f32::from_le_bytes(word(at + 8)?))); at += 12; }
            lines.push(t);
        }
        let m = bed::meetings(&lines);
        let mut o = bed::shifts(&m, n);
        // Judged on the same meetings before and after.
        let m = bed::agreeing(&m, &o);
        let mid = |s: &[f64]| bed::gaps(&m, s).map_or(f64::NAN, |g| g.0);
        let (was, now) = (mid(&vec![0.0; n]), mid(&o));
        // Lines that meet too few others stay where they are, and say so.
        let group = bed::groups(&m, n);
        for (s, g) in o.iter_mut().zip(&group) { if *g == 0 && *s == 0.0 { *s = f64::NAN; } }
        o.extend([was, now, group.into_iter().max().unwrap_or(0) as f64]);
        Ok(bytes(&o, f64::to_le_bytes))
    })
}
/// Adds the open file as line number `line`, which lies `lower` metres deeper than the rest.
#[no_mangle] pub unsafe extern "C" fn grid_add(p: *mut u8, hf: u32, line: u32, lower: f64) -> u32 {
    let v = nums(p, 14);
    run(|s| {
        let (f, b) = (s.file.as_ref().ok_or("no file is open")?, s.build.as_mut().ok_or("no volume has been started")?);
        let mut t = raw::track(f);
        if !f.corrected { raw::seat(&mut t, s.ahead, s.right); }
        if b.touches(&t) { let (flt, share) = (filters(&v), b.spec.pick); b.add_line(line, f, &t, &flt.apply(f, hf != 0), &flt.bed(f, hf != 0, share), lower); }
        Ok(vec![])
    })
}
fn started(b: &mut Option<Builder>) -> Result<&mut Builder, String> { b.as_mut().ok_or("no volume has been started".into()) }
/// How many columns have data in each row, as u32.
#[no_mangle] pub extern "C" fn grid_rows() -> u32 { run(|s| Ok(bytes(&started(&mut s.build)?.rows(), u32::to_le_bytes))) }
/// What the strip of rows from `a` to `b` needs from here.
#[no_mangle] pub extern "C" fn grid_share(a: usize, b: usize) -> u32 { run(|s| Ok(started(&mut s.build)?.share(a, b))) }
#[no_mangle] pub unsafe extern "C" fn grid_take(p: *mut u8, n: usize) -> u32 { let b = take(p, n); run(|s| { started(&mut s.build)?.take(&b)?; Ok(vec![]) }) }
/// Call once everything has been taken. Replies with the range of strengths in the strip.
#[no_mangle] pub extern "C" fn grid_spread(a: usize, b: usize) -> u32 { run(|s| { let g = started(&mut s.build)?; g.settle(); Ok(g.spread(a, b).write()) }) }
/// The finished strip, given the ranges of all of them: its columns, their first returns, their voxels.
#[no_mangle] pub unsafe extern "C" fn grid_fill(p: *mut u8, n: usize, a: usize, b: usize) -> u32 {
    let all = take(p, n);
    run(|s| {
        let v = s.build.take().ok_or("no volume has been started")?.fill(a, b, &Spread::read(&all)?)?;
        let mut o = bytes(&v.cols, u32::to_le_bytes);
        o.extend(bytes(&v.first, u32::to_le_bytes)); o.extend(v.vox);
        s.split = v.cols.len();
        Ok(o)
    })
}
/// Hands over one strip, from the south, of `columns` columns.
#[no_mangle] pub unsafe extern "C" fn grid_part(p: *mut u8, n: usize, columns: usize) -> u32 {
    let b = take(p, n);
    run(|s| {
        let word = |i: usize| b[i * 4..].chunks_exact(4).take(columns).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        if b.len() < columns * 8 { return Err("a part of the volume did not arrive whole".into()); }
        s.parts.push(Part { cols: word(0), first: word(columns), vox: b[columns * 8..].to_vec() });
        Ok(vec![])
    })
}
/// Joins the strips handed over into the volume. `more` is text that goes on the end of its note, such as how the lines were placed.
/// Replies with its details as JSON.
#[no_mangle] pub unsafe extern "C" fn grid_join(p: *mut u8, hf: u32, ranges: *mut u8, n: usize, more: *mut u8, long: usize) -> u32 {
    let (v, all, more) = (nums(p, 14), take(ranges, n), String::from_utf8_lossy(&take(more, long)).into_owned());
    run(|s| {
        let (parts, spec) = (std::mem::take(&mut s.parts), s.build.take().ok_or("no volume has been started")?.spec);
        let v = Volume::join(spec, parts, &Spread::read(&all)?, &format!("{} channel; filters: {}{more}", if hf != 0 { "high" } else { "low" }, filters(&v).describe()))?;
        let j = v.info.clone().into_bytes();
        s.vol = Some(v);
        Ok(j)
    })
}
/// Reads one ASCII export. `first` starts afresh; more files can then be added to it.
/// `unit` turns its depths into metres, or 0 works that out from their spacing.
#[no_mangle] pub unsafe extern "C" fn ascii_add(p: *mut u8, n: usize, first: u32, unit: f64) -> u32 {
    let b = take(p, n);
    run(|s| {
        if first != 0 { s.vol = None; s.at.clear(); s.pts.clear(); s.tracks.clear(); s.unit = 1.0; s.unsure = false; s.unread = 0; s.files = 0; }
        let (mut pts, k, unsure) = { let t = String::from_utf8_lossy(&b); s.unread += unread(&t); read_ascii(&t)? };
        let k = if unit > 0.0 { unit } else { k };
        drop(b);
        for q in &mut pts { q[2] *= k; }
        s.tracks.extend(tracks(&pts).into_iter().map(|t| (s.files, t)));
        s.unit = s.unit.min(k); s.unsure |= unsure && unit <= 0.0; s.files += 1;
        if s.pts.is_empty() { s.pts = pts; } else { s.pts.extend(pts); }
        Ok(vec![])
    })
}
/// The files read so far as one volume. A `width` of 0 uses voxels that suit their own spacing.
#[no_mangle] pub extern "C" fn ascii_finish(width: f64, pick: f64) -> u32 {
    run(|s| {
        let pts = std::mem::take(&mut s.pts);
        if pts.is_empty() { return Err("no X Y Z strength rows found".into()); }
        let r = |q: usize| pts.iter().fold((f64::MAX, f64::MIN), |m, p| (m.0.min(p[q]), m.1.max(p[q])));
        let step = |q: usize, unit: f64| { let mut v: Vec<i64> = pts.iter().map(|p| (p[q].abs() * unit).round() as i64).collect(); v.sort_unstable(); v.dedup();
            let mut d: Vec<i64> = v.windows(2).map(|w| w[1] - w[0]).collect(); d.sort_unstable(); d.get(d.len() / 2).copied().unwrap_or(0) as f64 / unit };
        let (x, y, z) = (r(0), r(1), r(2));
        let (near, far) = (z.0.abs().min(z.1.abs()), z.0.abs().max(z.1.abs()));
        let dz = step(2, 1000.0).max(0.02);
        let asked = if width > 0.0 { width } else { step(0, 100.0).max(step(1, 100.0)).max(0.1) };
        let mut cell = asked;
        // Coarser where a wide area would otherwise need too much memory.
        // Only ground near a reading takes any: at most the 13 columns within two voxels of it.
        loop {
            let columns = ((x.1 - x.0) / cell + 2.0) * ((y.1 - y.0) / cell + 2.0);
            if columns < 6e6 && (columns * ((far - near) / dz + 2.0)).min(pts.len() as f64 * 13.0) < 120e6 { break; }
            cell *= 1.5;
        }
        // Depths are written to the centimetre, so centre each one in its voxel or some rows come out empty.
        let mut b = Builder::new(Spec { cell, dz, reach: cell * 2.0, from: near - dz / 2.0, to: far + dz / 2.0, area: [x.0, y.0, x.1, y.1], pick })?;
        b.add_points(&pts, 1.0);
        drop(pts);
        let mut v = b.finish(&format!("ASCII export, depths read as {}", match s.unit { u if u < 0.05 => "centimetres", u if u < 0.5 => "decimetres", _ => "metres" }))?;
        v.info.pop();
        v.info += &format!(",\"unit\":{},\"unsure\":{},\"unread\":{},\"asked\":{asked}}}", s.unit, s.unsure, s.unread);
        if !s.tracks.is_empty() {
            let t: Vec<String> = s.tracks.iter().map(|(f, t)| format!("{{\"file\":{f},\"path\":[{}]}}", t.iter().map(|q| format!("[{:.2},{:.2}]", q[0], q[1])).collect::<Vec<_>>().join(","))).collect();
            v.info.pop();
            v.info += &format!(",\"tracks\":[{}]}}", t.join(","));
        }
        let j = v.info.clone().into_bytes();
        s.vol = Some(v);
        Ok(j)
    })
}
#[no_mangle] pub unsafe extern "C" fn load(p: *mut u8, n: usize) -> u32 {
    let b = take(p, n);
    run(|s| { s.vol = None; s.at.clear(); let v = Volume::load(&b)?; let j = v.info.clone().into_bytes(); s.vol = Some(v); Ok(j) })
}
#[no_mangle] pub extern "C" fn save() -> u32 { run(|s| Ok(s.vol.as_ref().ok_or("no volume yet")?.save())) }
/// Points with a strength in `from..to`, added to those already asked for unless `first` is set.
#[no_mangle] pub extern "C" fn base(from: u32, to: u32, first: u32) -> u32 {
    run(|s| { let (p, at) = s.vol.as_ref().ok_or("no volume yet")?.base(from as u8, to as u16); if first != 0 { s.at.clear(); } s.at.extend(at); Ok(bytes(&p, u16::to_le_bytes)) })
}
#[no_mangle] pub extern "C" fn bodies(level: u32, top: f64, bottom: f64) -> u32 {
    run(|s| Ok(s.vol.as_ref().ok_or("no volume yet")?.bodies(Cut { level: level as u8, top, bottom, speck: 0 }, &s.at)))
}
/// Vertices, then indices from byte `out_split`.
#[no_mangle] pub extern "C" fn surface(level: u32, top: f64, bottom: f64, speck: usize) -> u32 {
    run(|s| {
        let (p, i) = s.vol.as_ref().ok_or("no volume yet")?.surface(Cut { level: level as u8, top, bottom, speck });
        let mut o = bytes(&p, f32::to_le_bytes);
        s.split = o.len();
        o.extend(bytes(&i, u32::to_le_bytes));
        Ok(o)
    })
}
/// The bed as depth in metres per column, NaN where there is none.
#[no_mangle] pub extern "C" fn bed() -> u32 {
    run(|s| { let v = s.vol.as_ref().ok_or("no volume yet")?;
        Ok(v.bed.iter().flat_map(|b| (if *b == NO_BED { f32::NAN } else { (v.spec.from + (*b as f64 + 0.5) * v.spec.dz) as f32 }).to_le_bytes()).collect()) })
}
/// An upright section through the volume along `n` points, `width` columns by one row per voxel of depth.
#[no_mangle] pub unsafe extern "C" fn slab(p: *mut u8, n: usize, width: usize) -> u32 {
    let v = nums(p, n * 2);
    run(|s| Ok(s.vol.as_ref().ok_or("no volume yet")?.slab(&v.chunks_exact(2).map(|q| [q[0], q[1]]).collect::<Vec<_>>(), width.clamp(1, 4000))))
}
#[no_mangle] pub extern "C" fn plan(top: f64, bottom: f64) -> u32 { run(|s| Ok(s.vol.as_ref().ok_or("no volume yet")?.plan(top, bottom))) }
/// How many voxels in a depth range below the bed have each strength, 0 to 255, as u32.
#[no_mangle] pub extern "C" fn histogram(top: f64, bottom: f64) -> u32 {
    run(|s| {
        let mut h = [0u32; 256];
        for v in s.vol.as_ref().ok_or("no volume yet")?.cut(Cut { level: 1, top, bottom, speck: 0 }) { h[v as usize] += 1; }
        Ok(bytes(&h, u32::to_le_bytes))
    })
}
