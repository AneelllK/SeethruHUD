//! Starts the app's screensaver after the user has been idle for a while, and ends it on any input.
//!
//! macOS cannot run this app as the system screensaver (that needs a `.saver` bundle hosted by the sandboxed
//! legacyScreenSaver process, which has no access to the audio tap or Now Playing). The app therefore starts its own
//! screensaver mode, like a built-in saver would. Setting: `Persisted::idle_saver_min` (0 = off, the default).
//! Set the system screensaver to "Never" or to a longer time than this one.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::AppHandle;

use crate::mode::{self, Mode};

/// Whether the screensaver now running was started by this module (only then does input end it).
static STARTED_BY_IDLE: AtomicBool = AtomicBool::new(false);

/// Poll period for the idle time.
const POLL: Duration = Duration::from_secs(1);
/// Input within this many seconds counts as "the user is back".
const BACK_SECS: f64 = 1.0;
/// While something keeps the display awake, re-check the power assertions at most this often (a `pmset` call each).
const ASSERTION_CHECK_EVERY: u32 = 5;
/// Longest accepted setting, in minutes.
pub const MAX_MINUTES: u32 = 240;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    None,
    Start,
    Stop,
}

/// Pure decision. `threshold_secs == 0` means off. Starts only while the overlay is on (a user who switched the app
/// off does not want a saver) and nothing else keeps the display awake. Stops only a saver this module started, as
/// soon as there is input again.
pub fn decide(idle_secs: f64, threshold_secs: f64, mode: Mode, started_by_idle: bool, display_blocked: bool) -> Action {
    if started_by_idle {
        return if mode == Mode::Screensaver && idle_secs < BACK_SECS { Action::Stop } else { Action::None };
    }
    if threshold_secs <= 0.0 || idle_secs < threshold_secs || display_blocked {
        return Action::None;
    }
    match mode {
        Mode::Off | Mode::Screensaver => Action::None,
        _ => Action::Start,
    }
}

/// True when another process holds a "prevent display sleep" power assertion (a video, a call, a presentation).
/// `pmset -g assertions` lines look like `pid 123(Safari): [0x...] 00:10:01 PreventUserIdleDisplaySleep named: "..."`.
pub fn display_blocked(pmset_output: &str, own_pid: u32) -> bool {
    pmset_output.lines().any(|l| {
        let l = l.trim();
        if !(l.contains("PreventUserIdleDisplaySleep") || l.contains("NoDisplaySleepAssertion")) {
            return false;
        }
        match l.strip_prefix("pid ").and_then(|r| r.split(|c: char| !c.is_ascii_digit()).next()).and_then(|n| n.parse::<u32>().ok()) {
            Some(pid) => pid != own_pid,
            None => false, // summary lines ("PreventUserIdleDisplaySleep    1") carry no pid: ignore them
        }
    })
}

/// Seconds since the last keyboard, mouse or trackpad event (any input type, HID system state).
#[cfg(target_os = "macos")]
pub fn idle_seconds() -> f64 {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
    }
    // kCGEventSourceStateHIDSystemState = 1, kCGAnyInputEventType = ~0
    unsafe { CGEventSourceSecondsSinceLastEventType(1, u32::MAX) }
}

#[cfg(not(target_os = "macos"))]
pub fn idle_seconds() -> f64 {
    0.0
}

fn threshold_secs(app: &AppHandle) -> f64 {
    // Testing aid: AV_IDLE_TEST_SECS=<n> overrides the setting with a threshold in seconds.
    if let Some(s) = crate::test_env("AV_IDLE_TEST_SECS").ok().and_then(|v| v.parse::<f64>().ok()) {
        return s;
    }
    f64::from(mode::idle_saver_min(app)) * 60.0
}

