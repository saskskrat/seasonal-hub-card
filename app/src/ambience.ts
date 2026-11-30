import { isInSeason } from "../../src/holidays";
import type { HolidayCfg } from "../../src/types";

/**
 * Seasonal ambience on dashboards that show a Seasonal Hub card: gentle falling snow while
 * Christmas is in season, falling leaves through the autumn months. Both are on by default and
 * can be switched off in the panel.
 */

export interface Ambience {
  snow: boolean;
  leaves: boolean;
}

export const AUTUMN_MONTHS: readonly number[] = [8, 9, 10]; // September, October, November (Date.getMonth)

export function defaultAmbience(): Ambience {
  return { snow: true, leaves: true };
}

export function normalizeAmbience(raw: unknown): Ambience {
  const r = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return { snow: r.snow !== false, leaves: r.leaves !== false };
}

/** What is falling right now: "snow", "leaves", or nothing. Snow wins if the two ever overlap. */
export function activeAmbience(a: Ambience, holidays: readonly HolidayCfg[], now: Date): string[] {
  const xmas = holidays.find((h) => h.id === "christmas");
  if (a.snow && xmas && xmas.enabled && isInSeason(xmas.window, now)) return ["snow"];
  if (a.leaves && AUTUMN_MONTHS.includes(now.getMonth())) return ["leaves"];
  return [];
}
