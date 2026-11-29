import { isRecord, isSafeMediaUri, isValidHolidayId, LIMITS, normDevice, normSpeaker } from "./config";
import { clip } from "./text";
import { BUILTIN_HOLIDAYS } from "./holidays";
import type { CardConfig, DeviceCfg, HolidayCfg, SpeakerCfg } from "./types";

/**
 * The visual editor works on a fully-defaulted model, but what it hands back to Home
 * Assistant must be the user's ORIGINAL config with only their changes applied:
 *  - unknown keys (visibility, grid_options, view_layout, ...) are kept,
 *  - defaults that were never written (for example the seven built-in holidays) are not
 *    expanded into the YAML unless the user changed something they belong to.
 */

/** Stable stringify (sorted keys, undefined dropped) used to compare config fragments. */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

const HOLIDAY_KEYS = ["id", "name", "emoji", "enabled", "window", "devices", "speakers", "playlist", "music_on_activate", "revert", "imported"];

function compactDevice(d: DeviceCfg): Record<string, unknown> {
  const o: Record<string, unknown> = { entity: d.entity, behavior: d.behavior };
  if (d.color) o.color = d.color;
  if (d.brightness !== undefined) o.brightness = d.brightness;
  if (d.effect) o.effect = d.effect;
  if (d.scene) o.scene = d.scene;
  return o;
}

function compactSpeaker(s: SpeakerCfg): Record<string, unknown> {
  const o: Record<string, unknown> = { entity: s.entity };
  if (s.volume !== undefined) o.volume = s.volume;
  if (s.shuffle !== undefined) o.shuffle = s.shuffle;
  return o;
}

/** A holiday as config YAML: only what differs from the defaults. */
export function compactHoliday(hol: HolidayCfg): Record<string, unknown> {
  const b = BUILTIN_HOLIDAYS.find((x) => x.id === hol.id);
  const c: Record<string, unknown> = { id: hol.id };
  if (!b || hol.name !== b.name) c.name = hol.name;
  if (!b || hol.emoji !== b.emoji) c.emoji = hol.emoji;
  if (!hol.enabled) c.enabled = false;
  if (!b || canon(hol.window) !== canon(b.window)) {
    c.window = hol.window.type === "fixed" ? { start: hol.window.start, end: hol.window.end } : { ...hol.window };
  }
  if (hol.devices.length > 0) c.devices = hol.devices.map(compactDevice);
  if (hol.speakers.length > 0) c.speakers = hol.speakers.map(compactSpeaker);
  if (hol.playlist) c.playlist = { ...hol.playlist };
  if (hol.music_on_activate) c.music_on_activate = true;
  if (hol.revert.mode !== "snapshot" || !hol.revert.stop_music || hol.revert.script) {
    const r: Record<string, unknown> = { mode: hol.revert.mode };
    if (hol.revert.script) r.script = hol.revert.script;
    r.stop_music = hol.revert.stop_music;
    c.revert = r;
  }
  if (hol.imported) c.imported = true;
  return c;
}

const SCALARS = ["title", "weather_entity", "music_assistant_entry", "confirm_threshold", "tap_action"] as const;

const DEVICE_KEYS = ["entity", "behavior", "color", "brightness", "effect", "scene"];
const SPEAKER_KEYS = ["entity", "volume", "shuffle"];
const PLAYLIST_KEYS = ["uri", "name"];
const REVERT_KEYS = ["mode", "script", "stop_music"];
const WINDOW_KEYS = ["type", "start", "end", "before", "after"];

function omit(o: unknown, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = isRecord(o) ? { ...o } : {};
  for (const k of keys) delete out[k];
  return out;
}

function unknownKeys(o: Record<string, unknown>, known: readonly string[]): string[] {
  return Object.keys(o).filter((k) => !known.includes(k));
}

/** Does the card accept this raw entry (valid, and within the cap counted over valid ones)? */
function acceptedFlags(raw: readonly unknown[], valid: (r: unknown) => boolean, cap: number): boolean[] {
  let n = 0;
  return raw.map((r) => {
    const ok = valid(r) && n < cap;
    if (ok) n++;
    return ok;
  });
}

