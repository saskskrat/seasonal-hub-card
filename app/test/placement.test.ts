import { describe, expect, test } from "bun:test";
import { currentCard } from "../web/cards";
import { addCard, listViews, undoAdd } from "../src/dashboards";
import { FakeHass, tmpDir } from "./helpers";

type Cell = Record<string, unknown>;
const cfg = () => ({
  views: [
    {
      title: "Home",
      type: "sections",
      sections: [
        { type: "grid", cards: [{ type: "heading", heading: "Lights" }, { type: "tile", entity: "light.a" }] },
        { type: "grid", cards: [{ type: "tile", entity: "light.b" }] },
      ],
    },
    { title: "Old", cards: [{ type: "markdown", content: "x" }, { type: "markdown", content: "y" }] },
    { title: "Kiosk", type: "panel", cards: [{ type: "iframe" }] },
  ],
});

function rig() {
  const hass = new FakeHass();
  hass.lovelace = { "": cfg() };
  const dir = tmpDir();
  const view = (i: number): { sections?: Array<{ cards: Cell[] }>; cards?: Cell[] } => (hass.lovelace[""] as ReturnType<typeof cfg>).views[i] as never;
  const add = (more: Record<string, unknown>, v = 0) => addCard(hass, dir, { path: null, view: v, card: currentCard() as Cell, ...more });
  return { hass, dir, view, add };
}

describe("P1 where the card goes in a sections view", () => {
  test("the views list names each section by its heading", async () => {
    const { hass } = rig();
    const v = (await listViews(hass, null))[0];
    expect(v?.sections).toEqual([{ index: 0, title: "Section 1: Lights" }, { index: 1, title: "Section 2" }]);
    expect((await listViews(hass, null))[1]?.sections).toBeUndefined();
  });

  test("with nothing chosen it still goes to the bottom of the last section, as before", async () => {
    const { view, add } = rig();
    await add({});
    expect(view(0).sections?.[1]?.cards.at(-1)?.type).toBe("custom:seasonal-hub-app-card");
  });

  test("a chosen section, bottom", async () => {
    const { view, add } = rig();
    const r = await add({ place: 0, at: "bottom" });
    expect(view(0).sections?.[0]?.cards.at(-1)?.type).toBe("custom:seasonal-hub-app-card");
    expect(r.message).toBe('Added to "Home", the bottom of section 1: lights.');
  });

  test("a chosen section, top: below the section's heading, not above it", async () => {
    const { view, add } = rig();
    await add({ place: 0, at: "top" });
    const cards = view(0).sections?.[0]?.cards ?? [];
    expect(cards[0]?.type).toBe("heading");
    expect(cards[1]?.type).toBe("custom:seasonal-hub-app-card");
    expect(cards).toHaveLength(3);
  });

  test("top of a section with no heading is the very first card", async () => {
    const { view, add } = rig();
    await add({ place: 1, at: "top" });
    expect(view(0).sections?.[1]?.cards[0]?.type).toBe("custom:seasonal-hub-app-card");
  });

  test("a new section of its own, at the top or the bottom", async () => {
    const a = rig();
    await a.add({ place: "new", at: "top" });
    expect(a.view(0).sections).toHaveLength(3);
    expect(a.view(0).sections?.[0]?.cards[0]?.type).toBe("custom:seasonal-hub-app-card");
    expect(a.view(0).sections?.[1]?.cards[0]?.type).toBe("heading");
    const b = rig();
    const r = await b.add({ place: "new" });
    expect(b.view(0).sections?.[2]?.cards).toHaveLength(1);
    expect(r.message).toContain("a new section at the bottom");
  });

  test("a section that is not there, or a nonsense place, is refused and nothing is saved", async () => {
    const { hass, add } = rig();
    await expect(add({ place: 7 })).rejects.toThrow("does not exist");
    await expect(add({ place: -1 })).rejects.toThrow("does not exist");
    await expect(add({ place: 1.5 })).rejects.toThrow("does not exist");
    await expect(add({ place: "{{x}}" })).rejects.toThrow("does not exist");
    expect(hass.lovelaceSaves).toBe(0);
  });

  test("a bad position is refused", async () => {
    const { add } = rig();
    await expect(add({ at: "middle" })).rejects.toThrow("top or bottom");
  });
});

