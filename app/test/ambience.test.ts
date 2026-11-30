import { describe, expect, test } from "bun:test";
import { activeAmbience, normalizeAmbience } from "../src/ambience";
import { publish } from "../src/publish";
import { Store } from "../src/store";
import { tmpDir, xmas } from "./helpers";
import { defaultHoliday } from "../../src/config";

const hols = () => [xmas(), defaultHoliday("thanksgiving")];
const on = { snow: true, leaves: true };

describe("B1 what is falling, and when", () => {
  test("snow during the Christmas window, leaves in the autumn months, nothing otherwise", () => {
    expect(activeAmbience(on, hols(), new Date("2026-12-10T12:00:00"))).toEqual(["snow"]);
    expect(activeAmbience(on, hols(), new Date("2026-10-15T12:00:00"))).toEqual(["leaves"]);
    expect(activeAmbience(on, hols(), new Date("2026-09-02T12:00:00"))).toEqual(["leaves"]);
    expect(activeAmbience(on, hols(), new Date("2026-11-30T12:00:00"))).toEqual(["leaves"]);
    expect(activeAmbience(on, hols(), new Date("2026-07-01T12:00:00"))).toEqual([]);
    expect(activeAmbience(on, hols(), new Date("2027-02-01T12:00:00"))).toEqual([]);
  });

  test("each can be switched off, and a disabled Christmas brings no snow", () => {
    expect(activeAmbience({ snow: false, leaves: true }, hols(), new Date("2026-12-10T12:00:00"))).toEqual([]);
    expect(activeAmbience({ snow: true, leaves: false }, hols(), new Date("2026-10-15T12:00:00"))).toEqual([]);
    const off = [xmas({ enabled: false })];
    expect(activeAmbience(on, off, new Date("2026-12-10T12:00:00"))).toEqual([]);
  });

  test("garbage settings fall back to on", () => {
    expect(normalizeAmbience(undefined)).toEqual(on);
    expect(normalizeAmbience({ snow: false })).toEqual({ snow: false, leaves: true });
    expect(normalizeAmbience([1, 2])).toEqual(on);
  });
});

describe("B2 the setting is saved and published", () => {
  test("it survives a restart", () => {
    const dir = tmpDir();
    const a = new Store(dir);
    a.saveConfig({ holidays: [xmas()], ambience: { snow: false, leaves: true } });
    expect(new Store(dir).ambience).toEqual({ snow: false, leaves: true });
  });

  test("the sensor carries the active ambience", async () => {
    const store = new Store(tmpDir());
    store.saveConfig({ holidays: [xmas()] });
    const seen: Array<{ id: string; attrs: Record<string, unknown> }> = [];
    const setter = { setState: async (id: string, _s: string, attrs: Record<string, unknown>) => { seen.push({ id, attrs }); } };
    await publish(setter, store, new Date("2026-12-10T12:00:00"));
    expect(seen[0]?.attrs.ambience).toEqual(["snow"]);
  });
});
