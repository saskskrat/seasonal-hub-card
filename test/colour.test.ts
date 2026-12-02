import { describe, expect, test } from "bun:test";
import { HUB_SENSOR, normalizeAppConfig, SeasonalHubAppCard } from "../src/appcard";
import { contrastRatio, luminance, readableOn, TARGET_CONTRAST } from "../src/contrast";
import type { Hass } from "../src/types";
import "../src/main";

const BUILT_IN = { christmas: "#e53935", halloween: "#fb8c00", valentines: "#ec407a", stpatricks: "#43a047", easter: "#ab47bc", canadaday: "#e53935", thanksgiving: "#a1662f" };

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

function mount(cfg: Record<string, unknown>, hass: FakeHass): SeasonalHubAppCard {
  const el = document.createElement("seasonal-hub-app-card") as SeasonalHubAppCard;
  document.body.append(el);
  el.setConfig({ type: "custom:seasonal-hub-app-card", current: true, ...cfg });
  el.hass = hass;
  return el;
}
const root = (el: SeasonalHubAppCard): ShadowRoot => el.shadowRoot as ShadowRoot;
const item = (el: SeasonalHubAppCard): HTMLElement => root(el).querySelector(".item") as HTMLElement;

describe("K1 contrast maths", () => {
  test("known ratios: black on white is 21, a colour on itself is 1", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrastRatio("#336699", "#336699")).toBeCloseTo(1, 5);
    expect(luminance("#ffffff")).toBeCloseTo(1, 5);
    expect(luminance("#000000")).toBe(0);
  });

  test("every built-in holiday colour ends up with text at the 7:1 target or better", () => {
    for (const [id, c] of Object.entries(BUILT_IN)) {
      const r = readableOn(c);
      expect([id, contrastRatio(r.bg, r.fg) >= TARGET_CONTRAST]).toEqual([id, true]);
      expect(["#ffffff", "#111111"]).toContain(r.fg);
    }
  });

  test("any colour at all reaches the target: a sweep of the colour space", () => {
    const steps = [0, 51, 102, 153, 204, 255];
    for (const r of steps) for (const g of steps) for (const b of steps) {
      const hex = "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
      const out = readableOn(hex);
      expect([hex, contrastRatio(out.bg, out.fg) >= TARGET_CONTRAST]).toEqual([hex, true]);
    }
  });

  test("a colour that already reads well is left alone", () => {
    expect(readableOn("#fb8c00")).toEqual({ bg: "#fb8c00", fg: "#111111" });
    expect(readableOn("#1b3a8c").bg).toBe("#1b3a8c");
  });

  test("a colour that is too close gets nudged, not replaced: it stays the same hue family", () => {
    const r = readableOn("#e53935");
    expect(r.bg).not.toBe("#e53935");
    const [rr, gg, bb] = [1, 3, 5].map((i) => parseInt(r.bg.slice(i, i + 2), 16));
    expect((rr as number) > (gg as number) && (rr as number) > (bb as number)).toBe(true);
  });

  test("garbage in gives a safe grey, not an error", () => {
    const r = readableOn("not a colour");
    expect(contrastRatio(r.bg, r.fg)).toBeGreaterThanOrEqual(TARGET_CONTRAST);
  });
});

describe("K2 the card follows color_mode", () => {
  test("the default is the system colour: nothing is tinted", () => {
    const el = mount({}, new FakeHass([hol("christmas")]));
    expect(item(el).classList.contains("tinted")).toBe(false);
    expect(item(el).getAttribute("style")).not.toContain("--bg");
    el.remove();
  });

  test("holiday mode tints the tile with a readable background and text colour", () => {
    const el = mount({ color_mode: "holiday" }, new FakeHass([hol("christmas")]));
    expect(item(el).classList.contains("tinted")).toBe(true);
    const style = item(el).getAttribute("style") ?? "";
    const bg = /--bg:(#[0-9a-f]{6})/.exec(style)?.[1] as string;
    const fg = /--fg:(#[0-9a-f]{6})/.exec(style)?.[1] as string;
    expect(contrastRatio(bg, fg)).toBeGreaterThanOrEqual(TARGET_CONTRAST);
    el.remove();
  });

  test("every built-in holiday is readable when tinted", () => {
    const el = mount({ color_mode: "holiday" }, new FakeHass(Object.keys(BUILT_IN).map((id) => hol(id))));
    const items = [...root(el).querySelectorAll(".item")] as HTMLElement[];
    expect(items).toHaveLength(Object.keys(BUILT_IN).length);
    for (const it of items) {
      const style = it.getAttribute("style") ?? "";
      const bg = /--bg:(#[0-9a-f]{6})/.exec(style)?.[1] as string;
      const fg = /--fg:(#[0-9a-f]{6})/.exec(style)?.[1] as string;
      expect(contrastRatio(bg, fg)).toBeGreaterThanOrEqual(TARGET_CONTRAST);
    }
    el.remove();
  });

  test("a holiday with no colour of its own keeps the system colour even in holiday mode", () => {
    const el = mount({ color_mode: "holiday" }, new FakeHass([hol("diwali")]));
    expect(item(el).classList.contains("tinted")).toBe(false);
    el.remove();
  });

  test("the stylesheet puts the readable text colour on the title, the second line and the info button", () => {
    const el = mount({ color_mode: "holiday" }, new FakeHass([hol("christmas")]));
    const css = root(el).querySelector("style")?.textContent ?? "";
    expect(css).toContain(".item.tinted .t,.item.tinted .s,.item.tinted .info{color:var(--fg)}");
    expect(css).toContain(".item.tinted .tile{background:var(--bg);color:var(--fg)");
    expect(css).toContain(".item.tinted button.main:focus-visible");
    el.remove();
  });

  test("the open help panel and the password form are not tinted, so they keep the theme's contrast", () => {
    const el = mount({ color_mode: "holiday" }, new FakeHass([hol("christmas")]));
    (root(el).querySelector("button.info") as HTMLButtonElement).click();
    const css = root(el).querySelector("style")?.textContent ?? "";
    expect(css).not.toContain(".item.tinted .help");
    expect(css).not.toContain(".item.tinted .pw");
    el.remove();
  });

  test("only system and holiday are accepted", () => {
    expect(normalizeAppConfig({}).color_mode).toBe("system");
    expect(normalizeAppConfig({ color_mode: "system" }).color_mode).toBe("system");
    expect(normalizeAppConfig({ color_mode: "holiday" }).color_mode).toBe("holiday");
    expect(() => normalizeAppConfig({ color_mode: "red" })).toThrow("color_mode must be system or holiday");
    expect(() => normalizeAppConfig({ color_mode: "url(javascript:x)" })).toThrow();
  });

  test("the colour comes only from the built-in table, never from a name the app sends", () => {
    const el = mount({ color_mode: "holiday" }, new FakeHass([hol("christmas", { color: "url(x)", accent: "red" })]));
    const style = item(el).getAttribute("style") ?? "";
    expect(style).not.toContain("url(");
    expect(style).not.toContain("red;");
    el.remove();
  });
});
