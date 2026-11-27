import { beforeEach, describe, expect, it, vi } from "vitest";
import { SystemAudioFeed, systemAudioSupported } from "./systemAudio";

const { invoke, FakeChannel, tauri } = vi.hoisted(() => {
  class FakeChannel<T = unknown> {
    static nextId = 1;
    readonly id: number;
    onmessage: (response: T) => void = () => {};
    constructor() {
      this.id = FakeChannel.nextId++;
    }
  }
  return { invoke: vi.fn(), FakeChannel, tauri: { inTauri: true } };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: FakeChannel,
}));

vi.mock("../lib/tauri", () => ({
  get inTauri() {
    return tauri.inTauri;
  },
}));

// ---- fakes -------------------------------------------------------------------

interface FakeBuffer {
  duration: number;
  copyToChannel: ReturnType<typeof vi.fn>;
}
interface FakeSource {
  buffer: FakeBuffer | null;
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
}
interface FakeGain {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}
interface FakeCtx {
  currentTime: number;
  state: string;
  sources: FakeSource[];
  createGain: ReturnType<typeof vi.fn>;
  createBuffer: ReturnType<typeof vi.fn>;
  createBufferSource: ReturnType<typeof vi.fn>;
}

function makeCtx(): FakeCtx {
  const ctx: FakeCtx = {
    currentTime: 0,
    state: "running",
    sources: [],
    createGain: vi.fn(
      (): FakeGain => ({ connect: vi.fn(), disconnect: vi.fn() }),
    ),
    createBuffer: vi.fn((_channels: number, length: number, rate: number) => ({
      duration: length / rate,
      copyToChannel: vi.fn(),
    })),
    createBufferSource: vi.fn((): FakeSource => {
      const src: FakeSource = { buffer: null, connect: vi.fn(), start: vi.fn() };
      ctx.sources.push(src);
      return src;
    }),
  };
  return ctx;
}

/** A Float32 payload of `samples` values, all set to `fill`, as the Rust side sends it. */
function chunk(samples: number, fill = 0): ArrayBuffer {
  const f32 = new Float32Array(samples).fill(fill);
  return f32.buffer as ArrayBuffer;
}

const CHUNK = 960; // 20 ms at 48 kHz

/** Mocks `invoke` so system_audio_start resolves with the given rate. */
function mockStart(sampleRate = 48000): void {
  invoke.mockImplementation(async (cmd: string) =>
    cmd === "system_audio_start" ? { sampleRate } : undefined,
  );
}

/** Builds a feed, starts it, and returns the Channel handed to Rust. */
async function startFeed(sampleRate = 48000) {
  mockStart(sampleRate);
  const ctx = makeCtx();
  const feed = new SystemAudioFeed(ctx as unknown as AudioContext);
  await feed.start();
  const channel = invoke.mock.calls.find((c) => c[0] === "system_audio_start")![1].onData as InstanceType<typeof FakeChannel<ArrayBuffer>>;
  return { ctx, feed, channel };
}

const send = (channel: { onmessage: (d: ArrayBuffer) => void }, data: ArrayBuffer) => channel.onmessage(data);

beforeEach(() => {
  invoke.mockReset();
  tauri.inTauri = true;
});

// ---- systemAudioSupported ----------------------------------------------------

