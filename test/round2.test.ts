import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { buildAutomationYaml, revertRanges, seasonRanges } from "../src/automation";
import { SeasonalHubCard } from "../src/card";
import { importConfig, isSafeMediaUri, normalizeConfig } from "../src/config";
import { SeasonalHubCardEditor } from "../src/editor";
import { mergeConfig } from "../src/merge";
import { OverlayEngine } from "../src/overlay";
import * as planMod from "../src/plan";
import { runActivate, runMusic, runRevert, snapshotSceneEntity } from "../src/plan";
import type { HolidayCfg } from "../src/types";
import { makeHass, type MockHass } from "./helpers";

// These tests were written against commit a9e87f1 first: each of them failed there for the reason in its name.

if (!customElements.get("seasonal-hub-card")) customElements.define("seasonal-hub-card", SeasonalHubCard);
if (!customElements.get("seasonal-hub-card-editor")) customElements.define("seasonal-hub-card-editor", SeasonalHubCardEditor);

const wait = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));

const NORMAL = {
  "light.living_room_lamp": { state: "on", attributes: { rgb_color: [255, 255, 255], brightness: 200 } },
  "switch.porch_lights": { state: "off" },
};

function hol(extra: Record<string, unknown> = {}, id = "halloween"): HolidayCfg {
  const { config } = normalizeConfig({
    holidays: [
      {
        id,
        ...(id === "halloween" ? {} : { name: "Other", emoji: "🎉", window: { start: "10-01", end: "10-31" } }),
        devices: [
          { entity: "light.living_room_lamp", behavior: "on", color: "#ff7a00" },
          { entity: "switch.porch_lights", behavior: "on" },
        ],
        speakers: [{ entity: "media_player.kitchen_speaker", volume: 35, shuffle: true }],
        playlist: { uri: "library://playlist/7" },
        ...extra,
      },
    ],
  });
  return config.holidays[0] as HolidayCfg;
}

/** Advance the plan's clock past the stale-state window (what a real restart does: it takes longer than that). */
function afterRestart(): void {
  (planMod as { _setPlanClock?: (f: () => number) => void })._setPlanClock?.(() => Date.now() + 60_000);
}

function makeCard(config: Record<string, unknown>, hass: MockHass): SeasonalHubCard {
  const card = document.createElement("seasonal-hub-card") as SeasonalHubCard;
  card.now = () => new Date(2026, 9, 15);
  card.setConfig({ type: "custom:seasonal-hub-card", confirm_threshold: 50, ...config });
  card.hass = hass;
  document.body.appendChild(card);
  return card;
}

const btn = (root: ParentNode, text: string): HTMLButtonElement | undefined => [...root.querySelectorAll("button")].find((b) => b.textContent === text);

const CFG = {
  holidays: [
    {
      id: "halloween",
      devices: [
        { entity: "light.living_room_lamp", behavior: "on", color: "#ff7a00" },
        { entity: "switch.porch_lights", behavior: "on" },
      ],
    },
  ],
};

