mod grid;
mod section;
use sbp_raw::{filter, raw};
use std::{fs, io::Write, path::{Path, PathBuf}, thread};

const HELP: &str = "sbp-raw: Innomar .raw sub-bottom files to tables, points and volumes

  sbp-raw info  <files or folders>                  one line per file
  sbp-raw ascii <file> <out.txt> [filters]          every ping as X Y Z M (metres, depth negative)
  sbp-raw section <file> <out.png> [filters]        picture of one line, to judge filters by eye
  sbp-raw grid  <files or folders> -o <name> [options]
        --cell 0.1      horizontal voxel size, m
        --dz 0.02       vertical voxel size, m
        --reach 0.6     fill gaps between lines up to this far, m
        --from 0.5      ignore everything shallower than this, m
        --to 6          deepest level kept, m
        --box E0,N0,E1,N1   limit the area
        --hf            use the high-frequency channel
     writes <name>.sbpv (web app) and <name>.ply (Blender)";

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let r = match a.first().map(String::as_str) {
        Some("info") => info(&a[1..]),
        Some("ascii") if a.len() >= 3 => ascii(Path::new(&a[1]), Path::new(&a[2]), &a[3..]),
        Some("section") if a.len() >= 3 => section::run(Path::new(&a[1]), Path::new(&a[2]), &a[3..]),
        Some("grid") => grid::run(&a[1..]),
        _ => { println!("{HELP}\n\n{}", filter::HELP); Ok(()) }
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
                if q.extension().map_or(false, |x| x.eq_ignore_ascii_case("raw")) { v.push(q); }
            }
        } else { v.push(p); }
    }
    v.sort();
    if v.is_empty() { return Err("no .raw files found".into()); }
    Ok(v)
}

/// Read many files at once. Unreadable files are reported and skipped.
pub fn read_all(paths: &[PathBuf]) -> Vec<raw::RawFile> {
    let n = thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let mut out: Vec<raw::RawFile> = thread::scope(|s| {
        let hs: Vec<_> = (0..n).map(|k| s.spawn(move || paths.iter().skip(k).step_by(n).filter_map(|p| match raw::read(p) {
            Ok(f) => { if f.trailing_bytes > 0 { eprintln!("warning: {} ends part-way through a ping", f.name); } Some(f) }
            Err(e) => { eprintln!("skipped: {e}"); None }
        }).collect::<Vec<_>>())).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn info(args: &[String]) -> Res<()> {
    println!("file,date,start,pings,seconds,ping_hz,length_m,ping_spacing_m,samples,dz_mm,sample_rate_hz,sound_speed,lf_hz,hf_hz,rtk_fixed_pct,clipped_pct,e_min,e_max,n_min,n_max");
    for f in read_all(&find(args)?) {
        let (p, t) = (&f.pings, raw::track(&f));
        if p.is_empty() { continue; }
        let secs = p.last().unwrap().clock_ms.wrapping_sub(p[0].clock_ms) as f64 / 1000.0;
        let len: f64 = t.windows(2).map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1])).filter(|d| d.is_finite()).sum();
        let mm = |q: usize| t.iter().fold((f64::MAX, f64::MIN), |m, v| (m.0.min(v[q]), m.1.max(v[q])));
        let clip = p.iter().flat_map(|p| &p.lf).filter(|v| v.unsigned_abs() >= raw::CLIP as u16).count() as f64;
        let n = p.len() as f64;
        println!("{},{},{},{},{:.1},{:.1},{:.1},{:.3},{},{:.3},{},{},{},{},{:.0},{:.2},{:.2},{:.2},{:.2},{:.2}", f.name, p[0].date, p[0].time, p.len(), secs,
            (n - 1.0) / secs, len, len / (n - 1.0).max(1.0), f.samples, f.dz() * 1000.0, f.sample_rate, f.sound_speed, f.lf_hz, f.hf_hz,
            100.0 * p.iter().filter(|p| p.fix == 4).count() as f64 / n, 100.0 * clip / (n * f.samples as f64), mm(0).0, mm(0).1, mm(1).0, mm(1).1);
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
    let (t, dz) = (raw::track(&f), f.dz());
    let mut w = std::io::BufWriter::new(fs::File::create(out)?);
    writeln!(w, "X Y Z M")?;
    for (e, q) in flt.apply(&f, hf).iter().zip(&t) {
        for (i, v) in e.iter().enumerate() {
            writeln!(w, "{:.2} {:.2} {:.3} {:.0}", q[0], q[1], -(raw::depth(i, dz)), v)?;
        }
    }
    Ok(())
}
