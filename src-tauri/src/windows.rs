//! The optional click-through lyric HUD. It is declared in tauri.conf.json with
//! `create: false` and only exists while open: toggling it off destroys its
//! webview, so an idle app costs nothing for features that are switched off.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder};

use crate::display::{self, Target};

pub const HUD: &str = "hud";
/// Emitted to every window whenever one of the optional windows opens or closes.
pub const EVENT: &str = "window-toggled";

#[derive(Clone, Serialize)]
struct Toggled<'a> {
    label: &'a str,
    open: bool,
}

pub fn is_open(app: &AppHandle, label: &str) -> bool {
    app.get_webview_window(label).is_some()
}

/// Opens or closes a window. Returns whether it is open afterwards.
pub fn set_open(app: &AppHandle, label: &str, open: bool) -> tauri::Result<bool> {
    match (app.get_webview_window(label), open) {
        (Some(window), false) => window.destroy()?,
        (None, true) => create(app, label)?,
        _ => return Ok(open),
    }
    println!("[window] {label} {}", if open { "opened" } else { "closed" });
    let _ = app.emit(EVENT, Toggled { label, open });
    Ok(open)
}

fn create(app: &AppHandle, label: &str) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == label)
        .ok_or(tauri::Error::WindowNotFound)?;
    let mut builder = WebviewWindowBuilder::from_config(app, config)?;
    // Testing aid: AV_HUD_SETTINGS='{"visual":"aurora",...}' seeds the HUD settings store before load.
    if label == HUD {
        if let Ok(json) = crate::test_env("AV_HUD_SETTINGS") {
            if serde_json::from_str::<serde_json::Value>(&json).is_ok() {
                let lit = serde_json::to_string(&json).unwrap_or_default();
                builder = builder.initialization_script(&format!(
                    "try{{localStorage.setItem('audiovisualizer.hud.settings',{lit})}}catch(e){{}}"
                ));
            }
        }
        // Recording aid: AV_HUD_SEQUENCE='{"every":3.5,"steps":[{"barDepth":0.3},{"colors":{...}}]}' merges the next
        // step into the stored settings every `every` seconds (cycling) and fires the same `storage` event another
        // window's write would, so palettes, depth, span etc. change live during a take.
        if let Ok(raw) = crate::test_env("AV_HUD_SEQUENCE") {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                let ok = v.get("every").and_then(|e| e.as_f64()).is_some_and(|e| e >= 0.5)
                    && v.get("steps").and_then(|s| s.as_array()).is_some_and(|s| !s.is_empty());
                if ok {
                    let lit = serde_json::to_string(&v).unwrap_or_default();
                    builder = builder.initialization_script(&format!(
                        "(function(){{var q={lit},i=0,k='audiovisualizer.hud.settings';setInterval(function(){{try{{\
                         var c=JSON.parse(localStorage.getItem(k)||'{{}}'),s=q.steps[i++%q.steps.length];\
                         for(var x in s)c[x]=s[x];var n=JSON.stringify(c);localStorage.setItem(k,n);\
                         window.dispatchEvent(new StorageEvent('storage',{{key:k,newValue:n}}))}}catch(e){{}}}},q.every*1000)}})()"
                    ));
                }
            }
        }
        // Testing / recording aid: AV_DEMO=original|cc0 plays that bundled demo song (own lyrics) as if the
        // tour had started it, via the fresh localStorage demo flag the HUD reads on load (src/hud/demo.ts).
        if let Ok(track) = crate::test_env("AV_DEMO") {
            if track == "original" || track == "cc0" {
                builder = builder.initialization_script(&format!(
                    "try{{localStorage.setItem('audiovisualizer.tour.demo',JSON.stringify({{on:true,track:'{track}',ts:Date.now()}}))}}catch(e){{}}"
                ));
            }
        }
    }
    if label == HUD {
        apply_policy(app);
    }
    let window = builder.build()?;

    if label == HUD {
        // Mouse events fall through, except in screensaver mode (click to dismiss).
        window.set_ignore_cursor_events(crate::mode::click_through(app))?;
        // Cover the whole chosen display (primary by default) so subtitles can be placed anywhere.
        place(&window, display::target(app));
        apply_behavior(app);
    }
    Ok(())
}

