import { describe, expect, test } from "bun:test";
import { COMMAND_EVENT, GESTURE, HUB_SENSOR, normalizeAppConfig, SeasonalHubAppCard } from "../src/appcard";
import type { Hass } from "../src/types";
import "../src/main";

GESTURE.holdMs = 30;
GESTURE.doubleMs = 40;

const hol = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: id[0]?.toUpperCase() + id.slice(1), emoji: "🎄", enabled: true, in_season: true, active: false, window: "Dec 1 – Dec 26", has_music: true, last: null, ...over,
});

class FakeHass implements Hass {
  states: Hass["states"] = {};
  calls: Array<Record<string, unknown>> = [];
  constructor(holidays: unknown[]) {
    this.publish(holidays);
  }
  async callService(): Promise<unknown> {
    return {};
  }
  async callWS<T = unknown>(msg: Record<string, unknown>): Promise<T> {
    this.calls.push(msg);
    return {} as T;
  }
  publish(holidays: unknown[]): void {
    this.states[HUB_SENSOR] = { state: "1", attributes: { holidays } };
  }
}

function mount(cfg: Record<string, unknown>, hass: FakeHass): SeasonalHubAppCard {
  const el = document.createElement("seasonal-hub-app-card") as SeasonalHubAppCard;
  document.body.append(el);
  el.setConfig({ type: "custom:seasonal-hub-app-card", ...cfg });
  el.hass = hass;
  return el;
}

const root = (el: SeasonalHubAppCard): ShadowRoot => el.shadowRoot as ShadowRoot;
const main = (el: SeasonalHubAppCard, i = 0): HTMLElement => root(el).querySelectorAll<HTMLElement>("button.main")[i] as HTMLElement;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fire = (el: HTMLElement, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }));
const sent = (hass: FakeHass) => hass.calls.map((c) => (c.event_data as { action: string }).action);

describe("D1 the dynamic card shows only what is in season", () => {
  test("hidden when nothing is in season, shown when a season starts, hidden when it ends", () => {
    const hass = new FakeHass([hol("christmas", { in_season: false }), hol("easter", { in_season: false })]);
    const el = mount({ current: true }, hass);
    expect(el.style.display).toBe("none");
    expect(main(el)).toBeUndefined();
    hass.publish([hol("christmas"), hol("easter", { in_season: false })]);
    el.hass = hass;
    expect(el.style.display).toBe("");
    expect(root(el).textContent).toContain("Christmas");
    expect(root(el).textContent).not.toContain("Easter");
    hass.publish([hol("christmas", { in_season: false })]);
    el.hass = hass;
    expect(el.style.display).toBe("none");
    el.remove();
  });

  test("two holidays in season show two rows; a disabled one never shows", () => {
    const hass = new FakeHass([hol("halloween"), hol("thanksgiving"), hol("easter", { enabled: false })]);
    const el = mount({ current: true }, hass);
    expect(root(el).querySelectorAll("button.main").length).toBe(2);
    el.remove();
  });

  test("it ignores show:always and a fixed holiday: the season decides", () => {
    const hass = new FakeHass([hol("christmas", { in_season: false })]);
    const el = mount({ current: true, show: "always", holiday: "christmas" }, hass);
    expect(el.style.display).toBe("none");
    el.remove();
  });

  test("if the app is missing it says so instead of vanishing", () => {
    const hass = new FakeHass([]);
    delete hass.states[HUB_SENSOR];
    const el = mount({ current: true }, hass);
    expect(root(el).textContent).toContain("not found");
    el.remove();
  });
});

