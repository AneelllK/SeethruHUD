//! Pure logic for the system "Now Playing" source (browsers, Amazon Music, any app
//! that publishes to macOS Now Playing). No processes, no I/O, no clock reads: the
//! helper's JSON lines, the merged state, position extrapolation, app naming and
//! the choice between AppleScript (Music/Spotify) and Now Playing live here so
//! they can be unit-tested. `music.rs` owns the helper process and the event.
//!
//! The helper is `mediaremote-adapter` (see `helpers/mediaremote`), run as
//! `perl … stream --micros`. Each stdout line is
//! `{"type":"data","diff":bool,"payload":{…}}`. With `diff:false` the payload is the
//! whole state; with `diff:true` only changed keys are present and a `null` value
//! means the key vanished. An empty payload means nothing is playing anywhere.

use serde_json::{Map, Value};

use crate::music::{MusicSync, Source, Status};

// ---- helper output ---------------------------------------------------------------

/// Why a helper line could not be used.
#[derive(Debug, PartialEq, Eq)]
pub enum LineError {
    /// Not JSON, or not an object.
    Malformed,
    /// A `data` line without an object `payload`.
    NoPayload,
}

/// What a line did to the merged state.
#[derive(Debug, PartialEq, Eq)]
pub enum LineEffect {
    /// A `data` line was applied.
    Applied,
    /// A line of another `type`, ignored (forward compatibility).
    Ignored,
}

/// The merged now-playing payload, built from the helper's (diff) lines.
#[derive(Debug, Default, Clone)]
pub struct Tracker {
    payload: Map<String, Value>,
}

impl Tracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Applies one stdout line of the helper. `now_epoch_us` is the current time.
    ///
    /// Resuming: apps flip `playing` to true *before* sending the fresh elapsed time and
    /// timestamp, so for a moment the old pair (stamped when playback paused) would be
    /// extrapolated across the whole pause. When a paused item turns playing with an
    /// unchanged elapsed/timestamp pair, the timestamp is moved to now (resumed from where
    /// it paused); the real pair, when it arrives, replaces it.
    pub fn apply_line(&mut self, line: &str, now_epoch_us: i64) -> Result<LineEffect, LineError> {
        let line = line.trim();
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line) else {
            return Err(LineError::Malformed);
        };
        if obj.get("type").and_then(Value::as_str) != Some("data") {
            return Ok(LineEffect::Ignored);
        }
        let Some(Value::Object(payload)) = obj.get("payload") else {
            return Err(LineError::NoPayload);
        };
        let before = self.item();
        if obj.get("diff").and_then(Value::as_bool).unwrap_or(false) {
            for (key, value) in payload {
                if value.is_null() {
                    self.payload.remove(key);
                } else {
                    self.payload.insert(key.clone(), value.clone());
                }
            }
        } else {
            self.payload = payload.clone();
            self.payload.retain(|_, v| !v.is_null());
        }
        if let (Some(before), Some(after)) = (before, self.item()) {
            let same_item = (&before.bundle, &before.title, &before.artist, &before.album)
                == (&after.bundle, &after.title, &after.artist, &after.album);
            let same_clock = after.elapsed_sec.is_some()
                && after.timestamp_epoch_us.is_some()
                && before.elapsed_sec == after.elapsed_sec
                && before.timestamp_epoch_us == after.timestamp_epoch_us;
            if same_item && same_clock && !before.playing && after.playing {
                self.payload.insert("timestampEpochMicros".into(), Value::from(now_epoch_us));
            }
        }
        Ok(LineEffect::Applied)
    }

    /// The current item, or `None` when nothing (valid) is reported.
    pub fn item(&self) -> Option<Item> {
        Item::from_payload(&self.payload)
    }
}

/// One now-playing item, as the helper reports it.
#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    /// Bundle id of the app (the parent app when the helper reports one, e.g. a
    /// browser's media process); empty for an unbundled process.
    pub bundle: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Seconds; 0 when unknown.
    pub duration_sec: f64,
    pub playing: bool,
    /// `playbackRate`; 0 when absent.
    pub rate: f64,
    /// Elapsed time in seconds *at* `timestamp_epoch_us`.
    pub elapsed_sec: Option<f64>,
    pub timestamp_epoch_us: Option<i64>,
    pub artwork_mime: Option<String>,
    /// Base64, exactly as sent by the helper.
    pub artwork_base64: Option<String>,
}

fn text(payload: &Map<String, Value>, key: &str) -> Option<String> {
    payload.get(key)?.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned)
}

fn number(payload: &Map<String, Value>, key: &str) -> Option<f64> {
    payload.get(key)?.as_f64().filter(|n| n.is_finite())
}

/// A time given as microseconds (`<key>Micros`, preferred) or seconds (`<key>`).
fn seconds(payload: &Map<String, Value>, key: &str) -> Option<f64> {
    number(payload, &format!("{key}Micros")).map(|us| us / 1e6).or_else(|| number(payload, key))
}

