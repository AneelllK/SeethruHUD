//! App mode state machine (`off` / `lyrics` / `screensaver`), its
//! persistence, and the configurable global shortcut that toggles it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::{music, windows};

pub const EVENT: &str = "mode-changed";
pub const DEFAULT_ACCELERATOR: &str = "Ctrl+Alt+Cmd+L";

/// Defaults shipped before the Chrome-clashing ones above. A persisted value
/// exactly equal to one of these is migrated to the current default.
const LEGACY_DEFAULTS: [(&str, &str, &str); 4] = [
    ("hud", "CmdOrCtrl+Shift+L", DEFAULT_ACCELERATOR),
    ("lyrics", "Ctrl+Alt+Y", "Ctrl+Alt+Cmd+Y"),
    ("bars", "Ctrl+Alt+B", "Ctrl+Alt+Cmd+B"),
    ("nebula", "Ctrl+Alt+N", "Ctrl+Alt+Cmd+N"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Off,
    /// Legacy persisted/incoming "ambient" maps here (visuals are a frontend setting now).
    #[serde(alias = "ambient")]
    Lyrics,
    Screensaver,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Off => "off",
            Mode::Lyrics => "lyrics",
            Mode::Screensaver => "screensaver",
        }
    }

    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "off" => Ok(Mode::Off),
            "lyrics" | "ambient" => Ok(Mode::Lyrics),
            "screensaver" => Ok(Mode::Screensaver),
            other => Err(format!("unknown mode: {other}")),
        }
    }
}

/// "nebula" is the Visualization toggle (id kept so saved state.json keeps working); "effects" toggles the particle effect.
pub const ACTIONS: [&str; 6] = ["hud", "saver", "lyrics", "bars", "nebula", "effects"];
pub const FEATURES: [&str; 4] = ["lyrics", "bars", "nebula", "effects"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ShortcutCfg {
    pub enabled: bool,
    pub accelerator: String,
}

impl ShortcutCfg {
    fn new(accelerator: &str) -> Self {
        Self { enabled: true, accelerator: accelerator.to_owned() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Shortcuts {
    pub hud: ShortcutCfg,
    pub saver: ShortcutCfg,
    pub lyrics: ShortcutCfg,
    pub bars: ShortcutCfg,
    pub nebula: ShortcutCfg,
    pub effects: ShortcutCfg,
}

impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            hud: ShortcutCfg::new(DEFAULT_ACCELERATOR),
            saver: ShortcutCfg::new("Ctrl+Alt+Cmd+S"),
            lyrics: ShortcutCfg::new("Ctrl+Alt+Cmd+Y"),
            bars: ShortcutCfg::new("Ctrl+Alt+Cmd+B"),
            nebula: ShortcutCfg::new("Ctrl+Alt+Cmd+N"),
            effects: ShortcutCfg::new("Ctrl+Alt+Cmd+E"),
        }
    }
}

impl Shortcuts {
    pub fn get(&self, action: &str) -> Option<&ShortcutCfg> {
        match action {
            "hud" => Some(&self.hud),
            "saver" => Some(&self.saver),
            "lyrics" => Some(&self.lyrics),
            "bars" => Some(&self.bars),
            "nebula" => Some(&self.nebula),
            "effects" => Some(&self.effects),
            _ => None,
        }
    }

    pub fn get_mut(&mut self, action: &str) -> Option<&mut ShortcutCfg> {
        match action {
            "hud" => Some(&mut self.hud),
            "saver" => Some(&mut self.saver),
            "lyrics" => Some(&mut self.lyrics),
            "bars" => Some(&mut self.bars),
            "nebula" => Some(&mut self.nebula),
            "effects" => Some(&mut self.effects),
            _ => None,
        }
    }

    /// Another action whose ENABLED accelerator equals `accelerator`.
    pub fn conflict(&self, action: &str, accelerator: &str) -> Option<&'static str> {
        let wanted: Shortcut = accelerator.parse().ok()?;
        ACTIONS.iter().copied().find(|other| {
            *other != action
                && self.get(other).is_some_and(|c| {
                    c.enabled && c.accelerator.parse::<Shortcut>().is_ok_and(|s| s == wanted)
                })
        })
    }
}

/// How the skip list acts (see `appfilter.rs`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SkipMode {
    /// The overlay is cut out only where the skipped apps' visible windows are.
    #[default]
    Cutout,
    /// The whole overlay is hidden while a skipped app is the frontmost app.
    HideAll,
}

/// An unknown value falls back to the default for this field only (a plain derive would fail the whole state.json).
impl<'de> Deserialize<'de> for SkipMode {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = serde_json::Value::deserialize(d)?;
        Ok(v.as_str().and_then(SkipMode::parse).unwrap_or_default())
    }
}

