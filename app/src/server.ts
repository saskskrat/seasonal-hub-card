import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ENTITY_DOMAINS } from "../../src/config";
import { lightCaps, type LightCaps } from "../../src/looks";
import { listMaEntries, listPlaylists } from "../../src/music";
import type { Hass } from "../../src/types";
import { currentCard, holidayCard, launcherCard } from "../web/cards";
import type { Access } from "./access";
import { addCard, listDashboards, listPlaced, listViews, removeCard, undoAdd, withColour } from "./dashboards";
import type { Engine } from "./engine";
import { publicView } from "./publish";
import type { Store } from "./store";

/** The Supervisor's ingress gateway. The docs say to accept connections from this address only. */
export const INGRESS_PEER = "172.30.32.2";
const MAX_BODY = 256 * 1024;

export interface Deps {
  store: Store;
  engine: Engine;
  hass: Hass & { connected: boolean; timeZone: string };
  webDir: string;
  /** The app's own data folder (dashboard backups live there). */
  dataDir: string;
  now: () => Date;
  /** Peers allowed besides the ingress gateway (tests and local development only). */
  extraPeers?: readonly string[];
  /** Called after the config was saved so the scheduler and the published state catch up. */
  onConfigSaved: () => Promise<void>;
  /** Who may run a holiday from a dashboard card, and the password if there is one. */
  access: Access;
  /** Why the script non-admins call could not be made, or null when it is fine. */
  scriptError?: () => string | null;
  /** Called after the access settings changed: makes or removes the script and republishes. */
  onAccessSaved?: () => Promise<void>;
  /** Called after a run from the panel, to republish the sensors. */
  onRan?: () => Promise<void>;
}

const STATIC: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/app.css": { file: "app.css", type: "text/css; charset=utf-8" },
};

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" } });
}

function fail(status: number, message: string): Response {
  return json(status, { error: message });
}

/** What the panel may know: the mode and whether a password exists, never the password or its key. */
function accessView(d: Deps): { mode: string; has_password: boolean; problem: string | null } {
  return { mode: d.access.mode, has_password: d.access.hasPassword, problem: d.access.mode === "admin" ? null : (d.scriptError?.() ?? null) };
}

function friendly(id: string, a: Record<string, unknown>): string {
  return typeof a.friendly_name === "string" && a.friendly_name ? a.friendly_name : id;
}

async function readBody(req: Request): Promise<unknown> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY) throw new Error("body too large");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new Error("body too large");
  return JSON.parse(text);
}

