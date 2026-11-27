//! Which monitor the HUD covers. The choice is persisted in its own
//! `display.json` (app config dir), separate from mode.rs's state.json. `None`
//! means "Primary display". A saved monitor that is not connected falls back to
//! the primary for now, but the choice is kept and applies again once it returns.
//!
//! Monitor ids are `"<name>|<x>,<y>|<w>x<h>"` (Tauri physical pixels, top-left
//! origin). Matching is exact first, then tolerant of the monitor having been
//! rearranged or its resolution changed (see [`resolve`]).

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// A monitor as Tauri reports it (physical pixels, top-left origin).
#[derive(Clone, Debug, PartialEq)]
pub struct MonitorInfo {
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

impl MonitorInfo {
    pub fn id(&self) -> String {
        format!("{}|{},{}|{}x{}", self.name, self.x, self.y, self.width, self.height)
    }
}

/// The monitor the HUD should use, plus the primary (needed to convert to NSScreen coordinates).
#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub monitor: MonitorInfo,
    pub primary: MonitorInfo,
}

// ---- Pure logic ----------------------------------------------------------------

/// Splits an id into (name, x, y, w, h). The name may itself contain `|`.
fn parse_id(id: &str) -> Option<(&str, i32, i32, u32, u32)> {
    let mut parts = id.rsplitn(3, '|');
    let size = parts.next()?;
    let pos = parts.next()?;
    let name = parts.next()?;
    let (x, y) = pos.split_once(',')?;
    let (w, h) = size.split_once('x')?;
    Some((name, x.parse().ok()?, y.parse().ok()?, w.parse().ok()?, h.parse().ok()?))
}

/// Index of the monitor a saved id refers to, or `None` if it is not connected.
/// Order: exact id; same name + size (rearranged); same name + position (resolution
/// changed); a unique monitor with that name. Ambiguous matches are rejected.
pub fn resolve(saved: &str, monitors: &[MonitorInfo]) -> Option<usize> {
    if let Some(i) = monitors.iter().position(|m| m.id() == saved) {
        return Some(i);
    }
    let (name, x, y, w, h) = parse_id(saved)?;
    let unique = |pred: &dyn Fn(&MonitorInfo) -> bool| {
        let mut hits = monitors.iter().enumerate().filter(|(_, m)| m.name == name && pred(m));
        match (hits.next(), hits.next()) {
            (Some((i, _)), None) => Some(i),
            _ => None,
        }
    };
    unique(&|m| m.width == w && m.height == h)
        .or_else(|| unique(&|m| m.x == x && m.y == y))
        .or_else(|| unique(&|_| true))
}

/// The monitor to use: the saved one if connected, else the primary (else the first).
pub fn pick(saved: Option<&str>, monitors: &[MonitorInfo], primary: Option<usize>) -> Option<usize> {
    saved
        .and_then(|s| resolve(s, monitors))
        .or(primary.filter(|&i| i < monitors.len()))
        .or(if monitors.is_empty() { None } else { Some(0) })
}

/// A rectangle in AppKit points: origin at the bottom-left of the primary screen.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Converts a Tauri monitor (physical px, top-left origin, anchored at the primary's
/// top-left) to its NSScreen frame (points, bottom-left origin). Position and size are
/// divided by the monitor's own scale factor, which is how tao produces them.
pub fn ns_frame(monitor: &MonitorInfo, primary: &MonitorInfo) -> Frame {
    let s = if monitor.scale > 0.0 { monitor.scale } else { 1.0 };
    let ps = if primary.scale > 0.0 { primary.scale } else { 1.0 };
    let h = monitor.height as f64 / s;
    let primary_h = primary.height as f64 / ps;
    Frame { x: monitor.x as f64 / s, y: primary_h - monitor.y as f64 / s - h, w: monitor.width as f64 / s, h }
}

/// Index of the frame that matches `target` within `tolerance` points.
pub fn match_frame(frames: &[Frame], target: Frame, tolerance: f64) -> Option<usize> {
    frames.iter().position(|f| {
        (f.x - target.x).abs() <= tolerance
            && (f.y - target.y).abs() <= tolerance
            && (f.w - target.w).abs() <= tolerance
            && (f.h - target.h).abs() <= tolerance
    })
}

#[derive(Serialize, Deserialize, Default, PartialEq, Debug)]
struct Persisted {
    #[serde(default)]
    display: Option<String>,
}

fn parse_persisted(raw: &str) -> Option<String> {
    serde_json::from_str::<Persisted>(raw).ok().and_then(|p| p.display).filter(|s| !s.is_empty())
}

// ---- Persistence ---------------------------------------------------------------

struct Store {
    path: Option<PathBuf>,
    display: Option<String>,
}

