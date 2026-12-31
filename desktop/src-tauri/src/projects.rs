//! Projects: a workspace file on disk, and where its survey files were last time.
use crate::files::{called, find, stand_in, Local};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::{BTreeMap, HashMap}, fs, path::{Path, PathBuf}, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

/// Kept in the app's own folder. Paths stay here and never go in a project, so sharing one gives nothing away.
#[derive(Serialize, Deserialize, Default)]
struct Memory { recent: Vec<Seen>, files: BTreeMap<String, Vec<PathBuf>>, #[serde(default)] reopen: Vec<PathBuf> }
#[derive(Serialize, Deserialize, Clone)]
struct Seen { path: PathBuf, when: u64 }

/// The project being saved to, when it was last read or written, and whether this session has kept a copy of how it was.
struct Current { path: PathBuf, stamp: Option<SystemTime>, copied: bool }

/// What one tab has open: its project, or the file its unsaved work goes in.
#[derive(Default)]
struct Tab { current: Option<Current>, draft: Option<PathBuf>, opening: Option<(PathBuf, Option<SystemTime>)>, offered: Option<PathBuf> }

pub struct Desk { home: PathBuf, pub shared: Mutex<Vec<PathBuf>>, memory: Mutex<Memory>, tabs: Mutex<HashMap<String, Tab>> }

#[derive(Serialize)]
pub struct Opened { path: PathBuf, name: String, text: String, files: Vec<Local> }
#[derive(Serialize)]
pub struct Row { path: PathBuf, name: String, folder: String, when: u64, found: bool }
#[derive(Serialize)]
pub struct Recent { projects: Vec<Row>, drafts: Vec<Row> }

/// Work never saved to a project goes in files that start with this, in the app's own folder.
const DRAFT: &str = "unsaved ";
fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) }
fn stamp(p: &Path) -> Option<SystemTime> { fs::metadata(p).and_then(|m| m.modified()).ok() }
/// Written beside the old one and then swapped in, so a crash or full disk never leaves half a project.
fn write(p: &Path, t: &[u8]) -> Result<(), String> {
    let part = p.with_file_name(format!(".{}.part", called(p)));
    fs::write(&part, t).and_then(|_| fs::rename(&part, p)).map_err(|e| { let _ = fs::remove_file(&part); format!("Could not save {}: {e}", called(p)) })
}
/// The survey files a workspace names.
fn wanted(t: &str) -> Vec<String> {
    let Ok(w) = serde_json::from_str::<Value>(t) else { return vec![] };
    let list = |v: &Value| -> Vec<String> { v.as_array().map(|a| a.iter().filter_map(|n| n.as_str().map(String::from)).collect()).unwrap_or_default() };
    // The example comes with the app.
    if w["example"].as_str().is_some_and(|e| !e.is_empty()) { return w["files"]["sea"].as_str().filter(|s| !s.is_empty()).map(String::from).into_iter().collect(); }
    let mut out = list(&w["files"]["lines"]); out.extend(list(&w["files"]["grid"]));
    if out.is_empty() && w.get("zone").is_none() { out = w["lines"].as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default(); }
    out.extend(w["files"]["sea"].as_str().filter(|s| !s.is_empty()).map(String::from)); out
}

