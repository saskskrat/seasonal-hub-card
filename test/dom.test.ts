import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SeasonalHubCard } from "../src/card";
import { SeasonalHubCardEditor } from "../src/editor";
import { MAX_PARTICLES, OverlayEngine } from "../src/overlay";
import { makeHass } from "./helpers";

if (!customElements.get("seasonal-hub-card")) customElements.define("seasonal-hub-card", SeasonalHubCard);
if (!customElements.get("seasonal-hub-card-editor")) customElements.define("seasonal-hub-card-editor", SeasonalHubCardEditor);

const HOLIDAY_IDS = ["halloween", "christmas", "valentines", "stpatricks", "easter", "canadaday", "thanksgiving"];

function mq(reduce: boolean): void {
  (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: reduce });
}

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 40));
}

function key(target: Element, k: string, shift = false): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey: shift, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  mq(false);
  OverlayEngine.reset();
  document.body.replaceChildren();
});
afterEach(() => {
  OverlayEngine.reset();
  document.body.replaceChildren();
});

describe("overlay engine", () => {
  test("every holiday has an effect that spawns, and the canvas is click-through", () => {
    for (const id of [...HOLIDAY_IDS, "confetti"]) {
      OverlayEngine.reset();
      const e = OverlayEngine.get();
      e.acquire({});
      expect(e.play(id)).toBe("started");
      for (let t = 0; t < 6000; t += 100) e.step(100);
      expect(e.particles.length).toBeGreaterThan(0);
      expect(e.canvasElement?.style.pointerEvents).toBe("none");
      expect(e.canvasElement?.getAttribute("aria-hidden")).toBe("true");
    }
  });
  test("particle count is capped", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.play("christmas", { snowy: true });
    for (let i = 0; i < 400; i++) e.step(50);
    expect(e.particles.length).toBeLessThanOrEqual(MAX_PARTICLES);
  });
  test("snowy weather makes snow heavier; Santa crosses after 3s", () => {
    const count = (snowy: boolean): number => {
      OverlayEngine.reset();
      const e = OverlayEngine.get();
      e.acquire({});
      e.play("christmas", { snowy });
      for (let i = 0; i < 20; i++) e.step(100);
      return e.particles.filter((p) => p.kind === "flake").length;
    };
    expect(count(true)).toBeGreaterThan(count(false));
    const e = OverlayEngine.get();
    e.play("christmas");
    for (let i = 0; i < 20; i++) e.step(100);
    expect(e.particles.some((p) => p.kind === "santa")).toBe(false);
    for (let i = 0; i < 20; i++) e.step(100);
    expect(e.particles.some((p) => p.kind === "santa")).toBe(true);
  });
  test("effect ends on its own and leaves no particles", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.play("valentines");
    for (let i = 0; i < 1500; i++) e.step(100);
    expect(e.running).toBe(false);
    expect(e.particles).toHaveLength(0);
  });
  test("prefers-reduced-motion disables effects", () => {
    mq(true);
    const e = OverlayEngine.get();
    expect(e.play("halloween")).toBe("reduced-motion");
    expect(e.canvasElement).toBeNull();
  });
  test("singleton, and teardown when the last owner leaves", () => {
    const a = {};
    const b = {};
    const e = OverlayEngine.get();
    expect(OverlayEngine.get()).toBe(e);
    e.acquire(a);
    e.acquire(b);
    e.play("easter");
    expect(document.querySelectorAll("canvas[data-seasonal-hub-overlay]")).toHaveLength(1);
    e.release(a);
    expect(document.querySelectorAll("canvas[data-seasonal-hub-overlay]")).toHaveLength(1);
    e.release(b);
    expect(document.querySelectorAll("canvas[data-seasonal-hub-overlay]")).toHaveLength(0);
  });
  test("pauses while the tab is hidden and resumes without a time jump", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.play("halloween");
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event("visibilitychange"));
    // @ts-expect-error private access for the assertion
    expect(e.raf).toBe(0);
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    // @ts-expect-error private access for the assertion
    expect(e.raf).not.toBe(0);
    delete (document as unknown as Record<string, unknown>).hidden;
  });
});

