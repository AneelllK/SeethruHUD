import { BANDS, bandBinRange, type BandKey } from "./bands";
import { startSyntheticBeat, SYNTH_BPM, type SyntheticBeat } from "./syntheticBeat";
import { SystemAudioFeed } from "./systemAudio";

export const FFT_SIZE = 1024;
/** Analyser dB window: a bin at MIN_DB reads 0.0, at MAX_DB reads 1.0. */
export const MIN_DB = -90;
export const MAX_DB = -15;

const SILENCE_DB = -120;
const MONITOR_GAIN = 0.5;
const WATCHDOG_MS = 100;
const STALLED_AFTER_MS = 250;
const LOOPBACK_PATTERN = /blackhole|loopback|soundflower|vb-?cable|background music/i;

/** Engines alive in this window, so the guided tour's demo song can attach to the HUD's engine (see hud/demoSource.ts). */
const liveEngines = new Set<AudioEngine>();
const creationListeners = new Set<(engine: AudioEngine) => void>();
export const activeEngines = (): readonly AudioEngine[] => [...liveEngines];
/** Called for every engine created from now on (at the end of its constructor). Returns an unsubscribe. */
export function onEngineCreated(cb: (engine: AudioEngine) => void): () => void {
  creationListeners.add(cb);
  return () => creationListeners.delete(cb);
}

export const SYNTH_LABEL = `Synthetic Test Beat (${SYNTH_BPM} BPM)`;
export const SYSTEM_LABEL = "System audio (built-in)";

export interface InputDevice {
  deviceId: string;
  label: string;
  /** Looks like a system-audio loopback driver rather than a microphone. */
  isLoopback: boolean;
}

/**
 * One analysis frame. The engine owns a single instance and overwrites it
 * every animation frame, so listeners must read it synchronously and never
 * hold on to it (or to `spectrum`).
 */
export interface AudioFrame {
  /** Normalised 0..1 band energy. */
  bass: number;
  mids: number;
  treble: number;
  /** Time-domain level, dBFS. */
  rmsDb: number;
  peakDb: number;
  /** Frequency of the loudest bin, Hz (0 when silent). */
  dominantHz: number;
  /** Context sample rate, Hz (spectrum bin width = sampleRate / FFT_SIZE). */
  sampleRate: number;
  /** Smoothed animation-frame rate. */
  fps: number;
  /** FFT_SIZE / 2 magnitude bins, 0..255 across MIN_DB..MAX_DB. */
  spectrum: Uint8Array<ArrayBuffer>;
}

export type FrameListener = (frame: AudioFrame, timeMs: number) => void;

function toDb(amplitude: number): number {
  return amplitude > 1e-6 ? 20 * Math.log10(amplitude) : SILENCE_DB;
}

/**
 * Web Audio capture + FFT. Framework-free: React (or a Three.js scene) only
 * subscribes with `onFrame`. All sources feed one bus:
 *
 *   synth | input device ─▶ bus ─▶ analyser ─▶ (muted sink) ─▶ destination
 *                            └───▶ monitor gain ──────────────▶ destination
 */
export class AudioEngine {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  readonly frame: AudioFrame;

  /** Human-readable name of whatever is feeding the analyser right now. */
  sourceLabel = "";
  /** Called when the active input device disappears (unplugged, revoked). */
  onSourceLost: (() => void) | null = null;

  private readonly bus: GainNode;
  private readonly monitor: GainNode;
  private readonly time = new Float32Array(FFT_SIZE);
  private readonly ranges: Record<BandKey, readonly [number, number]>;
  private readonly listeners = new Set<FrameListener>();

