import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultHoliday } from "../../src/config";
import type { Hass, HassState, HolidayCfg } from "../../src/types";

export interface Call {
  domain: string;
  service: string;
  data: Record<string, unknown>;
  target?: Record<string, unknown>;
}

/** A Home Assistant that records every service call and applies simple light/switch semantics. */
export class FakeHass implements Hass {
  states: Record<string, HassState> = {};
  calls: Call[] = [];
  failEntities = new Set<string>();
  connected = true;
  timeZone = "America/Chicago";

  set(entity: string, state: string, attributes: Record<string, unknown> = {}): void {
    this.states[entity] = { state, attributes };
  }

  async callService(domain: string, service: string, data: Record<string, unknown> = {}, target?: Record<string, unknown>): Promise<unknown> {
    const id = (target?.entity_id as string | undefined) ?? "";
    this.calls.push({ domain, service, data, ...(target ? { target } : {}) });
    if (this.failEntities.has(id)) throw new Error(`${id} refused`);
    if (service === "turn_on" && this.states[id]) {
      const attrs: Record<string, unknown> = { ...this.states[id]?.attributes, ...data };
      if (typeof data.brightness_pct === "number") attrs.brightness = Math.round(data.brightness_pct * 2.55);
      this.states[id] = { state: "on", attributes: attrs };
    }
    if (service === "turn_off" && this.states[id]) this.states[id] = { state: "off", attributes: {} };
    return {};
  }

  /** Saved dashboards by url_path ("" is the default dashboard). Only storage-mode ones are listed. */
  lovelace: Record<string, unknown> = {};
  lovelaceSaves = 0;

  async callWS<T = unknown>(msg: Record<string, unknown> = {}): Promise<T> {
    const key = typeof msg.url_path === "string" ? msg.url_path : "";
    if (msg.type === "lovelace/dashboards/list") {
      return Object.keys(this.lovelace).filter((k) => k !== "").map((k) => ({ url_path: k, title: k.toUpperCase(), mode: "storage" })) as unknown as T;
    }
    if (msg.type === "lovelace/config") {
      if (!(key in this.lovelace)) throw new Error("config_not_found");
      return JSON.parse(JSON.stringify(this.lovelace[key])) as T;
    }
    if (msg.type === "lovelace/config/save") {
      this.lovelaceSaves++;
      this.lovelace[key] = JSON.parse(JSON.stringify(msg.config));
      return undefined as T;
    }
    return [] as unknown as T;
  }
}

export function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "shub-"));
}

/** A Christmas holiday that sets one light red at 40% and uses the snapshot revert. */
export function xmas(over: Partial<HolidayCfg> = {}): HolidayCfg {
  const h = defaultHoliday("christmas");
  h.devices = [{ entity: "light.tree", behavior: "on", color: "#ff0000", brightness: 40 }];
  return { ...h, ...over };
}
