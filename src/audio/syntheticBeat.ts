/**
 * Built-in test signal: a looping 122 BPM pattern with a voice in each
 * analysis band (kick + bass line, snare + arpeggio, hi-hats), so the
 * diagnostics react without any audio device.
 */

export interface SyntheticBeat {
  stop(): void;
}

export const SYNTH_BPM = 122;

const STEPS_PER_BAR = 16;
const LOOKAHEAD_SEC = 0.12;
const TICK_MS = 25;

const BASS_HZ = [55.0, 55.0, 43.65, 49.0]; // A1 A1 F1 G1, one per bar
const ARP_HZ = [440.0, 523.25, 659.25, 783.99, 880.0, 783.99, 659.25, 523.25];

function envelope(gain: AudioParam, t: number, peak: number, attack: number, decay: number) {
  gain.setValueAtTime(0.0001, t);
  gain.exponentialRampToValueAtTime(peak, t + attack);
  gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

function makeNoise(ctx: AudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

export function startSyntheticBeat(ctx: AudioContext, out: AudioNode): SyntheticBeat {
  const master = ctx.createGain();
  master.gain.value = 0.8;
  master.connect(out);

  const noise = makeNoise(ctx);
  const stepSec = 60 / SYNTH_BPM / 4;

  const kick = (t: number) => {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    envelope(amp.gain, t, 1.0, 0.004, 0.32);
    osc.connect(amp).connect(master);
    osc.start(t);
    osc.stop(t + 0.4);
  };

  const bass = (t: number, hz: number) => {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(hz, t);
    envelope(amp.gain, t, 0.55, 0.01, 0.2);
    osc.connect(amp).connect(master);
    osc.start(t);
    osc.stop(t + 0.28);
  };

  const noiseHit = (
    t: number,
    type: BiquadFilterType,
    hz: number,
    q: number,
    peak: number,
    decay: number,
  ) => {
    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    src.buffer = noise;
    filter.type = type;
    filter.frequency.value = hz;
    filter.Q.value = q;
    envelope(amp.gain, t, peak, 0.002, decay);
    src.connect(filter).connect(amp).connect(master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + decay + 0.05);
  };

  const arp = (t: number, hz: number) => {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(hz, t);
    filter.type = "lowpass";
    filter.frequency.value = 2200;
    filter.Q.value = 3;
    envelope(amp.gain, t, 0.16, 0.005, 0.16);
    osc.connect(filter).connect(amp).connect(master);
    osc.start(t);
    osc.stop(t + 0.22);
  };

  const schedule = (step: number, t: number) => {
    const s = step % STEPS_PER_BAR;
    const bar = Math.floor(step / STEPS_PER_BAR);
    // Every 8th bar is a breakdown: no kick or bass, hats on every step.
    const breakdown = bar % 8 === 7;

    if (!breakdown) {
      if (s % 4 === 0) kick(t);
      if (s % 4 === 2) bass(t, BASS_HZ[bar % BASS_HZ.length]);
    }
    if (s === 4 || s === 12) noiseHit(t, "bandpass", 1800, 0.8, 0.6, 0.16); // snare
    if (s % 4 === 2) noiseHit(t, "highpass", 6500, 0.7, 0.3, 0.18); // open hat
    else if (s % 2 === 1 || breakdown) noiseHit(t, "highpass", 8000, 0.7, 0.26, 0.045); // closed hat
    if (s % 2 === 0) arp(t, ARP_HZ[(step / 2) % ARP_HZ.length]);
  };

  let step = 0;
  let next = ctx.currentTime + 0.05;
  let lastTick = ctx.currentTime;

  const tick = () => {
    const now = ctx.currentTime;
    // Timers slow down a lot while the window is hidden. Schedule far enough
    // ahead to cover the gap until the next tick, so the beat never drops out.
    const horizon = Math.max(LOOKAHEAD_SEC, (now - lastTick) * 2 + 0.05);
    lastTick = now;
    // If a gap was longer than the horizon, skip the missed steps instead of
    // firing them all at once.
    if (next < now - 0.25) {
      const missed = Math.ceil((now - next) / stepSec);
      step += missed;
      next += missed * stepSec;
    }
    while (next < now + horizon) {
      schedule(step, Math.max(next, now));
      step++;
      next += stepSec;
    }
  };

  const timer = window.setInterval(tick, TICK_MS);
  tick();

  return {
    stop() {
      window.clearInterval(timer);
      master.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
      window.setTimeout(() => master.disconnect(), 250);
    },
  };
}
