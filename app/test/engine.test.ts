import { describe, expect, test } from "bun:test";
import { Engine, restoreSteps } from "../src/engine";
import { Store } from "../src/store";
import { FakeHass, tmpDir, xmas } from "./helpers";

function setup(over = {}) {
  const dir = tmpDir();
  const store = new Store(dir);
  store.saveConfig({ holidays: [xmas(over)] });
  const hass = new FakeHass();
  hass.set("light.tree", "on", { brightness: 200, color_mode: "color_temp", color_temp_kelvin: 2700 });
  return { dir, store, hass, engine: new Engine(hass, store) };
}

describe("C6 snapshots survive a restart", () => {
  test("activate, restart the whole app, revert: the light returns to its real original state", async () => {
    const { dir, store, hass, engine } = setup();
    await engine.activate("christmas", { music: false });
    expect(hass.states["light.tree"]?.attributes.brightness).not.toBe(200);
    expect(store.state.snapshots.christmas?.length).toBe(1);

    // Simulate an app restart: a brand new Store and Engine over the same folder.
    const store2 = new Store(dir);
    const engine2 = new Engine(hass, store2);
    const r = await engine2.revert("christmas");
    expect(r.ok).toBe(true);
    const back = hass.states["light.tree"];
    expect(back?.state).toBe("on");
    expect(back?.attributes.brightness).toBe(200);
    expect(back?.attributes.color_temp_kelvin).toBe(2700);
    expect(store2.state.snapshots.christmas).toBeUndefined();
  });

  test("a second activate never overwrites the first snapshot with the holiday look", async () => {
    const { store, hass, engine } = setup();
    await engine.activate("christmas", { music: false });
    const first = JSON.stringify(store.state.snapshots.christmas);
    await engine.activate("christmas", { music: false });
    expect(JSON.stringify(store.state.snapshots.christmas)).toBe(first);
    expect(hass.states["light.tree"]?.attributes.brightness).toBeDefined();
  });

  test("a light that was off is turned back off", async () => {
    const { hass, engine } = setup();
    hass.set("light.tree", "off");
    await engine.activate("christmas", { music: false });
    expect(hass.states["light.tree"]?.state).toBe("on");
    await engine.revert("christmas");
    expect(hass.states["light.tree"]?.state).toBe("off");
  });

  test("revert with no snapshot changes nothing and says so", async () => {
    const { hass, engine } = setup();
    const r = await engine.revert("christmas");
    expect(r.ok).toBe(false);
    expect(r.results[0]?.message).toContain("Snapshot lost");
    expect(hass.calls.length).toBe(0);
  });

  test("a light unknown to Home Assistant stops activation before anything changes", async () => {
    const { hass, engine } = setup();
    delete hass.states["light.tree"];
    const r = await engine.activate("christmas", { music: false });
    expect(r.ok).toBe(false);
    expect(hass.calls.length).toBe(0);
  });
});

describe("C7 failure isolation", () => {
  test("one rejecting device never stops the others", async () => {
    const { hass, engine, store } = setup();
    store.saveConfig({
      holidays: [
        xmas({
          devices: [
            { entity: "light.bad", behavior: "on" },
            { entity: "light.tree", behavior: "on", brightness: 30 },
          ],
        }),
      ],
    });
    hass.set("light.bad", "off");
    hass.failEntities.add("light.bad");
    const r = await engine.activate("christmas", { music: false });
    expect(r.ok).toBe(false);
    expect(r.results.some((x) => x.label.includes("light.bad") && !x.ok)).toBe(true);
    expect(hass.states["light.tree"]?.state).toBe("on");
    expect(hass.calls.some((c) => (c.target?.entity_id as string) === "light.tree")).toBe(true);
  });

  test("a failed restore keeps the snapshot so revert can be retried", async () => {
    const { hass, engine, store } = setup();
    await engine.activate("christmas", { music: false });
    hass.failEntities.add("light.tree");
    const r = await engine.revert("christmas");
    expect(r.ok).toBe(false);
    expect(store.state.snapshots.christmas).toBeDefined();
    hass.failEntities.clear();
    expect((await engine.revert("christmas")).ok).toBe(true);
    expect(store.state.snapshots.christmas).toBeUndefined();
  });
});

describe("music", () => {
  test("music runs per speaker and stop runs on revert", async () => {
    const { hass, engine, store } = setup();
    store.saveConfig({
      holidays: [xmas({ speakers: [{ entity: "media_player.kitchen", volume: 30, shuffle: true }], playlist: { uri: "library://playlist/7", name: "Mix" }, music_on_activate: true })],
    });
    await engine.activate("christmas", { music: true });
    expect(hass.calls.map((c) => `${c.domain}.${c.service}`)).toContain("music_assistant.play_media");
    await engine.revert("christmas");
    expect(hass.calls.map((c) => `${c.domain}.${c.service}`)).toContain("media_player.media_stop");
  });
});

describe("restoreSteps", () => {
  test("unavailable entities are left alone with a note", () => {
    const r = restoreSteps([{ entity: "light.a", state: "unavailable", attributes: {} }]);
    expect(r.steps.length).toBe(0);
    expect(r.skipped[0]?.message).toContain("left alone");
  });
});
