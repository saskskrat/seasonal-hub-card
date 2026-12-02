import type { Access } from "./access";
import type { Engine } from "./engine";
import type { Store } from "./store";

const COMMANDS = new Set(["activate", "revert", "music"]);

export interface CommandDeps {
  store: Store;
  engine: Engine;
  access: Access;
  /** Republishes the sensors so cards see the new state and the answer. */
  publish: () => Promise<void>;
  log: (m: string) => void;
}

/**
 * Commands from the cards. A card never says which entities to touch, only which holiday and
 * which of three actions. Everything else comes from the configuration the admin saved here.
 * A command that came through the script (`via: script`) is checked against the access mode;
 * one fired directly came from an HA admin, because HA allows nobody else to fire events.
 */
export async function handleCommand(d: CommandDeps, data: Record<string, unknown>): Promise<void> {
  const id = typeof data.holiday === "string" ? data.holiday : "";
  const action = typeof data.action === "string" ? data.action : "";
  const req = typeof data.req === "string" ? data.req.slice(0, 40) : "";
  const viaScript = data.via === "script";
  const reply = async (ok: boolean, message: string, wrong = false): Promise<void> => {
    if (!viaScript) return;
    d.access.note({ req, ok, message, ...(wrong ? { wrong } : {}) });
    await d.publish().catch(() => undefined);
  };
  if (viaScript) {
    const verdict = d.access.check(data);
    if (!verdict.ok) return reply(false, verdict.message, verdict.wrong === true);
  }
  const h = d.store.effective().holidays.find((x) => x.id === id);
  if (!h || !h.enabled || !COMMANDS.has(action)) return reply(false, "That holiday is not available.");
  let ran: { ok: boolean; summary: string } | null = null;
  try {
    if (action === "activate") ran = await d.engine.activate(id, { music: h.music_on_activate, manual: true });
    else if (action === "revert") ran = await d.engine.revert(id);
    else ran = await d.engine.music(id);
  } catch (e) {
    d.log(`command ${action} ${id} failed: ${String(e)}`);
  }
  if (viaScript) return reply(ran?.ok === true, ran ? ran.summary : "It did not work. Ask an admin to check the app.");
  await d.publish().catch(() => undefined);
}
