import { normalizeConfig } from "../../src/config";
import type { CardConfig, DeviceCfg, HolidayCfg, PlaylistCfg, RevertCfg, SpeakerCfg } from "../../src/types";

/**
 * Main settings plus per-holiday overrides.
 *
 * The main settings hold what most holidays share: which devices, which speakers and playlist,
 * how things are put back. A holiday uses them unless it overrides a SECTION:
 *   devices  = the device list
 *   music    = speakers, playlist and "start music when the season starts"
 *   revert   = how things are put back
 * A section follows the main settings when its flag says so; with no flag it follows them only
 * while the holiday has nothing of its own there, so a configuration made before main settings
 * existed keeps behaving exactly as it did.
 */

export type Section = "devices" | "music" | "revert";
export const SECTIONS: readonly Section[] = ["devices", "music", "revert"];

export interface Settings {
  devices: DeviceCfg[];
  speakers: SpeakerCfg[];
  playlist?: PlaylistCfg;
  music_on_activate: boolean;
  revert: RevertCfg;
}

export type Inherit = Record<string, Partial<Record<Section, boolean>>>;

export function emptySettings(): Settings {
  return { devices: [], speakers: [], music_on_activate: false, revert: { mode: "snapshot", stop_music: true } };
}

/** Runs the settings through the same validation as a holiday, so nothing unsafe gets in by this door. */
export function normalizeSettings(raw: unknown): Settings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return emptySettings();
  const r = raw as Record<string, unknown>;
  const probe = {
    id: "defaults",
    name: "Defaults",
    emoji: "*",
    window: { type: "fixed", start: "01-01", end: "01-02" },
    devices: r.devices,
    speakers: r.speakers,
    playlist: r.playlist,
    music_on_activate: r.music_on_activate,
    revert: r.revert,
  };
  const h = normalizeConfig({ holidays: [probe] }).config.holidays[0];
  if (!h) return emptySettings();
  const out: Settings = { devices: h.devices, speakers: h.speakers, music_on_activate: h.music_on_activate, revert: h.revert };
  if (h.playlist) out.playlist = h.playlist;
  return out;
}

export function normalizeInherit(raw: unknown, ids: ReadonlySet<string>): Inherit {
  const out: Inherit = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!ids.has(id) || typeof v !== "object" || v === null) continue;
    const entry: Partial<Record<Section, boolean>> = {};
    for (const s of SECTIONS) {
      const b = (v as Record<string, unknown>)[s];
      if (typeof b === "boolean") entry[s] = b;
    }
    if (Object.keys(entry).length) out[id] = entry;
  }
  return out;
}

function ownIsEmpty(h: HolidayCfg, s: Section): boolean {
  if (s === "devices") return h.devices.length === 0;
  if (s === "music") return h.speakers.length === 0 && h.playlist === undefined && !h.music_on_activate;
  return h.revert.mode === "snapshot" && h.revert.stop_music && h.revert.script === undefined;
}

/** Does this section of this holiday follow the main settings? */
export function inherits(h: HolidayCfg, inherit: Inherit, s: Section): boolean {
  const explicit = inherit[h.id]?.[s];
  return explicit ?? ownIsEmpty(h, s);
}

/** The holidays as they will actually run: inherited sections replaced by the main settings. */
export function resolve(cfg: CardConfig, defaults: Settings, inherit: Inherit): CardConfig {
  const holidays = cfg.holidays.map((h): HolidayCfg => {
    const out: HolidayCfg = { ...h };
    if (inherits(h, inherit, "devices")) out.devices = defaults.devices;
    if (inherits(h, inherit, "music")) {
      out.speakers = defaults.speakers;
      out.music_on_activate = defaults.music_on_activate;
      if (defaults.playlist) out.playlist = defaults.playlist;
      else delete out.playlist;
    }
    if (inherits(h, inherit, "revert")) out.revert = defaults.revert;
    return out;
  });
  return { ...cfg, holidays };
}
