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