impl SkipMode {
    pub fn as_str(self) -> &'static str {
        match self {
            SkipMode::Cutout => "cutout",
            SkipMode::HideAll => "hide_all",
        }
    }
    pub fn parse(s: &str) -> Option<SkipMode> {
        match s {
            "cutout" => Some(SkipMode::Cutout),
            "hide_all" => Some(SkipMode::HideAll),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Persisted {
    pub mode: Mode,
    pub last_active_mode: Mode,
    pub shortcuts: Shortcuts,
    /// Legacy single-shortcut fields: read for migration, never written.
    #[serde(skip_serializing)]
    pub shortcut_enabled: Option<bool>,
    #[serde(skip_serializing)]
    pub shortcut_accelerator: Option<String>,
    /// Screensaver covers the Dock and menu bar.
    pub cover_dock: bool,
    /// The guided tour was shown (or skipped). A fresh install (no state.json) starts false; an existing state.json
    /// that lacks the field counts as seen (see `load`), so installs from before the tour never get it unasked.
    pub tour_seen: bool,
    /// Show the HUD over other apps' full-screen windows (collection behaviour FullScreenAuxiliary). Default on.
    pub fullscreen_apps: bool,
    /// Bundle ids of apps that hide the HUD while they are the frontmost app. Kept deduped and sorted.
    pub skip_apps: Vec<String>,
    /// What the skip list does: cut the overlay out behind the skipped apps' windows (default) or hide it entirely
    /// while one of them is frontmost. Old state.json files lack the field and get the default.
    pub skip_mode: SkipMode,
    /// Start the screensaver after this many minutes without input (0 = off, the default). See `idle.rs`.
    pub idle_saver_min: u32,
    /// Cut the overlay out behind this app's own Settings window, so settings stay easy to read and change. Default on
    /// (old state files without the field get it on too).
    pub cut_out_settings: bool,
}

impl Default for Persisted {
    fn default() -> Self {
        Self {
            mode: Mode::Off,
            last_active_mode: Mode::Lyrics,
            shortcuts: Shortcuts::default(),
            shortcut_enabled: None,
            shortcut_accelerator: None,
            cover_dock: true,
            tour_seen: false,
            fullscreen_apps: true,
            skip_apps: Vec::new(),
            skip_mode: SkipMode::Cutout,
            idle_saver_min: 0,
            cut_out_settings: true,
        }
    }
}

impl Persisted {
    /// Tolerates empty/corrupt input by falling back to defaults.
    #[cfg(test)]
    pub fn from_json(raw: &str) -> Self {
        Self::load(raw).0
    }

    /// Like `from_json`, also reporting whether any accelerator was migrated
    /// (so the caller can persist the upgraded state).
    pub fn load(raw: &str) -> (Self, bool) {
        let mut p: Self = serde_json::from_str(raw).unwrap_or_default();
        // The overlay toggle only restores lyrics (the screensaver has its own toggle).
        if p.last_active_mode != Mode::Lyrics {
            p.last_active_mode = Mode::Lyrics;
        }
        // Migrate the old hud-only fields (only when no new-style hud entry exists).
        if !raw.contains("\"shortcuts\"") {
            if let Some(e) = p.shortcut_enabled {
                p.shortcuts.hud.enabled = e;
            }
            if let Some(a) = p.shortcut_accelerator.clone() {
                p.shortcuts.hud.accelerator = a;
            }
        }
        p.shortcut_enabled = None;
        p.shortcut_accelerator = None;
        // An existing state file from before the tour: never show it automatically.
        if !has_tour_seen_field(raw) {
            p.tour_seen = serde_json::from_str::<serde_json::Value>(raw).is_ok_and(|v| v.is_object());
        }
        let migrated = p.migrate_legacy_defaults();
        (p, migrated)
    }

    /// Replaces an accelerator that is exactly its old default with the new one,
    /// keeping the enabled flag. Custom values are left alone.
    fn migrate_legacy_defaults(&mut self) -> bool {
        let mut changed = false;
        for (action, old, new) in LEGACY_DEFAULTS {
            if let Some(cfg) = self.shortcuts.get_mut(action) {
                if cfg.accelerator == old {
                    cfg.accelerator = new.to_owned();
                    changed = true;
                }
            }
        }
        changed
    }
}

/// True when `raw` is a JSON object that carries the `tour_seen` key.
fn has_tour_seen_field(raw: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| v.as_object().map(|o| o.contains_key("tour_seen")))
        .unwrap_or(false)
}

#[derive(Default)]
struct Inner {
    data: Persisted,
    path: Option<PathBuf>,
    registered: HashMap<&'static str, Shortcut>,
    /// Mode to return to when the screensaver is toggled off (not persisted).
    before_saver: Option<Mode>,
    /// Feature the HUD should switch ON once it has loaded (a feature shortcut pressed while off).
    pending_feature: Option<&'static str>,
}

#[derive(Default)]
pub struct ModeState(Mutex<Inner>);

impl ModeState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn save(inner: &Inner) {
    let Some(path) = &inner.path else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    match serde_json::to_string_pretty(&inner.data) {
        Ok(json) => {
            if let Err(err) = std::fs::write(path, json) {
                eprintln!("[mode] could not save state: {err}");
            }
        }
        Err(err) => eprintln!("[mode] could not serialise state: {err}"),
    }
}

fn state(app: &AppHandle) -> State<'_, ModeState> {
    app.state::<ModeState>()
}

