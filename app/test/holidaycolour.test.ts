import { describe, expect, test } from "bun:test";
import { COLOR_RE } from "../../src/holidays";
import { Access } from "../src/access";
import { Engine } from "../src/engine";
import { publicView } from "../src/publish";
import { INGRESS_PEER, makeHandler } from "../src/server";
import { Store } from "../src/store";
import { FakeHass, tmpDir } from "./helpers";

const now = new Date("2026-12-10T12:00:00");

describe("H3 the app publishes and stores holiday colours", () => {
  test("every holiday is published with a valid colour, built-ins with their own", () => {
    const store = new Store(tmpDir());
    store.saveConfig({ holidays: [{ id: "christmas", name: "Christmas", window: { type: "fixed", start: "12-01", end: "12-26" } }, { id: "diwali", name: "Diwali", window: { type: "fixed", start: "11-01", end: "11-05" } }] });
    const view = publicView(store, now);
    expect(view.length).toBe(2);
    for (const v of view) expect(COLOR_RE.test(v.color)).toBe(true);
    expect(view.find((v) => v.id === "christmas")?.color).toBe("#e53935");
  });

  function api() {
    const store = new Store(tmpDir());
    const handler = makeHandler({ store, engine: new Engine(new FakeHass(), store), hass: new FakeHass(), webDir: tmpDir(), dataDir: tmpDir(), now: () => now, onConfigSaved: async () => undefined, access: new Access(tmpDir()) });
    const put = (b: unknown) => handler(new Request("http://app/api/config", { method: "PUT", body: JSON.stringify(b), headers: { "Content-Type": "application/json" } }), INGRESS_PEER);
    const get = async () => ((await (await handler(new Request("http://app/api/config"), INGRESS_PEER)).json()) as { config: { holidays: Array<{ id: string; color: string }> } }).config.holidays;
    return { put, get, store };
  }
  const h = (id: string, color?: unknown) => ({ id, name: id, ...(color === undefined ? {} : { color }), window: { type: "fixed", start: "06-01", end: "06-02" } });

  test("a chosen colour is saved, survives a restart and is published", async () => {
    const { put, get, store } = api();
    expect((await put({ holidays: [h("christmas", "#123456")] })).status).toBe(200);
    expect((await get()).find((x) => x.id === "christmas")?.color).toBe("#123456");
    expect(publicView(store, now).find((v) => v.id === "christmas")?.color).toBe("#123456");
  });

  test("a bad colour sent to the API is replaced by the holiday's default, not stored", async () => {
    const { put, get } = api();
    await put({ holidays: [h("christmas", "url(javascript:alert(1))"), h("diwali", "<script>")] });
    const list = await get();
    expect(list.find((x) => x.id === "christmas")?.color).toBe("#e53935");
    const d = list.find((x) => x.id === "diwali")?.color as string;
    expect(COLOR_RE.test(d)).toBe(true);
  });
});
