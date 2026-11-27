import { useEffect, useState } from "react";
import { getCoverDock, getIdleSaverMin, setCoverDock, setIdleSaverMin } from "../../lib/tauri";
import { TITLE_CORNERS } from "../../settings/featureTypes";
import { RANGES, type HudSettings } from "../../settings/hudSettings";
import { Row, Slider, Toggle } from "../Controls";
import { selectCls, ToggleSection } from "./ToggleSection";

const IDLE_CHOICES = [0, 2, 5, 10, 15, 30, 60];

interface Props {
  settings: HudSettings;
  update(patch: Partial<HudSettings>): void;
  /** True while the screensaver is the current mode. */
  active: boolean;
  ready: boolean;
  onToggle(v: boolean): void;
}

/**
 * The switch starts / leaves the screensaver (it reflects the current mode). The options are never greyed
 * out: while the screensaver runs it covers the settings window, so they must be editable beforehand.
 */
export function ScreensaverSection({ settings, update, active, ready, onToggle }: Props) {
  const [coverDock, setCover] = useState(true);
  const [idleMin, setIdleMin] = useState(0);
  useEffect(() => {
    void getCoverDock().then(setCover);
    void getIdleSaverMin().then(setIdleMin);
  }, []);
  return (
    <ToggleSection
      title="Screensaver" tour="saver"
      on={active}
      disabled={!ready}
      onToggle={onToggle}
      shared={
        <>
          <Row label="Start when idle">
            <select
              aria-label="Start the screensaver after no input for"
              value={idleMin}
              onChange={(e) => {
                const v = Number(e.target.value);
                setIdleMin(v);
                void setIdleSaverMin(v).then(setIdleMin);
              }}
              className={selectCls}
            >
              {IDLE_CHOICES.map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? "Off" : `After ${m} min`}
                </option>
              ))}
            </select>
          </Row>
          <p className="-mt-1 mb-2 text-[11px] text-slate-500">
            macOS can't run this app as its system screensaver, so the app starts its own after you stop using the Mac. Any key or mouse move ends it. Set the system screensaver to Never or a longer time. Not started while a video or call keeps the display awake, or while the overlay is off.
          </p>
          <Row label="Dock & menu bar">
            <Toggle
              label="Cover Dock and menu bar"
              checked={coverDock}
              onChange={(v) => {
                setCover(v);
                void setCoverDock(v).then(setCover);
              }}
            />
          </Row>
          <Row label="Song title">
            <select aria-label="Screensaver song title corner" value={settings.saverTitleCorner} onChange={(e) => update({ saverTitleCorner: e.target.value as HudSettings["saverTitleCorner"] })} className={selectCls}>
              {TITLE_CORNERS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Title auto-hide">
            <Toggle label="Hide after a few seconds" checked={settings.saverTitleAutoHide} onChange={(v) => update({ saverTitleAutoHide: v })} />
          </Row>
          {settings.saverTitleAutoHide && (
            <Row label="Hide after" value={`${Math.round(settings.saverTitleHideAfter)} s`}>
              <Slider label="Title hide delay" min={RANGES.saverTitleHideAfter[0]} max={RANGES.saverTitleHideAfter[1]} step={1} value={settings.saverTitleHideAfter} onChange={(v) => update({ saverTitleHideAfter: v })} />
            </Row>
          )}
        </>
      }
    />
  );
}