/// `None` until first use (loaded lazily so setup code need not know about this module).
static STORE: Mutex<Option<Store>> = Mutex::new(None);

fn with_store<R>(app: &AppHandle, f: impl FnOnce(&mut Store) -> R) -> R {
    let mut guard = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let store = guard.get_or_insert_with(|| {
        let path = app.path().app_config_dir().ok().map(|d| d.join("display.json"));
        let display = path.as_ref().and_then(|p| std::fs::read_to_string(p).ok()).and_then(|raw| parse_persisted(&raw));
        Store { path, display }
    });
    f(store)
}

/// The saved choice (kept even while that monitor is disconnected).
pub fn selected(app: &AppHandle) -> Option<String> {
    with_store(app, |s| s.display.clone())
}

fn store_choice(app: &AppHandle, id: Option<String>) {
    with_store(app, |s| {
        s.display = id;
        let Some(path) = &s.path else { return };
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        match serde_json::to_string_pretty(&Persisted { display: s.display.clone() }) {
            Ok(json) => {
                if let Err(err) = std::fs::write(path, json) {
                    eprintln!("[display] could not save display.json: {err}");
                }
            }
            Err(err) => eprintln!("[display] could not serialise display.json: {err}"),
        }
    });
}

// ---- Monitors ------------------------------------------------------------------

fn to_info(m: &tauri::Monitor) -> MonitorInfo {
    MonitorInfo {
        name: m.name().cloned().unwrap_or_default(),
        x: m.position().x,
        y: m.position().y,
        width: m.size().width,
        height: m.size().height,
        scale: m.scale_factor(),
    }
}

/// Connected monitors and the index of the primary one.
fn monitors(app: &AppHandle) -> (Vec<MonitorInfo>, Option<usize>) {
    let list: Vec<MonitorInfo> = app.available_monitors().unwrap_or_default().iter().map(to_info).collect();
    let primary = app.primary_monitor().ok().flatten().map(|m| to_info(&m));
    let primary_idx = primary.and_then(|p| list.iter().position(|m| *m == p)).or(if list.is_empty() { None } else { Some(0) });
    (list, primary_idx)
}

/// The monitor the HUD should cover right now (with the primary for coordinate conversion).
pub fn target(app: &AppHandle) -> Option<Target> {
    let (list, primary) = monitors(app);
    let idx = pick(selected(app).as_deref(), &list, primary)?;
    let primary = list.get(primary.unwrap_or(0))?.clone();
    Some(Target { monitor: list.get(idx)?.clone(), primary })
}

// ---- Commands ------------------------------------------------------------------

#[derive(Serialize)]
pub struct DisplayInfo {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub scale: f64,
    pub is_primary: bool,
    /// True for the monitor explicitly chosen by the user (false for all when "Primary display" is chosen
    /// or the chosen monitor is not connected).
    pub is_selected: bool,
}

fn build_list(app: &AppHandle) -> Vec<DisplayInfo> {
    let (list, primary) = monitors(app);
    let chosen = selected(app).and_then(|s| resolve(&s, &list));
    list.iter()
        .enumerate()
        .map(|(i, m)| DisplayInfo {
            id: m.id(),
            name: if m.name.is_empty() { format!("Display {}", i + 1) } else { m.name.clone() },
            width: m.width,
            height: m.height,
            x: m.x,
            y: m.y,
            scale: m.scale,
            is_primary: Some(i) == primary,
            is_selected: Some(i) == chosen,
        })
        .collect()
}

#[tauri::command]
pub fn list_displays(app: AppHandle) -> Vec<DisplayInfo> {
    build_list(&app)
}

/// The saved choice (id), or null for "Primary display". Returned even if that monitor is disconnected.
#[tauri::command]
pub fn get_display(app: AppHandle) -> Option<String> {
    selected(&app)
}

