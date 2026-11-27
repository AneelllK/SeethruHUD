import type { AudioEngine } from "./AudioEngine";
import { systemAudioSupported } from "./systemAudio";
import { inTauri } from "../lib/tauri";

/** localStorage key shared by every window: "system", "synthetic" or "device". */
export const SOURCE_PREF_KEY = "audiovisualizer.source";

/**
 * Starts an engine on the best available source, for windows that have no
 * input picker of their own (the HUD): the synthetic beat first so
 * there is always signal, then a loopback device (or the default input) unless
 * the user chose the test beat in the diagnostics window.
 */
export async function startPreferredSource(engine: AudioEngine): Promise<void> {
  engine.resume();
  engine.useSynthetic();

  let pref: string | null = null;
  try {
    pref = localStorage.getItem(SOURCE_PREF_KEY);
  } catch {
    /* storage unavailable */
  }
  if (pref === "synthetic") return;
  // Browser preview: synthetic beat only, never an automatic microphone prompt.
  if (!inTauri) return;

  // Built-in system audio (macOS 14.2+) unless the user picked an input device.
  if (pref !== "device" && (await systemAudioSupported())) {
    try {
      await engine.useSystemAudio();
      return;
    } catch {
      /* fall through to input devices */
    }
  }

  try {
    if ((await engine.listInputs()).length === 0) return;
    const openedId = await engine.useDevice("");
    const loopback = (await engine.listInputs()).find((d) => d.isLoopback);
    if (loopback && loopback.deviceId !== openedId) await engine.useDevice(loopback.deviceId);
  } catch {
    if (!engine.isSynthetic) engine.useSynthetic();
  }
}
