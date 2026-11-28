//! Shader plugins (contract: docs/plugins/CONTRACT.md, v1).
//!
//! A plugin is a folder `app_data_dir()/plugins/<id>/` holding `manifest.json`
//! and one GLSL ES 3.00 fragment shader. This module seeds the bundled
//! examples on first launch, lists and validates the installed plugins, opens
//! the folder in Finder and polls it for changes (no new crates: a plain
//! thread with a 2 s sleep).

use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

/// Event emitted (no payload) to all windows when the plugins folder changes.
pub const CHANGED_EVENT: &str = "shader-plugins-changed";

const API_VERSION: f64 = 1.0;
const MAX_FOLDERS: usize = 64;
const MAX_MANIFEST_BYTES: u64 = 16 * 1024;
const MAX_SHADER_BYTES: u64 = 64 * 1024;
const MAX_PARAMS: usize = 8;
const MAX_NAME_CHARS: usize = 40;
const MAX_META_CHARS: usize = 200;
const MAX_LABEL_CHARS: usize = 24;
const RES_SCALE_MIN: f64 = 0.25;
const RES_SCALE_MAX: f64 = 1.0;
const WATCH_INTERVAL: Duration = Duration::from_secs(2);
/// Upper bound on entries the watcher hashes, so a huge folder cannot stall it.
const MAX_SIGNATURE_ENTRIES: usize = 4096;

/// Bundled examples, written into `plugins/` only when that folder is created.
const SEED: &[(&str, &[(&str, &str)])] = &[
    (
        "pulse-rings",
        &[
            ("manifest.json", include_str!("../../plugins-examples/pulse-rings/manifest.json")),
            ("shader.frag", include_str!("../../plugins-examples/pulse-rings/shader.frag")),
        ],
    ),
    (
        "plasma-dome",
        &[
            ("manifest.json", include_str!("../../plugins-examples/plasma-dome/manifest.json")),
            ("shader.frag", include_str!("../../plugins-examples/plasma-dome/shader.frag")),
        ],
    ),
];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShaderParam {
    pub id: String,
    pub label: String,
    pub min: f64,
    pub max: f64,
    pub default: f64,
    pub step: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShaderPlugin {
    pub id: String,
    pub name: String,
    pub version: Option<String>,
    pub author: Option<String>,
    pub description: Option<String>,
    pub resolution_scale: f64,
    pub params: Vec<ShaderParam>,
    /// Shader source (without the app's header); empty for an invalid plugin.
    pub shader: String,
    /// One-line reason the plugin is not selectable; `None` when valid.
    pub error: Option<String>,
}

impl ShaderPlugin {
    fn invalid(folder: &str, reason: String) -> Self {
        ShaderPlugin {
            id: folder.to_string(),
            name: folder.to_string(),
            version: None,
            author: None,
            description: None,
            resolution_scale: 1.0,
            params: Vec::new(),
            shader: String::new(),
            error: Some(one_line(&reason)),
        }
    }
}

/// A manifest that passed validation (shader not read yet).
#[derive(Debug, Clone, PartialEq)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub version: Option<String>,
    pub author: Option<String>,
    pub description: Option<String>,
    pub shader: String,
    pub resolution_scale: f64,
    pub params: Vec<ShaderParam>,
}

// ---------------------------------------------------------------------------
// Tauri glue
// ---------------------------------------------------------------------------

fn plugins_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("plugins"))
        .map_err(|e| format!("no app data dir: {e}"))
}

/// Startup: create (and on first creation seed) the folder, then start the watcher.
pub fn init(app: &AppHandle) {
    let dir = match plugins_dir(app) {
        Ok(d) => d,
        Err(err) => {
            eprintln!("[plugins] {err}; plugins disabled");
            return;
        }
    };
    if let Err(err) = ensure_plugins_dir(&dir) {
        eprintln!("[plugins] could not create {}: {err}", dir.display());
    }
    spawn_watcher(app.clone(), dir);
}

#[tauri::command]
pub async fn list_shader_plugins(app: AppHandle) -> Vec<ShaderPlugin> {
    let dir = match plugins_dir(&app) {
        Ok(d) => d,
        Err(err) => {
            eprintln!("[plugins] {err}");
            return Vec::new();
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(err) = ensure_plugins_dir(&dir) {
            eprintln!("[plugins] could not create {}: {err}", dir.display());
            return Vec::new();
        }
        scan_plugins(&dir)
    })
    .await
    .unwrap_or_default()
}

