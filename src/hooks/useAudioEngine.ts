import { useCallback, useEffect, useRef, useState } from "react";
import { AudioEngine, type InputDevice } from "../audio/AudioEngine";
import { debugLog, inTauri } from "../lib/tauri";
import { SOURCE_PREF_KEY } from "../audio/preferredSource";
import { systemAudioSupported } from "../audio/systemAudio";

export const SYNTH_ID = "synthetic";
/** Built-in system-audio capture (Core Audio tap, macOS 14.2+). */
export const SYSTEM_ID = "system";

const SYSTEM_NOTE =
  "Capturing system audio directly. If nothing moves while music plays, " +
  "allow SeethruHUD in System Settings › Privacy & Security › Screen & System Audio Recording.";
const PREF_KEY = SOURCE_PREF_KEY;

function describe(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError") return "access was denied";
    if (err.name === "NotFoundError" || err.name === "OverconstrainedError") return "device not found";
    if (err.name === "NotReadableError") return "device is busy or unavailable";
    return err.name;
  }
  return err instanceof Error ? err.message : String(err);
}

function remember(value: string) {
  try {
    localStorage.setItem(PREF_KEY, value);
  } catch {
    /* storage unavailable — the preference just won't persist */
  }
}

function recall(): string | null {
  try {
    return localStorage.getItem(PREF_KEY);
  } catch {
    return null;
  }
}

export interface AudioEngineState {
  engine: AudioEngine | null;
  devices: InputDevice[];
  /** `SYNTH_ID` or an input device id. */
  selected: string;
  /** One-line status about the current source. */
  note: string;
  /** The audio context is waiting for a click before it may run. */
  needsGesture: boolean;
  monitor: boolean;
  /** The built-in system-audio source is available on this Mac. */
  systemSupported: boolean;
  select(id: string): Promise<void>;
  setMonitor(on: boolean): void;
}

/**
 * Owns the AudioEngine for the app's lifetime. Starts on the synthetic beat
 * immediately, then upgrades to a real input (preferring a loopback device)
 * when one is available — unless the user last chose the test beat.
 */
