//! Surveillance des clics et captures d'écran pendant l'enregistrement.

use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use device_query::{DeviceQuery, DeviceState, Keycode};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use image::{codecs::jpeg::JpegEncoder, DynamicImage};
use xcap::Monitor;

static RECORDING: AtomicBool = AtomicBool::new(false);
/// Numéro de la session d'enregistrement, pour ignorer les captures d'une session terminée.
static SESSION: AtomicU64 = AtomicU64::new(0);
static WATCHER: OnceLock<()> = OnceLock::new();

/// Délai avant de lire la fenêtre active : le clic a le temps de la mettre au premier plan.
/// Il laisse aussi le temps d'arrêter l'enregistrement depuis l'icône sans capturer ce clic.
const WINDOW_DELAY: Duration = Duration::from_millis(300);

#[derive(Clone, Serialize)]
struct ClickPayload {
    /// Capture de l'écran cliqué, JPEG en base64.
    image: String,
    width: u32,
    height: u32,
    /// Facteur d'échelle de l'écran (2 sur un écran Retina ou à 200 %).
    scale: f32,
    /// Point cliqué, en pixels de la capture.
    x: f64,
    y: f64,
    title: String,
    app: String,
    at: u64,
}

#[derive(Clone, Serialize)]
struct TypedPayload {
    enter: bool,
    title: String,
    app: String,
    at: u64,
}

pub fn is_recording() -> bool {
    RECORDING.load(Ordering::SeqCst)
}

pub fn start(app: &AppHandle) -> Result<(), String> {
    ensure_watcher(app)?;
    SESSION.fetch_add(1, Ordering::SeqCst);
    RECORDING.store(true, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.minimize();
    }
    let _ = app.emit("tutome://recording", true);
    Ok(())
}

