//! Survey files on disk. The page gets a name, a size and an address for each, and reads them when it needs them.
use crate::projects::Desk;
use serde::Serialize;
use std::{collections::HashMap, fs, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}};
use tauri::{http, ipc::{InvokeBody, Request}, AppHandle, DragDropEvent, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

/// Every kind of file the viewer opens. Nothing else can be read.
const KINDS: [&str; 11] = ["raw", "sbpk", "txt", "xyz", "pts", "asc", "csv", "sbpv", "json", "geojson", "png"];

#[derive(Serialize, Clone)]
pub struct Local { pub id: usize, pub name: String, pub size: u64 }

/// A path for tests, which only test builds look at.
pub fn testing(k: &str) -> Option<PathBuf> { if cfg!(debug_assertions) { std::env::var_os(k).map(PathBuf::from) } else { None } }
/// What a test chose in place of a dialog, used once each, in order. An empty one stands for Cancel.
pub fn stand_in() -> Option<Option<PathBuf>> {
    let list = testing("SBP_PICK")?;
    let t = fs::read_to_string(&list).ok()?;
    let (one, rest) = t.split_once('\n')?;
    fs::write(&list, rest).ok()?;
    Some((!one.is_empty()).then(|| one.into()))
}

fn ext(p: &Path) -> String { p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default() }
pub fn is_project(p: &Path) -> bool { ext(p) == "sbproj" && p.is_file() }
pub fn called(p: &Path) -> String { p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() }
fn stem(n: &str) -> &str { n.rsplit_once('.').map_or(n, |q| q.0) }

/// Files in a folder and the folders in it, up to a sensible number.
fn walk(p: &Path, deep: usize, left: &mut usize, take: &mut dyn FnMut(PathBuf)) {
    let Ok(dir) = fs::read_dir(p) else { return };
    let mut all: Vec<_> = dir.flatten().filter(|e| !e.file_name().to_string_lossy().starts_with('.')).collect();
    all.sort_by_key(|e| e.file_name());
    let mut below = vec![];
    for e in all {
        if *left == 0 { return; }
        *left -= 1;
        match e.file_type() { Ok(t) if t.is_dir() => below.push(e.path()), Ok(t) if t.is_file() => take(e.path()), _ => {} }
    }
    if deep > 0 { for b in below { walk(&b, deep - 1, left, take); } }
}

impl Desk {
    /// Lets the page read a file, and gives it a number.
    pub fn share(&self, p: PathBuf) -> Option<Local> {
        let m = fs::metadata(&p).ok()?;
        if !m.is_file() || !KINDS.contains(&ext(&p).as_str()) { return None; }
        let mut all = self.shared.lock().unwrap();
        let id = all.iter().position(|q| *q == p).unwrap_or_else(|| { all.push(p.clone()); all.len() - 1 });
        Some(Local { id, name: called(&p), size: m.len() })
    }
}

/// Finds survey files by name: first where they were last time, then beside the project and in the folders there.
pub fn find(names: &[String], known: &[PathBuf], folder: &Path) -> Vec<PathBuf> {
    let mut got: HashMap<usize, PathBuf> = HashMap::new();
    // Older workspaces only have the line names, so those match a raw file of any kind.
    let same = |want: &str, p: &Path| { let n = called(p); n == want || (["raw", "sbpk"].contains(&ext(p).as_str()) && stem(&n) == want) };
    for (i, n) in names.iter().enumerate() { if let Some(p) = known.iter().find(|p| same(n, p) && p.is_file()) { got.insert(i, p.clone()); } }
    if got.len() < names.len() {
        walk(folder, 4, &mut 20000, &mut |p| if let Some(i) = names.iter().position(|n| same(n, &p)) { got.entry(i).or_insert(p); });
    }
    let mut out: Vec<_> = got.into_iter().collect();
    out.sort_by_key(|q| q.0);
    out.into_iter().map(|q| q.1).collect()
}

/// Asks for survey files.
#[tauri::command]
pub async fn pick(app: AppHandle, tab: WebviewWindow, desk: State<'_, Desk>, sea: bool) -> Result<Vec<Local>, String> {
    let got: Vec<PathBuf> = if let Some(p) = stand_in() {
        // A test may choose a folder, which stands for everything in it.
        match p { Some(p) if p.is_dir() => { let mut v = vec![]; walk(&p, 0, &mut 5000, &mut |q| v.push(q)); v } Some(p) => vec![p], None => vec![] }
    } else {
        let d = app.dialog().file().set_parent(&tab);
        if sea { d.add_filter("Multibeam", &["txt", "xyz", "asc", "csv", "pts"]).blocking_pick_file().into_iter().filter_map(|f| f.into_path().ok()).collect() }
        else { d.add_filter("Survey files", &KINDS).blocking_pick_files().unwrap_or_default().into_iter().filter_map(|f| f.into_path().ok()).collect() }
    };
    Ok(got.into_iter().filter_map(|p| desk.share(p)).collect())
}

/// Files and folders dropped on the window.
pub fn dropped(app: &AppHandle, tab: &str, d: &DragDropEvent) {
    match d {
        DragDropEvent::Enter { .. } => { let _ = app.emit_to(tab, "drag", true); }
        DragDropEvent::Leave => { let _ = app.emit_to(tab, "drag", false); }
        DragDropEvent::Drop { paths, .. } => {
            let _ = app.emit_to(tab, "drag", false);
            let (app, tab, paths) = (app.clone(), tab.to_string(), paths.clone());
            std::thread::spawn(move || {
                let desk = app.state::<Desk>();
                if let Some(p) = paths.iter().find(|p| is_project(p)) { desk.offer(&tab, p.clone()); let _ = app.emit_to(&tab, "open-project", ()); return; }
                let mut all = vec![];
                for p in paths { if p.is_dir() { walk(&p, 8, &mut 20000, &mut |q| all.push(q)); } else { all.push(p); } }
                let _ = app.emit_to(&tab, "dropped", all.into_iter().filter_map(|p| desk.share(p)).collect::<Vec<_>>());
            });
        }
        _ => {}
    }
}

/// Saves a picture, table or volume wherever they choose.
#[tauri::command]
pub async fn export(app: AppHandle, tab: WebviewWindow, request: Request<'_>) -> Result<Option<String>, String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Nothing to save".into()) };
    let name = request.headers().get("name").and_then(|v| v.to_str().ok()).unwrap_or("export").to_string();
    let to = match stand_in() { Some(p) => p, None => {
        let d = app.dialog().file().set_parent(&tab).set_file_name(&name);
        let d = match name.rsplit_once('.') { Some((_, e)) => d.add_filter(e.to_uppercase(), &[e]), None => d };
        d.blocking_save_file().and_then(|f| f.into_path().ok())
    } };
    let Some(to) = to else { return Ok(None) };
    fs::write(&to, bytes).map_err(|e| format!("Could not save {}: {e}", called(&to)))?;
    Ok(Some(called(&to)))
}

/// Answers survey://localhost/3, or a part of it with ?from=0&to=4000.
pub fn serve(desk: &Desk, uri: &http::Uri) -> http::Response<Vec<u8>> {
    let read = || -> std::io::Result<Vec<u8>> {
        let gone = || std::io::Error::from(std::io::ErrorKind::NotFound);
        let id: usize = uri.path().trim_matches('/').parse().map_err(|_| gone())?;
        let p = desk.shared.lock().unwrap().get(id).cloned().ok_or_else(gone)?;
        let mut f = fs::File::open(p)?;
        let size = f.metadata()?.len();
        let part = |k: &str| uri.query().and_then(|q| q.split('&').find_map(|s| s.strip_prefix(k))).and_then(|v| v.parse::<u64>().ok());
        let (a, b) = (part("from=").unwrap_or(0).min(size), part("to=").unwrap_or(size).min(size));
        f.seek(SeekFrom::Start(a))?;
        let mut out = Vec::with_capacity(b.saturating_sub(a) as usize);
        f.take(b.saturating_sub(a)).read_to_end(&mut out)?;
        Ok(out)
    };
    let r = http::Response::builder().header("Access-Control-Allow-Origin", "*").header("Content-Type", "application/octet-stream").header("Cache-Control", "no-store");
    match read() { Ok(b) => r.status(200).body(b), Err(_) => r.status(404).body(vec![]) }.unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn place(n: &str) -> PathBuf { let p = std::env::temp_dir().join(format!("sbp-test-{}-{n}", std::process::id())); let _ = fs::remove_dir_all(&p); fs::create_dir_all(p.join("lines/day 2")).unwrap(); p }

    #[test]
    fn finds_files_where_they_were_then_beside_the_project() {
        let p = place("find");
        for f in ["lines/A_1.raw", "lines/day 2/A_2.sbpk", "bed.txt", "lines/A_1.txt"] { fs::write(p.join(f), "x").unwrap(); }
        let want: Vec<String> = ["A_1.raw", "A_2", "bed.txt", "gone.raw"].map(String::from).to_vec();
        let got = find(&want, &[], &p);
        assert_eq!(got, ["lines/A_1.raw", "lines/day 2/A_2.sbpk", "bed.txt"].map(|f| p.join(f)));
        // One remembered from elsewhere is used before one beside the project.
        let other = place("find-other"); fs::write(other.join("bed.txt"), "y").unwrap();
        assert_eq!(find(&want, &[other.join("bed.txt"), other.join("A_1.raw")], &p)[2], other.join("bed.txt"));
    }

    #[test]
    fn only_shared_survey_files_are_served() {
        let p = place("serve"); fs::write(p.join("a.raw"), "0123456789").unwrap(); fs::write(p.join("key.pem"), "secret").unwrap();
        let d = Desk::new(p.join("app"));
        assert!(d.share(p.join("key.pem")).is_none()); assert_eq!(d.share(p.join("a.raw")).unwrap().id, 0); assert_eq!(d.share(p.join("a.raw")).unwrap().id, 0);
        let get = |u: &str| serve(&d, &u.parse().unwrap());
        assert_eq!(get("survey://localhost/0").body(), b"0123456789"); assert_eq!(get("survey://localhost/0?from=2&to=5").body(), b"234"); assert_eq!(get("survey://localhost/0?from=8&to=50").body(), b"89");
        for u in ["survey://localhost/1", "survey://localhost/../key.pem", "survey://localhost/"] { assert_eq!(get(u).status(), 404, "{u}"); }
    }
}