beforeEach(() => {
  (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
  OverlayEngine.reset();
  document.body.replaceChildren();
  document.body.style.overflow = "";
});
afterEach(() => {
  OverlayEngine.reset();
  document.body.replaceChildren();
});

describe("1. a snapshot lost to a restart cannot silently strand the lights", () => {
  test("a second Activate after a restart does NOT snapshot the already-holiday lights", async () => {
    const h = hol();
    const hass = makeHass({ states: NORMAL });
    await runActivate(hass, h, { music: false });
    await hass.settle();
    hass.restart(); // the snapshot scene is gone, the lights stay on the holiday look
    afterRestart();
    hass.calls.length = 0;
    const res = await runActivate(hass, h, { music: false });
    expect(hass.calls.filter((c) => c.service === "create")).toHaveLength(0);
    expect(hass.calls).toHaveLength(0); // nothing at all was changed
    expect(res[0]).toMatchObject({ ok: false, code: "lost-snapshot-risk" });
    expect(res[0]?.message).toContain("Revert will NOT be able to restore");
  });

  test("'Keep current as normal' goes ahead and the message says what that means", async () => {
    const h = hol();
    const hass = makeHass({ states: NORMAL });
    await runActivate(hass, h, { music: false });
    await hass.settle();
    hass.restart();
    afterRestart();
    hass.calls.length = 0;
    const res = await runActivate(hass, h, { music: false, keepCurrentAsNormal: true } as never);
    expect(hass.calls.filter((c) => c.service === "create")).toHaveLength(1);
    expect(res.every((r) => r.ok)).toBe(true);
  });

  test("first-ever Activate on normal lights does not ask anything", async () => {
    const hass = makeHass({ states: NORMAL });
    const res = await runActivate(hass, hol(), { music: false });
    expect(res.some((r) => (r as { code?: string }).code === "lost-snapshot-risk")).toBe(false);
    expect(hass.calls[0]?.service).toBe("create");
  });

  test("panel: the second Activate shows an explicit choice, Cancel changes nothing and keeps focus inside", async () => {
    const hass = makeHass({ states: NORMAL });
    const card = makeCard(CFG, hass);
    card.panelForTest.open(null);
    const row = document.querySelector('[data-holiday="halloween"]') as HTMLElement;
    btn(row, "Activate")?.click();
    await wait();
    hass.restart();
    afterRestart();
    hass.calls.length = 0;
    btn(row, "Activate")?.click();
    await wait();
    expect(row.textContent).toContain("Revert will NOT be able to restore");
    expect(btn(row, "Keep current as normal")).toBeDefined();
    expect(hass.calls).toHaveLength(0);
    btn(row, "Cancel")?.click();
    await wait();
    expect(hass.calls).toHaveLength(0);
    expect(document.querySelector(".shc-dialog")?.contains(document.activeElement)).toBe(true);
  });

  test("a failed restore keeps the snapshot, and the next Revert retries and succeeds", async () => {
    const h = hol();
    let failRestore = true;
    const hass = makeHass({ states: NORMAL, failWhen: (c) => failRestore && c.domain === "scene" && c.service === "turn_on" });
    await runActivate(hass, h, { music: false });
    await hass.settle();
    const first = await runRevert(hass, h);
    expect(first.some((r) => !r.ok)).toBe(true);
    expect(hass.calls.some((c) => c.service === "delete")).toBe(false);
    failRestore = false;
    const second = await runRevert(hass, h);
    expect(second.every((r) => r.ok)).toBe(true);
    expect(hass.world["light.living_room_lamp"]?.attributes.rgb_color).toEqual([255, 255, 255]);
  });

  test("YAML: the season is marked only after the snapshot exists, and the guard is the marker, not this automation's own run time", () => {
    const autos = Bun.YAML.parse(buildAutomationYaml(hol(), new Date(2026, 0, 1))) as Array<{ alias: string; conditions?: Array<{ value_template: string }>; actions: Array<Record<string, unknown>> }>;
    expect(autos.map((a) => a.alias)).toEqual(["Seasonal Hub: Halloween - activate", "Seasonal Hub: Halloween - season marker", "Seasonal Hub: Halloween - revert"]);
    const act = autos[0] as (typeof autos)[number];
    expect(act.conditions?.[0]?.value_template).not.toContain("this.attributes.last_triggered");
    const at = (pred: (a: Record<string, unknown>) => boolean): number => act.actions.findIndex(pred);
    const create = at((a) => a.action === "scene.create");
    const check = at((a) => "if" in a && JSON.stringify(a).includes("persistent_notification.create"));
    const mark = at((a) => a.event === "seasonal_hub_halloween_activated");
    const light = at((a) => a.action === "light.turn_on");
    expect(create).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(create);
    expect(mark).toBeGreaterThan(check);
    expect(light).toBeGreaterThan(mark);
  });

  test("YAML: revert waits until the next season (a Home Assistant outage of weeks still ends in a revert) and retries while the snapshot exists", () => {
    const r = revertRanges(seasonRanges(hol(), 2026, 2));
    expect(r[0]?.from).toBe("2026-11-01");
    expect(r[0]?.to).toBe("2027-09-30");
    const autos = Bun.YAML.parse(buildAutomationYaml(hol(), new Date(2026, 0, 1))) as Array<{ conditions?: Array<{ value_template: string }> }>;
    const tpl = autos[2]?.conditions?.[0]?.value_template ?? "";
    // evaluate the window part of the template for a day 40 days after the season
    const windows = [...tpl.matchAll(/\['(\d{4}-\d{2}-\d{2})','(\d{4}-\d{2}-\d{2})','(\d{4}-\d{2}-\d{2})'\]/g)].map((m) => [m[1], m[2]] as [string, string]);
    const today = "2026-12-10";
    expect(windows.some(([from, to]) => from <= today && today <= to)).toBe(true);
    expect(tpl).toContain("(snap or lt is none or");
  });
});

describe("2. in-flight guard and stale hass.states", () => {
  test("double tap: two simultaneous Activates send ONE scene.create", async () => {
    const hass = makeHass({ states: NORMAL });
    await Promise.all([runActivate(hass, hol(), { music: false }), runActivate(hass, hol(), { music: false })]);
    expect(hass.calls.filter((c) => c.service === "create")).toHaveLength(1);
  });

  test("the second of two quick Activates does not trust a stale hass.states and does not snapshot the holiday look", async () => {
    const h = hol();
    const hass = makeHass({ states: NORMAL });
    await runActivate(hass, h, { music: false });
    expect(hass.states[snapshotSceneEntity(h)]).toBeUndefined(); // still stale: HA has not published the scene yet
    const second = await runActivate(hass, h, { music: false });
    expect(hass.calls.filter((c) => c.service === "create")).toHaveLength(1);
    expect(second.some((r) => r.message.includes("original snapshot kept"))).toBe(true);
    await hass.settle();
    await runRevert(hass, h);
    expect(hass.world["light.living_room_lamp"]?.attributes.rgb_color).toEqual([255, 255, 255]); // real normal lights
  });

  test("two Reverts at once, or back to back, restore once and delete once", async () => {
    const h = hol();
    const hass = makeHass({ states: NORMAL });
    await runActivate(hass, h, { music: false });
    await hass.settle();
    hass.calls.length = 0;
    await Promise.all([runRevert(hass, h), runRevert(hass, h)]);
    const again = await runRevert(hass, h); // stale states still show the snapshot
    expect(hass.calls.filter((c) => c.service === "turn_on" && c.domain === "scene")).toHaveLength(1);
    expect(hass.calls.filter((c) => c.service === "delete")).toHaveLength(1);
    expect(again.some((r) => r.message === planMod.LOST_SNAPSHOT_MESSAGE)).toBe(false); // not reported as "lost"
  });

  test("music alone and activate for the same holiday never overlap", async () => {
    const hass = makeHass({ states: NORMAL });
    const h = hol();
    await Promise.all([runActivate(hass, h, { music: true }), runMusic(hass, h)]);
    expect(hass.calls.filter((c) => c.service === "play_media")).toHaveLength(1);
  });

  test("two panels, both clicked in the same tick: one snapshot", async () => {
    const hass = makeHass({ states: NORMAL });
    const a = makeCard(CFG, hass);
    const b = makeCard(CFG, hass);
    a.panelForTest.open(null);
    b.panelForTest.open(null);
    const rows = [...document.querySelectorAll('[data-holiday="halloween"]')] as HTMLElement[];
    expect(rows).toHaveLength(2);
    for (const r of rows) btn(r, "Activate")?.click();
    await wait();
    expect(hass.calls.filter((c) => c.service === "create")).toHaveLength(1);
  });

  test("Enter pressed twice on the holiday name activates once", async () => {
    const hass = makeHass({ states: NORMAL });
    const card = makeCard(CFG, hass);
    card.panelForTest.open(null);
    const main = document.querySelector('[data-holiday="halloween"] .shc-main') as HTMLButtonElement;
    main.click();
    main.click();
    await wait();
    expect(hass.calls.filter((c) => c.service === "create")).toHaveLength(1);
  });

  test("the mock really is asynchronous: the state lands after the call returns, and settle() waits for it", async () => {
    const hass = makeHass({ states: NORMAL });
    await hass.callService("light", "turn_off", {}, { entity_id: "light.living_room_lamp" });
    expect(hass.states["light.living_room_lamp"]?.state).toBe("on");
    expect(hass.world["light.living_room_lamp"]?.state).toBe("off");
    await hass.settle();
    expect(hass.states["light.living_room_lamp"]?.state).toBe("off");
    const sync = makeHass({ states: NORMAL, stateDelayMs: 0 });
    await sync.callService("light", "turn_off", {}, { entity_id: "light.living_room_lamp" });
    expect(sync.states["light.living_room_lamp"]?.state).toBe("off");
  });
});

describe("3. keyboard handling survives Confirm removing the focused button", () => {
  const confirmed = async (): Promise<{ card: SeasonalHubCard; row: HTMLElement }> => {
    const hass = makeHass({ states: NORMAL });
    const card = makeCard({ ...CFG, confirm_threshold: 1 }, hass);
    card.panelForTest.open(null);
    const row = document.querySelector('[data-holiday="halloween"]') as HTMLElement;
    btn(row, "Activate")?.click();
    await wait(5);
    btn(row, "Confirm")?.click();
    await wait();
    return { card, row };
  };
  const press = (target: EventTarget, key: string, shiftKey = false): KeyboardEvent => {
    const e = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  };

  test("Escape closes the panel after Confirm, wherever focus is", async () => {
    const { card } = await confirmed();
    press(document.activeElement ?? document.body, "Escape");
    expect(card.panelForTest.isOpen).toBe(false);
  });

  test("Escape closes it even if focus is on <body>", async () => {
    const { card } = await confirmed();
    (document.activeElement as HTMLElement | null)?.blur();
    press(document.body, "Escape");
    expect(card.panelForTest.isOpen).toBe(false);
  });

  test("Tab from <body> is pulled back into the dialog (focus trap)", async () => {
    const { card } = await confirmed();
    (document.activeElement as HTMLElement | null)?.blur();
    const e = press(document.body, "Tab");
    expect(e.defaultPrevented).toBe(true);
    expect(document.querySelector(".shc-dialog")?.contains(document.activeElement)).toBe(true);
    card.panelForTest.close();
  });

  test("after Confirm, focus stays in the dialog on the row's name button", async () => {
    const { row } = await confirmed();
    expect(document.activeElement).toBe(row.querySelector(".shc-main"));
  });

  test("no key listener is left behind after close, and with two panels only the newest answers Escape", () => {
    const hass = makeHass({ states: NORMAL });
    const a = makeCard(CFG, hass);
    const b = makeCard(CFG, hass);
    a.panelForTest.open(null);
    b.panelForTest.open(null);
    press(document.body, "Escape");
    expect(b.panelForTest.isOpen).toBe(false);
    expect(a.panelForTest.isOpen).toBe(true);
    press(document.body, "Escape");
    expect(a.panelForTest.isOpen).toBe(false);
    const e = press(document.body, "Escape");
    expect(e.defaultPrevented).toBe(false); // nobody is listening any more
  });
});

describe("4. the editor does not delete config the card ignores", () => {
  const dev = { entity: "light.a", behavior: "on" };
  function edit(raw: Record<string, unknown>, mutate: (m: ReturnType<typeof normalizeConfig>["config"]) => void): Record<string, unknown> {
    const baseline = normalizeConfig(raw).config;
    const model = structuredClone(baseline);
    mutate(model);
    return mergeConfig(raw, baseline, normalizeConfig(model).config);
  }

  test("an invalid-id holiday survives an edit of another holiday", () => {
    const bad = { id: "My-Holiday", name: "Mine", devices: [dev] };
    const out = edit({ holidays: [bad, { id: "halloween", devices: [dev] }] }, (m) => {
      m.holidays[0]?.devices.push({ entity: "switch.s", behavior: "on" });
    });
    expect(out.holidays).toContainEqual(bad);
  });

  test("holidays over the limit of 20 survive", () => {
    const many = Array.from({ length: 23 }, (_, i) => ({ id: `h${i}`, name: `H${i}`, emoji: "🎉", window: { start: "01-01", end: "01-02" } }));
    const out = edit({ holidays: many }, (m) => {
      m.holidays[0]?.devices.push({ entity: "switch.s", behavior: "on" });
    });
    const ids = (out.holidays as Array<{ id: string }>).map((x) => x.id);
    expect(ids).toEqual(many.map((x) => x.id));
  });

  test("unknown keys in devices, speakers, playlist and revert survive when the holiday is touched", () => {
    const raw = {
      holidays: [
        {
          id: "halloween",
          devices: [{ ...dev, vendor_flag: true }, { entity: "lock.front_door", behavior: "on" }],
          speakers: [{ entity: "media_player.k", volume: 20, extra: 1 }],
          playlist: { uri: "library://playlist/1", name: "P", note: "keep" },
          revert: { mode: "snapshot", stop_music: false, why: "keep" },
        },
      ],
    };
    const out = edit(raw, (m) => {
      (m.holidays[0] as HolidayCfg).devices[0]!.color = "#ff0000";
    });
    const h = (out.holidays as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    const devices = h.devices as Array<Record<string, unknown>>;
    expect(devices[0]).toMatchObject({ entity: "light.a", color: "#ff0000", vendor_flag: true });
    expect(devices).toContainEqual({ entity: "lock.front_door", behavior: "on" }); // the card ignores it; the editor keeps it
    expect(h.speakers).toEqual([{ entity: "media_player.k", volume: 20, extra: 1 }]);
    expect(h.playlist).toEqual({ uri: "library://playlist/1", name: "P", note: "keep" });
    expect(h.revert).toEqual({ mode: "snapshot", stop_music: false, why: "keep" });
  });

  test("keys inside a changed revert and playlist are kept, and a device the user removed is really gone", () => {
    const raw = { holidays: [{ id: "halloween", devices: [dev, { entity: "switch.s", behavior: "on" }], revert: { mode: "snapshot", stop_music: true, why: "keep" } }] };
    const out = edit(raw, (m) => {
      const hh = m.holidays[0] as HolidayCfg;
      hh.devices.splice(1, 1);
      hh.revert.stop_music = false;
    });
    const h = (out.holidays as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    expect((h.devices as unknown[]).length).toBe(1);
    expect(h.revert).toEqual({ mode: "snapshot", stop_music: false, why: "keep" });
  });

  test("the editor shows a visible warning naming what the card ignores", () => {
    const ed = document.createElement("seasonal-hub-card-editor") as SeasonalHubCardEditor;
    ed.setConfig({
      type: "custom:seasonal-hub-card",
      holidays: [{ id: "My-Holiday" }, { id: "halloween", devices: [{ ...dev, vendor_flag: 1 }, { entity: "lock.front_door" }] }],
    });
    document.body.appendChild(ed);
    const w = ed.querySelector("[data-ignored]");
    expect(w).not.toBeNull();
    expect(w?.textContent).toContain("My-Holiday");
    expect(w?.textContent).toContain("vendor_flag");
    expect(w?.textContent).toContain("device #2");
    const clean = document.createElement("seasonal-hub-card-editor") as SeasonalHubCardEditor;
    clean.setConfig({ type: "custom:seasonal-hub-card", holidays: [{ id: "halloween", devices: [dev] }] });
    document.body.appendChild(clean);
    expect(clean.querySelector("[data-ignored]")).toBeNull();
  });
});

describe("5. template injection", () => {
  const PAYLOADS = ["{{ states('lock.front_door') }}", "{% for x in states %}x{% endfor %}", "{# c #}", "a{b}c"];

  const strings = (v: unknown, out: Array<[string, string]> = [], key = ""): Array<[string, string]> => {
    if (typeof v === "string") out.push([key, v]);
    else if (Array.isArray(v)) v.forEach((x) => strings(x, out, key));
    else if (typeof v === "object" && v !== null) for (const [k, x] of Object.entries(v)) strings(x, out, k);
    return out;
  };

  test("names, effects, playlist names and uris lose their braces (or are refused) at config load", () => {
    for (const p of PAYLOADS) {
      const { config } = normalizeConfig({
        title: p,
        holidays: [{ id: "x", name: p, emoji: p, devices: [{ entity: "light.a", effect: p }], playlist: { uri: "library://" + p, name: p } }],
      });
      for (const [, str] of strings(config)) expect(str).not.toMatch(/[{}]/);
      expect(config.holidays[0]?.playlist).toBeUndefined(); // an id with braces is refused, not edited
    }
  });

  test("isSafeMediaUri refuses braces", () => {
    expect(isSafeMediaUri("library://playlist/{{ 1 }}")).toBe(false);
    expect(isSafeMediaUri("library://playlist/{7}")).toBe(false);
    expect(isSafeMediaUri("library://playlist/7")).toBe(true);
  });

  test("import cannot smuggle braces in either", () => {
    const r = importConfig(JSON.stringify({ seasonal_hub_card: 1, holidays: [{ id: "x", name: "{{ 1 }}", playlist: { uri: "library://{{ 1 }}" } }] }));
    expect(r.ok).toBe(true);
    if (r.ok) for (const [, str] of strings(r.config)) expect(str).not.toMatch(/[{}]/);
  });

  test("even a hand-built holiday (no normalisation) cannot put user text into a service call", async () => {
    const h: HolidayCfg = {
      ...hol(),
      name: PAYLOADS[0] as string,
      devices: [{ entity: "light.living_room_lamp", behavior: "on", effect: PAYLOADS[1] as string }],
      playlist: { uri: "library://{{ states('lock.front_door') }}" },
    };
    const hass = makeHass({ states: NORMAL });
    await runActivate(hass, h, { music: true });
    for (const c of hass.calls) for (const [, s] of strings([c.data, c.target])) expect(s).not.toMatch(/[{}]/);
    expect(hass.calls.some((c) => c.service === "play_media")).toBe(false);
  });

  test("and not into the generated YAML: only the generator's own templates contain braces", () => {
    const h: HolidayCfg = {
      ...hol({ music_on_activate: true }),
      name: PAYLOADS[0] as string,
      devices: [{ entity: "light.living_room_lamp", behavior: "on", effect: PAYLOADS[1] as string }],
      playlist: { uri: "library://{{ states('lock.front_door') }}" },
    };
    const y = buildAutomationYaml(h, new Date(2026, 0, 1));
    expect(y).not.toMatch(/{{[^}]*lock.front_door/); // the text may stay, the braces never do
    const parsed = Bun.YAML.parse(y);
    for (const [key, s] of strings(parsed)) {
      if (key === "value_template" || key === "enabled") continue; // generated by this card, no user text inside
      expect(s).not.toMatch(/[{}]/);
    }
  });
});

describe("6. no lone surrogate when a name is cut", () => {
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

  test("a name whose 40th UTF-16 unit is half an emoji is cut by code points", () => {
    const name = "a".repeat(39) + "😀" + "tail";
    const out = normalizeConfig({ holidays: [{ id: "x", name }] }).config.holidays[0]?.name ?? "";
    expect(lone.test(out)).toBe(false);
    expect(out).toBe("a".repeat(39) + "😀"); // 40 code points, emoji intact
  });

  test("emoji field and effect are cut safely too, and unpaired surrogates in the input are removed", () => {
    const { config } = normalizeConfig({
      holidays: [{ id: "x", emoji: "a".repeat(15) + "😀😀", devices: [{ entity: "light.a", effect: "b".repeat(63) + "😀" }], name: "ab\ud83dcd" }],
    });
    const h = config.holidays[0] as HolidayCfg;
    for (const s of [h.name, h.emoji, h.devices[0]?.effect ?? ""]) expect(lone.test(s)).toBe(false);
    expect(h.name).toBe("abcd");
  });

  test("the generated YAML is well-formed UTF-16", () => {
    const h = { ...hol(), name: "a".repeat(39) + "😀" };
    expect(lone.test(buildAutomationYaml(h, new Date(2026, 0, 1)))).toBe(false);
  });
});

describe("7. page lock is reference counted", () => {
  const setup = (): { a: SeasonalHubCard; b: SeasonalHubCard; page: HTMLElement } => {
    const page = document.createElement("main");
    document.body.appendChild(page);
    const hass = makeHass({ states: NORMAL });
    return { a: makeCard(CFG, hass), b: makeCard(CFG, hass), page };
  };

  test("closing in FIFO order leaves nothing inert, hidden or scroll-locked", () => {
    const { a, b, page } = setup();
    a.panelForTest.open(null);
    b.panelForTest.open(null);
    a.panelForTest.close();
    expect(page.hasAttribute("inert")).toBe(true); // the second panel is still open: the page stays locked
    expect(document.body.style.overflow).toBe("hidden");
    b.panelForTest.close();
    for (const el of [...document.body.children]) {
      expect(el.hasAttribute("inert")).toBe(false);
      expect(el.hasAttribute("aria-hidden")).toBe(false);
    }
    expect(document.body.style.overflow).toBe("");
  });

  test("closing in LIFO order is clean as well, and an element that was already aria-hidden keeps its value", () => {
    const { a, b, page } = setup();
    page.setAttribute("aria-hidden", "false");
    a.panelForTest.open(null);
    b.panelForTest.open(null);
    b.panelForTest.close();
    a.panelForTest.close();
    expect(page.getAttribute("aria-hidden")).toBe("false");
    expect(page.hasAttribute("inert")).toBe(false);
    expect(document.body.style.overflow).toBe("");
  });
});

describe("8. holidays that start the same day", () => {
  test("Halloween and Canadian Thanksgiving really both start on 1 October 2029", () => {
    const h = hol();
    const t = normalizeConfig({ holidays: [{ id: "thanksgiving" }] }).config.holidays[0] as HolidayCfg;
    expect(seasonRanges(h, 2029, 1)[0]?.from).toBe("2029-10-01");
    expect(seasonRanges(t, 2029, 1)[0]?.from).toBe("2029-10-01");
  });

  const times = (y: string): { act: string; rev: string } => {
    const a = Bun.YAML.parse(y) as Array<{ triggers: Array<{ trigger: string; at?: string }> }>;
    const at = (i: number): string => a[i]?.triggers.find((t) => t.trigger === "time")?.at ?? "";
    return { act: at(0), rev: at(2) };
  };

  test("their generated trigger times differ by slot, and revert runs in the opposite order", () => {
    const now = new Date(2029, 0, 1);
    const first = times((buildAutomationYaml as (...a: unknown[]) => string)(hol(), now, "07:00:00", 0));
    const second = times((buildAutomationYaml as (...a: unknown[]) => string)(hol({}, "thanksgiving"), now, "07:00:00", 1));
    expect(first.act).not.toBe(second.act);
    expect(first.act < second.act).toBe(true); // slot 0 activates first ...
    expect(first.rev > second.rev).toBe(true); // ... and reverts last
  });

  test("the card numbers the holidays by their place in the config, so two Copy automation clicks differ", async () => {
    const hass = makeHass({ states: NORMAL });
    const card = makeCard(
      {
        holidays: [
          { id: "halloween", devices: [{ entity: "light.a", behavior: "on" }] },
          { id: "thanksgiving", devices: [{ entity: "light.a", behavior: "on" }] },
        ],
      },
      hass,
    );
    card.panelForTest.open(null);
    const yamls: string[] = [];
    for (const id of ["halloween", "thanksgiving"]) {
      const row = document.querySelector(`[data-holiday="${id}"]`) as HTMLElement;
      btn(row, "Copy automation")?.click();
      await wait(5);
      yamls.push((row.querySelector("textarea") as HTMLTextAreaElement).value);
    }
    expect(times(yamls[0] as string).act).not.toBe(times(yamls[1] as string).act);
  });

  test("snapshots are per holiday; reverting in the opposite order of activation returns the real normal lights, the same order does not", async () => {
    const a = hol({ devices: [{ entity: "light.living_room_lamp", behavior: "on", color: "#ff7a00" }] });
    const b = hol({ devices: [{ entity: "light.living_room_lamp", behavior: "on", color: "#00ff00" }] }, "other");
    expect(snapshotSceneEntity(a)).not.toBe(snapshotSceneEntity(b));
    const run = async (order: HolidayCfg[]): Promise<unknown> => {
      const hass = makeHass({ states: NORMAL, stateDelayMs: 0 });
      await runActivate(hass, a, { music: false });
      await runActivate(hass, b, { music: false });
      for (const h of order) await runRevert(hass, h);
      return hass.world["light.living_room_lamp"]?.attributes.rgb_color;
    };
    expect(await run([b, a])).toEqual([255, 255, 255]);
    expect(await run([a, b])).toEqual([255, 122, 0]); // wrong order: A's look is left behind
  });
});

describe("9. the generated YAML matches the card", () => {
  type Auto = { conditions?: Array<{ value_template: string }>; actions: Array<Record<string, unknown>> };
  const gen = (h: HolidayCfg, now = new Date(2026, 0, 1)): Auto[] => Bun.YAML.parse(buildAutomationYaml(h, now)) as Auto[];

  test("a failed scene.create sends a persistent notification, stops with an error, and no light is touched before it", () => {
    const act = gen(hol())[0] as Auto;
    const create = act.actions.find((a) => a.action === "scene.create") as Record<string, unknown>;
    expect(create.continue_on_error).toBe(true); // so the failure reaches the report below instead of vanishing
    const report = act.actions.find((a) => "if" in a && JSON.stringify(a).includes("persistent_notification.create")) as { then: Array<Record<string, unknown>> };
    expect(report.then[0]?.action).toBe("persistent_notification.create");
    expect(report.then[1]).toMatchObject({ error: true });
    expect(act.actions.indexOf(report as never)).toBeLessThan(act.actions.findIndex((a) => a.action === "light.turn_on"));
  });

  test("a play with a shuffle behind it does not continue on error, and speakers are separate parallel sequences", () => {
    const act = gen(hol({ music_on_activate: true }))[0] as Auto;
    const par = act.actions.find((a) => "parallel" in a) as { parallel: Array<{ sequence: Array<Record<string, unknown>> }> } | undefined;
    expect(par).toBeDefined();
    const seq = par?.parallel[0]?.sequence ?? [];
    expect(seq.find((a) => a.action === "music_assistant.play_media")).not.toHaveProperty("continue_on_error");
    expect(seq.map((a) => a.action)).toEqual(["media_player.volume_set", "music_assistant.play_media", "media_player.shuffle_set"]);
  });

  test("generating in mid-January includes the season that is still running (a window that wraps the new year)", () => {
    const wrap = hol({ window: { start: "12-20", end: "01-10" } }, "xmas2");
    const act = gen(wrap, new Date(2027, 0, 5))[0] as Auto;
    expect(act.conditions?.[0]?.value_template).toContain("['2026-12-20','2027-01-10']");
  });

  test("and a season that ended but has not been reverted yet keeps its revert window", () => {
    const rev = gen(hol(), new Date(2026, 10, 5))[2] as Auto;
    expect(rev.conditions?.[0]?.value_template).toContain("['2026-11-01','2027-09-30','2026-10-01']");
  });
});
