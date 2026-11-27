import { useEffect, useState } from "react";
import { positionAt, sourceLabel, useAppleMusic, type MusicInfo } from "../hooks/useAppleMusic";
import { Section } from "./Controls";

const STATUS: Record<MusicInfo["status"], { label: string; dot: string }> = {
  PLAYING: { label: "Playing", dot: "#34d399" },
  PAUSED: { label: "Paused", dot: "#f59e0b" },
  NOT_RUNNING: { label: "Nothing playing", dot: "#64748b" },
  ERROR: { label: "Error", dot: "#f43f5e" },
  WAITING: { label: "Waiting for a player", dot: "#64748b" },
  NO_BRIDGE: { label: "Browser preview", dot: "#64748b" },
};

const clock = (sec: number): string => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/** One compact line: status (with the active player: Apple Music, Spotify, a browser, Amazon Music…), track — artist, position. */
export function NowPlaying() {
  const { info, clock: music } = useAppleMusic();
  const [pos, setPos] = useState("");

  useEffect(() => {
    const tick = (): void => {
      if (document.hidden) return;
      const c = music.current;
      setPos(c.polls > 0 && info.status !== "NOT_RUNNING" ? clock(positionAt(c, performance.now())) : "");
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [music, info.status]);

  const s = STATUS[info.status];
  const player = sourceLabel(info.source, info.app);
  const label = player ? `${s.label} · ${player}` : s.label;
  const title = info.track ? `${info.track}${info.artist ? ` — ${info.artist}` : ""}` : "";
  const time = pos && info.durationSec > 0 ? `${pos} / ${clock(info.durationSec)}` : pos;
  // The app gave no playback position: the clock is only our estimate, so lyrics may be off.
  const estimated = info.status === "PLAYING" && !info.positionKnown;

  return (
    <Section title="Now playing">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span className="size-2 shrink-0 rounded-full" style={{ background: s.dot }} />
        <span className="shrink-0 text-slate-400">{label}</span>
        {title && <span className="selectable min-w-0 flex-1 truncate text-slate-200">{title}</span>}
        {!title && <span className="flex-1" />}
        {time && (
          <span
            className="shrink-0 font-mono text-slate-400 tabular-nums"
            title={estimated ? "This app reports no playback position; the time is an estimate" : undefined}
          >
            {estimated ? "~" : ""}
            {time}
          </span>
        )}
      </div>
      {info.status === "ERROR" && info.error && <p className="truncate text-[11px] text-rose-300">{info.error}</p>}
    </Section>
  );
}
