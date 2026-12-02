import type { Hass, HassState } from "../../src/types";

/**
 * Connection to Home Assistant Core through the Supervisor proxy.
 * Docs (read 2026-11-29): an app with `homeassistant_api: true` reaches Core at
 *   REST       http://supervisor/core/api
 *   WebSocket  ws://supervisor/core/websocket   (password = SUPERVISOR_TOKEN)
 * https://developers.home-assistant.io/docs/apps/communication
 */

export interface HaOptions {
  wsUrl: string;
  restUrl: string;
  token: string;
  WebSocketImpl?: typeof WebSocket;
  fetchImpl?: typeof fetch;
  /** Called for every event of a subscribed type. */
  onEvent?: (type: string, data: Record<string, unknown>) => void;
  /** Called after every (re)connect once states are loaded. */
  onReady?: () => void;
  log?: (m: string) => void;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export const SUBSCRIBED_EVENTS = ["state_changed", "seasonal_hub_command", "homeassistant_started"] as const;

export class HaClient implements Hass {
  states: Record<string, HassState> = {};
  config: Record<string, unknown> = {};
  private ws: WebSocket | null = null;
  private seq = 1;
  private pending = new Map<number, Pending>();
  private closed = false;
  private ready = false;
  private retryMs = 1000;
  private readonly WS: typeof WebSocket;
  private readonly doFetch: typeof fetch;

  constructor(private readonly o: HaOptions) {
    this.WS = o.WebSocketImpl ?? WebSocket;
    this.doFetch = o.fetchImpl ?? fetch;
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === 1 && this.ready;
  }

  start(): void {
    this.closed = false;
    this.connect();
  }

  stop(): void {
    this.closed = true;
    this.ready = false;
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
    this.failAll(new Error("connection closed"));
  }

  private log(m: string): void {
    this.o.log?.(m);
  }

  private failAll(e: Error): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }

  private connect(): void {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new this.WS(this.o.wsUrl);
    } catch (e) {
      this.log(`connect failed: ${String(e)}`);
      this.retry();
      return;
    }
    this.ws = ws;
    ws.onmessage = (ev: MessageEvent) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      void this.onMessage(ws, msg);
    };
    ws.onclose = () => {
      if (this.ws === ws) {
        this.ready = false;
        this.failAll(new Error("connection lost"));
        this.retry();
      }
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private retry(): void {
    if (this.closed) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
    const t = setTimeout(() => this.connect(), wait) as unknown as { unref?: () => void };
    t.unref?.();
  }

  private async onMessage(ws: WebSocket, msg: Record<string, unknown>): Promise<void> {
    switch (msg.type) {
      case "auth_required":
        ws.send(JSON.stringify({ type: "auth", access_token: this.o.token }));
        return;
      case "auth_invalid":
        this.log("authentication with Home Assistant failed");
        this.closed = true;
        return;
      case "auth_ok":
        this.retryMs = 1000;
        try {
          await this.bootstrap();
        } catch (e) {
          this.log(`bootstrap failed: ${String(e)}`);
          try {
            ws.close();
          } catch {
            /* ignore */
          }
        }
        return;
      case "result": {
        const p = this.pending.get(Number(msg.id));
        if (!p) return;
        this.pending.delete(Number(msg.id));
        if (msg.success === true) p.resolve(msg.result);
        else {
          const err = msg.error as { message?: unknown } | undefined;
          p.reject(new Error(typeof err?.message === "string" ? err.message : "request failed"));
        }
        return;
      }
      case "event": {
        const ev = msg.event as { event_type?: string; data?: Record<string, unknown> } | undefined;
        if (!ev || typeof ev.event_type !== "string") return;
        const data = ev.data ?? {};
        if (ev.event_type === "state_changed") this.applyChange(data);
        this.o.onEvent?.(ev.event_type, data);
        return;
      }
      default:
        return;
    }
  }

  private applyChange(data: Record<string, unknown>): void {
    const id = data.entity_id;
    if (typeof id !== "string") return;
    const ns = data.new_state as { state?: unknown; attributes?: unknown } | null | undefined;
    if (!ns) delete this.states[id];
    else if (typeof ns.state === "string") {
      this.states[id] = { state: ns.state, attributes: (ns.attributes as Record<string, unknown>) ?? {} };
    }
  }

  private async bootstrap(): Promise<void> {
    for (const t of SUBSCRIBED_EVENTS) await this.callWS({ type: "subscribe_events", event_type: t });
    const all = (await this.callWS<Array<{ entity_id: string; state: string; attributes: Record<string, unknown> }>>({ type: "get_states" })) ?? [];
    const next: Record<string, HassState> = {};
    for (const s of all) next[s.entity_id] = { state: s.state, attributes: s.attributes ?? {} };
    this.states = next;
    try {
      this.config = (await this.callWS<Record<string, unknown>>({ type: "get_config" })) ?? {};
    } catch {
      this.config = {};
    }
    this.ready = true;
    this.o.onReady?.();
  }

  callWS<T = unknown>(msg: Record<string, unknown>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return reject(new Error("not connected to Home Assistant"));
      const id = this.seq++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Home Assistant did not answer in time"));
      }, 30_000) as unknown as { unref?: () => void };
      timer.unref?.();
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer as unknown as number);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer as unknown as number);
          reject(e);
        },
      });
      ws.send(JSON.stringify({ ...msg, id }));
    });
  }

  callService(domain: string, service: string, data: Record<string, unknown> = {}, target?: Record<string, unknown>): Promise<unknown> {
    const m: Record<string, unknown> = { type: "call_service", domain, service, service_data: data };
    if (target) m.target = target;
    return this.callWS(m);
  }

  /** Sets the state of an entity that no integration owns (it lives until Home Assistant restarts). */
  async setState(entityId: string, state: string, attributes: Record<string, unknown>): Promise<void> {
    const res = await this.doFetch(`${this.o.restUrl}/states/${entityId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.o.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ state, attributes }),
    });
    if (!res.ok) throw new Error(`state update for ${entityId} failed (${res.status})`);
  }

  /** Creates or replaces a script (the same call the HA script editor makes). */
  async putScript(id: string, config: Record<string, unknown>): Promise<void> {
    const res = await this.doFetch(`${this.o.restUrl}/config/script/config/${id}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.o.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    if (!res.ok) throw new Error(`could not save script ${id} (${res.status})`);
  }

  /** Removes a script. A script that is already gone is fine. */
  async removeScript(id: string): Promise<void> {
    const res = await this.doFetch(`${this.o.restUrl}/config/script/config/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${this.o.token}` } });
    if (!res.ok && res.status !== 404) throw new Error(`could not remove script ${id} (${res.status})`);
  }

  get timeZone(): string {
    const tz = this.config.time_zone;
    return typeof tz === "string" && tz ? tz : "UTC";
  }
}
