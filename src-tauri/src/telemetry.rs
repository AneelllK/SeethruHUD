//! Diagnostics the frontend pushes back to the terminal: a once-a-second
//! ASCII readout of the FFT bands, and (debug builds only) PNG snapshots of the
//! spectrum canvas.

use std::path::PathBuf;

use base64::Engine as _;
use serde::Deserialize;

const BAR_CELLS: usize = 12;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Telemetry {
    source: String,
    bass: f32,
    mids: f32,
    treble: f32,
    rms_db: f32,
    peak_db: f32,
    dominant_hz: f32,
    fps: f32,
}

fn bar(level: f32) -> String {
    let level = if level.is_finite() { level.clamp(0.0, 1.0) } else { 0.0 };
    let filled = (level * BAR_CELLS as f32).round() as usize;
    format!("{}{}", "█".repeat(filled), "░".repeat(BAR_CELLS - filled))
}

pub fn format_line(t: &Telemetry) -> String {
    format!(
        "[fft]   bass {} {:.2} | mids {} {:.2} | treble {} {:.2} | rms {:>6.1} dBFS  peak {:>6.1} | dom {:>5.0} Hz | {:>3.0} fps | {}",
        bar(t.bass),
        t.bass,
        bar(t.mids),
        t.mids,
        bar(t.treble),
        t.treble,
        t.rms_db,
        t.peak_db,
        t.dominant_hz,
        t.fps,
        t.source
    )
}

/// Prints the spectrum stats line (debug builds only, like `log_line`).
#[tauri::command]
pub fn log_telemetry(telemetry: Telemetry) {
    if cfg!(debug_assertions) {
        dlog!("{}", format_line(&telemetry));
    }
}

/// Whether the reactivity probe runs (AV_PROBE set; debug and test-hooks builds only, see `test_env`).
#[tauri::command]
pub fn probe_enabled() -> bool {
    crate::test_env("AV_PROBE").is_ok()
}

/// Lets any window print a diagnostic line in the terminal (debug builds only).
#[tauri::command]
pub fn log_line(window: tauri::Window, message: String) {
    if cfg!(debug_assertions) {
        let message: String = message.chars().take(400).collect();
        dlog!("[{}] {}", window.label(), message);
    }
}

/// Writes a PNG of the spectrum canvas to `<project>/.debug/<name>.png`.
/// Debug builds only — there is no project directory to write to in a bundle.
#[tauri::command]
pub fn save_snapshot(name: String, png_base64: String) -> Result<String, String> {
    if !cfg!(debug_assertions) {
        return Err("snapshots are only available in debug builds".into());
    }
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(format!("invalid snapshot name: {name:?}"));
    }

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(png_base64.trim())
        .map_err(|err| format!("snapshot is not valid base64: {err}"))?;

    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.debug");
    std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let path = dir.join(format!("{name}.png"));
    std::fs::write(&path, &bytes).map_err(|err| err.to_string())?;

    let shown = path.canonicalize().unwrap_or(path);
    dlog!("[snap]  wrote {} ({} bytes)", shown.display(), bytes.len());
    Ok(shown.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bar_is_always_full_width() {
        for level in [-1.0, 0.0, 0.33, 0.5, 1.0, 7.0, f32::NAN] {
            assert_eq!(bar(level).chars().count(), BAR_CELLS);
        }
        assert_eq!(bar(0.0), "░".repeat(BAR_CELLS));
        assert_eq!(bar(1.0), "█".repeat(BAR_CELLS));
    }
}
