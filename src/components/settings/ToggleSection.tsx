import type { ReactNode } from "react";

export const selectCls = "h-7 max-w-full rounded-md border border-white/10 bg-[#12131c] px-2 text-xs text-slate-200 disabled:opacity-40";

/** Compact on/off switch for section headers. */
export function Switch({ label, checked, disabled, onChange, tourId }: { label: string; checked: boolean; disabled?: boolean; onChange(v: boolean): void; tourId?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      data-tour={tourId}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 cursor-pointer rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        checked ? "border-cyan-400/60 bg-cyan-400/40" : "border-white/10 bg-white/10"
      }`}
    >
      <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-slate-100 transition-all ${checked ? "left-[1.1rem]" : "left-0.5"}`} />
    </button>
  );
}

interface Props {
  title: string;
  /** The header switch. */
  on: boolean;
  onToggle(v: boolean): void;
  /** Greys out the whole section, switch included (the master Mode switch is off). */
  disabled?: boolean;
  /** Options of this feature: dimmed and non-interactive while the switch is off. */
  children?: ReactNode;
  /** Options shared with other features: only the master switch disables them. */
  shared?: ReactNode;
  /** Guided-tour anchor: `data-tour` on the section, `<id>-toggle` on its switch. */
  tour?: string;
}

/** A settings section with an on/off switch in its header; its options are disabled (dimmed) while it is off. */
export function ToggleSection({ title, on, onToggle, disabled = false, children, shared, tour }: Props) {
  const off = disabled || !on;
  return (
    <section data-tour={tour} className="mb-3 break-inside-avoid rounded-xl border border-white/8 bg-white/[0.03]">
      <div className="flex items-center justify-between border-b border-white/5 px-3 py-1.5">
        <h2 className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">{title}</h2>
        <Switch label={`${title} on/off`} checked={on} disabled={disabled} onChange={onToggle} tourId={tour ? `${tour}-toggle` : undefined} />
      </div>
      {children !== undefined && (
        <fieldset disabled={off} aria-label={`${title} options`} className={`m-0 min-w-0 border-0 p-0 transition-opacity ${off ? "opacity-40" : ""}`}>
          <div className="flex flex-col gap-2.5 p-3">{children}</div>
        </fieldset>
      )}
      {shared !== undefined && (
        <fieldset disabled={disabled} aria-label={`${title} shared options`} className={`m-0 min-w-0 border-0 p-0 transition-opacity ${children !== undefined ? "border-t border-white/5" : ""} ${disabled ? "opacity-40" : ""}`}>
          <div className="flex flex-col gap-2.5 p-3">{shared}</div>
        </fieldset>
      )}
    </section>
  );
}

/** A plain section body that can be greyed out as a whole (no header switch). */
export function Dimmable({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={disabled} className={`m-0 min-w-0 border-0 p-0 transition-opacity ${disabled ? "opacity-40" : ""}`}>
      <div className="flex flex-col gap-2.5 p-3">{children}</div>
    </fieldset>
  );
}
