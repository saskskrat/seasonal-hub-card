import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizeConfig } from "../../src/config";
import type { CardConfig } from "../../src/types";

/** One captured entity: enough to put a light, switch or boolean back exactly. */
export interface SnapEntity {
  entity: string;
  state: string;
  attributes: Record<string, unknown>;
}

export interface RunLine {
  label: string;
  ok: boolean;
  warn?: boolean;
  message: string;
}

export interface LastRun {
  at: string;
  action: "activate" | "revert" | "music";
  ok: boolean;
  summary: string;
  results: RunLine[];
}

export interface HolidayState {
  active: boolean;
  /** Start date (YYYY-MM-DD) of the season last handled, so a season activates once. */
  doneSeason?: string;
  last?: LastRun;
}

export interface AppState {
  holidays: Record<string, HolidayState>;
  snapshots: Record<string, SnapEntity[]>;
}

const MAX_BYTES = 256 * 1024;

function atomicWrite(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

function readJson(path: string): unknown {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Everything the app keeps lives in two files under its own data folder. */
export class Store {
  private readonly cfgPath: string;
  private readonly statePath: string;
  config: CardConfig;
  warnings: string[];
  state: AppState = { holidays: {}, snapshots: {} };

  constructor(dir: string) {
    this.cfgPath = join(dir, "config.json");
    this.statePath = join(dir, "state.json");
    const n = normalizeConfig(readJson(this.cfgPath));
    this.config = n.config;
    this.warnings = n.warnings;
    const s = readJson(this.statePath) as Partial<AppState> | null;
    if (s && typeof s === "object") {
      this.state = {
        holidays: s.holidays && typeof s.holidays === "object" ? s.holidays : {},
        snapshots: s.snapshots && typeof s.snapshots === "object" ? s.snapshots : {},
      };
    }
  }

  /** Validates and saves. Anything unsafe is dropped exactly as the card drops it. */
  saveConfig(raw: unknown): { config: CardConfig; warnings: string[] } {
    if (JSON.stringify(raw ?? null).length > MAX_BYTES) throw new Error("configuration is too large");
    const n = normalizeConfig(raw);
    this.config = n.config;
    this.warnings = n.warnings;
    atomicWrite(this.cfgPath, JSON.stringify(n.config, null, 2));
    return { config: this.config, warnings: this.warnings };
  }

  holiday(id: string): HolidayState {
    let h = this.state.holidays[id];
    if (!h) {
      h = { active: false };
      this.state.holidays[id] = h;
    }
    return h;
  }

  saveState(): void {
    atomicWrite(this.statePath, JSON.stringify(this.state));
  }
}
