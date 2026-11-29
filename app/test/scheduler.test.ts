import { describe, expect, test } from "bun:test";
import { defaultHoliday } from "../../src/config";
import { Engine } from "../src/engine";
import { seasonKey, tick, wallClock } from "../src/scheduler";
import { Store } from "../src/store";
import { FakeHass, tmpDir, xmas } from "./helpers";

function setup(holidays = [xmas()]) {
  const dir = tmpDir();
  const store = new Store(dir);
  store.saveConfig({ holidays });
  const hass = new FakeHass();
  hass.set("light.tree", "on", { brightness: 200, color_mode: "color_temp", color_temp_kelvin: 2700 });
  return { dir, store, hass, engine: new Engine(hass, store) };
}

const d = (s: string): Date => new Date(`${s}T12:00:00`);

describe("C5 the calendar drives the house", () => {
  test("nothing happens before the season", async () => {
    const { store, engine, hass } = setup();
    const r = await tick(store, engine, d("2026-11-15"));
    expect(r.activated).toEqual([]);
    expect(hass.calls.length).toBe(0);
  });

  test("the first in-season tick activates, later ticks do not repeat it", async () => {
    const { store, engine, hass } = setup();
    expect((await tick(store, engine, d("2026-12-01"))).activated).toEqual(["christmas"]);
    const calls = hass.calls.length;
    expect((await tick(store, engine, d("2026-12-02"))).activated).toEqual([]);
    expect(hass.calls.length).toBe(calls);
  });

  test("the first tick after the season reverts", async () => {
    const { store, engine, hass } = setup();
    await tick(store, engine, d("2026-12-10"));
    const r = await tick(store, engine, d("2026-12-27"));
    expect(r.reverted).toEqual(["christmas"]);
    expect(hass.states["light.tree"]?.attributes.brightness).toBe(200);
  });

  test("a restart in mid-season neither re-activates nor loses the way back", async () => {
    const { dir, store, engine, hass } = setup();
    await tick(store, engine, d("2026-12-05"));
    const store2 = new Store(dir);
    const engine2 = new Engine(hass, store2);
    const before = hass.calls.length;
    expect((await tick(store2, engine2, d("2026-12-06"))).activated).toEqual([]);
    expect(hass.calls.length).toBe(before);
    expect((await tick(store2, engine2, d("2027-01-03"))).reverted).toEqual(["christmas"]);
    expect(hass.states["light.tree"]?.attributes.brightness).toBe(200);
  });

  test("HA down for weeks: the revert still happens when the app next ticks", async () => {
    const { store, engine } = setup();
    await tick(store, engine, d("2026-12-20"));
    expect((await tick(store, engine, d("2027-02-20"))).reverted).toEqual(["christmas"]);
  });

  test("a failed revert is retried on the next tick", async () => {
    const { store, engine, hass } = setup();
    await tick(store, engine, d("2026-12-20"));
    hass.failEntities.add("light.tree");
    expect((await tick(store, engine, d("2027-01-05"))).reverted).toEqual([]);
    hass.failEntities.clear();
    expect((await tick(store, engine, d("2027-01-05"))).reverted).toEqual(["christmas"]);
  });

  test("disabling an active holiday reverts it", async () => {
    const { store, engine } = setup();
    await tick(store, engine, d("2026-12-10"));
    store.saveConfig({ holidays: [xmas({ enabled: false })] });
    expect((await tick(store, engine, d("2026-12-11"))).reverted).toEqual(["christmas"]);
  });

  test("the same season activates again next year", async () => {
    const { store, engine } = setup();
    await tick(store, engine, d("2026-12-10"));
    await tick(store, engine, d("2027-01-02"));
    expect((await tick(store, engine, d("2027-12-02"))).activated).toEqual(["christmas"]);
  });

  test("overlapping windows revert in reverse order", async () => {
    const a = xmas({ id: "aa", name: "A", window: { type: "fixed", start: "01-01", end: "01-10" }, devices: [{ entity: "light.tree", behavior: "on", brightness: 10 }] });
    const b = xmas({ id: "bb", name: "B", window: { type: "fixed", start: "01-01", end: "01-10" }, devices: [{ entity: "light.tree", behavior: "on", brightness: 90 }] });
    const { store, engine, hass } = setup([a, b]);
    await tick(store, engine, d("2027-01-02"));
    const order: string[] = [];
    const orig = hass.callService.bind(hass);
    hass.callService = async (dom, svc, data, target) => {
      order.push(`${dom}.${svc}`);
      return orig(dom, svc, data, target);
    };
    const r = await tick(store, engine, d("2027-01-11"));
    expect(r.reverted).toEqual(["bb", "aa"]);
  });
});

describe("helpers", () => {
  test("seasonKey is the start date of the running season", () => {
    expect(seasonKey(defaultHoliday("christmas").window, d("2026-12-20"))).toBe("2026-12-01");
    expect(seasonKey(defaultHoliday("christmas").window, d("2026-11-20"))).toBeNull();
  });

  test("wallClock reads the time zone's clock", () => {
    const utc = new Date("2026-12-01T03:00:00Z"); // still Nov 30 in the US Central zone (UTC-6)
    expect(wallClock("America/Chicago", utc).getDate()).toBe(30);
  });
});

describe("a holiday started by hand is not undone by the calendar", () => {
  test("Try it now out of season stays on across ticks until reverted by hand", async () => {
    const { store, engine, hass } = setup();
    await engine.activate("christmas", { music: false, manual: true });
    const calls = hass.calls.length;
    expect((await tick(store, engine, d("2026-11-15"))).reverted).toEqual([]);
    expect((await tick(store, engine, d("2026-11-16"))).reverted).toEqual([]);
    expect(hass.calls.length).toBe(calls);
    await engine.revert("christmas");
    expect(store.state.holidays.christmas?.active).toBe(false);
    expect(hass.states["light.tree"]?.attributes.brightness).toBe(200);
  });

  test("when the season arrives it joins the calendar and reverts after it", async () => {
    const { store, engine } = setup();
    await engine.activate("christmas", { music: false, manual: true });
    await tick(store, engine, d("2026-12-05"));
    expect(store.state.holidays.christmas?.manual).toBe(false);
    expect((await tick(store, engine, d("2026-12-27"))).reverted).toEqual(["christmas"]);
  });
});
