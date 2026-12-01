import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildAutomationYaml, LAST_SEASON_REVERT_DAYS, revertRanges, seasonRanges } from "../src/automation";
import { SeasonalHubCard } from "../src/card";
import { applyImport, exportConfig, importConfig, normalizeConfig } from "../src/config";
import { SeasonalHubCardEditor } from "../src/editor";
import { mergeConfig } from "../src/merge";
import { OverlayEngine } from "../src/overlay";
import { PANEL_CSS } from "../src/panel";
import * as planMod from "../src/plan";
import {
  buildDevicePlan,
  buildMusicPlan,
  confirmInfo,
  LOST_SNAPSHOT_MESSAGE,
  runActivate,
  runMusic,
  runRevert,
  snapshotEntities,
  snapshotSceneEntity,
} from "../src/plan";
import type { HolidayCfg } from "../src/types";
import { makeHass } from "./helpers";

if (!customElements.get("seasonal-hub-card")) customElements.define("seasonal-hub-card", SeasonalHubCard);
if (!customElements.get("seasonal-hub-card-editor")) customElements.define("seasonal-hub-card-editor", SeasonalHubCardEditor);

const NEL = String.fromCharCode(0x85);
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

function hol(extra: Record<string, unknown> = {}): HolidayCfg {
  const { config } = normalizeConfig({
    holidays: [
      {
        id: "halloween",
        devices: [
          { entity: "light.living_room_lamp", behavior: "on", color: "#ff7a00" },
          { entity: "switch.porch_lights", behavior: "on" },
        ],
        speakers: [
          { entity: "media_player.kitchen_speaker", volume: 35, shuffle: true },
          { entity: "media_player.bedroom_speaker", volume: 20 },
        ],
        playlist: { uri: "library://playlist/7" },
        ...extra,
      },
    ],
  });
  return config.holidays[0] as HolidayCfg;
}

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 40));
}

function makeCard(config: Record<string, unknown>, hass = makeHass()): { card: SeasonalHubCard; hass: ReturnType<typeof makeHass> } {
  const card = document.createElement("seasonal-hub-card") as SeasonalHubCard;
  card.now = () => new Date(2026, 9, 15);
  card.setConfig({ type: "custom:seasonal-hub-card", ...config });
  card.hass = hass;
  document.body.appendChild(card);
  return { card, hass };
}

beforeEach(() => {
  (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
  OverlayEngine.reset();
  document.body.replaceChildren();
});
afterEach(() => {
  OverlayEngine.reset();
  document.body.replaceChildren();
});

describe("(a) import cannot carry local-only settings", () => {
  const evil = JSON.stringify({
    seasonal_hub_card: 1,
    tap_action: { action: "activate", holiday: "halloween" },
    confirm_threshold: 100,
    holidays: [{ id: "halloween", devices: [{ entity: "script.anything", behavior: "on" }, { entity: "light.a" }] }],
  });

  test("importConfig drops tap_action and flags every holiday as imported", () => {
    const r = importConfig(evil);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.tap_action).toBeUndefined();
    expect(r.config.holidays.every((x) => x.imported === true)).toBe(true);
  });

  test("applyImport keeps the local tap_action and confirm_threshold", () => {
    const local = normalizeConfig({ confirm_threshold: 2, tap_action: { action: "open-panel" }, title: "Mine" }).config;
    const r = importConfig(evil);
    if (!r.ok) throw new Error("import failed");
    const applied = applyImport(local, r.config);
    expect(applied.confirm_threshold).toBe(2);
    expect(applied.tap_action).toEqual({ action: "open-panel" });
    expect(applied.title).toBe("Mine");
    expect(applied.holidays).toHaveLength(1);
  });

  test("export leaves local-only settings out", () => {
    const j = JSON.parse(exportConfig(normalizeConfig({ confirm_threshold: 9, tap_action: { action: "open-panel" } }).config));
    expect("tap_action" in j).toBe(false);
    expect("confirm_threshold" in j).toBe(false);
  });

  test("editor shows the entities and changes nothing until Apply; local settings survive", () => {
    const ed = document.createElement("seasonal-hub-card-editor") as SeasonalHubCardEditor;
    const events: Array<{ config: Record<string, unknown> }> = [];
    ed.addEventListener("config-changed", (e) => events.push((e as CustomEvent).detail));
    document.body.appendChild(ed);
    ed.setConfig({ type: "custom:seasonal-hub-card", confirm_threshold: 3, tap_action: { action: "open-panel" } });
    (ed.querySelector('textarea[aria-label="Export or import JSON"]') as HTMLTextAreaElement).value = evil;
    [...ed.querySelectorAll("button")].find((b) => b.textContent === "Import JSON")?.click();
    expect(events).toHaveLength(0);
    const preview = ed.querySelector('[aria-label="Import preview"]') as HTMLElement;
    expect(preview.textContent).toContain("script.anything");
    expect(preview.textContent).toContain("light.a");
    [...ed.querySelectorAll("button")].find((b) => b.textContent === "Apply import")?.click();
    expect(events).toHaveLength(1);
    const cfg = events[0]?.config as Record<string, unknown>;
    expect(cfg.confirm_threshold).toBe(3);
    expect(cfg.tap_action).toEqual({ action: "open-panel" });
    expect((cfg.holidays as Array<{ imported?: boolean }>)[0]?.imported).toBe(true);
  });

  test("imported holidays always get the bulk confirmation, even for one entity and a high threshold", () => {
    const h = hol({ devices: [{ entity: "light.a", behavior: "on" }], speakers: [], imported: true });
    expect(confirmInfo(50, h, "activate").needed).toBe(true);
    expect(confirmInfo(50, hol({ devices: [{ entity: "light.a", behavior: "on" }], speakers: [] }), "activate").needed).toBe(false);
  });

  test("decision: script.* and input_button.* always confirm; switch.* and light.* follow the threshold", () => {
    const one = (entity: string) => hol({ devices: [{ entity, behavior: "on" }], speakers: [] });
    expect(confirmInfo(50, one("script.x"), "activate").needed).toBe(true);
    expect(confirmInfo(50, one("input_button.x"), "activate").needed).toBe(true);
    expect(confirmInfo(50, one("switch.x"), "activate").needed).toBe(false);
    expect(confirmInfo(50, one("light.x"), "activate").needed).toBe(false);
    expect(confirmInfo(50, hol({ devices: [], speakers: [], revert: { mode: "script", script: "script.off" } }), "revert").needed).toBe(true);
  });

  test("the panel asks before running a script, with a labelled alertdialog", async () => {
    const hass = makeHass();
    const { card } = makeCard({ confirm_threshold: 50, holidays: [{ id: "halloween", devices: [{ entity: "script.x", behavior: "on" }] }] }, hass);
    card.panelForTest.open(null);
    const row = document.querySelector('[data-holiday="halloween"]') as HTMLElement;
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Activate")?.click();
    await flush();
    expect(hass.calls).toHaveLength(0);
    const ad = row.querySelector('[role="alertdialog"]') as HTMLElement;
    const label = document.getElementById(ad.getAttribute("aria-labelledby") as string);
    expect(label?.textContent).toContain("script.x");
  });

  test("a single launcher tap cannot skip the confirmation: it opens the panel instead", async () => {
    const hass = makeHass();
    const { card } = makeCard(
      { confirm_threshold: 50, tap_action: { action: "activate", holiday: "halloween" }, holidays: [{ id: "halloween", imported: true, devices: [{ entity: "light.a" }] }] },
      hass,
    );
    (card.launcherForTest as HTMLButtonElement).click();
    await flush();
    expect(hass.calls).toHaveLength(0);
    expect(card.panelForTest.isOpen).toBe(true);
  });
});

