import { useEffect, useState } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

/** True when the user asked for reduced motion. `mm` is injectable for tests. */
export function prefersReducedMotion(mm: ((q: string) => { matches: boolean }) | undefined = typeof window !== "undefined" ? window.matchMedia?.bind(window) : undefined): boolean {
  try {
    return mm ? mm(QUERY).matches : false;
  } catch {
    return false;
  }
}

/** Live value of the reduced-motion preference. With it on, the tour draws a static highlight: no pointer, no scripted cycling. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => prefersReducedMotion());
  useEffect(() => {
    const mq = window.matchMedia?.(QUERY);
    if (!mq) return;
    const on = (): void => setReduced(mq.matches);
    mq.addEventListener("change", on);
    on();
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}
