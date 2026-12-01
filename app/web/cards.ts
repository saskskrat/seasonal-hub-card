/** Dashboard card snippets to copy, and the same cards as objects for the one-click "Add to a dashboard". */

export const CARD_TYPE = "custom:seasonal-hub-app-card";

export interface SnippetHoliday {
  id: string;
  name: string;
  emoji: string;
}

export interface Snippet {
  key: string;
  title: string;
  note: string;
  yaml: string;
  /** "recommended" is the dynamic card; "legacy" is the older one-card-per-holiday method. */
  tag?: "recommended" | "legacy";
}

const SAFE_ID = /^[a-z][a-z0-9_]{0,23}$/;

/** The same cards as the snippets below, as objects, for the "Add to a dashboard" button. */
/** The dynamic card: whichever holidays are in season, and nothing at all when none are. */
export function currentCard(): Record<string, unknown> {
  return {
    type: CARD_TYPE,
    current: true,
    title: "This season",
    visibility: [{ condition: "numeric_state", entity: "sensor.seasonal_hub", above: 0 }],
  };
}

export function launcherCard(): Record<string, unknown> {
  return { type: CARD_TYPE, title: "Seasons" };
}

export function holidayCard(id: string): Record<string, unknown> | null {
  if (!SAFE_ID.test(id)) return null;
  return {
    type: CARD_TYPE,
    holiday: id,
    visibility: [{ condition: "state", entity: `binary_sensor.seasonal_hub_${id}_in_season`, state: "on" }],
  };
}

export function currentSnippet(): Snippet {
  return {
    key: "current",
    tag: "recommended",
    title: "✨ Current holiday card (recommended)",
    note: "One card for the whole year. It shows whichever holiday is in season and is gone from the dashboard when no holiday is on. Tap lights up the house, press and hold adds the music, double-tap puts things back, and the small info icon explains it and holds the easter egg button.",
    yaml: [
      `type: ${CARD_TYPE}`,
      "current: true",
      "title: This season",
      "visibility:",
      "  - condition: numeric_state",
      "    entity: sensor.seasonal_hub",
      "    above: 0",
    ].join("\n"),
  };
}

export function launcherSnippet(): Snippet {
  return {
    key: "launcher",
    title: "Launcher card",
    note: "One compact card that expands to every enabled holiday: activate, revert, music and the easter eggs.",
    yaml: [`type: ${CARD_TYPE}`, "title: Seasons"].join("\n"),
  };
}

/**
 * The per-holiday card hides itself off-season. The `visibility` block makes Home Assistant
 * itself drop the card from the layout too, so no empty gap is left in a sections view.
 */
export function holidaySnippet(h: SnippetHoliday): Snippet | null {
  if (!SAFE_ID.test(h.id)) return null;
  return {
    key: h.id,
    tag: "legacy",
    title: `${h.emoji} ${h.name} (v1, older method)`,
    note: "The older way: one card per holiday that appears when its season starts. The current holiday card does this for every holiday with a single card, so use that instead unless you want a fixed layout.",
    yaml: [
      `type: ${CARD_TYPE}`,
      `holiday: ${h.id}`,
      "visibility:",
      "  - condition: state",
      `    entity: binary_sensor.seasonal_hub_${h.id}_in_season`,
      '    state: "on"',
    ].join("\n"),
  };
}

export function allSnippets(holidays: readonly SnippetHoliday[]): Snippet[] {
  const out: Snippet[] = [currentSnippet(), launcherSnippet()];
  for (const h of holidays) {
    const s = holidaySnippet(h);
    if (s) out.push(s);
  }
  return out;
}
