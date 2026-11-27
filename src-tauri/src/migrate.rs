//! One-time copy of the data of the app's former bundle identifier (`com.audiovisualizer.direct`) into the folders of
//! the current one, so a user who ran an early build keeps `state.json` (mode, shortcuts, skip list), `display.json`,
//! installed shader plugins and, best effort, the web view's local storage (the look settings). The old folders are
//! left untouched. It only runs for the real app identifier (not for test builds with another identifier) and only
//! when the new folder does not exist yet. macOS asks for the audio and Automation permissions again under the new
//! identifier; that cannot be migrated.

use std::fs;
use std::path::{Path, PathBuf};

/// Identifier of the early builds.
pub const OLD_ID: &str = "com.audiovisualizer.direct";
/// Identifier of SeethruHUD (must match `tauri.conf.json`).
pub const NEW_ID: &str = "com.seethruhud.app";

/// Whether `old` should be copied to `new`: the old folder exists and the new one does not.
pub fn should_copy(old_exists: bool, new_exists: bool) -> bool {
    old_exists && !new_exists
}

/// Recursively copies `from` to `to` (files and folders; symlinks are skipped).
pub fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn roots(home: &Path) -> Vec<PathBuf> {
    // Rust-owned state and plugins, then the web view's storage.
    vec![home.join("Library/Application Support"), home.join("Library/WebKit")]
}

/// Copies the old identifier's folders under `home` when the current identifier is the real one.
pub fn run_in(home: &Path, identifier: &str) {
    if identifier != NEW_ID {
        return;
    }
    for root in roots(home) {
        let (old, new) = (root.join(OLD_ID), root.join(NEW_ID));
        if !should_copy(old.is_dir(), new.exists()) {
            continue;
        }
        match copy_dir(&old, &new) {
            Ok(()) => println!("[migrate] copied {} -> {}", old.display(), new.display()),
            Err(e) => eprintln!("[migrate] could not copy {}: {e}", old.display()),
        }
    }
}

/// Call once at startup, before any window (and so the web view) exists.
pub fn run(identifier: &str) {
    if let Some(home) = std::env::var_os("HOME") {
        run_in(Path::new(&home), identifier);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("seethru-migrate-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn copies_only_when_old_exists_and_new_does_not() {
        assert!(should_copy(true, false));
        assert!(!should_copy(true, true));
        assert!(!should_copy(false, false));
        assert!(!should_copy(false, true));
    }

    #[test]
    fn copies_state_and_plugins_and_keeps_the_old_folder() {
        let home = tmp("copy");
        let old = home.join("Library/Application Support").join(OLD_ID);
        fs::create_dir_all(old.join("plugins/p1")).unwrap();
        fs::write(old.join("state.json"), r#"{"skip_apps":["a.b"]}"#).unwrap();
        fs::write(old.join("plugins/p1/manifest.json"), "{}").unwrap();
        run_in(&home, NEW_ID);
        let new = home.join("Library/Application Support").join(NEW_ID);
        assert_eq!(fs::read_to_string(new.join("state.json")).unwrap(), r#"{"skip_apps":["a.b"]}"#);
        assert!(new.join("plugins/p1/manifest.json").is_file());
        assert!(old.join("state.json").is_file(), "old data stays");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn never_overwrites_existing_new_data_or_runs_for_test_identifiers() {
        let home = tmp("keep");
        let base = home.join("Library/Application Support");
        fs::create_dir_all(base.join(OLD_ID)).unwrap();
        fs::write(base.join(OLD_ID).join("state.json"), "old").unwrap();
        fs::create_dir_all(base.join(NEW_ID)).unwrap();
        fs::write(base.join(NEW_ID).join("state.json"), "new").unwrap();
        run_in(&home, NEW_ID);
        assert_eq!(fs::read_to_string(base.join(NEW_ID).join("state.json")).unwrap(), "new");
        let _ = fs::remove_dir_all(base.join(NEW_ID));
        run_in(&home, "com.audiovisualizer.glasstest");
        assert!(!base.join(NEW_ID).exists(), "test builds never migrate");
        let _ = fs::remove_dir_all(&home);
    }
}
