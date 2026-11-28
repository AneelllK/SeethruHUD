import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { positionAt, useAppleMusic } from "../hooks/useAppleMusic";
import { debugLog, inTauri, onToggleFeature, takePendingFeature, toggleScreensaver, type ToggleFeature } from "../lib/tauri";
import { findActiveLine } from "../lyrics/lrc";
import { DEMO_ARTIST, DEMO_DURATION_SEC, DEMO_TRACK } from "./demo";
import { demoPosition, startDemoSourceListeners, useDemoSource } from "./demoSource";
import { KineticLine } from "./KineticLine";
import { MAX_LINE_SEC, buildPlans } from "./kinetic";
import { ScreenOcclusionManager, type SubtitleRect } from "./ScreenOcclusionManager";
import { useLyrics } from "./useLyrics";
import { useProfileMenu } from "../settings/profileMenu";
import { browserCard, isMusicApp, mayFetchLyrics, saverTitleAllowed } from "./lyricsPolicy";
import { FrameBus, ShapedBus, usePulseDriver } from "./usePulseDriver";
import { BarsLayer } from "./BarsLayer";
import { LayerBoundary } from "./LayerBoundary";
import { SaverTitle } from "./Screensaver";
import { masksDiffer, maskOutsideHoles, type GlyphMask } from "./glass";
import { buildExclusionClip } from "./exclusionClip";
import { useExclusions } from "./useExclusions";
import { useNativeGlyphGlass, useNativeSupport } from "./useLyricGlass";
import { effectiveMaterial, materialAttrs, wantsNative } from "./lyricMaterial";
import { resolveLyricScheme } from "./lyricColors";
import { useAlbumPalette } from "./bars/useAlbumPalette";
import { getVisual, useVisualsVersion } from "../visuals";
import { needsFallback, useShaderPlugins } from "../lib/shaderPlugins";
import { getTheme } from "../visualizer/themes";
import { barModeOf, effectiveSource, fallbackTheme, isThemeSource, lyricModeOf, resolveTheme, usesAlbumArt } from "../settings/colors";
import { fontStack, loadSettings, useHudSettings, type HudSettings } from "../settings/hudSettings";
import { flipFeature } from "../settings/featureFlip";
import { useAudioSelfHeal } from "./useAudioSelfHeal";
import { useMode } from "../settings/useMode";
import { useSuppressed } from "./useSuppressed";
import { DEFAULT_REGION } from "./region";
import "./hud.css";

/** Plain-browser preview: a built-in looping demo. (The guided tour's demo song is `useDemoSource()`.) */
const browserDemo = !inTauri;
startDemoSourceListeners();
const TICK_MS = 50;
const SNAP_THRESHOLD_SEC = 0.35;
/** A jump back of less than this is clock jitter, not a seek: the shown line is kept. */
const BACK_SEEK_SEC = 1;
const GAP_SEC = 8;
const EXIT_MS = 400;
const NO_HOLES: never[] = [];

interface Comp {
  key: number;
  idx: number;
  elapsed: number;
  leaving: boolean;
  leftAt: number;
}

interface Card {
  id: number;
  title: string;
  artist: string;
  note: string;
  leaving: boolean;
}

export default function HudApp() {
  const mode = useMode();
  const suppressed = useSuppressed();
  const { settings, update } = useHudSettings();
  useProfileMenu(update);

  // The only place global-shortcut feature toggles are handled, so each press fires once.
  // State is read from storage at press time (never a stale render), so rapid presses stay consistent.
  useEffect(() => {
    const flip = (feature: ToggleFeature, source: string, force?: boolean): void => {
      flipFeature({ load: loadSettings, update, log: debugLog }, feature, source, force);
    };
    // A feature shortcut pressed while the overlay was off opened it: switch that feature on.
    void takePendingFeature().then((f) => f && flip(f, "opened-by-shortcut", true));
    return onToggleFeature((f) => flip(f, "shortcut"));
  }, [update]);

  if (mode === "lyrics" || mode === "screensaver") return <LyricsHud settings={settings} saver={mode === "screensaver"} suppressed={suppressed} />;
  return null;
}

