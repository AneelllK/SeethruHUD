//! Cut-out mode of the skip list: tracks where the skipped apps' windows are on screen and tells the HUD, so the overlay is
//! cut out behind them and drawn everywhere else (see `appfilter.rs` for the hide-all mode).
//!
//! One background thread. It only does real work while the skip list is non-empty, the mode is `cutout`, an overlay mode
//! is on and the tour is not running; otherwise it publishes "no exclusions" once and sleeps (about 2.5 checks a second).
//! While tracking it asks `CGWindowListCopyWindowInfo` (window bounds need no permission) for the on-screen windows of
//! the skipped apps' processes: every 100 ms while there are some, every 250 ms while there are none, so a window that
//! appears is caught within a quarter of a second and a moving window updates the hole within about 200 ms. The rectangles are
//! converted to HUD-local points, rounded outwards, sorted and deduped, and the event `hud-exclusions` is emitted only
//! when the list changes. The process ids of the skipped apps come from the main thread (`set_pids`, refreshed on every
//! NSWorkspace launch / terminate / activate notification).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::AppHandle;

use crate::mode::{self, Mode, SkipMode};

/// Event to every window: an array of `{ x, y, w, h }` in HUD-local CSS px (points, top-left origin). Empty = no hole.
pub const EXCLUSIONS_EVENT: &str = "hud-exclusions";

/// Windows at or below this size (points, either side) are ignored: tooltips, badges, one-pixel helper windows.
pub const MIN_SIZE: f64 = 40.0;

/// A rectangle in HUD-local points, whole numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// A rectangle in global display points (top-left origin of the main display, the CGWindowList convention).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Window layers below this lie under the HUD (it sits at layer 5, above normal and floating windows); menus, popups and
/// status items are above it and need no hole.
pub const HUD_LAYER: i64 = 5;

/// Whether a window from the window list counts: a normal or floating window that lies under the HUD, not fully
/// transparent, and bigger than a helper window.
pub fn counts(layer: i64, alpha: f64, w: f64, h: f64) -> bool {
    (0..HUD_LAYER).contains(&layer) && alpha > 0.0 && w > MIN_SIZE && h > MIN_SIZE
}

