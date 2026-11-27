//! Now-playing bridge. Apple Music (Music.app) and the Spotify desktop app are polled
//! through one `osascript` run (precise, unchanged). Everything else that publishes to
//! macOS "Now Playing" (browsers, Amazon Music, other players) comes from a long-lived
//! `mediaremote-adapter` helper (see `now_playing.rs`, `helpers/mediaremote`). The
//! active source is picked and emitted to the frontend as the `apple-music-sync` event.

use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::now_playing;

pub const EVENT: &str = "apple-music-sync";
/// Poll cadence while a track is playing (position sync and track changes).
const POLL_PLAYING: Duration = Duration::from_secs(1);
/// Backed-off cadence while paused: nothing to sync, only waiting for play.
const POLL_PAUSED: Duration = Duration::from_secs(2);
/// Backed-off cadence while both players are closed, or after an error.
const POLL_IDLE: Duration = Duration::from_secs(4);
const FIELD_SEP: &str = "||";
/// Separates the Music and Spotify answers in the combined script's output
/// (ASCII record separator, so no track title can contain it in practice).
const SECTION_SEP: char = '\u{1e}';
const STALL_AFTER: Duration = Duration::from_secs(3);
const STALL_MESSAGE: &str = "Apple Music or Spotify has not answered yet. macOS may be showing a prompt \
     asking to let this app control Music or Spotify — choose Allow.";

static PAUSED: AtomicBool = AtomicBool::new(false);

/// Pauses or resumes polling. While paused no osascript process is spawned.
pub fn set_paused(paused: bool) {
    PAUSED.store(paused, Ordering::SeqCst);
}

/// Queries both players in one run and answers `<music>␞<spotify>`, each part in
/// the per-app format parsed by `parse` / `parse_spotify`.
///
/// The `is running` guards matter: a bare `tell application "Music"` (or
/// "Spotify") launches the app, so polling without them would reopen it every
/// second after the user quits it.
///
/// The Spotify part (`SPOTIFY_SCRIPT`, passed as argv item 1) is compiled with
/// `run script` only once Spotify is known to run: compiling a `tell application
/// "Spotify"` block with Spotify's terms fails when Spotify is not installed,
/// which would break the Music query too. Each part catches its own errors, so a
/// denied Automation permission for one app does not hide the other.
const SCRIPT: &str = r#"on run argv
    set m to "NOT_RUNNING"
    if application "Music" is running then
        try
            tell application "Music"
                if player state is playing then
                    set t to current track
                    set m to name of t & "||" & artist of t & "||" & album of t & "||" & (duration of t as string) & "||" & (player position as string)
                else
                    set m to "PAUSED"
                end if
            end tell
        on error errMsg number errNum
            set m to "ERROR||" & errNum & "||" & errMsg
        end try
    end if
    set s to "NOT_RUNNING"
    if application "Spotify" is running then
        try
            set s to run script (item 1 of argv)
        on error errMsg number errNum
            set s to "ERROR||" & errNum & "||" & errMsg
        end try
    end if
    return m & (character id 30) & s
end run"#;

/// Spotify's query, compiled at run time by `SCRIPT`. `duration` is in
/// milliseconds, `player position` in seconds; `artwork url` is an https URL.
const SPOTIFY_SCRIPT: &str = r#"tell application "Spotify"
    if player state is playing then
        set t to current track
        set u to ""
        try
            set u to artwork url of t
        end try
        if u is missing value then set u to ""
        return name of t & "||" & artist of t & "||" & album of t & "||" & (duration of t as string) & "||" & (player position as string) & "||" & u
    else
        return "PAUSED"
    end if
end tell"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Status {
    Playing,
    Paused,
    NotRunning,
    Error,
}

impl Status {
    /// How often to ask AppleScript while it reports this status.
    fn poll_interval(self) -> Duration {
        match self {
            Status::Playing => POLL_PLAYING,
            Status::Paused => POLL_PAUSED,
            Status::NotRunning | Status::Error => POLL_IDLE,
        }
    }
}

/// Which player a `MusicSync` describes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Music,
    Spotify,
    /// Safari, Chrome, Edge, Firefox, Arc… (YouTube, SoundCloud, Amazon Music web, …).
    Browser,
    /// The Amazon Music desktop app.
    Amazon,
    /// Any other app that publishes to Now Playing.
    Other,
    #[default]
    None,
}

