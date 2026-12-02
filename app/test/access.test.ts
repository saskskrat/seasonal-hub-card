import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deriveKey, proofFor, RUN_SCRIPT } from "../../src/access";
import { Access, LOCKOUT_MS, MAX_MISSES, runScriptConfig } from "../src/access";
import { handleCommand } from "../src/commands";
import { Engine } from "../src/engine";
import { publish } from "../src/publish";
import { INGRESS_PEER, makeHandler } from "../src/server";
import { Store } from "../src/store";
import { FakeHass, tmpDir, xmas } from "./helpers";

/** An Access whose clock the test moves. */
function clocked(dir = tmpDir()): { a: Access; tick: (ms: number) => void; dir: string } {
  let t = 1_000_000;
  return { a: new Access(dir, () => t), tick: (ms) => void (t += ms), dir };
}

/** What a card does: derive the key from the typed password and the published salt, prove the request. */
function ask(a: Access, password: string, holiday = "christmas", action = "activate"): Record<string, unknown> {
  const v = a.publicView();
  const key = deriveKey(password, v.salt ?? "");
  return { holiday, action, nonce: v.nonce, proof: proofFor(key, v.nonce ?? "", holiday, action), req: "r1", via: "script" };
}

describe("X1 the access mode and the password", () => {
  test("a new install is admins only and publishes nothing a card could use", () => {
    const { a } = clocked();
    expect(a.mode).toBe("admin");
    expect(a.publicView()).toEqual({ mode: "admin" });
    expect(a.check({ via: "script" })).toEqual({ ok: false, message: "Only admins can run holidays." });
  });

  test("anyone mode lets a scripted command through with no proof", () => {
    const { a } = clocked();
    a.save({ mode: "anyone" });
    expect(a.check({ via: "script", holiday: "christmas", action: "activate" }).ok).toBe(true);
  });

  test("password mode needs a password, and the right one gets in", () => {
    const { a } = clocked();
    expect(() => a.save({ mode: "password" })).toThrow("set a password first");
    a.save({ mode: "password", password: "tinsel" });
    expect(a.check(ask(a, "tinsel")).ok).toBe(true);
  });

  test("a wrong password is refused, and a proof cannot be reused or moved to another request", () => {
    const { a } = clocked();
    a.save({ mode: "password", password: "tinsel" });
    const bad = a.check(ask(a, "tinsal"));
    expect(bad).toEqual({ ok: false, message: "Wrong password.", wrong: true });
    const good = ask(a, "tinsel");
    expect(a.check(good).ok).toBe(true);
    expect(a.check(good).ok).toBe(false);
    const other = ask(a, "tinsel", "christmas", "activate");
    expect(a.check({ ...other, action: "revert" }).ok).toBe(false);
  });

  test("five wrong tries pause it for a minute, then it works again", () => {
    const { a, tick } = clocked();
    a.save({ mode: "password", password: "tinsel" });
    for (let i = 0; i < MAX_MISSES; i++) a.check(ask(a, "nope"));
    expect(a.check(ask(a, "tinsel")).message).toContain("Too many");
    tick(LOCKOUT_MS + 1);
    expect(a.check(ask(a, "tinsel")).ok).toBe(true);
  });

  test("an old or unknown one-time number says try again and is not counted as a miss", () => {
    const { a } = clocked();
    a.save({ mode: "password", password: "tinsel" });
    for (let i = 0; i < MAX_MISSES + 2; i++) expect(a.check({ via: "script", holiday: "christmas", action: "activate", nonce: "stale", proof: "x" }).message).toContain("Try again");
    expect(a.check(ask(a, "tinsel")).ok).toBe(true);
  });

  test("the one-time number is steady until used, then a new one is published", () => {
    const { a } = clocked();
    a.save({ mode: "password", password: "tinsel" });
    const n1 = a.publicView().nonce;
    expect(a.publicView().nonce).toBe(n1);
    a.check(ask(a, "tinsel"));
    expect(a.publicView().nonce).not.toBe(n1);
  });

  test("setting a new password replaces the old; removing it drops password mode to admins only on restart", () => {
    const { a, dir } = clocked();
    a.save({ mode: "password", password: "one" });
    a.save({ mode: "password", password: "two" });
    expect(a.check(ask(a, "one")).ok).toBe(false);
    expect(a.check(ask(a, "two")).ok).toBe(true);
    a.save({ mode: "anyone", remove_password: true });
    expect(a.hasPassword).toBe(false);
    expect(() => a.save({ mode: "password" })).toThrow();
    expect(new Access(dir).mode).toBe("anyone");
  });

  test("it survives a restart and the saved file never holds the password", () => {
    const { a, dir } = clocked();
    a.save({ mode: "password", password: "tinsel" });
    const text = readFileSync(join(dir, "access.json"), "utf8");
    expect(text).not.toContain("tinsel");
    const again = new Access(dir);
    expect(again.mode).toBe("password");
    const v = again.publicView();
    expect(again.check({ holiday: "christmas", action: "activate", nonce: v.nonce, proof: proofFor(deriveKey("tinsel", v.salt ?? ""), v.nonce ?? "", "christmas", "activate") }).ok).toBe(true);
  });

  test("a damaged file, or password mode with no key, falls back to admins only", () => {
    const { dir } = clocked();
    require("node:fs").writeFileSync(join(dir, "access.json"), "{not json");
    expect(new Access(dir).mode).toBe("admin");
    require("node:fs").writeFileSync(join(dir, "access.json"), JSON.stringify({ mode: "password", salt: "s", key: "" }));
    expect(new Access(dir).mode).toBe("admin");
  });

  test("bad input is refused", () => {
    const { a } = clocked();
    expect(() => a.save({ mode: "everyone" })).toThrow("mode must be");
    expect(() => a.save({ mode: "password", password: "x".repeat(65) })).toThrow("at most 64");
    expect(() => a.save({ mode: "password", password: 123 })).toThrow();
  });
});

