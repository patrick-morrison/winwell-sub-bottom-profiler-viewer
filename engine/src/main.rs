/// Prints a line. When the reader has gone, as with `| head`, this stops without a fuss.
macro_rules! println { ($($t:tt)*) => {{ use std::io::Write as _; if writeln!(std::io::stdout(), $($t)*).is_err() { std::process::exit(0) } }} }
mod check;
mod grid;
mod section;
use sbp_raw::{filter, pack, raw};
use std::{fs, io::Write, path::{Path, PathBuf}, thread};

const HELP: &str = "sbp-raw: Innomar .raw sub-bottom files to tables, points and volumes

  sbp-raw info  <files or folders>                  one line per file
  sbp-raw ascii <file> <out.txt> [filters]          every ping as X Y Z M (metres, depth negative)
  sbp-raw section <file> <out.png> [filters] [--from m --to m]
                                                    picture of one line, to judge filters by eye
  sbp-raw grid  <files or folders> -o <name> [options]
        --cell 0.1      horizontal voxel size, m
        --dz 0.02       vertical voxel size, m
        --reach 0.6     fill gaps between lines up to this far, m
        --from, --to    depths kept, m. Left out, from 1 m above the bed to 3 m below it
        --box E0,N0,E1,N1   limit the area
        --hf            use the high-frequency channel
        --level         move each line so the bed agrees where lines cross, which takes out the tide
        --ahead 0.5 --right -1   where the transducer is from the GPS antenna, m
     writes <name>.sbpv (web app) and <name>.ply (Blender)

  sbp-raw pack   <files or folders> -o <folder> [--both]   lossless, smaller .sbpk files
                                                    low channel only unless --both is given
  sbp-raw unpack <files or folders> -o <folder>     back to .raw";

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let r = match a.first().map(String::as_str) {
        Some("info") => info(&a[1..]),
        Some("ascii") if a.len() >= 3 => ascii(Path::new(&a[1]), Path::new(&a[2]), &a[3..]),
        Some("section") if a.len() >= 3 => section::run(Path::new(&a[1]), Path::new(&a[2]), &a[3..]),
        Some("grid") => grid::run(&a[1..]),
        Some("check") => check::check(&a[1..]),
        Some("score") => check::score(&a[1..]),
        Some(c @ ("pack" | "unpack")) => packing(c == "pack", &a[1..]),
        _ => { println!("{HELP}\n\n{}\n\n{}", check::HELP, filter::HELP); Ok(()) }
    };
    if let Err(e) = r { eprintln!("error: {e}"); std::process::exit(1); }
}

type Res<T> = Result<T, Box<dyn std::error::Error>>;

pub fn find(args: &[String]) -> Res<Vec<PathBuf>> {
    let mut v = vec![];
    for a in args {
        let p = PathBuf::from(a);
        if p.is_dir() {
            for e in fs::read_dir(&p)? {
                let q = e?.path();
                if q.extension().map_or(false, |x| x.eq_ignore_ascii_case("raw") || x.eq_ignore_ascii_case("sbpk")) { v.push(q); }
            }
        } else { v.push(p); }
    }
    v.sort();
    if v.is_empty() { return Err("no .raw files found".into()); }
    Ok(v)
}

