import { join } from "node:path";
import { Engine } from "./engine";
import { HaClient } from "./ha";
import { publish } from "./publish";
import { tick, wallClock } from "./scheduler";
import { makeHandler } from "./server";
import { Store } from "./store";

const token = process.env.SUPERVISOR_TOKEN ?? "";
const dataDir = process.env.DATA_DIR ?? "/data";
const port = Number(process.env.INGRESS_PORT ?? "8099");
const webDir = process.env.WEB_DIR ?? join(import.meta.dir, "web");
const wsUrl = process.env.HA_WS_URL ?? "ws://supervisor/core/websocket";
const restUrl = process.env.HA_REST_URL ?? "http://supervisor/core/api";
const extraPeers = (process.env.EXTRA_PEERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const log = (m: string): void => console.log(`[seasonal-hub] ${m}`);

if (!token) {
  log("SUPERVISOR_TOKEN is missing; this app must run as a Home Assistant app");
  process.exit(1);
}

const store = new Store(dataDir);
const COMMANDS = new Set(["activate", "revert", "music"]);

const ha: HaClient = new HaClient({
  wsUrl,
  restUrl,
  token,
  log,
  onReady: () => {
    log("connected to Home Assistant");
    void sync();
  },
  onEvent: (type, data) => {
    if (type === "homeassistant_started") void sync();
    if (type === "seasonal_hub_command") void command(data);
  },
});
const engine = new Engine(ha, store);
const now = (): Date => wallClock(ha.timeZone);

let syncing: Promise<void> | null = null;

/** Bring the house in line with the calendar, then tell Home Assistant what the cards should show. */
function sync(): Promise<void> {
  if (!ha.connected) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const r = await tick(store, engine, now());
      if (r.activated.length) log(`activated: ${r.activated.join(", ")}`);
      if (r.reverted.length) log(`reverted: ${r.reverted.join(", ")}`);
      await publish(ha, store, now());
    } catch (e) {
      log(`sync failed: ${String(e)}`);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/**
 * Commands from the cards. A card never says which entities to touch, only which holiday and
 * which of three actions. Everything else comes from the configuration the admin saved here.
 */
async function command(data: Record<string, unknown>): Promise<void> {
  const id = typeof data.holiday === "string" ? data.holiday : "";
  const action = typeof data.action === "string" ? data.action : "";
  const h = store.effective().holidays.find((x) => x.id === id);
  if (!h || !h.enabled || !COMMANDS.has(action)) return;
  try {
    if (action === "activate") await engine.activate(id, { music: h.music_on_activate, manual: true });
    else if (action === "revert") await engine.revert(id);
    else await engine.music(id);
  } catch (e) {
    log(`command ${action} ${id} failed: ${String(e)}`);
  }
  await publish(ha, store, now()).catch(() => undefined);
}

const handler = makeHandler({
  store,
  engine,
  hass: ha,
  webDir,
  dataDir,
  now,
  extraPeers,
  onConfigSaved: sync,
  onRan: () => publish(ha, store, now()),
});

Bun.serve({
  port,
  hostname: "0.0.0.0",
  fetch: (req, server) => handler(req, server.requestIP(req)?.address ?? null),
});
log(`admin panel listening on ${port}`);

ha.start();
setInterval(() => void sync(), 60_000);