describe("D2 tap, hold and double tap (the original card's gestures)", () => {
  test("tap lights up the house", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    fire(main(el), "pointerdown");
    fire(main(el), "pointerup");
    await wait(100);
    expect(sent(hass)).toEqual(["activate"]);
    el.remove();
  });

  test("hold lights up the house and plays the music, in that order", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    fire(main(el), "pointerdown");
    await wait(80);
    fire(main(el), "pointerup");
    await wait(60);
    expect(sent(hass)).toEqual(["activate", "music"]);
    el.remove();
  });

  test("hold with no music set up only lights up", async () => {
    const hass = new FakeHass([hol("christmas", { has_music: false })]);
    const el = mount({ current: true }, hass);
    fire(main(el), "pointerdown");
    await wait(80);
    fire(main(el), "pointerup");
    await wait(60);
    expect(sent(hass)).toEqual(["activate"]);
    el.remove();
  });

  test("double tap puts things back and does not also fire the tap", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    for (let i = 0; i < 2; i++) {
      fire(main(el), "pointerdown");
      fire(main(el), "pointerup");
    }
    await wait(120);
    expect(sent(hass)).toEqual(["revert"]);
    el.remove();
  });

  test("each gesture can be reassigned, and none turns it off", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true, tap_action: { action: "egg" }, hold_action: { action: "none" }, double_tap_action: { action: "none" } }, hass);
    fire(main(el), "pointerdown");
    await wait(80);
    fire(main(el), "pointerup");
    await wait(60);
    expect(hass.calls).toEqual([]);
    fire(main(el), "pointerdown");
    fire(main(el), "pointerup");
    await wait(20);
    expect(hass.calls).toEqual([]);
    expect(root(el).querySelector(".msg")?.textContent).toContain("easter egg");
    el.remove();
  });

  test("with the double tap switched off a tap is not delayed", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true, double_tap_action: { action: "none" } }, hass);
    fire(main(el), "pointerdown");
    fire(main(el), "pointerup");
    await wait(15);
    expect(sent(hass)).toEqual(["activate"]);
    el.remove();
  });

  test("a keyboard or screen reader click counts as a tap, a mouse click does not run twice", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    main(el).click();
    expect(sent(hass)).toEqual(["activate"]);
    main(el).dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    expect(sent(hass)).toEqual(["activate"]);
    el.remove();
  });

  test("on a touch screen pointerleave follows pointerup and must not swallow the tap", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    fire(main(el), "pointerdown");
    fire(main(el), "pointerup");
    fire(main(el), "pointerleave");
    await wait(100);
    expect(sent(hass)).toEqual(["activate"]);
    el.remove();
  });

  test("a double tap on a touch screen still puts things back", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    for (let i = 0; i < 2; i++) {
      fire(main(el), "pointerdown");
      fire(main(el), "pointerup");
      fire(main(el), "pointerleave");
    }
    await wait(120);
    expect(sent(hass)).toEqual(["revert"]);
    el.remove();
  });

  test("a press that slides away is cancelled", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    fire(main(el), "pointerdown");
    fire(main(el), "pointerleave");
    await wait(80);
    expect(hass.calls).toEqual([]);
    el.remove();
  });
});