/**
 * Merge a devices or speakers list. Raw entries the card ignored (invalid entity, over the
 * cap) stay exactly as written, accepted ones keep their unknown keys, entries the user
 * removed go, new ones are appended.
 */
function mergeEntries(rawArr: unknown, compact: Array<Record<string, unknown>>, valid: (r: unknown) => boolean, cap: number, keys: readonly string[]): unknown[] {
  const raw = Array.isArray(rawArr) ? rawArr : [];
  const flags = acceptedFlags(raw, valid, cap);
  const pool = compact.map((c) => ({ c, used: false }));
  const out: unknown[] = [];
  raw.forEach((r, i) => {
    if (!flags[i]) {
      out.push(r);
      return;
    }
    const entity = (r as Record<string, unknown>).entity;
    const m = pool.find((x) => !x.used && x.c.entity === entity);
    if (!m) return; // the user removed it
    m.used = true;
    out.push({ ...omit(r, keys), ...m.c });
  });
  for (const x of pool) if (!x.used) out.push(x.c);
  return out;
}

function mergeObject(rawObj: unknown, compact: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  const merged = { ...omit(rawObj, keys), ...(isRecord(compact) ? compact : {}) };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

const SCALAR_HOLIDAY_KEYS = ["name", "emoji", "enabled", "music_on_activate", "imported"] as const;

/** Field by field: a key the user did not change keeps its original raw value (ignored parts included). */
function mergeHoliday(rawH: Record<string, unknown>, base: HolidayCfg, hol: HolidayCfg): Record<string, unknown> {
  const compact = compactHoliday(hol);
  const kept: Record<string, unknown> = { ...rawH };
  const changed = (k: keyof HolidayCfg): boolean => canon(base[k]) !== canon(hol[k]);
  for (const k of SCALAR_HOLIDAY_KEYS) {
    if (!changed(k)) continue;
    delete kept[k];
    if (compact[k] !== undefined) kept[k] = compact[k];
  }
  const objectKey = (k: "window" | "playlist" | "revert", keys: readonly string[]): void => {
    if (!changed(k)) return;
    const merged = mergeObject(rawH[k], compact[k], keys);
    if (merged) kept[k] = merged;
    else delete kept[k];
  };
  objectKey("window", WINDOW_KEYS);
  objectKey("playlist", PLAYLIST_KEYS);
  objectKey("revert", REVERT_KEYS);
  const listKey = (k: "devices" | "speakers", valid: (r: unknown) => boolean, cap: number, keys: readonly string[]): void => {
    if (!changed(k)) return;
    const list = mergeEntries(rawH[k], (compact[k] as Array<Record<string, unknown>> | undefined) ?? [], valid, cap, keys);
    if (list.length > 0) kept[k] = list;
    else delete kept[k];
  };
  listKey("devices", (r) => normDevice(r, () => undefined) !== null, LIMITS.maxDevices, DEVICE_KEYS);
  listKey("speakers", (r) => normSpeaker(r, () => undefined) !== null, LIMITS.maxSpeakers, SPEAKER_KEYS);
  return kept;
}

/**
 * @param raw      the config exactly as Home Assistant gave it to the editor
 * @param baseline normalizeConfig(raw) at that moment
 * @param model    the editor's current (normalized) model
 */
export function mergeConfig(raw: unknown, baseline: CardConfig, model: CardConfig): Record<string, unknown> {
  const out: Record<string, unknown> = isRecord(raw) ? { ...raw } : {};
  if (typeof out.type !== "string") out.type = "custom:seasonal-hub-card";
  for (const k of SCALARS) {
    if (canon(model[k]) === canon(baseline[k])) continue;
    if (model[k] === undefined) delete out[k];
    else out[k] = model[k];
  }
  if (canon(model.holidays) !== canon(baseline.holidays)) {
    const rawList: unknown[] = Array.isArray(out.holidays) ? out.holidays : [];
    const seen = new Set<string>();
    const accepted = rawList.map((r) => {
      const ok = isRecord(r) && isValidHolidayId(r.id) && !seen.has(r.id) && seen.size < LIMITS.maxHolidays;
      if (ok) seen.add((r as Record<string, unknown>).id as string);
      return ok;
    });
    const baseById = new Map(baseline.holidays.map((x) => [x.id, x]));
    const modelById = new Map(model.holidays.map((x) => [x.id, x]));
    const placed = new Set<string>();
    const list: unknown[] = [];
    rawList.forEach((r, i) => {
      if (!accepted[i]) {
        list.push(r); // the card ignores this entry; the editor must not delete it
        return;
      }
      const rawH = r as Record<string, unknown>;
      const id = rawH.id as string;
      const hol = modelById.get(id);
      if (!hol) return; // the user removed this holiday
      placed.add(id);
      const base = baseById.get(id);
      list.push(base && canon(base) === canon(hol) ? rawH : base ? mergeHoliday(rawH, base, hol) : compactHoliday(hol));
    });
    for (const hol of model.holidays) if (!placed.has(hol.id)) list.push(compactHoliday(hol));
    out.holidays = list;
  }
  return out;
}

/**
 * Human-readable list of parts of the raw config that the card ignores (and that the editor
 * therefore keeps untouched in your YAML): holidays with an invalid or duplicate id, holidays
 * past the limit, devices and speakers it rejects, and keys it does not know.
 */
export function ignoredConfig(raw: unknown): string[] {
  const out: string[] = [];
  if (!isRecord(raw) || !Array.isArray(raw.holidays)) return out;
  const seen = new Set<string>();
  raw.holidays.forEach((r, i) => {
    if (!isRecord(r)) {
      out.push(`holidays #${i + 1} is not an object`);
      return;
    }
    if (!isValidHolidayId(r.id)) {
      out.push(`holiday "${clip(String(r.id ?? ""), 24)}" has an invalid id (a-z, 0-9 and _ only, starting with a letter, at most 24)`);
      return;
    }
    const id = r.id;
    if (seen.has(id)) {
      out.push(`holiday "${id}" is listed twice; the second is ignored`);
      return;
    }
    if (seen.size >= LIMITS.maxHolidays) {
      out.push(`holiday "${id}" is over the limit of ${LIMITS.maxHolidays} holidays`);
      return;
    }
    seen.add(id);
    const extra = (what: string, o: unknown, known: readonly string[]): void => {
      if (!isRecord(o)) return;
      const u = unknownKeys(o, known);
      if (u.length > 0) out.push(`${id}: unknown ${what} key${u.length > 1 ? "s" : ""} ${u.map((k) => clip(k, 20)).join(", ")}`);
    };
    extra("holiday", r, HOLIDAY_KEYS);
    extra("window", r.window, WINDOW_KEYS);
    extra("playlist", r.playlist, PLAYLIST_KEYS);
    extra("revert", r.revert, REVERT_KEYS);
    if (isRecord(r.playlist) && typeof r.playlist.uri === "string" && !isSafeMediaUri(r.playlist.uri)) {
      out.push(`${id}: playlist uri is not a safe provider://... id, so the playlist is ignored`);
    }
    const lists: Array<[string, unknown, (x: unknown) => boolean, number, readonly string[]]> = [
      ["device", r.devices, (x) => normDevice(x, () => undefined) !== null, LIMITS.maxDevices, DEVICE_KEYS],
      ["speaker", r.speakers, (x) => normSpeaker(x, () => undefined) !== null, LIMITS.maxSpeakers, SPEAKER_KEYS],
    ];
    for (const [what, list, valid, cap, known] of lists) {
      if (!Array.isArray(list)) continue;
      const flags = acceptedFlags(list, valid, cap);
      list.forEach((x, k) => {
        if (!flags[k]) out.push(`${id}: ${what} #${k + 1} is ignored (not allowed or over the limit)`);
        else extra(`${what} #${k + 1}`, x, known);
      });
    }
  });
  return out;
}