describe("systemAudioSupported", () => {
  it("returns true when the native status reports supported", async () => {
    invoke.mockResolvedValue({ supported: true, running: false });
    await expect(systemAudioSupported()).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith("system_audio_status");
  });

  it("returns false when the native status reports unsupported", async () => {
    invoke.mockResolvedValue({ supported: false, running: false });
    await expect(systemAudioSupported()).resolves.toBe(false);
  });

  it("returns false when invoke throws", async () => {
    invoke.mockRejectedValue(new Error("command not found"));
    await expect(systemAudioSupported()).resolves.toBe(false);
  });

  it("returns false without calling native code outside Tauri", async () => {
    tauri.inTauri = false;
    invoke.mockResolvedValue({ supported: true, running: false });
    await expect(systemAudioSupported()).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});

// ---- start -------------------------------------------------------------------

describe("SystemAudioFeed.start", () => {
  it("invokes system_audio_start with a channel", async () => {
    const { channel } = await startFeed();
    expect(invoke).toHaveBeenCalledWith("system_audio_start", { onData: expect.any(FakeChannel) });
    expect(typeof channel.onmessage).toBe("function");
  });

  it("schedules buffers at the sample rate returned by the native side", async () => {
    const { ctx, channel } = await startFeed(44100);
    ctx.currentTime = 2;
    send(channel, chunk(441));
    expect(ctx.createBuffer).toHaveBeenCalledWith(1, 441, 44100);
    expect(ctx.sources[0].buffer!.duration).toBeCloseTo(0.01);
  });

  it("falls back to 48 kHz when the native side reports a non-positive rate", async () => {
    const { ctx, channel } = await startFeed(0);
    ctx.currentTime = 2;
    send(channel, chunk(CHUNK));
    expect(ctx.createBuffer).toHaveBeenCalledWith(1, CHUNK, 48000);
  });
});

// ---- scheduling --------------------------------------------------------------

describe("SystemAudioFeed scheduling", () => {
  it("starts the first chunk 60 ms ahead and chains the rest back-to-back", async () => {
    const { ctx, channel } = await startFeed();
    ctx.currentTime = 2;
    send(channel, chunk(CHUNK, 0.5));
    send(channel, chunk(CHUNK, 0.5));
    send(channel, chunk(CHUNK, 0.5));

    const starts = ctx.sources.map((s) => s.start.mock.calls[0][0] as number);
    expect(starts).toHaveLength(3);
    expect(starts[0]).toBeCloseTo(2 + 0.06);
    expect(starts[1]).toBeCloseTo(starts[0] + 0.02);
    expect(starts[2]).toBeCloseTo(starts[1] + 0.02);
    for (const s of ctx.sources) expect(s.connect).toHaveBeenCalled();
  });

  it("resyncs to currentTime + 60 ms when the clock has passed the next start", async () => {
    const { ctx, channel } = await startFeed();
    ctx.currentTime = 2;
    send(channel, chunk(4800)); // 0.1 s, next start will be 2.16
    ctx.currentTime = 2.5;
    send(channel, chunk(4800));

    expect(ctx.sources[1].start.mock.calls[0][0]).toBeCloseTo(2.5 + 0.06);
  });

  it("resyncs to currentTime + 60 ms when scheduling is more than 0.3 s ahead", async () => {
    const { ctx, channel } = await startFeed();
    ctx.currentTime = 2;
    // Each chunk is 0.1 s. Starts: 2.06, 2.16, 2.26; next becomes 2.36 (> 2.3).
    send(channel, chunk(4800));
    send(channel, chunk(4800));
    send(channel, chunk(4800));
    expect(ctx.sources[2].start.mock.calls[0][0]).toBeCloseTo(2.26);

    send(channel, chunk(4800));
    expect(ctx.sources[3].start.mock.calls[0][0]).toBeCloseTo(2 + 0.06);
  });

  it("does not resync when scheduling is within the 0.3 s window", async () => {
    const { ctx, channel } = await startFeed();
    ctx.currentTime = 2;
    send(channel, chunk(4800));
    send(channel, chunk(4800));
    expect(ctx.sources[1].start.mock.calls[0][0]).toBeCloseTo(2.16);
  });
});

// ---- gating ------------------------------------------------------------------

describe("SystemAudioFeed chunk gating", () => {
  it("drops chunks while the context is not running", async () => {
    const { ctx, channel } = await startFeed();
    ctx.currentTime = 2;
    ctx.state = "suspended";
    send(channel, chunk(CHUNK, 0.5));
    expect(ctx.createBuffer).not.toHaveBeenCalled();
    expect(ctx.createBufferSource).not.toHaveBeenCalled();

    ctx.state = "running";
    send(channel, chunk(CHUNK, 0.5));
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(1);
  });

  it("drops chunks after stop(), even if a stale handler is still called", async () => {
    const { ctx, feed, channel } = await startFeed();
    ctx.currentTime = 2;
    const staleHandler = channel.onmessage;
    feed.stop();
    staleHandler(chunk(CHUNK, 0.5));
    expect(ctx.createBuffer).not.toHaveBeenCalled();
    expect(ctx.createBufferSource).not.toHaveBeenCalled();
  });

  it("ignores payloads that are not ArrayBuffers", async () => {
    const { ctx, channel } = await startFeed();
    ctx.currentTime = 2;
    send(channel, new Float32Array(CHUNK) as unknown as ArrayBuffer);
    send(channel, new Uint8Array(CHUNK * 4) as unknown as ArrayBuffer);
    send(channel, "not a buffer" as unknown as ArrayBuffer);
    send(channel, null as unknown as ArrayBuffer);
    expect(ctx.createBuffer).not.toHaveBeenCalled();
  });

  it("ignores payloads under 4 bytes and accepts exactly 4", async () => {
    const { ctx, channel } = await startFeed();
    ctx.currentTime = 2;
    send(channel, new ArrayBuffer(0));
    send(channel, new ArrayBuffer(3));
    expect(ctx.createBuffer).not.toHaveBeenCalled();

    send(channel, new ArrayBuffer(4));
    expect(ctx.createBuffer).toHaveBeenCalledTimes(1);
    expect(ctx.createBuffer).toHaveBeenCalledWith(1, 1, 48000);
  });
});

// ---- loudness ----------------------------------------------------------------

describe("SystemAudioFeed.lastLoudMs", () => {
  it("stays at 0 for silent chunks and is set for non-silent ones", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1234);
    try {
      const { ctx, feed, channel } = await startFeed();
      ctx.currentTime = 2;

      now.mockReturnValue(5000);
      send(channel, chunk(CHUNK, 0));
      send(channel, chunk(CHUNK, 5e-5)); // below the 1e-4 threshold: still silent
      expect(feed.lastLoudMs).toBe(0);

      now.mockReturnValue(1234);
      send(channel, chunk(CHUNK, 0.2));
      expect(feed.lastLoudMs).toBe(1234);
    } finally {
      now.mockRestore();
    }
  });

  it("accumulates received seconds from buffer durations", async () => {
    const { ctx, feed, channel } = await startFeed();
    ctx.currentTime = 2;
    send(channel, chunk(CHUNK));
    send(channel, chunk(CHUNK));
    expect(feed.received).toBeCloseTo(0.04);
  });
});

