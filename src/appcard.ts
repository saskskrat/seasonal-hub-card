import { type AccessMode, deriveKey, MAX_PASSWORD, proofFor, randomHex, RUN_SCRIPT } from "./access";
import { BUILTIN_HOLIDAYS, COLOR_RE } from "./holidays";
import { clip } from "./text";
import { readableOn } from "./contrast";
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
/** Exported so tests can shorten the wait for the app's answer. */
export const ANSWER = { ms: 8000 };
const HOLIDAY_ID = /^[a-z][a-z0-9_]{0,23}$/;

export interface HubHoliday {
  id: string;
  name: string;
  emoji: string;
  /** The holiday's colour (#rrggbb), or null when neither the app nor the built-in table has one. */
  color: string | null;
  enabled: boolean;
  in_season: boolean;
  active: boolean;
  window: string;
  has_music: boolean;
  last: { at: string; action: string; ok: boolean; summary: string } | null;
}

export type Show = "in-season" | "always";
export type ColorMode = "system" | "holiday";

/** What a tap, a hold or a double tap on a holiday can do. */
export type CardActionName = "toggle" | "activate" | "activate-music" | "revert" | "music" | "egg" | "navigate" | "none";
export interface CardAction {
  action: CardActionName;
  navigation_path?: string;
}
const ACTION_NAMES: readonly CardActionName[] = ["toggle", "activate", "activate-music", "revert", "music", "egg", "navigate", "none"];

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
  /** "system" keeps the theme's card colour; "holiday" uses the holiday's own colour as the background, with text that stays easy to read. */
  color_mode: ColorMode;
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
      // The app publishes each holiday's colour. An older app does not, so a built-in holiday falls back to its own.
      color: typeof o.color === "string" && COLOR_RE.test(o.color) ? o.color.toLowerCase() : (BUILTIN_HOLIDAYS.find((b) => b.id === o.id)?.color ?? null),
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

export interface HubAccess {
  mode: AccessMode;
  salt: string;
  nonce: string;
}

/** Who may run a holiday, as the app publishes it. Anything unclear means admins only, the old behaviour. */
export function readAccess(hass: Hass | null): HubAccess {
  const raw = hass?.states[HUB_SENSOR]?.attributes.access as Record<string, unknown> | undefined;
  const mode = raw?.mode === "anyone" || raw?.mode === "password" ? raw.mode : "admin";
  return { mode, salt: typeof raw?.salt === "string" ? raw.salt : "", nonce: typeof raw?.nonce === "string" ? raw.nonce : "" };
}

interface Answer {
  req: string;
  ok: boolean;
  message: string;
  wrong: boolean;
}

