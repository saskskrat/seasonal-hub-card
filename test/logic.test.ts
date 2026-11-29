import { describe, expect, test } from "bun:test";
import { buildAutomationYaml } from "../src/automation";
import { exportConfig, importConfig, isSafeMediaUri, LIMITS, normalizeConfig } from "../src/config";
import { describeWindow, easterSunday, isInSeason, parseMD, thanksgivingCA } from "../src/holidays";
import { GestureDetector } from "../src/dom";
import { listMaEntries, listPlaylists } from "../src/music";
import {
  buildDevicePlan,
  buildMusicPlan,
  buildRevertPlan,
  executeSteps,
  needsConfirm,
  runActivate,
  runMusic,
  runRevert,
  snapshotSceneEntity,
  targetCount,
} from "../src/plan";
import type { HolidayCfg, PlanStep } from "../src/types";
import { toYaml } from "../src/yaml";
import { makeHass } from "./helpers";

function hol(extra: Record<string, unknown> = {}): HolidayCfg {
  const { config } = normalizeConfig({
    holidays: [
      {
        id: "halloween",
        devices: [
          { entity: "light.living_room_lamp", behavior: "on", color: "#ff7a00", brightness: 60, effect: "candle" },
          { entity: "switch.porch_lights", behavior: "on" },
          { entity: "light.hall", behavior: "off" },
          { entity: "light.den", behavior: "none" },
          { entity: "light.desk", behavior: "scene", scene: "scene.spooky_mood" },
        ],
        speakers: [
          { entity: "media_player.kitchen_speaker", volume: 35, shuffle: true },
          { entity: "media_player.bedroom_speaker", volume: 20 },
        ],
        playlist: { uri: "library://playlist/7", name: "Spooky" },
        ...extra,
      },
    ],
  });
  return config.holidays[0] as HolidayCfg;
}

describe("holiday dates", () => {
  test("Easter Sunday", () => {
    expect(easterSunday(2025).toISOString().slice(0, 10)).toBe("2025-04-20");
    expect(easterSunday(2026).toISOString().slice(0, 10)).toBe("2026-04-05");
    expect(easterSunday(2027).toISOString().slice(0, 10)).toBe("2027-03-28");
  });
  test("Canadian Thanksgiving is the second Monday of October", () => {
    expect(thanksgivingCA(2025).toISOString().slice(0, 10)).toBe("2025-10-13");
    expect(thanksgivingCA(2026).toISOString().slice(0, 10)).toBe("2026-10-12");
    expect(thanksgivingCA(2027).toISOString().slice(0, 10)).toBe("2027-10-11");
  });
  test("season membership, incl. year wrap and moveable", () => {
    const wrap = { type: "fixed", start: "12-20", end: "01-05" } as const;
    expect(isInSeason(wrap, new Date(2027, 0, 2))).toBe(true);
    expect(isInSeason(wrap, new Date(2026, 11, 21))).toBe(true);
    expect(isInSeason(wrap, new Date(2026, 5, 1))).toBe(false);
    const easter = { type: "easter", before: 7, after: 1 } as const;
    expect(isInSeason(easter, new Date(2026, 2, 28))).toBe(false);
    expect(isInSeason(easter, new Date(2026, 2, 29))).toBe(true);
    expect(isInSeason(easter, new Date(2026, 3, 6))).toBe(true);
    expect(isInSeason(easter, new Date(2026, 3, 7))).toBe(false);
    expect(describeWindow(easter, new Date(2026, 5, 1))).toContain("Mar 29");
    expect(describeWindow({ type: "fixed", start: "10-01", end: "10-31" }, new Date())).toBe("Oct 1 – Oct 31");
  });
  test("parseMD rejects impossible dates", () => {
    expect(parseMD("02-30")).toBeNull();
    expect(parseMD("13-01")).toBeNull();
    expect(parseMD("02-29")).toEqual({ m: 2, d: 29 });
  });
});