/// Activation policy for the `fullscreen_apps` setting. macOS only lets a window of another app's full-screen Space
/// show for an *accessory* app (no Dock icon, not in Cmd-Tab): FullScreenAuxiliary alone is not enough for a regular
/// app, and a CanJoinAllSpaces window of an accessory app shows there with or without it. So the setting also picks
/// the policy: on = accessory (HUD shows over full-screen apps), off = regular (Dock icon, HUD hidden there).
/// Must run before the HUD window is created to take effect for it.
pub fn apply_policy(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let on = crate::mode::fullscreen_apps(app);
        let _ = app.run_on_main_thread(move || cover::set_policy(on));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Re-applies the full-screen policy after the setting changed. macOS fixes a window's full-screen-Space visibility
/// when it is created, so an open HUD is closed and reopened (same mode, same settings; a brief flicker).
pub fn reopen_for_policy(app: &AppHandle) {
    if !is_open(app, HUD) {
        apply_policy(app);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mode = crate::mode::current(&app);
        if set_open(&app, HUD, false).is_err() {
            return;
        }
        // The label is free again only once the old window is really gone.
        for _ in 0..20 {
            if !is_open(&app, HUD) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        if let Err(err) = crate::mode::apply(&app, mode) {
            eprintln!("[hud] could not reopen after the full-screen setting changed: {err}");
        }
    });
}

/// Applies the HUD's collection behaviour for the current `fullscreen_apps` setting (no-op when the HUD is not
/// open, or while the screensaver cover owns the behaviour; the cover restores the right one on release).
pub fn apply_behavior(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let Some(window) = app.get_webview_window(HUD) else { return };
        let on = crate::mode::fullscreen_apps(app);
        let w = window.clone();
        let _ = window.run_on_main_thread(move || cover::apply_behavior(&w, on));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Moves/resizes the HUD to cover `target`. On macOS this sets the NSWindow frame in points, which
/// avoids Tauri converting physical pixels with the scale of the monitor the window is *currently*
/// on (wrong when hopping between monitors of different scales).
fn place(window: &WebviewWindow, target: Option<Target>) {
    let Some(target) = target else { return };
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || cover::place(&w, &target));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let m = &target.monitor;
        let _ = window.set_position(tauri::PhysicalPosition::new(m.x, m.y));
        let _ = window.set_size(tauri::PhysicalSize::new(m.width, m.height));
    }
}

