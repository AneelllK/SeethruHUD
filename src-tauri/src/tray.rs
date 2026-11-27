//! Menu-bar (tray) icon and its menu. Keeps the app reachable after the
//! diagnostics window is hidden, and drives the overlay, the screensaver,
//! profiles and the settings window.
//!
//! Menu: Overlay (on/off), Screensaver, Profile ▸ (Default + saved profiles), Settings…, Take the tour, Quit.
//! Profiles live in the web views' storage, so the windows push the list here (`set_menu_profiles`); a click is
//! sent back as an `apply-profile` event and also kept as pending (`take_pending_profile`) for a window that was
//! asleep or not open yet.

use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder, Submenu, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Listener, Manager, Wry};

use crate::mode::{self, Mode};

/// Event asking the windows to apply a profile (payload: `{ "id": … }`).
pub const APPLY_PROFILE_EVENT: &str = "apply-profile";
/// Default plus at most five saved profiles; anything beyond is ignored.
const MAX_MENU_PROFILES: usize = 6;
const MAX_NAME_CHARS: usize = 40;

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct MenuProfile {
    pub id: String,
    pub name: String,
}

#[derive(Default)]
struct ProfileState {
    list: Vec<MenuProfile>,
    active: String,
    /// Chosen in the menu and not yet applied by a window.
    pending: Option<String>,
}

struct Groups {
    overlay: CheckMenuItem<Wry>,
    saver: CheckMenuItem<Wry>,
    profile_menu: Submenu<Wry>,
    profile_items: Mutex<Vec<(String, CheckMenuItem<Wry>)>>,
    profiles: Mutex<ProfileState>,
}

struct TrayState(Arc<Groups>);

/// A profile id safe to put in a menu id: letters, digits, `-` and `_` only.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// What the menu shows: Default first, valid ids only, no duplicates, names trimmed and capped.
fn clean_profiles(list: Vec<MenuProfile>) -> Vec<MenuProfile> {
    let mut out: Vec<MenuProfile> = Vec::new();
    for p in list {
        let name: String = p.name.trim().chars().take(MAX_NAME_CHARS).collect();
        if !valid_id(&p.id) || name.is_empty() || out.iter().any(|q| q.id == p.id) {
            continue;
        }
        out.push(MenuProfile { id: p.id, name });
    }
    if !out.iter().any(|p| p.id == "default") {
        out.insert(0, MenuProfile { id: "default".into(), name: "Default".into() });
    }
    out.truncate(MAX_MENU_PROFILES);
    out
}

/// Creates the tray icon, its menu, and the listeners that keep the menu in sync.
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let current = mode::current(app);
    let overlay = CheckMenuItemBuilder::with_id("overlay", "Overlay").checked(current != Mode::Off).build(app)?;
    let saver = CheckMenuItemBuilder::with_id("saver", "Screensaver").checked(current == Mode::Screensaver).build(app)?;
    let default_item = CheckMenuItemBuilder::with_id("profile:default", "Default").checked(true).build(app)?;
    let profile_menu = SubmenuBuilder::new(app, "Profile").item(&default_item).build()?;

    let groups = Arc::new(Groups {
        overlay,
        saver,
        profile_menu,
        profile_items: Mutex::new(vec![("default".into(), default_item)]),
        profiles: Mutex::new(ProfileState {
            list: vec![MenuProfile { id: "default".into(), name: "Default".into() }],
            active: "default".into(),
            pending: None,
        }),
    });
    app.manage(TrayState(Arc::clone(&groups)));

    let menu = MenuBuilder::new(app)
        .item(&groups.overlay)
        .item(&groups.saver)
        .item(&groups.profile_menu)
        .separator()
        .text("settings", "Settings…")
        .text("tour", "Take the tour")
        .separator()
        .text("quit", "Quit SeethruHUD")
        .build()?;

    // The mode can change from the shortcut or the frontend; refresh the check marks.
    let listen_groups = Arc::clone(&groups);
    let listen_app = app.clone();
    app.listen(mode::EVENT, move |_| refresh_mode(&listen_app, &listen_groups));

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("SeethruHUD")
        .menu(&menu)
        .icon_as_template(false)
        .show_menu_on_left_click(true);
    // The menu bar keeps the original small icon (the app icon's wordmark is unreadable at that size).
    let menu_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png")).ok().or_else(|| app.default_window_icon().cloned());
    match menu_icon {
        Some(icon) => tray = tray.icon(icon),
        None => {
            // Without an icon nothing would show in the menu bar.
            eprintln!("[tray] no default window icon; using a text title");
            tray = tray.title("AV");
        }
    }

    let click_groups = Arc::clone(&groups);
    tray.on_menu_event(move |app, event| {
        // Tauri pushes this handler onto the app-wide menu listener list, so it
        // fires for every click in the tray menu.
        let id: &str = event.id().as_ref();
        if cfg!(debug_assertions) {
            println!("[tray] {id}");
        }
        handle_menu_event(app, &click_groups, id);
    })
    .build(app)?;

    Ok(())
}