impl Item {
    fn from_payload(payload: &Map<String, Value>) -> Option<Item> {
        let title = text(payload, "title")?;
        // Unbundled processes publish without a bundle id: still an item ("other").
        let bundle = text(payload, "parentApplicationBundleIdentifier")
            .or_else(|| text(payload, "bundleIdentifier"))
            .unwrap_or_default();
        Some(Item {
            bundle,
            title,
            artist: text(payload, "artist").unwrap_or_default(),
            album: text(payload, "album").unwrap_or_default(),
            duration_sec: seconds(payload, "duration").unwrap_or(0.0).max(0.0),
            playing: payload.get("playing").and_then(Value::as_bool).unwrap_or(false),
            rate: number(payload, "playbackRate").unwrap_or(0.0),
            elapsed_sec: seconds(payload, "elapsedTime").map(|s| s.max(0.0)),
            timestamp_epoch_us: number(payload, "timestampEpochMicros").map(|us| us as i64),
            artwork_mime: text(payload, "artworkMimeType"),
            artwork_base64: text(payload, "artworkData"),
        })
    }

    /// `track||artist||album` of the *reported* (cleaned) values: the key the
    /// frontend and `current_artwork` use.
    pub fn key(&self) -> String {
        let (track, artist) = self.display_names();
        format!("{track}||{artist}||{}", self.album)
    }

    /// Title and artist as shown and used for the lyrics lookup. Players that are
    /// not music apps (YouTube and friends) put the channel and a decorated video
    /// title here, which lyrics search cannot match; this tidies them.
    pub fn display_names(&self) -> (String, String) {
        match classify(&self.bundle) {
            Kind::Browser | Kind::Other => tidy_web_names(&self.title, &self.artist),
            _ => (self.title.clone(), self.artist.clone()),
        }
    }
}

// ---- who is playing --------------------------------------------------------------

/// How an item's app maps onto the event's `source`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Apple Music and Spotify: AppleScript reports them precisely, so their Now
    /// Playing item is ignored (never a second source for the same player).
    Skip,
    Browser,
    Amazon,
    Other,
}

impl Kind {
    pub fn source(self) -> Option<Source> {
        match self {
            Kind::Skip => None,
            Kind::Browser => Some(Source::Browser),
            Kind::Amazon => Some(Source::Amazon),
            Kind::Other => Some(Source::Other),
        }
    }
}

/// `id` itself or a bundle id below it (`com.google.Chrome.app.xyz` PWAs, helpers).
fn is_or_under(bundle: &str, id: &str) -> bool {
    bundle == id || bundle.strip_prefix(id).is_some_and(|rest| rest.starts_with('.'))
}

const SKIPPED: &[&str] = &["com.apple.Music", "com.spotify.client"];

const AMAZON: &[(&str, &str)] = &[("com.amazon.music", "Amazon Music"), ("com.amazon.Amazon-Music", "Amazon Music")];

/// Browsers (bundle id, name). Chromium PWAs and WebKit/Chromium helper processes
/// fall under their parent id.
const BROWSERS: &[(&str, &str)] = &[
    ("com.apple.Safari", "Safari"),
    ("com.apple.SafariTechnologyPreview", "Safari Technology Preview"),
    ("com.google.Chrome", "Google Chrome"),
    ("com.google.Chrome.canary", "Chrome Canary"),
    ("org.chromium.Chromium", "Chromium"),
    ("com.microsoft.edgemac", "Microsoft Edge"),
    ("org.mozilla.firefox", "Firefox"),
    ("org.mozilla.firefoxdeveloperedition", "Firefox Developer Edition"),
    ("org.mozilla.nightly", "Firefox Nightly"),
    ("company.thebrowser.Browser", "Arc"),
    ("company.thebrowser.dia", "Dia"),
    ("com.brave.Browser", "Brave"),
    ("com.operasoftware.Opera", "Opera"),
    ("com.vivaldi.Vivaldi", "Vivaldi"),
    ("com.kagi.kagimacOS", "Orion"),
    ("app.zen-browser.zen", "Zen"),
    ("com.duckduckgo.macos.browser", "DuckDuckGo"),
    ("ru.yandex.desktop.yandex-browser", "Yandex Browser"),
    ("com.sigmaos.sigmaos.macos", "SigmaOS"),
    ("org.torproject.torbrowser", "Tor Browser"),
];

/// WebKit's own media/web-content processes, reported when the helper cannot name
/// the hosting browser.
const WEBKIT_PREFIX: &str = "com.apple.WebKit";

pub fn classify(bundle: &str) -> Kind {
    if SKIPPED.iter().any(|id| is_or_under(bundle, id)) {
        Kind::Skip
    } else if AMAZON.iter().any(|(id, _)| is_or_under(bundle, id)) {
        Kind::Amazon
    } else if BROWSERS.iter().any(|(id, _)| is_or_under(bundle, id)) || is_or_under(bundle, WEBKIT_PREFIX) {
        Kind::Browser
    } else {
        Kind::Other
    }
}

