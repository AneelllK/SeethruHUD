//! Native side of the guided tour.
//!
//! - [`tour_backdrop`]: a borderless full-screen panel on the Settings window's display holding an
//!   `NSVisualEffectView` (`behindWindow`), so the real desktop is blurred live. It sits below the HUD overlay, which
//!   sits below the Settings window (raised for as long as the backdrop is shown). It absorbs mouse clicks but can
//!   never become the key window, so Settings keeps keyboard focus. It fades in and out over [`FADE_SECS`] (no flash).
//! - [`tour_center_settings`]: centres and raises the Settings window on its display.
//! - [`tour_demo`]: tells the HUD webview to switch its source to the built-in demo song (event `tour-demo`).
//! - [`get_tour_seen`] / [`set_tour_seen`]: the "tour already shown" flag, persisted in state.json by mode.rs.
//!
//! Nothing here changes the user's settings: window levels and the backdrop are restored by `tour_backdrop(false)`,
//! and they only exist in this process, so a quit or a crash leaves nothing behind.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::mode::{self, Mode};
use crate::windows;

/// Event to the HUD window: `{ on, track }`.
pub const DEMO_EVENT: &str = "tour-demo";
/// Event to the Settings window: `{}`. Emitted by the tray item "Take the tour".
pub const START_EVENT: &str = "tour-start";
/// The Settings window's label (tauri.conf.json).
pub const SETTINGS: &str = "main";

/// Backdrop fade, seconds.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const FADE_SECS: f64 = 0.25;
/// NSFloatingWindowLevel: where the HUD lives (`alwaysOnTop`).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const HUD_LEVEL: isize = 3;
/// Below the HUD, above every normal window.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const BACKDROP_LEVEL: isize = HUD_LEVEL - 1;
/// Above the HUD.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SETTINGS_LEVEL: isize = HUD_LEVEL + 1;
/// How long the HUD webview is given to load before the first `tour-demo` event is sent to a freshly opened HUD.
const HUD_LOAD_GRACE_MS: u64 = 1500;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DemoPayload {
    pub on: bool,
    pub track: Option<String>,
}

/// The `tour-demo` payload. An empty / blank track means "the built-in default track" (null).
pub fn demo_payload(on: bool, track: Option<String>) -> DemoPayload {
    let track = track.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
    DemoPayload { on, track }
}

/// Bottom-left origin that centres a `w` x `h` window in `visible` (x, y, w, h, AppKit coordinates). A window larger
/// than the area is pinned to its bottom-left corner so the title bar side is never pushed off-screen.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn centered_origin(visible: (f64, f64, f64, f64), w: f64, h: f64) -> (f64, f64) {
    let (vx, vy, vw, vh) = visible;
    let x = vx + ((vw - w) / 2.0).max(0.0);
    let y = vy + ((vh - h) / 2.0).max(0.0);
    (x.round(), y.round())
}

// ---- commands ------------------------------------------------------------------------------------