describe("P1b a section across the whole dashboard", () => {
  test("it spans every column of the view, with the card full width inside it", async () => {
    const { hass, add, view } = rig();
    (hass.lovelace[""] as { views: Array<Record<string, unknown>> }).views[0]!.max_columns = 2;
    const r = await add({ place: "wide", at: "top" });
    const first = view(0).sections?.[0] as unknown as { column_span: number; cards: Cell[] };
    expect(first.column_span).toBe(2);
    expect(first.cards[0]?.grid_options).toEqual({ columns: "full" });
    expect(r.message).toContain("a new section across the whole dashboard at the top");
  });

  test("a view with no max_columns uses Home Assistant's default of four", async () => {
    const { add, view } = rig();
    await add({ place: "wide" });
    const last = view(0).sections?.at(-1) as unknown as { column_span: number };
    expect(last.column_span).toBe(4);
  });

  test("a wrong max_columns is ignored in favour of four, and an explicit width is kept", async () => {
    const { hass, add, view } = rig();
    (hass.lovelace[""] as { views: Array<Record<string, unknown>> }).views[0]!.max_columns = "lots";
    await add({ place: "wide", width: 6 });
    const last = view(0).sections?.at(-1) as unknown as { column_span: number; cards: Cell[] };
    expect(last.column_span).toBe(4);
    expect(last.cards[0]?.grid_options).toEqual({ columns: 6 });
  });

  test("a plain new section stays one column wide", async () => {
    const { add, view } = rig();
    await add({ place: "new" });
    expect((view(0).sections?.at(-1) as unknown as { column_span?: number }).column_span).toBeUndefined();
  });
});

describe("P2 width", () => {
  test("each preset becomes grid_options.columns and is named in the message", async () => {
    for (const [w, name] of [[12, "the full width of the section"], [6, "half the section"], [4, "a third of the section"], [3, "a quarter of the section"]] as const) {
      const { view, add } = rig();
      const r = await add({ width: w });
      const card = view(0).sections?.[1]?.cards.at(-1) as Cell;
      expect(card.grid_options).toEqual({ columns: w === 12 ? "full" : w });
      expect(r.message.endsWith(`, ${name}.`)).toBe(true);
    }
  });

  test("no width leaves the card's own size alone", async () => {
    const { view, add } = rig();
    await add({});
    expect((view(0).sections?.[1]?.cards.at(-1) as Cell).grid_options).toBeUndefined();
  });

  test("only the four presets are accepted", async () => {
    const { hass, add } = rig();
    for (const bad of [0, 5, 13, "wide", -4, 6.5]) await expect(add({ width: bad })).rejects.toThrow("width must be");
    expect(hass.lovelaceSaves).toBe(0);
  });

  test("the card's own config is not changed by adding it", async () => {
    const { add } = rig();
    const base = currentCard() as Cell;
    await add({ width: 12 });
    expect(base.grid_options).toBeUndefined();
  });
});

describe("P3 other views", () => {
  test("a masonry view takes top or bottom, and refuses a section or a width", async () => {
    const top = rig();
    await top.add({ at: "top" }, 1);
    expect(top.view(1).cards?.[0]?.type).toBe("custom:seasonal-hub-app-card");
    const bottom = rig();
    await bottom.add({ at: "bottom" }, 1);
    expect(bottom.view(1).cards?.at(-1)?.type).toBe("custom:seasonal-hub-app-card");
    const fresh = rig();
    await expect(fresh.add({ place: 0 }, 1)).rejects.toThrow("sections view");
    await expect(fresh.add({ width: 6 }, 1)).rejects.toThrow("sections view");
  });

  test("a panel view is still refused", async () => {
    const { add } = rig();
    await expect(add({ at: "top" }, 2)).rejects.toThrow("panel");
  });

  test("the same card is still never added twice, wherever it went", async () => {
    const { add } = rig();
    await add({ place: 0, at: "top" });
    await expect(add({ place: 1, at: "bottom" })).rejects.toThrow("already");
  });

  test("Undo puts the dashboard back exactly, after any placement", async () => {
    const { hass, dir, add } = rig();
    const before = JSON.stringify(hass.lovelace[""]);
    const r = await add({ place: "new", at: "top", width: 12 });
    expect(JSON.stringify(hass.lovelace[""])).not.toBe(before);
    await undoAdd(hass, dir, r.backup);
    expect(JSON.stringify(hass.lovelace[""])).toBe(before);
  });
});
