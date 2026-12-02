import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../src/engine";
import { Access } from "../src/access";
import { INGRESS_PEER, makeHandler } from "../src/server";
import { Store } from "../src/store";
import { FakeHass, tmpDir, xmas } from "./helpers";

function setup() {
  const store = new Store(tmpDir());
  const hass = new FakeHass();
  hass.set("light.tree", "on", { friendly_name: "Tree", brightness: 200 });
  hass.set("switch.porch", "off");
  hass.set("sensor.temp", "20");
  hass.set("media_player.kitchen", "idle", { friendly_name: "Kitchen" });
  const webDir = mkdtempSync(join(tmpdir(), "shub-web-"));
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>x</title>");
  writeFileSync(join(webDir, "app.js"), "console.log(1)");
  let saved = 0;
  let accessSaved = 0;
  const access = new Access(tmpDir());
  const handler = makeHandler({
    store,
    engine: new Engine(hass, store),
    hass,
    webDir,
    dataDir: tmpDir(),
    now: () => new Date("2026-12-10T12:00:00"),
    onConfigSaved: async () => {
      saved++;
    },
    access,
    onAccessSaved: async () => {
      accessSaved++;
    },
  });
  return { store, hass, handler, access, accessSaved: () => accessSaved, saved: () => saved };
}

const req = (path: string, init: RequestInit = {}): Request => new Request(`http://app${path}`, init);
const jsonReq = (path: string, method: string, body: unknown, headers: Record<string, string> = {}): Request =>
  req(path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } });

describe("A1 only the ingress gateway gets in", () => {
  test("any other peer is refused, on every path", async () => {
    const { handler } = setup();
    for (const peer of ["10.0.0.5", "127.0.0.1", "172.30.32.3", null]) {
      expect((await handler(req("/"), peer)).status).toBe(403);
      expect((await handler(req("/api/config"), peer)).status).toBe(403);
      expect((await handler(jsonReq("/api/config", "PUT", {}), peer)).status).toBe(403);
    }
  });

  test("the ingress gateway is served", async () => {
    const { handler } = setup();
    const r = await handler(req("/"), INGRESS_PEER);
    expect(r.status).toBe(200);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("cross-site and non-JSON writes are refused", async () => {
    const { handler } = setup();
    expect((await handler(jsonReq("/api/config", "PUT", {}, { "Sec-Fetch-Site": "cross-site" }), INGRESS_PEER)).status).toBe(403);
    expect((await handler(req("/api/config", { method: "PUT", body: "{}", headers: { "Content-Type": "text/plain" } }), INGRESS_PEER)).status).toBe(415);
  });

  test("paths outside the whitelist never touch the disk", async () => {
    const { handler } = setup();
    for (const p of ["/../package.json", "/%2e%2e/secret", "/app.js/../../x", "/state.json", "/config.json"]) {
      const r = await handler(req(p), INGRESS_PEER);
      expect([404, 403]).toContain(r.status);
    }
  });
});

describe("C3 settings round trip", () => {
  test("a saved config is normalised, persisted and read back identical", async () => {
    const { handler, store, saved } = setup();
    const r = await handler(jsonReq("/api/config", "PUT", { holidays: [xmas()] }), INGRESS_PEER);
    expect(r.status).toBe(200);
    expect(saved()).toBe(1);
    const read = (await (await handler(req("/api/config"), INGRESS_PEER)).json()) as { config: unknown };
    expect(read.config).toEqual(JSON.parse(JSON.stringify(store.config)));
    expect(new Store(join((store as unknown as { cfgPath: string }).cfgPath, "..")).config).toEqual(store.config);
  });

  test("unsafe values are dropped, not stored (template braces)", async () => {
    const { handler, store } = setup();
    await handler(jsonReq("/api/config", "PUT", { holidays: [xmas({ name: "Evil {{ states('x') }}" })] }), INGRESS_PEER);
    expect(JSON.stringify(store.config)).not.toContain("{{");
  });

  test("an oversized body is refused", async () => {
    const { handler } = setup();
    const big = { holidays: [], pad: "x".repeat(300_000) };
    expect((await handler(jsonReq("/api/config", "PUT", big), INGRESS_PEER)).status).toBe(400);
  });
});

describe("C4 pickers list real entities", () => {
  test("only the allowed domains are listed, sorted, with friendly names", async () => {
    const { handler } = setup();
    const r = (await (await handler(req("/api/entities"), INGRESS_PEER)).json()) as { entities: Array<{ entity_id: string; name: string }> };
    expect(r.entities.map((e) => e.entity_id)).toEqual(["light.tree", "media_player.kitchen", "switch.porch"]);
    expect(r.entities[0]?.name).toBe("Tree");
  });
});

describe("run", () => {
  test("the panel can run a holiday, and unknown holidays are refused", async () => {
    const { handler, store, hass } = setup();
    store.saveConfig({ holidays: [xmas()] });
    expect((await handler(jsonReq("/api/run", "POST", { holiday: "nope", action: "activate" }), INGRESS_PEER)).status).toBe(404);
    expect((await handler(jsonReq("/api/run", "POST", { holiday: "christmas", action: "explode" }), INGRESS_PEER)).status).toBe(400);
    const ok = await handler(jsonReq("/api/run", "POST", { holiday: "christmas", action: "activate" }), INGRESS_PEER);
    expect(ok.status).toBe(200);
    expect(hass.states["light.tree"]?.attributes.brightness).not.toBe(200);
  });
});