/// Bumped on every backdrop show/hide, so a delayed "tour over" mark is dropped if the backdrop came back.
static BACKDROP_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Shows (`true`) or hides (`false`) the blurred backdrop over the Settings window's display. Fades ~250 ms.
#[tauri::command]
pub fn tour_backdrop(app: AppHandle, show: bool) {
    // The backdrop is up exactly while the tour runs. Mark it, so the cut-outs (own Settings window, skipped apps)
    // and hide-all stand down: the backdrop is one of our own windows and covers the whole screen, so cutting our
    // own windows out would cut out the entire overlay (the tour showed no bars, effects or visuals).
    // Hiding: clear the mark only after the ~250 ms fade, and only if the backdrop was not shown again meanwhile.
    let gen = BACKDROP_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    if show {
        crate::appfilter::set_tour_active(true);
    } else {
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(400));
            if BACKDROP_GEN.load(std::sync::atomic::Ordering::SeqCst) == gen {
                crate::appfilter::set_tour_active(false);
            }
        });
    }
    #[cfg(target_os = "macos")]
    {
        let Some(settings) = app.get_webview_window(SETTINGS) else {
            eprintln!("[tour] settings window not found");
            return;
        };
        let w = settings.clone();
        if let Err(err) = settings.run_on_main_thread(move || native::backdrop(&w, show)) {
            eprintln!("[tour] backdrop failed: {err}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, show);
}

/// Centres the Settings window on its display and raises it (showing it first if it was hidden or minimised).
#[tauri::command]
pub fn tour_center_settings(app: AppHandle) {
    let Some(settings) = app.get_webview_window(SETTINGS) else {
        eprintln!("[tour] settings window not found");
        return;
    };
    if let Err(err) = settings.show().and_then(|_| settings.unminimize()) {
        eprintln!("[tour] could not show settings: {err}");
    }
    #[cfg(target_os = "macos")]
    {
        let w = settings.clone();
        if let Err(err) = settings.run_on_main_thread(move || native::center(&w)) {
            eprintln!("[tour] could not centre settings: {err}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    if let Err(err) = settings.center() {
        eprintln!("[tour] could not centre settings: {err}");
    }
    if let Err(err) = settings.set_focus() {
        eprintln!("[tour] could not focus settings: {err}");
    }
}

/// The System Settings privacy page for a permission, by a fixed name (no URL comes from the web side).
fn privacy_url(pane: &str) -> Option<&'static str> {
    match pane {
        // "Screen & System Audio Recording" (system audio is the "System Audio Recording Only" list on that page).
        "audio" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"),
        "automation" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"),
        "microphone" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"),
        _ => None,
    }
}

/// Opens System Settings at a privacy page, so a permission answered "Don't Allow" can be turned on later
/// (macOS asks only once; after that the switch lives in System Settings).
#[tauri::command]
pub fn open_privacy_settings(pane: String) -> Result<(), String> {
    let url = privacy_url(&pane).ok_or_else(|| format!("unknown privacy page: {pane}"))?;
    std::process::Command::new("/usr/bin/open").arg(url).status().map_err(|e| e.to_string())?;
    Ok(())
}

/// Which players the tour card may offer to start: Apple Music ships with macOS; Spotify only when installed.
#[derive(Serialize)]
pub struct TourPlayers {
    music: bool,
    spotify: bool,
}

fn spotify_installed() -> bool {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let mut dirs = vec![std::path::PathBuf::from("/Applications")];
    if let Some(h) = home {
        dirs.push(h.join("Applications"));
    }
    dirs.iter().any(|d| d.join("Spotify.app").is_dir())
}

#[tauri::command]
pub fn tour_players() -> TourPlayers {
    TourPlayers { music: std::path::Path::new("/System/Applications/Music.app").is_dir(), spotify: spotify_installed() }
}

/// AppleScript for a tour play request; `None` for an unknown player. Only these two fixed scripts can run.
fn play_script(player: &str) -> Option<&'static str> {
    match player {
        // A random song from the user's library, shuffled from there (no subscription needed). Songs only: a music
        // video would open Music's video window over the desktop.
        "music" => Some(
            "tell application \"Music\"\nset shuffle enabled to true\nplay (some track of library playlist 1 whose media kind is song)\nend tell",
        ),
        // Resume whatever Spotify played last.
        "spotify" => Some("tell application \"Spotify\" to play"),
        _ => None,
    }
}

/// The app name `open -a` takes for a tour player.
fn player_app(player: &str) -> &'static str {
    if player == "spotify" {
        "Spotify"
    } else {
        "Music"
    }
}

/// Starts the player hidden in the background when it is not running, so the tour's play request does not bring
/// its window to the front (a `tell` alone would launch it visibly). Waits up to 5 s for it to accept scripts.
fn launch_hidden(app_name: &str) {
    let running = || {
        std::process::Command::new("/usr/bin/pgrep")
            .args(["-x", app_name])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    };
    if running() {
        return;
    }
    let _ = std::process::Command::new("/usr/bin/open").args(["-g", "-j", "-a", app_name]).status();
    for _ in 0..50 {
        if running() {
            // Give it a moment to finish launching before it is scripted.
            std::thread::sleep(std::time::Duration::from_millis(1200));
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Starts music from the tour card, only on the user's click ("My music"): shuffles the Apple Music library or
/// resumes Spotify. Uses the same Automation permission the app already asks for to read what is playing.
#[tauri::command]
pub async fn tour_play(player: String) -> Result<(), String> {
    let script = play_script(&player).ok_or_else(|| format!("unknown player: {player}"))?;
    if player == "spotify" && !spotify_installed() {
        return Err("Spotify is not installed.".into());
    }
    let app_name = player_app(&player);
    let out = tauri::async_runtime::spawn_blocking(move || {
        launch_hidden(app_name);
        std::process::Command::new("/usr/bin/osascript").args(["-e", script]).output()
    })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("could not run osascript: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    Err(if err.contains("-1743") {
        "Allow SeethruHUD to control this app in System Settings > Privacy & Security > Automation.".into()
    } else if player == "music" {
        "Apple Music could not start. Is there music in your library?".into()
    } else {
        "Spotify could not resume. Open Spotify and play a song once.".into()
    })
}

/// Switches the HUD to the demo source (`on`) or back (`!on`) by emitting `tour-demo` to the HUD window. While `on`,
/// the HUD is opened if the overlay was off (Lyrics mode via the normal mode path; the web side restores the user's
/// own mode with `set_mode`).
#[tauri::command]
pub async fn tour_demo(app: AppHandle, on: bool, track: Option<String>) -> Result<(), String> {
    let payload = demo_payload(on, track);
    let mut fresh = false;
    if on && !windows::is_open(&app, windows::HUD) {
        mode::apply(&app, Mode::Lyrics)?;
        fresh = true;
    }
    if fresh {
        // The new webview has not registered its listener yet; give it time to load.
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(HUD_LOAD_GRACE_MS)).await;
            emit_demo(&app2, &payload);
        });
    } else {
        emit_demo(&app, &payload);
    }
    Ok(())
}