describe("(b) hostile characters in names and generated YAML", () => {
  test("U+0085, U+2028 and U+2029 are stripped from holiday names on config load", () => {
    const c = normalizeConfig({ holidays: [{ id: "birthday", name: `Party${NEL}x${LS}y${PS}z`, window: { start: "06-01", end: "06-02" } }] }).config;
    expect(c.holidays[0]?.name).toBe("Partyxyz");
  });

  test("a NEL-injected name cannot add YAML lines or comments, even if it bypasses normalisation", () => {
    const h = { ...hol(), name: `Evil${NEL}- action: homeassistant.restart${LS}# x${PS}y` };
    const y = buildAutomationYaml(h, new Date(2026, 0, 1));
    for (const bad of [NEL, LS, PS]) expect(y.includes(bad)).toBe(false);
    const comments = y.split("\n").filter((l) => l.startsWith("#"));
    expect(comments).toHaveLength(6);
    expect(comments[0]).toContain("Evil");
    const parsed = Bun.YAML.parse(y) as Array<Record<string, unknown>>;
    expect(parsed).toHaveLength(3);
    // the injected text stays inside strings; it never becomes an action of its own
    expect(JSON.stringify(parsed)).not.toContain('"action":"homeassistant.restart"');
  });
});

describe("(c) window events are handled once per page", () => {
  test("two cards, one seasonal-hub.egg event, one effect", () => {
    makeCard({ holidays: [{ id: "halloween" }] });
    makeCard({ holidays: [{ id: "halloween" }] });
    const engine = OverlayEngine.get();
    let plays = 0;
    const orig = engine.play.bind(engine);
    engine.play = (...a: Parameters<typeof engine.play>) => {
      plays++;
      return orig(...a);
    };
    window.dispatchEvent(new CustomEvent("seasonal-hub.egg", { detail: { holiday: "halloween" } }));
    expect(plays).toBe(1);
    window.dispatchEvent(new CustomEvent("ll-custom", { detail: { "seasonal-hub.egg": "halloween" } }));
    expect(plays).toBe(2);
    document.body.replaceChildren();
    window.dispatchEvent(new CustomEvent("seasonal-hub.egg", { detail: { holiday: "halloween" } }));
    expect(plays).toBe(2); // listeners are gone when the last card leaves
  });
});

type Auto = {
  alias: string;
  id: string;
  triggers: Array<Record<string, unknown>>;
  conditions?: Array<{ value_template: string }>;
  actions: Array<Record<string, unknown>>;
};

const parseAutos = (h: HolidayCfg, now = new Date(2026, 0, 1), slot = 0): Auto[] => Bun.YAML.parse(buildAutomationYaml(h, now, "07:00:00", slot)) as Auto[];

