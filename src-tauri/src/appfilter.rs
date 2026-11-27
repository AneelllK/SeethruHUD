//! Per-app HUD rules: show the HUD over other apps' full-screen windows (a window collection behaviour, applied in
//! windows.rs) and hide it while a chosen app is frontmost (the "skip list").
//!
//! Skip enforcement has no polling: an `NSWorkspaceDidActivateApplicationNotification` observer re-evaluates on every
//! frontmost-app change, and `refresh` re-evaluates after a setting or mode change. The HUD is hidden with
//! `setAlphaValue(0)` (it stays open and click-through) and the web layers get the event `hud-suppressed` `{ on }` so
//! they can pause rendering.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::mode::{self, Mode, SkipMode};

/// Event to every window: `{ on: bool }`. `on` is true while the HUD is hidden because a skipped app is frontmost.
pub const SUPPRESSED_EVENT: &str = "hud-suppressed";

/// True while the guided tour runs (set by whoever drives the tour). The tour never suppresses the HUD.
static TOUR_ACTIVE: AtomicBool = AtomicBool::new(false);
/// Whether the HUD is currently hidden by the skip list.
static SUPPRESSED: AtomicBool = AtomicBool::new(false);

/// Names of skipped apps that currently have a cut-out (cut-out mode), for the menu-bar marker.
static CUT_APPS: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Name of the skipped app that caused the hide-all (for the tooltip).
static HIDDEN_BY: Mutex<String> = Mutex::new(String::new());

#[allow(dead_code)]
pub fn set_tour_active(active: bool) {
    TOUR_ACTIVE.store(active, Ordering::Relaxed);
}

