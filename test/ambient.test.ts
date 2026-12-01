import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { HUB_SENSOR, normalizeAppConfig, readAmbience, SeasonalHubAppCard } from "../src/appcard";
import { MAX_PARTICLES, OverlayEngine } from "../src/overlay";
import { drawSanta, isSantaDay } from "../src/santa";
import type { Hass } from "../src/types";
import "../src/main";

let reduce = false;
beforeEach(() => {
  reduce = false;
  (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: reduce });
  (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = () => 1;
  OverlayEngine.reset();
  document.body.innerHTML = "";
});
afterEach(() => OverlayEngine.reset());

const run = (e: OverlayEngine, ms: number): void => {
  for (let t = 0; t < ms; t += 100) e.step(100);
};

describe("A1 ambient snow and leaves", () => {
  test("snow keeps falling, gently, and never past the particle cap", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    expect(e.setAmbient("snow-ambient")).toBe("started");
    run(e, 120_000);
    expect(e.particles.length).toBeGreaterThan(20);
    expect(e.particles.length).toBeLessThan(MAX_PARTICLES + 1);
    expect(e.running).toBe(true);
  });

  test("switching it off stops new flakes and the ones in the air finish", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.setAmbient("leaves-ambient");
    run(e, 30_000);
    e.setAmbient(null);
    expect(e.running).toBe(false);
    run(e, 60_000);
    expect(e.particles.length).toBe(0);
  });

  test("a one-off egg plays over it and the ambient effect carries on afterwards", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.setAmbient("snow-ambient");
    e.play("halloween");
    run(e, 20_000);
    expect(e.ambient).toBe("snow-ambient");
    expect(e.running).toBe(true);
  });

  test("calling it again with the same id is harmless", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.setAmbient("snow-ambient");
    run(e, 5_000);
    const n = e.particles.length;
    e.setAmbient("snow-ambient");
    expect(e.particles.length).toBe(n);
  });

  test("reduced motion shows nothing, and an unknown id is refused", () => {
    reduce = true;
    const e = OverlayEngine.get();
    e.acquire({});
    expect(e.setAmbient("snow-ambient")).toBe("reduced-motion");
    expect(e.running).toBe(false);
    expect(e.setAmbient("confetti")).toBe("unknown-effect");
  });

  test("the last card leaving removes the canvas and the effect", () => {
    const e = OverlayEngine.get();
    const a = {};
    e.acquire(a);
    e.setAmbient("snow-ambient");
    expect(document.querySelector("canvas")).not.toBeNull();
    e.release(a);
    expect(document.querySelector("canvas")).toBeNull();
    expect(OverlayEngine.get().ambient).toBeNull();
  });
});

class FakeHass implements Hass {
  states: Hass["states"] = {};
  constructor(ambience: unknown) {
    this.states[HUB_SENSOR] = { state: "1", attributes: { holidays: [], ambience } };
  }
  async callService(): Promise<unknown> { return {}; }
  async callWS<T = unknown>(): Promise<T> { return {} as T; }
}

function mount(cfg: Record<string, unknown>, hass: Hass): SeasonalHubAppCard {
  const el = document.createElement("seasonal-hub-app-card") as SeasonalHubAppCard;
  document.body.append(el);
  el.setConfig({ type: "custom:seasonal-hub-app-card", ...cfg });
  el.hass = hass;
  return el;
}

describe("A2 the app card follows what the app publishes", () => {
  test("reads snow, leaves or nothing", () => {
    expect(readAmbience(new FakeHass(["snow"]))).toBe("snow-ambient");
    expect(readAmbience(new FakeHass(["leaves"]))).toBe("leaves-ambient");
    expect(readAmbience(new FakeHass([]))).toBeNull();
    expect(readAmbience(new FakeHass("snow"))).toBeNull();
    expect(readAmbience(null)).toBeNull();
  });

  test("a card on the page turns the snow on, and off again when the season ends", () => {
    const hass = new FakeHass(["snow"]);
    const el = mount({}, hass);
    expect(OverlayEngine.get().ambient).toBe("snow-ambient");
    hass.states[HUB_SENSOR] = { state: "0", attributes: { holidays: [], ambience: [] } };
    el.hass = hass;
    expect(OverlayEngine.get().ambient).toBeNull();
  });

  test("a card with ambience: false starts nothing and cancels nothing", () => {
    const hass = new FakeHass(["snow"]);
    mount({}, hass);
    mount({ ambience: false }, new FakeHass([]));
    expect(OverlayEngine.get().ambient).toBe("snow-ambient");
    expect(normalizeAppConfig({ ambience: false }).ambience).toBe(false);
    expect(normalizeAppConfig({}).ambience).toBe(true);
  });
});

describe("A4 the original look: white flakes and Santa drawn in code", () => {
  test("snow is plain white dots with no text glyph, so it can never come out black", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.setAmbient("snow-ambient");
    run(e, 20_000);
    expect(e.particles.length).toBeGreaterThan(10);
    for (const p of e.particles) {
      expect(p.kind).toBe("flake");
      expect(p.glyph).toBe("");
    }
  });

  test("the Christmas egg is dots plus Santa's sleigh, with no emoji at all", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.play("christmas", {});
    run(e, 5_000);
    const kinds = new Set(e.particles.map((p) => p.kind));
    expect(kinds.has("flake")).toBe(true);
    expect(kinds.has("santa")).toBe(true);
    for (const p of e.particles) expect(p.glyph).toBe("");
  });

  test("Santa starts off the left edge and is not dropped before he flies in", () => {
    const e = OverlayEngine.get();
    e.acquire({});
    e.play("christmas", {});
    run(e, 3_200);
    const santa = e.particles.find((p) => p.kind === "santa");
    expect(santa).toBeDefined();
    expect((santa?.x ?? 0) < 0).toBe(true);
    run(e, 6_000);
    expect((e.particles.find((p) => p.kind === "santa")?.x ?? -999) > 0).toBe(true);
  });

  test("he drops by on his own only on the 24th and 25th", () => {
    expect(isSantaDay(new Date(2026, 11, 24))).toBe(true);
    expect(isSantaDay(new Date(2026, 11, 25))).toBe(true);
    expect(isSantaDay(new Date(2026, 11, 23))).toBe(false);
    expect(isSantaDay(new Date(2026, 10, 24))).toBe(false);
  });

  test("the sleigh draws without text and the lead reindeer has a glowing red nose", () => {
    const calls: string[] = [];
    const ctx = new Proxy({}, {
      get: (_t, k) => (k === "fillStyle" || k === "strokeStyle" || k === "shadowColor" ? undefined : () => void calls.push(String(k))),
      set: (_t, k, v) => { if (k === "shadowColor") calls.push(`glow:${String(v)}`); return true; },
    }) as unknown as CanvasRenderingContext2D;
    drawSanta(ctx, 100, 100, 1, 500);
    expect(calls).not.toContain("fillText");
    expect(calls.some((c) => c === "glow:#ff4040")).toBe(true);
    expect(calls.filter((c) => c === "ellipse").length).toBeGreaterThan(4);
  });
});
