//! The menu bar. Anything the page has to do is sent to it by name.
use tauri::{menu::*, AppHandle, Wry};

pub fn make(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, text: &str, key: &str| MenuItem::with_id(app, id, text, true, (!key.is_empty()).then_some(key));
    let line = || PredefinedMenuItem::separator(app);
    let quit = item("quit", if cfg!(target_os = "macos") { "Quit Winwell Sub-bottom Viewer" } else { "Exit" }, "CmdOrCtrl+Q")?;
    let file = Submenu::with_items(app, "File", true, &[
        &item("tab", if cfg!(target_os = "macos") { "New Tab" } else { "New Window" }, "CmdOrCtrl+T")?, &item("open", "Open Project…", "CmdOrCtrl+O")?, &line()?,
        &item("save", "Save Project", "CmdOrCtrl+S")?, &item("save-as", "Save Project As…", "CmdOrCtrl+Shift+S")?, &line()?,
        &item("add", "Add Survey Files…", "CmdOrCtrl+Shift+O")?, &line()?,
        &PredefinedMenuItem::close_window(app, Some(if cfg!(target_os = "macos") { "Close Tab" } else { "Close" }))?,
    ])?;
    if !cfg!(target_os = "macos") { file.append_items(&[&line()?, &quit])?; }
    // Text fields need these to copy and paste on a Mac.
    let edit = Submenu::with_items(app, "Edit", true, &[
        &PredefinedMenuItem::undo(app, None)?, &PredefinedMenuItem::redo(app, None)?, &line()?,
        &PredefinedMenuItem::cut(app, None)?, &PredefinedMenuItem::copy(app, None)?, &PredefinedMenuItem::paste(app, None)?, &PredefinedMenuItem::select_all(app, None)?,
    ])?;
    let window = Submenu::with_items(app, "Window", true, &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::fullscreen(app, None)?])?;
    let help = Submenu::with_items(app, "Help", true, &[&item("guide", "Guide to the Viewer", "")?])?;
    let updates = item("updates", "Check for Updates…", "")?;
    let about = PredefinedMenuItem::about(app, None, Some(AboutMetadata { name: Some("Winwell Sub-bottom Viewer".into()), version: Some(app.package_info().version.to_string()), ..Default::default() }))?;
    let menu = Menu::new(app)?;
    if cfg!(target_os = "macos") {
        menu.append(&Submenu::with_items(app, "Winwell Sub-bottom Viewer", true, &[&about, &updates, &line()?, &PredefinedMenuItem::hide(app, None)?, &PredefinedMenuItem::hide_others(app, None)?, &PredefinedMenuItem::show_all(app, None)?, &line()?, &quit])?)?;
    } else { help.append_items(&[&updates, &about])?; }
    menu.append_items(&[&file, &edit, &window, &help])?;
    Ok(menu)
}