/** The lyrics view. In screensaver mode it sits on opaque black, shows a persistent title, and a click exits. */
function LyricsHud({ settings, saver, suppressed }: { settings: HudSettings; saver: boolean; suppressed: boolean }) {
  // Shader plugins: loads / watches the list and re-renders when the visual registry changes.
  const shaderPlugins = useShaderPlugins();
  useVisualsVersion();
  const { info, clock } = useAppleMusic();
  // Cut-out skip mode: rectangles behind skipped apps' windows. The screensaver is never cut.
  const exclusions = useExclusions();
  const holes = saver ? NO_HOLES : exclusions;
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = (): void => setView((v) => (v.w === window.innerWidth && v.h === window.innerHeight ? v : { w: window.innerWidth, h: window.innerHeight }));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const clip = useMemo(() => buildExclusionClip(holes, view.w, view.h), [holes, view]);
  const { hudFontScale: fontScale, hudOpacity: opacity } = settings;
  // Guided tour: the bundled demo song replaces the system's now-playing (audio, lyrics, title, cover).
  const tour = useDemoSource();
  const demo = browserDemo || tour !== null;
  const playing = demo || info.status === "PLAYING";
  const track = tour ? tour.track.title : demo ? DEMO_TRACK : info.track;
  const artist = tour ? tour.track.artist : demo ? DEMO_ARTIST : info.artist;

  const online = mayFetchLyrics(settings.lyricsLookup, info.source);
  const liveLyrics = useLyrics({ track, artist, album: info.album, durationSec: info.durationSec }, demo, online);
  // Browser tabs, QuickTime and other Now Playing apps: their title is only shown once LRCLIB has matched it.
  const fromMusicApp = demo || isMusicApp(info.source);
  const result = tour ? tour.result : liveLyrics.result;
  const lines = tour ? tour.lines : liveLyrics.lines;
  const tourId = tour?.track.id;

  // The audio engine is rebuilt when the tour ends, so the normal source (system audio) takes over again.
  const [engineGap, setEngineGap] = useState(false);
  const wasTour = useRef(false);
  useEffect(() => {
    const on = tourId !== undefined;
    if (wasTour.current && !on) {
      setEngineGap(true);
      const t = window.setTimeout(() => setEngineGap(false), 300);
      wasTour.current = on;
      return () => clearTimeout(t);
    }
    wasTour.current = on;
  }, [tourId]);
  const plans = useMemo(() => buildPlans(lines), [lines]);

  // --- colours: each target (visualization, effects, bars, lyrics) has its own source or follows the global one ---
  const { colors } = settings;
  const { global } = colors;
  const visualSrc = effectiveSource(colors, "visual");
  const effectsSrc = effectiveSource(colors, "effects");
  const barsSrc = effectiveSource(colors, "bars");
  const lyricsSrc = effectiveSource(colors, "lyrics");
  // Album colours are only fetched (once per track) while some target reads them.
  const livePalette = useAlbumPalette(usesAlbumArt(colors) && !tour);
  const albumPalette = tour ? tour.palette : livePalette;
  const visualTheme = useMemo(() => resolveTheme(visualSrc, albumPalette, global), [visualSrc, albumPalette, global]);
  const effectsTheme = useMemo(() => resolveTheme(effectsSrc, albumPalette, global), [effectsSrc, albumPalette, global]);
  // Bars and lyrics keep their own album / palette logic and only need a swatch for the theme mode (and as the no-artwork fallback).
  const barsTheme = useMemo(() => (isThemeSource(barsSrc) ? getTheme(barsSrc) : fallbackTheme(global)), [barsSrc, global]);
  const barsPalette = barsSrc === "album" || barsSrc === "album-multi" ? albumPalette : null;
  const lyricSwatch = lyricsSrc !== "classic" && isThemeSource(lyricsSrc) ? getTheme(lyricsSrc).swatch : fallbackTheme(global).swatch;
  const scheme = useMemo(
    () => resolveLyricScheme(lyricModeOf(lyricsSrc), lyricSwatch, albumPalette),
    [lyricsSrc, lyricSwatch, albumPalette],
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const bus = useMemo(() => new FrameBus(), []);
  // Each layer group sees the audio through its own Reactivity slider (1 = unchanged).
  const visualBus = useMemo(() => new ShapedBus(bus), [bus]);
  const effectsBus = useMemo(() => new ShapedBus(bus), [bus]);
  visualBus.k = settings.visualReactivity;
  effectsBus.k = settings.effectsReactivity;
  const barsOn = settings.barSides.length > 0;
  const visuals = settings.visual !== "off" || settings.effect !== "off" || barsOn;
  const engineOn = useAudioSelfHeal(bus, playing);
  usePulseDriver(rootRef, (playing || visuals) && engineOn && !engineGap, bus, settings);

  // --- placement: the occlusion manager owns the safe rect -------------------
  const [rect, setRect] = useState<SubtitleRect | null>(null);
  const occlusion = useRef<ScreenOcclusionManager | null>(null);
  const { lyricsRegion, lyricsVisible } = settings;
  useEffect(() => {
    const m = new ScreenOcclusionManager();
    occlusion.current = m;
    setRect(m.getSafeSubtitleRect());
    const off = m.subscribe(setRect);
    return () => {
      off();
      m.dispose();
      occlusion.current = null;
    };
  }, []);
  // The region follows the setting; the manager recomputes the rect (and notifies) when it changes.
  useEffect(() => {
    const m = occlusion.current;
    if (!m) return;
    m.setRegion(lyricsRegion);
    setRect(m.getSafeSubtitleRect());
  }, [lyricsRegion]);

  // Screensaver: lyrics stay in a centred band of the whole screen, whatever the region setting.
  const saverRect = useMemo<SubtitleRect | null>(() => {
    if (!saver || !rect) return null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.round(vw * 0.8);
    const height = Math.round(vh * 0.5);
    return { anchor: "full", x: Math.round((vw - width) / 2), y: Math.round((vh - height) / 2), width, height };
  }, [saver, rect]);
  const lineRect = saverRect ?? rect;
  const lineRegion = saver ? DEFAULT_REGION : lyricsRegion;

  // --- lyric material: solid, CSS glass words, or (experimental) native glass inside the letters -----------
  // "native-glass" needs the Tauri overlay in normal mode and NSGlassEffectView (macOS 26); otherwise it shows "liquid".
  const env = { inTauri, saver };
  const nativeSupported = useNativeSupport(wantsNative(settings.lyricMaterial, env));
  const material = effectiveMaterial(settings.lyricMaterial, { ...env, nativeSupported });
  const nativeOn = material === "native-glass" && lyricsVisible;
  const [glyphs, setGlyphs] = useState<{ key: number; mask: GlyphMask | null } | null>(null);
  const onGlyphs = useCallback(
    (key: number, mask: GlyphMask | null) => setGlyphs((prev) => (prev && prev.key === key && !masksDiffer(prev.mask, mask) ? prev : { key, mask })),
    [],
  );

  // --- now-playing card (track change, no/unsynced lyrics) --------------------
  const [card, setCard] = useState<Card | null>(null);
  const cardTimers = useRef<number[]>([]);
  const cardId = useRef(0);
  const announcedKey = useRef("");
  const showCard = (note: string, ms: number, withTitle = true) => {
    cardTimers.current.forEach(clearTimeout);
    const id = ++cardId.current;
    setCard({ id, title: withTitle ? track : "", artist: withTitle ? artist : "", note, leaving: false });
    cardTimers.current = [
      window.setTimeout(() => setCard((c) => (c?.id === id ? { ...c, leaving: true } : c)), ms),
      window.setTimeout(() => setCard((c) => (c?.id === id ? null : c)), ms + 700),
    ];
  };
  useEffect(() => () => cardTimers.current.forEach(clearTimeout), []);

  const trackKey = `${track}|${artist}`;
  useEffect(() => {
    if (!playing || !track || announcedKey.current === trackKey) return;
    announcedKey.current = trackKey;
    debugLog(`track: ${track} — ${artist}, ${Math.round(info.durationSec)}s`);
    if ((!demo || tour) && !saver && fromMusicApp) showCard("", 3600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, track, trackKey]);

  const kind = result?.kind;
  useEffect(() => {
    if (demo || !playing || saver) return; // (never for the demo)
    if (!fromMusicApp) {
      // Announced only once the lookup is done: a matched song gets its title, anything else just a short note.
      const c = browserCard(kind);
      if (c) showCard(c.note, c.showTitle ? 3600 : 3000, c.showTitle);
      return;
    }
    if (kind === "none") showCard("No synced lyrics", 4200);
    else if (kind === "plain") showCard("Lyrics not time-synced", 4200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, trackKey]);

  // --- clock -> shown composition, gap ---------------------------------------
  // Read through a ref so dragging the timing slider does not restart the line clock.
  const leadRef = useRef(settings.lyricsLeadSec);
  leadRef.current = settings.lyricsLeadSec;
  const [stack, setStack] = useState<Comp[]>([]);
  const [gap, setGap] = useState(false);
  const keyRef = useRef(0);

  useEffect(() => {
    setStack([]);
    setGap(false);
    if (!playing || !lyricsVisible || plans.length === 0) return;

    let shown = -2;
    let gapNow = false;
    let est = 0;
    let lastNow = 0;
    let primed = false;
    let lastLogged = -2;
    const demoStart = performance.now();
    const timers: number[] = [];

    const show = (idx: number, elapsed: number) => {
      shown = idx;
      const now = performance.now();
      setStack((prev) => {
        const kept = prev.map((c) => (c.leaving ? c : { ...c, leaving: true, leftAt: now }));
        const next = idx >= 0 ? [...kept, { key: ++keyRef.current, idx, elapsed, leaving: false, leftAt: 0 }] : kept;
        return next.slice(-3);
      });
      timers.push(
        window.setTimeout(() => {
          const t = performance.now();
          setStack((prev) => prev.filter((c) => !c.leaving || t - c.leftAt < EXIT_MS));
        }, EXIT_MS + 30),
      );
    };

    const tick = () => {
      const now = performance.now();
      let pos: number;
      if (demo) {
        // The tour's song: its real playback position (wall clock until it starts); the preview loops a fixed script.
        pos = (tour ? demoPosition() : null) ?? ((now - demoStart) / 1000) % (tour ? tour.track.durationSec : DEMO_DURATION_SEC);
      } else {
        // Polls jitter ~±100 ms: run our own estimate and ease toward the poll,
        // hard-snapping only on a real discontinuity (seek / track change).
        const raw = positionAt(clock.current, now);
        const dt = (now - lastNow) / 1000;
        if (!primed || Math.abs(raw - est) > SNAP_THRESHOLD_SEC) {
          est = raw;
          primed = true;
        } else {
          est += dt;
          est += (raw - est) * (1 - Math.exp(-dt / 0.4));
        }
        lastNow = now;
        pos = est;
      }

      // Lead (Settings > Lyrics > Lyrics early by): a word takes a moment to fade in, so without it the text becomes
      // readable a beat after it is sung (the playback position itself is accurate to a few ms).
      pos += leadRef.current;
      let idx = findActiveLine(lines, pos);
      // A small backward wobble in the clock must not bring back a line that was already replaced: only a real
      // seek (more than a second before the shown line) goes back.
      const shownT = shown >= 0 ? lines[shown]?.timeSec : undefined;
      if (shown >= 0 && idx < shown && shownT !== undefined && pos > shownT - BACK_SEEK_SEC) idx = shown;
      const cur = lines[idx];
      const nextT = lines[idx + 1]?.timeSec;
      let inGap = false;
      let visible = -1;
      if (!cur) inGap = (lines[0]?.timeSec ?? 0) > GAP_SEC && pos < (lines[0]?.timeSec ?? 0) - 1;
      else if (cur.words.length === 0) inGap = (nextT === undefined ? Infinity : nextT - cur.timeSec) > GAP_SEC;
      else {
        const held = pos - cur.timeSec;
        const span = nextT === undefined ? Infinity : nextT - cur.timeSec;
        inGap = held > MAX_LINE_SEC && span > GAP_SEC;
        if (!inGap) visible = idx;
      }

      if (visible !== shown) {
        show(visible, cur ? Math.max(0, pos - cur.timeSec) : 0);
        if (idx !== lastLogged && cur) {
          lastLogged = idx;
          debugLog(`line ${idx} @ ${pos.toFixed(1)}s: ${cur.text.slice(0, 60) || "(instrumental)"}`);
        }
      }
      if (inGap !== gapNow) {
        gapNow = inGap;
        setGap(inGap);
      }
    };

    tick();
    const id = window.setInterval(tick, TICK_MS);
    return () => {
      clearInterval(id);
      timers.forEach(clearTimeout);
    };
  }, [playing, lyricsVisible, lines, plans, clock]);
  // (`tour` is read inside only through `lines`, which changes with the track.)

  // --- native glyph glass: the live (not leaving) line's words, only while a line is actually shown ---------
  const liveKey = stack.find((c) => !c.leaving)?.key;
  const liveMask = nativeOn && playing && result?.kind === "synced" && lineRect && liveKey !== undefined && glyphs?.key === liveKey ? glyphs.mask : null;
  // The native glass view is outside the CSS clip: words behind a skipped app's window are not sent (re-pushed when the holes move).
  const glyphMask = useMemo(() => maskOutsideHoles(liveMask, holes), [liveMask, holes]);
  useNativeGlyphGlass(glyphMask, settings.lyricGlassStrength, nativeOn);

  // --- render ----------------------------------------------------------------
  const rootStyle = { "--op": opacity, "--hud-font": fontStack(settings.hudFont), "--gs": settings.lyricGlassStrength } as CSSProperties;
  const exitSaver = (): void => {
    debugLog("screensaver click -> exit");
    void toggleScreensaver().catch((e) => debugLog(`toggle_screensaver failed: ${String(e)}`));
  };
  // A plugin visual that is missing, invalid or failed to compile shows Nebula (settings.visual is kept, so the
  // plugin comes back when it is fixed or reinstalled).
  const visualId = needsFallback(shaderPlugins, settings.visual) ? "nebula" : settings.visual;
  const visualMod = visualId === "off" ? undefined : getVisual("visual", visualId);
  const effectMod = settings.effect === "off" ? undefined : getVisual("effect", settings.effect);
  // A skipped app is in front: the native side made the window invisible; draw nothing (no hooks below this line).
  if (suppressed) return null;
  const backdrop = (
    <>
      {saver ? <div className="hud-saver-bg" onClick={exitSaver} /> : browserDemo && <div className="hud-demo-bg" />}
      {/* Separate boundaries: loading one lazy layer must not hide the other. */}
      <LayerBoundary resetKey={`v:${visualId}`}>
        <Suspense fallback={null}>
          {visualMod && <visualMod.component opacity={settings.visualOpacity} theme={visualTheme} bus={visualBus} settings={settings} params={visualMod.params} />}
        </Suspense>
      </LayerBoundary>
      <LayerBoundary resetKey={`e:${settings.effect}`}>
        <Suspense fallback={null}>
          {effectMod && <effectMod.component opacity={settings.effectOpacity} theme={effectsTheme} bus={effectsBus} settings={settings} params={effectMod.params} />}
        </Suspense>
      </LayerBoundary>
      {barsOn && <BarsLayer settings={settings} theme={barsTheme} mode={barModeOf(barsSrc)} palette={barsPalette} bus={bus} />}
      {saver && saverTitleAllowed(info.source, demo, kind) && <SaverTitle settings={settings} track={track} artist={artist} />}
    </>
  );
  // The wrapper always exists (adding it only when there are holes would remount the WebGL backdrop).
  const clipStyle: CSSProperties = { clipPath: clip };
  if (!playing)
    return (
      <div className="hud-clip" style={clipStyle}>
        {backdrop}
        <div ref={rootRef} className="hud-root" style={rootStyle} />
      </div>
    );

  const showNote = result?.kind === "instrumental" || (result?.kind === "synced" && gap);

  return (
    <div className="hud-clip" style={clipStyle}>
    {backdrop}
    <div ref={rootRef} className="hud-root" style={rootStyle} data-saver={saver} {...materialAttrs(material, settings.hudHollow)}>
      {lineRect &&
        lyricsVisible &&
        result?.kind === "synced" &&
        stack.map((c) => {
          const plan = plans[c.idx];
          return plan ? (
            <KineticLine
              key={c.key}
              plan={plan}
              rect={lineRect}
              region={lineRegion}
              fontScale={fontScale}
              font={settings.hudFont}
              elapsed={c.elapsed}
              leaving={c.leaving}
              saver={saver}
              scheme={scheme}
              boxKey={c.key}
              onGlyphs={nativeOn ? onGlyphs : undefined}
            />
          ) : null;
        })}
      {showNote && lyricsVisible && <div className="hud-note">♪</div>}
      {card && (
        <div key={card.id} className="hud-card" data-leaving={card.leaving} data-corner={settings.titlePosition}>
          {card.title && <div className="hud-card-title">{card.title}</div>}
          <div className="hud-card-artist">{card.artist && card.note ? `${card.artist} · ${card.note}` : card.artist || card.note}</div>
        </div>
      )}
    </div>
    </div>
  );
}