fn emit_demo(app: &AppHandle, payload: &DemoPayload) {
    if let Err(err) = app.emit_to(windows::HUD, DEMO_EVENT, payload) {
        eprintln!("[tour] could not emit {DEMO_EVENT}: {err}");
    }
}

#[tauri::command]
pub fn get_tour_seen(app: AppHandle) -> bool {
    mode::tour_seen(&app)
}

#[tauri::command]
pub fn set_tour_seen(app: AppHandle, seen: bool) -> bool {
    mode::set_tour_seen(&app, seen)
}

/// Tray item: shows Settings and tells it to start the tour.
pub fn start_from_tray(app: &AppHandle) {
    let Some(window) = app.get_webview_window(SETTINGS) else {
        eprintln!("[tour] settings window not found");
        return;
    };
    let result = window
        .show()
        .and_then(|_| window.unminimize())
        .and_then(|_| window.set_focus());
    if let Err(err) = result {
        eprintln!("[tour] could not show settings: {err}");
    }
    if let Err(err) = app.emit_to(SETTINGS, START_EVENT, serde_json::json!({})) {
        eprintln!("[tour] could not emit {START_EVENT}: {err}");
    }
}

/// Manual check: with `AV_TOUR_TEST=1` centres Settings after 3 s, shows the backdrop at 4 s, switches the demo on at
/// 6 s and everything off at 12 s, logging each step. Screenshots are taken from outside.
#[cfg(debug_assertions)]
pub fn maybe_selftest(app: &AppHandle) {
    if crate::test_env("AV_TOUR_TEST").map(|v| v != "1").unwrap_or(true) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let wait = |s: u64| std::thread::sleep(std::time::Duration::from_secs(s));
        wait(3);
        dlog!("[tour-test] center");
        tour_center_settings(app.clone());
        wait(1);
        dlog!("[tour-test] backdrop on");
        tour_backdrop(app.clone(), true);
        wait(2);
        dlog!("[tour-test] demo on");
        let r = tauri::async_runtime::block_on(tour_demo(app.clone(), true, None));
        dlog!("[tour-test] demo -> {r:?}");
        wait(6);
        dlog!("[tour-test] demo off + backdrop off");
        let _ = tauri::async_runtime::block_on(tour_demo(app.clone(), false, None));
        tour_backdrop(app.clone(), false);
        wait(2);
        dlog!("[tour-test] seen={}", get_tour_seen(app.clone()));
    });
}

