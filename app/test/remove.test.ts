import { describe, expect, test } from "bun:test";
import { addCard, listPlaced, removeCard, undoAdd } from "../src/dashboards";
import { INGRESS_PEER, makeHandler } from "../src/server";
import { Access } from "../src/access";
import { Engine } from "../src/engine";
import { Store } from "../src/store";
import { currentCard, holidayCard, launcherCard } from "../web/cards";
import { FakeHass, tmpDir } from "./helpers";

type Cell = Record<string, unknown>;
const ours = (extra: Cell = {}): Cell => ({ type: "custom:seasonal-hub-app-card", current: true, ...extra });

const cfg = () => ({
  views: [
    {
      title: "Home",
      type: "sections",
      sections: [
        { type: "grid", cards: [{ type: "heading", heading: "Lights" }, { type: "tile", entity: "light.a" }, ours()] },
        { type: "grid", column_span: 2, cards: [ours({ current: false, holiday: "easter" })] },
        { type: "grid", title: "Mine", cards: [ours({ current: false })] },
      ],
    },
    { title: "Old", cards: [{ type: "markdown", content: "x" }, ours({ current: false, holiday: "christmas" })] },
  ],
});

function rig() {
  const hass = new FakeHass();
  hass.lovelace = { "": cfg(), tablet: cfg() };
  const dir = tmpDir();
  const home = (p = ""): { views: Array<{ sections?: Array<Record<string, unknown>>; cards?: Cell[] }> } => hass.lovelace[p] as never;
  return { hass, dir, home };
}

describe("R1 listing the cards the app put on dashboards", () => {
  test("every Seasonal Hub card on every dashboard, with where it is and what it is", async () => {
    const { hass } = rig();
    const all = await listPlaced(hass);
    expect(all).toHaveLength(8);
    const first = all[0];
    expect(first).toMatchObject({ path: null, view: 0, section: 0, card: 2, section_title: "Section 1: Lights", kind: "This season (dynamic card)" });
    expect(all.some((c) => c.kind === "Holiday card: easter (v1, older method)")).toBe(true);
    expect(all.some((c) => c.kind === "Launcher card")).toBe(true);
    expect(all.filter((c) => c.view === 1 && c.section === null)).toHaveLength(2);
    expect(new Set(all.map((c) => c.fingerprint)).size).toBeGreaterThan(1);
  });

});