describe("X2 commands from the cards", () => {
  function rig() {
    const store = new Store(tmpDir());
    store.saveConfig({ holidays: [xmas()] });
    const hass = new FakeHass();
    hass.set("light.tree", "off", { friendly_name: "Tree" });
    const c = clocked();
    let published = 0;
    const d = { store, engine: new Engine(hass, store), access: c.a, publish: async () => void published++, log: () => undefined };
    return { d, c, hass, published: () => published };
  }

  test("a command fired directly (an HA admin) always runs, whatever the mode", async () => {
    const { d, hass } = rig();
    await handleCommand(d, { holiday: "christmas", action: "activate" });
    expect(hass.calls.some((x) => x.service === "turn_on")).toBe(true);
    expect(d.access.results).toEqual([]);
  });

  test("through the script, admins-only mode refuses and says so", async () => {
    const { d } = rig();
    await handleCommand(d, { holiday: "christmas", action: "activate", via: "script", req: "a1" });
    expect(d.access.results).toEqual([{ req: "a1", ok: false, message: "Only admins can run holidays." }]);
  });

  test("through the script, anyone mode runs it and the answer carries the request id", async () => {
    const { d, c, hass } = rig();
    c.a.save({ mode: "anyone" });
    await handleCommand(d, { holiday: "christmas", action: "activate", via: "script", req: "a2" });
    expect(d.access.results[0]?.req).toBe("a2");
    expect(d.access.results[0]?.ok).toBe(true);
    expect(hass.calls.some((x) => x.service === "turn_on")).toBe(true);
  });

  test("through the script, a wrong password is answered and nothing runs", async () => {
    const { d, c, hass } = rig();
    c.a.save({ mode: "password", password: "tinsel" });
    await handleCommand(d, { ...ask(c.a, "wrong"), req: "a3" });
    expect(d.access.results[0]).toEqual({ req: "a3", ok: false, message: "Wrong password.", wrong: true });
    expect(hass.calls).toEqual([]);
  });

  test("through the script, the right password runs the holiday and is answered ok", async () => {
    const { d, c } = rig();
    c.a.save({ mode: "password", password: "tinsel" });
    await handleCommand(d, { ...ask(c.a, "tinsel"), req: "a4" });
    expect(d.access.results[0]).toMatchObject({ req: "a4", ok: true });
  });

  test("an unknown holiday or action is answered, not run", async () => {
    const { d, c } = rig();
    c.a.save({ mode: "anyone" });
    await handleCommand(d, { holiday: "nope", action: "activate", via: "script", req: "a5" });
    await handleCommand(d, { holiday: "christmas", action: "explode", via: "script", req: "a6" });
    expect(d.access.results.map((r) => r.ok)).toEqual([false, false]);
  });

  test("only the last few answers are kept", async () => {
    const { d, c } = rig();
    c.a.save({ mode: "anyone" });
    for (let i = 0; i < 20; i++) await handleCommand(d, { holiday: "christmas", action: "revert", via: "script", req: `q${i}` });
    expect(d.access.results.length).toBe(8);
    expect(d.access.results[7]?.req).toBe("q19");
  });
});