impl Source {
    fn app_name(self) -> &'static str {
        match self {
            Source::Music => "Music",
            Source::Spotify => "Spotify",
            Source::Browser => "Browser",
            Source::Amazon => "Amazon Music",
            Source::Other => "Now Playing",
            Source::None => "Music or Spotify",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MusicSync {
    pub status: Status,
    pub track: String,
    pub artist: String,
    pub album: String,
    /// Track length in seconds (0 when unknown). Helps match lyrics.
    pub duration_sec: f64,
    pub position_sec: f64,
    /// Only set when `status` is `ERROR`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The player this describes; `none` when neither runs.
    pub source: Source,
    /// Name of the app for Now Playing sources ("Safari", "Amazon Music"); absent for
    /// Apple Music and Spotify.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// `false` when the app reports no playback position and `position_sec` is only
    /// an estimate (time since the track was first seen). Absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_known: Option<bool>,
}

impl MusicSync {
    pub(crate) fn idle(status: Status) -> Self {
        Self {
            status,
            track: String::new(),
            artist: String::new(),
            album: String::new(),
            duration_sec: 0.0,
            position_sec: 0.0,
            error: None,
            source: Source::None,
            app: None,
            position_known: None,
        }
    }

    pub(crate) fn error(message: impl Into<String>) -> Self {
        Self {
            error: Some(message.into()),
            ..Self::idle(Status::Error)
        }
    }

    pub(crate) fn with_source(mut self, source: Source) -> Self {
        self.source = source;
        self
    }

    pub(crate) fn with_app(mut self, app: &str) -> Self {
        self.app = Some(app.to_owned());
        self
    }

    /// `track||artist||album`, the same key the artwork and the frontend use.
    fn key(&self) -> String {
        format!("{}{FIELD_SEP}{}{FIELD_SEP}{}", self.track, self.artist, self.album)
    }
}

/// AppleScript formats numbers with the system locale, so "83,4" is valid.
fn number(s: &str) -> Option<f64> {
    s.trim().replace(',', ".").parse::<f64>().ok().filter(|n| n.is_finite())
}

/// `ERROR||<number>||<message>` from a part's `on error` handler.
fn parse_error(rest: &str, source: Source) -> MusicSync {
    let (code, message) = rest.split_once(FIELD_SEP).unwrap_or(("", rest));
    let sync = if code.trim() == "-1743" {
        // The user declined the Automation permission for this app.
        MusicSync::error(format!(
            "Automation access to {} was denied. Allow it in System Settings → \
             Privacy & Security → Automation.",
            source.app_name()
        ))
    } else {
        MusicSync::error(format!("{}: {}", source.app_name(), message.trim()))
    };
    sync.with_source(source)
}

/// Splits `raw` into `n` fields from the right, so a track title that itself
/// contains `||` stays intact. Fields are returned left to right.
fn fields_from_right(raw: &str, n: usize) -> Option<Vec<&str>> {
    let mut fields: Vec<&str> = raw.rsplitn(n, FIELD_SEP).collect();
    if fields.len() != n {
        return None;
    }
    fields.reverse();
    Some(fields)
}

/// Parses Music's part of the output: `PAUSED`, `NOT_RUNNING`, `ERROR||…` or
/// `track||artist||album||duration_sec||position_sec`.
pub fn parse(raw: &str) -> MusicSync {
    parse_part(raw, Source::Music, 1.0).0
}

/// Parses Spotify's part: like Music's, but the duration is in milliseconds and
/// the artwork URL follows the position. Returns the URL (when non-empty) too.
pub fn parse_spotify(raw: &str) -> (MusicSync, Option<String>) {
    parse_part(raw, Source::Spotify, 1000.0)
}

fn parse_part(raw: &str, source: Source, duration_divisor: f64) -> (MusicSync, Option<String>) {
    let raw = raw.trim();
    match raw {
        "PAUSED" => return (MusicSync::idle(Status::Paused).with_source(source), None),
        "NOT_RUNNING" => return (MusicSync::idle(Status::NotRunning).with_source(source), None),
        _ => {}
    }
    if let Some(rest) = raw.strip_prefix("ERROR||") {
        return (parse_error(rest, source), None);
    }

    let with_url = source == Source::Spotify;
    let Some(f) = fields_from_right(raw, if with_url { 6 } else { 5 }) else {
        let err = MusicSync::error(format!("unexpected osascript output: {raw:?}"));
        return (err.with_source(source), None);
    };
    let (track, artist, album, duration, position) = (f[0], f[1], f[2], f[3], f[4]);
    let url = with_url.then(|| f[5].trim()).filter(|u| !u.is_empty()).map(str::to_owned);

    let sync = match number(position) {
        Some(position_sec) => MusicSync {
            status: Status::Playing,
            track: track.trim().to_owned(),
            artist: artist.trim().to_owned(),
            album: album.trim().to_owned(),
            duration_sec: (number(duration).unwrap_or(0.0) / duration_divisor).max(0.0),
            position_sec: position_sec.max(0.0),
            error: None,
            source,
            app: None,
            position_known: None,
        },
        None => MusicSync::error(format!("unreadable player position: {position:?}")).with_source(source),
    };
    (sync, url)
}

/// One poll's answer for both players.
#[derive(Debug, Clone, PartialEq)]
pub struct Poll {
    pub music: MusicSync,
    pub spotify: MusicSync,
    /// Spotify's artwork URL, only while Spotify plays.
    pub spotify_artwork_url: Option<String>,
}

/// Parses the combined script's stdout (`<music>␞<spotify>`).
pub fn parse_poll(raw: &str) -> Result<Poll, MusicSync> {
    let Some((music, spotify)) = raw.split_once(SECTION_SEP) else {
        return Err(MusicSync::error(format!("unexpected osascript output: {:?}", raw.trim())));
    };
    let (spotify, spotify_artwork_url) = parse_spotify(spotify);
    Ok(Poll { music: parse(music), spotify, spotify_artwork_url })
}

/// Picks what to report. A playing source wins; if both play, the one reported
/// last time (`last`) stays, so the overlay does not flap between them. If none
/// plays, the paused one (again preferring `last`), then an error, else
/// NOT_RUNNING with source `none`. Ties without a `last` go to Music.
pub fn select(music: &MusicSync, spotify: &MusicSync, last: Source) -> MusicSync {
    let both = [music, spotify];
    for status in [Status::Playing, Status::Paused, Status::Error] {
        let mut hits = both.iter().filter(|s| s.status == status);
        if let Some(first) = hits.next() {
            let pick = std::iter::once(first)
                .chain(hits)
                .find(|s| s.source == last)
                .unwrap_or(first);
            return (*pick).clone();
        }
    }
    MusicSync::idle(Status::NotRunning)
}

/// Shared state of the AppleScript poller and the Now Playing helper thread. Both
/// feed it, and every emit is composed from it under the lock, so the two sources can
/// never emit out of order or disagree about which one is active.
struct Hub {
    /// Last AppleScript answer (`None` before the first poll).
    apple: Option<Result<Poll, MusicSync>>,
    /// When that answer arrived (epoch µs). Music / Spotify report the position at the end of the query.
    apple_at_us: i64,
    /// The system Now Playing item and the app label shown for it.
    item: Option<(now_playing::Item, String)>,
    /// Identity of `item` and when it was first seen (position fallback).
    first_seen: Option<(String, i64)>,
    /// Source reported last, for sticky selection.
    last: Source,
    /// Source reported last, `none` included: what `current_artwork` follows.
    reported: Source,
    /// Key and artwork URL of the last Spotify track seen playing.
    spotify: Option<(String, String)>,
}

static HUB: Mutex<Hub> =
    Mutex::new(Hub { apple: None, apple_at_us: 0, item: None, first_seen: None, last: Source::None, reported: Source::None, spotify: None });

fn hub() -> std::sync::MutexGuard<'static, Hub> {
    HUB.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_epoch_us() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_micros() as i64).unwrap_or(0)
}

impl Hub {
    fn set_apple(&mut self, polled: Result<Poll, MusicSync>) {
        if let Ok(poll) = &polled {
            if poll.spotify.status == Status::Playing {
                self.spotify = poll.spotify_artwork_url.clone().map(|url| (poll.spotify.key(), url));
            }
        }
        self.apple = Some(polled);
        self.apple_at_us = now_epoch_us();
    }

    fn set_item(&mut self, item: Option<(now_playing::Item, String)>) {
        match &item {
            Some((it, _)) => {
                let id = format!("{}|{}|{}|{}", it.bundle, it.title, it.artist, it.album);
                if self.first_seen.as_ref().map(|(seen, _)| seen) != Some(&id) {
                    self.first_seen = Some((id, now_epoch_us()));
                }
            }
            None => self.first_seen = None,
        }
        self.item = item;
    }

    /// What to report right now.
    fn compose(&mut self) -> MusicSync {
        let now = now_epoch_us();
        let apple = match &self.apple {
            Some(Ok(poll)) => aged(select(&poll.music, &poll.spotify, self.last), self.apple_at_us, now),
            Some(Err(err)) => err.clone(),
            None => MusicSync::idle(Status::NotRunning),
        };
        let first_seen = self.first_seen.as_ref().map_or(now, |(_, at)| *at);
        let np = self.item.as_ref().and_then(|(item, app)| now_playing::to_sync(item, app, now, first_seen));
        let sync = now_playing::choose(&apple, np.as_ref(), self.last);
        if sync.source != Source::None {
            self.last = sync.source;
        }
        self.reported = sync.source;
        sync
    }
}