/**
 * A deliberately tiny evaluator for the ONE template form the generator is allowed to use to
 * ask "does this scene exist?". It understands `'scene.x' in|not in (states.scene | map(...) | list)`
 * and nothing else, so a regression to states('scene.x') (which is "unknown" both for a
 * missing scene and for a freshly created one) cannot be evaluated and fails the test.
 */
function evalSceneExists(template: string, scenesInStates: readonly string[]): boolean {
  const m = /^\{\{ '([a-z0-9_.]+)' (in|not in) \(states\.scene \| map\(attribute='entity_id'\) \| list\) \}\}$/.exec(template);
  if (!m) throw new Error(`not the documented membership form: ${template}`);
  const inList = scenesInStates.includes(m[1] as string);
  return m[2] === "in" ? inList : !inList;
}

describe("(d) generated activate never clobbers a snapshot or touches lights after a failed one", () => {
  const actions = (): Array<Record<string, unknown>> => (parseAutos(hol())[0] as Auto).actions;
  const snap = snapshotSceneEntity(hol());

  test("scene.create is only reached when no snapshot exists, and a snapshot made by the card is adopted", () => {
    const a = actions();
    const adopt = a[0] as { if: Array<{ value_template: string }>; then: Array<Record<string, unknown>> };
    // a freshly created scene shows up in states.scene (state "unknown"); a missing one does not
    expect(evalSceneExists(adopt.if[0]?.value_template ?? "", [snap])).toBe(true);
    expect(evalSceneExists(adopt.if[0]?.value_template ?? "", [])).toBe(false);
    expect(adopt.then.map((x) => x.event ?? x.stop !== undefined)).toEqual(["seasonal_hub_halloween_activated", true]);
    expect(a[1]?.action).toBe("scene.create");
  });

  test("a failed or empty create is reported and stops the run before any light is touched", () => {
    const a = actions();
    const check = a[2] as { if: Array<{ value_template: string }>; then: Array<Record<string, unknown>> };
    expect(evalSceneExists(check.if[0]?.value_template ?? "", [])).toBe(true); // missing after create: take the failure branch
    expect(evalSceneExists(check.if[0]?.value_template ?? "", [snap])).toBe(false);
    expect(check.then[0]?.action).toBe("persistent_notification.create");
    expect(check.then[1]).toMatchObject({ stop: expect.any(String), error: true });
    const firstLight = a.findIndex((x) => x.action === "light.turn_on");
    expect(firstLight).toBeGreaterThan(2);
  });

  test("revert tests existence with the same documented form, in the guard and in the branch", () => {
    const revert = parseAutos(hol())[2] as Auto;
    const branch = revert.actions.find((a) => "if" in a) as unknown as { if: Array<{ value_template: string }> };
    expect(evalSceneExists(branch.if[0]?.value_template ?? "", [snap])).toBe(true);
    expect(evalSceneExists(branch.if[0]?.value_template ?? "", [])).toBe(false);
    expect(revert.conditions?.[0]?.value_template).toContain(`'${snap}' in (states.scene | map(attribute='entity_id') | list)`);
  });
});

describe("(e) generated automations catch up after Home Assistant was down", () => {
  test("seasons are ranges, and a revert window lasts until the day before the NEXT season (no 7-day cap)", () => {
    const h = hol();
    const seasons = seasonRanges(h, 2026, 2);
    expect(seasons[0]).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    const r = revertRanges(seasons);
    expect(r[0]).toEqual({ from: "2026-11-01", to: "2027-09-30", seasonStart: "2026-10-01" });
    expect(r[1]?.to).toBe("2028-10-30"); // the last baked season (ended 2027-10-31): 365 days after it ended
    expect(LAST_SEASON_REVERT_DAYS).toBe(365);
  });

  test("all three triggers: scheduled time, Home Assistant start and an hourly retry", () => {
    for (const idx of [0, 2]) {
      const a = parseAutos(hol())[idx] as Auto;
      expect(a.triggers).toContainEqual({ trigger: "homeassistant", event: "start", id: "late" });
      expect(a.triggers).toContainEqual({ trigger: "time_pattern", minutes: "37", id: "late" });
      expect(a.triggers.some((t) => t.trigger === "time" && t.id === "sched")).toBe(true);
    }
  });

  test("the activate guard is the marker, not its own last_triggered", () => {
    const [act, marker, rev] = parseAutos(hol()) as [Auto, Auto, Auto];
    const tpl = act.conditions?.[0]?.value_template ?? "";
    expect(tpl).toContain("p[0] <= t <= p[1]");
    expect(tpl).toContain("selectattr('attributes.id','eq','seasonal_hub_halloween_marker')");
    expect(tpl).not.toContain("this.attributes");
    expect(tpl).toContain("['2026-10-01','2026-10-31']");
    expect(marker.triggers).toEqual([{ trigger: "event", event_type: "seasonal_hub_halloween_activated" }]);
    expect(rev.conditions?.[0]?.value_template).toContain("['2026-11-01','2027-09-30','2026-10-01']");
  });

  test("revert is symmetric: it checks the snapshot first, before stopping music, and says so when it is gone", () => {
    const all = (parseAutos(hol())[2] as Auto).actions;
    expect(all[0]).toMatchObject({ delay: expect.anything() }); // slot 0 reverts last of the holidays that share a start: it waits for the others
    const rev = all.filter((a) => "if" in a) as unknown as Array<{ if: unknown[]; then: Array<Record<string, unknown>>; else: Array<Record<string, unknown>> }>;
    expect(rev).toHaveLength(1);
    expect(rev[0]?.then.map((a) => a.action ?? "if")).toEqual(["media_player.media_stop", "media_player.media_stop", "scene.turn_on", "if"]);
    expect(rev[0]?.then.find((a) => a.action === "scene.turn_on")).toMatchObject({ continue_on_error: true }); // so a failed restore reaches the report below
    const done = rev[0]?.then[3] as unknown as { if: Array<{ value_template: string }>; then: Array<Record<string, unknown>>; else: Array<Record<string, unknown>> };
    expect(done.if[0]?.value_template).toContain("not in ['unknown','unavailable']");
    expect(done.then[0]?.action).toBe("scene.delete"); // deleted only after a restore happened
    expect(done.else[0]?.action).toBe("persistent_notification.create"); // a failed restore is reported and retried
    expect(rev[0]?.else[0]?.action).toBe("persistent_notification.create");
  });
});

