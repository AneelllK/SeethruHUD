/// Status lines for the terminal (`[mode] lyrics`, `[window] hud opened`, …): printed in debug builds only, so a
/// release build stays quiet. Errors keep using `eprintln!` and are printed in every build.
macro_rules! dlog {
    ($($arg:tt)*) => {
        if cfg!(debug_assertions) {
            println!($($arg)*);
        }
    };
}

mod appfilter;
mod exclusions;
mod idle;
mod display;
mod glass;
mod migrate;
mod mode;
mod music;
mod now_playing;
mod plugins;
#[cfg(target_os = "macos")]
mod system_audio;
#[cfg(target_os = "macos")]
mod systap;
mod telemetry;
mod tour;
mod tray;
mod windows;

/// Reads an `AV_*` testing / recording variable. Only debug builds and builds with the
/// `test-hooks` feature (the recording kit) read them; the shipped release build always
/// reports them unset, so none of the hooks can be switched on there.
pub(crate) fn test_env(name: &str) -> Result<String, std::env::VarError> {
    if cfg!(any(debug_assertions, feature = "test-hooks")) {
        std::env::var(name)
    } else {
        Err(std::env::VarError::NotPresent)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    // Before any window exists: bring data over from the early builds' identifier.
    migrate::run(&context.config().identifier);
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| mode::on_shortcut(app, shortcut, event.state()))
                .build(),
        )
        .setup(|app| {
            // Loads state.json, registers the shortcut and applies the mode
            // (launches in Lyrics mode; AV_OPEN=saver/off override it for testing).
            mode::init(app.handle());
            appfilter::init(app.handle());
            exclusions::init(app.handle());
            idle::init(app.handle());
            music::spawn_poller(app.handle().clone());
            // Creates (and on first launch seeds) app_data_dir/plugins and polls it.
            plugins::init(app.handle());
            tray::setup(app.handle())?;
            // Self-tests driven by AV_* variables exist in debug builds only.
            #[cfg(debug_assertions)]
            {
                appfilter::maybe_selftest(app.handle());
                glass::maybe_selftest(app.handle());
                tour::maybe_selftest(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the diagnostics window hides it; the app lives on in the menu bar.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    // A tour in progress ends with the window (restores settings, drops the backdrop and the
                    // tour mark, which otherwise keeps cut-outs paused while Settings is hidden).
                    if let Err(err) = tauri::Emitter::emit(window, "settings-closing", ()) {
                        eprintln!("[tour] could not emit settings-closing: {err}");
                    }
                    if let Err(err) = window.hide() {
                        eprintln!("[tray] could not hide main window: {err}");
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            telemetry::log_telemetry,
            telemetry::save_snapshot,
            telemetry::probe_enabled,
            telemetry::log_line,
            windows::toggle_window,
            windows::open_windows,
            display::list_displays,
            display::get_display,
            display::set_display,
            mode::current_mode,
            mode::set_mode,
            mode::toggle_screensaver,
            system_audio::system_audio_status,
            system_audio::system_audio_start,
            system_audio::system_audio_stop,
            appfilter::get_app_filter,
            appfilter::set_fullscreen_apps,
            appfilter::set_skip_apps,
            appfilter::set_skip_mode,
            exclusions::get_exclusions,
            appfilter::list_running_apps,
            idle::get_idle_saver_min,
            idle::set_idle_saver_min,
            mode::take_pending_feature,
            mode::get_shortcuts,
            mode::set_shortcut,
            mode::get_hud_shortcut,
            mode::set_hud_shortcut,
            mode::get_cover_dock,
            mode::set_cover_dock,
            music::current_artwork,
            glass::lyric_glass_supported,
            glass::set_lyric_glass_mask,
            plugins::list_shader_plugins,
            plugins::open_plugins_folder,
            plugins::plugins_folder_path,
            tour::tour_backdrop,
            tour::tour_center_settings,
            tour::tour_demo,
            tour::tour_players,
            tour::open_privacy_settings,
            tray::set_menu_profiles,
            appfilter::set_cut_out_settings,
            tray::take_pending_profile,
            tour::tour_play,
            tour::get_tour_seen,
            tour::set_tour_seen
        ])
        .build(context)
        .expect("error while building SeethruHUD")
        .run(|app, event| {
            // Clicking the Dock icon (when there is one) or opening the app again from Finder shows the Settings window.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                tray::show_settings(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
