//! Application de bureau TutoMe : enregistre les clics dans toutes les applications
//! (capture d'écran de l'écran cliqué) et réutilise l'éditeur de l'extension.
//!
//! Confidentialité : aucune touche n'est enregistrée, seulement le fait qu'un texte a été
//! saisi. Rien ne quitte l'ordinateur.

mod recorder;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// Raccourci global : Ctrl+Alt+S (Cmd+Option+S sur macOS).
fn toggle_shortcut() -> Shortcut {
    #[cfg(target_os = "macos")]
    let mods = Modifiers::SUPER | Modifiers::ALT;
    #[cfg(not(target_os = "macos"))]
    let mods = Modifiers::CONTROL | Modifiers::ALT;
    Shortcut::new(Some(mods), Code::KeyS)
}

#[tauri::command]
fn start_recording(app: AppHandle) -> Result<(), String> {
    recorder::start(&app)
}

#[tauri::command]
fn stop_recording(app: AppHandle) {
    recorder::stop(&app, "app");
}

#[tauri::command]
fn is_recording() -> bool {
    recorder::is_recording()
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed && shortcut == &toggle_shortcut() {
                        if recorder::is_recording() {
                            recorder::stop(app, "shortcut");
                        } else {
                            // Démarrage depuis le raccourci : la page crée le guide puis appelle start_recording.
                            let _ = tauri::Emitter::emit(app, "tutome://start-requested", ());
                        }
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![start_recording, stop_recording, is_recording])
        .setup(|app| {
            let handle = app.handle().clone();
            // Test manuel en développement : TUTOME_AUTOSTART=1 démarre l'enregistrement au lancement.
            #[cfg(debug_assertions)]
            if std::env::var("TUTOME_AUTOSTART").is_ok() {
                if let Err(err) = recorder::start(&handle) {
                    eprintln!("[TutoMe] {err}");
                }
            }
            if let Err(err) = handle.global_shortcut().register(toggle_shortcut()) {
                eprintln!("[TutoMe] raccourci indisponible : {err}");
            }

            let stop_item = MenuItem::with_id(app, "stop", "Arrêter l'enregistrement", true, None::<&str>)?;
            let open_item = MenuItem::with_id(app, "open", "Ouvrir TutoMe", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&stop_item, &open_item, &quit_item])?;

            TrayIconBuilder::with_id("tutome")
                .icon(app.default_window_icon().cloned().expect("icône de l'application"))
                .tooltip("TutoMe")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "stop" => recorder::stop(app, "tray"),
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    // Clic gauche sur l'icône : arrête l'enregistrement, ou ouvre la fenêtre.
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        let app = tray.app_handle();
                        if recorder::is_recording() {
                            recorder::stop(app, "tray");
                        } else {
                            show_main(app);
                        }
                    }
                })
                .build(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erreur au lancement de TutoMe");
}