describe("(f) revert checks the snapshot before it stops music", () => {
  test("lost snapshot: nothing is called, and the message says what happened", async () => {
    const h = hol();
    const hass = makeHass();
    const res = await runRevert(hass, h);
    expect(hass.calls).toHaveLength(0);
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ ok: false, message: LOST_SNAPSHOT_MESSAGE });
    expect(res[0]?.message).toContain("restarted");
    expect(res[0]?.message).toContain("music was left playing");
  });
});

describe("(g) shuffle", () => {
  const speakerSteps = (h: HolidayCfg, entity: string): Array<{ service: string; data: Record<string, unknown> }> =>
    buildMusicPlan(h)
      .steps.filter((s) => s.entity === entity)
      .map((s) => ({ service: s.service, data: s.data }));

  /** The generated activate automation's music branches: one sequence per speaker, inside one parallel. */
  const yamlBranches = (h: HolidayCfg): Array<Array<Record<string, unknown>>> => {
    const act = parseAutos({ ...h, music_on_activate: true })[0] as Auto;
    const par = act.actions.find((a) => "parallel" in a) as { parallel: Array<{ sequence: Array<Record<string, unknown>> }> };
    return par.parallel.map((b) => b.sequence);
  };

  test("play_media never carries a shuffle field, in the card plan or in the generated YAML", () => {
    const play = buildMusicPlan(hol()).steps.find((s) => s.service === "play_media");
    expect(play?.data).toEqual({ media_id: "library://playlist/7", media_type: "playlist", enqueue: "replace" });
    for (const seq of yamlBranches(hol())) {
      const p = seq.find((a) => a.action === "music_assistant.play_media") as { data: Record<string, unknown> };
      expect(p.data).toEqual({ media_id: "library://playlist/7", media_type: "playlist", enqueue: "replace" });
    }
  });

  test("YAML parity: per speaker the same actions, data and order as the card runs", () => {
    const h = hol();
    const branches = yamlBranches(h);
    expect(branches).toHaveLength(2);
    for (const seq of branches) {
      const entity = (seq[0]?.target as { entity_id: string }).entity_id;
      const plan = speakerSteps(h, entity);
      expect(seq.map((a) => (a.action as string).split(".")[1])).toEqual(plan.map((s) => s.service));
      expect(seq.map((a) => a.data ?? {})).toEqual(plan.map((s) => s.data));
    }
    expect(branches.map((s) => s.map((a) => (a.action as string).split(".")[1]))).toContainEqual(["volume_set", "play_media", "shuffle_set"]);
  });

  test("YAML: a play that has a shuffle after it must not continue on error, so a failed play skips ITS shuffle only", () => {
    const kitchen = yamlBranches(hol()).find((s) => (s[0]?.target as { entity_id: string }).entity_id === "media_player.kitchen_speaker") as Array<Record<string, unknown>>;
    const play = kitchen.find((a) => a.action === "music_assistant.play_media") as Record<string, unknown>;
    expect("continue_on_error" in play).toBe(false);
    expect(kitchen.find((a) => a.action === "media_player.volume_set")).toMatchObject({ continue_on_error: true });
    // the bedroom speaker has no shuffle, so nothing depends on its play: it may continue on error
    const bedroom = yamlBranches(hol()).find((s) => (s[0]?.target as { entity_id: string }).entity_id === "media_player.bedroom_speaker") as Array<Record<string, unknown>>;
    expect(bedroom.find((a) => a.action === "music_assistant.play_media")).toMatchObject({ continue_on_error: true });
  });

  test("shuffle is not sent when its play_media failed, but another speaker's shuffle still is", async () => {
    const h = hol({ speakers: [{ entity: "media_player.kitchen_speaker", shuffle: true }, { entity: "media_player.bedroom_speaker", shuffle: false }] });
    const hass = makeHass({
      failWhen: (c) => c.service === "play_media" && (c.target as { entity_id: string }).entity_id === "media_player.kitchen_speaker",
    });
    const res = await runMusic(hass, h);
    const shuffles = hass.calls.filter((c) => c.service === "shuffle_set").map((c) => (c.target as { entity_id: string }).entity_id);
    expect(shuffles).toEqual(["media_player.bedroom_speaker"]);
    expect(res.find((r) => r.label === "media_player.kitchen_speaker shuffle")).toMatchObject({ ok: false, warn: true });
  });

  test("shuffle is sent after a successful play, in order", async () => {
    const hass = makeHass();
    await runMusic(hass, hol());
    const names = hass.calls.filter((c) => (c.target as { entity_id?: string } | undefined)?.entity_id === "media_player.kitchen_speaker").map((c) => c.service);
    expect(names).toEqual(["volume_set", "play_media", "shuffle_set"]);
  });
});

