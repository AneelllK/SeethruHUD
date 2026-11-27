import type { ReactNode } from "react";

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-3 break-inside-avoid rounded-xl border border-white/8 bg-white/[0.03]">
      <h2 className="border-b border-white/5 px-3 py-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
        {title}
      </h2>
      <div className="flex flex-col gap-2.5 p-3">{children}</div>
    </section>
  );
}

/** Label on the left, control(s) filling the rest; wraps instead of overlapping when narrow. */
export function Row({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
      <span className="text-xs text-slate-400">{label}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        {children}
        {value !== undefined && (
          <span className="ml-auto w-12 shrink-0 text-right font-mono text-[11px] text-slate-300 tabular-nums">{value}</span>
        )}
      </div>
    </div>
  );
}

/** Slider that grows to fill the row (min width keeps it usable beside a value readout). */
export function Slider(props: { min: number; max: number; step: number; value: number; label: string; onChange(v: number): void }) {
  return (
    <input
      type="range"
      aria-label={props.label}
      min={props.min}
      max={props.max}
      step={props.step}
      value={props.value}
      onChange={(e) => props.onChange(Number(e.target.value))}
      className="h-1 min-w-24 flex-1 cursor-pointer accent-cyan-400"
    />
  );
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange(v: boolean): void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-cyan-400" />
      {label}
    </label>
  );
}

export function Segmented<T extends string>(props: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T | null;
  onChange(v: T): void;
}) {
  return (
    <div role="group" aria-label={props.label} className="flex flex-wrap rounded-md border border-white/10 bg-white/5 p-0.5">
      {props.options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={props.value === o.id}
          onClick={() => props.onChange(o.id)}
          className={`h-6 cursor-pointer rounded px-2.5 text-xs transition-colors ${
            props.value === o.id ? "bg-cyan-400/20 text-cyan-200" : "text-slate-400 hover:text-slate-200"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const pct = (v: number): string => `${Math.round(v * 100)}%`;