pub fn tour_active() -> bool {
    TOUR_ACTIVE.load(Ordering::Relaxed)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppFilter {
    pub fullscreen_apps: bool,
    pub skip_apps: Vec<String>,
    pub skip_mode: SkipMode,
    /// The overlay is cut out behind this app's own Settings window.
    pub cut_out_settings: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RunningApp {
    pub bundle_id: String,
    pub name: String,
}

/// Whether the whole HUD must be hidden right now (hide-all mode only; cut-out mode never hides it as a whole, see
/// `exclusions.rs`). Never when this app itself is frontmost (the Settings window), never in the screensaver (started
/// explicitly), never while the tour runs, never while the overlay is off.
pub fn should_suppress(
    frontmost: Option<&str>,
    own: &str,
    skip: &[String],
    skip_mode: SkipMode,
    mode: Mode,
    tour_active: bool,
) -> bool {
    if skip_mode != SkipMode::HideAll || tour_active || skip.is_empty() || matches!(mode, Mode::Off | Mode::Screensaver) {
        return false;
    }
    match frontmost {
        Some(id) if id != own => skip.iter().any(|s| s == id),
        _ => false,
    }
}

/// Sorts by name case-insensitively and drops repeated bundle ids (first wins).
fn dedupe_sorted(mut apps: Vec<RunningApp>) -> Vec<RunningApp> {
    apps.sort_by(|a, b| {
        a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.bundle_id.cmp(&b.bundle_id))
    });
    let mut seen = std::collections::HashSet::new();
    apps.retain(|a| seen.insert(a.bundle_id.clone()));
    apps
}

// ---- commands ------------------------------------------------------------------------------------

#[tauri::command]
pub fn get_app_filter(app: AppHandle) -> AppFilter {
    AppFilter {
        fullscreen_apps: mode::fullscreen_apps(&app),
        skip_apps: mode::skip_apps(&app),
        skip_mode: mode::skip_mode(&app),
        cut_out_settings: mode::cut_out_settings(&app),
    }
}

/// Cut the overlay out behind the Settings window (on) or draw over it (off). Returns the stored value.
#[tauri::command]
pub fn set_cut_out_settings(app: AppHandle, enabled: bool) -> bool {
    mode::set_cut_out_settings(&app, enabled)
}

/// Persists the flag and re-applies the HUD behaviour immediately. Returns the new value.
#[tauri::command]
pub fn set_fullscreen_apps(app: AppHandle, enabled: bool) -> bool {
    let changed = mode::fullscreen_apps(&app) != enabled;
    let v = mode::set_fullscreen_apps(&app, enabled);
    if changed {
        crate::windows::reopen_for_policy(&app);
    }
    v
}

/// Persists the skip list (deduped, sorted) and re-evaluates. Returns the stored list.
#[tauri::command]
pub fn set_skip_apps(app: AppHandle, bundle_ids: Vec<String>) -> Vec<String> {
    let v = mode::set_skip_apps(&app, bundle_ids);
    refresh(&app);
    v
}

/// Persists the skip-list mode (`"cutout"` or `"hide_all"`; anything else keeps the current one), re-evaluates and
/// returns the stored mode.
#[tauri::command]
pub fn set_skip_mode(app: AppHandle, mode: String) -> String {
    let v = match SkipMode::parse(&mode) {
        Some(m) => mode::set_skip_mode(&app, m),
        None => mode::skip_mode(&app),
    };
    refresh(&app);
    v.as_str().to_owned()
}

/// Running apps with a Dock icon (regular activation policy), excluding this app.
#[tauri::command]
pub fn list_running_apps(app: AppHandle) -> Vec<RunningApp> {
    #[cfg(target_os = "macos")]
    {
        native::running_apps(&app.config().identifier)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Vec::new()
    }
}

// ---- enforcement ---------------------------------------------------------------------------------

/// Installs the frontmost-app observer (call once from setup, on the main thread).
pub fn init(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        native::observe(app);
        // The observer only fires on the next app switch: apply a saved skip list to the app already in front now
        // (a short delay, so the HUD window exists).
        let a = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            refresh(&a);
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Manual check: with `AV_APPFILTER_TEST=1` flips the full-screen setting at 10 s (off), 20 s (on) and logs it.
/// Window state is inspected from outside (CGWindowList) while a full-screen test window is up.
#[cfg(debug_assertions)]
pub fn maybe_selftest(app: &AppHandle) {
    // Testing aid: AV_UI_TEST=<app name fragment> drives the real Settings UI inside its webview: ticks and unticks that
    // app's checkbox with DOM clicks (no OS input needed) and logs what the backend reports after each step.
    if let Ok(name) = crate::test_env("AV_UI_TEST") {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(9));
            let Some(win) = tauri::Manager::get_webview_window(&app, "main") else {
                println!("[ui-test] no settings window");
                return;
            };
            let js = format!(
                r#"(async () => {{
  const inv = window.__TAURI_INTERNALS__.invoke;
  const log = (m) => inv('log_line', {{ message: '[ui-test] ' + m }});
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rows = () => [...document.querySelectorAll('[aria-label="Apps to skip"] label')];
  const row = () => rows().find((l) => l.textContent.toLowerCase().includes({name}.toLowerCase()));
  try {{
    await log('rows=' + rows().length + ' target=' + (row() ? row().textContent.slice(0, 40) : 'NOT FOUND'));
    const cb = () => row().querySelector('input[type=checkbox]');
    for (const step of ['tick', 'untick', 'tick', 'untick']) {{
      cb().click();
      await sleep(1200);
      const f = await inv('get_app_filter');
      await log(step + ' -> checked=' + cb().checked + ' backend=' + JSON.stringify(f.skip_apps));
    }}
  }} catch (e) {{ await log('error ' + String(e)); }}
}})()"#,
                // A JSON string literal is a valid, fully escaped JS string, so the env value stays data.
                name = serde_json::to_string(&name).unwrap_or_default()
            );
            let _ = win.eval(&js);
        });
    }
    // Testing aid: AV_SKIP_TEST=<bundle id> adds that app to the skip list shortly after start. If it is the frontmost
    // app the HUD hides (alpha 0, menu-bar marker) without the tester switching windows.
    if let Ok(id) = crate::test_env("AV_SKIP_TEST") {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(4));
            // AV_SKIP_MODE_TEST=cutout|hide_all picks the mode for the test (the default mode is cut-out).
            if let Ok(m) = crate::test_env("AV_SKIP_MODE_TEST") {
                println!("[appfilter-test] skip mode -> {}", set_skip_mode(app.clone(), m));
            }
            println!("[appfilter-test] skip list -> {:?}", set_skip_apps(app.clone(), vec![id]));
            println!("[appfilter-test] state.json skip_apps: {:?}", saved_skip_apps(&app));
            // AV_SKIP_TEST_REMOVE_AFTER=<s>: removes it again (the HUD must come back) and re-reads the saved file.
            if let Some(secs) = crate::test_env("AV_SKIP_TEST_REMOVE_AFTER").ok().and_then(|v| v.parse::<u64>().ok()) {
                std::thread::sleep(std::time::Duration::from_secs(secs));
                println!("[appfilter-test] skip list -> {:?}", set_skip_apps(app.clone(), Vec::new()));
                println!("[appfilter-test] state.json skip_apps: {:?}", saved_skip_apps(&app));
            }
        });
    }
    if crate::test_env("AV_APPFILTER_TEST").map(|v| v != "1").unwrap_or(true) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let wait = |s: u64| std::thread::sleep(std::time::Duration::from_secs(s));
        wait(10);
        println!("[appfilter-test] fullscreen_apps -> {}", set_fullscreen_apps(app.clone(), false));
        wait(10);
        println!("[appfilter-test] fullscreen_apps -> {}", set_fullscreen_apps(app.clone(), true));
    });
}

