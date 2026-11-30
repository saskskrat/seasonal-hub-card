import { applyLooks } from "../../src/looks";
import {
  buildDevicePlan,
  buildMusicPlan,
  buildRevertPlan,
  executeSteps,
  LOST_SNAPSHOT_MESSAGE,
  snapshotEntities,
  usesSnapshot,
} from "../../src/plan";
import type { Hass, HolidayCfg, PlanStep, StepResult } from "../../src/types";
import type { LastRun, SnapEntity, Store } from "./store";

/**
 * Activates and reverts one holiday. It reuses the card's tested plans (allowlist, template
 * guards, per-step isolation) and replaces only the snapshot: the card keeps it in a Home
 * Assistant scene, which a restart removes. The app keeps it on disk instead.
 */

const OFF_LIKE = new Set(["off"]);
const COLOR_MODES_HS = new Set(["hs"]);
const COLOR_MODES_RGB = new Set(["rgb", "rgbw", "rgbww"]);

export function captureSnapshot(hass: Hass, h: HolidayCfg): SnapEntity[] {
  const out: SnapEntity[] = [];
  for (const entity of snapshotEntities(h)) {
    const s = hass.states[entity];
    if (!s) continue;
    out.push({ entity, state: s.state, attributes: pickAttributes(s.attributes) });
  }
  return out;
}

function pickAttributes(a: Record<string, unknown>): Record<string, unknown> {
  const keep = ["brightness", "color_mode", "hs_color", "rgb_color", "color_temp_kelvin", "effect"];
  const o: Record<string, unknown> = {};
  for (const k of keep) if (a[k] !== undefined && a[k] !== null) o[k] = a[k];
  return o;
}

/** Steps that put a captured entity back. Unknown or unavailable entities are skipped with a note. */
export function restoreSteps(snap: readonly SnapEntity[]): { steps: PlanStep[]; skipped: StepResult[] } {
  const steps: PlanStep[] = [];
  const skipped: StepResult[] = [];
  for (const e of snap) {
    const domain = e.entity.split(".")[0] ?? "";
    const target = { entity_id: e.entity };
    if (e.state === "unavailable" || e.state === "unknown") {
      skipped.push({ label: `Restore ${e.entity}`, entity: e.entity, ok: true, warn: true, message: `was ${e.state}; left alone` });
      continue;
    }
    if (OFF_LIKE.has(e.state)) {
      steps.push({ label: `Restore ${e.entity}`, entity: e.entity, domain, service: "turn_off", data: {}, target });
      continue;
    }
    const data: Record<string, unknown> = {};
    if (domain === "light") {
      const a = e.attributes;
      if (typeof a.brightness === "number") data.brightness = a.brightness;
      const mode = typeof a.color_mode === "string" ? a.color_mode : "";
      if (COLOR_MODES_HS.has(mode) && Array.isArray(a.hs_color)) data.hs_color = a.hs_color;
      else if (COLOR_MODES_RGB.has(mode) && Array.isArray(a.rgb_color)) data.rgb_color = a.rgb_color;
      else if (mode === "color_temp" && typeof a.color_temp_kelvin === "number") data.color_temp_kelvin = a.color_temp_kelvin;
      if (typeof a.effect === "string" && a.effect !== "None" && a.effect !== "off") data.effect = a.effect;
    }
    steps.push({ label: `Restore ${e.entity}`, entity: e.entity, domain, service: "turn_on", data, target });
  }
  return { steps, skipped };
}

function line(r: StepResult): { label: string; ok: boolean; warn?: boolean; message: string } {
  const o: { label: string; ok: boolean; warn?: boolean; message: string } = { label: r.label, ok: r.ok, message: r.message };
  if (r.warn) o.warn = true;
  return o;
}

function okAll(rs: readonly StepResult[]): boolean {
  return rs.every((r) => r.ok || r.warn === true);
}

export class Engine {
  private locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly hass: Hass,
    private readonly store: Store,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The holiday as it will run now: "Holiday look" devices resolved against what each light can do. */
  private holiday(id: string): HolidayCfg | undefined {
    const h = this.store.effective().holidays.find((x) => x.id === id);
    return h ? applyLooks(h, (entity) => this.hass.states[entity]?.attributes) : undefined;
  }

