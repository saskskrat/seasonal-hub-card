import type { WindowSpec } from "./types";

export interface BuiltinHoliday {
  id: string;
  name: string;
  emoji: string;
  /** The holiday's own colour (#rrggbb): its icon circle, and the card background in holiday colour mode. */
  color: string;
  window: WindowSpec;
}

export const BUILTIN_HOLIDAYS: readonly BuiltinHoliday[] = [
  { id: "halloween", name: "Halloween", emoji: "🎃", color: "#fb8c00", window: { type: "fixed", start: "10-01", end: "10-31" } },
  { id: "christmas", name: "Christmas", emoji: "🎄", color: "#e53935", window: { type: "fixed", start: "12-01", end: "12-26" } },
  { id: "valentines", name: "Valentine's Day", emoji: "💘", color: "#ec407a", window: { type: "fixed", start: "02-07", end: "02-14" } },
  { id: "stpatricks", name: "St. Patrick's Day", emoji: "☘️", color: "#43a047", window: { type: "fixed", start: "03-10", end: "03-17" } },
  { id: "easter", name: "Easter", emoji: "🐰", color: "#ab47bc", window: { type: "easter", before: 7, after: 1 } },
  { id: "canadaday", name: "Canada Day", emoji: "🍁", color: "#e53935", window: { type: "fixed", start: "06-24", end: "07-01" } },
  { id: "thanksgiving", name: "Thanksgiving (Canada)", emoji: "🦃", color: "#a1662f", window: { type: "thanksgiving_ca", before: 7, after: 0 } },
];

export const BUILTIN_IDS: ReadonlySet<string> = new Set(BUILTIN_HOLIDAYS.map((h) => h.id));

/** What a colour must look like to be accepted anywhere: six hex digits, nothing else. */
export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Festive colours handed out to holidays that have none of their own, so no holiday is ever colourless. */
const PALETTE: readonly string[] = ["#3949ab", "#00897b", "#d81b60", "#6d4c41", "#039be5", "#7cb342", "#f4511e", "#5e35b1"];

/**
 * The default colour of a holiday: its own for a built-in one, and for any other a colour picked from the
 * palette by its id, so the same holiday always gets the same colour and different ones usually differ.
 */
export function defaultColor(id: string): string {
  const b = BUILTIN_HOLIDAYS.find((x) => x.id === id);
  if (b) return b.color;
  let n = 0;
  for (let i = 0; i < id.length; i++) n = (n * 31 + id.charCodeAt(i)) >>> 0;
  return PALETTE[n % PALETTE.length] as string;
}

const DAY = 86_400_000;

/** Anonymous Gregorian algorithm (Meeus/Jones/Butcher). Returns a UTC-midnight date. */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 or 4
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

/** Canadian Thanksgiving: second Monday of October. */
export function thanksgivingCA(year: number): Date {
  const dow = new Date(Date.UTC(year, 9, 1)).getUTCDay(); // 0 = Sunday
  const firstMonday = 1 + ((8 - dow) % 7);
  return new Date(Date.UTC(year, 9, firstMonday + 7));
}

export function parseMD(md: string): { m: number; d: number } | null {
  const mt = /^(\d{2})-(\d{2})$/.exec(md);
  if (!mt) return null;
  const m = Number(mt[1]);
  const d = Number(mt[2]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(2024, m - 1, d)); // leap year so 02-29 is allowed
  if (t.getUTCMonth() !== m - 1) return null;
  return { m, d };
}

export interface Range {
  start: Date;
  end: Date; // inclusive, UTC midnight of the last day
}

/** Season ranges that START in the given year. */
export function rangesStartingIn(w: WindowSpec, year: number): Range[] {
  if (w.type === "easter") {
    const e = easterSunday(year).getTime();
    return [{ start: new Date(e - w.before * DAY), end: new Date(e + w.after * DAY) }];
  }
  if (w.type === "thanksgiving_ca") {
    const t = thanksgivingCA(year).getTime();
    return [{ start: new Date(t - w.before * DAY), end: new Date(t + w.after * DAY) }];
  }
  const s = parseMD(w.start);
  const e = parseMD(w.end);
  if (!s || !e) return [];
  const wraps = s.m > e.m || (s.m === e.m && s.d > e.d);
  return [
    {
      start: new Date(Date.UTC(year, s.m - 1, s.d)),
      end: new Date(Date.UTC(wraps ? year + 1 : year, e.m - 1, e.d)),
    },
  ];
}

export function isInSeason(w: WindowSpec, now: Date): boolean {
  const t = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const y = now.getFullYear();
  for (const yr of [y - 1, y]) {
    for (const r of rangesStartingIn(w, yr)) {
      if (t >= r.start.getTime() && t <= r.end.getTime()) return true;
    }
  }
  return false;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtMD(md: string): string {
  const p = parseMD(md);
  return p ? `${MONTHS[p.m - 1]} ${p.d}` : md;
}

function fmtDate(d: Date): string {
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** Human readable window, e.g. "Oct 1 – Oct 31" or "Mar 29 – Apr 6 (2026)". */
export function describeWindow(w: WindowSpec, now: Date): string {
  if (w.type === "fixed") return `${fmtMD(w.start)} – ${fmtMD(w.end)}`;
  const r = rangesStartingIn(w, now.getFullYear())[0];
  if (!r) return "?";
  return `${fmtDate(r.start)} – ${fmtDate(r.end)} (${now.getFullYear()})`;
}

export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
