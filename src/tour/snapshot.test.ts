import { describe, expect, it } from "vitest";
import { hasPending, parseSnapshot, readSnapshot, recoverPending, restoreSnapshot, SETTINGS_KEY, SNAPSHOT_KEY, takeSnapshot, type StorageLike } from "./snapshot";
import type { HudMode } from "../lib/tauri";

class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

/** A fake Rust mode plus a notify counter. */
function world(storage: StorageLike, mode: HudMode) {
  const w = {
    mode,
    notified: 0,
    setModeCalls: [] as HudMode[],
    deps: {
      storage,
      getMode: async () => w.mode,
      setMode: async (m: HudMode) => {
        w.setModeCalls.push(m);
        w.mode = m;
      },
      notify: () => {
        w.notified++;
      },
    },
  };
  return w;
}

// Deliberately odd formatting: restore must be byte for byte, not a re-serialisation.
const USER = '{"hudOpacity":0.37,  "visual":"aurora","colors":{"global":"palette-4","visual":"match","effects":"snow","bars":"match","lyrics":"classic"},"zz":[1,2,3]}';

describe("tour snapshot", () => {
  it("restores the stored settings string byte for byte after the tour changed them", async () => {
    const st = new MemStorage();
    st.setItem(SETTINGS_KEY, USER);
    const w = world(st, "lyrics");
    takeSnapshot(st, "lyrics", 1);
    // the tour rewrites the store many times
    for (let i = 0; i < 20; i++) st.setItem(SETTINGS_KEY, JSON.stringify({ visual: "nebula", n: i }));
    expect(await restoreSnapshot(w.deps)).toBe(true);
    expect(st.getItem(SETTINGS_KEY)).toBe(USER);
    expect(st.getItem(SNAPSHOT_KEY)).toBeNull();
    expect(w.notified).toBe(1);
  });

  it("restores 'nothing stored' (fresh install) by removing the key", async () => {
    const st = new MemStorage();
    takeSnapshot(st, "lyrics", 1);
    st.setItem(SETTINGS_KEY, '{"visual":"nebula"}');
    await restoreSnapshot(world(st, "lyrics").deps);
    expect(st.getItem(SETTINGS_KEY)).toBeNull();
  });

  it("restores the overlay mode (off before the tour) and leaves it alone when unchanged", async () => {
    const st = new MemStorage();
    takeSnapshot(st, "off", 1);
    const w = world(st, "lyrics"); // the tour switched the overlay on
    await restoreSnapshot(w.deps);
    expect(w.mode).toBe("off");
    expect(w.setModeCalls).toEqual(["off"]);

    const st2 = new MemStorage();
    takeSnapshot(st2, "lyrics", 1);
    const w2 = world(st2, "lyrics");
    await restoreSnapshot(w2.deps);
    expect(w2.setModeCalls).toEqual([]);
  });

  it("restores from a screensaver exit too (mode was screensaver before)", async () => {
    const st = new MemStorage();
    takeSnapshot(st, "screensaver", 1);
    const w = world(st, "lyrics");
    await restoreSnapshot(w.deps);
    expect(w.mode).toBe("screensaver");
  });

  it("crash restore: a snapshot left in storage is applied on the next launch", async () => {
    const st = new MemStorage();
    st.setItem(SETTINGS_KEY, USER);
    takeSnapshot(st, "off", 5);
    st.setItem(SETTINGS_KEY, '{"visual":"warp","effect":"rain"}'); // mid-tour state...
    // ...app quits here. Next launch, same storage:
    expect(hasPending(st)).toBe(true);
    const w = world(st, "off");
    expect(await recoverPending(w.deps)).toBe(true);
    expect(st.getItem(SETTINGS_KEY)).toBe(USER);
    expect(hasPending(st)).toBe(false);
    // and a second launch has nothing to do
    expect(await recoverPending(world(st, "off").deps)).toBe(false);
  });

  it("keeps the OLDER snapshot if one already exists (an earlier restore failed)", () => {
    const st = new MemStorage();
    st.setItem(SETTINGS_KEY, USER);
    const a = takeSnapshot(st, "lyrics", 1);
    st.setItem(SETTINGS_KEY, '{"visual":"nebula"}'); // tour garbage
    const b = takeSnapshot(st, "lyrics", 2);
    expect(b).toEqual(a);
    expect(b.settingsRaw).toBe(USER);
  });

  it("a failing notify or mode call never loses the settings restore, and the snapshot is cleared", async () => {
    const st = new MemStorage();
    st.setItem(SETTINGS_KEY, USER);
    takeSnapshot(st, "off", 1);
    st.setItem(SETTINGS_KEY, "{}");
    const w = world(st, "lyrics");
    w.deps.notify = () => {
      throw new Error("no windows");
    };
    w.deps.setMode = async () => {
      throw new Error("rust down");
    };
    await restoreSnapshot(w.deps);
    expect(st.getItem(SETTINGS_KEY)).toBe(USER);
    expect(st.getItem(SNAPSHOT_KEY)).toBeNull();
  });

  it("rejects corrupt or foreign snapshots", () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot("nope")).toBeNull();
    expect(parseSnapshot('{"v":2,"mode":"off","settingsRaw":null}')).toBeNull();
    expect(parseSnapshot('{"v":1,"mode":"weird","settingsRaw":null}')).toBeNull();
    expect(parseSnapshot('{"v":1,"mode":"off","settingsRaw":5}')).toBeNull();
    const st = new MemStorage();
    st.setItem(SNAPSHOT_KEY, "garbage");
    expect(readSnapshot(st)).toBeNull();
    expect(hasPending(st)).toBe(false);
  });
});