function readAnswers(hass: Hass | null): Answer[] {
  const raw = hass?.states[HUB_SENSOR]?.attributes.results;
  if (!Array.isArray(raw)) return [];
  const out: Answer[] = [];
  for (const r of raw) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    if (typeof o.req !== "string") continue;
    out.push({ req: o.req, ok: o.ok === true, message: typeof o.message === "string" ? clip(o.message, 160) : "", wrong: o.wrong === true });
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
    color_mode: "system",
  };
  if (r.color_mode !== undefined && r.color_mode !== "system" && r.color_mode !== "holiday") throw new Error("color_mode must be system or holiday");
  if (r.color_mode === "holiday") cfg.color_mode = "holiday";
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
.t{font-weight:500;font-size:14px;display:block;line-height:1.3}.s{font-size:12px;color:var(--secondary-text-color,#727272);display:block;line-height:1.3}
.items,.rows{display:flex;flex-direction:column;gap:8px}
.rows{margin-top:8px}
.tile{position:relative;display:flex;align-items:center;border-radius:var(--ha-card-border-radius,12px);background:var(--ha-card-background,var(--card-background-color,#fff));border:var(--ha-card-border-width,1px) solid var(--ha-card-border-color,var(--divider-color,#e0e0e0));box-shadow:var(--ha-card-box-shadow,none);color:var(--primary-text-color,#212121);padding:10px 12px}
button.main{all:unset;box-sizing:border-box;flex:1;min-width:0;display:flex;align-items:center;gap:12px;cursor:pointer;position:relative;touch-action:manipulation;user-select:none;-webkit-touch-callout:none;border-radius:8px;padding-right:30px}
button.main:focus-visible{outline:3px solid var(--primary-color,#03a9f4)}
.shape{flex:none;width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:1.35rem;line-height:1;background:color-mix(in srgb,var(--accent,var(--primary-color,#03a9f4)) 20%,transparent)}
.name{flex:1;min-width:0}
.info{all:unset;position:absolute;top:0;right:2px;width:34px;height:34px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:var(--secondary-text-color,#727272);font-size:16px;border-radius:50%}
.info:hover{color:var(--primary-text-color,#212121)}
.info:focus-visible{outline:3px solid var(--primary-color,#03a9f4)}
.help{margin:4px 2px 0;padding:10px 12px;border-radius:12px;background:var(--secondary-background-color,#f3f3f3);color:var(--primary-text-color,#212121);font-size:.85rem}
.help p{margin:0 0 8px}
.tip{display:none;position:absolute;z-index:5;left:0;top:100%;margin-top:4px;padding:8px 10px;border-radius:8px;background:var(--primary-text-color,#212121);color:var(--card-background-color,#fff);font-size:.8rem;max-width:260px;box-shadow:0 4px 14px rgba(0,0,0,.3)}
.tip .tl{display:block}
button.main:hover .tip,button.main:focus-visible .tip{display:block}
.item.open button.main .tip{display:none}
.item.tinted .tile{background:var(--bg);color:var(--fg);border-color:transparent}
.item.tinted .t,.item.tinted .s,.item.tinted .info{color:var(--fg)}
.item.tinted .shape{background:color-mix(in srgb,var(--fg) 22%,transparent)}
.item.tinted button.main:focus-visible,.item.tinted .info:focus-visible{outline-color:var(--fg)}
@media (hover:none){.tip{display:none!important}}
.acts{display:flex;gap:6px;flex-wrap:wrap}
button.a{all:unset;box-sizing:border-box;cursor:pointer;padding:6px 10px;min-height:32px;border-radius:8px;border:1px solid var(--divider-color,#ccc);font-size:.85rem}
button.a:focus-visible{outline:3px solid var(--primary-color,#03a9f4)}
button.a:disabled{opacity:.5;cursor:default}
.pw{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:6px 2px 0;font-size:.85rem}
.pw input{font:inherit;padding:6px 8px;border-radius:8px;border:1px solid var(--divider-color,#ccc);background:var(--card-background-color,#fff);color:var(--primary-text-color,#212121);min-height:32px;box-sizing:border-box}
.pwerr{flex-basis:100%;color:var(--error-color,#db4437)}
.msg{font-size:.8rem;padding-top:6px;min-height:1em;color:var(--secondary-text-color,#727272)}
.empty{opacity:.8;font-size:.9rem}
`;

export class SeasonalHubAppCard extends HTMLElement {
  static getStubConfig(): Record<string, unknown> {
    return { type: "custom:seasonal-hub-app-card" };
  }

  private cfg: AppCardConfig = { title: "Seasons", show: "in-season", ambience: true, current: false, tooltips: true, color_mode: "system" };
  private _hass: Hass | null = null;
  private root: ShadowRoot;
  private msg = "";
  private lastSig = "";
  private opened = false;
  private helpOpen = new Set<string>();
  /** Requests sent through the shared script that wait for the app's answer. */
  private waiting = new Map<string, (a: Answer) => void>();
  /** The holiday asking for a password, and what to run once it is typed. */
  private ask: { id: string; action: CardAction; error: string } | null = null;
  private keys = new Map<string, string>();
  private lastAction: CardAction | null = null;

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
    const acc = readAccess(v);
    const sig = JSON.stringify([v.states[HUB_SENSOR]?.attributes.holidays ?? null, acc.mode, acc.salt]);
    if (sig !== this.lastSig) {
      this.lastSig = sig;
      this.render();
    }
    this.applyAmbience();
    this.settle();
  }

  /** Hands the app's answers to the requests that are waiting for them. */
  private settle(): void {
    if (this.waiting.size === 0) return;
    for (const a of readAnswers(this._hass)) {
      const done = this.waiting.get(a.req);
      if (done) {
        this.waiting.delete(a.req);
        done(a);
      }
    }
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

  /** Sends one command. Resolves true when it went through, false when it did not (the card says why). */
  private async send(hol: HubHoliday, action: Command): Promise<boolean> {
    if (!this._hass) {
      this.say("Home Assistant is not ready yet.");
      return false;
    }
    const acc = readAccess(this._hass);
    if (acc.mode !== "admin") return this.sendShared(hol, action, acc);
    try {
      await this._hass.callWS({ type: "fire_event", event_type: COMMAND_EVENT, event_data: { holiday: hol.id, action } });
      this.say(`${hol.name}: ${action} sent. The app will report back in a moment.`);
      return true;
    } catch (e) {
      const m = e instanceof Error ? e.message : (e as { message?: unknown } | null)?.message;
      this.say(`${hol.name}: could not send (${clip(String(m ?? "unknown error"), 100)}). Only Home Assistant admins can run holidays.`);
      return false;
    }
  }

  /** The key lives in memory only: a page reload asks for the password again. Nothing is written to the browser. */
  private storedKey(salt: string): string {
    return this.keys.get(salt) ?? "";
  }

  private forgetKey(salt: string): void {
    this.keys.delete(salt);
  }

  /** The shared way in, for anyone allowed to run holidays: one script call, then wait for the app's answer. */
  private async sendShared(hol: HubHoliday, action: Command, acc: HubAccess): Promise<boolean> {
    const hass = this._hass as Hass;
    let proof = "";
    if (acc.mode === "password") {
      const key = this.storedKey(acc.salt);
      if (!key || !acc.nonce) {
        this.say(`${hol.name}: type the password to continue.`);
        return false;
      }
      proof = proofFor(key, acc.nonce, hol.id, action);
    }
    const req = randomHex(8);
    const answer = new Promise<Answer | null>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(req);
        resolve(null);
      }, ANSWER.ms);
      this.waiting.set(req, (a) => {
        clearTimeout(timer);
        resolve(a);
      });
    });
    try {
      await hass.callService("script", RUN_SCRIPT, { holiday: hol.id, action, nonce: acc.nonce, proof, req });
    } catch (e) {
      this.waiting.delete(req);
      const m = e instanceof Error ? e.message : (e as { message?: unknown } | null)?.message;
      this.say(`${hol.name}: could not send (${clip(String(m ?? "unknown error"), 100)}). Ask an admin to open the Seasonal Hub panel once.`);
      return false;
    }
    const a = await answer;
    if (!a) {
      this.say(`${hol.name}: the app did not answer. Check that it is running.`);
      return false;
    }
    if (a.wrong) {
      this.forgetKey(acc.salt);
      this.ask = { id: hol.id, action: this.lastAction ?? { action }, error: a.message };
      this.render();
    }
    this.say(`${hol.name}: ${a.message || (a.ok ? `${action} done.` : "it did not work.")}`);
    return a.ok;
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
      b("Activate", () => this.run({ action: "activate" }, hol), `Activate ${hol.name}`),
      b("Revert", () => this.run({ action: "revert" }, hol), `Put things back after ${hol.name}`),
      hol.has_music ? b("♪", () => this.run({ action: "music" }, hol), `Play ${hol.name} music`) : null,
      b("✨", () => this.egg(hol), `${hol.name} easter egg`),
    );
  }

  /** What a tap, hold and double tap do for this holiday: the same as the original cards. Tap lights up, hold adds the music, double tap puts things back. */
  actionsFor(hol: HubHoliday): { tap: CardAction; hold: CardAction; double: CardAction } {
    void hol;
    return {
      tap: this.cfg.tap_action ?? { action: "activate" },
      hold: this.cfg.hold_action ?? { action: "activate-music" },
      double: this.cfg.double_tap_action ?? { action: "revert" },
    };
  }

  private describe(a: CardAction, hol: HubHoliday): string {
    switch (a.action) {
      case "toggle": return hol.active ? "put things back" : "light up the house";
      case "activate": return "light up the house";
      case "activate-music": return hol.has_music ? "light up the house and play the music" : "light up the house";
      case "revert": return "put things back";
      case "music": return "play the music";
      case "egg": return "play the easter egg";
      case "navigate": return `open ${a.navigation_path ?? "a page"}`;
      default: return "do nothing";
    }
  }

  private run(a: CardAction, hol: HubHoliday): void {
    this.lastAction = a;
    const acc = readAccess(this._hass);
    const sends = a.action !== "egg" && a.action !== "navigate" && a.action !== "none";
    if (sends && acc.mode === "password" && !this.storedKey(acc.salt)) {
      // Add the form beside the pressed button instead of redrawing it: a redraw mid-press makes a stray tap.
      this.ask = { id: hol.id, action: a, error: "" };
      const item = [...this.root.querySelectorAll(".item")].find((x) => x.getAttribute("data-id") === hol.id);
      if (item && !item.querySelector(".pw")) item.querySelector(".tile")?.after(this.passwordForm(hol));
      return;
    }
    switch (a.action) {
      case "toggle": return void this.send(hol, hol.active ? "revert" : "activate");
      case "activate-music":
        return void (async () => {
          if ((await this.send(hol, "activate")) && hol.has_music) await this.send(hol, "music");
        })();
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
    const lines = [line("Tap", a.tap), line("Press and hold", a.hold), line("Double-tap", a.double)].filter((x): x is string => x !== null);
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
    const live = hol.in_season;
    const primary = live ? `${hol.emoji} ${hol.name} ${hol.active ? "is on" : "is coming!"}` : hol.name;
    const secondary = live ? (a.tap.action === "none" ? "Press and hold for more" : `Tap to ${this.describe(a.tap, hol)}`) : `${hol.window} · Off season`;
    const el = h("button", { class: "main", type: "button", "aria-describedby": this.cfg.tooltips ? tipId : undefined },
      h("span", { class: "shape", "aria-hidden": "true", text: hol.emoji }),
      h("span", { class: "name" }, h("span", { class: "t", text: primary }), h("span", { class: "s", text: secondary })),
      this.cfg.tooltips ? this.tooltip(hol, tipId) : null,
    );
    // A touch screen sends pointerleave right after pointerup. That must not cancel the tap that is waiting
    // for a possible second tap, so a press only counts as slid-away while the finger or button is still down.
    let pressed = false;
    el.addEventListener("pointerdown", (e) => {
      if ((e as PointerEvent).button > 0) return;
      pressed = true;
      g.down();
    });
    el.addEventListener("pointerup", () => {
      if (!pressed) return;
      pressed = false;
      g.up();
    });
    const slide = (): void => {
      if (!pressed) return;
      pressed = false;
      g.cancel();
    };
    el.addEventListener("pointerleave", slide);
    el.addEventListener("pointercancel", slide);
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    // A click with no pointer behind it comes from the keyboard or a screen reader: that is a tap.
    el.addEventListener("click", (e) => { if (e.detail === 0) this.run(a.tap, hol); });
    return el;
  }

  /** The help text, in the words of the original holiday cards. */
  private helpText(hol: HubHoliday): string {
    const a = this.actionsFor(hol);
    const part = (label: string, x: CardAction): string | null => (x.action === "none" ? null : `${label}: ${this.describe(x, hol)}.`);
    return ["How this card works.", part("Tap", a.tap), part("Press and hold", a.hold), part("Double-tap", a.double)].filter((x): x is string => x !== null).join(" ");
  }

  /** Asks for the shared password. The password itself is never kept: only the key worked out from it, in memory. */
  private passwordForm(hol: HubHoliday): HTMLElement {
    const input = h("input", { type: "password", maxlength: String(MAX_PASSWORD), autocomplete: "off", "aria-label": `Password for ${hol.name}`, "aria-describedby": "pwerr" });
    const cancel = h("button", { class: "a", type: "button" }, "Cancel");
    cancel.addEventListener("click", () => {
      this.ask = null;
      this.render();
    });
    const form = h("form", { class: "pw" },
      h("label", {}, "Password ", input),
      h("button", { class: "a", type: "submit" }, "Go"),
      cancel,
      h("div", { class: "pwerr", id: "pwerr", role: "alert", text: this.ask?.error ?? "" }),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const ask = this.ask;
      const acc = readAccess(this._hass);
      if (!ask || !input.value) return;
      const key = deriveKey(input.value, acc.salt);
      this.keys.set(acc.salt, key);
      input.value = "";
      this.ask = null;
      this.render();
      this.run(ask.action, hol);
    });
    return form;
  }

  private row(hol: HubHoliday): HTMLElement {
    const open = this.helpOpen.has(hol.id);
    const helpId = `help-${hol.id}`;
    const info = h("button", { class: "info", type: "button", title: "How this card works", "aria-label": `How the ${hol.name} card works`, "aria-expanded": String(open), "aria-controls": helpId, text: "ⓘ" });
    info.addEventListener("click", () => {
      if (open) this.helpOpen.delete(hol.id);
      else this.helpOpen.add(hol.id);
      this.render();
    });
    const accent = hol.color;
    // Holiday colour as the background: only for a holiday that has a colour, and always with readable text.
    const tint = accent && this.cfg.color_mode === "holiday" ? readableOn(accent) : null;
    const style = accent ? `--accent:${accent}${tint ? `;--bg:${tint.bg};--fg:${tint.fg}` : ""}` : undefined;
    const cls = ["item", open ? "open" : "", tint ? "tinted" : ""].filter(Boolean).join(" ");
    return h("div", { class: cls, "data-id": hol.id, style },
      h("div", { class: "tile" }, this.mainTarget(hol), info),
      this.ask?.id === hol.id ? this.passwordForm(hol) : null,
      open ? h("div", { class: "help", id: helpId }, h("p", { text: this.helpText(hol) }), this.buttons(hol)) : null,
    );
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
      parts.push(h("div", { class: "items" }, ...hols.map((x) => this.row(x))), h("div", { class: "msg", role: "status", "aria-live": "polite", text: this.msg }));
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