/// The plugins folder for display, with the home folder shortened to `~`.
#[tauri::command]
pub fn plugins_folder_path(app: AppHandle) -> Result<String, String> {
    let dir = plugins_dir(&app)?;
    Ok(tilde(&dir, std::env::var_os("HOME").map(PathBuf::from).as_deref()))
}

fn tilde(dir: &Path, home: Option<&Path>) -> String {
    match home.and_then(|h| dir.strip_prefix(h).ok()) {
        Some(rest) => format!("~/{}", rest.display()),
        None => dir.display().to_string(),
    }
}

#[tauri::command]
pub async fn open_plugins_folder(app: AppHandle) -> Result<(), String> {
    let dir = plugins_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        ensure_plugins_dir(&dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
        let status = std::process::Command::new("/usr/bin/open")
            .arg(&dir)
            .status()
            .map_err(|e| format!("could not run open: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("open exited with {status}"))
        }
    })
    .await
    .map_err(|e| format!("open task failed: {e}"))?
}

fn spawn_watcher(app: AppHandle, dir: PathBuf) {
    let spawned = std::thread::Builder::new()
        .name("shader-plugins-watch".into())
        .spawn(move || {
            let mut last = folder_signature(&dir);
            loop {
                std::thread::sleep(WATCH_INTERVAL);
                let now = folder_signature(&dir);
                if now != last {
                    last = now;
                    if let Err(err) = app.emit(CHANGED_EVENT, ()) {
                        eprintln!("[plugins] emit {CHANGED_EVENT} failed: {err}");
                    }
                }
            }
        });
    if let Err(err) = spawned {
        eprintln!("[plugins] could not start watcher: {err}");
    }
}

// ---------------------------------------------------------------------------
// Folder creation and seeding
// ---------------------------------------------------------------------------

/// Creates `dir` if missing. Only when this call created it are the bundled
/// examples written; an existing folder (and anything in it) is never touched.
pub fn ensure_plugins_dir(dir: &Path) -> std::io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    if let Some(parent) = dir.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::create_dir(dir) {
        Ok(()) => {
            seed_examples(dir);
            Ok(())
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e),
    }
}

