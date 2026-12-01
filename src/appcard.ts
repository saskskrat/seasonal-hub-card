import { clip } from "./text";
import { clear, GestureDetector, h } from "./dom";
import { isSnowy, OverlayEngine } from "./overlay";
import type { Hass } from "./types";

/**
 * Card for the Seasonal Hub app. It holds no devices and calls no device services: it reads
 * what the app publishes in `sensor.seasonal_hub` and sends the app one of three commands
 * (activate, revert, music) as a `seasonal_hub_command` event. What the house does is decided
 * only by the configuration the admin saved in the app.
 */

export const HUB_SENSOR = "sensor.seasonal_hub";
export const COMMAND_EVENT = "seasonal_hub_command";
/** Press-and-hold and double-tap timing in milliseconds. Exported so tests can shorten it. */
export const GESTURE = { holdMs: 500, doubleMs: 300 };
const HOLIDAY_ID = /^[a-z][a-z0-9_]{0,23}$/;

export interface HubHoliday {
  id: string;
  name: string;
  emoji: string;
  enabled: boolean;
  in_season: boolean;
  active: boolean;
  window: string;
  has_music: boolean;
  last: { at: string; action: string; ok: boolean; summary: string } | null;
}

export type Show = "in-season" | "always";

/** What a tap, a hold or a double tap on a holiday can do. */
export type CardActionName = "toggle" | "activate" | "revert" | "music" | "egg" | "navigate" | "none";
export interface CardAction {
  action: CardActionName;
  navigation_path?: string;
}
const ACTION_NAMES: readonly CardActionName[] = ["toggle", "activate", "revert", "music", "egg", "navigate", "none"];

export interface AppCardConfig {
  title: string;
  holiday?: string;
  show: Show;
  weather_entity?: string;
  /** Falling snow in the Christmas season and falling leaves in autumn, as the app publishes them. Default on. */
  ambience: boolean;
  /** Dynamic card: shows whichever holidays are in season right now and hides itself when none are. */
  current: boolean;
  /** Tooltips that say what each gesture does. Default on. */
  tooltips: boolean;
  tap_action?: CardAction;
  hold_action?: CardAction;
  double_tap_action?: CardAction;
}

export type Command = "activate" | "revert" | "music";

/** Reads the published holidays defensively: anything malformed is skipped. */
export function readHolidays(hass: Hass | null): HubHoliday[] {
  const raw = hass?.states[HUB_SENSOR]?.attributes.holidays;
  if (!Array.isArray(raw)) return [];
  const out: HubHoliday[] = [];
  for (const r of raw) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string" || !HOLIDAY_ID.test(o.id) || typeof o.name !== "string") continue;
    const last = o.last as Record<string, unknown> | null;
    out.push({
      id: o.id,
      name: clip(o.name, 60),
      emoji: typeof o.emoji === "string" ? clip(o.emoji, 8) : "🎁",
      enabled: o.enabled === true,
      in_season: o.in_season === true,
      active: o.active === true,
      window: typeof o.window === "string" ? clip(o.window, 40) : "",
      has_music: o.has_music === true,
      last: last && typeof last.summary === "string" ? { at: String(last.at ?? ""), action: String(last.action ?? ""), ok: last.ok === true, summary: clip(last.summary, 120) } : null,
    });
  }
  return out;
}

/** The ambient effect the app says is in season ("snow" or "leaves"), as an overlay id, or null. */
export function readAmbience(hass: Hass | null): string | null {
  const raw = hass?.states[HUB_SENSOR]?.attributes.ambience;
  if (!Array.isArray(raw)) return null;
  if (raw.includes("snow")) return "snow-ambient";
  if (raw.includes("leaves")) return "leaves-ambient";
  return null;
}