export function useAudioEngine(): AudioEngineState {
  const engineRef = useRef<AudioEngine | null>(null);
  const [engine, setEngine] = useState<AudioEngine | null>(null);
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [selected, setSelected] = useState(SYNTH_ID);
  const [note, setNote] = useState("Starting audio…");
  const [needsGesture, setNeedsGesture] = useState(false);
  const [monitor, setMonitorState] = useState(false);
  const [systemSupported, setSystemSupported] = useState(false);

  /** Switch to built-in system audio. Throws on failure. */
  const openSystem = useCallback(async (e: AudioEngine) => {
    await e.useSystemAudio();
    setSelected(SYSTEM_ID);
    setNote(SYSTEM_NOTE);
  }, []);

  /** Open a device and sync the UI to what actually opened. Throws on failure. */
  const openDevice = useCallback(async (e: AudioEngine, deviceId: string) => {
    const openedId = await e.useDevice(deviceId);
    const list = await e.listInputs();
    setDevices(list);
    const match = list.find((d) => d.deviceId === openedId) ?? list.find((d) => d.label === e.sourceLabel);
    setSelected(match?.deviceId ?? openedId);
    setNote(
      match?.isLoopback
        ? `Capturing system audio via ${e.sourceLabel}.`
        : `Capturing ${e.sourceLabel}.`,
    );
    return match;
  }, []);

  const fallBack = useCallback((e: AudioEngine, reason: string) => {
    e.useSynthetic();
    setSelected(SYNTH_ID);
    setNote(`${reason} Running the Synthetic Test Beat instead.`);
  }, []);

  useEffect(() => {
    const e = new AudioEngine();
    engineRef.current = e;
    setEngine(e);
    let dead = false;

    e.onSourceLost = () => {
      if (!dead) fallBack(e, "The input device was disconnected.");
    };

    // While hidden the context is deliberately suspended; that is not a missing gesture.
    const onState = () => setNeedsGesture(!document.hidden && e.ctx.state === "suspended");
    e.ctx.addEventListener("statechange", onState);
    const wake = () => e.resume();
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    // Give resume() a moment before deciding a click is really required.
    const gestureCheck = window.setTimeout(onState, 700);

    const refreshDevices = () => {
      void e.listInputs().then((list) => {
        if (!dead) setDevices(list);
      });
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshDevices);

    // Deferred a tick so React StrictMode's mount → unmount → mount in dev
    // cancels the first pass before it can raise a permission prompt.
    const boot = window.setTimeout(async () => {
      e.resume();
      e.useSynthetic();
      setSelected(SYNTH_ID);
      setNote("Synthetic Test Beat — no audio device needed.");

      const system = await systemAudioSupported();
      if (dead) return;
      setSystemSupported(system);
      const pref = recall();
      if (system && pref !== SYNTH_ID && pref !== "device") {
        try {
          await openSystem(e);
          void e.listInputs().then((list) => !dead && setDevices(list));
          return;
        } catch (err) {
          if (dead || (err instanceof DOMException && err.name === "AbortError")) return;
          debugLog(`audio: system capture failed: ${describe(err)}`);
        }
      }

      // Browser preview (no Tauri): stay on the synthetic beat and never open the
      // microphone on its own; the user can still pick an input explicitly.
      if (!inTauri) return;

      const inputs = await e.listInputs();
      if (dead) return;
      setDevices(inputs);

      if (inputs.length === 0) {
        setNote(
          "No audio input device found, so the Synthetic Test Beat is running. " +
            (system
            ? "Pick System audio to capture what the Mac plays."
            : "System audio capture needs macOS 14.2+; plug in a microphone or another audio input to capture real audio."),
        );
        return;
      }
      if (recall() === SYNTH_ID) return;

      try {
        const opened = await openDevice(e, "");
        if (dead) return;
        // Labels are only readable once access is granted, so the loopback
        // device can only be spotted now.
        const loopback = (await e.listInputs()).find((d) => d.isLoopback);
        if (!dead && loopback && loopback.deviceId !== opened?.deviceId) {
          await openDevice(e, loopback.deviceId);
        }
      } catch (err) {
        if (!dead && !(err instanceof DOMException && err.name === "AbortError")) {
          fallBack(e, `Could not open the default input (${describe(err)}).`);
        }
      }
    }, 0);

    return () => {
      dead = true;
      window.clearTimeout(boot);
      window.clearTimeout(gestureCheck);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
      e.ctx.removeEventListener("statechange", onState);
      e.dispose();
      engineRef.current = null;
    };
  }, [fallBack, openDevice, openSystem]);

  const select = useCallback(
    async (id: string) => {
      const e = engineRef.current;
      if (!e) return;
      e.resume();
      if (id === SYNTH_ID) {
        e.useSynthetic();
        setSelected(SYNTH_ID);
        setNote("Synthetic Test Beat — no audio device needed.");
        remember(SYNTH_ID);
        return;
      }
      if (id === SYSTEM_ID) {
        try {
          await openSystem(e);
          remember(SYSTEM_ID);
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") return;
          fallBack(e, `Could not start system audio capture (${describe(err)}).`);
        }
        return;
      }
      try {
        await openDevice(e, id);
        remember("device");
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        fallBack(e, `Could not open that input (${describe(err)}).`);
      }
    },
    [fallBack, openDevice, openSystem],
  );

  // Hidden window (closed to the menu bar, minimised): close the input device and
  // suspend the context; reopen the same source when it is shown again.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    if (!engine) return;
    let parked = false;
    const onVisibility = () => {
      if (document.hidden && !parked) {
        parked = true;
        debugLog("audio: window hidden, engine parked");
        engine.park();
      } else if (!document.hidden && parked) {
        parked = false;
        debugLog("audio: window visible, engine resumed");
        engine.unpark();
        const id = selectedRef.current;
        if (id === SYSTEM_ID) {
          void openSystem(engine).catch((err) => {
            if (!(err instanceof DOMException && err.name === "AbortError")) {
              fallBack(engine, `Could not restart system audio (${describe(err)}).`);
            }
          });
        } else if (id !== SYNTH_ID) {
          void openDevice(engine, id).catch((err) => {
            if (!(err instanceof DOMException && err.name === "AbortError")) {
              fallBack(engine, `Could not reopen the input (${describe(err)}).`);
            }
          });
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [engine, openDevice, openSystem, fallBack]);

  const setMonitor = useCallback((on: boolean) => {
    engineRef.current?.resume();
    engineRef.current?.setMonitor(on);
    setMonitorState(on);
  }, []);

  return { engine, devices, selected, note, needsGesture, monitor, systemSupported, select, setMonitor };
}
