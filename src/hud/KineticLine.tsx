import { memo, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { AREA_WIDTH_FRACTION, alignFor, effectiveTemplate, isCompactRegion, type LyricsRegion } from "./region";
import { CASCADE_INDENT_EM, COMPACT_MIN_FONT_PX, MIN_FONT_PX, WORD_GAP_EM, layoutPlan, type LinePlan } from "./kinetic";
import type { SubtitleRect } from "./ScreenOcclusionManager";
import { colorWord, type LyricScheme } from "./lyricColors";
import type { GlyphMask } from "./glass";
import { measureLine } from "./glyphMask";

interface Props {
  plan: LinePlan;
  rect: SubtitleRect;
  region: LyricsRegion;
  fontScale: number;
  /** Font id: the fit is re-measured when it changes. */
  font: string;
  /** Seconds the line had already been playing when it mounted. */
  elapsed: number;
  leaving: boolean;
  /** Screensaver: always a centred composition in the middle of the screen, no drift. */
  saver?: boolean;
  /** Word colours (null = classic: white words, plan-coloured hero words). */
  scheme?: LyricScheme | null;
  /** Reports the measured words (native glyph glass, experimental) while this is the live line; only passed for that material. */
  onGlyphs?: (key: number, mask: GlyphMask | null) => void;
  boxKey?: number;
}

/** Templates that wander to a side or split into columns; the screensaver keeps lyrics centred. */
const SAVER_TEMPLATE: Record<LinePlan["template"], LinePlan["template"]> = {
  center: "center",
  impact: "impact",
  cascade: "center",
  right: "center",
  split: "center",
};

const ORIGIN = { left: "0%", center: "50%", right: "100%", top: "0%", middle: "50%", bottom: "100%" } as const;

const EXIT: Record<LinePlan["template"], [string, string, number]> = {
  center: ["0vw", "-3vh", 0.94],
  cascade: ["-4vw", "-2vh", 0.96],
  right: ["4vw", "2vh", 0.96],
  impact: ["0vw", "0vh", 1.16],
  split: ["0vw", "-2vh", 0.94],
};

/**
 * One lyric line as a self-contained kinetic composition. It renders once;
 * words reveal through CSS animation-delay computed from `elapsed`, so React
 * does no work while the line plays.
 */
function KineticLineImpl({ plan: basePlan, rect, region, fontScale, font, elapsed, leaving, saver = false, scheme = null, onGlyphs, boxKey = 0 }: Props) {
  const fitRef = useRef<HTMLDivElement>(null);
  const blockRef = useRef<HTMLDivElement>(null);

  // Small regions swap templates that don't suit them (split, wrong-handed flows).
  const template = saver ? SAVER_TEMPLATE[basePlan.template] : effectiveTemplate(basePlan.template, region);
  const plan = useMemo(() => (template === basePlan.template ? basePlan : { ...basePlan, template }), [basePlan, template]);
  const align = alignFor(template, region);

  const compact = !saver && isCompactRegion(region);
  const minFont = compact ? COMPACT_MIN_FONT_PX : MIN_FONT_PX;
  const fitW = rect.width * 0.95;
  const fitH = rect.height * 0.85;
  // Font caps scale with the region: refW is the width the whole-screen lyric area would have.
  const refW = rect.width / AREA_WIDTH_FRACTION;
  const maxRows = region.grid === "full" ? 4 : 6;
  const layout = useMemo(() => layoutPlan(plan, fitW, fitH, refW, fontScale, maxRows, minFont), [plan, fitW, fitH, refW, fontScale, maxRows, minFont]);
  const { S, cols } = layout;

  // Safety net for the width estimate: measure once and shrink if it overflows.
  useLayoutEffect(() => {
    const block = blockRef.current;
    const fit = fitRef.current;
    if (!block || !fit) return;
    const fitK = Math.min(1, fitW / Math.max(1, block.offsetWidth), fitH / Math.max(1, block.offsetHeight));
    // Never shrink below the readable floor: slight overflow beats illegible text.
    const k = Math.max(fitK, Math.min(1, minFont / Math.max(1, S)));
    fit.style.setProperty("--fit", k < 0.995 ? k.toFixed(3) : "1");
  }, [layout, S, fitW, fitH, font, minFont]);

  // Native glyph glass: the words are static for that material (hud.css), so they are measured when the line, the
  // region or the font changes (and once web fonts have loaded). Declared after the fit effect so --fit is current.
  const kcRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const kc = kcRef.current;
    const fit = fitRef.current;
    if (!onGlyphs || !kc || !fit || leaving) return;
    let live = true;
    const measure = (): void => {
      if (live) onGlyphs(boxKey, measureLine(kc, fit));
    };
    measure();
    void document.fonts?.ready.then(measure);
    const ro = new ResizeObserver(measure);
    ro.observe(fit);
    return () => {
      live = false;
      ro.disconnect();
    };
  }, [onGlyphs, boxKey, leaving, layout, S, fitW, fitH, font, rect.x, rect.y, rect.width, rect.height]);

  // Per-word colours from the scheme (hero words: --rgb, others: a light --tint).
  const colors = useMemo(() => {
    let hero = 0;
    return plan.words.map((w, i) => colorWord(scheme, w.kind, i, w.kind === "hero" ? hero++ : 0, plan.seed));
  }, [plan, scheme]);

  const [ex, ey, es] = EXIT[template];
  const r = (plan.seed % 1000) / 1000;
  const style = {
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
    "--ex": ex,
    "--ey": ey,
    "--es": es,
    "--dx": `${(4 + r * 6) * (plan.seed & 1 ? 1 : -1)}px`,
    "--dy": `${3 + ((plan.seed >> 3) % 5)}px`,
    "--dr": `${(0.15 + r * 0.3) * (plan.seed & 2 ? 1 : -1)}deg`,
    "--dd": `${8 + (plan.seed % 5)}s`,
  } as CSSProperties;

  return (
    <div className="kc" ref={kcRef} data-t={template} data-h={align.h} data-v={align.v} data-leaving={leaving} data-compact={compact || undefined} style={style}>
      <div className="kc-fit" ref={fitRef} style={{ transformOrigin: `${ORIGIN[align.h]} ${ORIGIN[align.v]}` }}>
        <div className="kc-punch">
          <div className="kc-drift">
            <div className="kc-block" ref={blockRef} style={{ gap: S * 0.5 }}>
              {cols.map((rows, ci) => (
                <div className="kc-col" key={ci} style={{ gap: S * 0.05 }}>
                  {rows.map((row, ri) => (
                    <div
                      className="kc-row"
                      key={ri}
                      style={{
                        gap: S * WORD_GAP_EM,
                        marginLeft: template === "cascade" ? ri * S * CASCADE_INDENT_EM : undefined,
                      }}
                    >
                      {row.map((wi) => {
                        const w = plan.words[wi]!;
                        const delay = Math.max(0, w.startSec - elapsed);
                        const c = colors[wi]!;
                        const rgb = c.rgb ?? w.rgb;
                        const wordStyle = {
                          fontSize: S * w.m,
                          "--d": `${delay.toFixed(3)}s`,
                          "--dur": `${w.durMs}ms`,
                          "--wi": wi,
                          ...(rgb ? { "--rgb": rgb } : null),
                          ...(c.tint ? { "--tint": c.tint } : null),
                        } as CSSProperties;
                        return (
                          <span key={wi} className="kw" data-anim={w.anim} data-kind={w.kind} data-tint={c.tint ? "" : undefined} style={wordStyle}>
                            <span className="kw-i" data-text={w.text}>
                              {w.text}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const KineticLine = memo(KineticLineImpl);