function normAction(raw: unknown, key: string): CardAction | undefined {
  if (raw === undefined) return undefined;
  const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
  const name = r?.action;
  if (typeof name !== "string" || !ACTION_NAMES.includes(name as CardActionName)) throw new Error(`${key}.action must be one of ${ACTION_NAMES.join(", ")}`);
  if (name !== "navigate") return { action: name as CardActionName };
  const p = r?.navigation_path;
  if (typeof p !== "string" || !/^\/[A-Za-z0-9_\-./?=&#]{0,199}$/.test(p) || p.startsWith("//")) throw new Error(`${key}.navigation_path must be a path inside Home Assistant, such as /lovelace/0`);
  return { action: "navigate", navigation_path: p };
}

export function normalizeAppConfig(raw: unknown): AppCardConfig {
  if (typeof raw !== "object" || raw === null) throw new Error("Invalid configuration");
  const r = raw as Record<string, unknown>;
  const holiday = typeof r.holiday === "string" && HOLIDAY_ID.test(r.holiday) ? r.holiday : undefined;
  if (r.holiday !== undefined && holiday === undefined) throw new Error("holiday must be an id such as christmas");
  const cfg: AppCardConfig = {
    title: typeof r.title === "string" && r.title.trim() ? clip(r.title.trim(), 60) : "Seasons",
    show: r.show === "always" ? "always" : "in-season",
    ambience: r.ambience !== false,
    current: r.current === true,
    tooltips: r.tooltips !== false,
  };
  // The dynamic card picks its own holidays, so a fixed one beside it would only confuse.
  if (holiday && !cfg.current) cfg.holiday = holiday;
  for (const k of ["tap_action", "hold_action", "double_tap_action"] as const) {
    const a = normAction(r[k], k);
    if (a) cfg[k] = a;
  }
  if (typeof r.weather_entity === "string" && /^weather\.[a-z0-9_]{1,64}$/.test(r.weather_entity)) cfg.weather_entity = r.weather_entity;
  return cfg;
}

const CSS = `
:host{display:block}
.card{display:block;border-radius:var(--ha-card-border-radius,12px);background:var(--ha-card-background,var(--card-background-color,#fff));color:var(--primary-text-color,#212121);padding:12px 16px}
.head{display:flex;align-items:center;gap:12px;min-height:40px;cursor:pointer;list-style:none}
.head::-webkit-details-marker{display:none}
.emoji{font-size:1.8rem;line-height:1}
.t{font-weight:600;display:block}.s{font-size:.85rem;opacity:.8;display:block}
.rows{display:flex;flex-direction:column;gap:6px;margin-top:8px}
.row{display:flex;align-items:center;gap:10px;padding:6px 0;border-top:1px solid var(--divider-color,#ddd)}
.row .name{flex:1;min-width:0}
button.main{all:unset;box-sizing:border-box;flex:1;min-width:0;display:flex;align-items:center;gap:10px;cursor:pointer;position:relative;touch-action:manipulation;user-select:none;-webkit-touch-callout:none;border-radius:8px}
button.main:focus-visible{outline:3px solid var(--primary-color,#03a9f4)}
.tip{display:none;position:absolute;z-index:5;left:0;top:100%;margin-top:4px;padding:8px 10px;border-radius:8px;background:var(--primary-text-color,#212121);color:var(--card-background-color,#fff);font-size:.8rem;max-width:260px;box-shadow:0 4px 14px rgba(0,0,0,.3)}
.tip .tl{display:block}
button.main:hover .tip,button.main:focus-visible .tip{display:block}
.acts{display:flex;gap:6px;flex-wrap:wrap}
button.a{all:unset;box-sizing:border-box;cursor:pointer;padding:6px 10px;min-height:32px;border-radius:8px;border:1px solid var(--divider-color,#ccc);font-size:.85rem}
button.a:focus-visible{outline:3px solid var(--primary-color,#03a9f4)}
button.a:disabled{opacity:.5;cursor:default}
.badge{font-size:.72rem;padding:1px 8px;border-radius:999px;background:var(--secondary-background-color,#eee)}
.badge.live{background:var(--primary-color,#03a9f4);color:var(--text-primary-color,#fff)}
.msg{font-size:.8rem;padding-top:6px;min-height:1em}
.empty{opacity:.8;font-size:.9rem}
`;

export class SeasonalHubAppCard extends HTMLElement {
  static getStubConfig(): Record<string, unknown> {
    return { type: "custom:seasonal-hub-app-card" };
  }

  private cfg: AppCardConfig = { title: "Seasons", show: "in-season", ambience: true, current: false, tooltips: true };
  private _hass: Hass | null = null;
  private root: ShadowRoot;
  private msg = "";
  private lastSig = "";
  private opened = false;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
  }

  setConfig(raw: unknown): void {
    this.cfg = normalizeAppConfig(raw);
    this.lastSig = "";
    this.render();
    this.applyAmbience();
  }

  set hass(v: Hass) {
    this._hass = v;
    const sig = JSON.stringify(v.states[HUB_SENSOR]?.attributes.holidays ?? null);
    if (sig !== this.lastSig) {
      this.lastSig = sig;
      this.render();
    }
    this.applyAmbience();
  }

  /** Switches the page's seasonal snow or leaves on or off to match what the app publishes. */
  private applyAmbience(): void {
    // A card with ambience switched off leaves it alone, so it never cancels the effect another card on the page asked for.
    // A card that has no data yet knows nothing, so it must not switch off what another card started.
    if (!this.isConnected || !this.cfg.ambience || !this._hass) return;
    OverlayEngine.get().setAmbient(readAmbience(this._hass), { snowy: this.snowy() });
  }

  get hass(): Hass | null {
    return this._hass;
  }

  getCardSize(): number {
    return this.cfg.holiday ? 1 : 2;
  }

  getGridOptions(): { columns: number; rows: "auto"; min_columns: number } {
    return { columns: 6, rows: "auto", min_columns: 3 };
  }

  connectedCallback(): void {
    OverlayEngine.get().acquire(this);
    this.render();
    this.applyAmbience();
  }

  disconnectedCallback(): void {
    // Several cards share one overlay. Only the last one leaving switches it off (release does that).
    OverlayEngine.get().release(this);
  }

  /** The holidays this card shows. */
  visibleHolidays(): HubHoliday[] {
    const all = readHolidays(this._hass).filter((x) => x.enabled);
    if (this.cfg.current) return all.filter((x) => x.in_season);
    if (this.cfg.holiday) {
      const one = all.find((x) => x.id === this.cfg.holiday);
      if (!one) return [];
      return this.cfg.show === "in-season" && !one.in_season ? [] : [one];
    }
    return all;
  }

  private snowy(): boolean {
    const e = this.cfg.weather_entity;
    return isSnowy(e && this._hass ? this._hass.states[e]?.state : undefined);
  }

  private egg(hol: HubHoliday): void {
    const key = OverlayEngine.has(hol.id) ? hol.id : "confetti";
    const res = OverlayEngine.get().play(key, { snowy: this.snowy(), glyph: hol.emoji });
    this.say(res === "reduced-motion" ? "Animations are off (reduced motion is enabled)." : `${hol.emoji} ${hol.name} easter egg!`);
  }

  private async send(hol: HubHoliday, action: Command): Promise<void> {
    if (!this._hass) return this.say("Home Assistant is not ready yet.");
    try {
      await this._hass.callWS({ type: "fire_event", event_type: COMMAND_EVENT, event_data: { holiday: hol.id, action } });
      this.say(`${hol.name}: ${action} sent. The app will report back in a moment.`);
    } catch (e) {
      const m = e instanceof Error ? e.message : (e as { message?: unknown } | null)?.message;
      this.say(`${hol.name}: could not send (${clip(String(m ?? "unknown error"), 100)}). Only Home Assistant admins can run holidays.`);
    }
  }

  private say(text: string): void {
    this.msg = text;
    const el = this.root.querySelector(".msg");
    if (el) el.textContent = text;
  }

  private buttons(hol: HubHoliday): HTMLElement {
    const b = (label: string, fn: () => void, title: string): HTMLElement => {
      const el = h("button", { class: "a", type: "button", title, text: label });
      el.addEventListener("click", fn);
      return el;
    };
    return h(
      "span",
      { class: "acts" },
      b("Activate", () => void this.send(hol, "activate"), `Activate ${hol.name}`),
      b("Revert", () => void this.send(hol, "revert"), `Put things back after ${hol.name}`),
      hol.has_music ? b("♪", () => void this.send(hol, "music"), `Play ${hol.name} music`) : null,
      b("✨", () => this.egg(hol), `${hol.name} easter egg`),
    );
  }

  /** What a tap, hold and double tap do for this holiday. Tap is the harmless one: the real work needs a hold. */
  actionsFor(hol: HubHoliday): { tap: CardAction; hold: CardAction; double: CardAction } {
    return {
      tap: this.cfg.tap_action ?? { action: "egg" },
      hold: this.cfg.hold_action ?? { action: "toggle" },
      double: this.cfg.double_tap_action ?? { action: hol.has_music ? "music" : "none" },
    };
  }

  private describe(a: CardAction, hol: HubHoliday): string {
    switch (a.action) {
      case "toggle": return hol.active ? `put things back after ${hol.name}` : `switch the house to ${hol.name}`;
      case "activate": return `switch the house to ${hol.name}`;
      case "revert": return `put things back after ${hol.name}`;
      case "music": return `play ${hol.name} music`;
      case "egg": return "play the easter egg";
      case "navigate": return `open ${a.navigation_path ?? "a page"}`;
      default: return "nothing";
    }
  }

  private run(a: CardAction, hol: HubHoliday): void {
    switch (a.action) {
      case "toggle": return void this.send(hol, hol.active ? "revert" : "activate");
      case "activate":
      case "revert": return void this.send(hol, a.action);
      case "music":
        if (!hol.has_music) return this.say(`${hol.name} has no music set up.`);
        return void this.send(hol, "music");
      case "egg": return this.egg(hol);
      case "navigate": {
        const p = a.navigation_path;
        if (p) {
          history.pushState(null, "", p);
          window.dispatchEvent(new Event("location-changed"));
        }
        return;
      }
      default:
    }
  }

  private tooltip(hol: HubHoliday, id: string): HTMLElement {
    const a = this.actionsFor(hol);
    const line = (label: string, x: CardAction): string | null => (x.action === "none" ? null : `${label}: ${this.describe(x, hol)}`);
    const lines = [line("Tap", a.tap), line("Hold", a.hold), line("Double tap", a.double)].filter((x): x is string => x !== null);
    return h("span", { class: "tip", role: "tooltip", id },
      h("strong", { text: `${hol.name} (${hol.window})` }),
      ...lines.map((l) => h("span", { class: "tl", text: l })),
      hol.last ? h("span", { class: "tl", text: `Last: ${hol.last.summary}` }) : null,
    );
  }

  /** The emoji and name are the main target: tap, hold and double tap each run their action. */
  private mainTarget(hol: HubHoliday): HTMLElement {
    const a = this.actionsFor(hol);
    const hasDouble = a.double.action !== "none";
    const tipId = `tip-${hol.id}`;
    const g = new GestureDetector(
      { tap: () => this.run(a.tap, hol), hold: () => this.run(a.hold, hol), double: () => this.run(a.double, hol) },
      undefined,
      GESTURE.holdMs,
      hasDouble ? GESTURE.doubleMs : 0,
    );
    const el = h("button", { class: "main", type: "button", "aria-describedby": this.cfg.tooltips ? tipId : undefined },
      h("span", { class: "emoji", "aria-hidden": "true", text: hol.emoji }),
      h(
        "span",
        { class: "name" },
        h("span", { class: "t", text: hol.name }),
        h("span", { class: "s" }, hol.window, " ", h("span", { class: `badge${hol.in_season ? " live" : ""}`, text: hol.active ? "Active" : hol.in_season ? "In season" : "Off season" })),
      ),
      this.cfg.tooltips ? this.tooltip(hol, tipId) : null,
    );
    el.addEventListener("pointerdown", (e) => { if ((e as PointerEvent).button > 0) return; g.down(); });
    el.addEventListener("pointerup", () => g.up());
    el.addEventListener("pointerleave", () => g.cancel());
    el.addEventListener("pointercancel", () => g.cancel());
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    // A click with no pointer behind it comes from the keyboard or a screen reader: that is a tap.
    el.addEventListener("click", (e) => { if (e.detail === 0) this.run(a.tap, hol); });
    return el;
  }

  private row(hol: HubHoliday): HTMLElement {
    return h("div", { class: "row" }, this.mainTarget(hol), this.buttons(hol));
  }

  private render(): void {
    clear(this.root);
    const hols = this.visibleHolidays();
    const parts: Node[] = [h("style", { text: CSS })];
    const missing = this._hass !== null && !this._hass.states[HUB_SENSOR];
    if ((this.cfg.holiday || this.cfg.current) && hols.length === 0 && !missing) {
      // Off season (or disabled): show nothing at all. Hide the host too so a stacked layout closes up.
      this.style.display = "none";
      this.dispatchEvent(new CustomEvent("card-visibility-changed", { detail: { value: false }, bubbles: true, composed: true }));
      this.root.append(...parts);
      return;
    }
    this.style.display = "";
    this.dispatchEvent(new CustomEvent("card-visibility-changed", { detail: { value: true }, bubbles: true, composed: true }));
    if (missing) {
      parts.push(h("div", { class: "card empty", text: "Seasonal Hub app not found. Install and start the app, then open its panel to set it up." }));
    } else if (this.cfg.holiday || this.cfg.current) {
      parts.push(h("div", { class: "card" }, ...hols.map((x) => this.row(x)), h("div", { class: "msg", role: "status", "aria-live": "polite", text: this.msg })));
    } else {
      const live = hols.filter((x) => x.in_season);
      const first = live[0];
      const summary = first ? `${first.name} season${live.length > 1 ? ` +${live.length - 1}` : ""}` : hols.length ? `${hols.length} holidays` : "No holidays enabled yet";
      const det = h("details", { class: "card" });
      if (this.opened) det.setAttribute("open", "");
      det.addEventListener("toggle", () => {
        this.opened = det.hasAttribute("open");
      });
      det.append(
        h("summary", { class: "head", "aria-label": `${this.cfg.title}: ${summary}` },
          h("span", { class: "emoji", "aria-hidden": "true", text: first?.emoji ?? "🎁" }),
          h("span", {}, h("span", { class: "t", text: this.cfg.title }), h("span", { class: "s", text: summary }))),
        h("div", { class: "rows" }, ...hols.map((x) => this.row(x))),
        h("div", { class: "msg", role: "status", "aria-live": "polite", text: this.msg }),
      );
      parts.push(det);
    }
    this.root.append(...parts);
  }
}