export function makeHandler(d: Deps): (req: Request, peer: string | null) => Promise<Response> {
  const peers = new Set<string>([INGRESS_PEER, ...(d.extraPeers ?? [])]);
  return async (req, peer) => {
    if (!peer || !peers.has(peer)) return fail(403, "forbidden");
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    if (method === "GET" && STATIC[path]) {
      const f = STATIC[path];
      const p = join(d.webDir, f.file);
      if (!existsSync(p)) return fail(404, "not found");
      return new Response(readFileSync(p), { headers: { ...SECURITY_HEADERS, "Content-Type": f.type } });
    }

    if (!path.startsWith("/api/")) return fail(404, "not found");

    if (method !== "GET") {
      if ((req.headers.get("content-type") ?? "").split(";")[0]?.trim() !== "application/json") return fail(415, "JSON only");
      const site = req.headers.get("sec-fetch-site");
      if (site && site !== "same-origin" && site !== "none") return fail(403, "cross-site request refused");
    }

    try {
      if (method === "GET" && path === "/api/state") {
        return json(200, {
          connected: d.hass.connected,
          time_zone: d.hass.timeZone,
          warnings: d.store.warnings,
          holidays: publicView(d.store, d.now()),
        });
      }
      if (method === "GET" && path === "/api/config") {
        return json(200, { config: d.store.config, defaults: d.store.defaults, inherit: d.store.inherit, ambience: d.store.ambience, warnings: d.store.warnings });
      }
      if (method === "PUT" && path === "/api/config") {
        const saved = d.store.saveConfig(await readBody(req));
        await d.onConfigSaved();
        return json(200, saved);
      }
      if (method === "GET" && path === "/api/access") {
        return json(200, accessView(d));
      }
      if (method === "PUT" && path === "/api/access") {
        d.access.save((await readBody(req)) as Record<string, unknown>);
        await d.onAccessSaved?.();
        return json(200, accessView(d));
      }
      if (method === "GET" && path === "/api/dashboards") {
        return json(200, { dashboards: await listDashboards(d.hass) });
      }
      if (method === "GET" && path === "/api/dashboards/views") {
        return json(200, { views: await listViews(d.hass, url.searchParams.get("path")) });
      }
      if (method === "POST" && path === "/api/dashboards/add") {
        const b = (await readBody(req)) as { path?: unknown; view?: unknown; card?: unknown; at?: unknown; place?: unknown; width?: unknown; color_mode?: unknown };
        const kind = typeof b.card === "string" ? b.card : "";
        const card = kind === "current" ? currentCard() : kind === "launcher" ? launcherCard() : d.store.effective().holidays.some((h) => h.id === kind) ? holidayCard(kind) : null;
        if (!card) return fail(404, "unknown card");
        return json(200, await addCard(d.hass, d.dataDir, { path: b.path, view: b.view, card: withColour(card, b.color_mode), at: b.at, place: b.place, width: b.width }));
      }
      if (method === "GET" && path === "/api/dashboards/cards") {
        return json(200, { cards: await listPlaced(d.hass) });
      }
      if (method === "POST" && path === "/api/dashboards/remove") {
        const b = (await readBody(req)) as { path?: unknown; view?: unknown; section?: unknown; card?: unknown; fingerprint?: unknown };
        return json(200, await removeCard(d.hass, d.dataDir, { path: b.path, view: b.view, section: b.section, card: b.card, fingerprint: b.fingerprint }));
      }
      if (method === "POST" && path === "/api/dashboards/undo") {
        const b = (await readBody(req)) as { backup?: unknown };
        return json(200, { message: await undoAdd(d.hass, d.dataDir, b.backup) });
      }
      if (method === "GET" && path === "/api/entities") {
        const out: Array<{ entity_id: string; name: string; caps?: LightCaps }> = [];
        for (const [id, s] of Object.entries(d.hass.states)) {
          const dom = id.split(".")[0] ?? "";
          if (!ENTITY_DOMAINS.includes(dom)) continue;
          // For lights, what each can do (colour, dimming, effects) so the panel can offer real choices.
          out.push(dom === "light" ? { entity_id: id, name: friendly(id, s.attributes), caps: lightCaps(s.attributes) } : { entity_id: id, name: friendly(id, s.attributes) });
        }
        out.sort((a, b) => a.entity_id.localeCompare(b.entity_id));
        return json(200, { entities: out });
      }
      if (method === "GET" && path === "/api/music/entries") {
        return json(200, { entries: await listMaEntries(d.hass) });
      }
      if (method === "GET" && path === "/api/music/playlists") {
        const entry = url.searchParams.get("entry") ?? "";
        const q = url.searchParams.get("q") ?? undefined;
        return json(200, { playlists: await listPlaylists(d.hass, entry, q) });
      }
      if (method === "POST" && path === "/api/run") {
        const b = (await readBody(req)) as { holiday?: unknown; action?: unknown };
        const id = typeof b.holiday === "string" ? b.holiday : "";
        if (!d.store.effective().holidays.some((h) => h.id === id)) return fail(404, "unknown holiday");
        const music = d.store.effective().holidays.find((h) => h.id === id)?.music_on_activate === true;
        let ran;
        if (b.action === "activate") ran = await d.engine.activate(id, { music, manual: true });
        else if (b.action === "revert") ran = await d.engine.revert(id);
        else if (b.action === "music") ran = await d.engine.music(id);
        else return fail(400, "unknown action");
        // Cards read the published sensors, so refresh them now instead of at the next heartbeat.
        await d.onRan?.().catch(() => undefined);
        return json(200, ran);
      }
      return fail(404, "not found");
    } catch (e) {
      const m = e instanceof Error ? e.message : "request failed";
      return fail(400, m.length > 200 ? `${m.slice(0, 200)}...` : m);
    }
  };
}