pub fn current(app: &AppHandle) -> Mode {
    state(app).lock().data.mode
}

/// Whether the guided tour was already shown (see `Persisted::tour_seen`).
pub fn tour_seen(app: &AppHandle) -> bool {
    match app.try_state::<ModeState>() {
        Some(s) => s.lock().data.tour_seen,
        None => true,
    }
}

/// Persists the tour flag. Returns the stored value.
pub fn set_tour_seen(app: &AppHandle, seen: bool) -> bool {
    let st = state(app);
    let mut inner = st.lock();
    inner.data.tour_seen = seen;
    save(&inner);
    seen
}

/// Whether the HUD may show over other apps' full-screen windows (see `Persisted::fullscreen_apps`).
pub fn fullscreen_apps(app: &AppHandle) -> bool {
    match app.try_state::<ModeState>() {
        Some(s) => s.lock().data.fullscreen_apps,
        None => true,
    }
}

/// Persists the full-screen flag. Returns the stored value.
pub fn set_fullscreen_apps(app: &AppHandle, enabled: bool) -> bool {
    let st = state(app);
    let mut inner = st.lock();
    inner.data.fullscreen_apps = enabled;
    save(&inner);
    enabled
}

/// Bundle ids that hide the HUD while frontmost (empty when the state is not loaded yet).
pub fn skip_apps(app: &AppHandle) -> Vec<String> {
    match app.try_state::<ModeState>() {
        Some(s) => s.lock().data.skip_apps.clone(),
        None => Vec::new(),
    }
}

/// Persists the skip list, deduped and sorted. Returns the stored list.
pub fn set_skip_apps(app: &AppHandle, ids: Vec<String>) -> Vec<String> {
    let st = state(app);
    let mut inner = st.lock();
    inner.data.skip_apps = normalize_ids(ids);
    save(&inner);
    inner.data.skip_apps.clone()
}

/// The skip list's mode (cut-out is the default).
pub fn skip_mode(app: &AppHandle) -> SkipMode {
    match app.try_state::<ModeState>() {
        Some(s) => s.lock().data.skip_mode,
        None => SkipMode::Cutout,
    }
}

/// Persists the skip-list mode. Returns the stored value.
pub fn set_skip_mode(app: &AppHandle, m: SkipMode) -> SkipMode {
    let st = state(app);
    let mut inner = st.lock();
    inner.data.skip_mode = m;
    save(&inner);
    m
}

/// Minutes of inactivity before the screensaver starts by itself (0 = off).
pub fn idle_saver_min(app: &AppHandle) -> u32 {
    match app.try_state::<ModeState>() {
        Some(s) => s.lock().data.idle_saver_min,
        None => 0,
    }
}

pub fn cut_out_settings(app: &AppHandle) -> bool {
    match app.try_state::<ModeState>() {
        Some(s) => s.lock().data.cut_out_settings,
        None => true,
    }
}

/// Persists the Settings-window cut-out flag. Returns the stored value.
pub fn set_cut_out_settings(app: &AppHandle, on: bool) -> bool {
    let st = state(app);
    let mut inner = st.lock();
    inner.data.cut_out_settings = on;
    save(&inner);
    on
}

/// Persists the idle-saver minutes. Returns the stored value.
pub fn set_idle_saver_min(app: &AppHandle, minutes: u32) -> u32 {
    let st = state(app);
    let mut inner = st.lock();
    inner.data.idle_saver_min = minutes;
    save(&inner);
    minutes
}

/// Trims, drops blanks, dedupes and sorts bundle ids.
fn normalize_ids(ids: Vec<String>) -> Vec<String> {
    let mut ids: Vec<String> = ids.into_iter().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()).collect();
    ids.sort();
    ids.dedup();
    ids
}

