# Contributing to SeethruHUD

Thanks for wanting to help. This is a small project, so the process is light.

## Ways to help

- **Report a bug.** See "Bug reports" below.
- **Suggest a feature.** Open an issue and describe the problem you want solved, not only the solution.
- **Share a plugin.** A shader plugin is a folder with two files. See "Contributing a plugin".
- **Send code.** Fixes and small features are welcome. For a larger change, open an issue first so we can agree on the approach.

## Bug reports

Open a GitHub issue. The more of this you include, the faster it can be fixed:

- macOS version (for example 14.5) and Mac model or chip (for example MacBook Air, M2).
- Which player app you were using (Apple Music, Spotify, a browser, other) and its version if you know it.
- What the overlay did, and what you expected instead.
- Steps to reproduce, starting from a fresh launch if possible.
- Screenshots or a short screen recording, if they help. Follow the content rules below.
- Any relevant log lines. Run the app from a terminal to see them; the log prefixes are listed in the developer guide.

## Development setup

You need a Mac (Apple Silicon or Intel) with macOS 14.2 or later, Xcode Command Line Tools, Node, pnpm, and Rust installed with rustup. Homebrew's `rustup` is keg-only, so `cargo` may not be on your `PATH` after installing it. The [developer guide](docs/DEVELOPER-GUIDE.md) shows the one-time fix.

```sh
pnpm install
pnpm tauri dev        # run the app; frontend hot-reloads, Rust edits rebuild
```

The first `pnpm tauri dev` compiles every Rust crate and takes several minutes.

Checks to run before you open a pull request:

```sh
pnpm typecheck
pnpm test
(cd src-tauri && cargo test)
```

The [developer guide](docs/DEVELOPER-GUIDE.md) explains the code layout, the settings model and how to test things like the overlay and shortcuts. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) gives the bigger picture.

## Building from source

You need Xcode Command Line Tools, Node with [pnpm](https://pnpm.io), and Rust via [rustup](https://rustup.rs). With Homebrew, `rustup` is keg-only, so add it to your PATH once:

```sh
echo 'export PATH="/opt/homebrew/opt/rustup/bin:$PATH"' >> ~/.zshrc   # then open a new shell
rustup default stable
```

Then build the release app and DMG:

```sh
pnpm install
pnpm tauri build --bundles app,dmg    # release .app and .dmg, ad-hoc signed
```

The bundles are written to `src-tauri/target/release/bundle/` (`macos/` for the `.app`, `dmg/` for the `.dmg`). Only one copy of the app with a given bundle id should run at a time, because both would fight for the global shortcuts.

To build both published downloads, add the two Rust targets once with `rustup target add aarch64-apple-darwin x86_64-apple-darwin`, then run `pnpm tauri build --target aarch64-apple-darwin --bundles app,dmg` and `pnpm tauri build --target universal-apple-darwin --bundles app,dmg`. Those bundles are written to `src-tauri/target/<target>/release/bundle/`.

Published releases are built by GitHub Actions when a version tag such as `v1.0.0` is pushed. The workflow is in `.github/workflows/release.yml`, and the tag must match the version in `src-tauri/tauri.conf.json`.

Before you tag a release, add a section for the new version to the top of `CHANGELOG.md`, headed `## X.Y.Z (YYYY-MM-DD)`, with the changes under Added, Changed or Fixed. The release page uses that section as its notes, and the workflow stops if the section is missing.

## Pull requests

- Keep each pull request small and focused on one thing.
- All three checks above must pass.
- Add or update a test when you change logic that is already tested.
- Describe how you tested the change: what you ran, on which macOS version, with which player.
- Do not reformat or reorganise code you are not otherwise changing.
- For a visible change, include a screenshot or short recording.

## Contributing a plugin

Plugins are shader-only: no JavaScript, no native code, no network.

1. Put your plugin in `plugins-examples/<id>/` with a `manifest.json` and a shader file. The folder name must equal the manifest `id`.
2. Follow [docs/plugins/CONTRACT.md](docs/plugins/CONTRACT.md). The [plugin guide](docs/plugins/README.md) explains how to build and test one, including with an AI assistant.
3. **Submit original work only.** Write the shader yourself, or start from a shader whose licence allows reuse (for example MIT, CC0 or CC-BY). Keep any required credit in the shader's first comment line, and name the source and its licence in the pull request. Shaders posted on Shadertoy, blogs or in other projects are usually still someone else's copyright, even when they are free to view.
   - **AI-generated code counts too.** An AI model can reproduce a well-known shader from memory, and the result is still someone else's work. If an AI's output looks like a shader you have seen before, do not submit it. Write your own, or use one with a licence that allows reuse.
   - **Say how the shader was made** in the pull request: written by hand, drafted with an AI assistant from your own description, or copied from a licensed source (with the link and licence).
   - When in doubt, leave it out. A plain shader you wrote yourself is always welcome.
4. By opening the pull request you state that you offer the plugin under this repository's licence.
5. Check that it is calm (no flashing), readable over lyrics, and smooth on a modest Mac.

## Content rules

- Do not put copyrighted lyrics or music in tests, fixtures or screenshots. Use the bundled demo tracks instead (see `public/demo/LICENSE.txt`).
- Do not include personal data in screenshots, recordings or logs: no real usernames, home paths, account names, or listening history. Replace home paths with `~`.

## Licence

SeethruHUD is released under the [GNU General Public License v3.0 or later](LICENSE). By contributing, you agree that your contribution is offered under the same licence (shader examples in `plugins-examples/` under MIT).

## Questions

Ask in [GitHub Issues](https://github.com/AneelllK/SeethruHUD/issues). If GitHub Discussions is enabled on the repository, you can use it for open-ended questions.