describe("config validation", () => {
  test("defaults give the seven built-in holidays", () => {
    const { config } = normalizeConfig({});
    expect(config.holidays.map((x) => x.id)).toEqual(["halloween", "christmas", "valentines", "stpatricks", "easter", "canadaday", "thanksgiving"]);
  });
  test("rejects disallowed domains, bad ids, html, and unknown keys", () => {
    const { config, warnings } = normalizeConfig({
      holidays: [
        {
          id: "halloween",
          evil: "x",
          devices: [{ entity: "lock.front_door" }, { entity: "<img src=x>" }, { entity: "light.ok" }, { entity: "cover.garage" }],
          speakers: [{ entity: "light.not_a_speaker" }],
        },
        { id: "Bad ID!" },
        { id: "__proto__" },
      ],
    });
    expect(config.holidays).toHaveLength(1);
    expect(config.holidays[0]?.devices.map((d) => d.entity)).toEqual(["light.ok"]);
    expect(config.holidays[0]?.speakers).toHaveLength(0);
    expect("evil" in (config.holidays[0] as object)).toBe(false);
    expect(warnings.length).toBeGreaterThan(2);
  });
  test("caps entities per holiday", () => {
    const devices = Array.from({ length: 80 }, (_, i) => ({ entity: `light.l${i}` }));
    const speakers = Array.from({ length: 30 }, (_, i) => ({ entity: `media_player.s${i}` }));
    const { config } = normalizeConfig({ holidays: [{ id: "halloween", devices, speakers }] });
    expect(config.holidays[0]?.devices).toHaveLength(LIMITS.maxDevices);
    expect(config.holidays[0]?.speakers).toHaveLength(LIMITS.maxSpeakers);
  });
  test("clamps numbers and colours", () => {
    const h0 = hol();
    expect(h0.devices[0]?.color).toBe("#ff7a00");
    const { config } = normalizeConfig({
      holidays: [{ id: "easter", devices: [{ entity: "light.a", color: "red; drop", brightness: 900 }], speakers: [{ entity: "media_player.a", volume: -4 }] }],
    });
    expect(config.holidays[0]?.devices[0]?.color).toBeUndefined();
    expect(config.holidays[0]?.devices[0]?.brightness).toBe(100);
    expect(config.holidays[0]?.speakers[0]?.volume).toBe(0);
  });
  test("media URIs: provider schemes only, no web URLs or credentials", () => {
    expect(isSafeMediaUri("library://playlist/1")).toBe(true);
    expect(isSafeMediaUri("spotify://playlist/aabbcc")).toBe(true);
    expect(isSafeMediaUri("https://example.invalid/x")).toBe(false);
    expect(isSafeMediaUri("library://user:pw@host/1")).toBe(false);
    expect(isSafeMediaUri("library://has space")).toBe(false);
    expect(isSafeMediaUri("x".repeat(600))).toBe(false);
  });
  test("script revert without a script falls back to snapshot", () => {
    const c = normalizeConfig({ holidays: [{ id: "easter", revert: { mode: "script", script: "light.nope" } }] }).config;
    expect(c.holidays[0]?.revert.mode).toBe("snapshot");
  });
  test("custom holidays need a valid id and window", () => {
    const c = normalizeConfig({ holidays: [{ id: "birthday", name: "Birthday", emoji: "🎂", window: { start: "06-01", end: "06-02" } }] }).config;
    expect(c.holidays[0]).toMatchObject({ id: "birthday", builtin: false, window: { type: "fixed", start: "06-01", end: "06-02" } });
  });
});

