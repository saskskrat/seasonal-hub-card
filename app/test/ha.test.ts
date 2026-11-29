import { afterEach, describe, expect, test } from "bun:test";
import { HaClient } from "../src/ha";
import { binaryId, HUB_SENSOR, publish } from "../src/publish";
import { Store } from "../src/store";
import { tmpDir, xmas } from "./helpers";

/** A small real WebSocket server that speaks enough of the Home Assistant protocol. */
function fakeCore() {
  const seen: Array<Record<string, unknown>> = [];
  const sockets = new Set<{ send(s: string): unknown; close(): unknown }>();
  let authed = 0;
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (srv.upgrade(req)) return undefined;
      return new Response("no", { status: 400 });
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        ws.send(JSON.stringify({ type: "auth_required" }));
      },
      close(ws) {
        sockets.delete(ws);
      },
      message(ws, raw) {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        seen.push(m);
        const ok = (result: unknown): void => void ws.send(JSON.stringify({ id: m.id, type: "result", success: true, result }));
        if (m.type === "auth") {
          if (m.access_token === "good") {
            authed++;
            ws.send(JSON.stringify({ type: "auth_ok" }));
          } else ws.send(JSON.stringify({ type: "auth_invalid" }));
        } else if (m.type === "get_states") ok([{ entity_id: "light.tree", state: "on", attributes: { brightness: 100 } }]);
        else if (m.type === "get_config") ok({ time_zone: "America/Chicago" });
        else if (m.type === "call_service" && m.service === "boom") ws.send(JSON.stringify({ id: m.id, type: "result", success: false, error: { message: "nope" } }));
        else ok({});
      },
    },
  });
  return {
    url: `ws://localhost:${server.port}`,
    seen,
    sockets,
    authed: () => authed,
    emit: (event_type: string, data: unknown) => {
      for (const s of sockets) s.send(JSON.stringify({ type: "event", event: { event_type, data } }));
    },
    dropAll: () => {
      for (const s of [...sockets]) s.close();
    },
    stop: () => server.stop(true),
  };
}

const clients: HaClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.stop();
});

async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function client(url: string, extra: Partial<ConstructorParameters<typeof HaClient>[0]> = {}): HaClient {
  const c = new HaClient({ wsUrl: url, restUrl: "http://core/api", token: "good", ...extra });
  clients.push(c);
  return c;
}

describe("HA connection", () => {
  test("authenticates, loads states and config, and subscribes to the events the app needs", async () => {
    const core = fakeCore();
    const c = client(core.url);
    c.start();
    await until(() => c.connected);
    expect(c.states["light.tree"]?.state).toBe("on");
    expect(c.timeZone).toBe("America/Chicago");
    const subs = core.seen.filter((m) => m.type === "subscribe_events").map((m) => m.event_type);
    expect(subs).toEqual(["state_changed", "seasonal_hub_command", "homeassistant_started"]);
    core.stop();
  });

  test("state changes update the cache, and command events reach the handler", async () => {
    const core = fakeCore();
    const events: Array<[string, unknown]> = [];
    const c = client(core.url, { onEvent: (t, d) => events.push([t, d]) });
    c.start();
    await until(() => c.connected);
    core.emit("state_changed", { entity_id: "light.tree", new_state: { state: "off", attributes: {} } });
    await until(() => c.states["light.tree"]?.state === "off");
    core.emit("seasonal_hub_command", { holiday: "christmas", action: "activate" });
    await until(() => events.some(([t]) => t === "seasonal_hub_command"));
    core.stop();
  });

  test("service calls go out as call_service and errors come back as errors", async () => {
    const core = fakeCore();
    const c = client(core.url);
    c.start();
    await until(() => c.connected);
    await c.callService("light", "turn_on", { brightness: 5 }, { entity_id: "light.tree" });
    expect(core.seen.some((m) => m.type === "call_service" && m.service === "turn_on")).toBe(true);
    await expect(c.callService("light", "boom")).rejects.toThrow("nope");
    core.stop();
  });

  test("it reconnects after the connection drops and loads fresh state", async () => {
    const core = fakeCore();
    let ready = 0;
    const c = client(core.url, { onReady: () => ready++ });
    c.start();
    await until(() => c.connected);
    core.dropAll();
    await until(() => ready === 2, 6000);
    expect(core.authed()).toBe(2);
    core.stop();
  });

  test("a bad token stops retrying", async () => {
    const core = fakeCore();
    const c = new HaClient({ wsUrl: core.url, restUrl: "x", token: "bad" });
    clients.push(c);
    c.start();
    await new Promise((r) => setTimeout(r, 300));
    expect(c.connected).toBe(false);
    expect(core.seen.filter((m) => m.type === "auth").length).toBe(1);
    core.stop();
  });
});

describe("C8 published state", () => {
  test("one sensor with every holiday, one in-season binary per holiday", async () => {
    const store = new Store(tmpDir());
    store.saveConfig({ holidays: [xmas(), xmas({ id: "easter", name: "Easter", emoji: "E", window: { type: "fixed", start: "04-01", end: "04-10" } })] });
    const set: Array<[string, string, Record<string, unknown>]> = [];
    await publish({ setState: async (e, s, a) => void set.push([e, s, a]) }, store, new Date("2026-12-10T12:00:00"));
    const hub = set.find(([e]) => e === HUB_SENSOR);
    expect(hub?.[1]).toBe("1");
    expect((hub?.[2].holidays as Array<{ id: string; in_season: boolean }>).map((h) => [h.id, h.in_season])).toEqual([
      ["christmas", true],
      ["easter", false],
    ]);
    expect(set.find(([e]) => e === binaryId("christmas"))?.[1]).toBe("on");
    expect(set.find(([e]) => e === binaryId("easter"))?.[1]).toBe("off");
  });

  test("it publishes no device ids, so a dashboard viewer learns nothing about the house", async () => {
    const store = new Store(tmpDir());
    store.saveConfig({ holidays: [xmas()] });
    const set: string[] = [];
    await publish({ setState: async (_e, _s, a) => void set.push(JSON.stringify(a)) }, store, new Date("2026-12-10T12:00:00"));
    expect(set.join("")).not.toContain("light.tree");
  });

  test("setState posts to the REST proxy with the bearer token", async () => {
    let seen = null as { url: string; auth: string | null; body: string } | null;
    const c = new HaClient({
      wsUrl: "ws://x",
      restUrl: "http://core/api",
      token: "good",
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url: String(url), auth: new Headers(init.headers).get("authorization"), body: String(init.body) };
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    });
    await c.setState("sensor.seasonal_hub", "1", { a: 1 });
    expect(seen as unknown).toEqual({ url: "http://core/api/states/sensor.seasonal_hub", auth: "Bearer good", body: JSON.stringify({ state: "1", attributes: { a: 1 } }) });
  });
});