/// The part of `win` that lies on the HUD, in HUD-local points, rounded outwards so the hole fully covers the window.
/// `None` when they do not overlap (a window on another display).
pub fn to_local(win: FRect, hud: FRect) -> Option<Rect> {
    let left = win.x.max(hud.x);
    let top = win.y.max(hud.y);
    let right = (win.x + win.w).min(hud.x + hud.w);
    let bottom = (win.y + win.h).min(hud.y + hud.h);
    if !(right > left && bottom > top) {
        return None;
    }
    let (x0, y0) = ((left - hud.x).floor() as i32, (top - hud.y).floor() as i32);
    let (x1, y1) = ((right - hud.x).ceil() as i32, (bottom - hud.y).ceil() as i32);
    (x1 > x0 && y1 > y0).then_some(Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
}

/// Stable order, no repeats: the list is compared with the last one to decide whether to emit.
pub fn normalize(mut rects: Vec<Rect>) -> Vec<Rect> {
    rects.sort();
    rects.dedup();
    rects
}

/// Whether the tracker should run for this state. Mirrors `appfilter::should_suppress` for hide-all.
pub fn wanted(skip_empty: bool, skip_mode: SkipMode, overlay: Mode, tour_active: bool) -> bool {
    !tour_active && !skip_empty && skip_mode == SkipMode::Cutout && !matches!(overlay, Mode::Off | Mode::Screensaver)
}

/// Whether this app's own Settings window is cut out: the option is on, the overlay is in lyrics mode (the screensaver
/// is never cut) and the tour is not running (the tour draws over Settings on purpose). Independent of the skip list
/// and its mode. The HUD itself sits at HUD_LAYER, so only the Settings window of this process counts.
pub fn own_wanted(cut_out_settings: bool, overlay: Mode, tour_active: bool) -> bool {
    cut_out_settings && !tour_active && overlay == Mode::Lyrics
}

// ---- shared state ---------------------------------------------------------------------------------

/// Skipped apps that are running: (process id, name). Written by the main thread, read by the tracker thread.
static PIDS: Mutex<Vec<(i32, String)>> = Mutex::new(Vec::new());
/// The last published rectangles (what a freshly mounted HUD webview asks for).
static LAST: Mutex<Vec<Rect>> = Mutex::new(Vec::new());
/// Names last given to the menu-bar marker (a change of names alone also updates it).
static LAST_NAMES: Mutex<Vec<String>> = Mutex::new(Vec::new());
static STARTED: AtomicBool = AtomicBool::new(false);

pub fn set_pids(list: Vec<(i32, String)>) {
    *PIDS.lock().unwrap_or_else(|e| e.into_inner()) = list;
}

fn pids() -> Vec<(i32, String)> {
    PIDS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub fn current() -> Vec<Rect> {
    LAST.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub fn get_exclusions() -> Vec<Rect> {
    current()
}

// ---- tracker thread -------------------------------------------------------------------------------

/// Starts the tracker thread (call once from setup).
pub fn init(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        if STARTED.swap(true, Ordering::Relaxed) {
            return;
        }
        let app = app.clone();
        std::thread::spawn(move || run(&app));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(target_os = "macos")]
fn run(app: &AppHandle) {
    use std::time::Duration;
    let mut hud: Option<FRect> = None;
    let mut ticks = 0u32;
    loop {
        let want = wanted(
            mode::skip_apps(app).is_empty(),
            mode::skip_mode(app),
            mode::current(app),
            crate::appfilter::tour_active(),
        );
        let mut running = if want { pids() } else { Vec::new() };
        let own_pid = std::process::id() as i32;
        let own = own_wanted(mode::cut_out_settings(app), mode::current(app), crate::appfilter::tour_active());
        if own && !running.iter().any(|(p, _)| *p == own_pid) {
            // No name: the menu-bar "skipping" marker is about other apps.
            running.push((own_pid, String::new()));
        }
        if running.is_empty() {
            publish(app, Vec::new(), Vec::new());
            hud = None;
            std::thread::sleep(Duration::from_millis(400));
            continue;
        }
        // The HUD's display can change (monitor picker, hot-plug): re-read it every 1 to 2.5 s while tracking.
        if hud.is_none() || ticks % 10 == 0 {
            hud = native::hud_frame(app).or_else(|| {
                crate::display::target(app).map(|t| {
                    let s = if t.monitor.scale > 0.0 { t.monitor.scale } else { 1.0 };
                    FRect { x: t.monitor.x as f64 / s, y: t.monitor.y as f64 / s, w: t.monitor.width as f64 / s, h: t.monitor.height as f64 / s }
                })
            });
        }
        ticks = ticks.wrapping_add(1);
        let ids: Vec<i32> = running.iter().map(|(p, _)| *p).collect();
        let wins = native::windows(&ids);
        let any_window = !wins.is_empty();
        let mut rects = Vec::new();
        let mut names: Vec<String> = Vec::new();
        if let Some(hud) = hud {
            for (pid, frame) in &wins {
                if let Some(r) = to_local(*frame, hud) {
                    rects.push(r);
                    if let Some((_, n)) = running.iter().find(|(p, _)| p == pid).filter(|(_, n)| !n.is_empty()) {
                        names.push(n.clone());
                    }
                }
            }
        }
        names.sort();
        names.dedup();
        publish(app, normalize(rects), names);
        std::thread::sleep(Duration::from_millis(if any_window { 100 } else { 250 }));
    }
}

/// Stores, logs and emits the rectangles when they changed; keeps the menu-bar marker in step.
fn publish(app: &AppHandle, rects: Vec<Rect>, names: Vec<String>) {
    use tauri::Emitter;
    let rects_changed = {
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        let changed = *last != rects;
        *last = rects.clone();
        changed
    };
    let names_changed = {
        let mut last = LAST_NAMES.lock().unwrap_or_else(|e| e.into_inner());
        let changed = *last != names;
        *last = names.clone();
        changed
    };
    if !rects_changed {
        if names_changed {
            crate::appfilter::set_cut_apps(app, names);
        }
        return;
    }
    println!("[exclusions] hud-exclusions {}", serde_json::to_string(&rects).unwrap_or_default());
    let _ = app.emit(EXCLUSIONS_EVENT, &rects);
    crate::appfilter::set_cut_apps(app, names);
}

#[cfg(target_os = "macos")]
mod native {
    use std::ffi::c_void;

    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;

    use super::{counts, FRect};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(a: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(a: *const c_void, i: isize) -> *const c_void;
        fn CFRelease(o: *const c_void);
    }

    const ON_SCREEN_ONLY: u32 = 1;
    const EXCLUDE_DESKTOP: u32 = 16;

    fn num(d: &CFDictionary<CFString, CFType>, key: &str) -> Option<f64> {
        let v = d.find(CFString::new(key))?;
        v.downcast::<CFNumber>()?.to_f64()
    }

    /// The HUD window's frame in global top-left points (CGWindowList convention), read on the main thread. `None` when
    /// there is no HUD window or the main thread does not answer within half a second.
    pub fn hud_frame(app: &tauri::AppHandle) -> Option<FRect> {
        let (tx, rx) = std::sync::mpsc::channel();
        let a = app.clone();
        app.run_on_main_thread(move || {
            let _ = tx.send(read_hud_frame(&a));
        })
        .ok()?;
        rx.recv_timeout(std::time::Duration::from_millis(500)).ok().flatten()
    }

    fn read_hud_frame(app: &tauri::AppHandle) -> Option<FRect> {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSScreen, NSWindow};
        use tauri::Manager;
        let win = app.get_webview_window(crate::windows::HUD)?;
        let ptr = win.ns_window().ok()?;
        // SAFETY: Tauri hands back a live NSWindow pointer; this runs on the main thread.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        let mtm = MainThreadMarker::new()?;
        let primary_h = NSScreen::screens(mtm).iter().next()?.frame().size.height;
        let f = ns.frame();
        Some(FRect { x: f.origin.x, y: primary_h - f.origin.y - f.size.height, w: f.size.width, h: f.size.height })
    }

    /// Counted windows of the given processes: (pid, frame in global points).
    pub fn windows(pids: &[i32]) -> Vec<(i32, FRect)> {
        let mut out = Vec::new();
        // SAFETY: plain CoreGraphics / CoreFoundation calls; the array follows the create rule and is released below.
        unsafe {
            let arr = CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP, 0);
            if arr.is_null() {
                return out;
            }
            for i in 0..CFArrayGetCount(arr) {
                let item = CFArrayGetValueAtIndex(arr, i);
                if item.is_null() {
                    continue;
                }
                let d: CFDictionary<CFString, CFType> = CFDictionary::wrap_under_get_rule(item as _);
                let Some(pid) = num(&d, "kCGWindowOwnerPID").map(|p| p as i32) else { continue };
                if !pids.contains(&pid) {
                    continue;
                }
                let layer = num(&d, "kCGWindowLayer").unwrap_or(0.0) as i64;
                let alpha = num(&d, "kCGWindowAlpha").unwrap_or(1.0);
                let Some(b) = d.find(CFString::new("kCGWindowBounds")) else { continue };
                let Some(bd) = b.downcast::<CFDictionary>() else { continue };
                let bd: CFDictionary<CFString, CFType> = CFDictionary::wrap_under_get_rule(bd.as_concrete_TypeRef());
                let (Some(x), Some(y), Some(w), Some(h)) =
                    (num(&bd, "X"), num(&bd, "Y"), num(&bd, "Width"), num(&bd, "Height"))
                else {
                    continue;
                };
                if counts(layer, alpha, w, h) {
                    out.push((pid, FRect { x, y, w, h }));
                }
            }
            CFRelease(arr);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HUD: FRect = FRect { x: 0.0, y: 0.0, w: 1920.0, h: 1080.0 };

    #[test]
    fn only_ordinary_visible_windows_count() {
        assert!(counts(0, 1.0, 800.0, 600.0));
        assert!(!counts(25, 1.0, 800.0, 600.0), "menu bar / status layers");
        assert!(!counts(101, 1.0, 800.0, 600.0), "menus and popups are above the HUD");
        assert!(counts(3, 1.0, 800.0, 600.0), "floating palettes lie under the HUD");
        assert!(!counts(0, 0.0, 800.0, 600.0), "fully transparent");
        assert!(!counts(0, 1.0, 40.0, 600.0), "too narrow");
        assert!(!counts(0, 1.0, 800.0, 12.0), "too short");
        assert!(counts(0, 0.4, 41.0, 41.0));
    }

    #[test]
    fn window_inside_the_hud_keeps_its_size() {
        let r = to_local(FRect { x: 100.0, y: 50.0, w: 800.0, h: 600.0 }, HUD).unwrap();
        assert_eq!(r, Rect { x: 100, y: 50, w: 800, h: 600 });
    }

    #[test]
    fn hud_on_a_second_display_uses_its_own_origin() {
        // Second display to the right of a 1512-wide primary.
        let hud = FRect { x: 1512.0, y: -200.0, w: 1920.0, h: 1080.0 };
        let r = to_local(FRect { x: 1612.0, y: -100.0, w: 500.0, h: 400.0 }, hud).unwrap();
        assert_eq!(r, Rect { x: 100, y: 100, w: 500, h: 400 });
    }

    #[test]
    fn window_on_another_display_is_dropped() {
        assert_eq!(to_local(FRect { x: -1500.0, y: 0.0, w: 800.0, h: 600.0 }, HUD), None);
        assert_eq!(to_local(FRect { x: 1920.0, y: 0.0, w: 800.0, h: 600.0 }, HUD), None, "touching edge only");
    }

    #[test]
    fn window_hanging_off_the_hud_is_clipped() {
        let r = to_local(FRect { x: -100.0, y: 900.0, w: 400.0, h: 400.0 }, HUD).unwrap();
        assert_eq!(r, Rect { x: 0, y: 900, w: 300, h: 180 });
    }

    #[test]
    fn fractions_round_outwards() {
        let r = to_local(FRect { x: 10.4, y: 20.6, w: 100.2, h: 50.0 }, HUD).unwrap();
        // 10.4..110.6 -> 10..111, 20.6..70.6 -> 20..71
        assert_eq!(r, Rect { x: 10, y: 20, w: 101, h: 51 });
    }

    #[test]
    fn normalize_sorts_and_dedupes() {
        let a = Rect { x: 5, y: 0, w: 10, h: 10 };
        let b = Rect { x: 0, y: 9, w: 10, h: 10 };
        assert_eq!(normalize(vec![a, b, a]), vec![b, a]);
        assert_eq!(normalize(Vec::new()), Vec::<Rect>::new());
    }

    #[test]
    fn own_settings_window_is_cut_out_only_in_lyrics_mode_outside_the_tour() {
        assert!(own_wanted(true, Mode::Lyrics, false));
        assert!(!own_wanted(false, Mode::Lyrics, false), "option off");
        assert!(!own_wanted(true, Mode::Screensaver, false), "never in the screensaver");
        assert!(!own_wanted(true, Mode::Off, false));
        assert!(!own_wanted(true, Mode::Lyrics, true), "the tour draws over Settings on purpose");
    }

    #[test]
    fn tracking_only_in_cutout_mode_with_a_list_in_an_overlay_mode() {
        assert!(wanted(false, SkipMode::Cutout, Mode::Lyrics, false));
        assert!(!wanted(true, SkipMode::Cutout, Mode::Lyrics, false), "empty list");
        assert!(!wanted(false, SkipMode::HideAll, Mode::Lyrics, false), "hide-all mode");
        assert!(!wanted(false, SkipMode::Cutout, Mode::Screensaver, false));
        assert!(!wanted(false, SkipMode::Cutout, Mode::Off, false));
        assert!(!wanted(false, SkipMode::Cutout, Mode::Lyrics, true), "tour");
    }

    #[test]
    fn rect_serialises_as_plain_numbers() {
        assert_eq!(serde_json::to_string(&vec![Rect { x: 1, y: 2, w: 3, h: 4 }]).unwrap(), r#"[{"x":1,"y":2,"w":3,"h":4}]"#);
    }
}