impl Desk {
    pub fn new(home: PathBuf) -> Self {
        let _ = fs::create_dir_all(&home);
        let memory = fs::read(home.join("projects.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Desk { home, shared: Default::default(), memory: Mutex::new(memory), tabs: Default::default() }
    }
    fn tab<T>(&self, name: &str, f: impl FnOnce(&mut Tab) -> T) -> T { f(self.tabs.lock().unwrap().entry(name.into()).or_default()) }
    /// A project for a tab to open as soon as its page can.
    pub fn offer(&self, tab: &str, p: PathBuf) { self.tab(tab, |t| t.offered = Some(p)); }
    /// Forgets a tab, and gives what it had open or was about to.
    pub fn closed(&self, tab: &str) -> Option<PathBuf> { self.tabs.lock().unwrap().remove(tab).and_then(|t| t.current.map(|c| c.path).or(t.draft).or(t.opening.map(|o| o.0)).or(t.offered)) }
    fn write_memory(&self, m: &Memory) { if let Ok(t) = serde_json::to_vec_pretty(m) { let _ = write(&self.home.join("projects.json"), &t); } }
    /// Projects to bring back after an update, once.
    pub fn reopen_none(&self) { self.memory.lock().unwrap().reopen.clear(); }
    pub fn reopen_add(&self, p: PathBuf) { let mut m = self.memory.lock().unwrap(); m.reopen.push(p); self.write_memory(&m); }
    pub fn reopen_take(&self) -> Vec<PathBuf> { let mut m = self.memory.lock().unwrap(); if m.reopen.is_empty() { return vec![]; } let r = std::mem::take(&mut m.reopen); self.write_memory(&m); r.into_iter().filter(|p| p.is_file()).collect() }
    /// The tab that already has a project open, or is opening it.
    pub fn whose(&self, p: &Path) -> Option<String> { self.elsewhere("", p) }
    /// The same, for any tab but this one.
    pub fn elsewhere(&self, tab: &str, p: &Path) -> Option<String> {
        let all = self.tabs.lock().unwrap(); let has = |f: fn(&Tab, &Path) -> bool| all.iter().find(|(n, t)| *n != tab && f(t, p)).map(|(n, _)| n.clone());
        has(|t, p| t.current.as_ref().is_some_and(|c| c.path == p) || t.draft.as_deref() == Some(p)).or_else(|| has(|t, p| t.offered.as_deref() == Some(p) || t.opening.as_ref().is_some_and(|o| o.0 == p)))
    }
    pub fn unoffer(&self, tab: &str) { self.tab(tab, |t| t.offered = None); }
    fn is_draft(&self, p: &Path) -> bool { p.parent() == Some(&self.home) && called(p).starts_with(DRAFT) }
    fn remember(&self, p: &Path, files: &[usize]) {
        let paths: Vec<PathBuf> = { let s = self.shared.lock().unwrap(); files.iter().filter_map(|i| s.get(*i).cloned()).collect() };
        let mut m = self.memory.lock().unwrap(); let key = p.to_string_lossy().into_owned();
        if !self.is_draft(p) { m.recent.retain(|r| r.path != p); m.recent.insert(0, Seen { path: p.into(), when: now() }); m.recent.truncate(12); }
        // Ones that are missing for now are still worth knowing about.
        let old = m.files.remove(&key).unwrap_or_default(); let kept: Vec<_> = old.into_iter().filter(|q| !paths.iter().any(|n| called(n) == called(q))).collect();
        m.files.insert(key, paths.into_iter().chain(kept).collect());
        self.write_memory(&m);
    }
    fn read(&self, tab: &str, p: &Path) -> Result<Opened, String> {
        let text = fs::read_to_string(p).map_err(|e| format!("Could not open {}: {e}", called(p)))?;
        let known = self.memory.lock().unwrap().files.get(&*p.to_string_lossy()).cloned().unwrap_or_default();
        let folder = if self.is_draft(p) { self.home.join("none") } else { p.parent().map(Path::to_path_buf).unwrap_or_default() };
        let files = find(&wanted(&text), &known, &folder).into_iter().filter_map(|q| self.share(q)).collect();
        self.tab(tab, |t| t.opening = Some((p.into(), stamp(p))));
        Ok(Opened { path: p.into(), name: called(p), text, files })
    }
    /// Keeps a copy of a project as it was before this session changed it. The last 30 are kept.
    fn copy(&self, p: &Path) {
        let dir = self.home.join("backups"); let _ = fs::create_dir_all(&dir);
        let _ = fs::copy(p, dir.join(format!("{:012} {}", now(), called(p))));
        let mut all: Vec<_> = fs::read_dir(&dir).map(|d| d.flatten().map(|e| e.path()).collect()).unwrap_or_default(); all.sort();
        for old in all.iter().rev().skip(30) { let _ = fs::remove_file(old); }
    }
    /// Saves to the open project. "changed" means something else wrote to it since, and nothing is saved.
    fn keep(&self, tab: &str, text: &str, force: bool) -> Result<Option<PathBuf>, String> {
        let mut all = self.tabs.lock().unwrap(); let Some(c) = all.get_mut(tab).and_then(|t| t.current.as_mut()) else { return Ok(None) };
        let there = stamp(&c.path); if !force && there.is_some() && there != c.stamp { return Err("changed".into()); }
        if !c.copied && there.is_some() { self.copy(&c.path); } c.copied = true;
        write(&c.path, text.as_bytes())?; c.stamp = stamp(&c.path); Ok(Some(c.path.clone()))
    }
}
/// The page has just loaded, with nothing in it. Gives the project it should open, if there is one.
#[tauri::command]
pub fn begin(tab: WebviewWindow, desk: State<Desk>) -> Option<PathBuf> { desk.tab(tab.label(), |t| { t.current = None; t.draft = None; t.offered.clone() }) }
#[tauri::command]
pub fn offered(tab: WebviewWindow, desk: State<Desk>) -> Option<PathBuf> { desk.tab(tab.label(), |t| t.offered.clone()) }

#[tauri::command]
pub fn recent(desk: State<Desk>) -> Recent {
    let row = |p: &Path, when: u64, name: String| Row { name, folder: p.parent().map(called).unwrap_or_default(), when, found: p.is_file(), path: p.into() };
    let mut drafts: Vec<Row> = fs::read_dir(&desk.home).map(|d| d.flatten().map(|e| e.path()).collect::<Vec<_>>()).unwrap_or_default().iter().filter(|p| desk.is_draft(p) && desk.whose(p).is_none()).map(|p| {
        let site = fs::read_to_string(p).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|w| w["site"].as_str().map(String::from)).unwrap_or("Site".into());
        row(p, stamp(p).and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |t| t.as_secs()), site)
    }).collect();
    drafts.sort_by_key(|r| std::cmp::Reverse(r.when));
    let m = desk.memory.lock().unwrap();
    Recent { projects: m.recent.iter().map(|r| row(&r.path, r.when, called(&r.path).trim_end_matches(".sbproj").into())).collect(), drafts }
}
/// Takes a project off the recent list. The file stays where it is.
#[tauri::command]
pub fn forget(desk: State<Desk>, path: PathBuf) {
    let mut m = desk.memory.lock().unwrap(); m.recent.retain(|r| r.path != path); m.files.remove(&*path.to_string_lossy());
    desk.write_memory(&m);
}
/// Asks for a project. The path is only good for a tab it is then offered to.
#[tauri::command]
pub async fn choose_project(app: AppHandle, tab: WebviewWindow, desk: State<'_, Desk>) -> Result<Option<PathBuf>, ()> {
    let got = match stand_in() { Some(p) => p, None => app.dialog().file().set_parent(&tab).add_filter("Projects and workspaces", &["sbproj", "json"]).blocking_pick_file().and_then(|f| f.into_path().ok()) };
    if let Some(p) = &got { desk.offer(tab.label(), p.clone()); }
    Ok(got)
}
impl Desk {
    /// Whether the person chose this path here: from a dialog, the recent list or Finder.
    pub fn allowed(&self, tab: &str, p: &Path) -> bool {
        self.tab(tab, |t| t.offered.as_deref() == Some(p) || t.opening.as_ref().is_some_and(|q| q.0 == p)) || self.is_draft(p) || self.memory.lock().unwrap().recent.iter().any(|r| r.path == p)
    }
}
/// Reads a project and finds its survey files.
#[tauri::command]
pub async fn open_project(tab: WebviewWindow, desk: State<'_, Desk>, path: PathBuf) -> Result<Opened, String> {
    if !desk.allowed(tab.label(), &path) { return Err("That project was not chosen here".into()); }
    desk.read(tab.label(), &path)
}

