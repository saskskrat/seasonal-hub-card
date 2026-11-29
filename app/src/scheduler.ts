import { isInSeason, isoDate, rangesStartingIn } from "../../src/holidays";
import type { HolidayCfg, WindowSpec } from "../../src/types";
import type { Engine } from "./engine";
import type { Store } from "./store";

/** The wall clock in a given IANA time zone, as a Date whose local fields read that time. */
export function wallClock(tz: string, at: Date = new Date()): Date {
  try {
    return new Date(at.toLocaleString("en-US", { timeZone: tz }));
  } catch {
    return at;
  }
}

/** Start date (YYYY-MM-DD) of the season that contains `now`, or null when out of season. */
export function seasonKey(w: WindowSpec, now: Date): string | null {
  const t = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  for (const yr of [now.getFullYear() - 1, now.getFullYear()]) {
    for (const r of rangesStartingIn(w, yr)) {
      if (t >= r.start.getTime() && t <= r.end.getTime()) return isoDate(r.start);
    }
  }
  return null;
}

export interface TickReport {
  activated: string[];
  reverted: string[];
}

/**
 * Brings every holiday in line with the calendar. Safe to call as often as you like: an
 * activation happens once per season, and a revert is retried on every call until it works.
 * Reverts run first, in reverse config order, so a device shared by two overlapping holidays
 * is handed back by the holiday that set it last.
 */
export async function tick(store: Store, engine: Engine, now: Date): Promise<TickReport> {
  const report: TickReport = { activated: [], reverted: [] };
  const hols: HolidayCfg[] = store.effective().holidays;
  for (const h of [...hols].reverse()) {
    const st = store.holiday(h.id);
    const wanted = h.enabled && isInSeason(h.window, now);
    // Once its season arrives, a holiday started by hand is under the calendar's control like any other.
    if (wanted && st.manual) st.manual = false;
    if (st.active && !wanted && !st.manual) {
      const r = await engine.revert(h.id);
      if (r.ok) report.reverted.push(h.id);
    }
  }
  for (const h of hols) {
    const st = store.holiday(h.id);
    if (!h.enabled || !isInSeason(h.window, now)) continue;
    const key = seasonKey(h.window, now);
    if (st.active || (key !== null && st.doneSeason === key)) continue;
    const r = await engine.activate(h.id, { music: h.music_on_activate });
    if (store.holiday(h.id).active) {
      if (key) store.holiday(h.id).doneSeason = key;
      store.saveState();
      report.activated.push(h.id);
    } else if (!r.ok) {
      // Nothing took effect (for example the lights are unknown): leave it open so the next tick retries.
    }
  }
  return report;
}
