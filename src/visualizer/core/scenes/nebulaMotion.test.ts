import { describe, expect, it } from "vitest";
import { MAX_TWIST, MAX_ZOOM, NebulaMotion, reactivityGain, SHAKE_MAX, SHAKE_MAX_OFFSET, SHAKE_MAX_SPEED, TWIST_RATE, WARMUP_S } from "./nebulaMotion";

const DT = 1 / 30;

/** Runs a 2 Hz train of strong bass hits (hit envelope as the BandProcessor shapes it) and returns peak/mean motion. */
function run(sensitivity: number, seconds = 6) {
  const m = new NebulaMotion();
  m.setSensitivity(sensitivity);
  let hit = 0;
  const peak = { zoom: 0, twist: 0, shake: 0 };
  let swirlTravel = 0;
  let prevSwirl = 0;
  const punches: number[] = [];
  for (let i = 0; i * DT < seconds; i++) {
    const t = i * DT;
    const onBeat = i % 15 === 0; // 2 Hz
    const pulse = onBeat ? 1 : hit * Math.exp(-DT / 0.09);
    hit += (pulse - hit) * (1 - Math.exp(-DT / 0.025)); // 25 ms attack like BandProcessor
    const o = m.step({ bass: 0.8, bassHit: hit }, DT, t);
    peak.zoom = Math.max(peak.zoom, o.zoom);
    peak.twist = Math.max(peak.twist, o.twist);
    peak.shake = Math.max(peak.shake, o.shake);
    swirlTravel += (o.swirl - prevSwirl + Math.PI * 2) % (Math.PI * 2);
    prevSwirl = o.swirl;
    punches.push(o.punch);
  }
  return { peak, swirlTravel, punches };
}