// ---- stop --------------------------------------------------------------------

describe("SystemAudioFeed.stop", () => {
  it("invokes system_audio_stop with the channel id and disconnects the output", async () => {
    const { ctx, feed, channel } = await startFeed();
    ctx.currentTime = 2;
    feed.stop();
    expect(invoke).toHaveBeenCalledWith("system_audio_stop", { channelId: channel.id });
    expect((feed.output as unknown as FakeGain).disconnect).toHaveBeenCalledTimes(1);
  });

  it("disconnects the output even when start() was never called", () => {
    const feed = new SystemAudioFeed(makeCtx() as unknown as AudioContext);
    feed.stop();
    expect(invoke).not.toHaveBeenCalled();
    expect((feed.output as unknown as FakeGain).disconnect).toHaveBeenCalledTimes(1);
  });

  it("throws AbortError when start() resolves after stop(), and still stops capture", async () => {
    let resolveStart!: (v: { sampleRate: number }) => void;
    invoke.mockImplementation((cmd: string) =>
      cmd === "system_audio_start"
        ? new Promise((resolve) => (resolveStart = resolve))
        : Promise.resolve(undefined),
    );
    const ctx = makeCtx();
    const feed = new SystemAudioFeed(ctx as unknown as AudioContext);

    const starting = feed.start();
    const channel = invoke.mock.calls.find((c) => c[0] === "system_audio_start")![1].onData as InstanceType<typeof FakeChannel<ArrayBuffer>>;
    feed.stop();
    resolveStart({ sampleRate: 48000 });

    const err = await starting.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe("AbortError");
    expect(invoke).toHaveBeenCalledWith("system_audio_stop", { channelId: channel.id });

    // The channel no longer feeds the graph.
    send(channel, chunk(CHUNK, 0.5));
    expect(ctx.createBuffer).not.toHaveBeenCalled();
  });
});
