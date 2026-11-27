/**
 * Runs one tour step's pointer script. No DOM and no React here: the control lookup, the pointer, the clock and the
 * settings store are injected, so the sub-action sequences are unit-tested with fake timers.
 * Everything cancels through the AbortSignal (Back / Next / Skip / unmount): sleeps resolve at once and nothing is
 * applied after the abort.
 */
import type { HudSettings } from "../settings/hudSettings";
import type { Pt } from "./pointer";
import type { ScriptAction, TourStep } from "./steps";

export interface ControlHandle {
  disabled: boolean;
  scrollIntoView(): void;
  /** Viewport rect. */
  rect(): { left: number; top: number; width: number; height: number };
  click(): void;
}

export interface RunnerDeps {
  apply(patch: Partial<HudSettings>): void;
  load(): HudSettings;
  find(a: ScriptAction): ControlHandle | null;
  pointer: { moveTo(to: Pt, signal: AbortSignal): Promise<void>; click(signal: AbortSignal): Promise<void> };
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export async function runAction(a: ScriptAction, d: RunnerDeps, signal: AbortSignal): Promise<void> {
  const ctl = d.find(a);
  if (ctl && !ctl.disabled) {
    ctl.scrollIntoView();
    const r = ctl.rect();
    await d.pointer.moveTo({ x: r.left + r.width * (a.at ?? 0.5), y: r.top + r.height * 0.55 }, signal);
    if (signal.aborted) return;
    const ripple = d.pointer.click(signal);
    const mode = a.mode ?? "click";
    if (mode === "click") ctl.click();
    if (a.patch && (mode === "set" || a.settle)) d.apply(a.patch(d.load()));
    await ripple;
  } else if (a.patch) {
    d.apply(a.patch(d.load())); // control missing or disabled: still change the HUD
  }
  if (signal.aborted) return;
  await d.sleep(a.dwellMs, signal);
}

/**
 * The step's script after the 250 ms settle and the scroll (done by the caller). One-shot scripts end by applying
 * `endScene` and then hold; looped scripts run until aborted. Reduced motion: no pointer, no timing, the end state.
 */
export async function runScript(step: TourStep, d: RunnerDeps, signal: AbortSignal, reduced: boolean): Promise<void> {
  if (reduced) {
    if (step.endScene && !signal.aborted) d.apply(step.endScene);
    return;
  }
  if (step.script.length === 0) return;
  await d.sleep(700, signal);
  do {
    for (const a of step.script) {
      if (signal.aborted) return;
      await runAction(a, d, signal);
    }
    if (step.once) {
      if (!signal.aborted && step.endScene) d.apply(step.endScene);
      return;
    }
  } while (!signal.aborted);
}
