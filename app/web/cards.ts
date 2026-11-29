/** Ready-to-paste dashboard card snippets. The app never writes to a dashboard; it only hands these out. */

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
}

const SAFE_ID = /^[a-z][a-z0-9_]{0,23}$/;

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
    title: `${h.emoji} ${h.name}`,
    note: "Appears by itself when this season starts and disappears when it ends.",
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
  const out: Snippet[] = [launcherSnippet()];
  for (const h of holidays) {
    const s = holidaySnippet(h);
    if (s) out.push(s);
  }
  return out;
}
