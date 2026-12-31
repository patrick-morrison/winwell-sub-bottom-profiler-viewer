//! Tabs. Each is a window with a page of its own, so projects cannot get mixed up. A Mac draws them as tabs of one window. Elsewhere they are windows.
use crate::{files, projects::Desk, updates};
use std::{path::PathBuf, sync::{atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst}, Mutex}};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

static NEXT: AtomicUsize = AtomicUsize::new(1);
static LEAVING: AtomicBool = AtomicBool::new(false);
/// The tab used last, which gets the menu and new tabs beside it.
static FRONT: Mutex<String> = Mutex::new(String::new());

pub fn front(app: &AppHandle) -> Option<WebviewWindow> { let n = FRONT.lock().unwrap().clone(); app.get_webview_window(&n).or_else(|| app.webview_windows().into_values().next()) }
pub fn focused(tab: &str) { *FRONT.lock().unwrap() = tab.into(); }

/// Opens a tab, with a project for it to open if there is one.
pub fn open(app: &AppHandle, project: Option<PathBuf>) -> tauri::Result<()> {
    let (name, beside) = (format!("tab-{}", NEXT.fetch_add(1, SeqCst)), front(app));
    if let Some(p) = project { app.state::<Desk>().offer(&name, p); }
    let w = WebviewWindowBuilder::new(app, &name, WebviewUrl::default()).title("New project").inner_size(1360.0, 880.0).min_inner_size(900.0, 600.0)
        // A project keeps opening, and saving, while another tab is in front.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    #[cfg(target_os = "macos")]
    let w = w.tabbing_identifier("projects");
    let w = match files::testing("SBP_TEST").and_then(|p| std::fs::read_to_string(p).ok()) {
        Some(t) => w.on_page_load(move |w, p| if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) { let _ = w.eval(&t); }),
        None => w,
    };
    // The website's own opening page would show for a moment before the app's parts are in it.
    let w = w.initialization_script("addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.id = 'wait'; s.textContent = '#start{visibility:hidden}'; document.head.append(s); setTimeout(() => s.remove(), 4000); })");
    let w = w.build()?;
    focused(&name);
    #[cfg(target_os = "macos")]
    join(beside.filter(|b| b.label() != name), &w);
    #[cfg(not(target_os = "macos"))]
    let _ = (beside, w);
    Ok(())
}
/// The Mac puts a + beside the tabs when the program answers to `newWindowForTab:`. Call this before the first window opens.
#[cfg(target_os = "macos")]
pub fn plus(app: &AppHandle) {
    use objc2::{class, ffi, msg_send, runtime::{AnyClass, AnyObject, Imp, Sel}, sel};
    static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
    extern "C-unwind" fn pressed(_: &AnyObject, _: Sel, _: *mut AnyObject) { if let Some(a) = APP.get().cloned() { std::thread::spawn(move || open(&a, None)); } }
    let _ = APP.set(app.clone());
    // Set-up runs on the main thread, after the program and its delegate are made.
    unsafe {
        let program: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let delegate: *mut AnyObject = msg_send![program, delegate];
        if let Some(d) = delegate.as_ref() { ffi::class_addMethod((d.class() as *const AnyClass).cast_mut(), sel!(newWindowForTab:), std::mem::transmute::<extern "C-unwind" fn(&'static AnyObject, Sel, *mut AnyObject), Imp>(pressed), c"v@:@".as_ptr()); }
    }
}
/// Puts a window in with another as its tab, whatever the Mac's own setting for tabs is.
#[cfg(target_os = "macos")]
fn join(beside: Option<WebviewWindow>, new: &WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowOrderingMode};
    let b = new.clone();
    let _ = new.run_on_main_thread(move || {
        let Ok(w) = b.ns_window() else { return };
        // The window is open, and this is the main thread, where it lives.
        let w = unsafe { &*w.cast::<NSWindow>() };
        match beside.and_then(|a| a.ns_window().ok()) {
            Some(a) => { unsafe { &*a.cast::<NSWindow>() }.addTabbedWindow_ordered(w, NSWindowOrderingMode::Above); w.makeKeyAndOrderFront(None); }
            // The first window shows its tab too, so the + is there from the start.
            None => if w.tabGroup().is_some_and(|g| !g.isTabBarVisible()) { w.toggleTabBar(None); },
        }
    });
}
/// A project chosen outside the page. One that is open already is brought forward.
pub fn arrive(app: &AppHandle, p: PathBuf) {
    if let Some(w) = app.state::<Desk>().whose(&p).and_then(|n| app.get_webview_window(&n)) { let _ = w.set_focus(); return; }
    if let Some(w) = front(app) { app.state::<Desk>().offer(w.label(), p); let _ = app.emit_to(w.label(), "open-project", ()); let _ = w.unminimize(); let _ = w.set_focus(); }
}

#[tauri::command]
pub async fn new_tab(app: AppHandle, tab: WebviewWindow, desk: State<'_, Desk>, path: Option<PathBuf>) -> Result<(), String> {
    if let Some(p) = &path { if !desk.allowed(tab.label(), p) { return Err("That project was not chosen here".into()); } }
    desk.unoffer(tab.label());
    open(&app, path).map_err(|e| e.to_string())
}
/// Brings a project's tab forward if it is open in another one.
#[tauri::command]
pub fn show_open(app: AppHandle, tab: WebviewWindow, desk: State<Desk>, path: PathBuf) -> bool {
    match desk.elsewhere(tab.label(), &path).and_then(|n| app.get_webview_window(&n)) { Some(w) => { desk.unoffer(tab.label()); let _ = w.unminimize(); let _ = w.set_focus(); true } None => false }
}
/// What the tab says.
#[tauri::command]
pub fn title(tab: WebviewWindow, text: String) { let _ = tab.set_title(&text); }

/// Asks a page to save what it has. It closes once that is done, or after a few seconds if it does not answer.
pub fn close(app: &AppHandle, tab: &str) {
    let _ = app.emit_to(tab, "closing", ());
    let (app, tab) = (app.clone(), tab.to_string());
    std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs(5)); done(&app, &tab) });
}
fn done(app: &AppHandle, tab: &str) {
    if let Some(w) = app.get_webview_window(tab) { let _ = w.destroy(); }
    let had = app.state::<Desk>().closed(tab);
    if updates::going() {
        if let Some(p) = had { app.state::<Desk>().reopen_add(p); }
        if app.webview_windows().is_empty() { updates::install(app); }
    }
}
/// The tabs there were before an update, or one empty one.
pub fn back(app: &AppHandle) {
    LEAVING.store(false, SeqCst);
    let had = app.state::<Desk>().reopen_take();
    if had.is_empty() { let _ = open(app, None); }
    for p in had { let _ = open(app, Some(p)); }
}
#[tauri::command]
pub async fn bye(app: AppHandle, tab: WebviewWindow) { done(&app, tab.label()) }
/// Closes every tab the same way. The app ends with the last of them.
pub fn quit(app: &AppHandle) {
    if LEAVING.swap(true, SeqCst) { return; }
    let all: Vec<_> = app.webview_windows().into_keys().collect();
    if all.is_empty() { app.exit(0); }
    for n in all { close(app, &n); }
}
