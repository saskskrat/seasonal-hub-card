import { BUILTIN_HOLIDAYS, BUILTIN_IDS, COLOR_RE, defaultColor, parseMD } from "./holidays";
import type {
  Behavior,
  CardConfig,
  DeviceCfg,
  HolidayCfg,
  LauncherAction,
  LookCfg,
  PlaylistCfg,
  RevertCfg,
  SpeakerCfg,
  WindowSpec,
} from "./types";
import { clip, hasBraces, stripBraces, stripLoneSurrogates } from "./text";

/** Limits. Everything the card will ever send to HA is bounded by these. */
export const LIMITS = {
  maxDevices: 30,
  maxSpeakers: 8,
  maxHolidays: 20,
  maxImportChars: 65_536,
  maxString: 120,
  maxEffect: 64,
} as const;

/** Only these domains may ever be called, and only these services in each. */
export const SERVICE_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  light: ["turn_on", "turn_off"],
  switch: ["turn_on", "turn_off"],
  scene: ["turn_on", "create", "delete"],
  media_player: ["turn_on", "volume_set", "shuffle_set", "media_stop"],
  music_assistant: ["play_media", "get_library"],
  input_boolean: ["turn_on", "turn_off"],
  input_button: ["press"],
  script: ["turn_on"],
};

/** Domains a user may pick an entity from. */
export const ENTITY_DOMAINS: readonly string[] = [
  "light",
  "switch",
  "scene",
  "media_player",
  "input_boolean",
  "input_button",
  "script",
];

const ENTITY_RE = /^([a-z_]+)\.([a-z0-9_]{1,64})$/;
const ID_RE = /^[a-z][a-z0-9_]{0,23}$/;

export function entityDomain(entity: string): string | null {
  const m = ENTITY_RE.exec(entity);
  return m ? (m[1] as string) : null;
}

export function isAllowedEntity(entity: unknown, domains: readonly string[] = ENTITY_DOMAINS): entity is string {
  if (typeof entity !== "string") return false;
  const d = entityDomain(entity);
  return d !== null && domains.includes(d);
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Characters that must never reach generated YAML or the DOM: C0 and C1 controls
 * (U+0085 NEL is a line break to YAML 1.1 parsers), U+2028/U+2029 line and paragraph
 * separators, and bidirectional override controls.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

export function stripUnsafe(v: string): string {
  return stripLoneSurrogates(v.replace(UNSAFE_CHARS, ""));
}

export function isValidHolidayId(id: unknown): id is string {
  return typeof id === "string" && ID_RE.test(id);
}

/**
 * Clean display text: control and separator characters, lone surrogates and template braces
 * are removed, then it is cut to `max` code points (never mid-emoji).
 */
function str(v: unknown, max: number = LIMITS.maxString): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = clip(stripBraces(stripUnsafe(v)).trim(), max).trim();
  return s.length === 0 ? undefined : s;
}

function num(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.min(max, Math.max(min, v));
}

const BEHAVIORS: readonly Behavior[] = ["on", "off", "none", "scene", "look"];

function normLook(raw: unknown): LookCfg | undefined {
  if (!isRecord(raw)) return undefined;
  const l: LookCfg = {};
  if (typeof raw.color === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.color)) l.color = raw.color.toLowerCase();
  const br = num(raw.brightness, 1, 100);
  if (br !== undefined) l.brightness = Math.round(br);
  const ef = str(raw.effect, LIMITS.maxEffect);
  if (ef) l.effect = ef;
  if (raw.no_effect === true) l.no_effect = true;
  return Object.keys(l).length ? l : undefined;
}

export function normDevice(raw: unknown, warn: (m: string) => void): DeviceCfg | null {
  if (!isRecord(raw)) return null;
  const entity = raw.entity;
  if (!isAllowedEntity(entity)) {
    warn(`device skipped: entity "${clip(String(entity), 40)}" is not an allowed entity id`);
    return null;
  }
  const behavior: Behavior = BEHAVIORS.includes(raw.behavior as Behavior) ? (raw.behavior as Behavior) : "on";
  const d: DeviceCfg = { entity, behavior };
  if (typeof raw.color === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.color)) d.color = raw.color.toLowerCase();
  const br = num(raw.brightness, 1, 100);
  if (br !== undefined) d.brightness = Math.round(br);
  const ef = str(raw.effect, LIMITS.maxEffect);
  if (ef) d.effect = ef;
  if (behavior === "scene") {
    if (isAllowedEntity(raw.scene, ["scene"])) d.scene = raw.scene;
    else {
      warn(`device ${entity}: behavior "scene" needs a scene.* entity; treated as "none"`);
      d.behavior = "none";
    }
  }
  return d;
}

export function normSpeaker(raw: unknown, warn: (m: string) => void): SpeakerCfg | null {
  if (!isRecord(raw)) return null;
  if (!isAllowedEntity(raw.entity, ["media_player"])) {
    warn(`speaker skipped: "${clip(String(raw.entity), 40)}" is not a media_player entity`);
    return null;
  }
  const s: SpeakerCfg = { entity: raw.entity };
  const v = num(raw.volume, 0, 100);
  if (v !== undefined) s.volume = Math.round(v);
  if (typeof raw.shuffle === "boolean") s.shuffle = raw.shuffle;
  return s;
}