fn seed_examples(dir: &Path) {
    for (id, files) in SEED {
        let folder = dir.join(id);
        match fs::create_dir(&folder) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => {
                eprintln!("[plugins] could not seed {id}: {e}");
                continue;
            }
        }
        for (name, contents) in *files {
            let written = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(folder.join(name))
                .and_then(|mut f| f.write_all(contents.as_bytes()));
            if let Err(e) = written {
                eprintln!("[plugins] could not seed {id}/{name}: {e}");
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

/// Lists every plugin folder under `root` (max 64, hidden skipped), sorted by name.
pub fn scan_plugins(root: &Path) -> Vec<ShaderPlugin> {
    let root_canon = match fs::canonicalize(root) {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };
    let entries = match fs::read_dir(&root_canon) {
        Ok(e) => e,
        Err(_) => return Vec::new(),
    };
    let mut folders: Vec<(String, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if is_hidden(&name) {
                return None;
            }
            let path = e.path();
            // `metadata` follows symlinks; the escape check happens in load_plugin.
            fs::metadata(&path).ok().filter(|m| m.is_dir())?;
            Some((name, path))
        })
        .collect();
    folders.sort_by(|a, b| a.0.cmp(&b.0));
    folders.truncate(MAX_FOLDERS);

    let mut plugins: Vec<ShaderPlugin> = folders
        .iter()
        .map(|(name, path)| {
            load_plugin(&root_canon, path, name).unwrap_or_else(|err| ShaderPlugin::invalid(name, err))
        })
        .collect();
    plugins.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    plugins
}

/// Resolves `path` and checks it stays inside the plugins folder.
fn contained(root_canon: &Path, path: &Path, what: &str) -> Result<PathBuf, String> {
    let canon = fs::canonicalize(path).map_err(|e| format!("{what}: {e}"))?;
    if canon == root_canon || !canon.starts_with(root_canon) {
        return Err(format!("{what} points outside the plugins folder"));
    }
    Ok(canon)
}

/// Reads a regular file of at most `cap` bytes as UTF-8.
fn read_capped(path: &Path, cap: u64, what: &str) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("{what}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("{what} is not a file"));
    }
    if meta.len() > cap {
        return Err(format!("{what} is larger than {} KiB", cap / 1024));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)
        .and_then(|f| f.take(cap + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("{what}: {e}"))?;
    if bytes.len() as u64 > cap {
        return Err(format!("{what} is larger than {} KiB", cap / 1024));
    }
    String::from_utf8(bytes).map_err(|_| format!("{what} is not valid UTF-8"))
}

fn load_plugin(root_canon: &Path, folder: &Path, folder_name: &str) -> Result<ShaderPlugin, String> {
    let folder_canon = contained(root_canon, folder, "plugin folder")?;
    let manifest_path = contained(root_canon, &folder_canon.join("manifest.json"), "manifest.json")?;
    let text = read_capped(&manifest_path, MAX_MANIFEST_BYTES, "manifest.json")?;
    let manifest = parse_manifest(&text, folder_name)?;
    let shader_path = contained(root_canon, &folder_canon.join(&manifest.shader), &manifest.shader)?;
    let shader = read_capped(&shader_path, MAX_SHADER_BYTES, &manifest.shader)?;
    check_shader_source(&shader)?;
    Ok(ShaderPlugin {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        author: manifest.author,
        description: manifest.description,
        resolution_scale: manifest.resolution_scale,
        params: manifest.params,
        shader,
        error: None,
    })
}

/// The app prepends its own `#version 300 es` header, so the plugin must not.
pub fn check_shader_source(src: &str) -> Result<(), String> {
    if src.lines().any(|l| l.trim_start().starts_with("#version")) {
        return Err("shader must not contain a #version line (the app adds its own)".into());
    }
    Ok(())
}

fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ---------------------------------------------------------------------------
// Manifest validation
// ---------------------------------------------------------------------------

/// `^[a-z0-9][a-z0-9-]{1,39}$`
pub fn is_valid_plugin_id(id: &str) -> bool {
    let b = id.as_bytes();
    (2..=40).contains(&b.len())
        && matches!(b[0], b'a'..=b'z' | b'0'..=b'9')
        && b[1..].iter().all(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

/// `^[a-zA-Z][a-zA-Z0-9]{0,23}$`
pub fn is_valid_param_id(id: &str) -> bool {
    let b = id.as_bytes();
    (1..=24).contains(&b.len()) && b[0].is_ascii_alphabetic() && b[1..].iter().all(|c| c.is_ascii_alphanumeric())
}

fn is_valid_shader_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.contains('\0')
        && !is_hidden(name)
        && (name.ends_with(".frag") || name.ends_with(".glsl"))
}

fn req_str<'a>(obj: &'a Map<String, Value>, key: &str, ctx: &str) -> Result<&'a str, String> {
    match obj.get(key) {
        Some(Value::String(s)) => Ok(s),
        Some(_) => Err(format!("{ctx}{key} must be a string")),
        None => Err(format!("{ctx}{key} is missing")),
    }
}

fn opt_meta(obj: &Map<String, Value>, key: &str) -> Result<Option<String>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.chars().count() <= MAX_META_CHARS => Ok(Some(s.clone())),
        Some(Value::String(_)) => Err(format!("{key} is longer than {MAX_META_CHARS} characters")),
        Some(_) => Err(format!("{key} must be a string")),
    }
}

fn req_num(obj: &Map<String, Value>, key: &str, ctx: &str) -> Result<f64, String> {
    match obj.get(key) {
        Some(v) => v
            .as_f64()
            .filter(|n| n.is_finite())
            .ok_or_else(|| format!("{ctx}{key} must be a number")),
        None => Err(format!("{ctx}{key} is missing")),
    }
}

fn chars_in(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.chars().count() <= max
}

/// Strict v1 validation. `folder` is the plugin's folder name, which `id` must equal.
pub fn parse_manifest(text: &str, folder: &str) -> Result<Manifest, String> {
    let value: Value = serde_json::from_str(text).map_err(|e| format!("manifest.json is not valid JSON: {e}"))?;
    let obj = value.as_object().ok_or("manifest.json must be a JSON object")?;

    match obj.get("apiVersion") {
        Some(v) if v.as_f64() == Some(API_VERSION) => {}
        Some(v) => return Err(format!("unsupported apiVersion {v} (expected 1)")),
        None => return Err("apiVersion is missing".into()),
    }

    let id = req_str(obj, "id", "")?;
    if !is_valid_plugin_id(id) {
        return Err(format!("id \"{id}\" must be 2-40 of a-z, 0-9, - (starting with a letter or digit)"));
    }
    if id != folder {
        return Err(format!("id \"{id}\" must equal the folder name \"{folder}\""));
    }

    let name = req_str(obj, "name", "")?;
    if !chars_in(name, MAX_NAME_CHARS) {
        return Err(format!("name must be 1-{MAX_NAME_CHARS} characters"));
    }

    let version = opt_meta(obj, "version")?;
    let author = opt_meta(obj, "author")?;
    let description = opt_meta(obj, "description")?;

    let shader = req_str(obj, "shader", "")?;
    if !is_valid_shader_name(shader) {
        return Err(format!("shader \"{shader}\" must be a bare file name ending .frag or .glsl"));
    }

    let resolution_scale = match obj.get("resolutionScale") {
        None | Some(Value::Null) => 1.0,
        Some(v) => v
            .as_f64()
            .filter(|n| n.is_finite())
            .ok_or("resolutionScale must be a number")?
            .clamp(RES_SCALE_MIN, RES_SCALE_MAX),
    };

    let params = match obj.get("params") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => parse_params(items)?,
        Some(_) => return Err("params must be an array".into()),
    };

    Ok(Manifest {
        id: id.to_string(),
        name: name.to_string(),
        version,
        author,
        description,
        shader: shader.to_string(),
        resolution_scale,
        params,
    })
}