describe("export / import", () => {
  test("round trip", () => {
    const cfg = normalizeConfig({ title: "Mine", holidays: [{ id: "halloween", devices: [{ entity: "light.a" }] }] }).config;
    const r = importConfig(exportConfig(cfg));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.holidays[0]?.devices[0]?.entity).toBe("light.a");
  });
  test("rejects oversized, non-JSON, wrong marker", () => {
    expect(importConfig("x".repeat(LIMITS.maxImportChars + 1)).ok).toBe(false);
    expect(importConfig("{nope").ok).toBe(false);
    expect(importConfig('{"holidays":[]}').ok).toBe(false);
    expect(importConfig("[1,2]").ok).toBe(false);
  });
  test("hostile import is sanitised", () => {
    const evil = JSON.stringify({
      seasonal_hub_card: 1,
      holidays: [
        { id: "halloween", devices: [{ entity: "lock.front_door" }, { entity: "light.x", behavior: "on", effect: "a\u0000b" }], __proto__: { polluted: true }, constructor: "x" },
      ],
    });
    const r = importConfig(evil);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.config.holidays[0]?.devices).toHaveLength(1);
      expect(r.config.holidays[0]?.devices[0]?.effect).toBe("ab");
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }
  });
});

describe("service plans", () => {
  test("device plan shapes", () => {
    const h = hol();
    const plan = buildDevicePlan(h, { snapshot: true });
    const [snap, lamp, porch, hall, desk] = plan.steps;
    expect(snap).toMatchObject({ domain: "scene", service: "create", data: { scene_id: "seasonal_hub_halloween_snapshot" } });
    expect((snap?.data.snapshot_entities as string[]).sort()).toEqual(
      ["light.desk", "light.hall", "light.living_room_lamp", "switch.porch_lights"].sort(), // media_player is never snapshotted
    );
    expect(lamp).toMatchObject({ domain: "light", service: "turn_on", data: { rgb_color: [255, 122, 0], brightness_pct: 60, effect: "candle" }, target: { entity_id: "light.living_room_lamp" } });
    expect(porch).toMatchObject({ domain: "switch", service: "turn_on", data: {} });
    expect(hall).toMatchObject({ domain: "light", service: "turn_off" });
    expect(desk).toMatchObject({ domain: "scene", service: "turn_on", target: { entity_id: "scene.spooky_mood" } });
    expect(plan.skipped.map((s) => s.entity)).toEqual(["light.den"]);
  });
  test("music plan follows the documented music_assistant.play_media fields", () => {
    const plan = buildMusicPlan(hol());
    const play = plan.steps.filter((s) => s.domain === "music_assistant");
    expect(play).toHaveLength(2);
    expect(play[0]).toMatchObject({ service: "play_media", data: { media_id: "library://playlist/7", media_type: "playlist", enqueue: "replace" }, target: { entity_id: "media_player.kitchen_speaker" } });
    expect(plan.steps.find((s) => s.service === "volume_set")?.data).toEqual({ volume_level: 0.35 });
    expect(plan.steps.filter((s) => s.service === "shuffle_set")).toHaveLength(1);
  });
  test("music plan explains missing pieces", () => {
    expect(buildMusicPlan(hol({ playlist: undefined })).skipped[0]?.message).toContain("playlist");
    expect(buildMusicPlan(hol({ speakers: [] })).skipped[0]?.message).toContain("speakers");
  });
  test("one failing device never aborts the rest, results are per device", async () => {
    const hass = makeHass({ failOn: ["light.living_room_lamp"] });
    const res = await runActivate(hass, hol(), { music: false });
    const lamp = res.find((r) => r.entity === "light.living_room_lamp");
    expect(lamp?.ok).toBe(false);
    expect(res.find((r) => r.entity === "switch.porch_lights")?.ok).toBe(true);
    expect(hass.calls.some((c) => c.service === "turn_off")).toBe(true);
    expect(res.find((r) => r.entity === "light.den")?.message).toBe("no change");
  });
  test("snapshot failure stops activation so Revert is never broken silently", async () => {
    const hass = makeHass({ failOn: ["scene.create"] });
    const res = await runActivate(hass, hol(), { music: true });
    expect(hass.calls.map((c) => `${c.domain}.${c.service}`)).toEqual(["scene.create"]);
    expect(res.some((r) => !r.ok && r.message.includes("nothing was changed"))).toBe(true);
  });
  test("an existing snapshot is kept, not overwritten", async () => {
    const h = hol();
    const hass = makeHass({ states: { [snapshotSceneEntity(h)]: { state: "2026" } } });
    await runActivate(hass, h, { music: false });
    expect(hass.calls.some((c) => c.service === "create")).toBe(false);
  });
  test("music fails soft when Music Assistant is missing: lights still ran", async () => {
    const hass = makeHass({ failOn: ["music_assistant.play_media"] });
    const res = await runActivate(hass, hol(), { music: true });
    expect(res.find((r) => r.entity === "light.living_room_lamp")?.ok).toBe(true);
    expect(res.filter((r) => !r.ok && r.label.endsWith("play"))).toHaveLength(2);
    // shuffle only follows a play that worked; the other speaker has no shuffle configured
    expect(hass.calls.filter((c) => c.service === "shuffle_set")).toHaveLength(0);
    expect(res.find((r) => r.label.endsWith("shuffle"))).toMatchObject({ ok: false, warn: true });
    expect(hass.calls.filter((c) => c.service === "volume_set")).toHaveLength(2); // other steps still ran
  });
  test("runMusic alone", async () => {
    const hass = makeHass();
    const res = await runMusic(hass, hol());
    expect(res.every((r) => r.ok)).toBe(true);
  });
  test("revert restores the snapshot then discards it", async () => {
    const h = hol();
    const hass = makeHass({ states: { [snapshotSceneEntity(h)]: {} } });
    const res = await runRevert(hass, h);
    expect(hass.calls.map((c) => `${c.domain}.${c.service}`)).toEqual(["media_player.media_stop", "media_player.media_stop", "scene.turn_on", "scene.delete"]);
    expect(res.every((r) => r.ok)).toBe(true);
  });
  test("revert without a snapshot reports it", async () => {
    const res = await runRevert(makeHass(), hol());
    expect(res.find((r) => r.label === "Restore snapshot")?.ok).toBe(false);
  });
  test("revert via script", () => {
    const h = hol({ revert: { mode: "script", script: "script.holiday_off", stop_music: false } });
    const plan = buildRevertPlan(h, false);
    expect(plan.steps).toEqual([expect.objectContaining({ domain: "script", service: "turn_on", target: { entity_id: "script.holiday_off" } })]);
  });
  test("allowlist blocks anything else, even if a plan were tampered with", async () => {
    const hass = makeHass();
    const bad: PlanStep[] = [
      { label: "x", entity: "lock.a", domain: "lock", service: "unlock", data: {} },
      { label: "y", entity: "light.a", domain: "light", service: "toggle_all", data: {} },
      { label: "z", entity: "homeassistant.a", domain: "homeassistant", service: "restart", data: {} },
    ];
    const res = await executeSteps(hass, bad);
    expect(res.every((r) => !r.ok && r.message.startsWith("blocked"))).toBe(true);
    expect(hass.calls).toHaveLength(0);
  });
  test("bulk confirmation threshold", () => {
    const h = hol();
    expect(targetCount(h, "activate")).toBe(4);
    expect(targetCount(h, "activate", true)).toBe(6);
    expect(needsConfirm(5, 4)).toBe(false);
    expect(needsConfirm(5, 6)).toBe(true);
    expect(needsConfirm(0, 1)).toBe(true);
    expect(needsConfirm(0, 0)).toBe(false);
  });
});

