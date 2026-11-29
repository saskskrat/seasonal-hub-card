import { isValidHolidayId, LIMITS } from "./config";
import { isoDate, rangesStartingIn } from "./holidays";
import { buildDevicePlan, buildMusicPlan, buildRevertPlan, snapshotSceneEntity, usesSnapshot } from "./plan";
import { hasBraces, stripBraces } from "./text";
import type { HolidayCfg, PlanStep } from "./types";
import { commentSafe, toYaml } from "./yaml";

const DAY = 86_400_000;

/**
 * Only for the LAST baked-in season, which has no later season to bound its revert window:
 * revert stays possible this many days after it ended. Every other revert window runs until
 * the day before the next season starts, so a Home Assistant outage of any length still
 * ends in a revert.
 */
export const LAST_SEASON_REVERT_DAYS = 365;

/** Minutes between holidays' scheduled times: slot n activates n minutes after slot 0. */
export const STAGGER_MINUTES = 1;
/** Seconds between holidays for runs started by Home Assistant start or the hourly retry. */
export const STAGGER_SECONDS = 20;
/** Highest slot. Revert runs in the reverse of activation order, so a later holiday gives devices back first. */
export const MAX_SLOT = LIMITS.maxHolidays - 1;

export interface DateRange {
  /** ISO dates, both inclusive. */
  from: string;
  to: string;
}

export interface RevertRange extends DateRange {
  /** First day of the season this revert window belongs to. */
  seasonStart: string;
}

