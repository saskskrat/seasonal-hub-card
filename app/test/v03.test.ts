import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { normalizeConfig } from "../../src/config";
import { lightCaps, pickEffect, resolveDevice, suggestScenes } from "../../src/looks";
import { addCard, listDashboards, listViews, undoAdd } from "../src/dashboards";
import { Engine } from "../src/engine";
import { Store } from "../src/store";
import { allSnippets, currentCard, holidayCard, launcherCard } from "../web/cards";
import { FakeHass, tmpDir, xmas } from "./helpers";

const xm = { id: "christmas" } as const;
const gl = lightCaps({ supported_color_modes: ["color_temp", "rgb"], effect_list: ["Aurora", "Christmas", "Fire"] });
const l1 = lightCaps({ supported_color_modes: ["color_temp", "rgb"], effect_list: ["Dusk", "Aurora", "Fire", "Cloudy"] });
const onoff = lightCaps({ supported_color_modes: ["onoff"] });
const white = lightCaps({ supported_color_modes: ["brightness"] });

describe("V1 a holiday look adapts to what each light can do", () => {
  test("a light with a matching effect gets that effect and no colour", () => {
    const d = resolveDevice(xm, { entity: "light.a", behavior: "look" }, gl);
    expect(d).toMatchObject({ behavior: "on", effect: "Christmas", brightness: 75 });
    expect(d.color).toBeUndefined();
  });

  test("a colour light with no matching effect gets the holiday colour and brightness", () => {
    const d = resolveDevice(xm, { entity: "light.b", behavior: "look" }, l1);
    expect(d).toMatchObject({ behavior: "on", color: "#d62828", brightness: 75 });
    expect(d.effect).toBeUndefined();
  });

  test("a plain on/off light is just turned on; a white dimmer gets brightness only", () => {
    expect(resolveDevice(xm, { entity: "light.c", behavior: "look" }, onoff)).toEqual({ entity: "light.c", behavior: "on" });
    const w = resolveDevice(xm, { entity: "light.d", behavior: "look" }, white);
    expect(w.color).toBeUndefined();
    expect(w.brightness).toBe(75);
  });

  test("a switch or scene set to the look is simply turned on", () => {
    expect(resolveDevice(xm, { entity: "switch.s", behavior: "look" })).toEqual({ entity: "switch.s", behavior: "on" });
  });

  test("anything the device sets itself beats the look", () => {
    const d = resolveDevice(xm, { entity: "light.a", behavior: "look", color: "#00ff00", brightness: 10, effect: "Aurora" }, gl);
    expect(d).toMatchObject({ color: "#00ff00", brightness: 10, effect: "Aurora" });
  });

  test("a holiday's own look replaces the built-in one, and 'no effect' is honoured", () => {
    const own = { id: "christmas", look: { color: "#00aa00", brightness: 30, no_effect: true } };
    const d = resolveDevice(own, { entity: "light.a", behavior: "look" }, gl);
    expect(d).toMatchObject({ color: "#00aa00", brightness: 30 });
    expect(d.effect).toBeUndefined();
  });

  test("matching ignores case and finds a part of a name", () => {
    expect(pickEffect(["halloween"], ["Spooky Halloween Night"])).toBe("Spooky Halloween Night");
    expect(pickEffect(["christmas"], ["CHRISTMAS"])).toBe("CHRISTMAS");
    expect(pickEffect(["christmas"], ["Aurora"])).toBeUndefined();
  });

  test("scene suggestions match the holiday name only", () => {
    const scenes = [
      { entity_id: "scene.christmas_tree", name: "Christmas Tree" },
      { entity_id: "scene.fireplace", name: "Fireplace" },
    ];
    expect(suggestScenes({ id: "christmas", name: "Christmas" }, scenes).map((s) => s.entity_id)).toEqual(["scene.christmas_tree"]);
  });

  test("a look and the 'look' behaviour survive configuration cleaning", () => {
    const { config } = normalizeConfig({
      holidays: [{ id: "christmas", look: { color: "#ABCDEF", brightness: 500, effect: "Christmas" }, devices: [{ entity: "light.a", behavior: "look" }] }],
    });
    expect(config.holidays[0]?.look).toEqual({ color: "#abcdef", brightness: 100, effect: "Christmas" });
    expect(config.holidays[0]?.devices[0]?.behavior).toBe("look");
  });
});

