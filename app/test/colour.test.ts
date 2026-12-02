import { describe, expect, test } from "bun:test";
import { addCard, withColour } from "../src/dashboards";
import { currentCard } from "../web/cards";
import { FakeHass, tmpDir } from "./helpers";

type Cell = Record<string, unknown>;
const cfg = () => ({ views: [{ title: "Home", type: "sections", sections: [{ type: "grid", cards: [{ type: "tile", entity: "light.a" }] }] }] });

describe("K3 the card colour choice when adding", () => {
  test("system colour writes nothing extra, holiday colour writes color_mode", () => {
    const base = currentCard() as Cell;
    expect(withColour(base, undefined)).toBe(base);
    expect(withColour(base, "system")).toBe(base);
    expect(withColour(base, "holiday")).toEqual({ ...base, color_mode: "holiday" });
    expect(base.color_mode).toBeUndefined();
  });

  test("anything else is refused", () => {
    for (const bad of ["red", "#ff0000", 1, {}, "HOLIDAY"]) expect(() => withColour(currentCard() as Cell, bad)).toThrow("color_mode must be");
  });

  test("a card added in holiday colour carries it into the saved dashboard", async () => {
    const hass = new FakeHass();
    hass.lovelace = { "": cfg() };
    await addCard(hass, tmpDir(), { path: null, view: 0, card: withColour(currentCard() as Cell, "holiday") });
    const cards = (hass.lovelace[""] as ReturnType<typeof cfg>).views[0]?.sections[0]?.cards as Cell[];
    expect(cards.at(-1)?.color_mode).toBe("holiday");
  });
});