describe("automation yaml", () => {
  test("generates activate and revert automations with baked dates", () => {
    const y = buildAutomationYaml(hol(), new Date(2026, 0, 1));
    expect(y).toContain('alias: "Seasonal Hub: Halloween - activate"');
    expect(y).toContain("2026-10-01");
    expect(y).toContain("2026-11-01"); // revert the day after season end
    expect(y).toContain("continue_on_error: true");
    expect(y).toContain('action: "scene.create"');
    expect(y).toContain('action: "scene.turn_on"');
    expect(y).not.toContain("music_assistant"); // music_on_activate defaults off
  });
  test("includes music when enabled and handles moveable holidays", () => {
    const c = normalizeConfig({ holidays: [{ id: "easter", music_on_activate: true, speakers: [{ entity: "media_player.k" }], playlist: { uri: "library://playlist/1" } }] }).config;
    const y = buildAutomationYaml(c.holidays[0] as HolidayCfg, new Date(2026, 0, 1));
    expect(y).toContain("music_assistant.play_media");
    expect(y).toContain("2026-03-29");
    expect(y).toContain("2027-03-21");
  });
  test("yaml emitter quotes hostile strings", () => {
    const y = toYaml({ a: 'x: "y"\n- z', b: [1, true, { c: "d" }], e: [] });
    expect(y).toContain('a: "x: \\"y\\"\\n- z"');
    expect(y).toContain("e: []");
  });
});