  private raf = 0;
  private watchdog = 0;
  private lastFrameMs = 0;
  private stream: MediaStream | null = null;
  private streamNode: MediaStreamAudioSourceNode | null = null;
  private synth: SyntheticBeat | null = null;
  private system: SystemAudioFeed | null = null;
  private monitorOn = false;
  private media: { node: MediaElementAudioSourceNode; out: GainNode } | null = null;
  private switchToken = 0;
  private disposed = false;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: "interactive" });

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.minDecibels = MIN_DB;
    this.analyser.maxDecibels = MAX_DB;
    this.analyser.smoothingTimeConstant = 0.72;

    this.bus = this.ctx.createGain();
    this.monitor = this.ctx.createGain();
    this.monitor.gain.value = 0;

    // The analyser must sit on a path to the destination or WebKit may not
    // pull audio through it; the sink keeps that path silent.
    const sink = this.ctx.createGain();
    sink.gain.value = 0;

    this.bus.connect(this.analyser).connect(sink).connect(this.ctx.destination);
    this.bus.connect(this.monitor).connect(this.ctx.destination);

    const range = (key: BandKey) => {
      const band = BANDS.find((b) => b.key === key)!;
      return bandBinRange(band.lo, band.hi, this.ctx.sampleRate, FFT_SIZE);
    };
    this.ranges = { bass: range("bass"), mids: range("mids"), treble: range("treble") };

    this.frame = {
      bass: 0,
      mids: 0,
      treble: 0,
      rmsDb: SILENCE_DB,
      peakDb: SILENCE_DB,
      dominantHz: 0,
      sampleRate: this.ctx.sampleRate,
      fps: 0,
      spectrum: new Uint8Array(FFT_SIZE / 2),
    };
    liveEngines.add(this);
    for (const cb of [...creationListeners]) cb(this);
  }

  /** True while a media element (the tour's demo song) is the source; every other source request is ignored then. */
  get isMedia(): boolean {
    return this.media !== null;
  }

  /**
   * Analyse (and play out loud) an <audio> element, e.g. the guided tour's bundled song: no system-audio permission
   * needed. Replaces the current source and pins it: until `releaseMedia()`, `useSynthetic` / `useDevice` /
   * `useSystemAudio` do nothing / reject, so the preferred-source startup cannot take over. One element can only
   * be wrapped once per context, so pass a fresh element per engine.
   */
  useMediaElement(el: HTMLMediaElement, label: string): void {
    this.switchToken++;
    this.releaseMedia();
    this.releaseStream();
    this.synth?.stop();
    this.synth = null;
    const node = this.ctx.createMediaElementSource(el);
    const out = this.ctx.createGain();
    out.gain.value = 0.8;
    node.connect(this.bus);
    node.connect(out).connect(this.ctx.destination);
    this.media = { node, out };
    this.sourceLabel = label;
    this.applyMonitor();
  }

  /** Detaches the media element (the caller pauses it); the caller then restarts the preferred source. */
  releaseMedia(): void {
    if (!this.media) return;
    this.media.node.disconnect();
    this.media.out.disconnect();
    this.media = null;
  }

  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  get binHz(): number {
    return this.ctx.sampleRate / FFT_SIZE;
  }

  get isSynthetic(): boolean {
    return this.synth !== null;
  }

  get isSystemAudio(): boolean {
    return this.system !== null;
  }

  /** ms timestamp of the last non-silent system-audio chunk (0 = never). */
  get systemLastLoudMs(): number {
    return this.system?.lastLoudMs ?? 0;
  }

  /** Browsers may start the context suspended until a user gesture. */
  resume(): void {
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
  }

  /**
   * Idles the engine while its window is hidden: releases the input stream
   * (the device is closed) and suspends the context. The synthetic beat, if
   * active, stays configured and continues on `unpark()`.
   */
  park(): void {
    this.switchToken++; // cancels any in-flight useDevice()
    this.releaseStream();
    if (this.ctx.state === "running") void this.ctx.suspend().catch(() => {});
  }

  /** Undoes `park()`'s suspend; the caller reopens the input device. */
  unpark(): void {
    this.resume();
  }

  /** Subscribe to per-animation-frame analysis. Returns an unsubscribe. */
  onFrame(listener: FrameListener): () => void {
    this.listeners.add(listener);
    if (!this.raf) {
      this.raf = requestAnimationFrame(this.loop);
      // WebKit stops animation frames while the window is hidden or fully
      // covered. Timers still fire (slowly), so they keep analysis alive at a
      // reduced rate until frames resume.
      this.watchdog = window.setInterval(() => {
        const now = performance.now();
        if (now - this.lastFrameMs > STALLED_AFTER_MS) this.tick(now);
      }, WATCHDOG_MS);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stopLoop();
    };
  }

  async listInputs(): Promise<InputDevice[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === "audioinput")
      .map((d, i) => ({
        deviceId: d.deviceId,
        // Labels are blank until the user has granted input access once.
        label: d.label || `Audio input ${i + 1}`,
        isLoopback: LOOPBACK_PATTERN.test(d.label),
      }));
  }

  useSynthetic(): void {
    if (this.media) return;
    this.switchToken++;
    this.releaseStream();
    this.synth ??= startSyntheticBeat(this.ctx, this.bus);
    this.sourceLabel = SYNTH_LABEL;
    this.applyMonitor();
  }

  /**
   * Switch to an input device (`""` = system default). The current source
   * keeps running until the new stream is open; on failure this throws and
   * nothing changes. Resolves to the device id actually opened.
   */
  async useDevice(deviceId: string): Promise<string> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new DOMException("Audio capture is not available here", "NotSupportedError");
    }
    if (this.media) throw new DOMException("A media element is the source", "AbortError");
    const token = ++this.switchToken;

    // Processing meant for voice calls would distort music from a loopback.
    const audio: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };

    const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
    const track = stream.getAudioTracks()[0];

    if (this.disposed || token !== this.switchToken || !track || this.media) {
      stream.getTracks().forEach((t) => t.stop());
      throw new DOMException("Superseded by a newer source selection", "AbortError");
    }

    this.releaseStream();
    this.synth?.stop();
    this.synth = null;

    this.stream = stream;
    this.streamNode = this.ctx.createMediaStreamSource(stream);
    this.streamNode.connect(this.bus);
    track.addEventListener("ended", () => {
      if (this.stream === stream) this.onSourceLost?.();
    });

    this.sourceLabel = track.label || "Audio input";
    this.applyMonitor();
    return track.getSettings().deviceId ?? deviceId;
  }

  /**
   * Capture what the Mac is playing through the built-in Core Audio tap
   * (macOS 14.2+). The current source keeps running until the
   * tap has started; on failure this throws and nothing changes.
   */
  async useSystemAudio(): Promise<void> {
    if (this.media) throw new DOMException("A media element is the source", "AbortError");
    const token = ++this.switchToken;
    const feed = new SystemAudioFeed(this.ctx);
    try {
      await feed.start();
    } catch (err) {
      feed.stop();
      throw err;
    }
    if (this.disposed || token !== this.switchToken || this.media) {
      feed.stop();
      throw new DOMException("Superseded by a newer source selection", "AbortError");
    }
    this.releaseStream();
    this.synth?.stop();
    this.synth = null;
    this.system = feed;
    feed.output.connect(this.bus);
    this.sourceLabel = SYSTEM_LABEL;
    this.applyMonitor();
  }

  /** Play the test beat through the speakers. Inputs are never monitored. */
  setMonitor(on: boolean): void {
    this.monitorOn = on;
    this.applyMonitor();
  }

  dispose(): void {
    this.disposed = true;
    this.switchToken++;
    this.stopLoop();
    this.listeners.clear();
    this.onSourceLost = null;
    liveEngines.delete(this);
    this.releaseMedia();
    this.releaseStream();
    this.synth?.stop();
    this.synth = null;
    void this.ctx.close().catch(() => {});
  }

  private applyMonitor(): void {
    // Monitoring a live input would feed back (microphone) or double the
    // audio (loopback), so only the synthetic beat is ever audible.
    const gain = this.synth && this.monitorOn ? MONITOR_GAIN : 0;
    this.monitor.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.02);
  }

  private releaseStream(): void {
    this.system?.stop();
    this.system = null;
    this.streamNode?.disconnect();
    this.streamNode = null;
    const stream = this.stream;
    this.stream = null; // cleared first so the "ended" handler stays quiet
    stream?.getTracks().forEach((t) => t.stop());
  }

  private readonly loop = (timeMs: number) => {
    this.raf = requestAnimationFrame(this.loop);
    this.tick(timeMs);
  };

  private tick(timeMs: number): void {
    this.sample(timeMs);
    for (const listener of this.listeners) listener(this.frame, timeMs);
  }

  private stopLoop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    window.clearInterval(this.watchdog);
    this.raf = 0;
    this.watchdog = 0;
    this.lastFrameMs = 0;
  }

  private bandLevel(range: readonly [number, number]): number {
    const spectrum = this.frame.spectrum;
    let sum = 0;
    for (let i = range[0]; i <= range[1]; i++) sum += spectrum[i];
    return sum / ((range[1] - range[0] + 1) * 255);
  }

  private sample(timeMs: number): void {
    const frame = this.frame;
    const spectrum = frame.spectrum;
    this.analyser.getByteFrequencyData(spectrum);
    this.analyser.getFloatTimeDomainData(this.time);

    frame.bass = this.bandLevel(this.ranges.bass);
    frame.mids = this.bandLevel(this.ranges.mids);
    frame.treble = this.bandLevel(this.ranges.treble);

    let loudest = 0;
    let loudestBin = 0;
    for (let i = 1; i < spectrum.length; i++) {
      if (spectrum[i] > loudest) {
        loudest = spectrum[i];
        loudestBin = i;
      }
    }
    frame.dominantHz = loudestBin * this.binHz;

    const time = this.time;
    let sumSquares = 0;
    let peak = 0;
    for (let i = 0; i < time.length; i++) {
      const v = time[i];
      sumSquares += v * v;
      const abs = v < 0 ? -v : v;
      if (abs > peak) peak = abs;
    }
    frame.rmsDb = toDb(Math.sqrt(sumSquares / time.length));
    frame.peakDb = toDb(peak);

    if (this.lastFrameMs > 0) {
      const dt = timeMs - this.lastFrameMs;
      if (dt > 0) {
        const instant = 1000 / dt;
        frame.fps = frame.fps > 0 ? frame.fps + (instant - frame.fps) * 0.08 : instant;
      }
    }
    this.lastFrameMs = timeMs;
  }
}