pub fn stop(app: &AppHandle, via: &str) {
    if !RECORDING.swap(false, Ordering::SeqCst) {
        crate::show_main(app);
        return;
    }
    SESSION.fetch_add(1, Ordering::SeqCst);
    let _ = app.emit("tutome://recording", false);
    let _ = app.emit("tutome://stopped", via.to_string());
    crate::show_main(app);
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn ensure_watcher(app: &AppHandle) -> Result<(), String> {
    if WATCHER.get().is_some() {
        return Ok(());
    }
    // Vérifie l'accès aux entrées (autorisation Accessibilité sur macOS, X11 sous Linux).
    if DeviceState::checked_new().is_none() {
        return Err(permission_message());
    }
    let app = app.clone();
    thread::spawn(move || watch(app));
    let _ = WATCHER.set(());
    Ok(())
}

fn permission_message() -> String {
    if cfg!(target_os = "macos") {
        "TutoMe n'a pas accès aux clics. Autorisez-le dans Réglages Système > Confidentialité et sécurité > Accessibilité, ainsi que dans « Enregistrement de l'écran », puis relancez TutoMe.".into()
    } else if cfg!(target_os = "linux") {
        "TutoMe n'a pas accès aux clics. L'enregistrement fonctionne avec une session X11 (pas Wayland pour l'instant).".into()
    } else {
        "TutoMe n'a pas accès aux clics de la souris.".into()
    }
}

/// Touches qui produisent du texte (on ne garde jamais lesquelles).
fn is_typing_key(k: &Keycode) -> bool {
    let name = format!("{k:?}");
    if name == "NumpadEnter" {
        return false;
    }
    name.len() == 1
        || name.starts_with("Key")
        || name.starts_with("Numpad")
        || matches!(
            name.as_str(),
            "Space" | "Backspace" | "Delete" | "Minus" | "Equal" | "Comma" | "Dot" | "Slash" | "BackSlash" | "Semicolon"
                | "Apostrophe" | "LeftBracket" | "RightBracket" | "Grave"
        )
}

fn is_shortcut_modifier(k: &Keycode) -> bool {
    let name = format!("{k:?}");
    name.contains("Control") || name.contains("Meta") || name.contains("Command") || name.contains("Alt") || name.contains("Option")
}

fn is_enter(k: &Keycode) -> bool {
    matches!(k, Keycode::Enter | Keycode::NumpadEnter)
}

/// Boucle de surveillance (interrogation toutes les 15 ms pendant l'enregistrement).
fn watch(app: AppHandle) {
    let device = DeviceState::new();
    let mut was_down = false;
    let mut prev_keys: Vec<Keycode> = Vec::new();
    let mut typing = false;

    loop {
        if !is_recording() {
            was_down = false;
            typing = false;
            prev_keys.clear();
            thread::sleep(Duration::from_millis(150));
            continue;
        }

        let mouse = device.get_mouse();
        let down = mouse.button_pressed.get(1).copied().unwrap_or(false);
        let keys = device.get_keys();
        let modifier_held = keys.iter().any(is_shortcut_modifier);

        for k in keys.iter().filter(|k| !prev_keys.contains(k)) {
            if is_enter(k) && typing {
                typing = false;
                emit_typed(&app, true);
            } else if !modifier_held && is_typing_key(k) {
                typing = true;
            }
        }
        prev_keys = keys;

        if down && !was_down {
            if typing {
                typing = false;
                emit_typed(&app, false);
            }
            let (x, y) = mouse.coords;
            let app = app.clone();
            let session = SESSION.load(Ordering::SeqCst);
            thread::spawn(move || capture_click(app, x, y, session));
        }
        was_down = down;
        thread::sleep(Duration::from_millis(15));
    }
}

fn emit_typed(app: &AppHandle, enter: bool) {
    let app = app.clone();
    let session = SESSION.load(Ordering::SeqCst);
    thread::spawn(move || {
        let (title, app_name, own) = active_window();
        if own || SESSION.load(Ordering::SeqCst) != session || !is_recording() {
            return;
        }
        let _ = app.emit("tutome://typed", TypedPayload { enter, title, app: app_name, at: now_ms() });
    });
}

fn active_window() -> (String, String, bool) {
    match active_win_pos_rs::get_active_window() {
        Ok(w) => (w.title, w.app_name, w.process_id == std::process::id() as u64),
        Err(_) => (String::new(), String::new(), false),
    }
}

fn capture_click(app: AppHandle, x: i32, y: i32, session: u64) {
    let at = now_ms();
    // Capture tout de suite : l'écran montre l'état juste avant l'effet du clic.
    let shot = (|| -> Result<(Vec<u8>, u32, u32, f32, f64, f64), String> {
        let monitor = Monitor::from_point(x, y).map_err(|e| e.to_string())?;
        let image = monitor.capture_image().map_err(|e| e.to_string())?;
        let (mx, my) = (monitor.x().unwrap_or(0), monitor.y().unwrap_or(0));
        let mw = monitor.width().unwrap_or(image.width()).max(1);
        let scale = monitor.scale_factor().unwrap_or(1.0);
        // La souris et l'écran sont dans le même repère : on le ramène aux pixels de la capture.
        let ratio = image.width() as f64 / mw as f64;
        let px = (x - mx) as f64 * ratio;
        let py = (y - my) as f64 * ratio;
        let (w, h) = (image.width(), image.height());
        let rgb = DynamicImage::ImageRgba8(image).to_rgb8();
        let mut buf = Cursor::new(Vec::new());
        JpegEncoder::new_with_quality(&mut buf, 85).encode_image(&rgb).map_err(|e| e.to_string())?;
        Ok((buf.into_inner(), w, h, scale, px, py))
    })();

    thread::sleep(WINDOW_DELAY);
    if SESSION.load(Ordering::SeqCst) != session || !is_recording() {
        return;
    }
    let (title, app_name, own) = active_window();
    if own {
        return; // Clic dans la fenêtre de TutoMe elle-même.
    }
    match shot {
        Ok((jpeg, width, height, scale, px, py)) => {
            eprintln!("[TutoMe] clic capturé : {width}x{height}, point {px:.0},{py:.0}, fenêtre « {title} »");
            let image = base64::engine::general_purpose::STANDARD.encode(jpeg);
            let _ = app.emit("tutome://click", ClickPayload { image, width, height, scale, x: px, y: py, title, app: app_name, at });
        }
        Err(err) => {
            let _ = app.emit("tutome://error", format!("Capture d'écran impossible : {err}"));
        }
    }
}