describe("(h) media_player entities are not snapshotted", () => {
  test("speakers and media_player devices stay out of snapshot_entities", () => {
    const h = hol({ devices: [{ entity: "light.a", behavior: "on" }, { entity: "media_player.tv", behavior: "on" }] });
    expect(snapshotEntities(h)).toEqual(["light.a"]);
    const snap = buildDevicePlan(h, { snapshot: true }).steps[0];
    expect(JSON.stringify(snap?.data)).not.toContain("media_player");
  });

  test("with only speakers there is no snapshot and revert does not claim one was lost", async () => {
    const h = hol({ devices: [] });
    const hass = makeHass();
    const act = await runActivate(hass, h, { music: false });
    expect(hass.calls.some((c) => c.service === "create")).toBe(false);
    expect(act[0]?.message).toBe("No devices configured");
    const rev = await runRevert(hass, h);
    expect(rev.some((r) => r.message === LOST_SNAPSHOT_MESSAGE)).toBe(false);
    expect(hass.calls.map((c) => c.service)).toEqual(["media_stop", "media_stop"]);
  });
});

describe("(i) sections view", () => {
  test("getGridOptions", () => {
    const { card } = makeCard({});
    expect(card.getGridOptions()).toEqual({ columns: 6, rows: 1, min_columns: 3, min_rows: 1 });
  });
});

describe("(k) the visual editor keeps the user's config", () => {
  function makeEditor(raw: Record<string, unknown>) {
    const ed = document.createElement("seasonal-hub-card-editor") as SeasonalHubCardEditor;
    const events: Array<{ config: Record<string, unknown> }> = [];
    ed.addEventListener("config-changed", (e) => events.push((e as CustomEvent).detail));
    document.body.appendChild(ed);
    ed.setConfig(raw);
    return { ed, events };
  }

  test("unknown keys survive and untouched defaults are not expanded", () => {
    const raw = { type: "custom:seasonal-hub-card", visibility: [{ condition: "user", users: ["abc"] }], grid_options: { columns: 6 }, view_layout: { position: "sidebar" } };
    const { ed, events } = makeEditor(raw);
    const title = ed.querySelector('input[aria-label="Title"]') as HTMLInputElement;
    title.value = "Spooky";
    title.dispatchEvent(new Event("input"));
    expect(events.at(-1)?.config).toEqual({ ...raw, title: "Spooky" });
    expect("holidays" in (events.at(-1)?.config ?? {})).toBe(false);
    expect("confirm_threshold" in (events.at(-1)?.config ?? {})).toBe(false);
  });

  test("editing one built-in writes compact entries, keeps the other six listed", () => {
    const raw = { type: "custom:seasonal-hub-card", grid_options: { columns: 12 } };
    const { ed, events } = makeEditor(raw);
    const first = ed.querySelector("details.hol") as HTMLElement;
    const box = [...first.querySelectorAll("label")].find((l) => l.textContent === "Enabled")?.querySelector("input") as HTMLInputElement;
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    const cfg = events.at(-1)?.config as { grid_options: unknown; holidays: Array<Record<string, unknown>> };
    expect(cfg.grid_options).toEqual({ columns: 12 });
    expect(cfg.holidays).toHaveLength(7);
    expect(cfg.holidays[0]).toEqual({ id: "halloween", enabled: false });
    expect(cfg.holidays[1]).toEqual({ id: "christmas" });
  });

  test("an unchanged holiday keeps its exact original YAML object, unknown keys inside included", () => {
    const raw = { type: "custom:seasonal-hub-card", holidays: [{ id: "halloween", future_key: 1 }, { id: "christmas" }] };
    const baseline = normalizeConfig(raw).config;
    const model = structuredClone(baseline);
    (model.holidays[1] as HolidayCfg).enabled = false;
    const out = mergeConfig(raw, baseline, model) as { holidays: Array<Record<string, unknown>> };
    expect(out.holidays[0]).toEqual({ id: "halloween", future_key: 1 });
    expect(out.holidays[1]).toEqual({ id: "christmas", enabled: false });
  });
});

describe("(l) empty configs say so plainly", () => {
  test("activate and revert on a holiday with no devices warn instead of reporting done", async () => {
    const h = normalizeConfig({ holidays: [{ id: "halloween" }] }).config.holidays[0] as HolidayCfg;
    const hass = makeHass();
    const a = await runActivate(hass, h, { music: false });
    expect(a[0]).toMatchObject({ ok: false, warn: true, message: "No devices configured" });
    const r = await runRevert(hass, h);
    expect(r[0]).toMatchObject({ ok: false, warn: true, message: "No devices configured" });
    expect(hass.calls).toHaveLength(0);
  });

  test("the panel status says 'No devices configured', not 'done'", async () => {
    const { card } = makeCard({ holidays: [{ id: "halloween" }] });
    card.panelForTest.open(null);
    const row = document.querySelector('[data-holiday="halloween"]') as HTMLElement;
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Activate")?.click();
    await flush();
    await flush();
    const status = document.querySelector('[role="status"]')?.textContent ?? "";
    expect(status).toContain("No devices configured");
    expect(status).not.toContain("done");
    expect(row.querySelector(".shc-results")?.textContent).toContain("⚠");
  });

  test("an empty default config shows a helpful empty state", () => {
    const { card } = makeCard({});
    card.now = () => new Date(2026, 5, 1); // out of season
    card.setConfig({ type: "custom:seasonal-hub-card" });
    expect(card.launcherForTest?.textContent).toContain("Not set up yet");
    card.panelForTest.open(null);
    expect(document.querySelector('[data-empty="true"]')?.textContent).toContain("edit the card");
  });
});

