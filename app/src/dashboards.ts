import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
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
export interface SectionInfo {
  index: number;
  title: string;
}
export interface ViewInfo {
  index: number;
  title: string;
  type: string;
  /** Only for a sections view: where a card can go. */
  sections?: SectionInfo[];
}

/** Card widths on the 12-column grid of a sections view: a quarter, a third, a half, the whole row. */
export const WIDTHS: readonly number[] = [3, 4, 6, 12];
/** The card's colour setting for the card the app adds: only "holiday" is written, since "system" is the default. */
export function withColour(card: Record<string, unknown>, mode: unknown): Record<string, unknown> {
  if (mode === undefined || mode === null || mode === "" || mode === "system") return card;
  if (mode !== "holiday") throw new Error("color_mode must be system or holiday");
  return { ...card, color_mode: "holiday" };
}

const WIDTH_NAMES: Record<number, string> = { 3: "a quarter of the section", 4: "a third of the section", 6: "half the section", 12: "the full width of the section" };

/** How many columns a sections view has across (Home Assistant's default is 4). A section can span them all. */
function viewColumns(view: Cell): number {
  const m = view.max_columns;
  return typeof m === "number" && Number.isInteger(m) && m >= 1 && m <= 4 ? m : 4;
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
  return (cfg.views ?? []).map((v, i) => {
    const type = typeof v.type === "string" ? v.type : "masonry";
    const info: ViewInfo = {
      index: i,
      title: typeof v.title === "string" && v.title ? v.title : typeof v.path === "string" ? v.path : "View " + (i + 1),
      type,
    };
    if (type === "sections") info.sections = (Array.isArray(v.sections) ? (v.sections as Cell[]) : []).map((s, n) => ({ index: n, title: sectionTitle(s, n) }));
    return info;
  });
}

/** A section is named by its first heading card, the way Home Assistant's own editor shows it. */
function sectionTitle(s: Cell, n: number): string {
  const cards = Array.isArray(s.cards) ? (s.cards as Cell[]) : [];
  const head = cards.find((c) => c.type === "heading" && typeof c.heading === "string" && c.heading);
  return "Section " + (n + 1) + (head ? ": " + String(head.heading).slice(0, 40) : "");
}

/** Puts a card at the top of a list of cards (below a leading heading, so it never sits above a section's title) or at the bottom. */
function insert(list: Cell[], card: Cell, at: "top" | "bottom"): void {
  if (at === "bottom") return void list.push(card);
  const first = list[0];
  list.splice(first && first.type === "heading" ? 1 : 0, 0, card);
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

export async function addCard(
  hass: Hass,
  dataDir: string,
  req: { path: unknown; view: unknown; card: Cell; at?: unknown; place?: unknown; width?: unknown },
): Promise<AddResult> {
  const path = asPath(req.path);
  const idx = typeof req.view === "number" && Number.isInteger(req.view) ? req.view : -1;
  const before = await getConfig(hass, path);
  const next = JSON.parse(JSON.stringify(before)) as Cfg;
  const view = next.views?.[idx];
  if (!view) throw new Error("That view does not exist any more. Reload the list.");
  if (view.type === "panel") throw new Error('That view is a "panel" view, which shows a single card. Pick another view.');
  if (cellsOf(view).some((c) => sameCard(c, req.card))) throw new Error("That card is already in this view.");

  if (req.at !== undefined && req.at !== null && req.at !== "top" && req.at !== "bottom") throw new Error("position must be top or bottom");
  const at: "top" | "bottom" = req.at === "top" ? "top" : "bottom";
  const blank = (x: unknown): boolean => x === undefined || x === null || x === "";
  if (!blank(req.width) && !WIDTHS.includes(req.width as number)) throw new Error("width must be 3, 4, 6 or 12");
  if (!blank(req.width) && view.type !== "sections") throw new Error("Width can only be chosen in a sections view. Other views lay cards out by themselves.");
  // 12 means the whole row. A section that spans several columns has a wider grid, so "full" is what always fills it.
  const columns = (w: unknown): number | string => (w === 12 ? "full" : (w as number));
  const card: Cell = blank(req.width) ? req.card : { ...req.card, grid_options: { columns: columns(req.width) } };
  let where: string;

  if (view.type === "sections") {
    const sections = Array.isArray(view.sections) ? (view.sections as Cell[]) : (view.sections = []) as Cell[];
    if (req.place === "new" || req.place === "wide") {
      // A "wide" section spans every column of the view; a card's own width only fills its section.
      const wide = req.place === "wide";
      const fresh: Cell = wide
        ? { type: "grid", column_span: viewColumns(view), cards: [blank(req.width) ? { ...card, grid_options: { columns: "full" } } : card] }
        : { type: "grid", cards: [card] };
      if (at === "top") sections.unshift(fresh);
      else sections.push(fresh);
      where = (wide ? "a new section across the whole dashboard" : "a new section") + " at the " + at;
    } else {
      if (sections.length === 0) sections.push({ type: "grid", cards: [] });
      const n = blank(req.place) ? sections.length - 1 : req.place;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n >= sections.length) throw new Error("That section does not exist any more. Reload the list.");
      const target = sections[n] as Cell;
      if (!Array.isArray(target.cards)) target.cards = [];
      insert(target.cards as Cell[], card, at);
      where = "the " + at + " of " + sectionTitle(target, n).toLowerCase();
    }
  } else {
    if (!blank(req.place)) throw new Error("Only a sections view has sections to choose from.");
    if (!Array.isArray(view.cards)) view.cards = [];
    insert(view.cards as Cell[], card, at);
    where = "the " + at + " of the view";
  }

  const id = await commit(hass, dataDir, path, before, next);
  const name = typeof view.title === "string" && view.title ? view.title : "view " + (idx + 1);
  const size = blank(req.width) ? "" : ", " + WIDTH_NAMES[req.width as number];
  return { backup: id, message: "Added to \"" + name + "\", " + where + size + "." };
}

