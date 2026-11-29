import type { Hass } from "./types";
import { clip } from "./text";

/**
 * Music Assistant helpers. Call shapes follow the official docs, read on 2026-11-29:
 *  - https://www.home-assistant.io/integrations/music_assistant/
 *  - https://www.home-assistant.io/actions/music_assistant.get_library/
 *      fields: config_entry_id (required), media_type (required), favorite, search, limit, offset, order_by
 *      response: { items: [...], limit, offset, order_by, media_type }
 *  - https://www.home-assistant.io/actions/music_assistant.play_media/
 *      fields: media_id (required), media_type, enqueue, radio_mode, ...; target is a media_player entity
 *
 * UNVERIFIED against a live HA: the websocket envelope used to get a service response
 * (`call_service` + `return_response: true`) and the `config_entries/get` listing command.
 */

export interface MaEntry {
  entry_id: string;
  title: string;
}

export interface MaPlaylist {
  name: string;
  uri: string;
}

const ENTRY_RE = /^[A-Za-z0-9]{1,64}$/;

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** Lists Music Assistant config entries. Returns [] when it cannot (non-admin user, no MA). */
export async function listMaEntries(hass: Hass): Promise<MaEntry[]> {
  try {
    const res = await hass.callWS<unknown>({ type: "config_entries/get", domain: "music_assistant" });
    const out: MaEntry[] = [];
    for (const e of arr(res)) {
      if (typeof e !== "object" || e === null) continue;
      const r = e as Record<string, unknown>;
      if (typeof r.entry_id === "string" && ENTRY_RE.test(r.entry_id)) {
        out.push({ entry_id: r.entry_id, title: typeof r.title === "string" ? clip(r.title, 60) : r.entry_id });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Fetch playlists from the library. Throws a short Error on failure (caller shows it). */
export async function listPlaylists(hass: Hass, entryId: string, search?: string): Promise<MaPlaylist[]> {
  if (!ENTRY_RE.test(entryId)) throw new Error("Choose a Music Assistant entry first.");
  const data: Record<string, unknown> = { config_entry_id: entryId, media_type: "playlist", limit: 100, order_by: "name" };
  if (search) data.search = clip(search, 60);
  let res: unknown;
  try {
    res = await hass.callWS<unknown>({
      type: "call_service",
      domain: "music_assistant",
      service: "get_library",
      service_data: data,
      return_response: true,
    });
  } catch (e) {
    const m = e instanceof Error ? e.message : (e as { message?: unknown } | null)?.message;
    throw new Error(`Music Assistant library lookup failed: ${clip(String(m ?? "unknown error"), 120)}`);
  }
  const body = (res as { response?: unknown } | null)?.response ?? res;
  const items = arr((body as { items?: unknown } | null)?.items);
  const out: MaPlaylist[] = [];
  for (const it of items) {
    if (typeof it !== "object" || it === null) continue;
    const r = it as Record<string, unknown>;
    if (typeof r.uri === "string" && r.uri.length <= 512 && typeof r.name === "string") {
      out.push({ name: clip(r.name, 80), uri: r.uri });
    }
  }
  return out;
}