/** Season ranges (first day to last day) for the next `years` years. */
export function seasonRanges(h: HolidayCfg, fromYear: number, years = 5): DateRange[] {
  const out: DateRange[] = [];
  for (let y = fromYear; y < fromYear + years; y++) {
    for (const r of rangesStartingIn(h.window, y)) out.push({ from: isoDate(r.start), to: isoDate(r.end) });
  }
  return out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/**
 * Revert windows: from the day after a season ends until the day before the next one starts
 * (or LAST_SEASON_REVERT_DAYS after the last one). There is no short catch-up cap.
 */
export function revertRanges(seasons: readonly DateRange[]): RevertRange[] {
  return seasons.map((r, i) => {
    const end = Date.parse(`${r.to}T00:00:00Z`);
    const from = isoDate(new Date(end + DAY));
    const next = seasons[i + 1];
    const upper = next ? Date.parse(`${next.from}T00:00:00Z`) - DAY : end + LAST_SEASON_REVERT_DAYS * DAY;
    const to = isoDate(new Date(Math.max(upper, end + DAY)));
    return { from, to, seasonStart: r.from };
  });
}

/**
 * The seasons to bake in, as of `now`: last year's too (a window that wraps the new year is
 * still running in January), dropping any whose revert window is already over.
 */
export function scheduleFor(h: HolidayCfg, now: Date, years = 5): { seasons: DateRange[]; reverts: RevertRange[] } {
  const all = seasonRanges(h, now.getFullYear() - 1, years + 1);
  const reverts = revertRanges(all);
  const today = isoDate(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
  const keep = all.map((_, i) => i).filter((i) => (reverts[i] as RevertRange).to >= today);
  return { seasons: keep.map((i) => all[i] as DateRange), reverts: keep.map((i) => reverts[i] as RevertRange) };
}

/**
 * Continue past a failing step, unless a later step in the same batch requires it (then a
 * failure must stop that chain: the shuffle must not run when its play call failed).
 */
function actionOf(s: PlanStep, continueOnError = true): Record<string, unknown> {
  if (hasBraces(s.data) || hasBraces(s.target)) throw new Error(`step ${s.label} carries template characters`);
  const a: Record<string, unknown> = { action: `${s.domain}.${s.service}` };
  if (s.target) a.target = s.target;
  if (Object.keys(s.data).length > 0) a.data = s.data;
  if (continueOnError) a.continue_on_error = true; // one failing device must not stop the rest
  return a;
}

const sceneList = "(states.scene | map(attribute='entity_id') | list)";

/**
 * Does the snapshot scene exist? states('scene.x') cannot tell: it returns "unknown" both
 * for a missing entity and for a scene that exists but was never activated (which is what
 * scene.create makes). Iterating states.scene (documented on the `states` template page)
 * checks existence, and mirrors the card's own `hass.states[...] !== undefined` guard.
 */
function snapshotExistsTemplate(h: HolidayCfg, want: boolean): Record<string, unknown> {
  const e = snapshotSceneEntity(h);
  return { condition: "template", value_template: `{{ '${e}' ${want ? "in" : "not in"} ${sceneList} }}` };
}

const ids = (h: HolidayCfg): { activate: string; marker: string; revert: string; event: string } => ({
  activate: `seasonal_hub_${h.id}_activate`,
  marker: `seasonal_hub_${h.id}_marker`,
  revert: `seasonal_hub_${h.id}_revert`,
  event: `seasonal_hub_${h.id}_activated`,
});

/**
 * "Was this holiday activated this season?" is answered by the last_triggered of a tiny
 * marker automation that only an activation that REALLY got its snapshot can trigger (it
 * fires an event after the snapshot exists). A failed activation therefore leaves the guard
 * untouched and is retried, and the answer survives a Home Assistant restart (last_triggered
 * is restored), which the snapshot scene does not. The marker is found by its automation
 * `id` attribute. UNVERIFIED against a live Home Assistant.
 */
function markerLookup(markerId: string): string {
  return (
    `{% set mk = states.automation | selectattr('attributes.id','eq','${markerId}') | list %}` +
    "{% set mlt = mk[0].attributes.last_triggered if mk else none %}"
  );
}

const TODAY = "{% set t = now().strftime('%Y-%m-%d') %}";
const D = (v: string): string => `as_local(${v}).strftime('%Y-%m-%d')`;

/** Activate: inside a season and not yet activated in that season (marker older than its start). */
export function activateCondition(seasons: readonly DateRange[], markerId: string): Record<string, unknown> {
  const list = seasons.map((r) => `['${r.from}','${r.to}']`).join(",");
  const tpl =
    TODAY +
    markerLookup(markerId) +
    "{% set ns = namespace(ok=false) %}" +
    `{% for p in [${list}] %}` +
    `{% if p[0] <= t <= p[1] and (mlt is none or ${D("mlt")} < p[0]) %}{% set ns.ok = true %}{% endif %}` +
    "{% endfor %}{{ ns.ok }}";
  return { condition: "template", value_template: tpl };
}

/**
 * Revert: inside a revert window of a season that WAS activated (marker at or after the
 * season start) and either the snapshot still exists (work to do, so it is retried on every
 * trigger until a restore succeeds and deletes it) or this automation has not yet run in the
 * window (so a lost snapshot is reported once, not every hour).
 */
export function revertCondition(reverts: readonly RevertRange[], markerId: string, snapEntity: string | null): Record<string, unknown> {
  const list = reverts.map((r) => `['${r.from}','${r.to}','${r.seasonStart}']`).join(",");
  const snap = snapEntity ? `{% set snap = '${snapEntity}' in ${sceneList} %}` : "{% set snap = false %}";
  const tpl =
    TODAY +
    markerLookup(markerId) +
    snap +
    "{% set lt = this.attributes.last_triggered %}" +
    "{% set ns = namespace(ok=false) %}" +
    `{% for p in [${list}] %}` +
    `{% if p[0] <= t <= p[1] and mlt is not none and ${D("mlt")} >= p[2] and (snap or lt is none or ${D("lt")} < p[0]) %}{% set ns.ok = true %}{% endif %}` +
    "{% endfor %}{{ ns.ok }}";
  return { condition: "template", value_template: tpl };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** atTime plus whole minutes, clamped to the end of the day (a stagger never crosses midnight). */
export function shiftTime(atTime: string, minutes: number): string {
  const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(atTime);
  if (!m) return atTime;
  const total = Math.min(23 * 60 + 59, Number(m[1]) * 60 + Number(m[2]) + minutes);
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}:${m[3]}`;
}

function notify(id: string, title: string, message: string): Record<string, unknown> {
  return { action: "persistent_notification.create", data: { title: `Seasonal Hub: ${title}`, message, notification_id: id } };
}

/** Per speaker one sequence, all in `parallel`: a failed play skips ITS shuffle but no other speaker. */
function musicActions(h: HolidayCfg): Record<string, unknown>[] {
  const steps = buildMusicPlan(h).steps;
  if (steps.length === 0) return [];
  const byEntity = new Map<string, PlanStep[]>();
  for (const s of steps) byEntity.set(s.entity, [...(byEntity.get(s.entity) ?? []), s]);
  const branches = [...byEntity.values()].map((list) => ({
    sequence: list.map((s) => actionOf(s, !list.some((x) => x.requires === s.label))),
  }));
  return [{ parallel: branches }];
}

function staggerDelay(seconds: number): Record<string, unknown>[] {
  if (seconds <= 0) return [];
  // Only runs started by Home Assistant start or the hourly retry wait; the scheduled time is already offset.
  return [{ delay: { hours: 0, minutes: Math.floor(seconds / 60), seconds: seconds % 60, milliseconds: 0 }, enabled: "{{ trigger.id != 'sched' }}" }];
}

/**
 * Returns YAML for three automations per holiday: activate, a marker that records a
 * successful activation, and revert. Dates are baked in for the next 5 years because
 * moveable holidays (Easter, Thanksgiving) cannot be expressed as a simple trigger;
 * regenerate every few years. `slot` is the holiday's position in the card config: holidays
 * that share a start time are staggered by slot, and revert runs in the opposite order.
 */
export function buildAutomationYaml(h: HolidayCfg, now: Date, atTime = "07:00:00", slot = 0): string {
  if (!isValidHolidayId(h.id)) throw new Error("invalid holiday id");
  const sl = Math.max(0, Math.min(MAX_SLOT, Math.floor(slot)));
  const name = stripBraces(h.name);
  const { seasons, reverts } = scheduleFor(h, now);
  const id = ids(h);
  const snapEntity = snapshotSceneEntity(h);
  const device = buildDevicePlan(h, { snapshot: true }).steps;
  const snapStep = device.find((s) => s.service === "create");
  const deviceSteps = device.filter((s) => s !== snapStep);
  const musicSteps = h.music_on_activate ? musicActions(h) : [];
  const useSnap = usesSnapshot(h);
  const markEvent = { event: id.event };

  const activate: Record<string, unknown>[] = [...staggerDelay(sl * STAGGER_SECONDS)];
  if (snapStep && useSnap) {
    // The card (or an earlier run) already took the snapshot: adopt it, never overwrite it.
    activate.push({ if: [snapshotExistsTemplate(h, true)], then: [markEvent, { stop: "A snapshot already exists; nothing to do." }] });
    // continue_on_error so a failed create reaches the check below and is REPORTED. scene.create
    // can also finish without creating anything (HA skips missing entities, refuses an empty scene).
    activate.push(actionOf(snapStep));
    activate.push({
      if: [snapshotExistsTemplate(h, false)],
      then: [
        notify(id.activate, `${name} activation`, `Could not take the snapshot for ${name}, so no light was changed. Home Assistant tries again at the next hourly check during the season.`),
        { stop: "Snapshot failed; no light was changed.", error: true },
      ],
    });
  }
  // Mark the season as activated only now that the snapshot is real; before, a failure left the guard alone.
  activate.push(markEvent);
  activate.push({ action: "persistent_notification.dismiss", data: { notification_id: id.activate }, continue_on_error: true });
  activate.push(...deviceSteps.map((s) => actionOf(s)), ...musicSteps);

  const revertPlan = buildRevertPlan(h, true).steps;
  const dismiss = { action: "persistent_notification.dismiss", data: { notification_id: id.revert }, continue_on_error: true };
  const dismissActive = { action: "persistent_notification.dismiss", data: { notification_id: `seasonal_hub_${h.id}_active` }, continue_on_error: true };
  const revert: Record<string, unknown>[] = [...staggerDelay((MAX_SLOT - sl) * STAGGER_SECONDS)];
  if (useSnap) {
    const stops = revertPlan.filter((s) => s.service === "media_stop").map((s) => actionOf(s));
    revert.push({
      if: [snapshotExistsTemplate(h, true)],
      then: [
        ...stops,
        // Restore: continue_on_error so a failure reaches the check below, which reports it. The snapshot is
        // deleted only after a restore actually happened, and a failed one is retried by the next trigger
        // because the revert guard keeps passing while the snapshot exists.
        actionOf(revertPlan.find((s) => s.label === "Restore snapshot") as PlanStep),
        {
          if: [{ condition: "template", value_template: `{{ states('${snapEntity}') not in ['unknown','unavailable'] }}` }],
          then: [actionOf(revertPlan.find((s) => s.label === "Discard snapshot") as PlanStep), dismiss, dismissActive],
          else: [
            notify(
              id.revert,
              `${name} revert`,
              `Restoring the snapshot for ${name} failed. Home Assistant tries again at the next hourly check. If Home Assistant restarts first, the snapshot is lost and the lights must be set back by hand.`,
            ),
          ],
        },
      ],
      else: [
        notify(
          id.revert,
          `${name} revert`,
          `The snapshot for ${name} is gone, so nothing was restored and the music was left playing. Home Assistant restarted or scenes were reloaded since the season started (if you already pressed Revert on the card, ignore this). Set the lights back by hand.`,
        ),
        dismissActive,
      ],
    });
  } else {
    revert.push(...revertPlan.map((s) => actionOf(s)), dismiss, dismissActive);
  }

  const late = [
    { trigger: "homeassistant", event: "start", id: "late" },
    { trigger: "time_pattern", minutes: "37", id: "late" },
  ];
  const autos: Record<string, unknown>[] = [
    {
      alias: `Seasonal Hub: ${name} - activate`,
      id: id.activate,
      description: "Generated by Seasonal Hub Card. Runs during the season until it succeeds once, including after a Home Assistant restart.",
      mode: "single",
      triggers: [{ trigger: "time", at: shiftTime(atTime, sl * STAGGER_MINUTES), id: "sched" }, ...late],
      conditions: [activateCondition(seasons, id.marker)],
      actions: activate,
    },
    {
      alias: `Seasonal Hub: ${name} - season marker`,
      id: id.marker,
      description: "Generated by Seasonal Hub Card. Do not edit or disable: its last run time is how the other two know this season was activated.",
      mode: "single",
      triggers: [{ trigger: "event", event_type: id.event }],
      actions: [notify(`seasonal_hub_${h.id}_active`, `${name} is active`, `${name} was activated and its snapshot taken. The revert automation restores it after the season.`)],
    },
    {
      alias: `Seasonal Hub: ${name} - revert`,
      id: id.revert,
      description: "Generated by Seasonal Hub Card. Runs after the season ends and keeps retrying until the lights are restored or the next season starts.",
      mode: "single",
      triggers: [{ trigger: "time", at: shiftTime(atTime, (MAX_SLOT - sl) * STAGGER_MINUTES), id: "sched" }, ...late],
      conditions: [revertCondition(reverts, id.marker, useSnap ? snapEntity : null)],
      actions: revert,
    },
  ];
  const y0 = now.getFullYear();
  const head =
    `# Seasonal Hub Card: ${commentSafe(name)}\n` +
    `# Paste ALL THREE into automations.yaml (it is a list), or create each item in the UI via "Edit in YAML".\n` +
    `# Season dates are baked in for ${y0}-${y0 + 4} (plus a season that is still running or not yet reverted); regenerate afterwards.\n` +
    `# Dates use Home Assistant's own time zone (now()). The automations also run on Home Assistant start and hourly at minute 37, so a missed ${atTime.slice(0, 5)} is caught up and a failed step is retried.\n` +
    `# Several holidays that start the same day: this one uses slot ${sl}. Activation is offset by ${STAGGER_MINUTES} minute per slot, revert runs in the opposite order.\n` +
    `# Not run against a live Home Assistant: check them in the UI before relying on them.\n`;
  return head + toYaml(autos) + "\n";
}