describe("V2 the engine runs the resolved look, and revert still restores", () => {
  function run() {
    const store = new Store(tmpDir());
    store.saveConfig({ holidays: [xmas({ devices: [{ entity: "light.tree", behavior: "look" }, { entity: "light.porch", behavior: "look" }] })] });
    const hass = new FakeHass();
    hass.set("light.tree", "on", { brightness: 200, color_mode: "color_temp", color_temp_kelvin: 2700, supported_color_modes: ["color_temp", "rgb"], effect_list: ["Aurora", "Christmas"] });
    hass.set("light.porch", "off", { supported_color_modes: ["onoff"] });
    return { hass, engine: new Engine(hass, store) };
  }

  test("each light gets the look that suits it", async () => {
    const { hass, engine } = run();
    const r = await engine.activate("christmas", { music: false });
    expect(r.ok).toBe(true);
    const tree = hass.calls.find((c) => c.target?.entity_id === "light.tree");
    const porch = hass.calls.find((c) => c.target?.entity_id === "light.porch");
    expect(tree?.data.effect).toBe("Christmas");
    expect(tree?.data.rgb_color).toBeUndefined();
    expect(porch?.data).toEqual({});
  });

  test("revert puts both lights back exactly", async () => {
    const { hass, engine } = run();
    await engine.activate("christmas", { music: false });
    const r = await engine.revert("christmas");
    expect(r.ok).toBe(true);
    expect(hass.states["light.tree"]?.attributes.brightness).toBe(200);
    expect(hass.states["light.porch"]?.state).toBe("off");
  });
});

const sectionsCfg = () => ({
  views: [
    { title: "Home", type: "sections", sections: [{ type: "grid", cards: [{ type: "tile", entity: "light.a" }] }] },
    { title: "Old", cards: [{ type: "markdown", content: "x" }] },
    { title: "Kiosk", type: "panel", cards: [{ type: "iframe" }] },
  ],
});

