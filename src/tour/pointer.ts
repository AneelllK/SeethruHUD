/** The fake mouse pointer of the tour: eased motion along a gentle curve, then a click ripple. No React, no timers of its own beyond rAF. */

export const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export interface Pt {
  x: number;
  y: number;
}

/** Point at `t` (0..1) on the quadratic curve a -> b bowed sideways by `bow` px (the hand does not move in a straight line). */
export function curvePoint(a: Pt, b: Pt, t: number, bow = 0.12): Pt {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const c = { x: mx - dy * bow, y: my + dx * bow };
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}

/** Travel time in ms for a distance: short hops are quick, long ones take up to ~1.3 s. */
export const travelMs = (dist: number): number => Math.min(1300, 450 + dist * 1.1);

export interface PointerView {
  x: number;
  y: number;
  visible: boolean;
  /** Ripple progress 0..1, or -1 when none. */
  ripple: number;
}

export class PointerController {
  private view: PointerView = { x: -100, y: -100, visible: false, ripple: -1 };
  private readonly subs = new Set<(v: PointerView) => void>();

  get pos(): Pt {
    return { x: this.view.x, y: this.view.y };
  }

  subscribe(fn: (v: PointerView) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  private set(p: Partial<PointerView>): void {
    this.view = { ...this.view, ...p };
    for (const s of this.subs) s(this.view);
  }

  private animate(ms: number, signal: AbortSignal, step: (t: number) => void): Promise<void> {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const frame = (now: number): void => {
        if (signal.aborted) return resolve();
        const t = Math.min(1, (now - t0) / ms);
        step(t);
        if (t >= 1) return resolve();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  }

  /** Shows the pointer (first move starts from `from`, e.g. off to the side) and glides to `to`. */
  async moveTo(to: Pt, signal: AbortSignal, from?: Pt): Promise<void> {
    if (!this.view.visible) this.set({ ...(from ?? { x: to.x + 160, y: to.y + 120 }), visible: true });
    const a = this.pos;
    await this.animate(travelMs(Math.hypot(to.x - a.x, to.y - a.y)), signal, (t) => this.set(curvePoint(a, to, easeInOutCubic(t))));
  }

  async click(signal: AbortSignal): Promise<void> {
    await this.animate(480, signal, (t) => this.set({ ripple: t >= 1 ? -1 : t }));
  }

  hide(): void {
    this.set({ visible: false, ripple: -1 });
  }
}