fn handle_menu_event(app: &AppHandle, groups: &Groups, id: &str) {
    match id.split_once(':') {
        Some(("profile", pid)) => choose_profile(app, groups, pid),
        _ => match id {
            "overlay" => {
                let next = if mode::current(app) == Mode::Off { Mode::Lyrics } else { Mode::Off };
                if let Err(err) = mode::apply(app, next) {
                    eprintln!("[tray] could not switch the overlay: {err}");
                }
                refresh_mode(app, groups);
            }
            "saver" => {
                if let Err(err) = mode::toggle_saver(app) {
                    eprintln!("[tray] could not toggle the screensaver: {err}");
                }
                refresh_mode(app, groups);
            }
            "settings" => show_settings(app),
            "tour" => crate::tour::start_from_tray(app),
            "quit" => app.exit(0),
            _ => {}
        },
    }
}

/// A profile picked in the menu: mark it, remember it for a window that is not awake, and ask the windows to apply it.
fn choose_profile(app: &AppHandle, groups: &Groups, pid: &str) {
    {
        let mut st = groups.profiles.lock().unwrap_or_else(|e| e.into_inner());
        if !st.list.iter().any(|p| p.id == pid) {
            return;
        }
        st.active = pid.to_owned();
        st.pending = Some(pid.to_owned());
    }
    refresh_profiles(groups);
    if let Err(err) = app.emit(APPLY_PROFILE_EVENT, serde_json::json!({ "id": pid })) {
        eprintln!("[tray] could not emit {APPLY_PROFILE_EVENT}: {err}");
    }
}

/// Re-reads the real mode so the check marks always match what is on screen.
fn refresh_mode(app: &AppHandle, groups: &Groups) {
    let m = mode::current(app);
    let _ = groups.overlay.set_checked(m != Mode::Off);
    let _ = groups.saver.set_checked(m == Mode::Screensaver);
}

fn refresh_profiles(groups: &Groups) {
    let active = groups.profiles.lock().unwrap_or_else(|e| e.into_inner()).active.clone();
    for (id, item) in groups.profile_items.lock().unwrap_or_else(|e| e.into_inner()).iter() {
        let _ = item.set_checked(*id == active);
    }
}

/// Rebuilds the Profile submenu when the list changed (names or order), then updates the check mark.
fn rebuild_profiles(app: &AppHandle, groups: &Groups, list: &[MenuProfile]) -> tauri::Result<()> {
    let mut items = groups.profile_items.lock().unwrap_or_else(|e| e.into_inner());
    for (_, item) in items.drain(..) {
        groups.profile_menu.remove(&item)?;
    }
    for p in list {
        let item = CheckMenuItemBuilder::with_id(format!("profile:{}", p.id), &p.name).build(app)?;
        groups.profile_menu.append(&item)?;
        items.push((p.id.clone(), item));
    }
    Ok(())
}

/// The windows report the saved profiles and which one is active (whenever they change, and at start-up).
#[tauri::command]
pub fn set_menu_profiles(app: AppHandle, profiles: Vec<MenuProfile>, active: String) -> Result<(), String> {
    let Some(state) = app.try_state::<TrayState>() else { return Ok(()) };
    let groups = Arc::clone(&state.0);
    let list = clean_profiles(profiles);
    let changed = {
        let mut st = groups.profiles.lock().unwrap_or_else(|e| e.into_inner());
        let changed = st.list != list;
        st.active = if list.iter().any(|p| p.id == active) { active } else { "default".into() };
        st.list = list.clone();
        changed
    };
    // Menu objects are main-thread only.
    let app2 = app.clone();
    app.run_on_main_thread(move || {
        if changed {
            if let Err(err) = rebuild_profiles(&app2, &groups, &list) {
                eprintln!("[tray] could not rebuild the profile menu: {err}");
            }
        }
        refresh_profiles(&groups);
    })
    .map_err(|e| e.to_string())
}

/// A profile chosen in the menu that no window has applied yet (cleared by reading it).
#[tauri::command]
pub fn take_pending_profile(app: AppHandle) -> Option<String> {
    let state = app.try_state::<TrayState>()?;
    let mut st = state.0.profiles.lock().unwrap_or_else(|e| e.into_inner());
    st.pending.take()
}

pub fn show_settings(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        eprintln!("[tray] main window not found");
        return;
    };
    let result = window
        .show()
        .and_then(|_| window.unminimize())
        .and_then(|_| window.set_focus());
    if let Err(err) = result {
        eprintln!("[tray] could not show settings: {err}");
    }
    if let Err(err) = app.emit("open-settings", ()) {
        eprintln!("[tray] could not emit open-settings: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(id: &str, name: &str) -> MenuProfile {
        MenuProfile { id: id.into(), name: name.into() }
    }

    #[test]
    fn menu_profiles_are_cleaned() {
        let out = clean_profiles(vec![
            p("pabc1", "  Night drive "),
            p("bad id!", "Nope"),
            p("pabc1", "Duplicate"),
            p("p2", "   "),
            p("p3", &"x".repeat(80)),
        ]);
        assert_eq!(out[0], p("default", "Default"));
        assert_eq!(out[1], p("pabc1", "Night drive"));
        assert_eq!(out[2].id, "p3");
        assert_eq!(out[2].name.chars().count(), MAX_NAME_CHARS);
        assert_eq!(out.len(), 3);
    }

    #[test]
    fn menu_keeps_default_plus_five() {
        let many: Vec<MenuProfile> = (0..9).map(|i| p(&format!("p{i}"), &format!("P{i}"))).collect();
        let out = clean_profiles(many);
        assert_eq!(out.len(), MAX_MENU_PROFILES);
        assert_eq!(out[0].id, "default");
    }
}