/// The project just read is open, so it is the one to save to from here on. A workspace from the website stays as it is, and the first save asks for a name.
#[tauri::command]
pub fn attach(tab: WebviewWindow, desk: State<Desk>, files: Vec<usize>) -> Option<String> {
    let (path, stamp) = desk.tab(tab.label(), |t| { t.offered = None; t.opening.take() })?;
    if desk.is_draft(&path) { desk.tab(tab.label(), |t| t.draft = Some(path)); return None; }
    if path.extension().is_none_or(|e| !e.eq_ignore_ascii_case("sbproj")) { return None; }
    desk.remember(&path, &files); let n = called(&path); desk.tab(tab.label(), |t| t.current = Some(Current { path, stamp, copied: false })); Some(n)
}
#[tauri::command]
pub fn detach(tab: WebviewWindow, desk: State<Desk>) { desk.tab(tab.label(), |t| { t.opening = None; t.offered = None; }); }

/// Saves the project, asking where if it has no file yet or `anew` is set. Gives its name, or nothing if they cancel.
#[tauri::command]
pub async fn save_project(app: AppHandle, tab: WebviewWindow, desk: State<'_, Desk>, text: String, name: String, files: Vec<usize>, anew: bool, force: bool) -> Result<Option<String>, String> {
    if !anew { if let Some(p) = desk.keep(tab.label(), &text, force)? { desk.remember(&p, &files); return Ok(Some(called(&p))); } }
    let got = match stand_in() { Some(p) => p, None => app.dialog().file().set_parent(&tab).set_file_name(format!("{name}.sbproj")).add_filter("Sub-bottom project", &["sbproj"]).blocking_save_file().and_then(|f| f.into_path().ok()) };
    let Some(mut p) = got else { return Ok(None) };
    if p.extension().is_none_or(|e| !e.eq_ignore_ascii_case("sbproj")) { p.set_file_name(format!("{}.sbproj", called(&p))); if p.exists() { return Err(format!("{} is already there. Choose another name.", called(&p))); } }
    if desk.elsewhere(tab.label(), &p).is_some() { return Err(format!("{} is open in another tab. Choose another name.", called(&p))); }
    if p.exists() { desk.copy(&p); }
    write(&p, text.as_bytes())?; desk.remember(&p, &files); let n = called(&p);
    let old = desk.tab(tab.label(), |t| { t.current = Some(Current { stamp: stamp(&p), path: p, copied: true }); t.draft.take() }); if let Some(d) = old { let _ = fs::remove_file(d); } Ok(Some(n))
}
/// Saves without asking: to the project, or to the app's own folder if it has none yet.
#[tauri::command]
pub async fn autosave(tab: WebviewWindow, desk: State<'_, Desk>, text: String, files: Vec<usize>) -> Result<bool, String> {
    if let Some(p) = desk.keep(tab.label(), &text, false)? { desk.remember(&p, &files); return Ok(true); }
    let d = desk.tab(tab.label(), |t| t.draft.get_or_insert_with(|| desk.home.join(format!("{DRAFT}{} {}.sbproj", now(), tab.label()))).clone());
    write(&d, text.as_bytes())?; desk.remember(&d, &files); Ok(false)
}
/// Removes unsaved work, leaving a copy with the backups.
#[tauri::command]
pub fn drop_draft(desk: State<Desk>, path: PathBuf) { if desk.is_draft(&path) && desk.whose(&path).is_none() { desk.copy(&path); let _ = fs::remove_file(&path); desk.memory.lock().unwrap().files.remove(&*path.to_string_lossy()); } }