/** Saves the dashboard as it was, then the change, then what Home Assistant now holds (what Undo must find unchanged). */
async function commit(hass: Hass, dataDir: string, path: string | null, before: Cfg, next: Cfg): Promise<string> {
  const id = new Date().toISOString().replace(/[:.]/g, "-") + "-" + Math.random().toString(36).slice(2, 6);
  const dir = join(dataDir, "dashboard-backups");
  mkdirSync(dir, { recursive: true });
  writeBackup(dir, id, { path, before, after: null, at: new Date().toISOString() });
  await saveConfig(hass, path, next);
  const after = await getConfig(hass, path);
  writeBackup(dir, id, { path, before, after, at: new Date().toISOString() });
  prune(dir);
  return id;
}

const CARD_TYPE = "custom:seasonal-hub-app-card";
const fingerprint = (card: Cell): string => createHash("sha256").update(JSON.stringify(card)).digest("hex").slice(0, 24);

export interface PlacedCard {
  path: string | null;
  dashboard: string;
  view: number;
  view_title: string;
  /** Index of the section, or null when the card sits directly in the view. */
  section: number | null;
  section_title: string | null;
  card: number;
  kind: string;
  /** Identifies this exact card, so a card edited since the list was made is never removed by mistake. */
  fingerprint: string;
}

function kindOf(c: Cell): string {
  if (c.current === true) return "This season (dynamic card)";
  if (typeof c.holiday === "string") return "Holiday card: " + c.holiday.slice(0, 24) + " (v1, older method)";
  return "Launcher card";
}

/** Every Seasonal Hub card that sits at the top of a section or a view, across all dashboards the app may change. */
export async function listPlaced(hass: Hass): Promise<PlacedCard[]> {
  const out: PlacedCard[] = [];
  for (const d of await listDashboards(hass)) {
    let cfg: Cfg;
    try {
      cfg = await getConfig(hass, d.url_path);
    } catch {
      continue; // a dashboard with no saved layout has no cards to list
    }
    (cfg.views ?? []).forEach((v, vi) => {
      const view_title = typeof v.title === "string" && v.title ? v.title : typeof v.path === "string" ? v.path : "View " + (vi + 1);
      const base = { path: d.url_path, dashboard: d.title, view: vi, view_title };
      const take = (cards: unknown, section: number | null, section_title: string | null): void => {
        if (!Array.isArray(cards)) return;
        (cards as Cell[]).forEach((c, ci) => {
          if (c && c.type === CARD_TYPE) out.push({ ...base, section, section_title, card: ci, kind: kindOf(c), fingerprint: fingerprint(c) });
        });
      };
      take(v.cards, null, null);
      if (Array.isArray(v.sections)) (v.sections as Cell[]).forEach((s, si) => take(s.cards, si, sectionTitle(s, si)));
    });
  }
  return out;
}

/** Removes one card. Refuses if the card at that spot is no longer the one that was listed. */
export async function removeCard(
  hass: Hass,
  dataDir: string,
  req: { path: unknown; view: unknown; section: unknown; card: unknown; fingerprint: unknown },
): Promise<AddResult> {
  const path = asPath(req.path);
  const before = await getConfig(hass, path);
  const next = JSON.parse(JSON.stringify(before)) as Cfg;
  const view = typeof req.view === "number" && Number.isInteger(req.view) ? next.views?.[req.view] : undefined;
  if (!view) throw new Error("That view does not exist any more. Refresh the list.");
  const ci = req.card;
  if (typeof ci !== "number" || !Number.isInteger(ci) || ci < 0) throw new Error("That card is not there any more. Refresh the list.");
  const secIdx = req.section;
  let list: Cell[] | undefined;
  let section: Cell | undefined;
  if (secIdx === null || secIdx === undefined) list = Array.isArray(view.cards) ? (view.cards as Cell[]) : undefined;
  else {
    section = typeof secIdx === "number" && Number.isInteger(secIdx) && Array.isArray(view.sections) ? ((view.sections as Cell[])[secIdx]) : undefined;
    list = section && Array.isArray(section.cards) ? (section.cards as Cell[]) : undefined;
  }
  const card = list?.[ci];
  if (!list || !card || card.type !== CARD_TYPE || typeof req.fingerprint !== "string" || fingerprint(card) !== req.fingerprint) {
    throw new Error("That card was changed or moved since the list was made, so I did not remove anything. Refresh the list.");
  }
  list.splice(ci, 1);
  // A section that held only this card and looks app-made (nothing but a type, columns and the card) goes with it.
  let sectionGone = false;
  if (section && list.length === 0 && Array.isArray(view.sections)) {
    const extra = Object.keys(section).filter((k) => !["type", "cards", "column_span"].includes(k));
    if (extra.length === 0) {
      (view.sections as Cell[]).splice(secIdx as number, 1);
      sectionGone = true;
    }
  }
  const id = await commit(hass, dataDir, path, before, next);
  const name = typeof view.title === "string" && view.title ? view.title : "that view";
  return { backup: id, message: "Removed from \"" + name + "\"" + (sectionGone ? " along with its now-empty section" : "") + "." };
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