// ---- AppKit --------------------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod native {
    use std::cell::RefCell;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;
    use std::time::Duration;

    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, MainThreadMarker};
    use objc2_app_kit::{
        NSAnimationContext, NSAutoresizingMaskOptions, NSBackingStoreType, NSColor, NSPanel, NSScreen,
        NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView, NSWindow,
        NSWindowCollectionBehavior, NSWindowStyleMask,
    };
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use tauri::WebviewWindow;

    use super::{centered_origin, BACKDROP_LEVEL, FADE_SECS, SETTINGS_LEVEL};

    thread_local! {
        /// The backdrop panel; created on first use and reused (main thread only).
        static BACKDROP: RefCell<Option<Retained<NSPanel>>> = const { RefCell::new(None) };
    }
    /// Bumped by every show/hide so a delayed "order out" only applies if nothing changed since.
    static GENERATION: AtomicU64 = AtomicU64::new(0);
    /// The Settings window's level from before the tour raised it; `Some` while raised.
    static SAVED_LEVEL: Mutex<Option<isize>> = Mutex::new(None);

    fn settings_ns(window: &WebviewWindow) -> Option<&NSWindow> {
        let ptr = window.ns_window().ok()?;
        // SAFETY: Tauri hands back a live NSWindow pointer and we are on the main thread.
        Some(unsafe { &*(ptr as *const NSWindow) })
    }

    fn screen_of(ns: &NSWindow, mtm: MainThreadMarker) -> Option<Retained<NSScreen>> {
        ns.screen().or_else(|| NSScreen::mainScreen(mtm))
    }

    fn fade(ns: &NSWindow, to: f64, secs: f64) {
        let anim: Retained<AnyObject> = unsafe { msg_send![ns, animator] };
        NSAnimationContext::beginGrouping();
        NSAnimationContext::currentContext().setDuration(secs);
        let _: () = unsafe { msg_send![&*anim, setAlphaValue: to] };
        NSAnimationContext::endGrouping();
    }

    /// A borderless, non-activating, never-key panel with a behind-window blur filling it.
    fn make_panel(mtm: MainThreadMarker, frame: NSRect) -> Retained<NSPanel> {
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            mtm.alloc::<NSPanel>(),
            frame,
            NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            NSBackingStoreType::Buffered,
            false,
        );
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(false);
        panel.setHidesOnDeactivate(false);
        panel.setBecomesKeyOnlyIfNeeded(true);
        panel.setIgnoresMouseEvents(false); // absorbs clicks: they must not reach the desktop
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
        panel.setAlphaValue(0.0);

        let bounds = NSRect::new(NSPoint::new(0.0, 0.0), frame.size);
        let blur = NSVisualEffectView::initWithFrame(mtm.alloc::<NSVisualEffectView>(), bounds);
        blur.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
        blur.setMaterial(NSVisualEffectMaterial::HUDWindow);
        blur.setState(NSVisualEffectState::Active); // stay blurred while the app is inactive
        blur.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable);
        panel.setContentView(Some(&blur));
        panel
    }

    pub fn backdrop(settings: &WebviewWindow, show: bool) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(ns) = settings_ns(settings) else { return };
        let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;

        if show {
            let Some(screen) = screen_of(ns, mtm) else { return };
            let frame = screen.frame();
            BACKDROP.with(|cell| {
                let mut slot = cell.borrow_mut();
                let panel = slot.get_or_insert_with(|| make_panel(mtm, frame));
                panel.setFrame_display(frame, true);
                panel.setLevel(BACKDROP_LEVEL);
                if !panel.isVisible() {
                    panel.setAlphaValue(0.0);
                }
                // Shown without activating the app or taking key status from Settings.
                panel.orderFrontRegardless();
                fade(panel, 1.0, FADE_SECS);
            });
            let mut saved = SAVED_LEVEL.lock().unwrap_or_else(|e| e.into_inner());
            if saved.is_none() {
                *saved = Some(ns.level());
            }
            ns.setLevel(SETTINGS_LEVEL); // above the HUD
            dlog!("[tour] backdrop on level={BACKDROP_LEVEL} settings level={SETTINGS_LEVEL}");
        } else {
            BACKDROP.with(|cell| {
                if let Some(panel) = cell.borrow().as_ref() {
                    fade(panel, 0.0, FADE_SECS);
                }
            });
            let w = settings.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis((FADE_SECS * 1000.0) as u64 + 40)).await;
                let w2 = w.clone();
                let _ = w.run_on_main_thread(move || finish_hide(&w2, generation));
            });
        }
    }

    /// After the fade-out: takes the panel off screen and gives Settings its normal level back (unless shown again).
    fn finish_hide(settings: &WebviewWindow, generation: u64) {
        if GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        BACKDROP.with(|cell| {
            if let Some(panel) = cell.borrow().as_ref() {
                panel.orderOut(None);
            }
        });
        let saved = SAVED_LEVEL.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let (Some(level), Some(ns)) = (saved, settings_ns(settings)) {
            ns.setLevel(level);
        }
        dlog!("[tour] backdrop off");
    }

    /// Centres the window in the visible area (below the menu bar, above the Dock) of its own display.
    pub fn center(settings: &WebviewWindow) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(ns) = settings_ns(settings) else { return };
        let Some(screen) = screen_of(ns, mtm) else { return };
        let v = screen.visibleFrame();
        let mut frame = ns.frame();
        let (x, y) = centered_origin((v.origin.x, v.origin.y, v.size.width, v.size.height), frame.size.width, frame.size.height);
        frame.origin = NSPoint::new(x, y);
        frame.size = NSSize::new(frame.size.width, frame.size.height);
        ns.setFrame_display(frame, true);
        ns.orderFrontRegardless();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn privacy_pages_are_a_fixed_list() {
        assert!(privacy_url("audio").unwrap().ends_with("Privacy_ScreenCapture"));
        assert!(privacy_url("automation").unwrap().ends_with("Privacy_Automation"));
        assert!(privacy_url("microphone").unwrap().ends_with("Privacy_Microphone"));
        assert!(privacy_url("https://example.com").is_none());
    }

    #[test]
    fn only_the_two_fixed_play_scripts_exist() {
        let music = play_script("music").unwrap();
        assert!(music.contains("library playlist 1"));
        assert!(music.contains("whose media kind is song"), "never a music video");
        assert_eq!(player_app("spotify"), "Spotify");
        assert_eq!(player_app("music"), "Music");
        assert_eq!(play_script("spotify"), Some("tell application \"Spotify\" to play"));
        assert!(play_script("other").is_none());
        assert!(play_script("music; do shell script").is_none());
    }

    #[test]
    fn levels_are_ordered_backdrop_hud_settings() {
        assert!(BACKDROP_LEVEL < HUD_LEVEL && HUD_LEVEL < SETTINGS_LEVEL);
        assert!(BACKDROP_LEVEL > 0, "backdrop must sit above normal windows");
    }

    #[test]
    fn demo_payload_normalises_the_track() {
        assert_eq!(demo_payload(true, None), DemoPayload { on: true, track: None });
        assert_eq!(demo_payload(true, Some("  ".into())).track, None);
        assert_eq!(demo_payload(false, Some(" song ".into())).track.as_deref(), Some("song"));
        let json = serde_json::to_value(demo_payload(true, None)).unwrap();
        assert_eq!(json, serde_json::json!({ "on": true, "track": null }));
    }

    #[test]
    fn centres_in_the_visible_area() {
        // 1440x900 screen with a 25 px menu bar at the top (visible y 0..875) and a 1000x780 window.
        assert_eq!(centered_origin((0.0, 0.0, 1440.0, 875.0), 1000.0, 780.0), (220.0, 48.0));
        // A secondary display with an origin offset.
        assert_eq!(centered_origin((-1920.0, 100.0, 1920.0, 1055.0), 1000.0, 780.0), (-1460.0, 238.0));
    }

    #[test]
    fn oversized_windows_are_pinned_to_the_corner() {
        assert_eq!(centered_origin((0.0, 0.0, 800.0, 600.0), 1000.0, 780.0), (0.0, 0.0));
    }
}