  /** One action at a time per holiday. */
  private async serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.locks.set(id, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === run) this.locks.delete(id);
    }
  }

  private record(h: HolidayCfg, action: LastRun["action"], results: StepResult[]): LastRun {
    const failed = results.filter((r) => !r.ok && !r.warn).length;
    const last: LastRun = {
      at: this.clock().toISOString(),
      action,
      ok: failed === 0,
      summary: failed === 0 ? `${action} done (${results.length} steps)` : `${action}: ${failed} of ${results.length} steps failed`,
      results: results.map(line),
    };
    this.store.holiday(h.id).last = last;
    this.store.saveState();
    return last;
  }

  activate(id: string, opts: { music: boolean; manual?: boolean }): Promise<LastRun> {
    return this.serial(id, async () => {
      const h = this.holiday(id);
      if (!h) throw new Error(`unknown holiday ${id}`);
      const st = this.store.holiday(id);
      const results: StepResult[] = [];
      if (usesSnapshot(h)) {
        if (this.store.state.snapshots[id]) {
          results.push({ label: "Snapshot", entity: "", ok: true, message: "already active; original snapshot kept" });
        } else {
          const snap = captureSnapshot(this.hass, h);
          if (snap.length === 0) {
            results.push({ label: "Snapshot", entity: "", ok: false, message: "stopped: none of the lights or switches are known to Home Assistant, so nothing was changed" });
            return this.record(h, "activate", results);
          }
          this.store.state.snapshots[id] = snap;
          this.store.saveState();
          results.push({ label: "Snapshot", entity: "", ok: true, message: `saved ${snap.length} entities` });
        }
      }
      const dev = buildDevicePlan(h, { snapshot: false });
      if (dev.steps.length === 0) {
        results.push({ label: "Activate", entity: "", ok: false, warn: true, message: h.devices.length === 0 ? "No devices configured" : 'No device changes (every device is set to "no change")' });
      } else {
        results.push(...(await executeSteps(this.hass, dev.steps)));
      }
      results.push(...dev.skipped);
      if (opts.music) results.push(...(await this.musicSteps(h)));
      st.active = this.store.state.snapshots[id] !== undefined || results.some((r) => r.ok && !r.warn && r.label !== "Snapshot");
      // Started by hand (the panel or a card): the calendar must not undo it while the season is not running.
      st.manual = opts.manual === true;
      return this.record(h, "activate", results);
    });
  }

  music(id: string): Promise<LastRun> {
    return this.serial(id, async () => {
      const h = this.holiday(id);
      if (!h) throw new Error(`unknown holiday ${id}`);
      return this.record(h, "music", await this.musicSteps(h));
    });
  }

  private async musicSteps(h: HolidayCfg): Promise<StepResult[]> {
    const plan = buildMusicPlan(h);
    return [...(await executeSteps(this.hass, plan.steps)), ...plan.skipped];
  }

  revert(id: string): Promise<LastRun> {
    return this.serial(id, async () => {
      const h = this.holiday(id);
      if (!h) throw new Error(`unknown holiday ${id}`);
      const st = this.store.holiday(id);
      const results: StepResult[] = [];
      const snap = this.store.state.snapshots[id];
      if (usesSnapshot(h) && !snap) {
        results.push({ label: "Restore snapshot", entity: "", ok: false, message: LOST_SNAPSHOT_MESSAGE });
        st.active = false;
        return this.record(h, "revert", results);
      }
      const plan = buildRevertPlan(h, true);
      // The plan restores through a scene; the app restores from its own disk copy instead.
      const keep = plan.steps.filter((s) => s.label !== "Restore snapshot" && s.label !== "Discard snapshot");
      results.push(...(await executeSteps(this.hass, keep)));
      if (usesSnapshot(h) && snap) {
        const rs = restoreSteps(snap);
        const done = await executeSteps(this.hass, rs.steps);
        results.push(...done, ...rs.skipped);
        if (done.every((r) => r.ok)) {
          delete this.store.state.snapshots[id];
          results.push({ label: "Discard snapshot", entity: "", ok: true, message: "snapshot removed" });
        } else {
          results.push({ label: "Discard snapshot", entity: "", ok: false, warn: true, message: "kept, because some lights did not restore; revert again to retry" });
        }
      }
      results.push(...plan.skipped.filter((s) => s.label !== "Restore snapshot"));
      st.active = this.store.state.snapshots[id] !== undefined;
      st.manual = false;
      if (!usesSnapshot(h)) st.active = !okAll(results) ? st.active : false;
      return this.record(h, "revert", results);
    });
  }
}
