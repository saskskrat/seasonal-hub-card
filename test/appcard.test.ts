import { describe, expect, test } from "bun:test";
import { COMMAND_EVENT, HUB_SENSOR, normalizeAppConfig, readHolidays, SeasonalHubAppCard } from "../src/appcard";
import type { Hass } from "../src/types";
import "../src/main";

const hol = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: id[0]?.toUpperCase() + id.slice(1), emoji: "🎄", enabled: true, in_season: true, active: false, window: "Dec 1 – Dec 26", has_music: true, last: null, ...over,
});

class FakeHass implements Hass {
  states: Hass["states"] = {};
  calls: Array<Record<string, unknown>> = [];
  serviceCalls: string[] = [];
  fail = false;
  constructor(holidays: unknown[]) {
    this.states[HUB_SENSOR] = { state: "1", attributes: { holidays } };
  }
  async callService(d: string, s: string): Promise<unknown> {
    this.serviceCalls.push(`${d}.${s}`);
    return {};
  }
  async callWS<T = unknown>(msg: Record<string, unknown>): Promise<T> {
    this.calls.push(msg);
    if (this.fail) throw new Error("not allowed");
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
const btn = (el: SeasonalHubAppCard, label: string): HTMLButtonElement => {
  // The buttons live in the card's help panel: open it the way a person would, with the info button.
  if (![...root(el).querySelectorAll("button")].some((x) => x.textContent === label)) (root(el).querySelector("button.info") as HTMLButtonElement | null)?.click();
  const b = [...root(el).querySelectorAll("button")].find((x) => x.textContent === label);
  if (!b) throw new Error(`no ${label} button`);
  return b;
};

describe("C9 app mode: commands only, never device services", () => {
  test("Activate, Revert and music send one event each and call no service", async () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({}, hass);
    btn(el, "Activate").click();
    btn(el, "Revert").click();
    btn(el, "♪").click();
    await new Promise((r) => setTimeout(r, 0));
    expect(hass.serviceCalls).toEqual([]);
    expect(hass.calls).toEqual([
      { type: "fire_event", event_type: COMMAND_EVENT, event_data: { holiday: "christmas", action: "activate" } },
      { type: "fire_event", event_type: COMMAND_EVENT, event_data: { holiday: "christmas", action: "revert" } },
      { type: "fire_event", event_type: COMMAND_EVENT, event_data: { holiday: "christmas", action: "music" } },
    ]);
    el.remove();
  });

  test("a refused command explains that only admins can run holidays", async () => {
    const hass = new FakeHass([hol("christmas")]);
    hass.fail = true;
    const el = mount({}, hass);
    btn(el, "Activate").click();
    await new Promise((r) => setTimeout(r, 0));
    expect(root(el).querySelector(".msg")?.textContent).toContain("admins");
    el.remove();
  });

  test("the card config cannot name a device or a service", () => {
    const c = normalizeAppConfig({ type: "x", holiday: "christmas", entity: "light.x", service: "light.turn_on", devices: [1] });
    expect(Object.keys(c).sort()).toEqual(["ambience", "color_mode", "current", "holiday", "show", "title", "tooltips"]);
  });

  test("an easter egg never needs the app", () => {
    const hass = new FakeHass([hol("christmas")]);
    const el = mount({}, hass);
    btn(el, "✨").click();
    expect(hass.calls).toEqual([]);
    el.remove();
  });

  test("disabled holidays are not listed, and malformed rows are skipped", () => {
    const hass = new FakeHass([hol("christmas"), hol("easter", { enabled: false }), { id: "../x", name: "bad" }, "junk", null]);
    expect(readHolidays(hass).map((x) => x.id)).toEqual(["christmas", "easter"]);
    const el = mount({}, hass);
    expect(root(el).textContent).toContain("Christmas");
    expect(root(el).textContent).not.toContain("Easter");
    el.remove();
  });
});

describe("C10 per-holiday card follows the season by itself", () => {
  test("hidden off season, shown when the season starts, hidden again after", () => {
    const hass = new FakeHass([hol("christmas", { in_season: false })]);
    const el = mount({ holiday: "christmas" }, hass);
    expect(el.style.display).toBe("none");
    expect(root(el).querySelector("button")).toBeNull();
    hass.publish([hol("christmas", { in_season: true })]);
    el.hass = hass;
    expect(el.style.display).toBe("");
    expect(btn(el, "Activate")).toBeTruthy();
    hass.publish([hol("christmas", { in_season: false })]);
    el.hass = hass;
    expect(el.style.display).toBe("none");
    el.remove();
  });

  test("show: always keeps it visible off season", () => {
    const hass = new FakeHass([hol("christmas", { in_season: false })]);
    const el = mount({ holiday: "christmas", show: "always" }, hass);
    expect(el.style.display).toBe("");
    expect(btn(el, "Activate")).toBeTruthy();
    el.remove();
  });

  test("it tells HA's layout when it hides and shows", () => {
    const hass = new FakeHass([hol("christmas", { in_season: false })]);
    const seen: boolean[] = [];
    const el = document.createElement("seasonal-hub-app-card") as SeasonalHubAppCard;
    el.addEventListener("card-visibility-changed", (e) => seen.push((e as CustomEvent<{ value: boolean }>).detail.value));
    document.body.append(el);
    el.setConfig({ type: "x", holiday: "christmas" });
    el.hass = hass;
    hass.publish([hol("christmas", { in_season: true })]);
    el.hass = hass;
    expect(seen).toContain(false);
    expect(seen[seen.length - 1]).toBe(true);
    el.remove();
  });

  test("with no app installed it explains what to do instead of showing a blank", () => {
    const el = mount({}, new FakeHass([]));
    delete (el.hass as FakeHass).states[HUB_SENSOR];
    el.hass = el.hass as FakeHass;
    expect(root(el).textContent).toContain("app not found");
    el.remove();
  });
});

describe("safety", () => {
  test("names from the app reach the page as text, never as markup", () => {
    const hass = new FakeHass([hol("christmas", { name: "<img src=x onerror=alert(1)>" })]);
    const el = mount({}, hass);
    expect(root(el).querySelector("img")).toBeNull();
    el.remove();
  });
});
