//! `check` measures a survey, to show what needs correcting. `score` tells whether a filter brings out more that is real.
use crate::{find, read_all};
use sbp_raw::{bed::{self, Trace}, filter::Filters, raw::{self, RawFile}, volume};
use std::{collections::{BTreeMap, HashMap}, fs, thread};

type Res<T> = Result<T, Box<dyn std::error::Error>>;
type Track = Vec<[f64; 3]>;

pub const HELP: &str = "  sbp-raw check <files or folders> [--sea multibeam.txt] [--ahead m --right m]
                                                    what a survey needs: bed, tide, swell, repeats, antenna offset
  sbp-raw score <files or folders> [filters] [--level] [--ahead m --right m]
                                                    does half the survey show the same buried echoes as the other half?";

fn mid(v: &mut [f64]) -> f64 { v.sort_unstable_by(f64::total_cmp); if v.is_empty() { f64::NAN } else { v[v.len() / 2] } }
/// How many of a file's pings have a fixed RTK position, as a share.
fn rtk(f: &RawFile) -> f64 { f.pings.iter().filter(|p| p.fix == 4).count() as f64 / f.pings.len().max(1) as f64 }
/// How closely y follows x, and how far it goes for each step of x.
fn line(p: &[(f64, f64)]) -> Option<(f64, f64)> {
    let n = p.len() as f64; let (a, b) = (p.iter().map(|q| q.0).sum::<f64>() / n, p.iter().map(|q| q.1).sum::<f64>() / n);
    let (x, y, c) = p.iter().fold((0.0, 0.0, 0.0), |s, q| (s.0 + (q.0 - a).powi(2), s.1 + (q.1 - b).powi(2), s.2 + (q.0 - a) * (q.1 - b)));
    (p.len() > 3 && x > 0.0 && y > 0.0).then(|| (c / (x * y).sqrt(), c / x))
}
fn share(v: &mut [f64], p: f64) -> f64 { v.sort_unstable_by(f64::total_cmp); if v.is_empty() { f64::NAN } else { v[((v.len() - 1) as f64 * p) as usize] } }