describe("music assistant helpers", () => {
  test("listPlaylists sends the documented get_library fields with return_response", async () => {
    const hass = makeHass({ wsResponse: () => ({ response: { items: [{ name: "Spooky", uri: "library://playlist/7" }, { name: 3 }], limit: 100 } }) });
    const out = await listPlaylists(hass, "01JEXAMPLEENTRY");
    expect(out).toEqual([{ name: "Spooky", uri: "library://playlist/7" }]);
    expect(hass.ws[0]).toMatchObject({
      type: "call_service",
      domain: "music_assistant",
      service: "get_library",
      return_response: true,
      service_data: { config_entry_id: "01JEXAMPLEENTRY", media_type: "playlist" },
    });
  });
  test("listPlaylists fails with a readable error and rejects bad entry ids", async () => {
    await expect(listPlaylists(makeHass(), "01JEXAMPLEENTRY")).rejects.toThrow("library lookup failed");
    await expect(listPlaylists(makeHass(), "bad id!")).rejects.toThrow("Choose");
  });
  test("listMaEntries is fail-soft", async () => {
    expect(await listMaEntries(makeHass())).toEqual([]);
    const hass = makeHass({ wsResponse: () => [{ entry_id: "ABC123", title: "Music Assistant" }, { entry_id: "bad id" }] });
    expect(await listMaEntries(hass)).toEqual([{ entry_id: "ABC123", title: "Music Assistant" }]);
  });
});

describe("gesture detector", () => {
  function setup() {
    const queue: Array<{ fn: () => void; ms: number; id: number; live: boolean }> = [];
    let n = 0;
    const log: string[] = [];
    const g = new GestureDetector(
      { tap: () => log.push("tap"), hold: () => log.push("hold"), double: () => log.push("double") },
      {
        set: (fn, ms) => {
          const t = { fn, ms, id: ++n, live: true };
          queue.push(t);
          return t.id;
        },
        clear: (id) => {
          const t = queue.find((x) => x.id === id);
          if (t) t.live = false;
        },
      },
    );
    const fire = (ms: number) => queue.filter((t) => t.live && t.ms === ms).forEach((t) => ((t.live = false), t.fn()));
    return { g, log, fire };
  }
  test("tap", () => {
    const { g, log, fire } = setup();
    g.down();
    g.up();
    fire(300);
    expect(log).toEqual(["tap"]);
  });
  test("hold", () => {
    const { g, log, fire } = setup();
    g.down();
    fire(500);
    g.up();
    fire(300);
    expect(log).toEqual(["hold"]);
  });
  test("double tap", () => {
    const { g, log, fire } = setup();
    g.down();
    g.up();
    g.down();
    g.up();
    fire(300);
    expect(log).toEqual(["double"]);
  });
});