/// The AppleScript answer is re-sent between polls (the poller ticks every second, a query lands ~120 ms into
/// the tick, so every other tick finds Music / Spotify not yet due). Its position must move on with the time
/// since the poll: re-sent unchanged, the overlay's clock jumped back ~0.9 s and showed the previous line again.
fn aged(mut sync: MusicSync, polled_at_us: i64, now_us: i64) -> MusicSync {
    if sync.status == Status::Playing && polled_at_us > 0 {
        sync.position_sec += (now_us - polled_at_us).max(0) as f64 / 1e6;
        if sync.duration_sec > 0.0 {
            sync.position_sec = sync.position_sec.min(sync.duration_sec);
        }
    }
    sync
}

/// Updates the shared state, composes the event and emits it, all under the lock.
fn update_and_publish(app: &AppHandle, change: impl FnOnce(&mut Hub)) -> Status {
    let mut hub = hub();
    change(&mut hub);
    let sync = hub.compose();
    publish(app, &sync);
    sync.status
}

/// Runs the AppleScript. Blocking — call it from a blocking thread.
fn query() -> Result<Poll, MusicSync> {
    match Command::new("/usr/bin/osascript").args(["-e", SCRIPT, SPOTIFY_SCRIPT]).output() {
        Ok(out) if out.status.success() => parse_poll(&String::from_utf8_lossy(&out.stdout)),
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stderr = stderr.trim();
            // -1743: the user declined an Automation permission.
            if stderr.contains("-1743") {
                Err(MusicSync::error(
                    "Automation access to Music or Spotify was denied. Allow it in System Settings → \
                     Privacy & Security → Automation.",
                ))
            } else {
                Err(MusicSync::error(stderr.to_owned()))
            }
        }
        Err(err) => Err(MusicSync::error(format!("could not run osascript: {err}"))),
    }
}

/// Starts the background loops: the AppleScript poller (each query runs on the
/// blocking pool, so the async runtime and the UI thread never wait on `osascript`)
/// and the Now Playing helper thread.
pub fn spawn_poller(app: AppHandle) {
    init_artwork_dir(&app);
    spawn_helper(app.clone());
    tauri::async_runtime::spawn(async move {
        // Cadence follows the last status. Sleeping after each query (instead
        // of a fixed ticker) means a stalled query never causes catch-up polls.
        let mut tick = Duration::ZERO;
        let mut started = Instant::now();
        // How often osascript runs (by Music / Spotify's own status) and when it last did.
        // A playing browser re-emits every second without spawning anything.
        let mut apple_every = Duration::ZERO;
        let mut apple_at: Option<Instant> = None;

        loop {
            tokio::time::sleep(tick.saturating_sub(started.elapsed())).await;
            started = Instant::now();
            // Mode "off": spawn nothing, and pick up again within 100 ms of resuming.
            while PAUSED.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }

            let status;
            let apple_due = match apple_at {
                Some(at) => at.elapsed() >= apple_every,
                None => true,
            };
            if apple_due {
                let mut task = tauri::async_runtime::spawn_blocking(query);
                let joined = match tokio::time::timeout(STALL_AFTER, &mut task).await {
                    Ok(joined) => joined,
                    Err(_) => {
                        // osascript blocks for as long as macOS is showing its
                        // "allow this app to control Music/Spotify?" prompt. Say so,
                        // then keep waiting on the same process rather than stacking
                        // up new ones behind the prompt.
                        update_and_publish(&app, |hub| hub.set_apple(Err(MusicSync::error(STALL_MESSAGE))));
                        task.await
                    }
                };

                let polled = match joined {
                    Ok(result) => result,
                    Err(err) => Err(MusicSync::error(format!("poller task failed: {err}"))),
                };
                apple_every = match &polled {
                    Ok(poll) => select(&poll.music, &poll.spotify, Source::None).status,
                    Err(err) => err.status,
                }
                .poll_interval();
                apple_at = Some(Instant::now());
                status = update_and_publish(&app, |hub| hub.set_apple(polled));
            } else {
                status = update_and_publish(&app, |_| {});
            }

            tick = status.poll_interval();
        }
    });
}

fn publish(app: &AppHandle, sync: &MusicSync) {
    #[cfg(debug_assertions)]
    log(sync);

    if let Err(err) = app.emit(EVENT, sync) {
        eprintln!("[music] failed to emit {EVENT}: {err}");
    }
}

#[cfg(debug_assertions)]
fn log(sync: &MusicSync) {
    let source = sync.app.as_deref().unwrap_or(sync.source.app_name());
    match sync.status {
        Status::Playing => println!(
            "[music] PLAYING      [{source}] \"{}\" — {} @ {:.2}s{}",
            sync.track,
            sync.artist,
            sync.position_sec,
            if sync.position_known == Some(false) { " (estimated)" } else { "" }
        ),
        Status::Paused => println!("[music] PAUSED       [{source}]"),
        Status::NotRunning => println!("[music] NOT_RUNNING  (no player active)"),
        Status::Error => println!(
            "[music] ERROR        [{source}] {}",
            sync.error.as_deref().unwrap_or("unknown")
        ),
    }
}

// ---- Now Playing helper (browsers, Amazon Music, other apps) -------------------------

/// First restart delay after the helper dies, doubling up to the maximum.
const HELPER_BACKOFF_MIN: Duration = Duration::from_secs(2);
const HELPER_BACKOFF_MAX: Duration = Duration::from_secs(300);
/// A run at least this long counts as healthy and resets the backoff.
const HELPER_HEALTHY_AFTER: Duration = Duration::from_secs(30);
/// Hard cap on one helper line (artwork included is a few hundred KB).
const HELPER_MAX_LINE: usize = 16 * 1024 * 1024;

/// Pid of the running helper (0 = none), so it can be signalled at process exit.
static HELPER_PID: AtomicI32 = AtomicI32::new(0);

extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
    fn atexit(callback: extern "C" fn()) -> i32;
}
const SIGTERM: i32 = 15;
const SIGKILL: i32 = 9;

extern "C" fn stop_helper_at_exit() {
    let pid = HELPER_PID.load(Ordering::SeqCst);
    if pid > 0 {
        // SAFETY: plain signal to a child we spawned. The helper also exits by itself
        // when this process is gone (it watches its parent), so this is belt and braces.
        unsafe { kill(pid, SIGTERM) };
    }
}

/// Where the perl script and the helper dylib are.
struct HelperFiles {
    script: PathBuf,
    dylib: PathBuf,
}