#[tauri::command]
pub async fn sure(app: AppHandle, tab: WebviewWindow, text: String, yes: String) -> bool {
    if let Some(p) = stand_in() { return p.is_some(); }
    app.dialog().message(text).parent(&tab).title("Winwell Sub-bottom Viewer").buttons(MessageDialogButtons::OkCancelCustom(yes, "Cancel".into())).blocking_show()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn desk(n: &str) -> (Desk, PathBuf) { let p = std::env::temp_dir().join(format!("sbp-desk-{}-{n}", std::process::id())); let _ = fs::remove_dir_all(&p); fs::create_dir_all(p.join("survey")).unwrap(); (Desk::new(p.join("app")), p) }
    fn open(d: &Desk, p: &Path) { d.read("a", p).unwrap(); d.tab("a", |t| { let s = t.opening.take().unwrap().1; t.current = Some(Current { path: p.into(), stamp: s, copied: false }) }); }

    #[test]
    fn a_project_keeps_its_first_copy_and_is_not_written_over_a_newer_one() {
        let (d, p) = desk("keep"); let f = p.join("survey/a.sbproj"); fs::write(&f, r#"{"v":1}"#).unwrap(); open(&d, &f);
        d.keep("a", "two", false).unwrap(); d.keep("a", "three", false).unwrap(); assert_eq!(fs::read_to_string(&f).unwrap(), "three");
        let old: Vec<_> = fs::read_dir(p.join("app/backups")).unwrap().flatten().collect(); assert_eq!(old.len(), 1); assert_eq!(fs::read_to_string(old[0].path()).unwrap(), r#"{"v":1}"#);
        std::thread::sleep(std::time::Duration::from_millis(20)); fs::write(&f, "someone else").unwrap();
        assert_eq!(d.keep("a", "four", false).unwrap_err(), "changed"); assert_eq!(fs::read_to_string(&f).unwrap(), "someone else");
        d.keep("a", "four", true).unwrap(); assert_eq!(fs::read_to_string(&f).unwrap(), "four");
        assert_eq!(fs::read_dir(p.join("survey")).unwrap().count(), 1, "no part files left behind");
    }
    #[test]
    fn a_project_remembers_its_files_and_still_opens_after_a_move() {
        let (d, p) = desk("move"); fs::create_dir_all(p.join("away")).unwrap(); fs::write(p.join("away/L_1.raw"), "x").unwrap(); fs::write(p.join("away/bed.txt"), "x").unwrap();
        let f = p.join("survey/a.sbproj"); fs::write(&f, r#"{"workspace":1,"lines":{"L_1":{}},"files":{"lines":["L_1.raw"],"grid":[],"sea":"bed.txt"}}"#).unwrap();
        assert!(d.read("a", &f).unwrap().files.is_empty());
        let ids: Vec<_> = ["away/L_1.raw", "away/bed.txt"].iter().map(|n| d.share(p.join(n)).unwrap().id).collect(); d.remember(&f, &ids);
        let again = Desk::new(p.join("app")); assert_eq!(again.read("a", &f).unwrap().files.len(), 2); assert!(!fs::read_to_string(&f).unwrap().contains("away"));
        // Moved together to another folder, on a computer that has never seen them.
        fs::rename(p.join("away"), p.join("survey/data")).unwrap(); fs::rename(p.join("survey"), p.join("elsewhere")).unwrap();
        assert_eq!(Desk::new(p.join("app2")).read("a", &p.join("elsewhere/a.sbproj")).unwrap().files.len(), 2);
    }
    #[test]
    fn tabs_keep_their_projects_apart() {
        let (d, p) = desk("tabs"); let f = p.join("survey/a.sbproj"); fs::write(&f, "one").unwrap(); open(&d, &f);
        assert_eq!(d.whose(&f).as_deref(), Some("a")); assert!(d.keep("b", "two", false).unwrap().is_none()); assert_eq!(fs::read_to_string(&f).unwrap(), "one");
        // A tab can only read what was chosen in it, or is on the recent list.
        d.offer("b", p.join("x.sbproj")); assert!(d.allowed("b", &p.join("x.sbproj")) && !d.allowed("a", &p.join("x.sbproj")) && !d.allowed("a", &f)); d.remember(&f, &[]); assert!(d.allowed("b", &f));
        // One still being opened counts as open, so it cannot be opened twice.
        assert_eq!(d.elsewhere("a", &p.join("x.sbproj")).as_deref(), Some("b")); assert!(d.elsewhere("b", &p.join("x.sbproj")).is_none()); d.unoffer("b"); assert!(d.whose(&p.join("x.sbproj")).is_none());
        // After an update, tabs come back whether or not they had finished opening.
        d.offer("c", f.clone()); assert_eq!(d.closed("c").as_ref(), Some(&f)); assert_eq!(d.closed("a").as_ref(), Some(&f)); assert!(d.whose(&f).is_none());
        d.reopen_add(f.clone()); d.reopen_add(p.join("gone.sbproj")); assert_eq!(d.reopen_take(), vec![f]); assert!(d.reopen_take().is_empty());
    }
    #[test]
    fn wants_what_the_workspace_names() {
        assert_eq!(wanted(r#"{"lines":{"A_1":{},"A_2":{}}}"#), ["A_1", "A_2"]); assert!(wanted(r#"{"zone":"50 S","lines":{"North 1":{}}}"#).is_empty());
        assert_eq!(wanted(r#"{"example":"Applecross barge","lines":{"A":{}},"files":{"lines":["A.sbpk"],"sea":"b.txt"}}"#), ["b.txt"]); assert!(wanted("nope").is_empty());
    }
}