describe("V3 add a card to a dashboard, safely", () => {
  function dash() {
    const hass = new FakeHass();
    hass.lovelace = { "": sectionsCfg(), tablet: sectionsCfg() };
    return { hass, dir: tmpDir() };
  }

  test("lists the dashboards and their views", async () => {
    const { hass } = dash();
    expect((await listDashboards(hass)).map((d) => d.url_path)).toEqual([null, "tablet"]);
    expect((await listViews(hass, null)).map((v) => v.title)).toEqual(["Home", "Old", "Kiosk"]);
  });

  test("adds to the last section of a sections view and leaves everything else alone", async () => {
    const { hass, dir } = dash();
    const r = await addCard(hass, dir, { path: null, view: 0, card: holidayCard("christmas") as Record<string, unknown> });
    const v = (hass.lovelace[""] as ReturnType<typeof sectionsCfg>).views[0] as { sections: Array<{ cards: unknown[] }> };
    expect(v.sections[0]?.cards.length).toBe(2);
    expect(JSON.stringify(v.sections[0]?.cards[1])).toContain("binary_sensor.seasonal_hub_christmas_in_season");
    expect((hass.lovelace.tablet as ReturnType<typeof sectionsCfg>).views[1]?.title).toBe("Old");
    expect(r.backup.length).toBeGreaterThan(10);
  });

  test("adds to a classic view's card list", async () => {
    const { hass, dir } = dash();
    await addCard(hass, dir, { path: "tablet", view: 1, card: launcherCard() });
    expect(((hass.lovelace.tablet as ReturnType<typeof sectionsCfg>).views[1] as { cards: unknown[] }).cards.length).toBe(2);
  });

  test("the dynamic card is its own card: it can sit beside a holiday card but not twice", async () => {
    const { hass, dir } = dash();
    await addCard(hass, dir, { path: null, view: 0, card: holidayCard("christmas") as Record<string, unknown> });
    await addCard(hass, dir, { path: null, view: 0, card: currentCard() });
    await expect(addCard(hass, dir, { path: null, view: 0, card: currentCard() })).rejects.toThrow("already");
    const v = (hass.lovelace[""] as ReturnType<typeof sectionsCfg>).views[0] as { sections: Array<{ cards: unknown[] }> };
    expect(JSON.stringify(v.sections[0]?.cards.at(-1))).toContain("numeric_state");
  });

  test("snippets: the dynamic card leads and is recommended, holiday cards are labelled the older method", () => {
    const snips = allSnippets([{ id: "christmas", name: "Christmas", emoji: "🎄" }]);
    expect(snips[0]?.key).toBe("current");
    expect(snips[0]?.tag).toBe("recommended");
    expect(snips[0]?.yaml).toContain("current: true");
    expect(snips[0]?.yaml).toContain("above: 0");
    const old = snips.find((s) => s.key === "christmas");
    expect(old?.tag).toBe("legacy");
    expect(old?.title).toContain("v1");
  });

  test("refuses a card that is already there, a panel view, and a missing view", async () => {
    const { hass, dir } = dash();
    await addCard(hass, dir, { path: null, view: 0, card: launcherCard() });
    await expect(addCard(hass, dir, { path: null, view: 0, card: launcherCard() })).rejects.toThrow("already");
    await expect(addCard(hass, dir, { path: null, view: 2, card: launcherCard() })).rejects.toThrow("panel");
    await expect(addCard(hass, dir, { path: null, view: 9, card: launcherCard() })).rejects.toThrow("does not exist");
    expect(hass.lovelaceSaves).toBe(1);
  });

  test("a dashboard path that is not a plain name is refused before anything is read", async () => {
    const { hass, dir } = dash();
    await expect(addCard(hass, dir, { path: "../x", view: 0, card: launcherCard() })).rejects.toThrow("not a valid dashboard");
    await expect(listViews(hass, "a b")).rejects.toThrow();
  });

  test("a dashboard with no stored layout gives a human error", async () => {
    const { hass, dir } = dash();
    await expect(addCard(hass, dir, { path: "nope", view: 0, card: launcherCard() })).rejects.toThrow("no saved layout");
  });

  test("the old config is on disk before the dashboard is touched", async () => {
    const { hass, dir } = dash();
    const r = await addCard(hass, dir, { path: null, view: 0, card: launcherCard() });
    expect(existsSync(join(dir, "dashboard-backups", `${r.backup}.json`))).toBe(true);
  });

  test("undo restores the dashboard exactly", async () => {
    const { hass, dir } = dash();
    const r = await addCard(hass, dir, { path: null, view: 0, card: launcherCard() });
    await undoAdd(hass, dir, r.backup);
    expect(hass.lovelace[""]).toEqual(sectionsCfg());
    expect(readdirSync(join(dir, "dashboard-backups"))).toEqual([]);
  });

  test("undo refuses when someone edited the dashboard since, so their edits are never erased", async () => {
    const { hass, dir } = dash();
    const r = await addCard(hass, dir, { path: null, view: 0, card: launcherCard() });
    (hass.lovelace[""] as ReturnType<typeof sectionsCfg>).views.push({ title: "Mine", type: "masonry" } as never);
    await expect(undoAdd(hass, dir, r.backup)).rejects.toThrow("changed");
    expect((hass.lovelace[""] as ReturnType<typeof sectionsCfg>).views.length).toBe(4);
  });

  test("undo takes only a plain backup id", async () => {
    const { hass, dir } = dash();
    await expect(undoAdd(hass, dir, "../../etc/passwd")).rejects.toThrow("unknown backup");
  });
});