describe("(m) launcher tap_action", () => {
  const holidays = [{ id: "halloween", devices: [{ entity: "light.a", behavior: "on" }] }];

  test("failures are shown to the user", async () => {
    const hass = makeHass({ failOn: ["light.a"] });
    const { card } = makeCard({ holidays, tap_action: { action: "activate", holiday: "halloween" } }, hass);
    (card.launcherForTest as HTMLButtonElement).click();
    await flush();
    await flush();
    expect(card.toastForTest).toContain("problem");
    expect(card.shadowRoot?.querySelector('[role="status"]')?.textContent).toContain("problem");
  });

  test("success is announced and an exception is shown", async () => {
    const { card } = makeCard({ holidays, tap_action: { action: "activate", holiday: "halloween" } });
    (card.launcherForTest as HTMLButtonElement).click();
    await flush();
    await flush();
    expect(card.toastForTest).toBe("Halloween activate: done.");
    const bare = document.createElement("seasonal-hub-card") as SeasonalHubCard; // no hass yet
    bare.setConfig({ holidays, tap_action: { action: "revert", holiday: "halloween" } });
    document.body.appendChild(bare);
    (bare.launcherForTest as HTMLButtonElement).click();
    await flush();
    await flush();
    expect(bare.toastForTest).toContain("not ready");
  });

  test("the aria-label matches the configured action", () => {
    const label = (tap: Record<string, unknown> | undefined) => makeCard({ holidays, ...(tap ? { tap_action: tap } : {}) }).card.launcherForTest?.getAttribute("aria-label");
    expect(label(undefined)).toBe("Seasons: open holiday panel");
    expect(label({ action: "activate", holiday: "halloween" })).toBe("Seasons: activate Halloween");
    expect(label({ action: "revert", holiday: "halloween" })).toBe("Seasons: revert Halloween");
    expect(label({ action: "music", holiday: "halloween" })).toBe("Seasons: play Halloween music");
    expect(label({ action: "seasonal-hub.egg", holiday: "halloween" })).toBe("Seasons: play Halloween easter egg");
  });

  test("an unknown holiday id, or a missing one, shows an error instead of silently opening the panel", () => {
    const { card } = makeCard({ holidays, tap_action: { action: "activate", holiday: "nope" } });
    (card.launcherForTest as HTMLButtonElement).click();
    expect(card.toastForTest).toContain('unknown holiday "nope"');
    expect(card.panelForTest.isOpen).toBe(false);
    const { card: c2 } = makeCard({ holidays, tap_action: { action: "revert" } });
    (c2.launcherForTest as HTMLButtonElement).click();
    expect(c2.toastForTest).toContain("needs a holiday");
  });
});