describe("X3 what is published and the API", () => {
  test("the sensor carries the mode, salt, one-time number and answers, never the key or password", async () => {
    const store = new Store(tmpDir());
    store.saveConfig({ holidays: [xmas()] });
    const { a } = clocked();
    a.save({ mode: "password", password: "tinsel" });
    const set: Array<[string, string, Record<string, unknown>]> = [];
    await publish({ setState: async (e, s, at) => void set.push([e, s, at]) }, store, new Date("2026-12-10T12:00:00"), a);
    const attrs = set[0]?.[2] as { access: Record<string, unknown>; results: unknown[] };
    expect(Object.keys(attrs.access).sort()).toEqual(["mode", "nonce", "salt"]);
    expect(JSON.stringify(set)).not.toContain("tinsel");
    expect(JSON.stringify(set)).not.toContain(deriveKey("tinsel", String(attrs.access.salt)));
    expect(attrs.results).toEqual([]);
  });

  test("without an Access it publishes admins only, as older versions did", async () => {
    const store = new Store(tmpDir());
    const set: Array<Record<string, unknown>> = [];
    await publish({ setState: async (_e, _s, at) => void set.push(at) }, store, new Date("2026-12-10T12:00:00"));
    expect(set[0]?.access).toEqual({ mode: "admin" });
  });

  function api() {
    const store = new Store(tmpDir());
    const { a } = clocked();
    let saved = 0;
    const handler = makeHandler({ store, engine: new Engine(new FakeHass(), store), hass: new FakeHass(), webDir: tmpDir(), dataDir: tmpDir(), now: () => new Date("2026-12-10T12:00:00"), onConfigSaved: async () => undefined, access: a, scriptError: () => "boom", onAccessSaved: async () => void saved++ });
    const put = (body: unknown) => handler(new Request("http://app/api/access", { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }), INGRESS_PEER);
    const get = () => handler(new Request("http://app/api/access"), INGRESS_PEER);
    return { a, put, get, saved: () => saved };
  }

  test("GET says the mode and whether a password exists, nothing more", async () => {
    const { get } = api();
    expect(await (await get()).json()).toEqual({ mode: "admin", has_password: false, problem: null });
  });

  test("PUT sets the mode and password, reports a script problem, and never echoes the password", async () => {
    const { put, get, saved } = api();
    const r = await put({ mode: "password", password: "tinsel" });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain("tinsel");
    expect(JSON.parse(text)).toEqual({ mode: "password", has_password: true, problem: "boom" });
    expect(saved()).toBe(1);
    expect(((await (await get()).json()) as { mode: string }).mode).toBe("password");
  });

  test("PUT refuses password mode with no password, and bad modes", async () => {
    const { put } = api();
    expect((await put({ mode: "password" })).status).toBe(400);
    expect((await put({ mode: "all" })).status).toBe(400);
  });

  test("a cross-site write to the access settings is refused like every other write", async () => {
    const { a } = clocked();
    const store = new Store(tmpDir());
    const handler = makeHandler({ store, engine: new Engine(new FakeHass(), store), hass: new FakeHass(), webDir: tmpDir(), dataDir: tmpDir(), now: () => new Date(), onConfigSaved: async () => undefined, access: a });
    const r = await handler(new Request("http://app/api/access", { method: "PUT", body: "{}", headers: { "Content-Type": "text/plain" } }), INGRESS_PEER);
    expect(r.status).toBe(415);
    expect((await handler(new Request("http://app/api/access"), "10.0.0.5")).status).toBe(403);
  });

  test("the script only forwards a request; every decision stays in the app", () => {
    const c = runScriptConfig() as { sequence: Array<{ event: string; event_data: Record<string, string> }>; fields: Record<string, unknown>; mode: string };
    expect(RUN_SCRIPT).toBe("seasonal_hub_run");
    expect(c.sequence).toHaveLength(1);
    expect(c.sequence[0]?.event).toBe("seasonal_hub_command");
    expect(c.sequence[0]?.event_data.via).toBe("script");
    expect(Object.keys(c.sequence[0]?.event_data ?? {}).sort()).toEqual(["action", "holiday", "nonce", "proof", "req", "via"]);
    expect(Object.keys(c.fields).sort()).toEqual(["action", "holiday", "nonce", "proof", "req"]);
  });
});
