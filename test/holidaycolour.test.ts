import { describe, expect, test } from "bun:test";
import { HUB_SENSOR, readHolidays, SeasonalHubAppCard } from "../src/appcard";
import { defaultHoliday, normalizeConfig } from "../src/config";
import { BUILTIN_HOLIDAYS, COLOR_RE, defaultColor } from "../src/holidays";
import { contrastRatio } from "../src/contrast";
import type { Hass } from "../src/types";
import "../src/main";

const hol = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: id[0]?.toUpperCase() + id.slice(1), emoji: "🎄", enabled: true, in_season: true, active: false, window: "Dec 1 – Dec 26", has_music: true, last: null, ...over,
});

class FakeHass implements Hass {
  states: Hass["states"] = {};
  constructor(holidays: unknown[]) {
    this.states[HUB_SENSOR] = { state: "1", attributes: { holidays } };
  }
  async callService(): Promise<unknown> {
    return {};
  }
  async callWS<T = unknown>(): Promise<T> {
    return {} as T;
  }
}

const mount = (cfg: Record<string, unknown>, hass: FakeHass): SeasonalHubAppCard => {
  const el = document.createElement("seasonal-hub-app-card") as SeasonalHubAppCard;
  document.body.append(el);
  el.setConfig({ type: "custom:seasonal-hub-app-card", current: true, ...cfg });
  el.hass = hass;
  return el;
};
const items = (el: SeasonalHubAppCard): HTMLElement[] => [...(el.shadowRoot as ShadowRoot).querySelectorAll(".item")] as HTMLElement[];
const hx = (style: string, k: string): string => new RegExp("--" + k + ":(#[0-9a-f]{6})").exec(style)?.[1] ?? "";

const holiday = (id: string, color?: unknown) => ({ id, name: id, ...(color === undefined ? {} : { color }), window: { type: "fixed", start: "06-01", end: "06-02" } });

describe("H1 every holiday has a default colour", () => {
  test("each built-in holiday has its own valid colour", () => {
    expect(BUILTIN_HOLIDAYS).toHaveLength(7);
    for (const b of BUILTIN_HOLIDAYS) {
      expect(COLOR_RE.test(b.color)).toBe(true);
      expect(defaultColor(b.id)).toBe(b.color);
      expect(defaultHoliday(b.id).color).toBe(b.color);
    }
  });

  test("a holiday of your own gets a palette colour, the same one every time, and others usually differ", () => {
    const ids = ["diwali", "birthday", "anniversary", "pi_day", "hanukkah", "new_year", "labour_day", "boxing_day"];
    for (const id of ids) {
      expect(COLOR_RE.test(defaultColor(id))).toBe(true);
      expect(defaultColor(id)).toBe(defaultColor(id));
    }
    expect(new Set(ids.map(defaultColor)).size).toBeGreaterThan(3);
  });

  test("saved settings with no colour (every install before this version) get the defaults", () => {
    const n = normalizeConfig({ holidays: [holiday("christmas"), holiday("diwali")] });
    const byId = Object.fromEntries(n.config.holidays.map((h) => [h.id, h.color]));
    expect(byId.christmas).toBe("#e53935");
    expect(byId.diwali).toBe(defaultColor("diwali"));
  });

  test("a valid colour is kept, in lower case", () => {
    const n = normalizeConfig({ holidays: [holiday("christmas", "#00FF7F")] });
    expect(n.config.holidays.find((h) => h.id === "christmas")?.color).toBe("#00ff7f");
  });

  test("anything that is not six hex digits is replaced by the default", () => {
    for (const bad of ["red", "#12345", "#1234567", "#ggg000", "url(javascript:alert(1))", "#fff", "rgb(1,2,3)", "", 123, null, {}, ["#ffffff"], "#ffffff;background:url(x)"]) {
      const n = normalizeConfig({ holidays: [holiday("christmas", bad)] });
      expect([String(bad), n.config.holidays.find((h) => h.id === "christmas")?.color]).toEqual([String(bad), "#e53935"]);
    }
  });

  test("normalising twice changes nothing", () => {
    const once = normalizeConfig({ holidays: [holiday("christmas", "#ABCDEF"), holiday("diwali")] });
    const twice = normalizeConfig(once.config);
    expect(twice.config.holidays.map((h) => h.color)).toEqual(once.config.holidays.map((h) => h.color));
  });
});

describe("H2 the card uses the published colour", () => {
  test("a published colour reaches the tile, and a custom holiday is tinted readably", () => {
    const el = mount({ color_mode: "holiday" }, new FakeHass([hol("diwali", { color: "#3949AB" })]));
    const style = items(el)[0]?.getAttribute("style") ?? "";
    expect(style).toContain("--accent:#3949ab");
    expect(contrastRatio(hx(style, "bg"), hx(style, "fg"))).toBeGreaterThanOrEqual(7);
    el.remove();
  });

  test("a changed colour on a built-in holiday wins over the built-in one", () => {
    const el = mount({}, new FakeHass([hol("christmas", { color: "#00ff7f" })]));
    expect(items(el)[0]?.getAttribute("style")).toContain("--accent:#00ff7f");
    el.remove();
  });

  test("an app that publishes no colour still works: built-in holidays use their own, others none", () => {
    const rows = readHolidays(new FakeHass([hol("christmas"), hol("diwali")]));
    expect(rows.map((r) => r.color)).toEqual(["#e53935", null]);
  });

  test("a bad published colour is ignored, never put into the page", () => {
    for (const bad of ["red", "url(x)", "#12", "#ffffff;x", 5]) {
      const el = mount({ color_mode: "holiday" }, new FakeHass([hol("christmas", { color: bad })]));
      const style = items(el)[0]?.getAttribute("style") ?? "";
      expect(style).toContain("--accent:#e53935");
      expect(style).not.toContain("url(");
      el.remove();
    }
  });

  test("with the system colour mode nothing is tinted whatever the colour", () => {
    const el = mount({}, new FakeHass([hol("diwali", { color: "#3949ab" })]));
    expect(items(el)[0]?.classList.contains("tinted")).toBe(false);
    el.remove();
  });
});
