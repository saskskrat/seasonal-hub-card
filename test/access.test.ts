import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Access } from "../app/src/access";
import { deriveKey, proofFor, RUN_SCRIPT, sha256 } from "../src/access";
import { ANSWER, GESTURE, HUB_SENSOR, readAccess, SeasonalHubAppCard } from "../src/appcard";
import type { Hass } from "../src/types";
import "../src/main";

GESTURE.holdMs = 30;
GESTURE.doubleMs = 40;
ANSWER.ms = 150;

const hol = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: id[0]?.toUpperCase() + id.slice(1), emoji: "🎄", enabled: true, in_season: true, active: false, window: "Dec 1 – Dec 26", has_music: true, last: null, ...over,
});

/**
 * A Home Assistant plus the app on the other end: a script call is checked by the real Access code,
 * and the answer is published back on the sensor the way the app does it.
 */
class Rig implements Hass {
  states: Hass["states"] = {};
  scripts: Array<{ service: string; data: Record<string, unknown> }> = [];
  events: Array<Record<string, unknown>> = [];
  access = new Access(mkdtempSync(join(tmpdir(), "shc-acc-")));
  answers: Array<Record<string, unknown>> = [];
  silent = false;
  el: SeasonalHubAppCard | null = null;

  constructor() {
    this.publish();
  }

  publish(): void {
    this.states[HUB_SENSOR] = { state: "1", attributes: { holidays: [hol("christmas")], access: this.access.publicView(), results: this.answers } };
    if (this.el) this.el.hass = this;
  }

  async callService(domain: string, service: string, data: Record<string, unknown> = {}): Promise<unknown> {
    this.scripts.push({ service: `${domain}.${service}`, data });
    if (this.silent) return {};
    const v = this.access.check({ ...data, via: "script" });
    this.answers.push({ req: data.req, ok: v.ok, message: v.ok ? "activate done (1 steps)" : v.message, ...(v.wrong ? { wrong: true } : {}) });
    queueMicrotask(() => this.publish());
    return {};
  }

  async callWS<T = unknown>(msg: Record<string, unknown>): Promise<T> {
    this.events.push(msg);
    return {} as T;
  }
}

function mount(rig: Rig, cfg: Record<string, unknown> = {}): SeasonalHubAppCard {
  const el = document.createElement("seasonal-hub-app-card") as SeasonalHubAppCard;
  document.body.append(el);
  el.setConfig({ type: "custom:seasonal-hub-app-card", current: true, ...cfg });
  rig.el = el;
  el.hass = rig;
  return el;
}

const root = (el: SeasonalHubAppCard): ShadowRoot => el.shadowRoot as ShadowRoot;
const main = (el: SeasonalHubAppCard): HTMLElement => root(el).querySelector("button.main") as HTMLElement;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fire = (e: HTMLElement, type: string) => e.dispatchEvent(new Event(type, { bubbles: true }));
const tap = async (el: SeasonalHubAppCard) => {
  fire(main(el), "pointerdown");
  fire(main(el), "pointerup");
  await wait(90);
};
const typeAndGo = async (el: SeasonalHubAppCard, pw: string) => {
  const input = root(el).querySelector(".pw input") as HTMLInputElement;
  input.value = pw;
  (root(el).querySelector(".pw") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  await wait(60);
};

describe("S1 the shared SHA-256 matches the real one", () => {
  test("known strings, padding edges and non-ASCII", () => {
    for (const s of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(63), "a".repeat(64), "a".repeat(1000), "héllo ✨ 世界".repeat(20)]) {
      expect(sha256(s)).toBe(createHash("sha256").update(s).digest("hex"));
    }
  });

  test("the key and proof depend on every input", () => {
    const k = deriveKey("pw", "salt");
    expect(k).not.toBe(deriveKey("pw", "salt2"));
    expect(k).not.toBe(deriveKey("pw2", "salt"));
    const p = proofFor(k, "n", "christmas", "activate");
    for (const alt of [proofFor(k, "n2", "christmas", "activate"), proofFor(k, "n", "easter", "activate"), proofFor(k, "n", "christmas", "revert"), proofFor("x", "n", "christmas", "activate")]) expect(alt).not.toBe(p);
  });
});

