import { join } from "node:path";
import { RUN_SCRIPT } from "../../src/access";
import { Access, runScriptConfig } from "./access";
import { handleCommand } from "./commands";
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
const access = new Access(dataDir);

const ha: HaClient = new HaClient({
  wsUrl,
  restUrl,
  token,
  log,
  onReady: () => {
    log("connected to Home Assistant");
    void ensureScript().then(() => sync());
  },
  onEvent: (type, data) => {
    if (type === "homeassistant_started") void sync();
    if (type === "seasonal_hub_command") void handleCommand({ store, engine, access, publish: () => publish(ha, store, now(), access), log }, data);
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
      // The script is how non-admins reach the app. Keep it present when they may, absent when they may not.
      const have = ha.states[`script.${RUN_SCRIPT}`] !== undefined;
      if ((access.mode !== "admin") !== have) await ensureScript();
      await publish(ha, store, now(), access);
    } catch (e) {
      log(`sync failed: ${String(e)}`);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

let scriptError: string | null = null;
let scriptTriedAt = 0;

/** Makes the script non-admins call (or removes it when only admins may). Tried at most every 5 minutes after a failure. */
async function ensureScript(): Promise<void> {
  if (scriptError && Date.now() - scriptTriedAt < 300_000) return;
  scriptTriedAt = Date.now();
  try {
    if (access.mode === "admin") await ha.removeScript(RUN_SCRIPT);
    else await ha.putScript(RUN_SCRIPT, runScriptConfig());
    scriptError = null;
  } catch (e) {
    scriptError = String(e instanceof Error ? e.message : e);
    log(`script ${RUN_SCRIPT}: ${scriptError}`);
  }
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
  onRan: () => publish(ha, store, now(), access),
  access,
  scriptError: () => scriptError,
  onAccessSaved: async () => {
    scriptError = null;
    await ensureScript();
    await publish(ha, store, now(), access);
  },
});

Bun.serve({
  port,
  hostname: "0.0.0.0",
  fetch: (req, server) => handler(req, server.requestIP(req)?.address ?? null),
});
log(`admin panel listening on ${port}`);

ha.start();
setInterval(() => void sync(), 60_000);