/// Re-places an open HUD after the display choice changed (keeps the cover level if it is active).
pub fn reposition(app: &AppHandle) {
    let Some(window) = app.get_webview_window(HUD) else { return };
    let target = display::target(app);
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Some(t) = &target {
                if cover::is_active() {
                    cover::apply(&w, true, Some(t));
                } else {
                    cover::place(&w, t);
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    place(&window, target);
}

#[tauri::command]
pub async fn toggle_window(app: AppHandle, label: String) -> Result<bool, String> {
    match label.as_str() {
        // Route through the mode so state stays consistent.
        HUD => crate::mode::toggle_hud(&app),
        _ => Err(format!("unknown window: {label}")),
    }
}

#[tauri::command]
pub fn open_windows(app: AppHandle) -> Vec<&'static str> {
    [HUD].into_iter().filter(|l| is_open(&app, l)).collect()
}

/// Raises the HUD above the Dock and menu bar (`on`) or restores the normal
/// floating level. No-op when the HUD is not open. Technique: NSWindow level
/// set to the screen-saver level plus a frame equal to the full screen frame.
pub fn set_cover(app: &AppHandle, on: bool) {
    let Some(window) = app.get_webview_window(HUD) else { return };
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        let target = display::target(app);
        let _ = window.run_on_main_thread(move || cover::apply(&w, on, target.as_ref()));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = on;
}

#[cfg(target_os = "macos")]
mod cover {
    use std::sync::Mutex;

    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScreen, NSWindow, NSWindowCollectionBehavior};
    use tauri::{Manager, WebviewWindow};

    use crate::display::{match_frame, ns_frame, Frame, Target};

    /// NSScreenSaverWindowLevel / CGShieldingWindowLevel-ish: above Dock and menu bar.
    const SCREEN_SAVER_LEVEL: isize = 1000;
    /// Saved (level, behaviour) from before covering; `Some` while covering.
    static SAVED: Mutex<Option<(isize, NSWindowCollectionBehavior)>> = Mutex::new(None);

    /// The HUD's resting collection behaviour. It joins every Space and stays put; with `fullscreen_apps` it is also
    /// an auxiliary window, which is what lets it show over another app's full-screen window.
    pub fn hud_behavior(fullscreen_apps: bool) -> NSWindowCollectionBehavior {
        let base = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle;
        if fullscreen_apps {
            base | NSWindowCollectionBehavior::FullScreenAuxiliary
        } else {
            base
        }
    }

    pub fn set_policy(fullscreen_apps: bool) {
        use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy as P};
        let Some(mtm) = MainThreadMarker::new() else { return };
        let want = if fullscreen_apps { P::Accessory } else { P::Regular };
        let app = NSApplication::sharedApplication(mtm);
        if app.activationPolicy() != want {
            let ok = app.setActivationPolicy(want);
            println!("[hud] activation policy {want:?} ok={ok}");
        }
    }

    /// Sets the resting behaviour (skipped while covering: the cover has its own and restores this on release).
    pub fn apply_behavior(window: &WebviewWindow, fullscreen_apps: bool) {
        if is_active() {
            return;
        }
        let Ok(ptr) = window.ns_window() else { return };
        // SAFETY: Tauri hands back a live NSWindow pointer; we are on the main thread.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        set_policy(fullscreen_apps);
        let want = hud_behavior(fullscreen_apps);
        let changed = ns.collectionBehavior() != want;
        ns.setCollectionBehavior(want);
        if changed && ns.isVisible() {
            // The window server only re-reads the Space tags when the window is ordered in again.
            ns.orderOut(None);
            ns.orderFrontRegardless();
        }
        println!(
            "[hud] collection behaviour fullscreen_apps={fullscreen_apps} bits={:#x} level={} frame={:?}",
            ns.collectionBehavior().0,
            ns.level(),
            ns.frame()
        );
    }

    pub fn is_active() -> bool {
        SAVED.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    /// Sets the window frame to the full frame of the NSScreen matching `target` (NSScreen frames are
    /// points with a bottom-left origin; Tauri monitors are physical pixels with a top-left origin, so
    /// the expected frame is converted with `ns_frame` and matched). If no NSScreen matches, the
    /// converted frame is used as is.
    fn fit(mtm: MainThreadMarker, ns: &NSWindow, target: &Target) {
        let want = ns_frame(&target.monitor, &target.primary);
        let frames: Vec<Frame> = NSScreen::screens(mtm)
            .iter()
            .map(|s| {
                let f = s.frame();
                Frame { x: f.origin.x, y: f.origin.y, w: f.size.width, h: f.size.height }
            })
            .collect();
        let chosen = match match_frame(&frames, want, 2.0) {
            Some(i) => frames[i],
            None => {
                eprintln!("[display] no NSScreen matches {:?}; using converted frame", target.monitor.id());
                want
            }
        };
        // Full frame (menu bar, notch and Dock areas), not visibleFrame.
        let mut rect = ns.frame();
        rect.origin.x = chosen.x;
        rect.origin.y = chosen.y;
        rect.size.width = chosen.w;
        rect.size.height = chosen.h;
        ns.setFrame_display(rect, true);
    }

    /// Places the (non-covering) HUD on `target`.
    pub fn place(window: &WebviewWindow, target: &Target) {
        let Ok(ptr) = window.ns_window() else { return };
        let Some(mtm) = MainThreadMarker::new() else { return };
        // SAFETY: Tauri hands back a live NSWindow pointer; we are on the main thread.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        fit(mtm, ns, target);
        println!("[hud] placed frame={:?}", ns.frame());
    }

    pub fn apply(window: &WebviewWindow, on: bool, target: Option<&Target>) {
        let Ok(ptr) = window.ns_window() else { return };
        let Some(mtm) = MainThreadMarker::new() else { return };
        // SAFETY: Tauri hands back a live NSWindow pointer; we are on the main thread.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        let mut saved = SAVED.lock().unwrap_or_else(|e| e.into_inner());
        if on {
            if saved.is_none() {
                *saved = Some((ns.level(), ns.collectionBehavior()));
            }
            ns.setLevel(SCREEN_SAVER_LEVEL);
            ns.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::Stationary
                    | NSWindowCollectionBehavior::FullScreenAuxiliary,
            );
            match target {
                Some(t) => fit(mtm, ns, t),
                None => {
                    if let Some(screen) = NSScreen::screens(mtm).firstObject() {
                        ns.setFrame_display(screen.frame(), true);
                    }
                }
            }
            ns.orderFrontRegardless();
            println!("[mode] screensaver cover_dock=true level={}", ns.level());
        } else if let Some((level, behavior)) = saved.take() {
            ns.setLevel(level);
            // Not the saved mask: the setting may have changed while covering.
            let _ = behavior;
            ns.setCollectionBehavior(hud_behavior(crate::mode::fullscreen_apps(&window.app_handle())));
            if let Some(t) = target {
                fit(mtm, ns, t); // back on the chosen monitor, not necessarily the primary
            }
            println!("[mode] cover_dock released level={}", ns.level());
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use objc2_app_kit::NSWindowCollectionBehavior as B;

    use super::cover::hud_behavior;

    #[test]
    fn hud_behavior_follows_the_setting() {
        let on = hud_behavior(true);
        let off = hud_behavior(false);
        for flag in [B::CanJoinAllSpaces, B::Stationary, B::IgnoresCycle] {
            assert!(on.contains(flag) && off.contains(flag));
        }
        assert!(on.contains(B::FullScreenAuxiliary));
        assert!(!off.contains(B::FullScreenAuxiliary));
        assert!(!on.contains(B::MoveToActiveSpace), "never combined with CanJoinAllSpaces");
    }
}
