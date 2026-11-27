import { sanitizeExclusions, type Rect } from "./exclusionClip";

export interface ExclusionSource {
  /** Subscribes to the event; resolves to the unlisten function. */
  listen(cb: (payload: unknown) => void): Promise<() => void>;
  /** The current value, for a HUD that mounted after the last event. */
  current(): Promise<Rect[]>;
}

/**
 * Subscribes first, then asks for the current value and applies that answer only if no event arrived meanwhile
 * (an event is always newer than the answer to an earlier request). Returns the cleanup.
 */
export function watchExclusions(source: ExclusionSource, apply: (rects: Rect[]) => void): () => void {
  let disposed = false;
  let sawEvent = false;
  let un: (() => void) | undefined;
  void source
    .listen((payload) => {
      if (disposed) return;
      sawEvent = true;
      apply(sanitizeExclusions(payload));
    })
    .then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      un = fn;
      return source.current().then((rects) => {
        if (!disposed && !sawEvent) apply(rects);
      });
    })
    .catch(() => {});
  return () => {
    disposed = true;
    un?.();
  };
}