/// Read many files at once. Unreadable files are reported and skipped, and so are packed copies of files that are there too.
pub fn read_all(paths: &[PathBuf]) -> Vec<raw::RawFile> {
    let ends = |p: &Path, x: &str| p.extension().map_or(false, |e| e.eq_ignore_ascii_case(x));
    let raws: std::collections::HashSet<PathBuf> = paths.iter().filter(|p| ends(p, "raw")).map(|p| p.with_extension("")).collect();
    let paths: Vec<&PathBuf> = paths.iter().filter(|p| { let copy = ends(p, "sbpk") && raws.contains(&p.with_extension("")); if copy { eprintln!("skipped: {} is a packed copy of the .raw beside it", p.display()); } !copy }).collect();
    let paths = &paths;
    let n = thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let mut out: Vec<raw::RawFile> = thread::scope(|s| {
        let hs: Vec<_> = (0..n).map(|k| s.spawn(move || paths.iter().skip(k).step_by(n).filter_map(|p| match raw::read(p) {
            Ok(f) => { let lost = raw::lost(&f); if lost == f.pings.len() { eprintln!("warning: {} has no GPS positions", f.name); } else if lost > 0 { eprintln!("warning: {} has {lost} pings with no GPS position. They are placed in a straight line between the ones that have", f.name); } if f.trailing_bytes > 0 { eprintln!("warning: {} ends part-way through a ping", f.name); } Some(f) }
            Err(e) => { eprintln!("skipped: {e}"); None }
        }).collect::<Vec<_>>())).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Opens a file to write a table or a picture to. It is never one of the survey's own.
pub fn create(out: &Path) -> Res<fs::File> {
    if out.extension().map_or(false, |x| x.eq_ignore_ascii_case("raw") || x.eq_ignore_ascii_case("sbpk")) { return Err(format!("{} is a survey file, so nothing was written. This takes one file, then the name to write", out.display()).into()); }
    Ok(fs::File::create(out)?)
}

fn packing(to: bool, args: &[String]) -> Res<()> {
    let (mut names, mut dir, mut both, mut it) = (vec![], None, false, args.iter());
    while let Some(a) = it.next() { match a.as_str() { "-o" => dir = it.next().map(PathBuf::from), "--both" => both = true, _ => names.push(a.clone()) } }
    let dir = dir.ok_or("say where to write with -o <folder>")?;
    fs::create_dir_all(&dir)?;
    let mut files = find(&names)?;
    files.retain(|p| p.extension().map_or(false, |x| x.eq_ignore_ascii_case(if to { "raw" } else { "sbpk" })));
    let n = thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let one = |p: &PathBuf| -> Result<(usize, usize), String> {
        let e = |m: &dyn std::fmt::Display| format!("{}: {m}", p.display());
        let b = fs::read(p).map_err(|x| e(&x))?;
        let o = if to { pack::pack(&b, both) } else { pack::unpack(&b) }.map_err(|x| e(&x))?;
        if to {
            // Never write a file that does not come back the same.
            let (a, q) = (raw::parse_as_stored("", &b).map_err(|x| e(&x))?, raw::parse_as_stored("", &o).map_err(|x| e(&x))?);
            if a.pings.len() != q.pings.len() || a.pings.iter().zip(&q.pings).any(|(a, q)| a.lf != q.lf || (both && a.hf != q.hf)) { return Err(e(&"did not come back the same")); }
        }
        let to = dir.join(p.file_name().unwrap()).with_extension(if to { "sbpk" } else { "raw" });
        fs::File::create_new(&to).and_then(|mut w| w.write_all(&o)).map_err(|x| if x.kind() == std::io::ErrorKind::AlreadyExists { format!("{} is already there, so it was left as it is", to.display()) } else { e(&x) })?;
        Ok((b.len(), o.len()))
    };
    let done: Vec<_> = thread::scope(|s| {
        let hs: Vec<_> = (0..n).map(|k| { let (files, one) = (&files, &one); s.spawn(move || files.iter().skip(k).step_by(n).map(one).collect::<Vec<_>>()) }).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    let (mut a, mut b, mut bad) = (0, 0, 0);
    for d in done { match d { Ok((x, y)) => { a += x; b += y; } Err(e) => { bad += 1; eprintln!("failed: {e}"); } } }
    println!("{} files, {:.1} MB to {:.1} MB", files.len() - bad, a as f64 / 1e6, b as f64 / 1e6);
    if to && !both && files.len() > bad { println!("Only the low channel was kept. Add --both to keep the high one"); }
    if bad > 0 { Err(format!("{bad} files failed").into()) } else { Ok(()) }
}

fn info(args: &[String]) -> Res<()> {
    println!("file,date,start,pings,seconds,ping_hz,length_m,ping_spacing_m,samples,dz_mm,sample_rate_hz,sound_speed,lf_hz,hf_hz,rtk_fixed_pct,clipped_pct,e_min,e_max,n_min,n_max");
    for f in read_all(&find(args)?) {
        let (p, t) = (&f.pings, raw::track(&f));
        if p.is_empty() { continue; }
        let secs = f.seconds();
        let len: f64 = t.windows(2).map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1])).filter(|d| d.is_finite()).fold(0.0, |a, d| a + d);
        let mm = |q: usize| t.iter().fold((f64::MAX, f64::MIN), |m, v| (m.0.min(v[q]), m.1.max(v[q])));
        let clip = p.iter().flat_map(|p| &p.lf).filter(|v| v.unsigned_abs() >= raw::CLIP as u16).count() as f64;
        let n = p.len() as f64;
        let edge = |v: f64| if v.abs() < f64::MAX { format!("{v:.2}") } else { String::new() };
        println!("{},{},{},{},{:.1},{:.1},{:.1},{:.3},{},{:.3},{},{},{},{},{:.0},{:.2},{},{},{},{}", f.name, p[0].date, p[0].time, p.len(), secs,
            (n - 1.0) / secs, len, len / (n - 1.0).max(1.0), f.samples, f.dz() * 1000.0, f.sample_rate, f.sound_speed, f.lf_hz, f.hf_hz,
            100.0 * p.iter().filter(|p| p.fix == 4).count() as f64 / n, 100.0 * clip / (n * f.samples as f64), edge(mm(0).0), edge(mm(0).1), edge(mm(1).0), edge(mm(1).1));
    }
    Ok(())
}

/// Filter options and --hf, for the commands that take nothing else.
pub fn filters(a: &[String]) -> Res<(filter::Filters, bool)> {
    let (mut f, mut hf, mut i) = (filter::Filters::default(), false, a.iter());
    while let Some(k) = i.next() {
        if k == "--hf" { hf = true; continue; }
        if !f.take(k, || i.next().cloned().ok_or(format!("{k} needs a value")))? { return Err(format!("unknown option {k}").into()); }
    }
    Ok((f, hf))
}

fn ascii(input: &Path, out: &Path, opts: &[String]) -> Res<()> {
    let (flt, hf) = filters(opts)?;
    let f = raw::read(input)?;
    if raw::lost(&f) == f.pings.len() { return Err(format!("{} has no GPS positions, so its pings can't be placed", f.name).into()); }
    let (t, dz) = (raw::track(&f), f.dz());
    let mut w = std::io::BufWriter::new(create(out)?);
    writeln!(w, "X Y Z M")?;
    for (e, q) in flt.apply(&f, hf).iter().zip(&t) {
        for (i, v) in e.iter().enumerate() {
            writeln!(w, "{:.2} {:.2} {:.3} {:.0}", q[0], q[1], -((i as f64 - f.zero) * dz), v)?;
        }
    }
    Ok(())
}