/** Music Assistant URIs look like provider://type/id. No whitespace, no credentials. */
export function isSafeMediaUri(u: string): boolean {
  if (u.length > 512) return false;
  if (hasBraces(u)) return false; // Home Assistant would render {{ }} in action data
  if (u !== stripUnsafe(u)) return false;
  if (!/^[A-Za-z0-9_.+-]+:\/\/[^\s]+$/.test(u)) return false;
  if (/^[^/]*:\/\/[^/]*@/.test(u)) return false; // user:pass@host
  if (/^https?:/i.test(u)) return false; // the card never points playback at arbitrary web URLs
  return true;
}

function normPlaylist(raw: unknown, warn: (m: string) => void): PlaylistCfg | undefined {
  if (!isRecord(raw)) return undefined;
  const uri = typeof raw.uri === "string" ? raw.uri : "";
  if (!isSafeMediaUri(uri)) {
    if (uri) warn("playlist dropped: uri is not a safe provider://... media id");
    return undefined;
  }
  const p: PlaylistCfg = { uri };
  const name = str(raw.name);
  if (name) p.name = name;
  return p;
}

function normRevert(raw: unknown, warn: (m: string) => void): RevertCfg {
  const r: RevertCfg = { mode: "snapshot", stop_music: true };
  if (!isRecord(raw)) return r;
  if (raw.mode === "snapshot" || raw.mode === "script" || raw.mode === "none") r.mode = raw.mode;
  if (typeof raw.stop_music === "boolean") r.stop_music = raw.stop_music;
  if (raw.mode === "script") {
    if (isAllowedEntity(raw.script, ["script"])) r.script = raw.script;
    else {
      warn('revert mode "script" needs a script.* entity; falling back to snapshot');
      r.mode = "snapshot";
    }
  }
  return r;
}

function normWindow(raw: unknown, fallback: WindowSpec, warn: (m: string) => void): WindowSpec {
  if (!isRecord(raw)) return fallback;
  if (raw.type === "easter" || raw.type === "thanksgiving_ca") {
    const before = num(raw.before, 0, 60);
    const after = num(raw.after, 0, 60);
    return { type: raw.type, before: Math.round(before ?? 7), after: Math.round(after ?? 0) };
  }
  if (typeof raw.start === "string" && typeof raw.end === "string" && parseMD(raw.start) && parseMD(raw.end)) {
    return { type: "fixed", start: raw.start, end: raw.end };
  }
  warn("window ignored: use start/end as MM-DD");
  return fallback;
}

function normHoliday(raw: unknown, warn: (m: string) => void): HolidayCfg | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id : "";
  if (!ID_RE.test(id)) {
    warn(`holiday skipped: id "${clip(id, 30)}" must match [a-z][a-z0-9_]{0,23}`);
    return null;
  }
  const builtin = BUILTIN_HOLIDAYS.find((b) => b.id === id);
  const baseWindow: WindowSpec = builtin?.window ?? { type: "fixed", start: "01-01", end: "01-01" };
  if (!builtin && !(isRecord(raw.window) && "start" in raw.window)) {
    warn(`custom holiday ${id}: no valid window; defaulting to Jan 1`);
  }
  const w = (m: string): void => warn(`${id}: ${m}`);
  const devices: DeviceCfg[] = [];
  if (Array.isArray(raw.devices)) {
    for (const d of raw.devices) {
      if (devices.length >= LIMITS.maxDevices) {
        w(`more than ${LIMITS.maxDevices} devices; extras dropped`);
        break;
      }
      const nd = normDevice(d, w);
      if (nd) devices.push(nd);
    }
  }
  const speakers: SpeakerCfg[] = [];
  if (Array.isArray(raw.speakers)) {
    for (const s of raw.speakers) {
      if (speakers.length >= LIMITS.maxSpeakers) {
        w(`more than ${LIMITS.maxSpeakers} speakers; extras dropped`);
        break;
      }
      const ns = normSpeaker(s, w);
      if (ns) speakers.push(ns);
    }
  }
  const h: HolidayCfg = {
    id,
    name: str(raw.name, 40) ?? builtin?.name ?? id,
    emoji: str(raw.emoji, 16) ?? builtin?.emoji ?? "🎉",
    color: typeof raw.color === "string" && COLOR_RE.test(raw.color) ? raw.color.toLowerCase() : defaultColor(id),
    builtin: builtin !== undefined,
    enabled: raw.enabled !== false,
    window: normWindow(raw.window, baseWindow, w),
    devices,
    speakers,
    music_on_activate: raw.music_on_activate === true,
    revert: normRevert(raw.revert, w),
  };
  if (raw.imported === true) h.imported = true;
  const pl = normPlaylist(raw.playlist, w);
  if (pl) h.playlist = pl;
  const look = normLook(raw.look);
  if (look) h.look = look;
  return h;
}