describe("NebulaMotion", () => {
  it("maps sensitivity to a gain of ~0.43 / 1 / 2.3", () => {
    expect(reactivityGain(0.25)).toBeCloseTo(0.435, 2);
    expect(reactivityGain(1)).toBe(1);
    expect(reactivityGain(4)).toBeCloseTo(2.297, 2);
    expect(reactivityGain(100)).toBe(reactivityGain(4)); // clamped to the slider range
  });

  it("reacts clearly at the default sensitivity (strong push, twist and shake on bass hits)", () => {
    const { peak } = run(1);
    expect(peak.zoom).toBeGreaterThan(0.25); // field scaled in by >20%
    expect(peak.twist).toBeGreaterThan(0.7);
    expect(peak.shake).toBeGreaterThan(0.7);
  });

  it("scales up with the slider and gets wild at the maximum, within hard caps", () => {
    const lo = run(0.25).peak;
    const def = run(1).peak;
    const max = run(4).peak;
    expect(lo.zoom).toBeLessThan(def.zoom);
    expect(def.zoom).toBeLessThan(max.zoom);
    expect(def.twist).toBeLessThan(max.twist);
    expect(def.shake).toBeLessThan(max.shake + 1e-9);
    expect(max.shake).toBeLessThanOrEqual(SHAKE_MAX); // shake stays calm even at the maximum sensitivity
    expect(max.zoom).toBeLessThanOrEqual(MAX_ZOOM);
    expect(max.twist).toBeLessThanOrEqual(MAX_TWIST);
    expect(run(4).swirlTravel).toBeGreaterThan(run(1).swirlTravel * 1.8);
  });

  it("never steps: the hit envelope eases in (no jump to full in one frame) and relaxes", () => {
    const m = new NebulaMotion();
    const first = m.step({ bass: 0.8, bassHit: 1 }, DT, 0).punch;
    expect(first).toBeGreaterThan(0.3);
    expect(first).toBeLessThan(0.8); // not an instant step to 1
    for (let i = 0; i < 6; i++) m.step({ bass: 0.8, bassHit: 0 }, DT, i * DT);
    expect(m.out.punch).toBeLessThan(0.35); // relaxes over ~160 ms
  });

  it("winds the spiral twist and the zoom gradually: no frame moves the outer gas by more than a fraction of a feature", () => {
    for (const sens of [1, 4]) {
      const m = new NebulaMotion();
      m.setSensitivity(sens);
      let prevTwist = 0;
      let prevZoom = 0;
      let worstTwist = 0;
      let worstZoom = 0;
      for (let i = 0; i < 30 * 8; i++) {
        const onBeat = i % 15 === 0; // 2 Hz hard hits
        const o = m.step({ bass: 0.9, bassHit: onBeat ? 1 : 0 }, DT, i * DT);
        worstTwist = Math.max(worstTwist, Math.abs(o.twist - prevTwist));
        if (i > 3) worstZoom = Math.max(worstZoom, Math.abs(o.zoom - prevZoom)); // (the bass level itself steps in this synthetic input at i = 0)
        prevTwist = o.twist;
        prevZoom = o.zoom;
      }
      expect(worstTwist).toBeLessThanOrEqual(TWIST_RATE * DT + 1e-9);
      if (sens === 1) expect(worstZoom).toBeLessThan(0.12); // the max-sensitivity setting is allowed to be wild
    }
  });

  it("is still and finite in silence", () => {
    const m = new NebulaMotion();
    let o = m.out;
    for (let i = 0; i < 100; i++) o = m.step({ bass: 0, bassHit: 0 }, DT, i * DT);
    expect(o.zoom).toBe(0);
    expect(o.twist).toBe(0);
    expect(o.shake).toBe(0);
    expect(o.shakeX).toBe(0);
    expect(Number.isFinite(o.swirl)).toBe(true);
  });

  it("fades the whole reaction in over the first seconds (no shake or zoom right after the scene starts)", () => {
    const m = new NebulaMotion();
    m.setSensitivity(4);
    let first = 0;
    let firstZoom = 0;
    for (let i = 0; i < 30 * 1; i++) {
      const o = m.step({ bass: 1, bassHit: 1 }, DT, i * DT); // pegged bass + a hit on every frame, the worst case
      if (i < 3) {
        first = Math.max(first, o.shake);
        firstZoom = Math.max(firstZoom, o.zoom);
      }
    }
    expect(first).toBeLessThan(0.05);
    expect(firstZoom).toBeLessThan(0.1);
    const after1s = m.out.shake;
    for (let i = 0; i < 30 * (WARMUP_S + 1); i++) m.step({ bass: 1, bassHit: 1 }, DT, i * DT);
    expect(m.out.shake).toBeGreaterThan(after1s);
    expect(m.out.shake).toBeGreaterThan(0.9);
    expect(m.drive).toBeCloseTo(reactivityGain(4), 5);
  });

  it("the audio warm-up (restart / recovery from silence) fades the reaction out and back in", () => {
    const m = new NebulaMotion();
    for (let i = 0; i < 30 * (WARMUP_S + 1); i++) m.step({ bass: 0.8, bassHit: 0.6 }, DT, i * DT);
    expect(m.drive).toBeCloseTo(1, 5);
    m.setWarm(0);
    expect(m.drive).toBe(0);
    m.setWarm(0.5);
    expect(m.drive).toBeCloseTo(0.5, 5);
    m.setWarm(1);
    expect(m.drive).toBeCloseTo(1, 5);
  });

  it("clamps the shake: bounded offset, bounded speed, even at max sensitivity with hits on every frame", () => {
    for (const sens of [1, 4]) {
      const m = new NebulaMotion();
      m.setSensitivity(sens);
      let px = 0;
      let py = 0;
      let maxOff = 0;
      let maxSpeed = 0;
      for (let i = 0; i < 30 * 12; i++) {
        const o = m.step({ bass: 1, bassHit: 1 }, DT, i * DT);
        maxOff = Math.max(maxOff, Math.abs(o.shakeX), Math.abs(o.shakeY));
        maxSpeed = Math.max(maxSpeed, Math.abs(o.shakeX - px) / DT, Math.abs(o.shakeY - py) / DT);
        px = o.shakeX;
        py = o.shakeY;
        expect(o.shake).toBeLessThanOrEqual(SHAKE_MAX);
      }
      expect(maxOff).toBeLessThanOrEqual(SHAKE_MAX_OFFSET + 1e-12);
      expect(maxSpeed).toBeLessThanOrEqual(SHAKE_MAX_SPEED + 1e-9);
    }
  });
});