function makeCard(config: Record<string, unknown> = {}, hass = makeHass()): { card: SeasonalHubCard; hass: ReturnType<typeof makeHass> } {
  const card = document.createElement("seasonal-hub-card") as SeasonalHubCard;
  card.now = () => new Date(2026, 9, 15);
  card.setConfig({ type: "custom:seasonal-hub-card", ...config });
  card.hass = hass;
  document.body.appendChild(card);
  return { card, hass };
}

const SAMPLE = {
  holidays: [
    {
      id: "halloween",
      devices: [{ entity: "light.living_room_lamp", behavior: "on", color: "#ff7a00" }, { entity: "switch.porch_lights", behavior: "off" }],
      speakers: [{ entity: "media_player.kitchen_speaker", volume: 30 }],
      playlist: { uri: "library://playlist/7" },
    },
    { id: "christmas" },
  ],
};

describe("card and access panel", () => {
  test("renders a launcher and opens an accessible modal", () => {
    const { card } = makeCard(SAMPLE);
    const launcher = card.launcherForTest as HTMLButtonElement;
    expect(launcher.textContent).toContain("Halloween season");
    launcher.focus();
    launcher.click();
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg.getAttribute("aria-modal")).toBe("true");
    expect(dlg.getAttribute("aria-labelledby")).toBeTruthy();
    expect(document.getElementById(dlg.getAttribute("aria-labelledby") as string)?.textContent).toBe("Seasons");
    const rows = [...dlg.querySelectorAll("[data-holiday]")];
    expect(rows.map((r) => r.getAttribute("data-holiday"))).toEqual(["halloween", "christmas"]);
    expect(rows[0]?.textContent).toContain("In season");
    expect(rows[0]?.textContent).toContain("Oct 1 – Oct 31");
    expect(rows[1]?.textContent).toContain("Off season");
    for (const label of ["Activate", "Revert", "Play music only"]) {
      expect([...(rows[0] as Element).querySelectorAll("button")].some((b) => b.textContent === label)).toBe(true);
    }
  });
  test("Escape closes and focus returns to the launcher", () => {
    const { card } = makeCard(SAMPLE);
    const launcher = card.launcherForTest as HTMLButtonElement;
    card.panelForTest.open(launcher);
    expect(card.panelForTest.isOpen).toBe(true);
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg.contains(document.activeElement)).toBe(true);
    key(document.activeElement as Element, "Escape");
    expect(card.panelForTest.isOpen).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  test("focus is trapped: Tab wraps last to first, Shift+Tab wraps first to last", () => {
    const { card } = makeCard(SAMPLE);
    card.panelForTest.open(null);
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    const items = [...dlg.querySelectorAll<HTMLElement>("button:not([disabled]),textarea,input,select")];
    const first = items[0] as HTMLElement;
    const last = items[items.length - 1] as HTMLElement;
    last.focus();
    key(last, "Tab");
    expect(document.activeElement).toBe(first);
    key(first, "Tab", true);
    expect(document.activeElement).toBe(last);
    document.body.focus();
    key(dlg, "Tab"); // focus escaped: pulled back in
    expect(dlg.contains(document.activeElement)).toBe(true);
  });
  test("info icon toggles the how-to text", () => {
    const { card } = makeCard(SAMPLE);
    card.panelForTest.open(null);
    const btn = document.querySelector('[aria-label="How to use"]') as HTMLButtonElement;
    const info = document.getElementById(btn.getAttribute("aria-controls") as string) as HTMLElement;
    expect(info.hasAttribute("hidden")).toBe(true);
    btn.click();
    expect(info.hasAttribute("hidden")).toBe(false);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(info.textContent).toContain("Double tap: revert");
  });
  test("Activate runs the plan and shows a per-device result, including failures", async () => {
    const hass = makeHass({ failOn: ["switch.porch_lights"] });
    const { card } = makeCard({ ...SAMPLE, confirm_threshold: 50 }, hass);
    card.panelForTest.open(null);
    const row = document.querySelector('[data-holiday="halloween"]') as HTMLElement;
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Activate")?.click();
    await flush();
    await flush();
    const text = row.querySelector(".shc-results")?.textContent ?? "";
    expect(text).toContain("✓ light.living_room_lamp");
    expect(text).toContain("✗ switch.porch_lights");
    expect(hass.calls.some((c) => c.domain === "light" && c.service === "turn_on")).toBe(true);
  });
  test("bulk confirmation gates the action", async () => {
    const hass = makeHass();
    const { card } = makeCard({ ...SAMPLE, confirm_threshold: 2 }, hass);
    card.panelForTest.open(null);
    const row = document.querySelector('[data-holiday="halloween"]') as HTMLElement;
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Activate")?.click();
    await flush();
    expect(hass.calls).toHaveLength(0);
    expect(row.textContent).toContain("will change 2 entities");
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Cancel")?.click();
    await flush();
    expect(hass.calls).toHaveLength(0);
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Activate")?.click();
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Confirm")?.click();
    await flush();
    await flush();
    expect(hass.calls.length).toBeGreaterThan(0);
  });
  test("Play music only calls Music Assistant; Revert calls the snapshot restore", async () => {
    const hass = makeHass({ states: { "scene.seasonal_hub_halloween_snapshot": {} } });
    const { card } = makeCard({ ...SAMPLE, confirm_threshold: 50 }, hass);
    card.panelForTest.open(null);
    const row = document.querySelector('[data-holiday="halloween"]') as HTMLElement;
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Play music only")?.click();
    await flush();
    await flush();
    expect(hass.calls.some((c) => c.domain === "music_assistant" && c.service === "play_media")).toBe(true);
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Revert")?.click();
    await flush();
    await flush();
    expect(hass.calls.some((c) => c.domain === "scene" && c.service === "turn_on")).toBe(true);
  });
  test("the emoji triggers the easter egg overlay", () => {
    const { card } = makeCard(SAMPLE);
    card.panelForTest.open(null);
    expect(document.querySelector("canvas[data-seasonal-hub-overlay]")).toBeNull();
    (document.querySelector('[aria-label="Play Halloween easter egg"]') as HTMLButtonElement).click();
    expect(document.querySelector("canvas[data-seasonal-hub-overlay]")).not.toBeNull();
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Halloween easter egg");
  });
  test("seasonal-hub.egg card action: event, ll-custom, and direct call", () => {
    const { card } = makeCard(SAMPLE);
    window.dispatchEvent(new CustomEvent("seasonal-hub.egg", { detail: { holiday: "christmas" } }));
    expect(OverlayEngine.get().running).toBe(true);
    OverlayEngine.get().stop();
    window.dispatchEvent(new CustomEvent("ll-custom", { detail: { action: "fire-dom-event", "seasonal-hub.egg": "halloween" } }));
    expect(OverlayEngine.get().running).toBe(true);
    expect(card.triggerEgg("nope")).toContain("Unknown");
  });
  test("tap_action seasonal-hub.egg on the launcher", () => {
    const { card } = makeCard({ ...SAMPLE, tap_action: { action: "seasonal-hub.egg", holiday: "halloween" } });
    (card.launcherForTest as HTMLButtonElement).click();
    expect(OverlayEngine.get().running).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  test("weather entity snowy state passes through to Christmas", () => {
    const hass = makeHass({ states: { "weather.home": { state: "snowy" } } });
    const { card } = makeCard({ ...SAMPLE, weather_entity: "weather.home" }, hass);
    card.triggerEgg("christmas");
    const e = OverlayEngine.get();
    for (let i = 0; i < 20; i++) e.step(100);
    expect(e.particles.filter((p) => p.kind === "flake").length).toBeGreaterThan(40);
  });
  test("hostile names and emoji are rendered as text, never as markup", () => {
    const evil = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
    const { card } = makeCard({
      title: evil,
      holidays: [{ id: "birthday", name: evil, emoji: "<b>x</b>", window: { start: "01-01", end: "01-02" } }],
    });
    card.panelForTest.open(null);
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
    expect(card.shadowRoot?.querySelector("img")).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("<img src=x");
    expect((window as unknown as Record<string, unknown>).pwned).toBeUndefined();
  });
  test("disconnecting closes the modal and removes the canvas", () => {
    const { card } = makeCard(SAMPLE);
    card.panelForTest.open(null);
    card.triggerEgg("halloween");
    card.remove();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector("canvas[data-seasonal-hub-overlay]")).toBeNull();
  });
  test("copy automation shows YAML for the holiday", async () => {
    const { card } = makeCard(SAMPLE);
    card.panelForTest.open(null);
    const row = document.querySelector('[data-holiday="halloween"]') as HTMLElement;
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Copy automation")?.click();
    await flush();
    const ta = row.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta.value).toContain("Seasonal Hub: Halloween - activate");
  });
  test("export shows portable JSON", async () => {
    const { card } = makeCard(SAMPLE);
    card.panelForTest.open(null);
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Export JSON")?.click();
    await flush();
    const ta = document.querySelector('textarea[aria-label="Export JSON"]') as HTMLTextAreaElement;
    expect(JSON.parse(ta.value).seasonal_hub_card).toBe(1);
  });
});