#[cfg(any(debug_assertions, test))]
/// Reads `skip_apps` back from the saved state.json (testing aid: proves what is on disk, not what is in memory).
fn saved_skip_apps(app: &AppHandle) -> Option<Vec<String>> {
    use tauri::Manager;
    let path = app.path().app_data_dir().ok()?.join("state.json");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    Some(v.get("skip_apps")?.as_array()?.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect())
}

/// Menu-bar marker (title next to the icon, tooltip). Never silent: the user must be able to see why the overlay is gone
/// or has a hole. Hidden wins over cut-out.
pub fn indicator(suppressed: bool, front_name: Option<&str>, cut_apps: &[String]) -> (Option<String>, String) {
    if suppressed {
        let name = front_name.filter(|n| !n.is_empty()).unwrap_or("a skipped app");
        return (Some("hidden".to_owned()), format!("Overlay hidden while {name} is in front (it is on your skip list)"));
    }
    if !cut_apps.is_empty() {
        return (Some("cutout".to_owned()), format!("Overlay cut out behind {} (skip list)", cut_apps.join(", ")));
    }
    (None, "SeethruHUD".to_owned())
}

/// Called by the exclusions tracker when the set of skipped apps with a hole changes.
pub fn set_cut_apps(app: &AppHandle, names: Vec<String>) {
    *CUT_APPS.lock().unwrap_or_else(|e| e.into_inner()) = names;
    apply_marker(app);
}

