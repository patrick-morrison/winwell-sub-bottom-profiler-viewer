//! Updates. A new version is downloaded in the background, and goes in when the person says so. Only updates signed with the project's own key are taken.
use crate::{files, projects::Desk, tabs};
use std::{sync::{atomic::{AtomicBool, Ordering::SeqCst}, Mutex}, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};

static READY: Mutex<Option<(Update, Vec<u8>)>> = Mutex::new(None);
static LOOKING: AtomicBool = AtomicBool::new(false);
/// Set while the tabs close so that the update can go in.
static GOING: AtomicBool = AtomicBool::new(false);
pub fn going() -> bool { GOING.load(SeqCst) }

async fn look(app: &AppHandle) -> Result<Option<String>, String> {
    if let Some((u, _)) = &*READY.lock().unwrap() { return Ok(Some(u.version.clone())); }
    let mut b = app.updater_builder().timeout(Duration::from_secs(600));
    // Test builds can be pointed at a stand-in for the release page, with a key of its own.
    if let (Some(url), Some(key)) = (files::testing("SBP_UPDATES"), files::testing("SBP_KEY")) { b = b.pubkey(key.to_string_lossy()).endpoints(vec![url.to_string_lossy().parse().map_err(|_| "Not an address")?]).map_err(|e| e.to_string())?; }
    let Some(u) = b.build().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())? else { return Ok(None) };
    let bytes = u.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    let v = u.version.clone(); *READY.lock().unwrap() = Some((u, bytes));
    let _ = app.emit("update", &v); Ok(Some(v))
}
/// Looks once a day while the app is open. Being offline is not worth a message.
pub fn watch(app: &AppHandle) {
    if cfg!(debug_assertions) && files::testing("SBP_UPDATES").is_none() { return; }
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(if cfg!(debug_assertions) { 1 } else { 5 }));
        if !LOOKING.swap(true, SeqCst) { if let Err(e) = tauri::async_runtime::block_on(look(&app)) { eprintln!("No update: {e}"); } LOOKING.store(false, SeqCst); }
        std::thread::sleep(Duration::from_secs(24 * 3600));
    });
}
/// From the menu, so it always gives an answer.
pub fn ask(app: &AppHandle) {
    if LOOKING.swap(true, SeqCst) { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        let got = tauri::async_runtime::block_on(look(&app)); LOOKING.store(false, SeqCst);
        let (text, kind) = match got {
            Ok(Some(v)) => (format!("Version {v} is ready. Press Restart to update at the top of the window when it suits you."), MessageDialogKind::Info),
            Ok(None) => (format!("Version {} is the newest.", app.package_info().version), MessageDialogKind::Info),
            Err(e) => { eprintln!("No update: {e}"); ("Could not check for updates. Is this computer online?".into(), MessageDialogKind::Warning) }
        };
        app.dialog().message(text).title("Updates").kind(kind).blocking_show();
    });
}
#[tauri::command]
pub fn update_ready() -> Option<String> { READY.lock().unwrap().as_ref().map(|(u, _)| u.version.clone()) }

/// Saves and closes every tab. The last one to go calls `install`.
#[tauri::command]
pub async fn update_now(app: AppHandle) { if READY.lock().unwrap().is_some() && !GOING.swap(true, SeqCst) { app.state::<Desk>().reopen_none(); tabs::quit(&app); } }

/// Puts the update in and starts again with the same projects. On Windows the installer closes this program and starts the new one.
pub fn install(app: &AppHandle) {
    let Some((u, bytes)) = READY.lock().unwrap().take() else { return };
    let app = app.clone();
    std::thread::spawn(move || match u.install(bytes) {
        Ok(()) => app.restart(),
        Err(e) => {
            eprintln!("Not updated: {e}"); GOING.store(false, SeqCst); tabs::back(&app);
            app.dialog().message("The update could not be installed, so this is still the old version. Your work is saved. You can download the new version from the project's page.").title("Updates").kind(MessageDialogKind::Warning).blocking_show();
        }
    });
}