/// Whether the HUD should let mouse events fall through.
pub fn click_through(app: &AppHandle) -> bool {
    match app.try_state::<ModeState>() {
        Some(s) => s.lock().data.mode != Mode::Screensaver,
        None => true,
    }
}

/// Changes mode, applies it to windows/poller, persists and announces it.
pub fn apply(app: &AppHandle, mode: Mode) -> Result<Mode, String> {
    {
        let st = state(app);
        let mut inner = st.lock();
        let prev = inner.data.mode;
        inner.data.mode = mode;
        // The overlay toggle restores lyrics; the screensaver has its own toggle.
        if mode == Mode::Lyrics {
            inner.data.last_active_mode = mode;
        }
        if mode == Mode::Screensaver && prev != Mode::Screensaver {
            inner.before_saver = Some(prev);
        } else if mode != Mode::Screensaver {
            inner.before_saver = None;
        }
        save(&inner);
    }
    apply_windows(app, mode)?;
    println!("[mode] {}", mode.as_str());
    let _ = app.emit(EVENT, serde_json::json!({ "mode": mode.as_str() }));
    Ok(mode)
}

fn apply_windows(app: &AppHandle, mode: Mode) -> Result<(), String> {
    if mode == Mode::Off {
        music::set_paused(true);
        windows::set_open(app, windows::HUD, false).map_err(|e| e.to_string())?;
    } else {
        music::set_paused(false);
        windows::set_open(app, windows::HUD, true).map_err(|e| e.to_string())?;
        if let Some(hud) = app.get_webview_window(windows::HUD) {
            hud.set_ignore_cursor_events(mode != Mode::Screensaver)
                .map_err(|e| e.to_string())?;
        }
    }
    windows::set_cover(app, cover_wanted(app));
    crate::appfilter::refresh(app);
    Ok(())
}

fn cover_wanted(app: &AppHandle) -> bool {
    let st = state(app);
    let inner = st.lock();
    inner.data.mode == Mode::Screensaver && inner.data.cover_dock
}

/// Toggles between off and the last active mode. Returns whether the HUD is on.
pub fn toggle_hud(app: &AppHandle) -> Result<bool, String> {
    let (cur, last) = {
        let st = state(app);
        let inner = st.lock();
        (inner.data.mode, inner.data.last_active_mode)
    };
    let next = if cur == Mode::Off { last } else { Mode::Off };
    Ok(apply(app, next)? != Mode::Off)
}

/// Screensaver on (remembering the current mode) or off (back to that mode, lyrics by default).
pub fn toggle_saver(app: &AppHandle) -> Result<Mode, String> {
    let (cur, back) = {
        let st = state(app);
        let inner = st.lock();
        (inner.data.mode, inner.before_saver)
    };
    let next = if cur == Mode::Screensaver { back.unwrap_or(Mode::Lyrics) } else { Mode::Screensaver };
    apply(app, next)
}

/// Mode at app launch: always Lyrics; `AV_OPEN=saver|off` override it for testing.
pub fn launch_mode(open_env: &str) -> Mode {
    if open_env.split(',').any(|l| l.trim() == "saver") {
        // Testing aid: AV_OPEN=saver starts straight in screensaver mode.
        Mode::Screensaver
    } else if open_env.split(',').any(|l| l.trim() == windows::HUD) {
        Mode::Lyrics
    } else if open_env.split(',').any(|l| l.trim() == "off") {
        // Testing aid: AV_OPEN=off starts with nothing on screen.
        Mode::Off
    } else {
        Mode::Lyrics
    }
}

/// Called once from setup: loads state, registers the shortcut, applies the mode.
pub fn init(app: &AppHandle) {
    let path = app.path().app_config_dir().ok().map(|d| d.join("state.json"));
    let (mut data, migrated) = path
        .as_ref()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|raw| Persisted::load(&raw))
        .unwrap_or_default();

    // Every launch starts in Lyrics mode, whatever mode was saved last time.
    data.mode = launch_mode(&crate::test_env("AV_OPEN").unwrap_or_default());

    let (shortcuts, mode) = (data.shortcuts.clone(), data.mode);
    app.manage(ModeState(Mutex::new(Inner { data, path, ..Inner::default() })));
    if migrated {
        save(&state(app).lock());
    }

    for action in ACTIONS {
        let Some(cfg) = shortcuts.get(action) else { continue };
        if !cfg.enabled {
            continue;
        }
        if let Err(err) = register(app, action, &cfg.accelerator) {
            eprintln!("[shortcut] could not register {action}: {err}");
            let st = state(app);
            let mut inner = st.lock();
            if let Some(c) = inner.data.shortcuts.get_mut(action) {
                c.enabled = false;
            }
            save(&inner);
        }
    }
    if let Err(err) = apply(app, mode) {
        eprintln!("[mode] could not apply {}: {err}", mode.as_str());
    }
}

