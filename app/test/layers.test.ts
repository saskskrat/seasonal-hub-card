import { describe, expect, test } from "bun:test";
import { defaultHoliday, normalizeConfig } from "../../src/config";
import { emptySettings, inherits, normalizeSettings, resolve } from "../src/layers";
import { Engine } from "../src/engine";
import { tick } from "../src/scheduler";
import { Store } from "../src/store";
import { FakeHass, tmpDir } from "./helpers";

const DEV = { entity: "light.tree", behavior: "on" as const, brightness: 40 };
const SPK = { entity: "media_player.kitchen", volume: 30 };

function cfgWith(over: Record<string, unknown> = {}) {
  const xmas = { ...defaultHoliday("christmas"), ...over };
  return normalizeConfig({ holidays: [xmas, defaultHoliday("halloween")] }).config;
}

describe("C15 main settings with per-holiday overrides", () => {
  test("a holiday with nothing of its own uses the main devices, speakers and playlist", () => {
    const defaults = { ...emptySettings(), devices: [DEV], speakers: [SPK], playlist: { uri: "library://playlist/7", name: "Mix" }, music_on_activate: true };
    const eff = resolve(cfgWith(), defaults, {});
    for (const h of eff.holidays) {
      expect(h.devices).toEqual([DEV]);
      expect(h.speakers).toEqual([SPK]);
      expect(h.playlist?.uri).toBe("library://playlist/7");
      expect(h.music_on_activate).toBe(true);
    }
  });

  test("a holiday with its own devices keeps them (existing configs keep working)", () => {
    const own = { entity: "light.porch", behavior: "off" as const };
    const eff = resolve(cfgWith({ devices: [own] }), { ...emptySettings(), devices: [DEV] }, {});
    expect(eff.holidays.find((h) => h.id === "christmas")?.devices).toEqual([own]);
    expect(eff.holidays.find((h) => h.id === "halloween")?.devices).toEqual([DEV]);
  });

  test("sections override independently: own devices, main music", () => {
    const own = { entity: "light.porch", behavior: "off" as const };
    const defaults = { ...emptySettings(), devices: [DEV], speakers: [SPK] };
    const eff = resolve(cfgWith({ devices: [own] }), defaults, {});
    const x = eff.holidays.find((h) => h.id === "christmas");
    expect(x?.devices).toEqual([own]);
    expect(x?.speakers).toEqual([SPK]);
  });

  test("an explicit 'use main settings' wins over the holiday's stored values, and the stored values are kept", () => {
    const own = { entity: "light.porch", behavior: "off" as const };
    const cfg = cfgWith({ devices: [own] });
    const eff = resolve(cfg, { ...emptySettings(), devices: [DEV] }, { christmas: { devices: true } });
    expect(eff.holidays.find((h) => h.id === "christmas")?.devices).toEqual([DEV]);
    expect(cfg.holidays.find((h) => h.id === "christmas")?.devices).toEqual([own]);
  });

  test("an explicit override with an empty list means 'nothing for this holiday', not 'fall back'", () => {
    const eff = resolve(cfgWith(), { ...emptySettings(), devices: [DEV] }, { christmas: { devices: false } });
    expect(eff.holidays.find((h) => h.id === "christmas")?.devices).toEqual([]);
    expect(eff.holidays.find((h) => h.id === "halloween")?.devices).toEqual([DEV]);
  });

  test("revert inherits unless the holiday changed it", () => {
    const defaults = { ...emptySettings(), revert: { mode: "none" as const, stop_music: false } };
    const eff = resolve(cfgWith({ revert: { mode: "snapshot", stop_music: true } }), defaults, {});
    expect(eff.holidays[0]?.revert).toEqual({ mode: "none", stop_music: false });
    const own = resolve(cfgWith({ revert: { mode: "script", script: "script.off", stop_music: true } }), defaults, {});
    expect(own.holidays[0]?.revert.mode).toBe("script");
  });

  test("inherits() reports what the editor should show", () => {
    const h = defaultHoliday("christmas");
    expect(inherits(h, {}, "devices")).toBe(true);
    expect(inherits({ ...h, devices: [DEV] }, {}, "devices")).toBe(false);
    expect(inherits({ ...h, devices: [DEV] }, { christmas: { devices: true } }, "devices")).toBe(true);
  });

  test("main settings pass through the same safety checks as a holiday", () => {
    const s = normalizeSettings({ devices: [{ entity: "lock.front_door", behavior: "on" }, { entity: "light.ok", behavior: "on", effect: "x {{ 1 }}" }], speakers: [{ entity: "light.notaspeaker" }] });
    expect(s.devices.map((d) => d.entity)).toEqual(["light.ok"]);
    expect(JSON.stringify(s)).not.toContain("{{");
    expect(s.speakers).toEqual([]);
  });

  test("garbage in gives empty settings", () => {
    expect(normalizeSettings(null)).toEqual(emptySettings());
    expect(normalizeSettings("x")).toEqual(emptySettings());
  });
});

describe("C15 the layers reach the real behaviour", () => {
  test("the scheduler activates a holiday that has no devices of its own, using the main ones, and reverts them", async () => {
    const store = new Store(tmpDir());
    store.saveConfig({ holidays: [defaultHoliday("christmas")], defaults: { devices: [DEV] } });
    const hass = new FakeHass();
    hass.set("light.tree", "on", { brightness: 200, color_mode: "color_temp", color_temp_kelvin: 2700 });
    const engine = new Engine(hass, store);
    expect((await tick(store, engine, new Date("2026-12-05T12:00:00"))).activated).toEqual(["christmas"]);
    expect(hass.states["light.tree"]?.attributes.brightness).toBe(102);
    await tick(store, engine, new Date("2027-01-03T12:00:00"));
    expect(hass.states["light.tree"]?.attributes.brightness).toBe(200);
  });

  test("main settings survive a save, a reload and an app restart", () => {
    const dir = tmpDir();
    const a = new Store(dir);
    a.saveConfig({ holidays: [defaultHoliday("christmas")], defaults: { devices: [DEV], speakers: [SPK] }, inherit: { christmas: { music: false } } });
    const b = new Store(dir);
    expect(b.defaults.devices).toEqual([DEV]);
    expect(b.defaults.speakers).toEqual([SPK]);
    expect(b.inherit).toEqual({ christmas: { music: false } });
    expect(b.effective().holidays[0]?.devices).toEqual([DEV]);
    expect(b.effective().holidays[0]?.speakers).toEqual([]);
  });

  test("a stale inherit entry for a deleted holiday, or a bogus section name, is dropped on save", () => {
    const s = new Store(tmpDir());
    s.saveConfig({ holidays: [defaultHoliday("christmas")], inherit: { christmas: { devices: false, bogus: true }, gone: { devices: true } } });
    expect(s.inherit).toEqual({ christmas: { devices: false } });
  });
});