fn parse_params(items: &[Value]) -> Result<Vec<ShaderParam>, String> {
    if items.len() > MAX_PARAMS {
        return Err(format!("at most {MAX_PARAMS} params are allowed (found {})", items.len()));
    }
    let mut out: Vec<ShaderParam> = Vec::with_capacity(items.len());
    for (i, item) in items.iter().enumerate() {
        let ctx = format!("params[{i}].");
        let obj = item.as_object().ok_or_else(|| format!("params[{i}] must be an object"))?;
        let id = req_str(obj, "id", &ctx)?;
        if !is_valid_param_id(id) {
            return Err(format!("{ctx}id \"{id}\" must be a letter then up to 23 letters or digits"));
        }
        if out.iter().any(|p| p.id == id) {
            return Err(format!("{ctx}id \"{id}\" is used twice"));
        }
        let label = req_str(obj, "label", &ctx)?;
        if !chars_in(label, MAX_LABEL_CHARS) {
            return Err(format!("{ctx}label must be 1-{MAX_LABEL_CHARS} characters"));
        }
        let min = req_num(obj, "min", &ctx)?;
        let max = req_num(obj, "max", &ctx)?;
        if !(min < max) {
            return Err(format!("{ctx}min must be less than max"));
        }
        let default = req_num(obj, "default", &ctx)?;
        if !(min..=max).contains(&default) {
            return Err(format!("{ctx}default must be between min and max"));
        }
        let step = match obj.get("step") {
            None | Some(Value::Null) => (max - min) / 100.0,
            Some(_) => req_num(obj, "step", &ctx)?,
        };
        if !(step > 0.0) || !step.is_finite() {
            return Err(format!("{ctx}step must be greater than 0"));
        }
        out.push(ShaderParam { id: id.to_string(), label: label.to_string(), min, max, default, step });
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Watcher signature
// ---------------------------------------------------------------------------

/// (relative path, size, mtime in ns) for non-hidden entries up to depth 2,
/// sorted. A missing or unreadable folder yields an empty signature.
pub fn folder_signature(root: &Path) -> Vec<(String, u64, u128)> {
    fn stamp(path: &Path) -> Option<(u64, u128, bool)> {
        let meta = fs::metadata(path).or_else(|_| fs::symlink_metadata(path)).ok()?;
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        Some((meta.len(), mtime, meta.is_dir()))
    }
    fn visible(dir: &Path) -> Vec<(String, PathBuf)> {
        let Ok(rd) = fs::read_dir(dir) else { return Vec::new() };
        rd.filter_map(|e| e.ok())
            .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
            .filter(|(n, _)| !is_hidden(n))
            .take(MAX_SIGNATURE_ENTRIES)
            .collect()
    }

    let mut sig = Vec::new();
    for (name, path) in visible(root) {
        if sig.len() >= MAX_SIGNATURE_ENTRIES {
            break;
        }
        let Some((size, mtime, is_dir)) = stamp(&path) else { continue };
        if is_dir {
            // No directory mtime: Finder writing a hidden .DS_Store bumps it,
            // and the child entries below already capture adds and removals.
            sig.push((format!("{name}/"), 0, 0));
            for (child, child_path) in visible(&path) {
                if sig.len() >= MAX_SIGNATURE_ENTRIES {
                    break;
                }
                if let Some((size, mtime, _)) = stamp(&child_path) {
                    sig.push((format!("{name}/{child}"), size, mtime));
                }
            }
        } else {
            sig.push((name, size, mtime));
        }
    }
    sig.sort();
    sig
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    #[test]
    fn plugins_path_is_shown_with_a_tilde() {
        let home = Path::new("/Users/me");
        let dir = Path::new("/Users/me/Library/Application Support/com.seethruhud.app/plugins");
        assert_eq!(super::tilde(dir, Some(home)), "~/Library/Application Support/com.seethruhud.app/plugins");
        assert_eq!(super::tilde(Path::new("/opt/x"), Some(home)), "/opt/x");
    }

    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    /// A unique temp dir removed on drop.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let p = std::env::temp_dir().join(format!(
                "av-plugins-test-{}-{tag}-{nanos}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&p).unwrap();
            TempDir(p)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const OK_SHADER: &str = "void mainImage(out vec4 color, in vec2 fragCoord){ color = vec4(0.0); }\n";

    fn good() -> Value {
        json!({
            "apiVersion": 1,
            "id": "pulse-rings",
            "name": "Pulse rings",
            "version": "1.0.0",
            "author": "Jane Doe",
            "description": "Concentric rings that breathe with the bass.",
            "shader": "shader.frag",
            "resolutionScale": 1,
            "params": [
                { "id": "speed", "label": "Speed", "min": 0.1, "max": 3, "default": 1, "step": 0.05 }
            ]
        })
    }

    fn parse(v: &Value) -> Result<Manifest, String> {
        parse_manifest(&v.to_string(), "pulse-rings")
    }

    /// Applies `edit` to the good manifest and expects an error containing `needle`.
    fn rejects(edit: impl FnOnce(&mut Value), needle: &str) {
        let mut v = good();
        edit(&mut v);
        match parse(&v) {
            Ok(m) => panic!("expected error containing {needle:?}, got {m:?} for {v}"),
            Err(e) => assert!(e.contains(needle), "error {e:?} does not contain {needle:?} for {v}"),
        }
    }

    fn param(edit: impl FnOnce(&mut Value)) -> impl FnOnce(&mut Value) {
        move |v| edit(&mut v["params"][0])
    }

    fn write_plugin(root: &Path, folder: &str, manifest: &Value, shader: &str) {
        let dir = root.join(folder);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("manifest.json"), manifest.to_string()).unwrap();
        fs::write(dir.join("shader.frag"), shader).unwrap();
    }

    fn manifest_for(id: &str, name: &str) -> Value {
        let mut v = good();
        v["id"] = json!(id);
        v["name"] = json!(name);
        v
    }

    #[test]
    fn good_manifest_parses() {
        let m = parse(&good()).unwrap();
        assert_eq!(m.id, "pulse-rings");
        assert_eq!(m.name, "Pulse rings");
        assert_eq!(m.version.as_deref(), Some("1.0.0"));
        assert_eq!(m.author.as_deref(), Some("Jane Doe"));
        assert_eq!(m.shader, "shader.frag");
        assert_eq!(m.resolution_scale, 1.0);
        assert_eq!(
            m.params,
            vec![ShaderParam { id: "speed".into(), label: "Speed".into(), min: 0.1, max: 3.0, default: 1.0, step: 0.05 }]
        );
    }

    #[test]
    fn minimal_manifest_uses_defaults() {
        let v = json!({ "apiVersion": 1, "id": "pulse-rings", "name": "P", "shader": "a.glsl" });
        let m = parse(&v).unwrap();
        assert_eq!(m.version, None);
        assert_eq!(m.author, None);
        assert_eq!(m.description, None);
        assert_eq!(m.resolution_scale, 1.0);
        assert!(m.params.is_empty());
    }

    #[test]
    fn rejects_bad_json_and_non_object() {
        assert!(parse_manifest("{", "pulse-rings").unwrap_err().contains("not valid JSON"));
        assert!(parse_manifest("[]", "pulse-rings").unwrap_err().contains("JSON object"));
    }

    #[test]
    fn rejects_api_version() {
        rejects(|v| v["apiVersion"] = json!(2), "apiVersion");
        rejects(|v| v["apiVersion"] = json!("1"), "apiVersion");
        rejects(|v| { v.as_object_mut().unwrap().remove("apiVersion"); }, "apiVersion is missing");
    }

    #[test]
    fn rejects_bad_ids() {
        for bad in ["Pulse-rings", "a", "-pulse", "pulse_rings", "pulse rings", &"a".repeat(41)] {
            let bad = bad.to_string();
            rejects(|v| v["id"] = json!(bad), "id");
        }
        rejects(|v| v["id"] = json!(5), "id must be a string");
        assert!(is_valid_plugin_id("ab"));
        assert!(is_valid_plugin_id("0-x"));
        assert!(is_valid_plugin_id(&"a".repeat(40)));
        // id must equal the folder name
        rejects(|v| v["id"] = json!("other-id"), "folder name");
    }

    #[test]
    fn rejects_bad_name_and_meta() {
        rejects(|v| v["name"] = json!(""), "name");
        rejects(|v| v["name"] = json!("   "), "name");
        rejects(|v| v["name"] = json!("x".repeat(41)), "name");
        rejects(|v| { v.as_object_mut().unwrap().remove("name"); }, "name is missing");
        assert!(parse(&{
            let mut v = good();
            v["name"] = json!("é".repeat(40));
            v
        })
        .is_ok());
        for key in ["version", "author", "description"] {
            rejects(|v| v[key] = json!("x".repeat(201)), key);
            rejects(|v| v[key] = json!(3), key);
        }
    }

    #[test]
    fn rejects_bad_shader_names() {
        for bad in ["dir/shader.frag", "dir\\shader.frag", "..frag", "a..b.frag", "shader.txt", ".hidden.frag", "", "frag"] {
            rejects(|v| v["shader"] = json!(bad), "shader");
        }
        rejects(|v| { v.as_object_mut().unwrap().remove("shader"); }, "shader is missing");
    }

    #[test]
    fn resolution_scale_is_clamped() {
        let scale = |x: Value| {
            let mut v = good();
            v["resolutionScale"] = x;
            parse(&v).unwrap().resolution_scale
        };
        assert_eq!(scale(json!(0.1)), 0.25);
        assert_eq!(scale(json!(5)), 1.0);
        assert_eq!(scale(json!(0.5)), 0.5);
        assert_eq!(scale(Value::Null), 1.0);
        rejects(|v| v["resolutionScale"] = json!("1"), "resolutionScale");
    }

    #[test]
    fn rejects_bad_params() {
        rejects(|v| v["params"] = json!({}), "params must be an array");
        rejects(
            |v| {
                v["params"] = json!((0..9)
                    .map(|i| json!({ "id": format!("p{i}"), "label": "L", "min": 0, "max": 1, "default": 0 }))
                    .collect::<Vec<_>>())
            },
            "at most 8",
        );
        rejects(|v| v["params"] = json!([1]), "must be an object");
        rejects(
            |v| {
                let dup = v["params"][0].clone();
                v["params"].as_array_mut().unwrap().push(dup);
            },
            "used twice",
        );
        for bad in ["1speed", "sp-eed", "", &"a".repeat(25)] {
            let bad = bad.to_string();
            rejects(param(|p| p["id"] = json!(bad)), "id");
        }
        rejects(param(|p| p["label"] = json!("")), "label");
        rejects(param(|p| p["label"] = json!("x".repeat(25))), "label");
        rejects(param(|p| { p.as_object_mut().unwrap().remove("label"); }), "label is missing");
        rejects(param(|p| p["min"] = json!(3)), "min must be less than max");
        rejects(param(|p| p["min"] = json!(4)), "min must be less than max");
        rejects(param(|p| p["max"] = json!("3")), "max must be a number");
        rejects(param(|p| p["default"] = json!(5)), "default must be between");
        rejects(param(|p| p["default"] = json!(0)), "default must be between");
        rejects(param(|p| { p.as_object_mut().unwrap().remove("default"); }), "default is missing");
        rejects(param(|p| p["step"] = json!(0)), "step");
        rejects(param(|p| p["step"] = json!(-1)), "step");
        // 8 params is fine; boundary default values are fine.
        let mut v = good();
        v["params"] = json!((0..8)
            .map(|i| json!({ "id": format!("p{i}"), "label": "L", "min": 0, "max": 1, "default": i % 2 }))
            .collect::<Vec<_>>());
        assert_eq!(parse(&v).unwrap().params.len(), 8);
        assert!(is_valid_param_id(&"a".repeat(24)));
    }

    #[test]
    fn param_step_defaults_to_hundredth_of_range() {
        let mut v = good();
        v["params"] = json!([
            { "id": "a", "label": "A", "min": -1, "max": 3, "default": 0 },
            { "id": "b", "label": "B", "min": 0, "max": 1, "default": 1, "step": null },
            { "id": "c", "label": "C", "min": 0, "max": 10, "default": 5, "step": 2 }
        ]);
        let p = parse(&v).unwrap().params;
        assert!((p[0].step - 0.04).abs() < 1e-12);
        assert!((p[1].step - 0.01).abs() < 1e-12);
        assert_eq!(p[2].step, 2.0);
        assert_eq!(p[0].default, 0.0);
    }

    #[test]
    fn version_directive_is_rejected() {
        assert!(check_shader_source(OK_SHADER).is_ok());
        assert!(check_shader_source("#version 300 es\nvoid mainImage(out vec4 c, in vec2 f){}").is_err());
        assert!(check_shader_source("// hi\n   #version 300 es\n").is_err());
        // Through a full scan the plugin is listed with an error and an empty shader.
        let tmp = TempDir::new("version");
        write_plugin(&tmp.0, "pulse-rings", &good(), "#version 300 es\nvoid main(){}\n");
        let list = scan_plugins(&tmp.0);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "pulse-rings");
        assert_eq!(list[0].name, "pulse-rings");
        assert!(list[0].shader.is_empty());
        assert!(list[0].error.as_deref().unwrap().contains("#version"));
    }

    #[test]
    fn scan_lists_valid_and_invalid_sorted_by_name() {
        let tmp = TempDir::new("scan");
        write_plugin(&tmp.0, "zeta", &manifest_for("zeta", "Alpha"), OK_SHADER);
        write_plugin(&tmp.0, "beta", &manifest_for("beta", "Beta"), OK_SHADER);
        write_plugin(&tmp.0, "mismatch", &manifest_for("other", "Mismatch"), OK_SHADER);
        write_plugin(&tmp.0, ".hidden", &manifest_for("hidden", "Hidden"), OK_SHADER);
        fs::write(tmp.0.join("stray-file.txt"), "x").unwrap();
        fs::create_dir_all(tmp.0.join("no-manifest")).unwrap();
        // Oversized shader
        write_plugin(&tmp.0, "big", &manifest_for("big", "Big"), &"/".repeat(64 * 1024 + 1));
        // Non-UTF-8 shader
        write_plugin(&tmp.0, "bin", &manifest_for("bin", "Bin"), "");
        fs::write(tmp.0.join("bin/shader.frag"), [0xffu8, 0xfe, 0x00]).unwrap();
        // Oversized manifest
        fs::create_dir_all(tmp.0.join("fat")).unwrap();
        fs::write(tmp.0.join("fat/manifest.json"), " ".repeat(16 * 1024 + 1)).unwrap();

        let list = scan_plugins(&tmp.0);
        let names: Vec<_> = list.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["Alpha", "Beta", "big", "bin", "fat", "mismatch", "no-manifest"]);
        let by_id = |id: &str| list.iter().find(|p| p.id == id).unwrap();
        assert!(by_id("zeta").error.is_none());
        assert_eq!(by_id("zeta").shader, OK_SHADER);
        assert!(by_id("big").error.as_deref().unwrap().contains("larger than 64 KiB"));
        assert!(by_id("bin").error.as_deref().unwrap().contains("UTF-8"));
        assert!(by_id("fat").error.as_deref().unwrap().contains("larger than 16 KiB"));
        assert!(by_id("mismatch").error.as_deref().unwrap().contains("folder name"));
        assert!(by_id("no-manifest").error.is_some());
        for p in &list {
            if let Some(e) = &p.error {
                assert!(!e.contains('\n'), "multi-line error {e:?}");
                assert!(p.shader.is_empty());
            }
        }
    }

    #[test]
    fn scan_caps_folder_count_and_missing_dir_is_empty() {
        let tmp = TempDir::new("cap");
        for i in 0..70 {
            fs::create_dir_all(tmp.0.join(format!("p{i:02}"))).unwrap();
        }
        assert_eq!(scan_plugins(&tmp.0).len(), 64);
        assert!(scan_plugins(&tmp.0.join("missing")).is_empty());
        assert!(folder_signature(&tmp.0.join("missing")).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_escaping_the_folder_are_rejected() {
        use std::os::unix::fs::symlink;
        let outside = TempDir::new("outside");
        write_plugin(&outside.0, "escape", &manifest_for("escape", "Escape"), OK_SHADER);
        fs::write(outside.0.join("secret.frag"), OK_SHADER).unwrap();

        let tmp = TempDir::new("links");
        symlink(outside.0.join("escape"), tmp.0.join("escape")).unwrap();
        write_plugin(&tmp.0, "linked-shader", &manifest_for("linked-shader", "Linked"), "");
        fs::remove_file(tmp.0.join("linked-shader/shader.frag")).unwrap();
        symlink(outside.0.join("secret.frag"), tmp.0.join("linked-shader/shader.frag")).unwrap();
        // A symlink that stays inside is fine.
        write_plugin(&tmp.0, "inside", &manifest_for("inside", "Inside"), OK_SHADER);
        symlink(tmp.0.join("inside"), tmp.0.join("inside-alias")).unwrap();

        let list = scan_plugins(&tmp.0);
        let by_id = |id: &str| list.iter().find(|p| p.id == id).unwrap();
        assert!(by_id("escape").error.as_deref().unwrap().contains("outside the plugins folder"));
        assert!(by_id("linked-shader").error.as_deref().unwrap().contains("outside the plugins folder"));
        assert!(by_id("inside").error.is_none());
        // inside-alias resolves inside, but its manifest id does not match the folder name.
        assert!(by_id("inside-alias").error.as_deref().unwrap().contains("folder name"));
    }

    #[test]
    fn signature_detects_changes() {
        let tmp = TempDir::new("sig");
        let s0 = folder_signature(&tmp.0);
        assert!(s0.is_empty());
        write_plugin(&tmp.0, "pulse-rings", &good(), OK_SHADER);
        let s1 = folder_signature(&tmp.0);
        assert_ne!(s0, s1);
        assert!(s1.iter().any(|(p, _, _)| p == "pulse-rings/shader.frag"));
        assert_eq!(s1, folder_signature(&tmp.0), "stable when nothing changes");

        // Size change
        fs::write(tmp.0.join("pulse-rings/shader.frag"), format!("{OK_SHADER}// more\n")).unwrap();
        let s2 = folder_signature(&tmp.0);
        assert_ne!(s1, s2);

        // Hidden files are ignored
        fs::write(tmp.0.join(".DS_Store"), "x").unwrap();
        fs::write(tmp.0.join("pulse-rings/.DS_Store"), "x").unwrap();
        assert_eq!(s2, folder_signature(&tmp.0));

        // Same size, new mtime
        let f = fs::OpenOptions::new().write(true).open(tmp.0.join("pulse-rings/shader.frag")).unwrap();
        f.set_modified(UNIX_EPOCH + Duration::from_secs(1_000_000)).unwrap();
        drop(f);
        let s3 = folder_signature(&tmp.0);
        assert_ne!(s2, s3);

        // Removal and deletion of the whole folder
        fs::remove_dir_all(tmp.0.join("pulse-rings")).unwrap();
        assert!(folder_signature(&tmp.0).is_empty());
        fs::remove_dir_all(&tmp.0).unwrap();
        assert!(folder_signature(&tmp.0).is_empty());
    }

    #[test]
    fn seeding_happens_only_when_the_folder_is_created() {
        let tmp = TempDir::new("seed");
        let dir = tmp.0.join("nested/plugins");
        ensure_plugins_dir(&dir).unwrap();
        let list = scan_plugins(&dir);
        let ids: Vec<_> = list.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(list.len(), SEED.len());
        for (id, _) in SEED {
            assert!(ids.contains(id), "missing seeded {id}");
        }
        for p in &list {
            assert!(p.error.is_none(), "bundled example {} is invalid: {:?}", p.id, p.error);
        }

        // An existing folder is left alone, user edits survive.
        fs::write(dir.join("pulse-rings/shader.frag"), OK_SHADER).unwrap();
        fs::remove_dir_all(dir.join("plasma-dome")).unwrap();
        ensure_plugins_dir(&dir).unwrap();
        assert_eq!(fs::read_to_string(dir.join("pulse-rings/shader.frag")).unwrap(), OK_SHADER);
        assert!(!dir.join("plasma-dome").exists());
    }

    #[test]
    fn serialised_shape() {
        let tmp = TempDir::new("json");
        write_plugin(&tmp.0, "pulse-rings", &good(), OK_SHADER);
        write_plugin(&tmp.0, "broken", &manifest_for("broken", "Broken"), "#version 300 es\n");
        let list = scan_plugins(&tmp.0);
        let ok = serde_json::to_value(list.iter().find(|p| p.id == "pulse-rings").unwrap()).unwrap();
        let bad = serde_json::to_value(list.iter().find(|p| p.id == "broken").unwrap()).unwrap();
        dlog!("valid plugin JSON: {ok}");
        dlog!("invalid plugin JSON: {bad}");
        let keys: Vec<_> = ok.as_object().unwrap().keys().cloned().collect();
        let mut expected = vec![
            "id", "name", "version", "author", "description", "resolutionScale", "params", "shader", "error",
        ];
        expected.sort();
        let mut keys_sorted = keys.clone();
        keys_sorted.sort();
        assert_eq!(keys_sorted, expected);
        assert_eq!(ok["resolutionScale"], json!(1.0));
        assert_eq!(ok["params"][0]["default"], json!(1.0));
        assert_eq!(ok["error"], Value::Null);
        assert_eq!(bad["shader"], json!(""));
        assert!(bad["error"].is_string());
    }
}