/// Starts the idle watcher thread (call once from setup).
pub fn init(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut since_check = ASSERTION_CHECK_EVERY;
        let mut blocked = false;
        loop {
            std::thread::sleep(POLL);
            let threshold = threshold_secs(&app);
            let started = STARTED_BY_IDLE.load(Ordering::Relaxed);
            if threshold <= 0.0 && !started {
                continue; // off: nothing to do (cheap)
            }
            let cur = mode::current(&app);
            if started && cur != Mode::Screensaver {
                STARTED_BY_IDLE.store(false, Ordering::Relaxed); // the user left the saver some other way
                continue;
            }
            let idle = idle_seconds();
            if !started && idle >= threshold && threshold > 0.0 {
                since_check += 1;
                if since_check >= ASSERTION_CHECK_EVERY {
                    since_check = 0;
                    blocked = pmset_blocked();
                }
            }
            match decide(idle, threshold, cur, started, blocked) {
                Action::Start => {
                    println!("[idle] idle {idle:.0}s >= {threshold:.0}s: starting the screensaver");
                    if mode::toggle_saver(&app).is_ok() {
                        STARTED_BY_IDLE.store(true, Ordering::Relaxed);
                    }
                }
                Action::Stop => {
                    println!("[idle] input after the idle screensaver: leaving it");
                    STARTED_BY_IDLE.store(false, Ordering::Relaxed);
                    let _ = mode::toggle_saver(&app);
                }
                Action::None => {}
            }
        }
    });
}

fn pmset_blocked() -> bool {
    std::process::Command::new("/usr/bin/pmset")
        .args(["-g", "assertions"])
        .output()
        .map(|o| display_blocked(&String::from_utf8_lossy(&o.stdout), std::process::id()))
        .unwrap_or(false)
}

#[tauri::command]
pub fn get_idle_saver_min(app: AppHandle) -> u32 {
    mode::idle_saver_min(&app)
}

/// Persists the idle time in minutes (0 = off, clamped to `MAX_MINUTES`). Returns the stored value.
#[tauri::command]
pub fn set_idle_saver_min(app: AppHandle, minutes: u32) -> u32 {
    mode::set_idle_saver_min(&app, minutes.min(MAX_MINUTES))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn off_when_threshold_is_zero() {
        assert_eq!(decide(9999.0, 0.0, Mode::Lyrics, false, false), Action::None);
    }

    #[test]
    fn starts_after_the_threshold_only_while_the_overlay_is_on() {
        assert_eq!(decide(299.0, 300.0, Mode::Lyrics, false, false), Action::None);
        assert_eq!(decide(300.0, 300.0, Mode::Lyrics, false, false), Action::Start);
        assert_eq!(decide(900.0, 300.0, Mode::Off, false, false), Action::None);
        assert_eq!(decide(900.0, 300.0, Mode::Screensaver, false, false), Action::None);
    }

    #[test]
    fn does_not_start_while_the_display_is_held_awake() {
        assert_eq!(decide(900.0, 300.0, Mode::Lyrics, false, true), Action::None);
    }

    #[test]
    fn input_ends_only_a_saver_started_by_idle() {
        assert_eq!(decide(0.2, 300.0, Mode::Screensaver, true, false), Action::Stop);
        assert_eq!(decide(40.0, 300.0, Mode::Screensaver, true, false), Action::None);
        // a saver the user started by hand is never ended by input
        assert_eq!(decide(0.2, 300.0, Mode::Screensaver, false, false), Action::None);
        // the user already left the saver: nothing to stop
        assert_eq!(decide(0.2, 300.0, Mode::Lyrics, true, false), Action::None);
    }

    #[test]
    fn parses_pmset_assertions() {
        let out = "Assertion status system-wide:\n   PreventUserIdleDisplaySleep    1\n\nListed by owning process:\n   pid 321(Safari): [0x0001] 00:10:01 PreventUserIdleDisplaySleep named: \"Video Wake Lock\"\n   pid 100(caffeinate): [0x0002] 00:00:05 PreventUserIdleSystemSleep named: \"caffeinate\"\n";
        assert!(display_blocked(out, 999));
        assert!(!display_blocked(out, 321), "our own assertion never blocks");
        let none = "Assertion status system-wide:\n   PreventUserIdleDisplaySleep    0\n   pid 100(coreaudiod): [0x1] 00:01:00 PreventUserIdleSystemSleep named: \"x\"\n";
        assert!(!display_blocked(none, 1));
    }

    #[test]
    fn setting_defaults_off_and_old_state_loads() {
        assert_eq!(crate::mode::Persisted::default().idle_saver_min, 0);
        let p: crate::mode::Persisted = serde_json::from_str("{\"cover_dock\":false}").unwrap();
        assert_eq!(p.idle_saver_min, 0);
        let p: crate::mode::Persisted = serde_json::from_str("{\"idle_saver_min\":10}").unwrap();
        assert_eq!(p.idle_saver_min, 10);
    }
}