impl HelperFiles {
    fn locate(app: &AppHandle) -> Option<HelperFiles> {
        let mut candidates: Vec<(PathBuf, PathBuf)> = Vec::new();
        // Debug builds only: point at another build of the helper while testing.
        #[cfg(debug_assertions)]
        if let Some(dir) = std::env::var_os("AV_MEDIAREMOTE_DIR") {
            let dir = PathBuf::from(dir);
            candidates.push((dir.join("mediaremote-adapter.pl"), dir.join("libMediaRemoteAdapter.dylib")));
        }
        if let Ok(res) = app.path().resource_dir() {
            let dir = res.join("mediaremote");
            candidates.push((dir.join("mediaremote-adapter.pl"), dir.join("libMediaRemoteAdapter.dylib")));
        }
        #[cfg(debug_assertions)]
        {
            let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("helpers/mediaremote");
            candidates.push((dir.join("mediaremote-adapter.pl"), dir.join("build/libMediaRemoteAdapter.dylib")));
        }
        candidates.into_iter().find_map(|(script, dylib)| {
            let usable = script.is_file() && dylib.metadata().is_ok_and(|m| m.is_file() && m.len() > 0);
            usable.then_some(HelperFiles { script, dylib })
        })
    }
}

/// App labels already resolved for bundle ids this module does not know by name.
static APP_NAMES: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// Label for the app behind `bundle`: the built-in table, else the app's name from
/// Spotlight (`mdfind`, once per bundle id), else a prettified bundle id.
fn app_label(bundle: &str) -> String {
    if bundle.is_empty() {
        return String::new();
    }
    if let Some(name) = now_playing::known_name(bundle) {
        return name.to_owned();
    }
    if let Some((_, name)) = APP_NAMES.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(b, _)| b == bundle) {
        return name.clone();
    }
    let from_spotlight = now_playing::is_plain_bundle_id(bundle)
        .then(|| {
            let query = format!("kMDItemCFBundleIdentifier == '{bundle}'");
            let out = Command::new("/usr/bin/mdfind").arg(query).output().ok()?;
            let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
            let path = stdout.lines().find(|l| l.ends_with(".app"))?;
            let stem = std::path::Path::new(path).file_stem()?.to_str()?.to_owned();
            Some(stem).filter(|n| !n.is_empty())
        })
        .flatten();
    let name = from_spotlight.unwrap_or_else(|| now_playing::fallback_name(bundle));
    let mut names = APP_NAMES.lock().unwrap_or_else(|e| e.into_inner());
    if names.len() >= 32 {
        names.remove(0);
    }
    names.push((bundle.to_owned(), name.clone()));
    name
}

/// Starts the one long-lived helper on its own thread. Lazy in two ways: nothing is
/// spawned while the mode is "off", and the helper is restarted (with backoff) only
/// if it dies. A helper that cannot work (a future macOS blocking it) is logged once
/// and otherwise silent: Music and Spotify keep working as before.
fn spawn_helper(app: AppHandle) {
    // SAFETY: registering a plain `extern "C"` callback.
    unsafe { atexit(stop_helper_at_exit) };
    let _ = std::thread::Builder::new().name("now-playing-helper".into()).spawn(move || helper_loop(&app));
}

fn helper_loop(app: &AppHandle) {
    if !std::path::Path::new("/usr/bin/perl").is_file() {
        eprintln!("[now-playing] /usr/bin/perl not found; browser / Amazon Music now-playing is unavailable");
        return;
    }
    let Some(files) = HelperFiles::locate(app) else {
        eprintln!("[now-playing] helper files not found; browser / Amazon Music now-playing is unavailable");
        return;
    };
    let mut backoff = HELPER_BACKOFF_MIN;
    let mut reported_failure = false;
    loop {
        while PAUSED.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(500));
        }
        let started = Instant::now();
        let run = run_helper(app, &files);
        // Whatever it reported is gone with it.
        update_and_publish(app, |hub| hub.set_item(None));
        if run.stopped_for_pause {
            continue;
        }
        if started.elapsed() >= HELPER_HEALTHY_AFTER {
            backoff = HELPER_BACKOFF_MIN;
            reported_failure = false;
        } else {
            backoff = (backoff * 2).min(HELPER_BACKOFF_MAX);
            if !reported_failure {
                reported_failure = true;
                eprintln!(
                    "[now-playing] helper stopped ({}); browser / Amazon Music now-playing is off, retrying with backoff",
                    run.detail
                );
            }
        }
        std::thread::sleep(backoff);
    }
}

struct HelperRun {
    stopped_for_pause: bool,
    detail: String,
}

/// Runs one helper process until it ends, feeding its lines into the shared state.
fn run_helper(app: &AppHandle, files: &HelperFiles) -> HelperRun {
    let mut child = match Command::new("/usr/bin/perl")
        .arg(&files.script)
        .arg(&files.dylib)
        .args(["stream", "--micros", "--debounce=150"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(err) => return HelperRun { stopped_for_pause: false, detail: format!("could not start: {err}") },
    };
    let pid = child.id() as i32;
    HELPER_PID.store(pid, Ordering::SeqCst);
    #[cfg(debug_assertions)]
    println!("[now-playing] helper started (pid {pid})");

    let done = std::sync::Arc::new(AtomicBool::new(false));
    let paused = std::sync::Arc::new(AtomicBool::new(false));
    let last_error = std::sync::Arc::new(Mutex::new(String::new()));

    // stderr: keep the last line for the log.
    if let Some(stderr) = child.stderr.take() {
        let last_error = last_error.clone();
        let _ = std::thread::Builder::new().name("now-playing-stderr".into()).spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                *last_error.lock().unwrap_or_else(|e| e.into_inner()) = line.chars().take(300).collect();
            }
        });
    }
    // Mode "off": stop the helper (SIGTERM, then SIGKILL if it lingers).
    {
        let (done, paused) = (done.clone(), paused.clone());
        let _ = std::thread::Builder::new().name("now-playing-watch".into()).spawn(move || {
            while !done.load(Ordering::SeqCst) {
                if PAUSED.load(Ordering::SeqCst) {
                    paused.store(true, Ordering::SeqCst);
                    // SAFETY: signals our own child (the pid is only reused after `wait`, below `done`).
                    unsafe { kill(pid, SIGTERM) };
                    for _ in 0..20 {
                        std::thread::sleep(Duration::from_millis(100));
                        if done.load(Ordering::SeqCst) {
                            return;
                        }
                    }
                    unsafe { kill(pid, SIGKILL) };
                    return;
                }
                std::thread::sleep(Duration::from_millis(400));
            }
        });
    }

    let mut tracker = now_playing::Tracker::new();
    let mut shown: Option<now_playing::Item> = None;
    let mut bad_lines = 0u32;
    if let Some(stdout) = child.stdout.take() {
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.by_ref().take(HELPER_MAX_LINE as u64).read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let line = String::from_utf8_lossy(&buf);
            match tracker.apply_line(&line, now_epoch_us()) {
                Ok(_) => {
                    let item = tracker.item();
                    if item != shown {
                        let labelled = item.clone().map(|it| {
                            let name = app_label(&it.bundle);
                            (it, name)
                        });
                        update_and_publish(app, |hub| hub.set_item(labelled));
                        shown = item;
                    }
                }
                Err(_) => bad_lines += 1,
            }
        }
    }
    done.store(true, Ordering::SeqCst);
    let status = child.wait();
    HELPER_PID.store(0, Ordering::SeqCst);

    let mut detail = match status {
        Ok(status) => status.to_string(),
        Err(err) => format!("wait failed: {err}"),
    };
    let err_line = last_error.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if !err_line.is_empty() {
        detail.push_str(&format!(", stderr: {err_line}"));
    }
    if bad_lines > 0 {
        detail.push_str(&format!(", {bad_lines} unreadable lines"));
    }
    HelperRun { stopped_for_pause: paused.load(Ordering::SeqCst), detail }
}