/// Display name for the bundles this module knows; `None` otherwise (the caller may
/// resolve it from the app bundle, see `fallback_name`).
pub fn known_name(bundle: &str) -> Option<&'static str> {
    // Longest id first, so `com.google.Chrome.canary` beats `com.google.Chrome`.
    BROWSERS
        .iter()
        .chain(AMAZON)
        .filter(|(id, _)| is_or_under(bundle, id))
        .max_by_key(|(id, _)| id.len())
        .map(|(_, name)| *name)
        .or_else(|| is_or_under(bundle, WEBKIT_PREFIX).then_some("Safari"))
}

/// Last-resort label from a bundle id: `com.tinyspeck.slackmacgap` -> `Slackmacgap`.
pub fn fallback_name(bundle: &str) -> String {
    let last = bundle.rsplit('.').next().unwrap_or(bundle);
    let mut chars = last.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// Bundle ids are only ever handed to `mdfind` when they look like one.
pub fn is_plain_bundle_id(bundle: &str) -> bool {
    !bundle.is_empty()
        && bundle.len() <= 200
        && bundle.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

// ---- tidying web titles ----------------------------------------------------------

/// Decorations that videos append to titles; removed only inside (...) or [...].
const NOISE_WORDS: &[&str] = &[
    "official video",
    "official music video",
    "official audio",
    "official lyric video",
    "official visualizer",
    "music video",
    "lyric video",
    "lyrics video",
    "lyrics",
    "audio",
    "visualizer",
    "hd",
    "hq",
    "4k",
    "remastered",
    "video oficial",
    "clip officiel",
];

fn strip_noise(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let mut rest = title;
    while let Some(open) = rest.find(['(', '[']) {
        let (before, tail) = rest.split_at(open);
        let close_char = if tail.starts_with('(') { ')' } else { ']' };
        match tail.find(close_char) {
            Some(close) => {
                let inner = tail[1..close].trim().to_lowercase();
                let noise = NOISE_WORDS.iter().any(|w| inner == *w) || inner == "official";
                out.push_str(before);
                if !noise {
                    out.push_str(&tail[..=close]);
                }
                rest = &tail[close + 1..];
            }
            None => break,
        }
    }
    out.push_str(rest);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_suffix_ci<'a>(s: &'a str, suffix: &str) -> &'a str {
    if s.len() >= suffix.len() && s.is_char_boundary(s.len() - suffix.len()) && s[s.len() - suffix.len()..].eq_ignore_ascii_case(suffix) {
        s[..s.len() - suffix.len()].trim_end()
    } else {
        s
    }
}

/// Channel-style artist names: `Miles Davis - Topic`, `AdeleVEVO`.
fn tidy_artist(artist: &str) -> String {
    let artist = strip_suffix_ci(artist.trim(), " - Topic");
    let artist = if artist.len() > 4 { strip_suffix_ci(artist, "VEVO") } else { artist };
    artist.to_owned()
}

/// `(title, artist)` as lyrics lookup wants them. Never returns an empty title.
pub fn tidy_web_names(title: &str, artist: &str) -> (String, String) {
    let artist = tidy_artist(artist);
    let mut title = strip_noise(title);
    if let Some((left, right)) = title.split_once(" - ") {
        let (left, right) = (left.trim(), right.trim());
        if !right.is_empty() && !left.is_empty() {
            if artist.is_empty() {
                // "Artist - Song" with no channel artist.
                let (a, t) = (left.to_owned(), right.to_owned());
                return (t, a);
            }
            if left.eq_ignore_ascii_case(&artist) {
                title = right.to_owned();
            }
        }
    }
    if title.is_empty() {
        title = strip_noise(&title).trim().to_owned();
    }
    (if title.is_empty() { artist.clone() } else { title }, artist)
}

// ---- position --------------------------------------------------------------------

/// Playback position at `now_epoch_us`, from the helper's elapsed time, its
/// timestamp and the playback rate. `None` when the app reports no elapsed time.
pub fn position_at(item: &Item, now_epoch_us: i64) -> Option<f64> {
    let mut position = item.elapsed_sec?;
    if item.playing {
        if let Some(stamp) = item.timestamp_epoch_us {
            let rate = if item.rate > 0.0 { item.rate } else { 1.0 };
            position += (now_epoch_us - stamp).max(0) as f64 / 1e6 * rate;
        }
    }
    if item.duration_sec > 0.0 {
        position = position.min(item.duration_sec);
    }
    Some(position.max(0.0))
}

/// Estimated position for an app that reports no elapsed time: time since this
/// item was first seen playing. Right when the track started under observation.
pub fn first_seen_position(first_seen_epoch_us: i64, now_epoch_us: i64) -> f64 {
    (now_epoch_us - first_seen_epoch_us).max(0) as f64 / 1e6
}

// ---- turning an item into the event ---------------------------------------------

/// The event for a Now Playing item. `None` for Apple Music / Spotify items
/// (AppleScript owns those). `app` is the label to show; `first_seen_epoch_us` is
/// when this item began playing under observation (position fallback).
pub fn to_sync(item: &Item, app: &str, now_epoch_us: i64, first_seen_epoch_us: i64) -> Option<MusicSync> {
    let source = classify(&item.bundle).source()?;
    if !item.playing {
        let paused = MusicSync::idle(Status::Paused).with_source(source);
        return Some(if app.is_empty() { paused } else { paused.with_app(app) });
    }
    let (track, artist) = item.display_names();
    let (position_sec, known) = match position_at(item, now_epoch_us) {
        Some(p) => (p, None),
        None => (first_seen_position(first_seen_epoch_us, now_epoch_us), Some(false)),
    };
    Some(MusicSync {
        status: Status::Playing,
        track,
        artist,
        album: item.album.clone(),
        duration_sec: item.duration_sec,
        position_sec,
        error: None,
        source,
        app: Some(app.to_owned()).filter(|a| !a.is_empty()),
        position_known: known,
    })
}

/// The source that wins this poll. `apple` is what AppleScript reported (its own
/// `select` already applied); `mr` is the Now Playing item as an event (`to_sync`),
/// when there is one; `last` is the source reported last time.
///
/// - A playing source beats a paused one, a paused one beats an error, an error beats
///   nothing (so denied Automation access does not hide a playing browser).
/// - Both playing: the previous source stays (no flapping); with no history, or when
///   the previous one is gone, AppleScript (Music / Spotify) wins.
/// - Neither playing but both paused: the previous source again.
pub fn choose(apple: &MusicSync, mr: Option<&MusicSync>, last: Source) -> MusicSync {
    let Some(mr) = mr else {
        return apple.clone();
    };
    let last_was_apple = matches!(last, Source::Music | Source::Spotify);
    let last_was_mr = !last_was_apple && last != Source::None;
    for status in [Status::Playing, Status::Paused] {
        match (apple.status == status, mr.status == status) {
            (true, true) => return if last_was_mr { mr.clone() } else { apple.clone() },
            (true, false) => return apple.clone(),
            (false, true) => return mr.clone(),
            (false, false) => {}
        }
    }
    apple.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn line(diff: bool, payload: Value) -> String {
        json!({"type": "data", "diff": diff, "payload": payload}).to_string()
    }

    fn tracker_with(payload: Value) -> Tracker {
        let mut t = Tracker::new();
        t.apply_line(&line(false, payload), 0).unwrap();
        t
    }

    fn item(bundle: &str, playing: bool) -> Item {
        Item {
            bundle: bundle.into(),
            title: "Song".into(),
            artist: "Artist".into(),
            album: "Album".into(),
            duration_sec: 200.0,
            playing,
            rate: 1.0,
            elapsed_sec: Some(10.0),
            timestamp_epoch_us: Some(1_000_000_000),
            artwork_mime: None,
            artwork_base64: None,
        }
    }

    // ---- parsing and merging ----

    #[test]
    fn parses_a_full_payload() {
        let t = tracker_with(json!({
            "bundleIdentifier": "com.apple.WebKit.GPU",
            "parentApplicationBundleIdentifier": "com.apple.Safari",
            "playing": true,
            "title": "Blue in Green",
            "artist": "Miles Davis",
            "album": "Kind of Blue",
            "durationMicros": 337_500_000u64,
            "elapsedTimeMicros": 83_412_000u64,
            "timestampEpochMicros": 1_794_678_710_957_482u64,
            "playbackRate": 1,
            "artworkMimeType": "image/jpeg",
            "artworkData": "AAEC",
        }));
        let it = t.item().unwrap();
        assert_eq!(it.bundle, "com.apple.Safari");
        assert_eq!(it.title, "Blue in Green");
        assert_eq!(it.artist, "Miles Davis");
        assert_eq!(it.album, "Kind of Blue");
        assert!(it.playing);
        assert!((it.duration_sec - 337.5).abs() < 1e-9);
        assert_eq!(it.elapsed_sec, Some(83.412));
        assert_eq!(it.timestamp_epoch_us, Some(1_794_678_710_957_482));
        assert_eq!(it.rate, 1.0);
        assert_eq!(it.artwork_mime.as_deref(), Some("image/jpeg"));
        assert_eq!(it.artwork_base64.as_deref(), Some("AAEC"));
    }

    #[test]
    fn plain_seconds_keys_work_without_micros() {
        let t = tracker_with(json!({"bundleIdentifier": "com.google.Chrome", "title": "T", "playing": false, "duration": 120.5, "elapsedTime": 21.25}));
        let it = t.item().unwrap();
        assert_eq!(it.duration_sec, 120.5);
        assert_eq!(it.elapsed_sec, Some(21.25));
        assert!(!it.playing);
    }

    #[test]
    fn micros_win_over_seconds() {
        let t = tracker_with(json!({"bundleIdentifier": "x.y", "title": "T", "elapsedTime": 1.0, "elapsedTimeMicros": 2_000_000}));
        assert_eq!(t.item().unwrap().elapsed_sec, Some(2.0));
    }

    #[test]
    fn empty_payload_and_missing_mandatory_keys_mean_no_item() {
        assert!(tracker_with(json!({})).item().is_none());
        assert!(Tracker::new().item().is_none());
        // no title
        assert!(tracker_with(json!({"bundleIdentifier": "a.b", "playing": true})).item().is_none());
        // blank title
        assert!(tracker_with(json!({"bundleIdentifier": "a.b", "title": "  "})).item().is_none());
        // no bundle: an unbundled process, reported as "other"
        let it = tracker_with(json!({"title": "T"})).item().unwrap();
        assert_eq!(it.bundle, "");
        assert_eq!(classify(&it.bundle), Kind::Other);
    }

    #[test]
    fn diff_lines_merge_into_the_state() {
        let mut t = tracker_with(json!({"bundleIdentifier": "com.google.Chrome", "title": "A", "artist": "X", "playing": false, "elapsedTimeMicros": 5_000_000}));
        t.apply_line(&line(true, json!({"playing": true, "elapsedTimeMicros": 7_000_000, "timestampEpochMicros": 42})), 0).unwrap();
        let it = t.item().unwrap();
        assert!(it.playing);
        assert_eq!(it.elapsed_sec, Some(7.0));
        assert_eq!(it.timestamp_epoch_us, Some(42));
        assert_eq!(it.title, "A");
        assert_eq!(it.artist, "X");
    }

    #[test]
    fn diff_null_removes_a_key() {
        let mut t = tracker_with(json!({"bundleIdentifier": "a.b", "title": "A", "artist": "X", "artworkData": "AA=="}));
        t.apply_line(&line(true, json!({"artist": null, "artworkData": null})), 0).unwrap();
        let it = t.item().unwrap();
        assert_eq!(it.artist, "");
        assert_eq!(it.artwork_base64, None);
    }

    #[test]
    fn full_line_replaces_everything_and_empty_means_nothing_plays() {
        let mut t = tracker_with(json!({"bundleIdentifier": "a.b", "title": "A", "album": "Old"}));
        t.apply_line(&line(false, json!({"bundleIdentifier": "c.d", "title": "B"})), 0).unwrap();
        let it = t.item().unwrap();
        assert_eq!((it.title.as_str(), it.album.as_str(), it.bundle.as_str()), ("B", "", "c.d"));
        t.apply_line(&line(false, json!({})), 0).unwrap();
        assert!(t.item().is_none());
    }

    #[test]
    fn bad_lines_are_errors_and_do_not_touch_the_state() {
        let mut t = tracker_with(json!({"bundleIdentifier": "a.b", "title": "A"}));
        for bad in ["", "not json", "[1,2]", "\"str\"", "{\"type\":\"data\"}", "{\"type\":\"data\",\"payload\":5}"] {
            assert!(t.apply_line(bad, 0).is_err(), "{bad:?}");
        }
        assert_eq!(t.item().unwrap().title, "A");
        assert_eq!(t.apply_line("{\"type\":\"other\",\"payload\":{}}", 0), Ok(LineEffect::Ignored));
        assert_eq!(t.item().unwrap().title, "A");
    }

    #[test]
    fn resuming_does_not_extrapolate_across_the_pause() {
        let base = json!({"bundleIdentifier": "com.apple.Safari", "title": "A", "artist": "X", "elapsedTimeMicros": 45_000_000u64, "timestampEpochMicros": 1_000_000_000u64, "durationMicros": 78_000_000u64});
        let mut paused = base.clone();
        paused["playing"] = json!(false);
        let mut t = tracker_with(paused);
        // 4 s later `playing` flips with the old clock pair: must read 45 s, not 49 s.
        let now = 1_004_000_000;
        t.apply_line(&line(true, json!({"playing": true})), now).unwrap();
        let it = t.item().unwrap();
        assert!((position_at(&it, now).unwrap() - 45.0).abs() < 1e-9);
        assert!((position_at(&it, now + 2_000_000).unwrap() - 47.0).abs() < 1e-9);
        // The real pair replaces the guess.
        t.apply_line(&line(true, json!({"elapsedTimeMicros": 45_200_000u64, "timestampEpochMicros": 1_004_150_000u64})), now + 200_000).unwrap();
        let it = t.item().unwrap();
        assert!((position_at(&it, 1_005_150_000).unwrap() - 46.2).abs() < 1e-9);
    }

    #[test]
    fn a_fresh_clock_pair_with_the_resume_is_left_alone() {
        let mut t = tracker_with(json!({"bundleIdentifier": "a.b", "title": "A", "playing": false, "elapsedTimeMicros": 10_000_000u64, "timestampEpochMicros": 1_000_000u64}));
        t.apply_line(&line(true, json!({"playing": true, "elapsedTimeMicros": 10_000_000u64, "timestampEpochMicros": 9_000_000u64})), 9_100_000).unwrap();
        assert_eq!(t.item().unwrap().timestamp_epoch_us, Some(9_000_000));
        // Playing -> playing and a new track are untouched too.
        t.apply_line(&line(false, json!({"bundleIdentifier": "a.b", "title": "B", "playing": true, "elapsedTimeMicros": 0, "timestampEpochMicros": 5})), 99).unwrap();
        assert_eq!(t.item().unwrap().timestamp_epoch_us, Some(5));
    }

    #[test]
    fn tolerates_trailing_newline_and_unicode() {
        let mut t = Tracker::new();
        let l = format!("{}\n", line(false, json!({"bundleIdentifier": "a.b", "title": "夜に駆ける — YOASOBI \"live\""})));
        assert_eq!(t.apply_line(&l, 0), Ok(LineEffect::Applied));
        assert_eq!(t.item().unwrap().title, "夜に駆ける — YOASOBI \"live\"");
    }

    // ---- classification and names ----

    #[test]
    fn classifies_apps() {
        assert_eq!(classify("com.apple.Music"), Kind::Skip);
        assert_eq!(classify("com.spotify.client"), Kind::Skip);
        assert_eq!(classify("com.apple.Safari"), Kind::Browser);
        assert_eq!(classify("com.google.Chrome"), Kind::Browser);
        assert_eq!(classify("com.google.Chrome.app.abcdef"), Kind::Browser);
        assert_eq!(classify("com.apple.WebKit.GPU"), Kind::Browser);
        assert_eq!(classify("com.microsoft.edgemac"), Kind::Browser);
        assert_eq!(classify("org.mozilla.firefox"), Kind::Browser);
        assert_eq!(classify("company.thebrowser.Browser"), Kind::Browser);
        assert_eq!(classify("com.amazon.music"), Kind::Amazon);
        assert_eq!(classify("com.tidal.desktop"), Kind::Other);
        // Prefix without a dot boundary is not a match.
        assert_eq!(classify("com.apple.MusicXYZ"), Kind::Other);
        assert_eq!(classify("com.google.ChromeFoo"), Kind::Other);
        assert_eq!(classify(""), Kind::Other);
    }

    #[test]
    fn kind_maps_to_sources() {
        assert_eq!(Kind::Skip.source(), None);
        assert_eq!(Kind::Browser.source(), Some(Source::Browser));
        assert_eq!(Kind::Amazon.source(), Some(Source::Amazon));
        assert_eq!(Kind::Other.source(), Some(Source::Other));
    }

    #[test]
    fn names_apps() {
        assert_eq!(known_name("com.apple.Safari"), Some("Safari"));
        assert_eq!(known_name("com.google.Chrome"), Some("Google Chrome"));
        assert_eq!(known_name("com.google.Chrome.canary"), Some("Chrome Canary"));
        assert_eq!(known_name("com.google.Chrome.app.xyz"), Some("Google Chrome"));
        assert_eq!(known_name("com.amazon.music"), Some("Amazon Music"));
        assert_eq!(known_name("com.apple.WebKit.GPU"), Some("Safari"));
        assert_eq!(known_name("com.tidal.desktop"), None);
        assert_eq!(fallback_name("com.tinyspeck.slackmacgap"), "Slackmacgap");
        assert_eq!(fallback_name("Plain"), "Plain");
        assert_eq!(fallback_name(""), "");
    }

    #[test]
    fn bundle_ids_are_validated_before_use() {
        assert!(is_plain_bundle_id("com.tidal.desktop"));
        assert!(is_plain_bundle_id("com.a-b_c.D9"));
        for bad in ["", "a b", "a'b", "a\"b", "a;b", "$(x)", "a\nb", "a/b", &"a".repeat(201)] {
            assert!(!is_plain_bundle_id(bad), "{bad:?}");
        }
    }

    // ---- web title tidying ----

    #[test]
    fn tidies_youtube_titles() {
        assert_eq!(
            tidy_web_names("Rick Astley - Never Gonna Give You Up (Official Music Video)", "Rick Astley"),
            ("Never Gonna Give You Up".into(), "Rick Astley".into())
        );
        assert_eq!(
            tidy_web_names("Never Gonna Give You Up [Official Audio]", "Rick Astley - Topic"),
            ("Never Gonna Give You Up".into(), "Rick Astley".into())
        );
        assert_eq!(tidy_web_names("Hello (Official Video)", "AdeleVEVO"), ("Hello".into(), "Adele".into()));
        // No channel artist: split "Artist - Song".
        assert_eq!(tidy_web_names("Daft Punk - Get Lucky (Lyrics)", ""), ("Get Lucky".into(), "Daft Punk".into()));
    }

    #[test]
    fn keeps_titles_that_are_not_decorated() {
        // Meaningful brackets stay.
        assert_eq!(tidy_web_names("Song (feat. Someone)", "Band"), ("Song (feat. Someone)".into(), "Band".into()));
        assert_eq!(tidy_web_names("Song [Live at Wembley]", "Band"), ("Song [Live at Wembley]".into(), "Band".into()));
        // A dash that is not "<artist> - <song>" is left alone.
        assert_eq!(tidy_web_names("A - B", "Someone Else"), ("A - B".into(), "Someone Else".into()));
        // Unbalanced brackets do not loop or panic.
        assert_eq!(tidy_web_names("Song (Official Video", "Band"), ("Song (Official Video".into(), "Band".into()));
        assert_eq!(tidy_web_names("Song )(", "Band"), ("Song )(".into(), "Band".into()));
        // A title that is only noise falls back to something non-empty.
        let (t, a) = tidy_web_names("(Official Video)", "Band");
        assert!(!t.is_empty());
        assert_eq!(a, "Band");
        assert_eq!(tidy_web_names("Plain", ""), ("Plain".into(), "".into()));
    }

    #[test]
    fn tidying_applies_to_browsers_only() {
        let mut it = item("com.google.Chrome", true);
        it.title = "Artist - Song (Official Video)".into();
        assert_eq!(it.display_names(), ("Song".into(), "Artist".into()));
        assert_eq!(it.key(), "Song||Artist||Album");
        let mut amazon = item("com.amazon.music", true);
        amazon.title = "Artist - Song (Official Video)".into();
        assert_eq!(amazon.display_names().0, "Artist - Song (Official Video)");
    }

    // ---- position ----

    #[test]
    fn extrapolates_while_playing() {
        let it = item("com.google.Chrome", true); // elapsed 10 s at t=1000 s
        let at = |secs: f64| position_at(&it, 1_000_000_000 + (secs * 1e6) as i64).unwrap();
        assert!((at(0.0) - 10.0).abs() < 1e-9);
        assert!((at(2.5) - 12.5).abs() < 1e-9);
    }

    #[test]
    fn uses_the_playback_rate_and_defaults_to_one() {
        let mut it = item("a.b", true);
        it.rate = 2.0;
        assert!((position_at(&it, 1_003_000_000).unwrap() - 16.0).abs() < 1e-9);
        it.rate = 0.0; // playing but the app reports no rate
        assert!((position_at(&it, 1_003_000_000).unwrap() - 13.0).abs() < 1e-9);
    }

    #[test]
    fn paused_position_is_frozen() {
        let it = item("a.b", false);
        assert_eq!(position_at(&it, 9_000_000_000), Some(10.0));
    }

    #[test]
    fn position_is_clamped() {
        let mut it = item("a.b", true);
        assert_eq!(position_at(&it, 1_000_000_000 + 9_999_000_000), Some(200.0)); // duration
        // Clock behind the timestamp: no negative extrapolation.
        assert_eq!(position_at(&it, 500_000_000), Some(10.0));
        // Unknown duration: no upper clamp.
        it.duration_sec = 0.0;
        assert!((position_at(&it, 1_000_000_000 + 400_000_000).unwrap() - 410.0).abs() < 1e-9);
    }

    #[test]
    fn no_elapsed_means_unknown() {
        let mut it = item("a.b", true);
        it.elapsed_sec = None;
        assert_eq!(position_at(&it, 2_000_000_000), None);
        // Elapsed without a timestamp: taken as is.
        let mut it = item("a.b", true);
        it.timestamp_epoch_us = None;
        assert_eq!(position_at(&it, 2_000_000_000), Some(10.0));
        assert!((first_seen_position(1_000_000, 4_500_000) - 3.5).abs() < 1e-9);
        assert_eq!(first_seen_position(5_000_000, 1_000_000), 0.0);
    }

    // ---- event ----

    #[test]
    fn builds_the_playing_event() {
        let mut it = item("com.google.Chrome", true);
        it.title = "Rick Astley - Never Gonna Give You Up (Official Video)".into();
        it.artist = "Rick Astley".into();
        let sync = to_sync(&it, "Google Chrome", 1_002_000_000, 0).unwrap();
        assert_eq!(sync.status, Status::Playing);
        assert_eq!(sync.source, Source::Browser);
        assert_eq!(sync.track, "Never Gonna Give You Up");
        assert_eq!(sync.artist, "Rick Astley");
        assert_eq!(sync.album, "Album");
        assert_eq!(sync.duration_sec, 200.0);
        assert!((sync.position_sec - 12.0).abs() < 1e-9);
        assert_eq!(sync.app.as_deref(), Some("Google Chrome"));
        assert_eq!(sync.position_known, None);
        let json = serde_json::to_value(&sync).unwrap();
        assert_eq!(json["source"], "browser");
        assert_eq!(json["app"], "Google Chrome");
        assert!(json.get("position_known").is_none());
    }

    #[test]
    fn missing_position_is_flagged_and_estimated() {
        let mut it = item("com.amazon.music", true);
        it.elapsed_sec = None;
        let sync = to_sync(&it, "Amazon Music", 7_000_000, 2_000_000).unwrap();
        assert_eq!(sync.source, Source::Amazon);
        assert!((sync.position_sec - 5.0).abs() < 1e-9);
        assert_eq!(sync.position_known, Some(false));
        assert_eq!(serde_json::to_value(&sync).unwrap()["position_known"], false);
    }

    #[test]
    fn paused_event_is_idle_with_source_and_app() {
        let sync = to_sync(&item("org.mozilla.firefox", false), "Firefox", 0, 0).unwrap();
        assert_eq!(sync.status, Status::Paused);
        assert_eq!(sync.source, Source::Browser);
        assert_eq!(sync.track, "");
        assert_eq!(sync.app.as_deref(), Some("Firefox"));
    }

    #[test]
    fn music_and_spotify_items_make_no_event() {
        assert!(to_sync(&item("com.apple.Music", true), "Music", 0, 0).is_none());
        assert!(to_sync(&item("com.spotify.client", true), "Spotify", 0, 0).is_none());
    }

    // ---- choosing ----

    fn apple(source: Source, status: Status) -> MusicSync {
        let mut s = MusicSync::idle(status).with_source(source);
        if status == Status::Playing {
            s.track = "Apple".into();
        }
        s
    }
    fn mr(source: Source, status: Status) -> MusicSync {
        let mut s = MusicSync::idle(status).with_source(source).with_app("Safari");
        if status == Status::Playing {
            s.track = "Web".into();
        }
        s
    }

    #[test]
    fn without_a_now_playing_item_apple_script_decides() {
        for st in [Status::Playing, Status::Paused, Status::NotRunning, Status::Error] {
            assert_eq!(choose(&apple(Source::Music, st), None, Source::Browser), apple(Source::Music, st));
        }
    }

    #[test]
    fn playing_beats_paused_beats_nothing() {
        let a_pause = apple(Source::Music, Status::Paused);
        let a_closed = MusicSync::idle(Status::NotRunning);
        assert_eq!(choose(&a_pause, Some(&mr(Source::Browser, Status::Playing)), Source::Music).track, "Web");
        assert_eq!(choose(&a_closed, Some(&mr(Source::Browser, Status::Playing)), Source::None).track, "Web");
        assert_eq!(choose(&apple(Source::Spotify, Status::Playing), Some(&mr(Source::Browser, Status::Paused)), Source::Browser).track, "Apple");
        // Paused browser still beats "not running".
        let got = choose(&a_closed, Some(&mr(Source::Browser, Status::Paused)), Source::None);
        assert_eq!((got.status, got.source), (Status::Paused, Source::Browser));
        // Denied Automation (error) does not hide a playing browser, but a paused Music is kept over an error.
        let denied = MusicSync::error("denied").with_source(Source::Spotify);
        assert_eq!(choose(&denied, Some(&mr(Source::Browser, Status::Playing)), Source::None).track, "Web");
        assert_eq!(choose(&denied, Some(&mr(Source::Browser, Status::Paused)), Source::None).status, Status::Paused);
    }

    #[test]
    fn both_playing_is_sticky_and_ties_go_to_apple_script() {
        let a = apple(Source::Music, Status::Playing);
        let w = mr(Source::Browser, Status::Playing);
        assert_eq!(choose(&a, Some(&w), Source::None).track, "Apple");
        assert_eq!(choose(&a, Some(&w), Source::Music).track, "Apple");
        assert_eq!(choose(&a, Some(&w), Source::Spotify).track, "Apple");
        assert_eq!(choose(&a, Some(&w), Source::Browser).track, "Web");
        assert_eq!(choose(&a, Some(&w), Source::Other).track, "Web");

        // Simulated session: browser starts, Music starts too (stays browser), browser pauses (Music), both again (stays Music).
        let mut last = Source::None;
        let steps = [
            (apple(Source::Music, Status::Paused), mr(Source::Browser, Status::Playing), Source::Browser),
            (apple(Source::Music, Status::Playing), mr(Source::Browser, Status::Playing), Source::Browser),
            (apple(Source::Music, Status::Playing), mr(Source::Browser, Status::Paused), Source::Music),
            (apple(Source::Music, Status::Playing), mr(Source::Browser, Status::Playing), Source::Music),
        ];
        for (a, w, want) in steps {
            let got = choose(&a, Some(&w), last);
            assert_eq!(got.source, want);
            last = got.source;
        }
    }

    #[test]
    fn both_paused_prefers_the_previous_source() {
        let a = apple(Source::Music, Status::Paused);
        let w = mr(Source::Browser, Status::Paused);
        assert_eq!(choose(&a, Some(&w), Source::Browser).source, Source::Browser);
        assert_eq!(choose(&a, Some(&w), Source::Music).source, Source::Music);
        assert_eq!(choose(&a, Some(&w), Source::None).source, Source::Music);
    }
}
