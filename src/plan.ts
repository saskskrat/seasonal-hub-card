import { entityDomain, isSafeMediaUri, SERVICE_ALLOWLIST } from "./config";
import { clip, hasBraces } from "./text";
import type { CardConfig, Hass, HolidayCfg, PlanStep, StepResult } from "./types";

/**
 * Service plans. A plan is pure data: the same plan drives live execution in the
 * browser and the generated automation YAML, so the two cannot drift apart.
 *
 * Service shapes:
 *  - scene.create / scene.turn_on / scene.delete:
 *      https://www.home-assistant.io/integrations/scene/
 *  - music_assistant.play_media:
 *      https://www.home-assistant.io/actions/music_assistant.play_media/
 */

export function snapshotSceneId(h: HolidayCfg): string {
  return `seasonal_hub_${h.id}_snapshot`;
}

export function snapshotSceneEntity(h: HolidayCfg): string {
  return `scene.${snapshotSceneId(h)}`;
}

/**
 * In-memory bookkeeping that makes the plan safe against stale `hass.states`.
 *
 * Home Assistant publishes the state change of a scene.create / scene.delete a moment AFTER
 * the service call returns, so for a short while `hass.states` still shows the old picture.
 * A double tap, or a second panel, in that window would otherwise snapshot twice (the second
 * snapshot records the holiday look as "normal") or revert twice. Two defences:
 *  1. one action at a time per holiday (an in-flight lock), and
 *  2. for STATE_LAG_MS after our own successful create/delete we trust what we just did over
 *     what hass.states says. After that window hass.states wins again, so a Home Assistant
 *     restart (which removes scenes) is noticed.
 */
export const STATE_LAG_MS = 15_000;

interface Recent {
  kind: "created" | "deleted";
  at: number;
}

const inflight = new Set<string>();
const recent = new Map<string, Recent>();
let nowMs: () => number = () => Date.now();

/** Test hooks. */
export function _setPlanClock(fn: () => number): void {
  nowMs = fn;
}
export function _resetPlanState(): void {
  inflight.clear();
  recent.clear();
  nowMs = () => Date.now();
}

/** Does the snapshot scene exist, as best we can tell right now? */
export function snapshotKnown(hass: Hass, h: HolidayCfg): boolean {
  const e = snapshotSceneEntity(h);
  const r = recent.get(e);
  const seen = hass.states[e] !== undefined;
  if (r) {
    if (nowMs() - r.at < STATE_LAG_MS) return r.kind === "created";
    recent.delete(e);
  }
  return seen;
}

/** True when WE deleted this holiday's snapshot a moment ago and hass.states may still show it. */
function justReverted(h: HolidayCfg): boolean {
  const r = recent.get(snapshotSceneEntity(h));
  return r !== undefined && r.kind === "deleted" && nowMs() - r.at < STATE_LAG_MS;
}

function remember(h: HolidayCfg, kind: Recent["kind"]): void {
  recent.set(snapshotSceneEntity(h), { kind, at: nowMs() });
}

