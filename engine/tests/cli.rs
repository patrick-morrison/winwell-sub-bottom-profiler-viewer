//! Runs the command line tool itself, on one line of the public example.
use std::{fs, path::{Path, PathBuf}, process::{Command, Output}};

fn run(dir: &Path, a: &[&str]) -> Output { Command::new(env!("CARGO_BIN_EXE_sbp-raw")).current_dir(dir).args(a).output().unwrap() }
/// A folder of its own with the smallest example line in it, as `one.raw` and `two.raw`.
fn survey(name: &str) -> PathBuf {
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}-{}", std::process::id()));
    fs::create_dir_all(&d).unwrap();
    let line = fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/applecross")).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|x| x == "sbpk")).min_by_key(|p| p.metadata().unwrap().len()).unwrap();
    let raw = sbp_raw::pack::unpack(&fs::read(line).unwrap()).unwrap();
    for n in ["one.raw", "two.raw"] { fs::write(d.join(n), &raw).unwrap(); }
    d
}

#[test]
fn nothing_writes_over_a_survey_file() {
    let d = survey("keep");
    let was = fs::read(d.join("two.raw")).unwrap();
    for a in [&["ascii", "one.raw", "two.raw"][..], &["section", "one.raw", "two.raw"]] { assert!(!run(&d, a).status.success(), "{a:?}"); }
    assert!(run(&d, &["pack", ".", "-o", "."]).status.success());
    // Packed without the high channel, so unpacking here would lose it.
    for a in [&["unpack", ".", "-o", "."][..], &["pack", ".", "-o", "."]] { assert!(!run(&d, a).status.success(), "{a:?}"); }
    assert!(fs::read(d.join("two.raw")).unwrap() == was);
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn a_line_given_twice_counts_once_and_a_bad_file_is_an_error() {
    let d = survey("again");
    fs::create_dir_all(d.join("again")).unwrap();
    fs::copy(d.join("one.raw"), d.join("again/one.raw")).unwrap();
    let (one, two) = (run(&d, &["info", "one.raw"]), run(&d, &["info", "one.raw", "again"]));
    assert!(one.status.success() && one.stdout == two.stdout && String::from_utf8_lossy(&two.stderr).contains("given twice"));
    let bad = run(&d, &["info", "one.raw", "missing.raw"]);
    assert!(!bad.status.success() && bad.stdout == one.stdout);
    let hz = run(&d, &["section", "one.raw", "x.png", "--band", "5000-15000"]);
    assert!(!hz.status.success() && String::from_utf8_lossy(&hz.stderr).contains("kHz") && !d.join("x.png").exists());
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn packed_copies_are_not_counted_twice() {
    let d = survey("twice");
    assert!(run(&d, &["pack", ".", "-o", "."]).status.success());
    assert_eq!(String::from_utf8(run(&d, &["info", "."]).stdout).unwrap().lines().count(), 3);
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn a_volume_only_says_lines_were_matched_when_they_were() {
    let d = survey("match");
    let said = |a: &[&str]| String::from_utf8(run(&d, a).stdout).unwrap().contains("lines matched in depth");
    assert!(!said(&["grid", "one.raw", "-o", "alone", "--level"]));
    assert!(said(&["grid", "one.raw", "two.raw", "-o", "both", "--level"]));
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn what_is_written_says_where_it_came_from() {
    let d = survey("about");
    let has = |f: &str, all: &[&str]| { let b = fs::read(d.join(f)).unwrap(); let t = String::from_utf8_lossy(&b[..b.len().min(4000)]).into_owned(); for k in all { assert!(t.contains(k), "{f}: {k} | {t}"); } };
    assert!(run(&d, &["ascii", "one.raw", "line.txt", "--ahead", "1.2", "--median", "3"]).status.success());
    has("line_about.txt", &["1522 m/s", "UTM zone 50 S. They are for the transducer", "1.2 m ahead", "median", "From one, recorded 01.06.2025", "datum", "sbp-raw 0."]);
    assert!(run(&d, &["grid", "one.raw", "-o", "g", "--right", "2.5"]).status.success());
    for f in ["g.ply", "g.sbpv"] { has(f, &["1522 m/s", "2.5 m to starboard", "1 file from one to one", "sbp-raw 0."]); }
    has("g.ply", &["comment x and y are metres east and north of 39", "Only boxes over 0.35"]);
    assert!(run(&d, &["section", "one.raw", "s.png"]).status.success());
    has("s.png", &["one, low channel", "1522 m/s"]);
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn a_channel_left_out_is_not_drawn_as_if_it_were_there() {
    let d = survey("high");
    // The example was packed with the low channel only.
    for a in [&["ascii", "one.raw", "a.txt", "--hf"][..], &["section", "one.raw", "a.png", "--hf"], &["grid", "one.raw", "-o", "a", "--hf"]] {
        let o = run(&d, a); assert!(!o.status.success() && String::from_utf8_lossy(&o.stderr).contains("high channel is empty"), "{a:?}");
    }
    assert!(run(&d, &["pack", ".", "-o", "p"]).status.success());
    assert!(String::from_utf8_lossy(&run(&d, &["unpack", "p", "-o", "u"]).stdout).contains("2 were packed without the high channel"));
    fs::remove_dir_all(d).unwrap();
}