/// Recomputes the menu-bar title and tooltip from both states, always on the main thread (one writer at a time).
fn apply_marker(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let a = app.clone();
        let _ = app.run_on_main_thread(move || {
            let hidden_by = HIDDEN_BY.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let cut = CUT_APPS.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let (title, tip) = indicator(SUPPRESSED.load(Ordering::Relaxed), Some(&hidden_by), &cut);
            if let Some(tray) = a.tray_by_id("main") {
                let _ = tray.set_title(title);
                let _ = tray.set_tooltip(Some(tip));
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Re-evaluates the skip rule after a mode or setting change. Free when nothing is skipped and nothing is hidden.
pub fn refresh(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        if mode::skip_apps(app).is_empty() && !SUPPRESSED.load(Ordering::Relaxed) {
            return;
        }
        let a = app.clone();
        let _ = app.run_on_main_thread(move || native::evaluate(&a));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(target_os = "macos")]
mod native {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2_app_kit::{
        NSApplicationActivationPolicy, NSWorkspace, NSWorkspaceActiveSpaceDidChangeNotification,
        NSWorkspaceDidActivateApplicationNotification, NSWorkspaceDidLaunchApplicationNotification,
        NSWorkspaceDidTerminateApplicationNotification,
    };
    use objc2_foundation::{NSNotification, NSOperationQueue};
    use tauri::{AppHandle, Emitter, Manager};

    use super::*;

    fn frontmost_bundle_id() -> Option<String> {
        let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        app.bundleIdentifier().map(|s| s.to_string())
    }

    fn frontmost_name() -> Option<String> {
        NSWorkspace::sharedWorkspace().frontmostApplication()?.localizedName().map(|s| s.to_string())
    }

    /// Main thread only. Tells the exclusion tracker which processes belong to the skipped apps.
    fn refresh_pids(skip: &[String]) {
        let list = if skip.is_empty() {
            Vec::new()
        } else {
            NSWorkspace::sharedWorkspace()
                .runningApplications()
                .iter()
                .filter_map(|a| {
                    let id = a.bundleIdentifier()?.to_string();
                    if !skip.contains(&id) {
                        return None;
                    }
                    let name = a.localizedName().map(|n| n.to_string()).filter(|n| !n.is_empty()).unwrap_or(id);
                    Some((a.processIdentifier(), name))
                })
                .collect()
        };
        crate::exclusions::set_pids(list);
    }

    /// Main thread only. Applies the skip rule to the HUD and announces a change.
    pub fn evaluate(app: &AppHandle) {
        let skip = mode::skip_apps(app);
        let front = if skip.is_empty() { None } else { frontmost_bundle_id() };
        refresh_pids(&skip);
        let on = should_suppress(
            front.as_deref(),
            &app.config().identifier,
            &skip,
            mode::skip_mode(app),
            mode::current(app),
            TOUR_ACTIVE.load(Ordering::Relaxed),
        );
        // A freshly created HUD starts opaque, so the alpha is applied every time, the event only on a change.
        if let Some(hud) = app.get_webview_window(crate::windows::HUD) {
            if let Ok(ptr) = hud.ns_window() {
                // SAFETY: Tauri hands back a live NSWindow pointer; we are on the main thread.
                let ns: &objc2_app_kit::NSWindow = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
                let want = if on { 0.0 } else { 1.0 };
                if ns.alphaValue() != want {
                    ns.setAlphaValue(want);
                }
            }
        }
        if SUPPRESSED.swap(on, Ordering::Relaxed) != on {
            if cfg!(debug_assertions) {
                println!("[appfilter] hud suppressed={on} frontmost={front:?}");
            }
            *HIDDEN_BY.lock().unwrap_or_else(|e| e.into_inner()) = frontmost_name().unwrap_or_default();
            apply_marker(app);
            let _ = app.emit(SUPPRESSED_EVENT, serde_json::json!({ "on": on }));
        }
    }

    pub fn observe(app: &AppHandle) {
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        // Activation, launch, quit and Space changes all re-evaluate (frontmost app, process ids of skipped apps).
        let names = unsafe {
            [
                NSWorkspaceDidActivateApplicationNotification,
                NSWorkspaceDidLaunchApplicationNotification,
                NSWorkspaceDidTerminateApplicationNotification,
                NSWorkspaceActiveSpaceDidChangeNotification,
            ]
        };
        for name in names {
            let a = app.clone();
            let block = RcBlock::new(move |_n: NonNull<NSNotification>| evaluate(&a));
            // SAFETY: the block only touches thread-safe handles and runs on the main queue.
            let token = unsafe {
                center.addObserverForName_object_queue_usingBlock(Some(name), None, Some(&NSOperationQueue::mainQueue()), &block)
            };
            // Lives for the whole process.
            std::mem::forget(token);
        }
    }

    pub fn running_apps(own: &str) -> Vec<RunningApp> {
        let apps = NSWorkspace::sharedWorkspace().runningApplications();
        let list = apps
            .iter()
            .filter(|a| a.activationPolicy() == NSApplicationActivationPolicy::Regular)
            .filter_map(|a| {
                let id = a.bundleIdentifier()?.to_string();
                if id.is_empty() || id == own {
                    return None;
                }
                let name = a.localizedName().map(|n| n.to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| id.clone());
                Some(RunningApp { bundle_id: id, name })
            })
            .collect();
        dedupe_sorted(list)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn menu_bar_marker_explains_a_hidden_overlay() {
        assert_eq!(super::indicator(false, Some("Chrome"), &[]), (None, "SeethruHUD".to_owned()));
        let (title, tip) = super::indicator(true, Some("Google Chrome"), &[]);
        assert_eq!(title.as_deref(), Some("hidden"));
        assert!(tip.contains("Google Chrome") && tip.contains("skip list"));
        assert!(super::indicator(true, None, &[]).1.contains("a skipped app"));
        let (t, tip) = super::indicator(false, None, &["Chrome".to_owned(), "Zoom".to_owned()]);
        assert_eq!(t.as_deref(), Some("cutout"));
        assert!(tip.contains("Chrome, Zoom") && tip.contains("skip list"));
        assert_eq!(super::indicator(true, Some("Zoom"), &["Chrome".to_owned()]).0.as_deref(), Some("hidden"), "hidden wins");
    }

    use super::*;

    const OWN: &str = "com.me.app";
    fn skip() -> Vec<String> {
        vec!["com.google.Chrome".into(), "us.zoom.xos".into()]
    }

    #[test]
    fn suppresses_a_skipped_frontmost_app_in_overlay_modes() {
        assert!(should_suppress(Some("com.google.Chrome"), OWN, &skip(), SkipMode::HideAll, Mode::Lyrics, false));
    }

    #[test]
    fn other_apps_and_unknown_frontmost_do_not_suppress() {
        assert!(!should_suppress(Some("com.apple.Safari"), OWN, &skip(), SkipMode::HideAll, Mode::Lyrics, false));
        assert!(!should_suppress(None, OWN, &skip(), SkipMode::HideAll, Mode::Lyrics, false));
    }

    #[test]
    fn never_when_this_app_is_in_front() {
        let s = vec![OWN.to_owned()];
        assert!(!should_suppress(Some(OWN), OWN, &s, SkipMode::HideAll, Mode::Lyrics, false));
    }

    #[test]
    fn never_in_screensaver_off_or_tour() {
        assert!(!should_suppress(Some("us.zoom.xos"), OWN, &skip(), SkipMode::HideAll, Mode::Screensaver, false));
        assert!(!should_suppress(Some("us.zoom.xos"), OWN, &skip(), SkipMode::HideAll, Mode::Off, false));
        assert!(!should_suppress(Some("us.zoom.xos"), OWN, &skip(), SkipMode::HideAll, Mode::Lyrics, true));
    }

    #[test]
    fn cutout_mode_never_hides_the_whole_hud() {
        assert!(!should_suppress(Some("com.google.Chrome"), OWN, &skip(), SkipMode::Cutout, Mode::Lyrics, false));
    }

    #[test]
    fn empty_skip_list_never_suppresses() {
        assert!(!should_suppress(Some("com.google.Chrome"), OWN, &[], SkipMode::HideAll, Mode::Lyrics, false));
    }

    #[test]
    fn running_apps_are_deduped_and_sorted_case_insensitively() {
        let app = |id: &str, name: &str| RunningApp { bundle_id: id.into(), name: name.into() };
        let out = dedupe_sorted(vec![app("c", "zed"), app("a", "Alpha"), app("b", "beta"), app("a", "Alpha again")]);
        let names: Vec<&str> = out.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "beta", "zed"]);
    }

    #[test]
    fn app_filter_serialises_snake_case() {
        let json = serde_json::to_string(&AppFilter { fullscreen_apps: true, skip_apps: vec!["a.b".into()], skip_mode: SkipMode::Cutout, cut_out_settings: true })
            .unwrap();
        assert_eq!(json, r#"{"fullscreen_apps":true,"skip_apps":["a.b"],"skip_mode":"cutout","cut_out_settings":true}"#);
    }
}
