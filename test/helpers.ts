import type { Hass, HassState } from "../src/types";

export interface Call {
  domain: string;
  service: string;
  data?: Record<string, unknown>;
  target?: Record<string, unknown>;
}

export interface MockHass extends Hass {
  calls: Call[];
  ws: Array<Record<string, unknown>>;
  /** What Home Assistant really holds. `states` (what the card sees) catches up after the state delay. */
  world: Record<string, HassState>;
  /** Wait until every pending state update has reached `states`. */
  settle(): Promise<void>;
  /** Home Assistant restart: dynamic scenes (scene.create) are gone, lights keep their state. */
  restart(): void;
}

const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * A mock `hass` that behaves like Home Assistant in the one way that matters for races:
 * a service call RETURNS before the resulting state shows up in `hass.states`.
 *
 *  - Async mode (default, `stateDelayMs` > 0): each call yields to the event loop, applies
 *    its effect to `world` immediately, and publishes the new state to `states` only after
 *    `stateDelayMs`. Two calls fired back to back both see the OLD `states`.
 *  - Synchronous mode (`stateDelayMs: 0`): `states` is updated before the call returns.
 *    Only for tests that are not about timing.
 *
 * Scenes made with scene.create remember the entities they snapshotted, and scene.turn_on
 * puts them back, so tests can check what the lights really ended up as. A target that does
 * not exist is skipped without an error, as the HA docs describe.
 */
export function makeHass(opts: {
  states?: Record<string, Partial<HassState>>;
  /** "domain.service" or an entity id: calls matching these reject */
  failOn?: string[];
  wsResponse?: (msg: Record<string, unknown>) => unknown;
  /** Reject exactly the calls this returns true for (finer than failOn). */
  failWhen?: (c: Call) => boolean;
  /** Delay before a state change reaches `states`. 0 means synchronous. Default 5. */
  stateDelayMs?: number;
} = {}): MockHass {
  const delay = opts.stateDelayMs ?? 5;
  const states: Record<string, HassState> = {};
  const world: Record<string, HassState> = {};
  for (const [k, v] of Object.entries(opts.states ?? {})) {
    states[k] = { state: v.state ?? "off", attributes: v.attributes ?? {} };
    world[k] = structuredClone(states[k] as HassState);
  }
  const saved = new Map<string, Record<string, HassState>>();
  const calls: Call[] = [];
  const ws: Array<Record<string, unknown>> = [];
  const fail = new Set(opts.failOn ?? []);
  const pending = new Set<ReturnType<typeof setTimeout>>();
  let inFlight = 0;

  const publish = (entity: string): void => {
    const v = world[entity];
    if (v) states[entity] = structuredClone(v);
    else delete states[entity];
  };
  const write = (entity: string, v: HassState | undefined): void => {
    if (v) world[entity] = v;
    else delete world[entity];
    if (delay <= 0) {
      publish(entity);
      return;
    }
    const t = setTimeout(() => {
      pending.delete(t);
      publish(entity);
    }, delay);
    pending.add(t);
  };

  const targets = (target?: Record<string, unknown>): string[] => {
    const id = target?.entity_id;
    return Array.isArray(id) ? (id as string[]) : typeof id === "string" ? [id] : [];
  };

  const apply = (domain: string, service: string, data: Record<string, unknown> | undefined, target?: Record<string, unknown>): void => {
    if (domain === "scene" && service === "create" && typeof data?.scene_id === "string") {
      const ents = (data.snapshot_entities as string[] | undefined) ?? [];
      const snap: Record<string, HassState> = {};
      for (const e of ents) if (world[e]) snap[e] = structuredClone(world[e] as HassState);
      if (Object.keys(snap).length === 0) return; // HA refuses an empty scene without an error
      const id = `scene.${data.scene_id}`;
      saved.set(id, snap);
      write(id, { state: "unknown", attributes: { snapshot_entities: ents } });
      return;
    }
    for (const e of targets(target)) {
      if (domain === "scene" && service === "delete") {
        if (saved.has(e)) {
          saved.delete(e);
          write(e, undefined);
        }
      } else if (domain === "scene" && service === "turn_on") {
        const snap = saved.get(e);
        if (snap) for (const [ent, st] of Object.entries(snap)) write(ent, structuredClone(st));
        const sc = world[e];
        if (sc) write(e, { state: "2026-01-01T00:00:00+00:00", attributes: sc.attributes });
      } else if ((domain === "light" || domain === "switch" || domain === "input_boolean") && (service === "turn_on" || service === "turn_off")) {
        const prev = world[e];
        const attrs: Record<string, unknown> = service === "turn_on" ? { ...(prev?.attributes ?? {}) } : {};
        if (service === "turn_on" && data) {
          if (data.rgb_color) attrs.rgb_color = data.rgb_color;
          if (typeof data.brightness_pct === "number") attrs.brightness = Math.round((data.brightness_pct / 100) * 255);
          if (data.effect) attrs.effect = data.effect;
        }
        write(e, { state: service === "turn_on" ? "on" : "off", attributes: attrs });
      }
    }
  };

  return {
    states,
    world,
    calls,
    ws,
    async callService(domain, service, data, target) {
      const entity = JSON.stringify(target ?? {});
      calls.push({ domain, service, ...(data ? { data } : {}), ...(target ? { target } : {}) });
      if (delay > 0) {
        inFlight++;
        await tick(0); // the call is on the wire: other callers get to run before it lands
        inFlight--;
      }
      if (opts.failWhen?.({ domain, service, ...(data ? { data } : {}), ...(target ? { target } : {}) })) throw new Error(`mock failure for ${domain}.${service}`);
      if (fail.has(`${domain}.${service}`) || [...fail].some((f) => f.includes(".") && entity.includes(`"${f}"`))) {
        throw new Error(`mock failure for ${domain}.${service}`);
      }
      apply(domain, service, data, target);
      return undefined;
    },
    async callWS<T>(msg: Record<string, unknown>): Promise<T> {
      ws.push(msg);
      if (!opts.wsResponse) throw new Error("no ws mock");
      return opts.wsResponse(msg) as T;
    },
    async settle() {
      while (pending.size > 0 || inFlight > 0) await tick(delay > 0 ? delay + 1 : 1);
    },
    restart() {
      for (const t of pending) clearTimeout(t);
      pending.clear();
      for (const id of saved.keys()) delete world[id];
      saved.clear();
      for (const e of Object.keys(states)) publish(e);
      for (const e of Object.keys(world)) publish(e);
    },
  };
}
