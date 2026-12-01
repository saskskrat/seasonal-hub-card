import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hass } from "../../src/types";

/**
 * Adds a Seasonal Hub card to a dashboard, only when an admin presses the button. Safety:
 * only dashboards edited in the UI ("storage" mode) can be changed; the dashboard as it was is
 * saved to disk first; a card that is already in the view is never added twice; and Undo puts
 * the old config back only if nobody has changed the dashboard since (otherwise it would erase
 * their edits, so it refuses and says so).
 */

type Cfg = { views?: Array<Record<string, unknown>> } & Record<string, unknown>;
type Cell = Record<string, unknown>;

const PATH_RE = /^[a-z0-9_-]{1,64}$/;
const BACKUP_RE = /^[0-9A-Za-z-]{10,80}$/;
const KEEP_BACKUPS = 20;

export interface DashboardInfo {
  url_path: string | null;
  title: string;
}
export interface ViewInfo {
  index: number;
  title: string;
  type: string;
}

function asPath(p: unknown): string | null {
  if (p === null || p === undefined || p === "") return null;
  if (typeof p !== "string" || !PATH_RE.test(p)) throw new Error("not a valid dashboard");
  return p;
}

async function getConfig(hass: Hass, urlPath: string | null): Promise<Cfg> {
  const msg: Record<string, unknown> = { type: "lovelace/config", force: false };
  if (urlPath) msg.url_path = urlPath;
  try {
    const c = await hass.callWS<Cfg>(msg);
    if (typeof c !== "object" || c === null) throw new Error("empty");
    return c;
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    if (/config_not_found/i.test(m) || /not found/i.test(m)) throw new Error("This dashboard has no saved layout yet. Open it once and press Edit so Home Assistant creates it.");
    throw new Error(`Could not read that dashboard: ${m || "unknown error"}`);
  }
}

async function saveConfig(hass: Hass, urlPath: string | null, config: Cfg): Promise<void> {
  const msg: Record<string, unknown> = { type: "lovelace/config/save", config };
  if (urlPath) msg.url_path = urlPath;
  await hass.callWS(msg);
}

export async function listDashboards(hass: Hass): Promise<DashboardInfo[]> {
  const out: DashboardInfo[] = [{ url_path: null, title: "Overview (default dashboard)" }];
  const rows = (await hass.callWS<Array<{ url_path?: unknown; title?: unknown; mode?: unknown }>>({ type: "lovelace/dashboards/list" })) ?? [];
  for (const r of rows) {
    if (r.mode !== "storage" || typeof r.url_path !== "string" || !PATH_RE.test(r.url_path)) continue;
    out.push({ url_path: r.url_path, title: typeof r.title === "string" && r.title ? r.title : r.url_path });
  }
  return out;
}

export async function listViews(hass: Hass, path: unknown): Promise<ViewInfo[]> {
  const cfg = await getConfig(hass, asPath(path));
  return (cfg.views ?? []).map((v, i) => ({
    index: i,
    title: typeof v.title === "string" && v.title ? v.title : typeof v.path === "string" ? v.path : `View ${i + 1}`,
    type: typeof v.type === "string" ? v.type : "masonry",
  }));
}

function cellsOf(view: Cell): Cell[] {
  const out: Cell[] = [];
  const cards = view.cards;
  if (Array.isArray(cards)) out.push(...(cards as Cell[]));
  const sections = view.sections;
  if (Array.isArray(sections)) for (const s of sections as Cell[]) if (Array.isArray(s.cards)) out.push(...(s.cards as Cell[]));
  return out;
}

function sameCard(a: Cell, b: Cell): boolean {
  return a.type === b.type && (a.holiday ?? null) === (b.holiday ?? null) && (a.current === true) === (b.current === true);
}

export interface AddResult {
  backup: string;
  message: string;
}

export async function addCard(hass: Hass, dataDir: string, req: { path: unknown; view: unknown; card: Cell }): Promise<AddResult> {
  const path = asPath(req.path);
  const idx = typeof req.view === "number" && Number.isInteger(req.view) ? req.view : -1;
  const before = await getConfig(hass, path);
  const next = JSON.parse(JSON.stringify(before)) as Cfg;
  const view = next.views?.[idx];
  if (!view) throw new Error("That view does not exist any more. Reload the list.");
  if (view.type === "panel") throw new Error('That view is a "panel" view, which shows a single card. Pick another view.');
  if (cellsOf(view).some((c) => sameCard(c, req.card))) throw new Error("That card is already in this view.");

  if (view.type === "sections") {
    const sections = Array.isArray(view.sections) ? (view.sections as Cell[]) : (view.sections = []) as Cell[];
    if (sections.length === 0) sections.push({ type: "grid", cards: [] });
    const last = sections[sections.length - 1] as Cell;
    if (!Array.isArray(last.cards)) last.cards = [];
    (last.cards as Cell[]).push(req.card);
  } else {
    if (!Array.isArray(view.cards)) view.cards = [];
    (view.cards as Cell[]).push(req.card);
  }

  const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = join(dataDir, "dashboard-backups");
  mkdirSync(dir, { recursive: true });
  writeBackup(dir, id, { path, before, after: null, at: new Date().toISOString() });
  await saveConfig(hass, path, next);
  // What Home Assistant now holds is what Undo must find unchanged.
  const after = await getConfig(hass, path);
  writeBackup(dir, id, { path, before, after, at: new Date().toISOString() });
  prune(dir);
  return { backup: id, message: `Added to "${typeof view.title === "string" && view.title ? view.title : `view ${idx + 1}`}".` };
}

export async function undoAdd(hass: Hass, dataDir: string, id: unknown): Promise<string> {
  if (typeof id !== "string" || !BACKUP_RE.test(id)) throw new Error("unknown backup");
  const file = join(dataDir, "dashboard-backups", `${id}.json`);
  if (!existsSync(file)) throw new Error("That backup is gone.");
  const b = JSON.parse(readFileSync(file, "utf8")) as { path: string | null; before: Cfg; after: Cfg | null };
  const path = asPath(b.path);
  if (!b.after) throw new Error("That change did not finish, so there is nothing to undo.");
  const now = await getConfig(hass, path);
  if (JSON.stringify(now) !== JSON.stringify(b.after)) {
    throw new Error("The dashboard was changed after the card was added, so I will not overwrite it. Remove the card in Home Assistant's own editor instead.");
  }
  await saveConfig(hass, path, b.before);
  rmSync(file, { force: true });
  return "Undone: the dashboard is back as it was.";
}

function writeBackup(dir: string, id: string, body: unknown): void {
  const tmp = join(dir, `${id}.json.tmp`);
  writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
  renameSync(tmp, join(dir, `${id}.json`));
}

function prune(dir: string): void {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP_BACKUPS))) rmSync(join(dir, f), { force: true });
}
