//! The `grid` command: many files at once, straight to a volume.
use crate::find;
use sbp_raw::{filter::Filters, volume::{Builder, Spec, NO_BED, PICK}};
use std::{fs, io::Write, sync::mpsc, thread};

pub fn run(a: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let mut s = Spec { cell: 0.1, dz: 0.02, reach: 0.6, from: f64::NAN, to: f64::NAN, area: [0.0; 4], pick: PICK };
    let (mut flt, mut hf, mut out, mut bx, mut input, mut level, mut ahead, mut right) = (Filters::default(), false, String::new(), false, vec![], false, 0.0, 0.0);
    let mut i = a.iter();
    while let Some(k) = i.next() {
        let mut val = || i.next().cloned().ok_or(format!("{k} needs a value"));
        if flt.take(k, &mut val)? { continue; }
        match k.as_str() {
            "--cell" => s.cell = val()?.parse()?, "--dz" => s.dz = val()?.parse()?, "--reach" => s.reach = val()?.parse()?,
            "--from" => s.from = val()?.parse()?, "--to" => s.to = val()?.parse()?, "-o" => out = val()?, "--hf" => hf = true,
            "--level" => level = true, "--ahead" => ahead = val()?.parse()?, "--right" => right = val()?.parse()?,
            "--box" => { let v: Vec<f64> = val()?.split(',').map(str::parse).collect::<Result<_, _>>()?; s.area = v.try_into().map_err(|_| "--box needs four numbers")?; bx = true; }
            k if k.starts_with('-') => return Err(format!("unknown option {k}").into()),
            k => input.push(k.to_string()),
        }
    }
    if out.is_empty() { return Err("give an output name with -o".into()); }
    let files = crate::read_all(&find(&input)?);
    if hf && !files.is_empty() && files.iter().all(sbp_raw::raw::no_high) { return Err(crate::NO_HIGH.into()); }
    crate::suit(&flt, &files, hf)?;
    let tracks: Vec<_> = files.iter().map(|f| crate::check::seated(f, ahead, right)).collect();
    if tracks.iter().flatten().all(|q| !q[0].is_finite()) { return Err("none of these files have GPS positions, so they can't be gridded".into()); }
    let (low, group) = if level { crate::check::levels(&files, &tracks) } else { (vec![0.0; files.len()], vec![]) };
    if level { for w in crate::check::apart(&group, &files) { eprintln!("{}{w}", if w.starts_with("no") { "warning: " } else { "note: " }); } }
    if !bx {
        s.area = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
        for q in tracks.iter().flatten().filter(|q| q[0].is_finite() && q[1].is_finite()) { s.area = [s.area[0].min(q[0]), s.area[1].min(q[1]), s.area[2].max(q[0]), s.area[3].max(q[1])]; }
    }
    // The depths to keep come from the bed, unless they are given.
    let plain = Filters { swell: flt.swell, ..Default::default() };
    let n: Vec<usize> = (0..files.len()).collect();
    let beds = crate::check::each(&n, |i| plain.bed(&files[*i], hf, s.pick));
    let mut deep: Vec<f64> = n.iter().flat_map(|i| { let (f, low) = (&files[*i], low[*i]); beds[*i].iter().map(move |b| (*b as f64 - f.zero) * f.dz() - low) }).collect();
    deep.sort_unstable_by(f64::total_cmp);
    let at = |p: f64| deep.get(((deep.len().max(1) - 1) as f64 * p) as usize).copied().unwrap_or(0.0);
    if s.from.is_nan() { s.from = (at(0.01) - 1.0).max(0.0); }
    if s.to.is_nan() { s.to = at(0.99) + 3.0; }
    s.from = (s.from * 10.0).floor() / 10.0; s.to = (s.to * 10.0).ceil() / 10.0;
    eprintln!("bed at {:.2} to {:.2} m, keeping {} to {} m", at(0.01), at(0.99), s.from, s.to);
    let out_of = deep.iter().filter(|d| **d < s.from || **d >= s.to).count();
    if out_of * 20 > deep.len() { eprintln!("warning: {:.0}% of the bed lies outside {} to {} m. There is no depth below the bed there", 100.0 * out_of as f64 / deep.len() as f64, s.from, s.to); }
    let mut b = Builder::new(s)?;
    let jobs: Vec<usize> = (0..files.len()).filter(|i| b.touches(&tracks[*i])).collect();
    let n = thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    thread::scope(|sc| {
        let (tx, rx) = mpsc::sync_channel(2);
        for w in 0..n {
            let (tx, jobs, files, flt) = (tx.clone(), &jobs, &files, &flt);
            sc.spawn(move || for i in jobs.iter().skip(w).step_by(n) { if tx.send((*i, flt.apply(&files[*i], hf))).is_err() { break; } });
        }
        drop(tx);
        for (i, e) in rx { b.add_line(i as u32, &files[i], &tracks[i], &e, &beds[i], low[i]); }
    });
    // How the lines were placed and what made this, as the page says in its own volumes.
    let mut sound: Vec<String> = files.iter().map(|f| f.sound_speed.to_string()).collect(); sound.sort(); sound.dedup();
    let corrected = files.iter().any(|f| f.corrected);
    let placed = format!(", {} m/s{}, depths below the {}, {}, datum not given in the files, {} file{} from {} to {}, made with sbp-raw {}", sound.join(" and "),
        if !corrected && (ahead != 0.0 || right != 0.0) { format!(", transducer {ahead} m ahead of and {right} m to starboard of the GPS antenna") } else { String::new() },
        if corrected { "height datum" } else { "transducer" }, { let mut z: Vec<String> = files.iter().map(sbp_raw::raw::zone).collect(); z.sort(); z.dedup(); if z.len() == 1 && !z[0].is_empty() { format!("UTM zone {}", z[0]) } else { "UTM zone not known".into() } }, files.len(), if files.len() == 1 { "" } else { "s" }, files[0].name, files[files.len() - 1].name, env!("CARGO_PKG_VERSION"));
    let v = b.finish(&format!("{} channel; filters: {}{}{placed}", if hf { "high" } else { "low" }, flt.describe(), if group.iter().any(|g| *g > 0) { ", lines matched in depth" } else { "" }))?;
    if let Some(d) = std::path::Path::new(&out).parent() { fs::create_dir_all(d)?; }
    fs::write(format!("{out}.sbpv"), v.save())?;

    // Points for Blender: metres from the south-west corner, with strength and depth below the bed. The weaker boxes are left out.
    let mut pts = vec![];
    for (i, q) in v.vox.iter().enumerate().filter(|(_, q)| **q > 90) {
        let (z, c) = (i % v.nz, v.cols[i / v.nz] as usize);
        if v.bed[c] == NO_BED { continue; }
        pts.push([(c % v.nx) as f64 * v.spec.cell, (c / v.nx) as f64 * v.spec.cell, -(v.spec.from + (z as f64 + 0.5) * v.spec.dz), (*q - 1) as f64 / 254.0, (z as f64 - v.bed[c] as f64) * v.spec.dz]);
    }
    let mut w = std::io::BufWriter::new(fs::File::create(format!("{out}.ply"))?);
    write!(w, "ply\nformat binary_little_endian 1.0\ncomment x and y are metres east and north of {:.2} E {:.2} N, on the grid the survey files use\ncomment z is minus the depth in metres, and below_bed is metres below the bed\ncomment intensity is strength on a log scale, 0 to 1. Only boxes over 0.35 are here\ncomment {}\nelement vertex {}\nproperty float x\nproperty float y\nproperty float z\nproperty float intensity\nproperty float below_bed\nend_header\n", v.spec.area[0], v.spec.area[1], v.info, pts.len())?;
    for v in pts.iter().flatten() { w.write_all(&(*v as f32).to_le_bytes())?; }
    println!("{}", v.info);
    Ok(())
}
