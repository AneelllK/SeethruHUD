import { Channel, invoke } from "@tauri-apps/api/core";
import { inTauri } from "../lib/tauri";

/** Lead the playhead by this much so IPC jitter never starves the graph. */
const LEAD_S = 0.06;
/** If scheduling drifts this far ahead, resync instead of adding latency. */
const MAX_AHEAD_S = 0.3;

export interface SystemAudioStatus {
  supported: boolean;
  running: boolean;
}

/** Whether the built-in system-audio capture (Core Audio tap, macOS 14.2+) is available. */
export async function systemAudioSupported(): Promise<boolean> {
  if (!inTauri) return false;
  try {
    return (await invoke<SystemAudioStatus>("system_audio_status")).supported;
  } catch {
    return false;
  }
}

/**
 * Feeds the system mix (captured natively by a Core Audio process tap) into a
 * Web Audio node. Rust sends ~20 ms chunks of mono f32 PCM over a channel;
 * each chunk is scheduled back-to-back as an AudioBuffer. Web Audio resamples
 * when the tap and context rates differ. Nothing here is audible: the caller
 * connects `output` only to the analyser path.
 */
export class SystemAudioFeed {
  readonly output: GainNode;
  private channel: Channel<ArrayBuffer> | null = null;
  private next = -1;
  private rate = 48000;
  private stopped = false;
  /** Seconds of audio received so far, and how much of it was silent. */
  received = 0;
  lastLoudMs = 0;

  constructor(private readonly ctx: AudioContext) {
    this.output = ctx.createGain();
  }

  async start(): Promise<void> {
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (data) => this.push(data);
    this.channel = channel;
    const { sampleRate } = await invoke<{ sampleRate: number }>("system_audio_start", { onData: channel });
    if (this.stopped) {
      void invoke("system_audio_stop", { channelId: channel.id }).catch(() => {});
      throw new DOMException("Superseded by a newer source selection", "AbortError");
    }
    this.rate = sampleRate > 0 ? sampleRate : 48000;
  }

  stop(): void {
    this.stopped = true;
    const ch = this.channel;
    this.channel = null;
    if (ch) {
      ch.onmessage = () => {};
      void invoke("system_audio_stop", { channelId: ch.id }).catch(() => {});
    }
    this.output.disconnect();
  }

  private push(data: ArrayBuffer): void {
    if (this.stopped || !(data instanceof ArrayBuffer) || data.byteLength < 4) return;
    const samples = new Float32Array(data, 0, data.byteLength >> 2);
    const ctx = this.ctx;
    if (ctx.state !== "running") return; // parked / suspended: drop
    const buffer = ctx.createBuffer(1, samples.length, this.rate);
    buffer.copyToChannel(samples, 0);
    for (let i = 0; i < samples.length; i++) {
      if (samples[i] > 1e-4 || samples[i] < -1e-4) {
        this.lastLoudMs = performance.now();
        break;
      }
    }
    this.received += buffer.duration;

    const now = ctx.currentTime;
    if (this.next < now || this.next > now + MAX_AHEAD_S) this.next = now + LEAD_S;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.output);
    src.start(this.next);
    this.next += buffer.duration;
  }
}
