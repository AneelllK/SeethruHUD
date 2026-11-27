use std::path::Path;
use std::process::Command;

/// Builds the vendored MediaRemote adapter (helpers/mediaremote) so the bundler can
/// ship it as a resource. Failure is not fatal: the app then simply has no
/// browser / Amazon Music now-playing and keeps using Apple Music and Spotify.
fn build_mediaremote_helper() {
    let dir = Path::new("helpers/mediaremote");
    for path in ["src", "include", "build.sh", "mediaremote-adapter.pl", "LICENSE"] {
        println!("cargo:rerun-if-changed={}", dir.join(path).display());
    }
    let dylib = dir.join("build/libMediaRemoteAdapter.dylib");

    let on_macos = std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "macos");
    let built = on_macos
        && Command::new("/bin/sh")
            .arg(dir.join("build.sh"))
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
    if !built {
        if on_macos {
            println!("cargo:warning=MediaRemote helper did not build (is the Xcode Command Line Tools SDK installed?); browser / Amazon Music now-playing will be unavailable");
        }
        // `bundle.resources` needs the file to exist; an empty one is ignored at run time.
        if !dylib.exists() {
            let _ = std::fs::create_dir_all(dir.join("build"));
            let _ = std::fs::write(&dylib, b"");
        }
    }
}

fn main() {
    build_mediaremote_helper();
    tauri_build::build()
}
