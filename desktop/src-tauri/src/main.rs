//! The viewer as a program: the website's own page in a window, with projects saved as real files.
//! The page never names a path of its own to read or write. It asks for a dialog, a project it was shown, or a file by number.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;
mod menu;
mod projects;
mod tabs;
mod updates;

use projects::Desk;
use std::path::Path;
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

#[tauri::command]
fn link(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !url.starts_with("https://") { return Err("Only web links can be opened".into()); }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Test builds can be given a script to run in the page, and write down what it says.
#[tauri::command]
fn note(text: String) -> Result<(), String> {
    use std::io::Write;
    let Some(p) = files::testing("SBP_OUT") else { return Err("Not a test".into()) };
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).map_err(|e| e.to_string())?;
    writeln!(f, "{text}").map_err(|e| e.to_string())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if let Some(p) = args.iter().skip(1).find(|a| files::is_project(Path::new(a))) { tabs::arrive(app, p.into()); }
            else if let Some(w) = tabs::front(app) { let _ = w.unminimize(); let _ = w.set_focus(); }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("survey", |ctx, req, reply| {
            let (app, uri) = (ctx.app_handle().clone(), req.uri().clone());
            std::thread::spawn(move || reply.respond(files::serve(&app.state::<Desk>(), &uri)));
        })
        .invoke_handler(tauri::generate_handler![
            files::pick, files::export, projects::begin, projects::offered, projects::recent, projects::forget, projects::choose_project, projects::open_project,
            projects::attach, projects::detach, projects::save_project, projects::autosave, projects::drop_draft, projects::sure, tabs::new_tab, tabs::show_open, tabs::title, tabs::bye, updates::update_ready, updates::update_now, link, note
        ])
        .on_menu_event(|app, e| match e.id().as_ref() {
            "quit" => tabs::quit(app),
            "updates" => updates::ask(app),
            "tab" => { let _ = tabs::open(app, None); }
            id => if let Some(w) = tabs::front(app) { let _ = app.emit_to(w.label(), "menu", id); }
        })
        .on_window_event(|w, e| match e {
            WindowEvent::CloseRequested { api, .. } => { api.prevent_close(); tabs::close(w.app_handle(), w.label()); }
            WindowEvent::Focused(true) => tabs::focused(w.label()),
            WindowEvent::DragDrop(d) => files::dropped(w.app_handle(), w.label(), d),
            _ => {}
        })
        .setup(|app| {
            app.manage(Desk::new(files::testing("SBP_HOME").map_or_else(|| app.path().app_data_dir(), Ok)?));
            app.set_menu(menu::make(app.handle())?)?;
            #[cfg(target_os = "macos")]
            tabs::plus(app.handle());
            match std::env::args().skip(1).find(|a| files::is_project(Path::new(a))) { Some(p) => tabs::open(app.handle(), Some(p.into()))?, None => tabs::back(app.handle()) }
            updates::watch(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the window could not be opened");
    app.run(|app, e| {
        // With an update to put in, the program outlasts its last tab.
        if let RunEvent::ExitRequested { api, code: None, .. } = &e { if updates::going() { api.prevent_exit(); } }
        #[cfg(target_os = "macos")]
        if let RunEvent::Opened { urls } = &e {
            for p in urls.iter().filter_map(|u| u.to_file_path().ok()).filter(|p| files::is_project(p)) { tabs::arrive(app, p); }
        }
        let _ = (app, e);
    });
}
