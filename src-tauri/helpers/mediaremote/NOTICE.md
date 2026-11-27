# Third-party code: mediaremote-adapter

The files in this directory (`src/`, `include/`, `mediaremote-adapter.pl`, `LICENSE`) are vendored
from <https://github.com/ungive/mediaremote-adapter> (commit `14eed9389241d06e29f7326c19e9ebc6ec8a5f36`,
BSD 3-Clause License, Copyright (c) 2025 Jonas van den Berg and contributors; some files carry the
copyright of other contributors in their headers). The license text is in `LICENSE` and is shipped in
the app bundle next to the helper (`Contents/Resources/mediaremote/LICENSE`).

What it does: macOS 15.4+ refuses the private MediaRemote framework to ordinary third-party processes.
`/usr/bin/perl` is an Apple platform binary that is allowed, so `mediaremote-adapter.pl` loads our small
dylib into perl, and the dylib streams the system "Now Playing" state as JSON lines on stdout.

Changes from upstream (all other files are byte-identical):

- `mediaremote-adapter.pl`: `FRAMEWORK_PATH` may be a plain dylib file instead of a `.framework` bundle.
- `src/adapter/stream.m`: `adapter_stream_env` first arms a dispatch source on the parent process and
  `_exit`s when it ends, so a crashed or killed app never leaves the helper running.
- Removed: `src/adapter/test.m`, the test client (`src/test/`), `CMakeLists.txt` and the dev scripts.
  The dylib is built by `build.sh` with plain `clang` (never a downloaded binary); `src-tauri/build.rs` runs it.