// ---- Album artwork -------------------------------------------------------------

/// Cheap probe: identifies the current track without touching its artwork. Same
/// `is running` guard as `SCRIPT`, so it never launches Music.
const KEY_SCRIPT: &str = r#"if application "Music" is running then
    tell application "Music"
        if player state is stopped then return "NONE"
        try
            set t to current track
            return name of t & "||" & artist of t & "||" & album of t
        on error
            return "NONE"
        end try
    end tell
else
    return "NOT_RUNNING"
end if"#;

/// Writes the raw artwork bytes of the current track to the file named by `argv`
/// and answers with the track key (`OK||key`), or `NOART||key` when it has none.
const ARTWORK_SCRIPT: &str = r#"on run argv
    set outPath to item 1 of argv
    if application "Music" is not running then return "NOT_RUNNING"
    tell application "Music"
        if player state is stopped then return "NONE"
        set t to current track
        set k to name of t & "||" & artist of t & "||" & album of t
        if (count of artworks of t) is 0 then return "NOART||" & k
        set a to raw data of artwork 1 of t
    end tell
    set f to open for access POSIX file outPath with write permission
    try
        set eof f to 0
        write a to f
    end try
    close access f
    return "OK||" & k
end run"#;

/// Longest side of the artwork handed to the frontend. The palette is taken from a
/// ~32 px copy, so 96 px keeps the IPC payload to a few KB.
const ARTWORK_PX: &str = "96";

/// Current track's artwork as a small PNG, base64 encoded.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Artwork {
    /// `track||artist||album`, so the frontend can tell which track this belongs to.
    pub key: String,
    pub mime: String,
    pub data_base64: String,
}

/// Last successful lookup. Only artwork that was found is cached (a track that had
/// none yet may get it a moment later, e.g. streaming tracks), so `None` results are
/// re-probed, but only through the cheap key script.
static ARTWORK_CACHE: Mutex<Option<Artwork>> = Mutex::new(None);

/// What a `KEY_SCRIPT` / `ARTWORK_SCRIPT` answer means.
#[derive(Debug, PartialEq, Eq)]
enum ArtworkProbe {
    /// Music is closed or has no current track.
    Nothing,
    /// A track without artwork.
    NoArtwork(String),
    /// A track whose artwork was written to the temp file.
    Written(String),
    /// A track key only (from `KEY_SCRIPT`).
    Key(String),
}

fn parse_probe(raw: &str) -> ArtworkProbe {
    let raw = raw.trim();
    if raw.is_empty() || raw == "NONE" || raw == "NOT_RUNNING" {
        return ArtworkProbe::Nothing;
    }
    if let Some(key) = raw.strip_prefix("NOART||") {
        return ArtworkProbe::NoArtwork(key.to_owned());
    }
    if let Some(key) = raw.strip_prefix("OK||") {
        return ArtworkProbe::Written(key.to_owned());
    }
    ArtworkProbe::Key(raw.to_owned())
}

fn osascript(args: &[&str]) -> Option<String> {
    let out = Command::new("/usr/bin/osascript").args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Shrinks the artwork with the system `sips` (any source format, PNG out). Falls
/// back to the original bytes if it fails.
fn shrink(src: &std::path::Path, dst: &std::path::Path) -> Option<Vec<u8>> {
    let ok = Command::new("/usr/bin/sips")
        .args(["-s", "format", "png", "-Z", ARTWORK_PX])
        .arg(src)
        .arg("--out")
        .arg(dst)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    let bytes = if ok { std::fs::read(dst).ok() } else { None };
    bytes.or_else(|| std::fs::read(src).ok()).filter(|b| !b.is_empty())
}

fn mime_of(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else {
        "image/png"
    }
}

/// Private folder for transient artwork files: `<app cache>/artwork`, created 0700.
/// Set once by `spawn_poller`; artwork is skipped if it could not be made safely.
static ARTWORK_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();

fn init_artwork_dir(app: &AppHandle) {
    ARTWORK_DIR.get_or_init(|| {
        let dir = app.path().app_cache_dir().ok()?.join("artwork");
        private_dir(&dir).then_some(dir)
    });
}

/// Creates `dir` (mode 0700) if needed and accepts it only if it is a real
/// directory (not a symlink) owned by this user with no group/other access.
fn private_dir(dir: &std::path::Path) -> bool {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    if let Some(parent) = dir.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::DirBuilder::new().mode(0o700).create(dir);
    let Ok(meta) = std::fs::symlink_metadata(dir) else { return false };
    if !meta.is_dir() || meta.uid() != unsafe { libc_getuid() } {
        return false;
    }
    if meta.permissions().mode() & 0o077 != 0 {
        return std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).is_ok();
    }
    true
}

extern "C" {
    #[link_name = "getuid"]
    fn libc_getuid() -> u32;
}

/// The raw and shrunk file paths for one artwork source inside the private folder.
fn artwork_paths(source: &str) -> Option<(PathBuf, PathBuf)> {
    let dir = ARTWORK_DIR.get()?.as_ref()?;
    Some((dir.join(format!("{source}.bin")), dir.join(format!("{source}.png"))))
}

/// Music's current artwork, exported through AppleScript.
fn fetch_music_artwork() -> Option<Artwork> {
    use base64::Engine;
    let mut cache = ARTWORK_CACHE.lock().unwrap_or_else(|e| e.into_inner());

    // Cheap probe first: if the track is the cached one, no artwork export is needed.
    let probe_key = match parse_probe(&osascript(&["-e", KEY_SCRIPT])?) {
        ArtworkProbe::Key(k) => k,
        _ => {
            *cache = None;
            return None;
        }
    };
    if let Some(hit) = cache.as_ref().filter(|a| a.key == probe_key) {
        return Some(hit.clone());
    }

    let (raw, small) = artwork_paths("music")?;
    let cleanup = || {
        let _ = std::fs::remove_file(&raw);
        let _ = std::fs::remove_file(&small);
    };
    cleanup();
    let answer = osascript(&["-e", ARTWORK_SCRIPT, &raw.to_string_lossy()]);
    let result = match answer.as_deref().map(parse_probe) {
        Some(ArtworkProbe::Written(key)) => shrink(&raw, &small).map(|bytes| Artwork {
            key,
            mime: mime_of(&bytes).to_owned(),
            data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        }),
        _ => None,
    };
    cleanup();
    *cache = result.clone();
    result
}

