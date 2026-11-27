import type { SceneEntry } from "./types";
import { createNebula } from "./scenes/nebula";

/** The only scene the HUD ships: keeps outrun/waveform out of the HUD bundle. */
export const HUD_SCENES: readonly SceneEntry[] = [{ id: "nebula", label: "Cosmic Nebula", create: createNebula }];