describe("visual editor", () => {
  function makeEditor(hass = makeHass({ states: { "light.living_room_lamp": {}, "media_player.kitchen_speaker": {} } })) {
    const ed = document.createElement("seasonal-hub-card-editor") as SeasonalHubCardEditor;
    const events: Array<{ config: Record<string, unknown> }> = [];
    ed.addEventListener("config-changed", (e) => events.push((e as CustomEvent).detail));
    document.body.appendChild(ed);
    ed.setConfig({ type: "custom:seasonal-hub-card" });
    ed.hass = hass;
    return { ed, events, hass };
  }
  test("lists all built-ins and emits config-changed on edits", () => {
    const { ed, events } = makeEditor();
    expect(ed.querySelectorAll("details.hol")).toHaveLength(7);
    const title = ed.querySelector('input[aria-label="Title"]') as HTMLInputElement;
    title.value = "Spooky";
    title.dispatchEvent(new Event("input"));
    expect(events.at(-1)?.config.title).toBe("Spooky");
  });
  test("adds a device row and a custom holiday", () => {
    const { ed, events } = makeEditor();
    const first = ed.querySelector("details.hol") as HTMLElement;
    [...first.querySelectorAll("button")].find((b) => b.textContent === "Add device")?.click();
    const ent = ed.querySelector('details.hol input[aria-label="Entity"]') as HTMLInputElement;
    ent.value = "light.living_room_lamp";
    ent.dispatchEvent(new Event("input"));
    const hol = (events.at(-1)?.config.holidays as Array<{ devices: unknown[] }>)[0];
    expect(hol?.devices).toHaveLength(1);

    (ed.querySelector('input[aria-label="New holiday name"]') as HTMLInputElement).value = "Birthday";
    (ed.querySelector('input[aria-label="Start MM-DD"]') as HTMLInputElement).value = "06-01";
    (ed.querySelector('input[aria-label="End MM-DD"]') as HTMLInputElement).value = "06-02";
    [...ed.querySelectorAll("button")].find((b) => b.textContent === "Add holiday")?.click();
    expect(ed.querySelectorAll("details.hol")).toHaveLength(8);
    expect((events.at(-1)?.config.holidays as Array<{ id: string }>).some((x) => x.id === "birthday")).toBe(true);
  });
  test("import rejects bad JSON, accepts a valid export", () => {
    const { ed, events } = makeEditor();
    const io = ed.querySelector('textarea[aria-label="Export or import JSON"]') as HTMLTextAreaElement;
    io.value = "not json";
    [...ed.querySelectorAll("button")].find((b) => b.textContent === "Import JSON")?.click();
    expect(ed.textContent).toContain("not valid JSON");
    const io2 = ed.querySelector('textarea[aria-label="Export or import JSON"]') as HTMLTextAreaElement;
    io2.value = JSON.stringify({ seasonal_hub_card: 1, title: "Imported", holidays: [{ id: "easter", devices: [{ entity: "light.a" }] }] });
    const before = events.length;
    [...ed.querySelectorAll("button")].find((b) => b.textContent === "Import JSON")?.click();
    expect(events.length).toBe(before); // nothing is applied until the preview is accepted
    expect(ed.textContent).toContain("Review before applying");
    [...ed.querySelectorAll("button")].find((b) => b.textContent === "Apply import")?.click();
    expect(events.length).toBe(before + 1);
    expect((events.at(-1)?.config.holidays as Array<{ id: string }>).map((x) => x.id)).toEqual(["easter"]);
    expect(events.at(-1)?.config.title).not.toBe("Imported"); // only the holidays are imported
  });
  test("loads playlists from Music Assistant and stores the chosen one", async () => {
    const hass = makeHass({
      wsResponse: (m) => (m.type === "config_entries/get" ? [{ entry_id: "ENTRY1", title: "Music Assistant" }] : { response: { items: [{ name: "Spooky", uri: "library://playlist/7" }] } }),
    });
    const { ed, events } = makeEditor(hass);
    await flush();
    const sel = ed.querySelector('select[aria-label="Music Assistant instance"]') as HTMLSelectElement;
    sel.value = "ENTRY1";
    sel.dispatchEvent(new Event("change"));
    expect(events.at(-1)?.config.music_assistant_entry).toBe("ENTRY1");
    [...ed.querySelectorAll("button")].find((b) => b.textContent === "Load playlists from Music Assistant")?.click();
    await flush();
    await flush();
    const pl = ed.querySelector('select[aria-label="Choose playlist"]') as HTMLSelectElement;
    pl.value = "library://playlist/7";
    pl.dispatchEvent(new Event("change"));
    const h0 = (events.at(-1)?.config.holidays as Array<{ playlist?: { uri: string } }>)[0];
    expect(h0?.playlist?.uri).toBe("library://playlist/7");
    expect(hass.ws.some((m) => m.service === "get_library")).toBe(true);
  });
  test("playlist load without an entry shows a message instead of calling HA", async () => {
    const { ed, hass } = makeEditor();
    [...ed.querySelectorAll("button")].find((b) => b.textContent === "Load playlists from Music Assistant")?.click();
    await flush();
    expect(ed.textContent).toContain("Choose a Music Assistant entry");
    expect(hass.ws.filter((m) => m.service === "get_library")).toHaveLength(0);
  });
});

describe("source hygiene (static checks on src/)", () => {
  const dir = join(import.meta.dir, "..", "src");
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
  const code = files.map((f) => ({ f, lines: readFileSync(join(dir, f), "utf8").split("\n") }));
  const nonComment = (l: string): boolean => !/^\s*(\/\/|\*|\/\*)/.test(l);

  test("no innerHTML/eval/dynamic code/network APIs", () => {
    const banned = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|sendBeacon|new WebSocket|importScripts|localStorage|sessionStorage)\b/;
    const hits = code.flatMap(({ f, lines }) => lines.filter(nonComment).filter((l) => banned.test(l)).map((l) => `${f}: ${l.trim()}`));
    expect(hits).toEqual([]);
  });
  test("no URLs outside comments", () => {
    const hits = code.flatMap(({ f, lines }) => lines.filter(nonComment).filter((l) => /https?:\/\//.test(l)).map((l) => `${f}: ${l.trim()}`));
    expect(hits).toEqual([]);
  });
});