/// Spotify artwork already downloaded, keyed by its URL (tracks of one album share
/// a cover, so the key is swapped in on a hit rather than refetching).
static SPOTIFY_ARTWORK_CACHE: Mutex<Option<(String, Artwork)>> = Mutex::new(None);

/// Only Spotify's image CDNs, over https, with a plain host (no userinfo, port or
/// odd characters), so the URL handed to `curl` cannot point anywhere else.
pub fn is_allowed_artwork_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.') {
        return false;
    }
    let host = host.to_ascii_lowercase();
    ["scdn.co", "spotifycdn.com"]
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

/// Downloads Spotify's cover for `key` from `url` and shrinks it like Music's.
fn fetch_spotify_artwork(key: &str, url: &str) -> Option<Artwork> {
    use base64::Engine;
    if !is_allowed_artwork_url(url) {
        return None;
    }
    let mut cache = SPOTIFY_ARTWORK_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, hit)) = cache.as_ref().filter(|(cached, _)| cached == url) {
        return Some(Artwork { key: key.to_owned(), ..hit.clone() });
    }

    let (raw, small) = artwork_paths("spotify")?;
    let cleanup = || {
        let _ = std::fs::remove_file(&raw);
        let _ = std::fs::remove_file(&small);
    };
    cleanup();
    let downloaded = Command::new("/usr/bin/curl")
        .args(["-fsSL", "--max-time", "5", "--max-filesize", "5000000"])
        .args(["--proto", "=https", "--proto-redir", "=https", "-o"])
        .arg(&raw)
        .arg(url)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    let result = downloaded
        .then(|| shrink(&raw, &small))
        .flatten()
        .map(|bytes| Artwork {
            key: key.to_owned(),
            mime: mime_of(&bytes).to_owned(),
            data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        });
    cleanup();
    if let Some(art) = &result {
        *cache = Some((url.to_owned(), art.clone()));
    }
    result
}

/// Artwork of the current Now Playing item, last decoded (keyed by track).
static NOW_PLAYING_ARTWORK_CACHE: Mutex<Option<Artwork>> = Mutex::new(None);