/// Plugin handler: dispatches to the action whose registered shortcut was pressed.
pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, pressed: ShortcutState) {
    if pressed != ShortcutState::Pressed {
        return;
    }
    let (action, mode) = {
        let st = state(app);
        let inner = st.lock();
        let action = inner.registered.iter().find(|(_, s)| *s == shortcut).map(|(a, _)| *a);
        (action, inner.data.mode)
    };
    println!("[shortcut] {} (mode {})", action.unwrap_or("?"), mode.as_str());
    match action {
        Some("hud") => {
            if let Err(err) = toggle_hud(app) {
                eprintln!("[hud] toggle failed: {err}");
            }
        }
        Some("saver") => {
            if let Err(err) = toggle_saver(app) {
                eprintln!("[mode] screensaver toggle failed: {err}");
            }
        }
        Some(feature) if mode != Mode::Off => {
            let _ = app.emit("toggle-feature", serde_json::json!({ "feature": feature }));
        }
        Some(feature) => {
            // Overlay is off: open it and have the new HUD switch this feature on.
            let feature = FEATURES.iter().copied().find(|f| *f == feature);
            state(app).lock().pending_feature = feature;
            let last = state(app).lock().data.last_active_mode;
            if let Err(err) = apply(app, last) {
                eprintln!("[mode] could not open for {feature:?}: {err}");
            }
        }
        None => {}
    }
}

fn register(app: &AppHandle, action: &'static str, accelerator: &str) -> Result<(), String> {
    let shortcut: Shortcut = accelerator
        .parse()
        .map_err(|e| format!("invalid shortcut \"{accelerator}\": {e}"))?;
    app.global_shortcut()
        .register(shortcut)
        .map_err(|e| format!("could not register \"{accelerator}\": {e}"))?;
    state(app).lock().registered.insert(action, shortcut);
    Ok(())
}