/// Saves the choice (null = primary), moves an open HUD there, and returns the fresh list.
#[tauri::command]
pub fn set_display(app: AppHandle, id: Option<String>) -> Vec<DisplayInfo> {
    store_choice(&app, id.filter(|s| !s.is_empty()));
    println!("[display] selected {:?}", selected(&app));
    crate::windows::reposition(&app);
    build_list(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon(name: &str, x: i32, y: i32, w: u32, h: u32, scale: f64) -> MonitorInfo {
        MonitorInfo { name: name.into(), x, y, width: w, height: h, scale }
    }

    fn two() -> Vec<MonitorInfo> {
        vec![mon("Built-in", 0, 0, 3024, 1964, 2.0), mon("DELL U2720Q", 3024, -400, 3840, 2160, 2.0)]
    }

    #[test]
    fn id_roundtrip_with_pipe_in_name() {
        let m = mon("A|B", -1920, 5, 1920, 1080, 1.0);
        assert_eq!(m.id(), "A|B|-1920,5|1920x1080");
        assert_eq!(parse_id(&m.id()), Some(("A|B", -1920, 5, 1920, 1080)));
        assert_eq!(parse_id("garbage"), None);
    }

    #[test]
    fn resolves_exact_match() {
        let l = two();
        assert_eq!(resolve(&l[1].id(), &l), Some(1));
    }

    #[test]
    fn resolves_after_rearrange_or_resolution_change() {
        let l = two();
        assert_eq!(resolve("DELL U2720Q|-3840,0|3840x2160", &l), Some(1)); // moved
        assert_eq!(resolve("DELL U2720Q|3024,-400|2560x1440", &l), Some(1)); // resolution changed
        assert_eq!(resolve("DELL U2720Q|9,9|1x1", &l), Some(1)); // unique by name
    }

    #[test]
    fn identical_names_are_told_apart_by_position_and_never_guessed() {
        let l = vec![mon("LG", 0, 0, 1920, 1080, 1.0), mon("LG", 1920, 0, 1920, 1080, 1.0)];
        assert_eq!(resolve(&l[1].id(), &l), Some(1));
        // Same name and size but neither position matches: ambiguous, so not connected.
        assert_eq!(resolve("LG|5000,0|1920x1080", &l), None);
    }

    #[test]
    fn disconnected_monitor_does_not_resolve() {
        assert_eq!(resolve("Projector|0,0|1280x720", &two()), None);
        assert_eq!(resolve("", &two()), None);
    }

    #[test]
    fn pick_falls_back_to_primary_then_first() {
        let l = two();
        assert_eq!(pick(None, &l, Some(0)), Some(0));
        assert_eq!(pick(Some(&l[1].id()), &l, Some(0)), Some(1));
        assert_eq!(pick(Some("Gone|0,0|1x1"), &l, Some(0)), Some(0));
        assert_eq!(pick(None, &l, None), Some(0));
        assert_eq!(pick(None, &l, Some(7)), Some(0));
        assert_eq!(pick(Some("x|0,0|1x1"), &[], None), None);
    }

    #[test]
    fn ns_frame_primary_is_at_origin() {
        let l = two();
        assert_eq!(ns_frame(&l[0], &l[0]), Frame { x: 0.0, y: 0.0, w: 1512.0, h: 982.0 });
    }

    #[test]
    fn ns_frame_flips_y_for_secondary_above_and_below() {
        let l = two();
        // Secondary top is 200 pt above the primary's top; it is 1080 pt tall, primary 982 pt tall.
        // AppKit y = 982 - (-200) - 1080 = 102.
        assert_eq!(ns_frame(&l[1], &l[0]), Frame { x: 1512.0, y: 102.0, w: 1920.0, h: 1080.0 });
        // A monitor below the primary gets a negative AppKit y.
        let below = mon("Below", 0, 1964, 1920, 1080, 1.0);
        assert_eq!(ns_frame(&below, &l[0]), Frame { x: 0.0, y: 982.0 - 1964.0 - 1080.0, w: 1920.0, h: 1080.0 });
    }

    #[test]
    fn ns_frame_uses_each_monitors_own_scale() {
        let primary = mon("P", 0, 0, 2880, 1800, 2.0); // 1440x900 pt
        // tao reports position as logical origin * the monitor's own scale: 1440 pt * 1.0 = 1440 px.
        let ext = mon("E", 1440, 0, 1920, 1080, 1.0);
        let f = ns_frame(&ext, &primary);
        assert_eq!(f, Frame { x: 1440.0, y: 900.0 - 1080.0, w: 1920.0, h: 1080.0 });
    }

    #[test]
    fn match_frame_finds_with_tolerance() {
        let frames = [Frame { x: 0.0, y: 0.0, w: 1512.0, h: 982.0 }, Frame { x: 1512.0, y: 102.0, w: 1920.0, h: 1080.0 }];
        let t = Frame { x: 1512.4, y: 101.7, w: 1920.0, h: 1080.0 };
        assert_eq!(match_frame(&frames, t, 1.0), Some(1));
        assert_eq!(match_frame(&frames, Frame { x: 50.0, ..t }, 1.0), None);
    }

    #[test]
    fn persisted_parsing_is_lenient() {
        assert_eq!(parse_persisted(r#"{"display":"A|0,0|1x1"}"#), Some("A|0,0|1x1".into()));
        assert_eq!(parse_persisted(r#"{"display":null}"#), None);
        assert_eq!(parse_persisted(r#"{"display":""}"#), None);
        assert_eq!(parse_persisted("{}"), None);
        assert_eq!(parse_persisted("not json"), None);
        let json = serde_json::to_string(&Persisted { display: Some("x".into()) }).unwrap();
        assert_eq!(parse_persisted(&json), Some("x".into()));
    }
}