/// The Now Playing item's artwork (the helper sends it base64, in whatever size and
/// format the app uses), shrunk like the others. `None` until the app provides one.
fn fetch_now_playing_artwork() -> Option<Artwork> {
    use base64::Engine;
    let item = hub().item.as_ref().map(|(item, _)| item.clone())?;
    let key = item.key();
    #[cfg(debug_assertions)]
    let key_for_log = key.clone();
    let mut cache = NOW_PLAYING_ARTWORK_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(hit) = cache.as_ref().filter(|a| a.key == key) {
        return Some(hit.clone());
    }
    let encoded = item.artwork_base64?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(encoded.as_bytes()).ok().filter(|b| !b.is_empty())?;

    let (raw, small) = artwork_paths("np")?;
    let cleanup = || {
        let _ = std::fs::remove_file(&raw);
        let _ = std::fs::remove_file(&small);
    };
    cleanup();
    let result = std::fs::write(&raw, &bytes).ok().and_then(|_| shrink(&raw, &small)).map(|bytes| Artwork {
        key,
        mime: mime_of(&bytes).to_owned(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
    });
    cleanup();
    #[cfg(debug_assertions)]
    match &result {
        Some(a) => println!("[music] artwork [now playing] \"{}\": {} source bytes -> {} base64 chars ({})", a.key, bytes.len(), a.data_base64.len(), a.mime),
        None => println!("[music] artwork [now playing] \"{key_for_log}\": could not be converted"),
    }
    if result.is_some() {
        *cache = result.clone();
    }
    result
}

fn fetch_artwork() -> Option<Artwork> {
    let (source, spotify) = {
        let hub = hub();
        (hub.reported, hub.spotify.clone())
    };
    match source {
        Source::Spotify => {
            let (key, url) = spotify?;
            fetch_spotify_artwork(&key, &url)
        }
        Source::Browser | Source::Amazon | Source::Other => fetch_now_playing_artwork(),
        // Before the first poll, or with neither playing, Music's guarded probe
        // answers as it always has.
        Source::Music | Source::None => fetch_music_artwork(),
    }
}

/// Artwork of the active player's current track (small PNG, base64), or `null`
/// when nothing plays or the track has none. Apple Music artwork is exported
/// through AppleScript, cached per track; Spotify's is downloaded from its CDN,
/// cached per URL; a browser's or other app's comes from Now Playing. Never
/// launches Music or Spotify.
#[tauri::command]
pub async fn current_artwork() -> Option<Artwork> {
    tauri::async_runtime::spawn_blocking(fetch_artwork).await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn republished_apple_position_moves_on_with_time() {
        let playing = parse("Song||Artist||Album||200||10.0\n");
        assert_eq!(playing.status, Status::Playing);
        let later = aged(playing.clone(), 1_000_000, 1_900_000);
        assert!((later.position_sec - 10.9).abs() < 1e-9);
        // Never past the end, never backwards, paused positions stay put.
        assert!((aged(playing.clone(), 1_000_000, 1_000_000 + 500_000_000).position_sec - 200.0).abs() < 1e-9);
        assert!((aged(playing.clone(), 2_000_000, 1_000_000).position_sec - 10.0).abs() < 1e-9);
        let mut paused = playing;
        paused.status = Status::Paused;
        assert!((aged(paused, 1_000_000, 1_900_000).position_sec - 10.0).abs() < 1e-9);
    }

    fn scratch(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("av-artdir-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        let _ = std::fs::remove_file(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn private_dir_is_created_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let base = scratch("create");
        let dir = base.join("cache").join("artwork");
        assert!(private_dir(&dir));
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn private_dir_tightens_loose_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let base = scratch("loose");
        let dir = base.join("artwork");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert!(private_dir(&dir));
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn private_dir_rejects_symlink() {
        let base = scratch("link");
        let target = base.join("elsewhere");
        std::fs::create_dir(&target).unwrap();
        let dir = base.join("artwork");
        std::os::unix::fs::symlink(&target, &dir).unwrap();
        assert!(!private_dir(&dir));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn parses_playing() {
        let sync = parse("Blue in Green||Miles Davis||Kind of Blue||337.5||83.412\n");
        assert_eq!(sync.status, Status::Playing);
        assert_eq!(sync.track, "Blue in Green");
        assert_eq!(sync.artist, "Miles Davis");
        assert_eq!(sync.album, "Kind of Blue");
        assert!((sync.duration_sec - 337.5).abs() < 1e-9);
        assert!((sync.position_sec - 83.412).abs() < 1e-9);
        assert_eq!(sync.error, None);
    }

    #[test]
    fn parses_idle_states() {
        assert_eq!(parse("PAUSED\n"), MusicSync::idle(Status::Paused).with_source(Source::Music));
        assert_eq!(parse("NOT_RUNNING"), MusicSync::idle(Status::NotRunning).with_source(Source::Music));
    }

    #[test]
    fn accepts_comma_decimal_locales() {
        assert!((parse("Song||Artist||Album||200,25||12,5").position_sec - 12.5).abs() < 1e-9);
    }

    #[test]
    fn keeps_separator_inside_track_title() {
        let sync = parse("A || B||Artist||Album||9||1.0");
        assert_eq!(sync.track, "A || B");
        assert_eq!(sync.artist, "Artist");
    }

    #[test]
    fn allows_empty_artist() {
        let sync = parse("Voice Memo||||||12||4.0");
        assert_eq!(sync.status, Status::Playing);
        assert_eq!(sync.track, "Voice Memo");
        assert_eq!(sync.artist, "");
    }

    #[test]
    fn rejects_garbage() {
        assert_eq!(parse("").status, Status::Error);
        assert_eq!(parse("just one field").status, Status::Error);
        assert_eq!(parse("Song||Artist||Album||9||soon").status, Status::Error);
    }

    #[test]
    fn serializes_the_event_contract() {
        let json = serde_json::to_value(parse("Song||Artist||Album||180||2.5")).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "status": "PLAYING",
                "track": "Song",
                "artist": "Artist",
                "album": "Album",
                "duration_sec": 180.0,
                "position_sec": 2.5,
                "source": "music"
            })
        );
        let idle = serde_json::to_value(select(&parse("NOT_RUNNING"), &parse_spotify("NOT_RUNNING").0, Source::None)).unwrap();
        assert_eq!(idle["status"], "NOT_RUNNING");
        assert_eq!(idle["source"], "none");
        let spotify = serde_json::to_value(parse_spotify("S||A||B||1000||0.5||").0).unwrap();
        assert_eq!(spotify["source"], "spotify");
    }

    // ---- Spotify ----

    #[test]
    fn parses_spotify_playing_with_ms_duration() {
        let (sync, url) = parse_spotify(
            "Blinding Lights||The Weeknd||After Hours||200040||12.345||https://i.scdn.co/image/ab67616d0000b273abc\n",
        );
        assert_eq!(sync.status, Status::Playing);
        assert_eq!(sync.source, Source::Spotify);
        assert_eq!(sync.track, "Blinding Lights");
        assert_eq!(sync.artist, "The Weeknd");
        assert_eq!(sync.album, "After Hours");
        assert!((sync.duration_sec - 200.04).abs() < 1e-9);
        assert!((sync.position_sec - 12.345).abs() < 1e-9);
        assert_eq!(url.as_deref(), Some("https://i.scdn.co/image/ab67616d0000b273abc"));
    }

    #[test]
    fn spotify_accepts_comma_decimals_and_empty_url() {
        let (sync, url) = parse_spotify("Song||Artist||Album||180000,0||7,25||");
        assert!((sync.duration_sec - 180.0).abs() < 1e-9);
        assert!((sync.position_sec - 7.25).abs() < 1e-9);
        assert_eq!(url, None);
    }

    #[test]
    fn spotify_keeps_separator_inside_title() {
        let (sync, _) = parse_spotify("A || B||Artist||Album||1000||1.0||https://i.scdn.co/x");
        assert_eq!(sync.track, "A || B");
        assert_eq!(sync.artist, "Artist");
    }

    #[test]
    fn spotify_idle_and_garbage() {
        assert_eq!(parse_spotify("PAUSED").0, MusicSync::idle(Status::Paused).with_source(Source::Spotify));
        assert_eq!(parse_spotify("NOT_RUNNING\n").0.status, Status::NotRunning);
        // Music's 5-field shape is not a valid Spotify answer.
        assert_eq!(parse_spotify("Song||Artist||Album||9||1.0").0.status, Status::Error);
        assert_eq!(parse_spotify("S||A||B||1000||soon||").0.status, Status::Error);
    }

    #[test]
    fn parses_part_errors() {
        let denied = parse_spotify("ERROR||-1743||Not authorized to send Apple events to Spotify.").0;
        assert_eq!(denied.status, Status::Error);
        assert_eq!(denied.source, Source::Spotify);
        assert!(denied.error.unwrap().contains("Automation access to Spotify was denied"));
        let other = parse("ERROR||-1728||Can't get current track.");
        assert_eq!(other.source, Source::Music);
        assert_eq!(other.error.as_deref(), Some("Music: Can't get current track."));
    }

    #[test]
    fn parses_combined_poll() {
        let raw = "Song||Artist||Album||180||2.5\u{1e}PAUSED\n";
        let poll = parse_poll(raw).unwrap();
        assert_eq!(poll.music.status, Status::Playing);
        assert_eq!(poll.spotify.status, Status::Paused);
        assert_eq!(poll.spotify_artwork_url, None);

        let poll = parse_poll("NOT_RUNNING\u{1e}S||A||B||90000||3,5||https://i.scdn.co/i\n").unwrap();
        assert_eq!(poll.music.status, Status::NotRunning);
        assert!((poll.spotify.duration_sec - 90.0).abs() < 1e-9);
        assert_eq!(poll.spotify_artwork_url.as_deref(), Some("https://i.scdn.co/i"));

        assert_eq!(parse_poll("NOT_RUNNING\n").unwrap_err().status, Status::Error);
    }

    // ---- source selection ----

    fn playing(source: Source, track: &str) -> MusicSync {
        MusicSync { status: Status::Playing, track: track.into(), ..MusicSync::idle(Status::Playing) }.with_source(source)
    }
    fn state(source: Source, status: Status) -> MusicSync {
        MusicSync::idle(status).with_source(source)
    }

    #[test]
    fn prefers_the_playing_source() {
        let m = state(Source::Music, Status::Paused);
        let s = playing(Source::Spotify, "S");
        assert_eq!(select(&m, &s, Source::Music).source, Source::Spotify);
        let m = playing(Source::Music, "M");
        let s = state(Source::Spotify, Status::NotRunning);
        assert_eq!(select(&m, &s, Source::Spotify).source, Source::Music);
    }

    #[test]
    fn both_playing_is_sticky() {
        let m = playing(Source::Music, "M");
        let s = playing(Source::Spotify, "S");
        assert_eq!(select(&m, &s, Source::Spotify).track, "S");
        assert_eq!(select(&m, &s, Source::Music).track, "M");
        // No history: Music wins the tie.
        assert_eq!(select(&m, &s, Source::None).track, "M");

        // Simulated polls: Spotify starts first, then Music starts too -> stays Spotify.
        let mut last = Source::None;
        for (music, spotify, want) in [
            (state(Source::Music, Status::Paused), playing(Source::Spotify, "S"), Source::Spotify),
            (playing(Source::Music, "M"), playing(Source::Spotify, "S"), Source::Spotify),
            (playing(Source::Music, "M"), state(Source::Spotify, Status::Paused), Source::Music),
            (playing(Source::Music, "M"), playing(Source::Spotify, "S"), Source::Music),
        ] {
            let got = select(&music, &spotify, last);
            assert_eq!(got.source, want);
            last = got.source;
        }
    }

    #[test]
    fn none_playing_reports_the_recent_paused_source() {
        let m = state(Source::Music, Status::Paused);
        let s = state(Source::Spotify, Status::Paused);
        assert_eq!(select(&m, &s, Source::Spotify).source, Source::Spotify);
        assert_eq!(select(&m, &s, Source::Music).source, Source::Music);
        let closed = state(Source::Music, Status::NotRunning);
        assert_eq!(select(&closed, &s, Source::Music).source, Source::Spotify);
        // A paused player outranks the other one's error.
        let err = parse("ERROR||-1||boom");
        assert_eq!(select(&err, &s, Source::Music).status, Status::Paused);
    }

    #[test]
    fn errors_and_not_running() {
        let err = parse_spotify("ERROR||-1743||denied").0;
        let closed = state(Source::Music, Status::NotRunning);
        let got = select(&closed, &err, Source::None);
        assert_eq!((got.status, got.source), (Status::Error, Source::Spotify));

        let got = select(&closed, &state(Source::Spotify, Status::NotRunning), Source::Spotify);
        assert_eq!(got, MusicSync::idle(Status::NotRunning));
        assert_eq!(got.source, Source::None);
    }

    // ---- Spotify artwork ----

    #[test]
    fn artwork_url_allow_list() {
        for ok in [
            "https://i.scdn.co/image/ab67616d0000b273",
            "https://mosaic.scdn.co/640/abc",
            "https://scdn.co/x",
            "https://image-cdn-ak.spotifycdn.com/image/ab67",
            "https://I.SCDN.CO/image/x",
            "https://i.scdn.co",
            "https://i.scdn.co?x=1",
        ] {
            assert!(is_allowed_artwork_url(ok), "{ok}");
        }
        for bad in [
            "http://i.scdn.co/image/x",
            "file:///etc/passwd",
            "https://evilscdn.co/x",
            "https://i.scdn.co.evil.com/x",
            "https://evil.com/i.scdn.co/x",
            "https://evil.com?i.scdn.co",
            "https://user@i.scdn.co/x",
            "https://evil.com@i.scdn.co/x",
            "https://i.scdn.co:8443/x",
            "https://evil.com\\@i.scdn.co/x",
            "https://i.scdn.co/x y",
            "https://i.scdn.co/x\n-o/tmp/z",
            "https://",
            "",
            " https://i.scdn.co/x",
            "-o https://i.scdn.co/x",
        ] {
            assert!(!is_allowed_artwork_url(bad), "{bad:?}");
        }
    }

    #[test]
    fn rejected_artwork_url_never_downloads() {
        assert_eq!(fetch_spotify_artwork("k", "https://example.com/a.jpg"), None);
    }

    #[test]
    fn parses_artwork_probes() {
        assert_eq!(parse_probe("NONE\n"), ArtworkProbe::Nothing);
        assert_eq!(parse_probe("NOT_RUNNING"), ArtworkProbe::Nothing);
        assert_eq!(parse_probe("NOART||A||B||C"), ArtworkProbe::NoArtwork("A||B||C".into()));
        assert_eq!(parse_probe("OK||A||B||C\n"), ArtworkProbe::Written("A||B||C".into()));
        assert_eq!(parse_probe("A||B||C\n"), ArtworkProbe::Key("A||B||C".into()));
    }

    #[test]
    fn detects_image_mime() {
        assert_eq!(mime_of(&[0xFF, 0xD8, 0xFF]), "image/jpeg");
        assert_eq!(mime_of(&[0x89, b'P', b'N', b'G']), "image/png");
    }

    /// Now Playing artwork (any size / format, base64) becomes a small PNG keyed by the
    /// reported track, through the real `sips`.
    #[cfg(target_os = "macos")]
    #[test]
    fn now_playing_artwork_is_shrunk_and_keyed() {
        use base64::Engine;
        // 2x2 red PNG.
        let png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP8z8Dwn4EIwERIAQBhNQH+3BA8OgAAAABJRU5ErkJggg==")
            .unwrap();
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']));
        let item = now_playing::Item {
            bundle: "com.apple.Safari".into(),
            title: "Artist - Song (Official Video)".into(),
            artist: "".into(),
            album: "".into(),
            duration_sec: 0.0,
            playing: true,
            rate: 1.0,
            elapsed_sec: Some(0.0),
            timestamp_epoch_us: Some(0),
            artwork_mime: Some("image/png".into()),
            artwork_base64: Some(base64::engine::general_purpose::STANDARD.encode(&png)),
        };
        ARTWORK_DIR.get_or_init(|| {
            let dir = scratch("np").join("artwork");
            private_dir(&dir).then_some(dir)
        });
        hub().set_item(Some((item, "Safari".into())));
        let art = fetch_now_playing_artwork().expect("artwork");
        assert_eq!(art.key, "Song||Artist||");
        assert_eq!(art.mime, "image/png");
        assert!(!art.data_base64.is_empty());
        hub().set_item(None);
        assert_eq!(fetch_now_playing_artwork(), None);
    }

    #[test]
    fn app_event_fields_stay_off_the_wire_for_music_and_spotify() {
        let json = serde_json::to_value(parse_spotify("S||A||B||1000||0.5||").0).unwrap();
        assert!(json.get("app").is_none());
        assert!(json.get("position_known").is_none());
        assert_eq!(serde_json::to_value(Source::Amazon).unwrap(), "amazon");
        assert_eq!(serde_json::to_value(Source::Browser).unwrap(), "browser");
        assert_eq!(serde_json::to_value(Source::Other).unwrap(), "other");
    }

    #[test]
    fn serializes_artwork() {
        let a = Artwork { key: "k".into(), mime: "image/png".into(), data_base64: "AA==".into() };
        assert_eq!(
            serde_json::to_value(a).unwrap(),
            serde_json::json!({ "key": "k", "mime": "image/png", "data_base64": "AA==" })
        );
    }
}