describe("S2 the card follows the access mode", () => {
  test("no access published means admins only, and a tap still fires the event", async () => {
    const rig = new Rig();
    delete rig.states[HUB_SENSOR]?.attributes.access;
    const el = mount(rig);
    expect(readAccess(rig).mode).toBe("admin");
    await tap(el);
    expect(rig.scripts).toEqual([]);
    expect(rig.events[0]?.event_type).toBe("seasonal_hub_command");
    el.remove();
  });

  test("anyone mode goes through the script, with no password asked, and shows the app's answer", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "anyone" });
    rig.publish();
    const el = mount(rig);
    await tap(el);
    expect(rig.events).toEqual([]);
    expect(rig.scripts).toHaveLength(1);
    expect(rig.scripts[0]?.service).toBe(`script.${RUN_SCRIPT}`);
    expect(rig.scripts[0]?.data).toMatchObject({ holiday: "christmas", action: "activate", proof: "" });
    expect(root(el).querySelector(".pw")).toBeNull();
    expect(root(el).querySelector(".msg")?.textContent).toContain("activate done");
    el.remove();
  });

  test("password mode asks first, sends a proof (never the password), and remembers the key", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "password", password: "tinsel" });
    rig.publish();
    const el = mount(rig);
    await tap(el);
    expect(rig.scripts).toEqual([]);
    expect(root(el).querySelector(".pw input")).not.toBeNull();
    await typeAndGo(el, "tinsel");
    expect(rig.scripts).toHaveLength(1);
    expect(JSON.stringify(rig.scripts)).not.toContain("tinsel");
    expect(String(rig.scripts[0]?.data.proof)).toHaveLength(64);
    expect(root(el).querySelector(".pw")).toBeNull();
    expect(root(el).querySelector(".msg")?.textContent).toContain("activate done");
    await tap(el);
    expect(rig.scripts).toHaveLength(2);
    expect(root(el).querySelector(".pw")).toBeNull();
    el.remove();
  });

  test("a wrong password says so, forgets the key and asks again", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "password", password: "tinsel" });
    rig.publish();
    const el = mount(rig);
    await tap(el);
    await typeAndGo(el, "tinsal");
    await wait(30);
    expect(root(el).querySelector(".pwerr")?.textContent).toBe("Wrong password.");
    expect(root(el).querySelector(".pw input")).not.toBeNull();
    await typeAndGo(el, "tinsel");
    expect(rig.scripts).toHaveLength(2);
    expect(root(el).querySelector(".msg")?.textContent).toContain("activate done");
    el.remove();
  });

  test("Cancel closes the prompt and sends nothing", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "password", password: "tinsel" });
    rig.publish();
    const el = mount(rig);
    await tap(el);
    const cancel = [...root(el).querySelectorAll(".pw button")].find((b) => b.textContent === "Cancel") as HTMLElement;
    cancel.click();
    expect(root(el).querySelector(".pw")).toBeNull();
    expect(rig.scripts).toEqual([]);
    el.remove();
  });

  test("hold lights up and plays the music: two commands, the second after the first is answered", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "anyone" });
    rig.publish();
    const el = mount(rig);
    fire(main(el), "pointerdown");
    await wait(80);
    fire(main(el), "pointerup");
    await wait(120);
    expect(rig.scripts.map((s) => s.data.action)).toEqual(["activate", "music"]);
    el.remove();
  });

  test("with password mode, hold asks once and then sends both commands with fresh numbers", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "password", password: "tinsel" });
    rig.publish();
    const el = mount(rig);
    fire(main(el), "pointerdown");
    await wait(80);
    fire(main(el), "pointerup");
    await wait(30);
    await typeAndGo(el, "tinsel");
    await wait(150);
    expect(rig.scripts.map((s) => s.data.action)).toEqual(["activate", "music"]);
    expect(rig.scripts[0]?.data.nonce).not.toBe(rig.scripts[1]?.data.nonce);
    expect(rig.answers.every((a) => a.ok === true)).toBe(true);
    el.remove();
  });

  test("if the app never answers, the card says so instead of hanging", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "anyone" });
    rig.publish();
    rig.silent = true;
    const el = mount(rig);
    await tap(el);
    await wait(200);
    expect(root(el).querySelector(".msg")?.textContent).toContain("did not answer");
    el.remove();
  });

  test("the buttons in the help panel use the same route", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "anyone" });
    rig.publish();
    const el = mount(rig);
    (root(el).querySelector("button.info") as HTMLButtonElement).click();
    const revert = [...root(el).querySelectorAll("button.a")].find((b) => b.textContent === "Revert") as HTMLElement;
    revert.click();
    await wait(30);
    expect(rig.scripts[0]?.data.action).toBe("revert");
    el.remove();
  });

  test("the typed password never reaches the page's attributes or the card's stored text", async () => {
    const rig = new Rig();
    rig.access.save({ mode: "password", password: "tinsel" });
    rig.publish();
    const el = mount(rig);
    await tap(el);
    await typeAndGo(el, "tinsel");
    expect(root(el).innerHTML.includes("tinsel")).toBe(false);
    el.remove();
  });
});