fn unregister(app: &AppHandle, action: &str) {
    let old = state(app).lock().registered.remove(action);
    if let Some(old) = old {
        if let Err(err) = app.global_shortcut().unregister(old) {
            eprintln!("[shortcut] could not unregister {action}: {err}");
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HudShortcut {
    pub enabled: bool,
    pub accelerator: String,
}

fn shortcut_info(app: &AppHandle, action: &str) -> Option<HudShortcut> {
    let st = state(app);
    let inner = st.lock();
    inner.data.shortcuts.get(action).map(|c| HudShortcut {
        enabled: c.enabled,
        accelerator: c.accelerator.clone(),
    })
}

#[tauri::command]
pub fn get_shortcuts(app: AppHandle) -> serde_json::Value {
    let st = state(&app);
    let inner = st.lock();
    serde_json::to_value(&inner.data.shortcuts).unwrap_or_default()
}

#[tauri::command]
pub fn set_shortcut(
    app: AppHandle,
    action: String,
    enabled: bool,
    accelerator: String,
) -> Result<HudShortcut, String> {
    let action: &'static str = ACTIONS
        .iter()
        .copied()
        .find(|a| *a == action)
        .ok_or_else(|| format!("unknown action: {action}"))?;
    accelerator
        .parse::<Shortcut>()
        .map_err(|e| format!("invalid shortcut \"{accelerator}\": {e}"))?;
    if enabled {
        let st = state(&app);
        let inner = st.lock();
        if let Some(other) = inner.data.shortcuts.conflict(action, &accelerator) {
            return Err(format!("\"{accelerator}\" is already used by {other}"));
        }
    }
    unregister(&app, action);
    let result = if enabled { register(&app, action, &accelerator) } else { Ok(()) };
    {
        let st = state(&app);
        let mut inner = st.lock();
        if let Some(c) = inner.data.shortcuts.get_mut(action) {
            c.enabled = enabled && result.is_ok();
            if result.is_ok() {
                c.accelerator = accelerator;
            }
        }
        save(&inner);
    }
    result.map(|_| shortcut_info(&app, action).expect("known action"))
}

/// The HUD calls this once on load: a feature to switch on, if a shortcut opened the overlay.
#[tauri::command]
pub fn take_pending_feature(app: AppHandle) -> Option<String> {
    state(&app).lock().pending_feature.take().map(str::to_owned)
}

#[tauri::command]
pub fn toggle_screensaver(app: AppHandle) -> Result<String, String> {
    toggle_saver(&app).map(|m| m.as_str().to_owned())
}

#[tauri::command]
pub fn current_mode(app: AppHandle) -> String {
    current(&app).as_str().to_owned()
}

#[tauri::command]
pub async fn set_mode(app: AppHandle, mode: String) -> Result<String, String> {
    let mode = Mode::parse(&mode)?;
    apply(&app, mode).map(|m| m.as_str().to_owned())
}

#[tauri::command]
pub fn get_cover_dock(app: AppHandle) -> bool {
    state(&app).lock().data.cover_dock
}

#[tauri::command]
pub fn set_cover_dock(app: AppHandle, enabled: bool) -> bool {
    {
        let st = state(&app);
        let mut inner = st.lock();
        inner.data.cover_dock = enabled;
        save(&inner);
    }
    windows::set_cover(&app, cover_wanted(&app));
    enabled
}

#[tauri::command]
pub fn get_hud_shortcut(app: AppHandle) -> HudShortcut {
    shortcut_info(&app, "hud").expect("hud action exists")
}

#[tauri::command]
pub fn set_hud_shortcut(app: AppHandle, enabled: bool, accelerator: String) -> Result<HudShortcut, String> {
    set_shortcut(app, "hud".into(), enabled, accelerator)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_modes() {
        for m in ["off", "lyrics", "screensaver"] {
            assert_eq!(Mode::parse(m).unwrap().as_str(), m);
        }
        assert_eq!(Mode::parse("ambient").unwrap(), Mode::Lyrics);
        assert!(Mode::parse("Lyrics").is_err());
        assert!(Mode::parse("").is_err());
    }

    #[test]
    fn persisted_round_trip() {
        let p = Persisted {
            mode: Mode::Screensaver,
            last_active_mode: Mode::Lyrics,
            shortcuts: Shortcuts {
                hud: ShortcutCfg { enabled: false, accelerator: "Alt+K".into() },
                ..Shortcuts::default()
            },
            shortcut_enabled: None,
            shortcut_accelerator: None,
            cover_dock: false,
            tour_seen: false,
            fullscreen_apps: false,
            skip_apps: vec!["com.apple.Safari".into(), "com.google.Chrome".into()],
            skip_mode: SkipMode::HideAll,
            idle_saver_min: 10,
            cut_out_settings: false,
        };
        let json = serde_json::to_string(&p).unwrap();
        assert!(json.contains("\"mode\":\"screensaver\""));
        assert_eq!(Persisted::from_json(&json), p);
    }

    #[test]
    fn corrupt_or_partial_state_uses_defaults() {
        assert_eq!(Persisted::from_json("not json"), Persisted::default());
        assert_eq!(Persisted::from_json(""), Persisted::default());
        let p = Persisted::from_json(r#"{"mode":"off"}"#);
        assert_eq!(p.mode, Mode::Off);
        assert_eq!(Persisted::default().mode, Mode::Off);
        assert!(p.shortcuts.hud.enabled);
        assert_eq!(p.last_active_mode, Mode::Lyrics);
        assert!(p.cover_dock);
    }

    #[test]
    fn launch_always_starts_in_lyrics_unless_overridden() {
        assert_eq!(launch_mode(""), Mode::Lyrics);
        assert_eq!(launch_mode("visualizer"), Mode::Lyrics);
        assert_eq!(launch_mode("hud"), Mode::Lyrics);
        assert_eq!(launch_mode("saver"), Mode::Screensaver);
        assert_eq!(launch_mode("off"), Mode::Off);
        // The saved mode never matters.
        let p = Persisted::from_json(r#"{"mode":"screensaver"}"#);
        assert_eq!(p.mode, Mode::Screensaver);
        assert_eq!(p.last_active_mode, Mode::Lyrics);
        assert_eq!(launch_mode(""), Mode::Lyrics);
    }

    #[test]
    fn legacy_ambient_state_maps_to_lyrics() {
        let p = Persisted::from_json(r#"{"mode":"ambient","last_active_mode":"ambient"}"#);
        assert_eq!(p.mode, Mode::Lyrics);
        assert_eq!(p.last_active_mode, Mode::Lyrics);
    }

    #[test]
    fn new_default_accelerators_parse() {
        for a in ["Ctrl+Alt+Cmd+L", "Ctrl+Alt+Cmd+S", "Ctrl+Alt+Cmd+Y", "Ctrl+Alt+Cmd+B", "Ctrl+Alt+Cmd+N", "Ctrl+Alt+Cmd+E"] {
            assert!(a.parse::<Shortcut>().is_ok(), "{a} should parse");
        }
    }

    #[test]
    fn default_accelerator_parses() {
        assert!(DEFAULT_ACCELERATOR.parse::<Shortcut>().is_ok());
        assert!("Nonsense+".parse::<Shortcut>().is_err());
    }

    #[test]
    fn migrates_legacy_hud_shortcut() {
        let p = Persisted::from_json(r#"{"shortcut_enabled":false,"shortcut_accelerator":"Alt+K"}"#);
        assert!(!p.shortcuts.hud.enabled);
        assert_eq!(p.shortcuts.hud.accelerator, "Alt+K");
        assert_eq!(p.shortcuts.lyrics, Shortcuts::default().lyrics);
        let out = serde_json::to_string(&p).unwrap();
        assert!(!out.contains("shortcut_enabled"));
        assert_eq!(Persisted::from_json(&out), p);
    }

    #[test]
    fn defaults_parse_and_are_distinct() {
        let s = Shortcuts::default();
        for a in ACTIONS {
            let c = s.get(a).unwrap();
            assert!(c.enabled);
            assert!(c.accelerator.parse::<Shortcut>().is_ok(), "{a}");
            assert_eq!(s.conflict(a, &c.accelerator), None);
        }
    }

    #[test]
    fn detects_duplicates_among_enabled_only() {
        let mut s = Shortcuts::default();
        assert_eq!(s.conflict("bars", "Ctrl+Alt+Cmd+Y"), Some("lyrics"));
        assert_eq!(s.conflict("bars", "ctrl+alt+cmd+y"), Some("lyrics"));
        assert_eq!(s.conflict("lyrics", "Ctrl+Alt+Cmd+Y"), None);
        s.lyrics.enabled = false;
        assert_eq!(s.conflict("bars", "Ctrl+Alt+Cmd+Y"), None);
    }

    #[test]
    fn migrates_exact_legacy_defaults_only() {
        let raw = r#"{"shortcuts":{
            "hud":{"enabled":false,"accelerator":"CmdOrCtrl+Shift+L"},
            "lyrics":{"enabled":true,"accelerator":"Ctrl+Alt+Y"},
            "bars":{"enabled":true,"accelerator":"Alt+K"},
            "nebula":{"enabled":false,"accelerator":"Ctrl+Alt+N"}}}"#;
        let (p, migrated) = Persisted::load(raw);
        assert!(migrated);
        assert_eq!(p.shortcuts.hud, ShortcutCfg { enabled: false, accelerator: DEFAULT_ACCELERATOR.into() });
        assert_eq!(p.shortcuts.lyrics, ShortcutCfg { enabled: true, accelerator: "Ctrl+Alt+Cmd+Y".into() });
        // Custom value untouched.
        assert_eq!(p.shortcuts.bars, ShortcutCfg { enabled: true, accelerator: "Alt+K".into() });
        assert_eq!(p.shortcuts.nebula, ShortcutCfg { enabled: false, accelerator: "Ctrl+Alt+Cmd+N".into() });
        // Migrated state is stable: a second load reports no further change.
        let (again, migrated_again) = Persisted::load(&serde_json::to_string(&p).unwrap());
        assert!(!migrated_again);
        assert_eq!(again, p);
    }

    #[test]
    fn migrates_legacy_hud_fields() {
        let (p, migrated) = Persisted::load(r#"{"shortcut_enabled":true,"shortcut_accelerator":"CmdOrCtrl+Shift+L"}"#);
        assert!(migrated);
        assert!(p.shortcuts.hud.enabled);
        assert_eq!(p.shortcuts.hud.accelerator, DEFAULT_ACCELERATOR);
    }

    #[test]
    fn old_state_without_effects_gets_default_effects_shortcut() {
        let p = Persisted::from_json(r#"{"shortcuts":{"nebula":{"enabled":true,"accelerator":"Alt+K"}}}"#);
        assert_eq!(p.shortcuts.effects, ShortcutCfg { enabled: true, accelerator: "Ctrl+Alt+Cmd+E".into() });
        assert_eq!(p.shortcuts.nebula.accelerator, "Alt+K");
        assert!(ACTIONS.contains(&"effects") && FEATURES.contains(&"effects"));
    }

    #[test]
    fn old_state_without_saver_gets_default_saver_shortcut() {
        let p = Persisted::from_json(r#"{"shortcuts":{"hud":{"enabled":true,"accelerator":"Alt+H"}}}"#);
        assert_eq!(p.shortcuts.saver, Shortcuts::default().saver);
        assert!(p.shortcuts.saver.enabled);
    }

    #[test]
    fn current_or_custom_state_is_not_migrated() {
        let (_, migrated) = Persisted::load(r#"{"mode":"lyrics"}"#);
        assert!(!migrated);
        let custom = Persisted::from_json(r#"{"shortcuts":{"hud":{"enabled":true,"accelerator":"Alt+H"}}}"#);
        assert_eq!(custom.shortcuts.hud.accelerator, "Alt+H");
    }

    #[test]
    fn fresh_install_has_not_seen_the_tour() {
        // No state.json at all: `init` uses the default.
        assert!(!Persisted::default().tour_seen);
        // A corrupt / non-object file is not evidence of an existing install either.
        assert!(!Persisted::from_json("not json").tour_seen);
        assert!(!Persisted::from_json("").tour_seen);
    }

    #[test]
    fn existing_state_without_the_field_counts_as_seen() {
        for raw in [r#"{"mode":"off"}"#, "{}", r#"{"shortcuts":{"hud":{"enabled":true,"accelerator":"Alt+H"}}}"#] {
            assert!(Persisted::from_json(raw).tour_seen, "{raw}");
        }
    }

    #[test]
    fn explicit_tour_seen_is_honoured_and_round_trips() {
        assert!(!Persisted::from_json(r#"{"tour_seen":false}"#).tour_seen);
        assert!(Persisted::from_json(r#"{"tour_seen":true}"#).tour_seen);
        let mut p = Persisted::default();
        p.tour_seen = true;
        let json = serde_json::to_string(&p).unwrap();
        assert!(json.contains("\"tour_seen\":true"));
        assert!(Persisted::from_json(&json).tour_seen);
        // Once written (even as false) the field is authoritative: no silent flip to seen.
        let unseen = serde_json::to_string(&Persisted::default()).unwrap();
        assert!(!Persisted::from_json(&unseen).tour_seen);
    }

    #[test]
    fn adding_the_field_does_not_flag_old_state_as_migrated() {
        let (p, migrated) = Persisted::load(r#"{"mode":"lyrics"}"#);
        assert!(p.tour_seen);
        assert!(!migrated);
    }

    #[test]
    fn app_filter_defaults() {
        let p = Persisted::default();
        assert!(p.fullscreen_apps);
        assert!(p.skip_apps.is_empty());
        assert!(p.cut_out_settings, "the Settings window is cut out by default");
        let bad = Persisted::from_json("not json");
        assert!(bad.fullscreen_apps && bad.skip_apps.is_empty());
    }

    #[test]
    fn old_state_json_without_app_filter_fields_still_loads() {
        let p = Persisted::from_json(r#"{"mode":"lyrics","cover_dock":false,"tour_seen":true}"#);
        assert!(p.fullscreen_apps, "full-screen apps defaults on");
        assert!(p.skip_apps.is_empty());
        assert!(!p.cover_dock && p.tour_seen, "other fields keep their values");
    }

    #[test]
    fn skip_mode_defaults_to_cutout_and_round_trips() {
        assert_eq!(Persisted::default().skip_mode, SkipMode::Cutout);
        assert_eq!(Persisted::from_json(r#"{"skip_apps":["a.b"]}"#).skip_mode, SkipMode::Cutout, "old state.json");
        let p = Persisted::from_json(r#"{"skip_mode":"bogus","skip_apps":["a.b"]}"#);
        assert_eq!(p.skip_mode, SkipMode::Cutout, "bad value falls back");
        assert_eq!(p.skip_apps, vec!["a.b"], "other fields are kept");
        let p = Persisted::from_json(r#"{"skip_mode":"hide_all"}"#);
        assert_eq!(p.skip_mode, SkipMode::HideAll);
        assert!(serde_json::to_string(&p).unwrap().contains("\"skip_mode\":\"hide_all\""));
        assert_eq!(SkipMode::parse("cutout"), Some(SkipMode::Cutout));
        assert_eq!(SkipMode::parse("hide_all").map(SkipMode::as_str), Some("hide_all"));
        assert_eq!(SkipMode::parse("x"), None);
    }

    #[test]
    fn app_filter_round_trips() {
        let p = Persisted::from_json(r#"{"fullscreen_apps":false,"skip_apps":["com.a.b","com.c.d"]}"#);
        assert!(!p.fullscreen_apps);
        assert_eq!(p.skip_apps, vec!["com.a.b", "com.c.d"]);
        let json = serde_json::to_string(&p).unwrap();
        assert!(json.contains("\"fullscreen_apps\":false"));
        assert_eq!(Persisted::from_json(&json), p);
    }

    #[test]
    fn skip_ids_are_deduped_sorted_and_trimmed() {
        let ids = vec!["b.b".to_owned(), " a.a ".to_owned(), "b.b".to_owned(), "".to_owned(), "  ".to_owned()];
        assert_eq!(normalize_ids(ids), vec!["a.a", "b.b"]);
    }
}
