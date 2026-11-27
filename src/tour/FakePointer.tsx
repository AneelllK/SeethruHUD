import { useEffect, useRef } from "react";
import type { PointerController } from "./pointer";

/** The tour's mouse pointer and click ripple, drawn on top of everything (never receives events). */
export function FakePointer({ controller }: { controller: PointerController }) {
  const cursor = useRef<HTMLDivElement>(null);
  const ripple = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      controller.subscribe((v) => {
        const c = cursor.current;
        const r = ripple.current;
        if (!c || !r) return;
        c.style.opacity = v.visible ? "1" : "0";
        c.style.transform = `translate(${v.x}px, ${v.y}px)`;
        if (v.ripple < 0) {
          r.style.opacity = "0";
        } else {
          r.style.opacity = String(0.7 * (1 - v.ripple));
          r.style.transform = `translate(${v.x}px, ${v.y}px) translate(-50%, -50%) scale(${0.3 + v.ripple * 1.5})`;
        }
      }),
    [controller],
  );
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[70]">
      <div ref={ripple} className="absolute top-0 left-0 h-9 w-9 rounded-full border-2 border-cyan-300 bg-cyan-300/25" style={{ opacity: 0 }} />
      <div ref={cursor} className="absolute top-0 left-0 transition-opacity duration-200" style={{ opacity: 0 }}>
        <svg width="24" height="28" viewBox="0 0 24 28" style={{ filter: "drop-shadow(0 2px 3px rgba(0,0,0,.6))" }}>
          <path d="M2 2 L2 21 L7 16.5 L10.5 25 L14 23.5 L10.5 15.5 L17.5 15.5 Z" fill="#fff" stroke="#0a0b12" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      </div>
    </div>
  );
}
