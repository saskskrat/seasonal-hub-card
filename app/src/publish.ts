import { describeWindow, isInSeason } from "../../src/holidays";
import { activeAmbience } from "./ambience";
import type { Access } from "./access";
import type { Store } from "./store";

export const HUB_SENSOR = "sensor.seasonal_hub";

export interface HolidayPublic {
  id: string;
  name: string;
  emoji: string;
  /** #rrggbb, always present. */
  color: string;
  enabled: boolean;
  in_season: boolean;
  active: boolean;
  window: string;
  has_music: boolean;
  last: { at: string; action: string; ok: boolean; summary: string } | null;
}

export function binaryId(id: string): string {
  return `binary_sensor.seasonal_hub_${id}_in_season`;
}

export function publicView(store: Store, now: Date): HolidayPublic[] {
  return store.effective().holidays.map((h) => {
    const st = store.state.holidays[h.id];
    const last = st?.last;
    return {
      id: h.id,
      name: h.name,
      emoji: h.emoji,
      color: h.color,
      enabled: h.enabled,
      in_season: h.enabled && isInSeason(h.window, now),
      active: st?.active === true,
      window: describeWindow(h.window, now),
      has_music: h.speakers.length > 0 && h.playlist !== undefined,
      last: last ? { at: last.at, action: last.action, ok: last.ok, summary: last.summary } : null,
    };
  });
}

export interface Setter {
  setState(entityId: string, state: string, attributes: Record<string, unknown>): Promise<void>;
}

/**
 * Publishes what the cards need: one sensor with every holiday, and one in-season
 * binary sensor per holiday. These entities belong to no integration, so Home Assistant
 * forgets them on restart. The app republishes on start and on a heartbeat.
 */
export async function publish(setter: Setter, store: Store, now: Date, access?: Access): Promise<void> {
  const view = publicView(store, now);
  await setter.setState(HUB_SENSOR, String(view.filter((v) => v.in_season).length), {
    friendly_name: "Seasonal Hub",
    icon: "mdi:calendar-star",
    holidays: view,
    ambience: activeAmbience(store.ambience, store.effective().holidays, now),
    updated: now.toISOString(),
    // Who may run a holiday, and what a card needs to ask for one. Absent means admins only (older apps).
    access: access ? access.publicView() : { mode: "admin" },
    results: access ? access.results : [],
  });
  for (const v of view) {
    await setter.setState(binaryId(v.id), v.in_season ? "on" : "off", {
      friendly_name: `${v.name} season`,
      icon: "mdi:calendar-star",
      active: v.active,
    });
  }
}