/// Runs a job for every item on a few threads, keeping the order.
pub fn each<T: Sync, O: Send>(v: &[T], f: impl Fn(&T) -> O + Sync) -> Vec<O> {
    let n = thread::available_parallelism().map_or(4, |n| n.get() / 2).clamp(1, 6);
    let mut o: Vec<(usize, O)> = thread::scope(|s| {
        let hs: Vec<_> = (0..n).map(|k| { let f = &f; s.spawn(move || v.iter().enumerate().skip(k).step_by(n).map(|(i, x)| (i, f(x))).collect::<Vec<_>>()) }).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    o.sort_by_key(|q| q.0);
    o.into_iter().map(|q| q.1).collect()
}
pub fn seated(f: &RawFile, ahead: f64, right: f64) -> Track { let mut t = raw::track(f); if !f.corrected { raw::seat(&mut t, ahead, right); } t }

/// How much deeper each file lies than the rest, m, and which group of lines that meet it is in, as in `bed::groups`.
pub fn levels(files: &[RawFile], tracks: &[Track]) -> (Vec<f64>, Vec<usize>) {
    let plain = Filters { median: 3, ..Default::default() };
    let n: Vec<usize> = (0..files.len()).collect();
    let t = each(&n, |i| bed::trace(&files[*i], &tracks[*i], &bed::pick(&files[*i], &plain.apply(&files[*i], false)).1));
    let m = bed::meetings(&t);
    let s = bed::shifts(&m, t.len());
    let g = bed::groups(&bed::agreeing(&m, &s), t.len());
    (s, g)
}
/// What to say of lines that could not all be matched to each other.
pub fn apart(group: &[usize], files: &[RawFile]) -> Vec<String> {
    let most = group.iter().cloned().max().unwrap_or(0);
    let alone: Vec<&str> = group.iter().zip(files).filter(|q| *q.0 == 0).map(|q| q.1.name.as_str()).collect();
    let mut v = vec![];
    if most == 0 { return vec!["no lines cross often enough to be matched, so none are moved".into()]; }
    if most > 1 { v.push(format!("these lines form {most} groups that never cross. Each is matched in itself, and nothing ties one group's depths to another's")); }
    if !alone.is_empty() { v.push(format!("too few crossings to match these, so they are not moved: {}", alone.join(", "))); }
    v
}

/// Mean multibeam depth in each square.
fn sea(path: &str) -> Res<HashMap<(i32, i32), f64>> {
    let mut m: HashMap<(i32, i32), (f64, f64)> = HashMap::new();
    for l in fs::read_to_string(path)?.lines() {
        let p: Vec<f64> = volume::cells(l).into_iter().map_while(|v| v).collect();
        if p.len() < 3 { continue; }
        let s = m.entry(((p[0] / bed::SQUARE).round() as i32, (p[1] / bed::SQUARE).round() as i32)).or_default(); s.0 += p[2].abs(); s.1 += 1.0;
    }
    if m.len() < 30 { return Err("the multibeam needs a text file with east, north and depth in metres on each row".into()); }
    Ok(m.into_iter().map(|(k, v)| (k, v.0 / v.1)).collect())
}
/// How far each line's bed lies from the multibeam, and what is left once that is taken out, m.
fn against(sea: &HashMap<(i32, i32), f64>, lines: &[Trace]) -> (Vec<f64>, f64) {
    let (mut by, mut rest) = (vec![], vec![]);
    for t in lines {
        let d: Vec<f64> = t.iter().filter_map(|q| sea.get(&(q.0, q.1)).map(|s| q.2 as f64 - s)).filter(|d| d.is_finite()).collect();
        let m = if d.len() > 20 { mid(&mut d.clone()) } else { f64::NAN };
        if m.is_finite() { rest.extend(d.iter().map(|v| (v - m).abs())); }
        by.push(m);
    }
    (by, mid(&mut rest))
}

pub fn check(a: &[String]) -> Res<()> {
    let (mut input, mut seafile, mut ahead, mut right, mut i) = (vec![], None, 0.0, 0.0, a.iter());
    while let Some(k) = i.next() {
        let mut val = || i.next().cloned().ok_or(format!("{k} needs a value"));
        match k.as_str() { "--sea" => seafile = Some(val()?), "--ahead" => ahead = val()?.parse()?, "--right" => right = val()?.parse()?, k if k.starts_with('-') => return Err(format!("unknown option {k}").into()), k => input.push(k.to_string()) }
    }
    let mut files = read_all(&find(&input)?);
    files.retain(|f| f.pings.len() > 50);
    if files.is_empty() { return Err("no files with more than 50 pings".into()); }
    let n: Vec<usize> = (0..files.len()).collect();
    let kinds = |g: &dyn Fn(&RawFile) -> String| { let mut v: Vec<String> = files.iter().map(g).collect(); v.sort(); v.dedup(); v.truncate(6); v.join(", ") };
    let pings: usize = files.iter().map(|f| f.pings.len()).sum();
    let fixed = files.iter().flat_map(|f| &f.pings).filter(|p| p.fix == 4).count() as f64 / pings as f64;
    println!("FILES\n  {} files, {pings} pings, {} samples each, {} mm apart", files.len(), kinds(&|f| f.samples.to_string()), kinds(&|f| format!("{:.1}", f.dz() * 1000.0)));
    println!("  low channel {} kHz, high {} kHz, sound speed {} m/s, recording starts {} m below the transducer", kinds(&|f| (f.lf_hz as f64 / 1000.0).to_string()), kinds(&|f| (f.hf_hz as f64 / 1000.0).to_string()), kinds(&|f| f.sound_speed.to_string()), kinds(&|f| f.start.to_string()));
    let corrected = files.iter().all(|f| f.corrected);
    if corrected { println!("  positions and heights taken to be corrected, going by the order of the fields. Each ping's height, {:.2} m in the middle, is off its depths. Check the bed against a known depth", mid(&mut files.iter().flat_map(|f| &f.pings).map(|p| p.height).filter(|h| h.is_finite()).collect::<Vec<_>>())); } else { println!("  positions from GPS, {:.0}% RTK fixed", fixed * 100.0); }

    let plain = Filters { median: 3, ..Default::default() };
    let e = each(&n, |i| plain.apply(&files[*i], false));
    let beds = each(&n, |i| bed::pick(&files[*i], &e[*i]));
    let deep = |i: usize, k: f64| (k - files[i].zero) * files[i].dz();
    let mut all: Vec<f64> = n.iter().flat_map(|i| beds[*i].1.iter().map(move |b| (*i, *b))).map(|(i, b)| deep(i, b as f64)).collect();
    let ends: Vec<f64> = n.iter().map(|i| deep(*i, files[*i].samples as f64)).collect();
    println!("\nBED\n  {:.2} m deep in the middle, {:.2} to {:.2} m over most of the survey. Recordings end at {:.1} m", share(&mut all, 0.5), share(&mut all, 0.02), share(&mut all, 0.98), ends.iter().cloned().fold(0.0, f64::max));
    let pulse = n.iter().map(|i| if beds[*i].0 > 0 { deep(*i, beds[*i].0 as f64) } else { 0.0 }).fold(0.0, f64::max);
    if pulse > 0.0 { println!("  strong echoes close to the transducer reach {pulse:.1} m on the worst line. Trust nothing above that"); }

    let near: Vec<&str> = n.iter().filter(|i| !files[**i].corrected && mid(&mut beds[**i].1.iter().map(|b| deep(**i, *b as f64)).collect::<Vec<_>>()) < bed::close(&files[**i])).map(|i| files[*i].name.as_str()).collect();
    if !near.is_empty() { println!("  very close to the transducer, or to where recording starts, on these. That may be the outgoing pulse and not the bed. Look at a section:\n    {}", near.join(", ")); }

    let odd: Vec<String> = n.iter().filter_map(|i| { let b: Vec<f64> = beds[*i].1.iter().map(|b| deep(*i, *b as f64)).collect(); let m = mid(&mut b.clone()); let k = b.iter().filter(|v| (**v - m).abs() > 0.6).count(); (k * 100 > b.len()).then(|| format!("{} ({:.0}%)", files[*i].name, 100.0 * k as f64 / b.len() as f64)) }).collect();
    if !odd.is_empty() { println!("  over 60 cm from the line's own middle on these, so look at them. It may be a slope, a wreck, fish or a wrong pick:\n    {}", odd.join(", ")); }

    let tracks: Vec<Track> = files.iter().map(|f| seated(f, ahead, right)).collect();
    let trace = |i: usize, b: &[f32], t: &Track| bed::trace(&files[i], t, b);
    let sea = seafile.map(|p| sea(&p)).transpose()?;
    println!("\nANTENNA OFFSET (--ahead, --right)");
    if corrected { println!("  not used, as positions are taken to be corrected already"); } else {
        let mut tried = false;
        for by_sea in [true, false] {
            if by_sea && sea.is_none() { continue; }
            let miss = |a: f64, r: f64| { let t: Vec<Trace> = n.iter().map(|i| trace(*i, &beds[*i].1, &seated(&files[*i], a, r))).collect(); if by_sea { against(sea.as_ref().unwrap(), &t).1 } else { let m = bed::meetings(&t); { let s = bed::shifts(&m, t.len()); bed::gaps(&bed::agreeing(&m, &s), &s).map_or(f64::NAN, |g| g.0) } } };
            let grid = |a: f64, r: f64, step: f64, k: i32| -> Vec<(f64, f64)> { (-k..=k).flat_map(|i| (-k..=k).map(move |j| (a + i as f64 * step, r + j as f64 * step))).collect() };
            let best = |v: Vec<(f64, f64)>| -> Vec<(f64, f64, f64)> { let mut o: Vec<_> = each(&v, |q| (miss(q.0, q.1), q.0, q.1)); o.retain(|q| q.0.is_finite()); o.sort_by(|a, b| a.0.total_cmp(&b.0)); o };
            let coarse = best(grid(0.0, 0.0, 1.0, 5));
            let Some(c) = coarse.first() else { continue };
            let fine = best(grid(c.1, c.2, 0.25, 4));
            let b = fine[0];
            let near: Vec<_> = fine.iter().chain(&coarse).filter(|q| q.0 < b.0 * 1.05).collect();
            let ends = |g: &dyn Fn(&(f64, f64, f64)) -> f64| near.iter().fold((f64::MAX, f64::MIN), |m, q| (m.0.min(g(q)), m.1.max(g(q))));
            let (a, r) = (ends(&|q| q.1), ends(&|q| q.2));
            tried = true;
            println!("  by {}: {:.1} cm apart with none, {}{:.1} cm at best, {:+.2} m ahead and {:+.2} m to starboard", if by_sea { "the multibeam" } else { "crossings" }, miss(0.0, 0.0) * 100.0, if ahead != 0.0 || right != 0.0 { format!("{:.1} cm with the one given, ", miss(ahead, right) * 100.0) } else { String::new() }, b.0 * 100.0, b.1, b.2);
            println!("    within 5% of that: {:+.2} to {:+.2} m ahead, {:+.2} to {:+.2} m to starboard{}", a.0, a.1, r.0, r.1, if a.1 - a.0 > 1.6 || r.1 - r.0 > 1.6 { ". Too loose to settle it" } else { "" });
        }
        if !tried { println!("  no crossings or multibeam to judge it by"); }
        else if ahead == 0.0 && right == 0.0 { println!("  once you settle on one, run this again with it. What follows is without any"); }
    }
    let lines: Vec<Trace> = n.iter().map(|i| trace(*i, &beds[*i].1, &tracks[*i])).collect();
    let met = bed::meetings(&lines);
    let s = bed::shifts(&met, lines.len());
    let cm = |g: Option<(f64, f64)>| g.map_or("no crossings".into(), |g| format!("{:.1} cm in the middle, {:.1} cm at the 90th percentile", g.0 * 100.0, g.1 * 100.0));
    let zeros = vec![0.0; lines.len()];
    println!("\nTIDE (--level)\n  bed where lines cross, {} meetings of lines in squares of {:.0} cm. {} are left out, as they still differ by over {:.0} cm with the tide taken out\n  apart by {}", met.len(), bed::SQUARE * 100.0, met.len() - bed::agreeing(&met, &s).len(), bed::STRAY * 100.0, cm(bed::gaps(&bed::agreeing(&met, &s), &zeros)));
    // Worked out from half the pairs of lines and judged on the other pairs, so this cannot flatter itself.
    let (fit, rest): (Vec<_>, Vec<_>) = met.iter().partition(|q| (q.0 * 31 + q.1 * 17) % 4 < 2);
    let (fit, by) = ({ let f: Vec<_> = fit; bed::shifts(&f, lines.len()) }, { let r: Vec<_> = rest; r });
    let rest = bed::agreeing(&by, &fit);
    println!("  each line shifted, worked out from half the pairs of lines and judged on the others: from {}\n    to {}", cm(bed::gaps(&rest, &zeros)), cm(bed::gaps(&rest, &fit)));
    let off = sea.as_ref().map(|m| { let mut d = against(m, &lines).0; let c = mid(&mut d.iter().cloned().filter(|v| v.is_finite()).collect::<Vec<_>>()); for v in &mut d { *v -= c; } d });
    let group = bed::groups(&bed::agreeing(&met, &s), lines.len());
    for w in apart(&group, &files) { println!("  {w}"); }
    println!("  how much deeper each line lies, cm{}. A smooth rise or fall through the day is the tide:", if off.is_some() { ", from crossings then from the multibeam" } else { "" });
    for i in 0..files.len().min(80) { println!("    {}  {:+.1}{}", files[i].name, s[i] * 100.0, off.as_ref().map_or(String::new(), |o| format!("  {:+.1}", o[i] * 100.0))); }

    // The height of the antenna should rise and fall with the tide. It is not used, only set beside the shifts.
    if files.len() > 3 {
        let h: Vec<f64> = tracks.iter().map(|t| mid(&mut t.iter().map(|q| q[2]).filter(|v| v.is_finite()).collect::<Vec<_>>())).collect();
        let p: Vec<(f64, f64)> = h.iter().zip(&s).zip(&files).filter(|((h, _), f)| h.is_finite() && rtk(f) > 0.9).map(|((h, s), _)| (*h, *s)).collect();
        if let Some((r, slope)) = line(&p) { println!("  the height of the GPS antenna goes with these shifts: correlation {r:.2}, {slope:.2} m for each metre{}", if r > 0.7 && (slope - 1.0).abs() < 0.3 { ". Two separate measurements of the tide agree" } else { "" }); }
    }

    println!("\nSWELL (--swell)");
    let mut bob: Vec<f64> = n.iter().map(|i| { let b = &beds[*i].1; let c = bed::calm(b, bed::pings_in(&files[*i], 3.0)); mid(&mut b.iter().zip(&c).map(|(a, b)| (a - b).abs() as f64 * files[*i].dz()).collect::<Vec<_>>()) * 148.26 }).collect();
    let worst = bob.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).map(|q| (files[q.0].name.clone(), *q.1)).unwrap();
    println!("  the bed bobs by {:.1} cm on the middle line, {:.1} cm on {}. Real humps count too", mid(&mut bob), worst.1, worst.0);
    for w in [0.0, 1.0, 2.0, 4.0] {
        let t: Vec<Trace> = n.iter().map(|i| if w > 0.0 { trace(*i, &bed::calm(&beds[*i].1, bed::pings_in(&files[*i], w)), &tracks[*i]) } else { lines[*i].clone() }).collect();
        let m = bed::meetings(&t);
        // Averages over the survey hide a line that this ruins, so name the one it moves most.
        let most = n.iter().map(|i| { let b = &beds[*i].1; let c = bed::calm(b, bed::pings_in(&files[*i], w)); (share(&mut b.iter().zip(&c).map(|(b, c)| (b - c).abs() as f64 * files[*i].dz()).collect::<Vec<_>>(), 0.99), *i) }).max_by(|a, b| a.0.total_cmp(&b.0)).unwrap();
        println!("  over {w} s: lines agree to {}{}{}", { let s = bed::shifts(&m, t.len()); cm(bed::gaps(&bed::agreeing(&m, &s), &s)) }, sea.as_ref().map_or(String::new(), |q| format!(", and match the multibeam to {:.1} cm", against(q, &t).1 * 100.0)), if w > 0.0 { format!(". It moves {} most, by {:.0} cm", files[most.1].name, most.0 * 100.0) } else { String::new() });
    }

    println!("\nNOISE (--water)");
    let (mut water, mut peak) = (vec![], vec![]);
    for i in &n { let (skip, b) = &beds[*i]; for (p, b) in e[*i].iter().zip(b).step_by(9) {
        let w = p.get(skip + (0.1 / files[*i].dz()) as usize..(*b as usize).saturating_sub((0.3 / files[*i].dz()) as usize)).unwrap_or(&[]);
        if w.len() > 8 { water.push(w.iter().sum::<f32>() as f64 / w.len() as f64); peak.push(p[*b as usize..].iter().cloned().fold(0.0, f32::max) as f64); }
    } }
    if water.is_empty() { println!("  no water above the bed to measure"); } else { let (w, p) = (mid(&mut water), mid(&mut peak)); println!("  the water is at {:.2}% of full scale, {:.0} dB under the strongest echo", w / 327.68, 20.0 * (p / w.max(1.0)).log10()); }

    let clip: Vec<usize> = n.iter().map(|i| files[*i].pings.iter().filter(|p| p.lf.iter().skip(beds[*i].0).any(|v| v.unsigned_abs() >= raw::CLIP as u16)).count()).collect();
    let cut = clip.iter().sum::<usize>();
    if cut > 0 { println!("  {cut} pings ({:.1}%) hit the top of the scale below the outgoing pulse. Echoes there were stronger than they read", 100.0 * cut as f64 / pings as f64); }

    println!("\nREPEATS (--multiples)");
    let mut from: Vec<f64> = n.iter().map(|i| { let f = &files[*i]; let b = &beds[*i].1; let h = b.len() / 2; deep(*i, 2.0 * b[h] as f64 - bed::transducer(f, &f.pings[h])) }).collect();
    let (first, last) = (mid(&mut from), mid(&mut ends.clone()));
    if first >= last { println!("  the bed would repeat from {first:.1} m, deeper than was recorded. Nothing to remove"); } else {
        let mut o = vec![];
        for i in &n { let (f, b) = (&files[*i], &beds[*i].1); let w = (1.7 / f.dz()) as usize; let mut m = vec![(0f64, 0u32); w];
            for ((p, b), q) in e[*i].iter().zip(b).zip(&f.pings) { let a = 2.0 * *b as f64 - bed::transducer(f, q) - 0.2 / f.dz(); for (k, m) in m.iter_mut().enumerate() { if let Some(v) = p.get((a + k as f64).max(0.0) as usize) { m.0 += *v as f64; m.1 += 1; } } }
            let v: Vec<f64> = m.iter().filter(|m| m.1 > 20).map(|m| m.0 / m.1 as f64).collect();
            if v.len() > 20 { o.push(v.iter().cloned().fold(0.0, f64::max) / share(&mut v.clone(), 0.25).max(1.0)); }
        }
        println!("  the bed would repeat from {first:.1} m down. Echoes there reach {:.1} times their surroundings. Over about 1.5, do not take layers that deep as real", mid(&mut o));
    }

    Ok(())
}

pub fn score(a: &[String]) -> Res<()> {
    let (mut flt, mut hf, mut level, mut ahead, mut right, mut input, mut i) = (Filters::default(), false, false, 0.0, 0.0, vec![], a.iter());
    while let Some(k) = i.next() {
        let mut val = || i.next().cloned().ok_or(format!("{k} needs a value"));
        if flt.take(k, &mut val)? { continue; }
        match k.as_str() { "--hf" => hf = true, "--level" => level = true, "--ahead" => ahead = val()?.parse()?, "--right" => right = val()?.parse()?, k if k.starts_with('-') => return Err(format!("unknown option {k}").into()), k => input.push(k.to_string()) }
    }
    let mut files = read_all(&find(&input)?);
    files.retain(|f| f.pings.len() > 50);
    // Transducers side by side on one pass go in the same half, as they are not independent.
    let pass = |f: &RawFile| { let n = f.name.rsplit_once('.').map_or(f.name.as_str(), |q| q.0); n.rsplit_once("_T").filter(|q| q.1.chars().all(|c| c.is_ascii_digit())).map_or(n, |q| q.0).to_string() };
    let mut names: Vec<String> = files.iter().map(pass).collect(); names.dedup();
    if names.len() < 4 { return Err("this needs at least four lines over the same ground".into()); }
    let tracks: Vec<Track> = files.iter().map(|f| seated(f, ahead, right)).collect();
    let low = if level { levels(&files, &tracks).0 } else { vec![0.0; files.len()] };
    let n: Vec<usize> = (0..files.len()).collect();
    const DZ: f64 = 0.02; const TOP: f64 = 0.2; const LAYERS: usize = 80;
    let plain = Filters { median: 3, ..Default::default() };
    // Below the bed only, in squares, by absolute depth, so that lines at different heights do not agree by chance.
    type Column = (Vec<f32>, u32, f64);
    let parts = each(&n, |i| {
        let (f, mut m) = (&files[*i], HashMap::<(i32, i32), Column>::new());
        let (e, bed) = (flt.apply(f, hf), bed::pick(f, &plain.apply(f, false)).1);
        let rows: Vec<Vec<f32>> = e.iter().map(|p| { let mut c = vec![0f32; p.len() + 1]; for (k, v) in p.iter().enumerate() { c[k + 1] = c[k] + v; } c }).collect();
        for ((c, q), b) in rows.iter().zip(&tracks[*i]).zip(&bed) {
            if !(q[0].is_finite() && q[1].is_finite()) { continue; }
            let d = (*b as f64 - f.zero) * f.dz() - low[*i];
            let s = m.entry(((q[0] / bed::SQUARE).round() as i32, (q[1] / bed::SQUARE).round() as i32)).or_insert_with(|| (vec![0.0; 1500], 0, 0.0));
            for (k, v) in s.0.iter_mut().enumerate() { let at = |d: f64| ((d + low[*i]) / f.dz() + f.zero).round().clamp(0.0, f.samples as f64) as usize; let (a, z) = (at(k as f64 * DZ), at((k + 1) as f64 * DZ)); if z > a { *v += (c[z] - c[a]) / (z - a) as f32; } }
            s.1 += 1; s.2 += d;
        }
        m
    });
    let mut half = [HashMap::<(i32, i32), Column>::new(), HashMap::new()];
    for (i, m) in parts.into_iter().enumerate() {
        let h = &mut half[names.iter().position(|q| *q == pass(&files[i])).unwrap() % 2];
        for (k, c) in m { match h.get_mut(&k) { Some(s) => { for (a, b) in s.0.iter_mut().zip(&c.0) { *a += b; } s.1 += c.1; s.2 += c.2; } None => { h.insert(k, c); } } }
    }
    let mut layer: BTreeMap<usize, Vec<(f32, f32)>> = BTreeMap::new();
    let mut squares = 0;
    for (k, a) in &half[0] { if let Some(b) = half[1].get(k) {
        squares += 1;
        let bed = (a.2 + b.2) / (a.1 + b.1) as f64;
        for q in 0..LAYERS { let z = ((bed + TOP) / DZ).round() as usize + q; if let (Some(x), Some(y)) = (a.0.get(z), b.0.get(z)) { layer.entry(q).or_default().push(((x / a.1 as f32).max(0.0).sqrt(), (y / b.1 as f32).max(0.0).sqrt())); } }
    } }
    if squares < 50 { return Err(format!("only {squares} squares were surveyed by both halves, too few to judge").into()); }
    // Within each depth below the bed, so that fading with depth does not count as agreement.
    let (mut xx, mut yy, mut xy, mut both, mut top, mut shown, mut count) = (0.0, 0.0, 0.0, 0usize, 0usize, 0usize, 0usize);
    for v in layer.values() {
        let m = v.len() as f64; let (mx, my) = (v.iter().map(|q| q.0 as f64).sum::<f64>() / m, v.iter().map(|q| q.1 as f64).sum::<f64>() / m);
        for q in v { let (a, b) = (q.0 as f64 - mx, q.1 as f64 - my); xx += a * a; yy += b * b; xy += a * b; shown += (q.0 > 0.0) as usize; count += 1; }
        let cut = |g: &dyn Fn(&(f32, f32)) -> f32| { let mut s: Vec<f32> = v.iter().map(g).collect(); s.sort_unstable_by(f32::total_cmp); s[s.len() * 9 / 10].max(f32::MIN_POSITIVE) };
        let (a, b) = (cut(&|q| q.0), cut(&|q| q.1));
        both += v.iter().filter(|q| q.0 >= a && q.1 >= b).count(); top += v.iter().filter(|q| q.0 >= a).count();
    }
    println!("filters: {}{}", flt.describe(), if level { ", lines matched in depth" } else { "" });
    println!("{squares} squares seen by both halves, {:.1} to {:.1} m below the bed", TOP, TOP + LAYERS as f64 * DZ);
    println!("agreement {:.3} (0 is chance, 1 is perfect). Changes under 0.02 mean little", xy / (xx * yy).sqrt());
    println!("of the strongest tenth in one half, {:.0}% is also in the strongest tenth of the other (10% is chance)", 100.0 * both as f64 / top.max(1) as f64);
    println!("{:.0}% of the ground below the bed still has an echo", 100.0 * shown as f64 / count.max(1) as f64);
    Ok(())
}