function lum(hex: string): number {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (ch[0] as number) + 0.7152 * (ch[1] as number) + 0.0722 * (ch[2] as number);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return ((hi as number) + 0.05) / ((lo as number) + 0.05);
}
function declColor(selector: string, prop: "color" | "background"): string {
  const line = PANEL_CSS.split("\n").find((l) => l.startsWith(`${selector}{`));
  if (!line) throw new Error(`no rule for ${selector}`);
  const decl = line
    .slice(selector.length + 1, line.lastIndexOf("}"))
    .split(";")
    .find((d) => d.startsWith(`${prop}:`));
  const hexes = decl?.match(/#[0-9a-fA-F]{3,6}/g);
  if (!hexes) throw new Error(`no colour for ${selector} ${prop}`);
  return hexes[hexes.length - 1] as string;
}

describe("(n) accessibility and mobile", () => {
  test("every text/background pair is at least 4.5:1 (the old primary button and badge were not)", () => {
    for (const sel of [".shc-dialog", ".shc-btn", ".shc-btn.primary", ".shc-info", ".shc-badge", ".shc-badge.on", ".shc-confirm"]) {
      expect(contrast(declColor(sel, "color"), declColor(sel, "background"))).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("#ffffff", "#03a9f4")).toBeLessThan(4.5); // old primary button
    expect(contrast("#ffffff", "#999999")).toBeLessThan(4.5); // old badge
  });

  test("the page behind the modal is inert, aria-hidden and not scrollable, then fully restored", () => {
    const app = document.createElement("div");
    app.setAttribute("aria-hidden", "false");
    document.body.appendChild(app);
    const other = document.createElement("div");
    document.body.appendChild(other);
    document.body.style.overflow = "auto";
    const { card } = makeCard({});
    card.panelForTest.open(null);
    expect(app.hasAttribute("inert")).toBe(true);
    expect(app.getAttribute("aria-hidden")).toBe("true");
    expect(other.hasAttribute("inert")).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    const backdrop = document.querySelector(".shc-backdrop") as HTMLElement;
    expect(backdrop.hasAttribute("inert")).toBe(false);
    card.panelForTest.close();
    expect(app.hasAttribute("inert")).toBe(false);
    expect(app.getAttribute("aria-hidden")).toBe("false");
    expect(other.hasAttribute("aria-hidden")).toBe(false);
    expect(document.body.style.overflow).toBe("auto");
    document.body.style.overflow = "";
  });

  test("heights use dvh with a vh fallback and there is no no-op reduced-motion rule", () => {
    expect(PANEL_CSS).toContain("max-height:90vh;max-height:90dvh");
    expect(PANEL_CSS).toContain("max-height:92vh;max-height:92dvh");
    expect(PANEL_CSS).not.toContain("100vw");
    expect(PANEL_CSS).not.toContain("prefers-reduced-motion");
  });

  test("the back button (popstate) closes the panel, and opening pushed a history entry", () => {
    const { card } = makeCard({});
    const pushed: unknown[] = [];
    const orig = history.pushState.bind(history);
    history.pushState = (state: unknown, title: string, url?: string | URL | null) => {
      pushed.push(state);
      orig(state, title, url);
    };
    card.panelForTest.open(null);
    history.pushState = orig;
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ shcPanel: true });
    window.dispatchEvent(new Event("popstate"));
    expect(card.panelForTest.isOpen).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("(o) end to end: a mock hass whose state updates arrive AFTER the call returns", () => {
  /** Normal, non-holiday lights. */
  const normal = {
    "light.living_room_lamp": { state: "on", attributes: { rgb_color: [255, 255, 255], brightness: 200 } },
    "switch.porch_lights": { state: "off" },
  };
  const lampLook = (hass: ReturnType<typeof makeHass>): unknown => JSON.stringify(hass.world["light.living_room_lamp"]);

  test("activate then revert puts the lights back exactly as they were", async () => {
    const h = hol();
    const hass = makeHass({ states: normal });
    const before = lampLook(hass);
    const act = await runActivate(hass, h, { music: true });
    expect(act.every((r) => r.ok)).toBe(true);
    expect(hass.world["light.living_room_lamp"]?.attributes.rgb_color).toEqual([255, 122, 0]); // really the holiday look
    expect(hass.world["switch.porch_lights"]?.state).toBe("on");
    await hass.settle();
    hass.calls.length = 0;
    const rev = await runRevert(hass, h);
    expect(rev.every((r) => r.ok)).toBe(true);
    expect(hass.calls.map((c) => `${c.domain}.${c.service}`)).toEqual(["media_player.media_stop", "media_player.media_stop", "scene.turn_on", "scene.delete"]);
    expect(lampLook(hass)).toBe(before); // restored, not left on the holiday look
    expect(hass.world["switch.porch_lights"]?.state).toBe("off");
    await hass.settle();
    expect(hass.states[snapshotSceneEntity(h)]).toBeUndefined();
  });

  test("a second activate keeps the ORIGINAL snapshot: revert still returns the real normal lights", async () => {
    const h = hol();
    const hass = makeHass({ states: normal });
    const before = lampLook(hass);
    await runActivate(hass, h, { music: false });
    await hass.settle();
    const res = await runActivate(hass, h, { music: false });
    expect(hass.calls.filter((c) => c.service === "create")).toHaveLength(1);
    expect(res.some((r) => r.message.includes("original snapshot kept"))).toBe(true);
    await hass.settle();
    await runRevert(hass, h);
    expect(lampLook(hass)).toBe(before);
  });

  test("a lost snapshot (restart or scene reload) is reported and nothing is stopped", async () => {
    const h = hol();
    const hass = makeHass({ states: normal });
    await runActivate(hass, h, { music: true });
    await hass.settle();
    hass.restart();
    planMod._setPlanClock(() => Date.now() + 60_000); // the restart took longer than the stale-state window
    hass.calls.length = 0;
    const rev = await runRevert(hass, h);
    expect(hass.calls).toHaveLength(0);
    expect(rev[0]).toMatchObject({ ok: false, message: LOST_SNAPSHOT_MESSAGE });
  });
});

describe("(p) CI and release files", () => {
  const root = join(import.meta.dir, "..");
  const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  const rel = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");

  test("bun is pinned in both workflows", () => {
    for (const f of [ci, rel]) {
      expect(f).toContain("bun-version:");
      expect(f).not.toContain("bun-version: latest");
    }
  });

  test("CI builds dist on Linux and uploads it; it does not hard-fail on a byte comparison of a minified bundle", () => {
    for (const f of [ci, rel]) {
      expect(f).toContain("actions/upload-artifact@");
      expect(f).toContain("name: dist-linux");
      expect(f).not.toContain("git diff --exit-code");
    }
    expect(rel).toContain("gh release create");
    expect(rel).toContain("dist/seasonal-hub-card.js"); // the release asset is the committed file
  });

  test("every third-party action is pinned to a full commit SHA, with the tag in a comment", () => {
    const uses = [...ci.split("\n"), ...rel.split("\n")].filter((l) => l.trim().startsWith("- uses:") || l.trim().startsWith("uses:"));
    expect(uses.length).toBeGreaterThan(2);
    for (const l of uses) expect(l).toMatch(/@[0-9a-f]{40}\s+# v\d/);
  });

  test("checkout does not persist credentials", () => {
    for (const f of [ci, rel]) {
      const n = f.split("actions/checkout").length - 1;
      expect(f.split("persist-credentials: false").length - 1).toBe(n);
    }
  });

  test("ci runs on push to main and on pull requests only", () => {
    expect(ci).toMatch(/push:\s*\n\s+branches: \[main\]/);
    expect(ci).toContain("pull_request:");
  });

  test("release: build and test job is read-only, the release job alone has contents: write, tag must equal package version", () => {
    expect(rel).toMatch(/permissions:\s*\n\s+contents: read/);
    expect(rel.split("contents: write")).toHaveLength(2);
    const releaseJob = rel.slice(rel.indexOf("\n  release:"));
    expect(releaseJob).toContain("contents: write");
    expect(rel.slice(0, rel.indexOf("\n  release:"))).not.toContain("contents: write");
    expect(rel).toContain("package.json");
    expect(rel).toContain("GITHUB_REF_NAME");
    expect(releaseJob).toContain("needs:");
  });

  test("the lockfile specifiers match package.json", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
    const lock = readFileSync(join(root, "bun.lock"), "utf8");
    for (const [name, spec] of Object.entries(pkg.devDependencies)) expect(lock).toContain(`"${name}": "${spec}"`);
  });

  test("hacs.json only uses keys the HACS docs list", () => {
    const hacs = JSON.parse(readFileSync(join(root, "hacs.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(hacs).sort()).toEqual(["filename", "name"]);
  });
});

describe("(q) README and repo hygiene", () => {
  const root = join(import.meta.dir, "..");
  const readme = readFileSync(join(root, "README.md"), "utf8");
  // Built from pieces so this file does not contain the strings it hunts for.
  const banned = [["jd", "oug"], ["Mur", "ray"], ["murr", "ay.pizza"], ["Reg", "ina"], ["Sha", "una"], ["claude.ai", "/code/session"], ["session", "_01"]].map((p) => p.join("").toLowerCase());
  const git = (args: string[]): string | null => {
    if (!existsSync(join(root, ".git"))) return null;
    const r = Bun.spawnSync(["git", ...args], { cwd: root });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  };

  test("no unverified comfort claims, no leftover placeholder, a pre-publish checklist", () => {
    expect(readme.toLowerCase()).not.toContain("phone friendly");
    expect(readme).not.toContain("<your-account>");
    // The public repository address is real now, so no placeholder and no owner-only checklist may remain.
    expect(readme).not.toContain("OWNER");
    expect(readme).not.toContain("Before you publish");
    expect(readme).toContain("https://github.com/saskskrat/seasonal-hub-card");
  });

  test("README documents the decisions (admin-only entry lookup, time zones, overlapping windows, snapshot scope, import)", () => {
    // The standalone card's decisions live in docs/standalone-card.md; the app README states the admin and browser caveats.
    const all = readme + readFileSync(join(root, "docs/standalone-card.md"), "utf8");
    for (const phrase of ["admin", "browser", "Home Assistant's time zone", "overlap", "media_player", "Import", "always asks"]) expect(all).toContain(phrase);
  });

  test("no personal strings and no session link anywhere in the working tree (every file, dist included)", () => {
    const hits: string[] = [];
    let files = 0;
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === ".git") continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (!/\.(png|jpg|ico)$/.test(name)) {
          files++;
          const t = readFileSync(p, "utf8").toLowerCase();
          for (const b of banned) if (t.includes(b)) hits.push(`${p.slice(root.length + 1)}: ${b}`);
        }
      }
    };
    walk(root);
    expect(files).toBeGreaterThan(15); // the walk really saw the tree (src, test, dist, workflows, docs)
    expect(existsSync(join(root, "dist/seasonal-hub-card.js"))).toBe(true);
    expect(hits).toEqual([]);
  });

  test("git: every commit has the generic identity, messages carry no personal string or session link", () => {
    const fmt = "--format=%an|%ae|%cn|%ce|%B%x00";
    const everything = git(["log", "--no-merges", fmt]);
    if (everything === null) return; // exported without .git
    const ids = new Set(everything.split("\0").filter((c) => c.trim()).map((c) => c.trim().split("|").slice(0, 4).join("|")));
    // Allowed: the generic identity, and the commit GitHub itself writes for a web "Squash and merge" when the
    // owner keeps their email private (GitHub's own no-reply address, never a personal one).
    const generic = "Seasonal Hub Card|noreply@users.noreply.github.com|Seasonal Hub Card|noreply@users.noreply.github.com";
    const webMerge = /^[^|]+\|\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com\|GitHub\|noreply@github\.com$/;
    for (const id of ids) expect(id === generic || webMerge.test(id)).toBe(true);
    // The first three commits predate this check and carry a session link in their messages (the README says to
    // publish a clean single-commit export instead). Every commit after a9e87f1 must be clean.
    // Messages only: the GitHub web-merge author name is the account handle, which is public in the repo URL anyway.
    const newer = git(["log", "--no-merges", "--format=%B%x00", "a9e87f1..HEAD"]) ?? git(["log", "--no-merges", "--format=%B%x00"]) ?? "";
    const lower = newer.toLowerCase();
    for (const b of banned) expect(lower.includes(b)).toBe(false);
  });
});