function normAction(raw: unknown): LauncherAction | undefined {
  if (!isRecord(raw)) return undefined;
  const a = raw.action;
  if (a === "open-panel" || a === "seasonal-hub.egg" || a === "activate" || a === "revert" || a === "music") {
    const out: LauncherAction = { action: a };
    if (typeof raw.holiday === "string" && ID_RE.test(raw.holiday)) out.holiday = raw.holiday;
    return out;
  }
  return undefined;
}

export interface NormResult {
  config: CardConfig;
  warnings: string[];
}

export function defaultHoliday(id: string): HolidayCfg {
  const b = BUILTIN_HOLIDAYS.find((x) => x.id === id);
  if (!b) throw new Error(`unknown builtin ${id}`);
  return {
    id: b.id,
    name: b.name,
    emoji: b.emoji,
    color: b.color,
    builtin: true,
    enabled: true,
    window: b.window,
    devices: [],
    speakers: [],
    music_on_activate: false,
    revert: { mode: "snapshot", stop_music: true },
  };
}

/**
 * Build a safe, fully-defaulted config from arbitrary input. Unknown keys are
 * dropped (so nothing from untrusted JSON is ever spread into our objects).
 */
export function normalizeConfig(raw: unknown): NormResult {
  const warnings: string[] = [];
  const warn = (m: string): void => {
    if (warnings.length < 50) warnings.push(m);
  };
  const src = isRecord(raw) ? raw : {};
  const list: HolidayCfg[] = [];
  const seen = new Set<string>();
  if (Array.isArray(src.holidays)) {
    for (const rawH of src.holidays) {
      if (list.length >= LIMITS.maxHolidays) {
        warn(`more than ${LIMITS.maxHolidays} holidays; extras dropped`);
        break;
      }
      const h = normHoliday(rawH, warn);
      if (!h) continue;
      if (seen.has(h.id)) {
        warn(`duplicate holiday id ${h.id} dropped`);
        continue;
      }
      seen.add(h.id);
      list.push(h);
    }
  }
  if (!Array.isArray(src.holidays)) {
    for (const b of BUILTIN_HOLIDAYS) list.push(defaultHoliday(b.id));
  }
  const cfg: CardConfig = {
    type: "custom:seasonal-hub-card",
    title: str(src.title, 40) ?? "Seasons",
    confirm_threshold: Math.round(num(src.confirm_threshold, 0, 100) ?? 5),
    holidays: list,
  };
  if (isAllowedEntity(src.weather_entity, ["weather"])) cfg.weather_entity = src.weather_entity;
  const entry = str(src.music_assistant_entry, 64);
  if (entry && /^[A-Za-z0-9]+$/.test(entry)) cfg.music_assistant_entry = entry;
  const ta = normAction(src.tap_action);
  if (ta) cfg.tap_action = ta;
  return { config: cfg, warnings };
}

export function isBuiltinId(id: string): boolean {
  return BUILTIN_IDS.has(id);
}

/**
 * Serialise to the portable JSON used by Export. Local-only settings (the launcher
 * tap_action and the confirmation threshold) and the per-holiday "imported" flag are
 * left out: import ignores them anyway.
 */
export function exportConfig(cfg: CardConfig): string {
  const { type: _type, tap_action: _ta, confirm_threshold: _ct, ...rest } = cfg;
  void _type;
  void _ta;
  void _ct;
  const holidays = rest.holidays.map((hol) => {
    const { imported: _i, ...r } = hol;
    void _i;
    return r;
  });
  return JSON.stringify({ seasonal_hub_card: 1, ...rest, holidays }, null, 2);
}

export type ImportResult =
  | { ok: true; config: CardConfig; warnings: string[] }
  | { ok: false; error: string };

/**
 * Import untrusted JSON text: size-limited, parsed, then rebuilt through normalizeConfig.
 * The result never carries a tap_action, and every holiday is flagged "imported". The
 * caller must go through applyImport, which also keeps the local confirm_threshold.
 */
export function importConfig(text: string): ImportResult {
  if (typeof text !== "string") return { ok: false, error: "Import must be text." };
  if (text.length > LIMITS.maxImportChars) {
    return { ok: false, error: `Import is too large (limit ${LIMITS.maxImportChars} characters).` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "Import is not valid JSON." };
  }
  if (!isRecord(parsed) || parsed.seasonal_hub_card !== 1) {
    return { ok: false, error: "Not a Seasonal Hub Card export (missing seasonal_hub_card: 1)." };
  }
  if (!Array.isArray(parsed.holidays)) return { ok: false, error: "Export has no holidays list." };
  const { config, warnings } = normalizeConfig(parsed);
  delete config.tap_action;
  for (const hol of config.holidays) hol.imported = true;
  return { ok: true, config, warnings };
}

/**
 * Apply a previewed import onto the local config. Only the holidays list is replaced; the
 * local title, weather entity, Music Assistant entry, tap_action and confirm_threshold
 * all stay as they are.
 */
export function applyImport(local: CardConfig, imported: CardConfig): CardConfig {
  return { ...local, holidays: imported.holidays.map((hol) => ({ ...hol, imported: true })) };
}