describe("D3 the look of the original Mushroom tile, the info icon and tooltips", () => {
  test("a tile with the holiday icon, the title and what a tap does", () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    const r = root(el);
    expect(r.querySelector(".shape")?.textContent).toBe("🎄");
    expect(r.querySelector(".name .t")?.textContent).toBe("🎄 Christmas is coming!");
    expect(r.querySelector(".name .s")?.textContent).toBe("Tap to light up the house");
    expect((r.querySelector(".item") as HTMLElement).getAttribute("style")).toContain("--accent:#e53935");
    el.remove();
  });

  test("when it is on, it says so", () => {
    const hass = new FakeHass([hol("christmas", { active: true })]);
    const el = mount({ current: true }, hass);
    expect(root(el).querySelector(".name .t")?.textContent).toBe("🎄 Christmas is on");
    el.remove();
  });

  test("the buttons stay out of sight until the info icon is pressed, and it explains the gestures", () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    expect(root(el).querySelector("button.a")).toBeNull();
    const info = root(el).querySelector("button.info") as HTMLButtonElement;
    expect(info.getAttribute("aria-expanded")).toBe("false");
    info.click();
    const help = root(el).querySelector(".help") as HTMLElement;
    expect(help.textContent).toContain("Tap: light up the house.");
    expect(help.textContent).toContain("Press and hold: light up the house and play the music.");
    expect(help.textContent).toContain("Double-tap: put things back.");
    expect(root(el).querySelectorAll(".help button.a").length).toBe(4);
    expect((root(el).querySelector("button.info") as HTMLButtonElement).getAttribute("aria-expanded")).toBe("true");
    (root(el).querySelector("button.info") as HTMLButtonElement).click();
    expect(root(el).querySelector(".help")).toBeNull();
    el.remove();
  });

  test("the tooltip says what each gesture does and is tied to the control", () => {
    const hass = new FakeHass([hol("christmas", { last: { at: "x", action: "activate", ok: true, summary: "7 lights on" } })]);
    const el = mount({ current: true }, hass);
    const tip = root(el).querySelector("[role=tooltip]") as HTMLElement;
    expect(tip.textContent).toContain("Tap: light up the house");
    expect(tip.textContent).toContain("Press and hold: light up the house and play the music");
    expect(tip.textContent).toContain("Double-tap: put things back");
    expect(tip.textContent).toContain("Last: 7 lights on");
    expect(main(el).getAttribute("aria-describedby")).toBe(tip.id);
    el.remove();
  });

  test("the tooltip and help follow the configuration", () => {
    const hass = new FakeHass([hol("christmas", { active: true })]);
    const el = mount({ current: true, hold_action: { action: "toggle" }, double_tap_action: { action: "none" } }, hass);
    const tip = root(el).querySelector("[role=tooltip]") as HTMLElement;
    expect(tip.textContent).toContain("Press and hold: put things back");
    expect(tip.textContent).not.toContain("Double-tap");
    el.remove();
  });

  test("touch screens never show the hover tooltip", () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    expect(root(el).querySelector("style")?.textContent).toContain("@media (hover:none){.tip{display:none!important}}");
    el.remove();
  });

  test("tooltips: false removes them", () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true, tooltips: false }, hass);
    expect(root(el).querySelector("[role=tooltip]")).toBeNull();
    el.remove();
  });

  test("the older per-holiday card gets the same tile, gestures and tooltip", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ holiday: "christmas" }, hass);
    expect(root(el).querySelector("[role=tooltip]")).not.toBeNull();
    expect(root(el).querySelector(".tile")).not.toBeNull();
    fire(main(el), "pointerdown");
    await wait(80);
    fire(main(el), "pointerup");
    await wait(60);
    expect(hass.calls[0]?.event_type).toBe(COMMAND_EVENT);
    el.remove();
  });

  test("bad action config is refused with a clear message", () => {
    expect(() => normalizeAppConfig({ tap_action: { action: "call-service" } })).toThrow("tap_action.action");
    expect(() => normalizeAppConfig({ hold_action: "toggle" })).toThrow("hold_action.action");
    expect(() => normalizeAppConfig({ tap_action: { action: "navigate" } })).toThrow("navigation_path");
    expect(() => normalizeAppConfig({ tap_action: { action: "navigate", navigation_path: "//evil.example" } })).toThrow("navigation_path");
    expect(() => normalizeAppConfig({ tap_action: { action: "navigate", navigation_path: "https://evil.example" } })).toThrow("navigation_path");
    expect(normalizeAppConfig({ tap_action: { action: "navigate", navigation_path: "/lovelace/0" } }).tap_action).toEqual({ action: "navigate", navigation_path: "/lovelace/0" });
    expect(normalizeAppConfig({ hold_action: { action: "activate-music" } }).hold_action).toEqual({ action: "activate-music" });
  });

  test("no action can name a device or a service", () => {
    const c = normalizeAppConfig({ tap_action: { action: "toggle", service: "light.turn_on", target: { entity_id: "light.x" } } });
    expect(c.tap_action).toEqual({ action: "toggle" });
  });
});

describe("D4 the tooltip stays out of the way of the open help panel", () => {
  test("an open help panel marks its row so the tooltip is hidden there", () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({ current: true }, hass);
    const item = (): HTMLElement => root(el).querySelector(".item") as HTMLElement;
    expect(item().classList.contains("open")).toBe(false);
    (root(el).querySelector("button.info") as HTMLButtonElement).click();
    expect(item().classList.contains("open")).toBe(true);
    expect(root(el).querySelector("style")?.textContent).toContain(".item.open button.main .tip{display:none}");
    (root(el).querySelector("button.info") as HTMLButtonElement).click();
    expect(item().classList.contains("open")).toBe(false);
    el.remove();
  });
});