describe("R2 removing one", () => {
  async function target(hass: FakeHass, pick: (c: Awaited<ReturnType<typeof listPlaced>>[number]) => boolean) {
    const c = (await listPlaced(hass)).find(pick);
    if (!c) throw new Error("no such card");
    return { path: c.path, view: c.view, section: c.section, card: c.card, fingerprint: c.fingerprint };
  }

  test("takes out exactly that card and leaves everything else alone", async () => {
    const { hass, dir, home } = rig();
    const t = await target(hass, (c) => c.path === null && c.view === 0 && c.section === 0);
    const r = await removeCard(hass, dir, t);
    const cards = home().views[0]?.sections?.[0]?.cards as Cell[];
    expect(cards.map((c) => c.type)).toEqual(["heading", "tile"]);
    expect(r.message).toBe('Removed from "Home".');
    expect(JSON.stringify(home("tablet"))).toBe(JSON.stringify(cfg()));
  });

  test("a masonry view's card comes out of the view's own list", async () => {
    const { hass, dir, home } = rig();
    await removeCard(hass, dir, await target(hass, (c) => c.view === 1 && c.path === null));
    expect(home().views[1]?.cards).toHaveLength(1);
  });

  test("a section that held only that card and looks app-made goes with it", async () => {
    const { hass, dir, home } = rig();
    const r = await removeCard(hass, dir, await target(hass, (c) => c.path === null && c.section === 1));
    expect(home().views[0]?.sections).toHaveLength(2);
    expect(r.message).toContain("along with its now-empty section");
  });

  test("a section with its own settings stays, even when it is left empty", async () => {
    const { hass, dir, home } = rig();
    await removeCard(hass, dir, await target(hass, (c) => c.path === null && c.section === 2));
    expect(home().views[0]?.sections).toHaveLength(3);
    expect((home().views[0]?.sections?.[2]?.cards as Cell[]).length).toBe(0);
  });

  test("a card that was edited since the list was made is refused, and nothing is saved", async () => {
    const { hass, dir, home } = rig();
    const t = await target(hass, (c) => c.path === null && c.view === 0 && c.section === 0);
    (home().views[0]?.sections?.[0]?.cards as Cell[])[2] = ours({ title: "Edited by hand" });
    const saves = hass.lovelaceSaves;
    await expect(removeCard(hass, dir, t)).rejects.toThrow("changed or moved");
    expect(hass.lovelaceSaves).toBe(saves);
  });

  test("a card moved so another card is at that spot is refused", async () => {
    const { hass, dir, home } = rig();
    const t = await target(hass, (c) => c.path === null && c.view === 0 && c.section === 0);
    (home().views[0]?.sections?.[0]?.cards as Cell[]).splice(1, 1);
    await expect(removeCard(hass, dir, t)).rejects.toThrow("changed or moved");
  });

  test("it never removes a card that is not ours, whatever the fingerprint says", async () => {
    const { hass, dir } = rig();
    await expect(removeCard(hass, dir, { path: null, view: 0, section: 0, card: 1, fingerprint: "x" })).rejects.toThrow("changed or moved");
    await expect(removeCard(hass, dir, { path: null, view: 0, section: 0, card: 0, fingerprint: "x" })).rejects.toThrow("changed or moved");
  });

  test("nonsense places and numbers are refused", async () => {
    const { hass, dir } = rig();
    const bad: Array<Record<string, unknown>> = [
      { path: null, view: 9, section: 0, card: 0, fingerprint: "x" },
      { path: null, view: 0, section: 9, card: 0, fingerprint: "x" },
      { path: null, view: 0, section: 0, card: 99, fingerprint: "x" },
      { path: null, view: 0, section: 0, card: -1, fingerprint: "x" },
      { path: null, view: 0, section: 0, card: 1.5, fingerprint: "x" },
      { path: null, view: 0, section: "0", card: 0, fingerprint: "x" },
      { path: null, view: 0, section: 0, card: 2, fingerprint: 5 },
    ];
    for (const b of bad) await expect(removeCard(hass, dir, b as never)).rejects.toThrow();
    await expect(removeCard(hass, dir, { path: "../x", view: 0, section: 0, card: 0, fingerprint: "x" })).rejects.toThrow("valid dashboard");
  });

  test("Undo after a removal puts the dashboard back exactly", async () => {
    const { hass, dir, home } = rig();
    const before = JSON.stringify(home());
    const r = await removeCard(hass, dir, await target(hass, (c) => c.path === null && c.section === 1));
    expect(JSON.stringify(home())).not.toBe(before);
    await undoAdd(hass, dir, r.backup);
    expect(JSON.stringify(home())).toBe(before);
  });

  test("Undo refuses if the dashboard changed after the removal", async () => {
    const { hass, dir, home } = rig();
    const r = await removeCard(hass, dir, await target(hass, (c) => c.path === null && c.view === 1));
    home().views[1]?.cards?.push({ type: "markdown", content: "new" });
    await expect(undoAdd(hass, dir, r.backup)).rejects.toThrow("will not overwrite");
  });

  test("a card added in one panel session can be removed in the next", async () => {
    const { hass, dir, home } = rig();
    const before = (await listPlaced(hass)).length;
    await addCard(hass, dir, { path: "tablet", view: 1, card: launcherCard() as Cell });
    const list = await listPlaced(hass);
    expect(list.length).toBe(before + 1);
    const added = list.find((c) => c.path === "tablet" && c.kind === "Launcher card");
    expect(added).toBeDefined();
    await removeCard(hass, dir, { path: added?.path, view: added?.view, section: added?.section, card: added?.card, fingerprint: added?.fingerprint });
    expect((await listPlaced(hass)).length).toBe(before);
    expect(home("tablet").views[1]?.cards?.some((c) => c.type === "custom:seasonal-hub-app-card" && c.holiday === undefined && c.current !== true)).toBe(true);
    void currentCard;
    void holidayCard;
  });
});

describe("R3 the API", () => {
  function api() {
    const { hass, dir } = rig();
    const store = new Store(tmpDir());
    const handler = makeHandler({ store, engine: new Engine(hass, store), hass, webDir: tmpDir(), dataDir: dir, now: () => new Date(), onConfigSaved: async () => undefined, access: new Access(tmpDir()) });
    const get = (p: string) => handler(new Request("http://app" + p), INGRESS_PEER);
    const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
      handler(new Request("http://app" + p, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } }), INGRESS_PEER);
    return { get, post, handler };
  }

  test("list, then remove what was listed", async () => {
    const { get, post } = api();
    const list = ((await (await get("/api/dashboards/cards")).json()) as { cards: Array<Record<string, unknown>> }).cards;
    expect(list).toHaveLength(8);
    const c = list[0] as Record<string, unknown>;
    const r = await post("/api/dashboards/remove", { path: c.path, view: c.view, section: c.section, card: c.card, fingerprint: c.fingerprint });
    expect(r.status).toBe(200);
    expect(((await (await get("/api/dashboards/cards")).json()) as { cards: unknown[] }).cards).toHaveLength(7);
  });

  test("a stale or forged removal is a 400 with a clear message", async () => {
    const { post } = api();
    const r = await post("/api/dashboards/remove", { path: null, view: 0, section: 0, card: 2, fingerprint: "forged" });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain("changed or moved");
  });

  test("it is as locked down as every other write: ingress only, JSON only, same-site only", async () => {
    const { handler, post } = api();
    expect((await handler(new Request("http://app/api/dashboards/cards"), "10.0.0.5")).status).toBe(403);
    expect((await handler(new Request("http://app/api/dashboards/remove", { method: "POST", body: "{}", headers: { "Content-Type": "text/plain" } }), INGRESS_PEER)).status).toBe(415);
    expect((await post("/api/dashboards/remove", {}, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  });
});