/** One action at a time per holiday. A second request while one runs is ignored, not queued. */
async function withLock(h: HolidayCfg, label: string, fn: () => Promise<StepResult[]>): Promise<StepResult[]> {
  if (inflight.has(h.id)) {
    return [{ label, entity: "", ok: false, warn: true, message: `another action for ${h.name} is still running; this one was ignored` }];
  }
  inflight.add(h.id);
  try {
    return await fn();
  } finally {
    inflight.delete(h.id);
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export interface Plan {
  steps: PlanStep[];
  /** Entities that need no call (behavior none, or unsupported for the domain), and notes. */
  skipped: StepResult[];
}

/**
 * Domains that go into the snapshot scene. media_player is deliberately NOT here:
 * restoring a media player through a scene replays state, volume and source but cannot
 * put a Music Assistant queue back, and a half-restored player is worse than a clearly
 * documented "revert stops the speakers and leaves the volume alone". Speakers (and any
 * media_player listed as a device) are therefore never snapshotted.
 */
export const SNAPSHOT_DOMAINS: readonly string[] = ["light", "switch", "input_boolean"];

export function snapshotEntities(h: HolidayCfg): string[] {
  const out = new Set<string>();
  for (const d of h.devices) {
    if (d.behavior === "none") continue;
    const dom = entityDomain(d.entity);
    if (dom && SNAPSHOT_DOMAINS.includes(dom)) out.add(d.entity);
  }
  return [...out];
}

/** True when revert mode is "snapshot" and there is something that would be snapshotted. */
export function usesSnapshot(h: HolidayCfg): boolean {
  return h.revert.mode === "snapshot" && snapshotEntities(h).length > 0;
}

export const LOST_SNAPSHOT_MESSAGE =
  "Snapshot lost: Home Assistant restarted or scenes were reloaded since activation (or this holiday was never activated). Nothing was changed and the music was left playing. Set the lights back by hand. (If you did not use Revert before, the generated revert automation sends a notification about this.)";

/** Shown instead of activating when the lights already look like the holiday but no snapshot exists. */
export function lostSnapshotRiskMessage(h: HolidayCfg): string {
  return `${h.name} already looks activated, but its snapshot is gone (Home Assistant probably restarted since it was activated). Nothing was changed. If you go on, the lights as they are now are recorded as "normal", so Revert will NOT be able to restore your real normal lights. Choose "Keep current as normal" to go on, or Cancel.`;
}

/** Colour channels may differ a little between what we send and what a light reports back. */
const RGB_TOLERANCE = 12;
const BRIGHTNESS_TOLERANCE_PCT = 8;

/**
 * Do the lights, switches and booleans that would be snapshotted already look like the
 * holiday (activate was run before)? True only when every entity we can see matches what
 * Activate would set and at least one of them is meant to be on. Entities that are not
 * visible are ignored. UNVERIFIED on real hardware: reported rgb_color and brightness can
 * round differently, hence the tolerances. A false positive only costs one extra question.
 */
export function looksActivated(hass: Hass, h: HolidayCfg): boolean {
  const snap = new Set(snapshotEntities(h));
  let judged = 0;
  let anyOn = false;
  for (const d of h.devices) {
    if (d.behavior !== "on" && d.behavior !== "off") continue;
    if (!snap.has(d.entity)) continue;
    const st = hass.states[d.entity];
    if (!st) continue;
    if (st.state !== d.behavior) return false;
    judged++;
    if (d.behavior !== "on") continue;
    anyOn = true;
    if (entityDomain(d.entity) !== "light") continue;
    const a = st.attributes;
    if (d.color) {
      const want = hexToRgb(d.color);
      const got = a.rgb_color;
      if (!Array.isArray(got) || got.length < 3 || want.some((w, i) => Math.abs(Number(got[i]) - w) > RGB_TOLERANCE)) return false;
    }
    if (d.brightness !== undefined) {
      const b = Number(a.brightness);
      if (!Number.isFinite(b) || Math.abs((b / 255) * 100 - d.brightness) > BRIGHTNESS_TOLERANCE_PCT) return false;
    }
    if (d.effect && a.effect !== d.effect) return false;
  }
  return judged > 0 && anyOn;
}

/** Device steps plus (for snapshot revert mode) the snapshot step first. */
export function buildDevicePlan(h: HolidayCfg, opts: { snapshot: boolean }): Plan {
  const steps: PlanStep[] = [];
  const skipped: StepResult[] = [];
  const snap = snapshotEntities(h);
  if (opts.snapshot && h.revert.mode === "snapshot" && snap.length > 0) {
    steps.push({
      label: "Snapshot current state",
      entity: snapshotSceneEntity(h),
      domain: "scene",
      service: "create",
      data: { scene_id: snapshotSceneId(h), snapshot_entities: snap },
    });
  }
  for (const d of h.devices) {
    const dom = entityDomain(d.entity) ?? "";
    const skip = (message: string): void => {
      skipped.push({ label: d.entity, entity: d.entity, ok: true, message });
    };
    if (d.behavior === "none") {
      skip("no change");
      continue;
    }
    if (d.behavior === "scene") {
      if (d.scene) {
        steps.push({
          label: d.entity,
          entity: d.entity,
          domain: "scene",
          service: "turn_on",
          data: {},
          target: { entity_id: d.scene },
        });
      } else skip("no scene chosen");
      continue;
    }
    // "look" is resolved by the app before planning; if it ever arrives unresolved, treat it as plain "on".
    const on = d.behavior === "on" || d.behavior === "look";
    if (dom === "scene") {
      if (on) steps.push({ label: d.entity, entity: d.entity, domain: "scene", service: "turn_on", data: {}, target: { entity_id: d.entity } });
      else skip("scenes cannot be turned off");
      continue;
    }
    if (dom === "script") {
      if (on) steps.push({ label: d.entity, entity: d.entity, domain: "script", service: "turn_on", data: {}, target: { entity_id: d.entity } });
      else skip("scripts cannot be turned off");
      continue;
    }
    if (dom === "input_button") {
      if (on) steps.push({ label: d.entity, entity: d.entity, domain: "input_button", service: "press", data: {}, target: { entity_id: d.entity } });
      else skip("buttons cannot be turned off");
      continue;
    }
    const data: Record<string, unknown> = {};
    if (on && dom === "light") {
      if (d.color) data.rgb_color = hexToRgb(d.color);
      if (d.brightness !== undefined) data.brightness_pct = d.brightness;
      if (d.effect && hasBraces(d.effect)) {
        skipped.push({ label: `${d.entity} effect`, entity: d.entity, ok: false, warn: true, message: "effect ignored: it contains template characters" });
      } else if (d.effect) data.effect = d.effect;
    }
    steps.push({
      label: d.entity,
      entity: d.entity,
      domain: dom,
      service: on ? "turn_on" : "turn_off",
      data,
      target: { entity_id: d.entity },
    });
  }
  return { steps, skipped };
}

/**
 * Music steps per speaker: volume, play playlist, then shuffle.
 *
 * play_media has no shuffle field (docs read 2026-11-29: media_id, media_type, enqueue,
 * radio_mode, announce, ...). Shuffle is the standard media_player.shuffle_set, sent AFTER
 * play_media so a queue exists to apply it to, and only when play_media succeeded: a
 * failed play must not flip shuffle on whatever the speaker was already playing.
 * UNVERIFIED on a live Music Assistant: whether it re-shuffles a freshly replaced queue.
 */
export function buildMusicPlan(h: HolidayCfg): Plan {
  const steps: PlanStep[] = [];
  const skipped: StepResult[] = [];
  if (h.speakers.length === 0) {
    skipped.push({ label: "Music", entity: "", ok: false, message: "no speakers configured" });
    return { steps, skipped };
  }
  if (!h.playlist) {
    skipped.push({ label: "Music", entity: "", ok: false, message: "no playlist chosen" });
    return { steps, skipped };
  }
  if (!isSafeMediaUri(h.playlist.uri)) {
    skipped.push({ label: "Music", entity: "", ok: false, message: "playlist not used: its id is not a safe provider://... media id" });
    return { steps, skipped };
  }
  for (const s of h.speakers) {
    const t = { entity_id: s.entity };
    if (s.volume !== undefined) {
      steps.push({ label: `${s.entity} volume`, entity: s.entity, domain: "media_player", service: "volume_set", data: { volume_level: s.volume / 100 }, target: t });
    }
    steps.push({
      label: `${s.entity} play`,
      entity: s.entity,
      domain: "music_assistant",
      service: "play_media",
      data: { media_id: h.playlist.uri, media_type: "playlist", enqueue: "replace" },
      target: t,
    });
    if (s.shuffle !== undefined) {
      steps.push({
        label: `${s.entity} shuffle`,
        entity: s.entity,
        domain: "media_player",
        service: "shuffle_set",
        data: { shuffle: s.shuffle },
        target: t,
        requires: `${s.entity} play`,
      });
    }
  }
  return { steps, skipped };
}

/**
 * Revert steps. In snapshot mode the snapshot is checked FIRST: when it is gone the plan
 * does nothing at all (no music stop either) and says so, instead of stopping the music
 * and leaving the lights half-handled.
 */
export function buildRevertPlan(h: HolidayCfg, snapshotExists: boolean): Plan {
  const steps: PlanStep[] = [];
  const skipped: StepResult[] = [];
  const needSnap = usesSnapshot(h);
  if (needSnap && !snapshotExists) {
    skipped.push({ label: "Restore snapshot", entity: snapshotSceneEntity(h), ok: false, message: LOST_SNAPSHOT_MESSAGE });
    return { steps, skipped };
  }
  if (h.revert.stop_music) {
    for (const s of h.speakers) {
      steps.push({ label: `${s.entity} stop`, entity: s.entity, domain: "media_player", service: "media_stop", data: {}, target: { entity_id: s.entity } });
    }
  }
  if (needSnap) {
    steps.push({ label: "Restore snapshot", entity: snapshotSceneEntity(h), domain: "scene", service: "turn_on", data: {}, target: { entity_id: snapshotSceneEntity(h) } });
    steps.push({ label: "Discard snapshot", entity: snapshotSceneEntity(h), domain: "scene", service: "delete", data: {}, target: { entity_id: snapshotSceneEntity(h) }, requires: "Restore snapshot" });
  } else if (h.revert.mode === "snapshot") {
    skipped.push({ label: "Restore snapshot", entity: "", ok: true, message: "nothing to restore (no lights, switches or input_booleans are set to change)" });
  } else if (h.revert.mode === "script" && h.revert.script) {
    steps.push({ label: h.revert.script, entity: h.revert.script, domain: "script", service: "turn_on", data: {}, target: { entity_id: h.revert.script } });
  }
  return { steps, skipped };
}

function errText(e: unknown): string {
  const m = e instanceof Error ? e.message : typeof e === "string" ? e : (e as { message?: unknown } | null)?.message;
  return clip(String(m ?? "unknown error"), 200);
}

export function isAllowedStep(s: PlanStep): boolean {
  const svcs = SERVICE_ALLOWLIST[s.domain];
  return svcs !== undefined && svcs.includes(s.service);
}

/** Run steps in order. A failing step is recorded and never stops the others. */
export async function executeSteps(hass: Hass, steps: readonly PlanStep[]): Promise<StepResult[]> {
  const out: StepResult[] = [];
  const failed = new Set<string>();
  for (const s of steps) {
    if (s.requires && failed.has(s.requires)) {
      failed.add(s.label);
      out.push({ label: s.label, entity: s.entity, ok: false, warn: true, message: `skipped: "${s.requires}" did not succeed` });
      continue;
    }
    if (hasBraces(s.data) || hasBraces(s.target)) {
      failed.add(s.label);
      out.push({ label: s.label, entity: s.entity, ok: false, message: "blocked: template characters ({ or }) are never sent to Home Assistant" });
      continue;
    }
    if (!isAllowedStep(s)) {
      failed.add(s.label);
      out.push({ label: s.label, entity: s.entity, ok: false, message: `blocked: ${s.domain}.${s.service} is not allowlisted` });
      continue;
    }
    try {
      await hass.callService(s.domain, s.service, s.data, s.target);
      out.push({ label: s.label, entity: s.entity, ok: true, message: `${s.domain}.${s.service} ok` });
    } catch (e) {
      failed.add(s.label);
      out.push({ label: s.label, entity: s.entity, ok: false, message: errText(e) });
    }
  }
  return out;
}

export interface ActivateOpts {
  music: boolean;
  /**
   * The user saw lostSnapshotRiskMessage and chose to record the CURRENT look as "normal".
   * Without it, activating over a lights-already-holiday state with no snapshot does nothing.
   */
  keepCurrentAsNormal?: boolean;
}

export async function runActivate(hass: Hass, h: HolidayCfg, opts: ActivateOpts): Promise<StepResult[]> {
  return withLock(h, "Activate", () => activateCore(hass, h, opts));
}

async function activateCore(hass: Hass, h: HolidayCfg, opts: ActivateOpts): Promise<StepResult[]> {
  const results: StepResult[] = [];
  const snapshotWanted = usesSnapshot(h);
  const alreadySnapshotted = snapshotWanted && snapshotKnown(hass, h);
  if (snapshotWanted && !alreadySnapshotted && !opts.keepCurrentAsNormal && looksActivated(hass, h)) {
    // No snapshot, yet the lights already look like the holiday: a restart wiped the snapshot
    // mid-season. Snapshotting now would silently record the holiday look as "normal".
    return [{ label: "Activate", entity: snapshotSceneEntity(h), ok: false, warn: true, code: "lost-snapshot-risk", message: lostSnapshotRiskMessage(h) }];
  }
  const dev = buildDevicePlan(h, { snapshot: snapshotWanted && !alreadySnapshotted });
  if (alreadySnapshotted) {
    results.push({ label: "Snapshot", entity: snapshotSceneEntity(h), ok: true, message: "already active; original snapshot kept" });
  }
  if (dev.steps.length === 0) {
    results.push({
      label: "Activate",
      entity: "",
      ok: false,
      warn: true,
      message: h.devices.length === 0 ? "No devices configured" : 'No device changes (every device is set to "no change")',
    });
    results.push(...dev.skipped);
    if (opts.music) results.push(...(await musicCore(hass, h)));
    return results;
  }
  // The snapshot step (if any) is first. If it fails we stop: activating without
  // a way back would silently break Revert.
  const first = dev.steps[0];
  if (first && first.service === "create") {
    const r = await executeSteps(hass, [first]);
    results.push(...r);
    if (r.some((x) => !x.ok)) {
      results.push({ label: "Activation", entity: "", ok: false, message: "stopped: could not snapshot, so nothing was changed" });
      return results;
    }
    remember(h, "created");
    results.push(...(await executeSteps(hass, dev.steps.slice(1))));
  } else {
    results.push(...(await executeSteps(hass, dev.steps)));
  }
  results.push(...dev.skipped);
  if (opts.music) results.push(...(await musicCore(hass, h)));
  return results;
}

async function musicCore(hass: Hass, h: HolidayCfg): Promise<StepResult[]> {
  const plan = buildMusicPlan(h);
  const r = await executeSteps(hass, plan.steps);
  // Fail soft: a missing Music Assistant only produces failed music rows.
  return [...r, ...plan.skipped];
}

export async function runMusic(hass: Hass, h: HolidayCfg): Promise<StepResult[]> {
  return withLock(h, "Music", () => musicCore(hass, h));
}

export async function runRevert(hass: Hass, h: HolidayCfg): Promise<StepResult[]> {
  return withLock(h, "Revert", async () => {
    if (usesSnapshot(h) && justReverted(h)) return [{ label: "Revert", entity: snapshotSceneEntity(h), ok: true, message: "already reverted a moment ago; nothing more to do" }];
    const plan = buildRevertPlan(h, snapshotKnown(hass, h));
    if (plan.steps.length === 0 && plan.skipped.every((s) => s.ok)) {
      return [{ label: "Revert", entity: "", ok: false, warn: true, message: "No devices configured" }, ...plan.skipped];
    }
    const r = await executeSteps(hass, plan.steps);
    if (r.some((x) => x.label === "Discard snapshot" && x.ok)) remember(h, "deleted");
    return [...r, ...plan.skipped];
  });
}

/** One plain line for the status area / toast. */
export function summarize(label: string, res: readonly StepResult[]): string {
  const bad = res.filter((r) => !r.ok);
  if (bad.length === 0) return `${label}: done.`;
  const failures = bad.filter((r) => !r.warn);
  if (failures.length === 0 && res.every((r) => !r.ok || r.warn)) return `${label}: ${bad.map((r) => r.message).join("; ")}.`;
  const first = bad[0];
  const tail = bad.length === 1 && first ? ` ${first.message}` : "";
  return `${label}: finished with ${bad.length} problem${bad.length === 1 ? "" : "s"}.${tail}`;
}

/** Number of distinct entities an action would touch (for the bulk confirmation). */
export function targetCount(h: HolidayCfg, kind: "activate" | "music" | "revert", withMusic = false): number {
  const set = new Set<string>();
  if (kind === "activate") for (const d of h.devices) if (d.behavior !== "none") set.add(d.entity);
  if (kind === "music" || (kind === "activate" && withMusic)) for (const s of h.speakers) set.add(s.entity);
  if (kind === "revert") {
    if (usesSnapshot(h)) for (const e of snapshotEntities(h)) set.add(e);
    if (h.revert.mode === "script" && h.revert.script) set.add(h.revert.script);
    if (h.revert.stop_music) for (const s of h.speakers) set.add(s.entity);
  }
  return set.size;
}

export function needsConfirm(threshold: number, count: number): boolean {
  if (count === 0) return false;
  return threshold === 0 ? true : count >= threshold;
}

/**
 * Domains whose effect cannot be read from the entity id: a script or a button press can
 * run any automation. These always ask for confirmation, whatever the threshold says.
 * switch.* and scene.* are NOT in this list on purpose: the user picked them by name and
 * they are covered by the threshold and, for shared configs, by the imported flag.
 */
export const ALWAYS_CONFIRM_DOMAINS: readonly string[] = ["script", "input_button"];

export function opaqueEntities(h: HolidayCfg, kind: "activate" | "music" | "revert"): string[] {
  const out = new Set<string>();
  if (kind === "activate") {
    for (const d of h.devices) {
      if (d.behavior !== "on") continue;
      const dom = entityDomain(d.entity);
      if (dom && ALWAYS_CONFIRM_DOMAINS.includes(dom)) out.add(d.entity);
    }
  }
  if (kind === "revert" && h.revert.mode === "script" && h.revert.script) out.add(h.revert.script);
  return [...out];
}

export interface ConfirmInfo {
  needed: boolean;
  count: number;
  reasons: string[];
}

/** Single source of truth for "does this action need an explicit Confirm click?". */
export function confirmInfo(threshold: number, h: HolidayCfg, kind: "activate" | "music" | "revert", withMusic = false): ConfirmInfo {
  const count = targetCount(h, kind, withMusic);
  const reasons: string[] = [];
  if (count === 0) return { needed: false, count, reasons };
  if (needsConfirm(threshold, count)) reasons.push(threshold === 0 ? "confirmation is always on" : `it touches ${count} entities (threshold ${threshold})`);
  const opaque = opaqueEntities(h, kind);
  if (opaque.length > 0) reasons.push(`it runs ${opaque.join(", ")}, and scripts and buttons can do anything`);
  if (h.imported) reasons.push("this holiday came from an imported file");
  return { needed: reasons.length > 0, count, reasons };
}

/** Human-readable lines describing what a holiday's config will touch (import preview). */
export function touchLines(h: HolidayCfg): string[] {
  const lines: string[] = [];
  for (const d of h.devices) {
    if (d.behavior === "none") continue;
    const dom = entityDomain(d.entity);
    if (d.behavior === "scene") lines.push(`${d.entity}: runs scene ${d.scene ?? "(none)"}`);
    else if (dom === "script") lines.push(`${d.entity}: ${d.behavior === "on" ? "RUNS this script" : "no call (off)"}`);
    else if (dom === "input_button") lines.push(`${d.entity}: ${d.behavior === "on" ? "PRESSES this button" : "no call (off)"}`);
    else if (dom === "scene") lines.push(`${d.entity}: ${d.behavior === "on" ? "activates this scene" : "no call (off)"}`);
    else lines.push(`${d.entity}: turn ${d.behavior}`);
  }
  for (const s of h.speakers) lines.push(`${s.entity}: music${s.volume !== undefined ? `, volume ${s.volume}%` : ""}${h.revert.stop_music ? ", stopped on revert" : ""}`);
  if (h.revert.mode === "script" && h.revert.script) lines.push(`${h.revert.script}: RUNS this script on revert`);
  return lines;
}

export function describeTouches(cfg: CardConfig): Array<{ holiday: string; lines: string[] }> {
  return cfg.holidays.map((hol) => ({ holiday: `${hol.emoji} ${hol.name}`, lines: touchLines(hol) })).filter((x) => x.lines.length > 0);
}
