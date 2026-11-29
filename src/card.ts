import { buildAutomationYaml } from "./automation";
import { clip } from "./text";
import { exportConfig, normalizeConfig } from "./config";
import { clear, h } from "./dom";
import { isInSeason } from "./holidays";
import { isSnowy, OverlayEngine } from "./overlay";
import { HolidayPanel, type PanelActions } from "./panel";
import { confirmInfo, runActivate, runMusic, runRevert, summarize } from "./plan";
import type { CardConfig, Hass, HolidayCfg, LauncherAction, StepResult } from "./types";

const CARD_CSS = `
:host{display:block}
ha-card,.card{display:block;border-radius:var(--ha-card-border-radius,12px);background:var(--ha-card-background,var(--card-background-color,#fff));color:var(--primary-text-color,#212121)}
.launch{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:12px;width:100%;min-height:56px;padding:10px 16px;cursor:pointer;border-radius:inherit}
.launch:focus-visible{outline:3px solid var(--primary-color,#03a9f4);outline-offset:-3px}
.emoji{font-size:1.8rem;line-height:1}
.t{font-weight:600;display:block}.s{font-size:.85rem;opacity:.8;display:block}
.warn,.toast{font-size:.8rem;padding:4px 16px 8px;color:var(--primary-text-color,#212121)}
.toast:empty{display:none}
`;

/**
 * Window events (`seasonal-hub.egg`, `ll-custom`) are page-wide, so they are handled once
 * per page: one pair of listeners and one registry on globalThis, however many cards (or
 * copies of this bundle) are on the page. The first card that knows the holiday plays it.
 */
interface Registry {
  cards: Set<SeasonalHubCard>;
  listening: boolean;
  onEgg(e: Event): void;
  onLlCustom(e: Event): void;
}

const REGISTRY_KEY = Symbol.for("seasonal-hub-card.event-registry");

function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  let r = g[REGISTRY_KEY];
  if (!r) {
    const made: Registry = {
      cards: new Set(),
      listening: false,
      onEgg: (e: Event): void => {
        const d = (e as CustomEvent<{ holiday?: unknown }>).detail;
        if (d && typeof d.holiday === "string") playOnce(made, d.holiday);
      },
      /** HA's `fire-dom-event` tap action dispatches `ll-custom` with the action config as detail. */
      onLlCustom: (e: Event): void => {
        const d = (e as CustomEvent<Record<string, unknown>>).detail;
        const v = d?.["seasonal-hub.egg"];
        if (typeof v === "string") playOnce(made, v);
      },
    };
    g[REGISTRY_KEY] = made;
    r = made;
  }
  return r;
}

function playOnce(r: Registry, id: string): void {
  const cards = [...r.cards];
  const target = cards.find((c) => c.hasHoliday(id)) ?? cards[0];
  target?.triggerEgg(id);
}

function register(card: SeasonalHubCard): void {
  const r = registry();
  r.cards.add(card);
  if (!r.listening) {
    window.addEventListener("seasonal-hub.egg", r.onEgg);
    window.addEventListener("ll-custom", r.onLlCustom);
    r.listening = true;
  }
}

function unregister(card: SeasonalHubCard): void {
  const r = registry();
  r.cards.delete(card);
  if (r.cards.size === 0 && r.listening) {
    window.removeEventListener("seasonal-hub.egg", r.onEgg);
    window.removeEventListener("ll-custom", r.onLlCustom);
    r.listening = false;
  }
}

const TOAST_MS = 12_000;

export class SeasonalHubCard extends HTMLElement {
  static getStubConfig(): Record<string, unknown> {
    return { type: "custom:seasonal-hub-card", title: "Seasons" };
  }

  static getConfigElement(): HTMLElement {
    return document.createElement("seasonal-hub-card-editor");
  }

  private _config: CardConfig | null = null;
  private _hass: Hass | null = null;
  private warnings: string[] = [];
  private root: ShadowRoot;
  private panel: HolidayPanel;
  private launcher: HTMLButtonElement | null = null;
  private toastEl: HTMLElement | null = null;
  private toastMsg = "";
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  now: () => Date = () => new Date();

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
    this.panel = new HolidayPanel(() => this.config, this.actions(), () => this.now());
  }

  get config(): CardConfig {
    if (!this._config) this._config = normalizeConfig({}).config;
    return this._config;
  }

  setConfig(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) throw new Error("Invalid configuration");
    const { config, warnings } = normalizeConfig(raw);
    this._config = config;
    this.warnings = warnings;
    this.renderLauncher();
  }

  set hass(v: Hass) {
    this._hass = v;
    // The launcher summary only depends on dates, not on states: no re-render needed.
  }

  get hass(): Hass | null {
    return this._hass;
  }

  getCardSize(): number {
    return 1;
  }

  /** Sections view: half width, one row (56 px) tall, resizable taller. */
  getGridOptions(): { columns: number; rows: number; min_columns: number; min_rows: number } {
    return { columns: 6, rows: 1, min_columns: 3, min_rows: 1 };
  }

  connectedCallback(): void {
    OverlayEngine.get().acquire(this);
    register(this);
    this.renderLauncher();
  }

  disconnectedCallback(): void {
    unregister(this);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = null;
    this.panel.close();
    OverlayEngine.get().release(this);
  }

  hasHoliday(id: string): boolean {
    return this.config.holidays.some((x) => x.id === id);
  }

  /** Card action `seasonal-hub.egg`: play a holiday's easter egg by id. Returns a status message. */
  triggerEgg(id: string): string {
    const hol = this.config.holidays.find((x) => x.id === id);
    if (!hol) return `Unknown holiday "${clip(id, 24)}".`;
    const snowy = isSnowy(this._hass && this.config.weather_entity ? this._hass.states[this.config.weather_entity]?.state : undefined);
    const key = OverlayEngine.has(hol.id) ? hol.id : "confetti";
    const res = OverlayEngine.get().play(key, hol.builtin ? { snowy } : { snowy, glyph: hol.emoji });
    return res === "reduced-motion" ? "Animations are off (reduced motion is enabled)." : `${hol.emoji} ${hol.name} easter egg!`;
  }

  private actions(): PanelActions {
    return {
      activate: (hol, o) => runActivate(this.mustHass(), hol, o),
      revert: (hol) => runRevert(this.mustHass(), hol),
      music: (hol) => runMusic(this.mustHass(), hol),
      egg: (hol) => this.triggerEgg(hol.id),
      automationYaml: (hol) => buildAutomationYaml(hol, this.now(), "07:00:00", Math.max(0, this.config.holidays.findIndex((x) => x.id === hol.id))),
      exportJson: () => exportConfig(this.config),
    };
  }

  private launcherAction(): LauncherAction {
    return this.config.tap_action ?? { action: "open-panel" };
  }

  /** The accessible name matches what a tap will really do. */
  private launcherLabel(): string {
    const title = this.config.title;
    const a = this.launcherAction();
    if (a.action === "open-panel") return `${title}: open holiday panel`;
    const hol = a.holiday ? this.config.holidays.find((x) => x.id === a.holiday) : undefined;
    if (!hol) return `${title}: ${a.action} (holiday not found, tap for details)`;
    const verb: Record<string, string> = {
      "seasonal-hub.egg": `play ${hol.name} easter egg`,
      activate: `activate ${hol.name}`,
      revert: `revert ${hol.name}`,
      music: `play ${hol.name} music`,
    };
    return `${title}: ${verb[a.action] ?? a.action}`;
  }

  private async onTap(): Promise<void> {
    const a = this.launcherAction();
    if (a.action === "open-panel") {
      this.panel.open(this.launcher);
      return;
    }
    if (!a.holiday) {
      this.toast(`tap_action "${a.action}" needs a holiday id, for example holiday: halloween.`);
      return;
    }
    const hol = this.config.holidays.find((x) => x.id === a.holiday);
    if (!hol) {
      this.toast(`tap_action: unknown holiday "${clip(a.holiday, 24)}". Check the id in the card config.`);
      return;
    }
    if (a.action === "seasonal-hub.egg") {
      this.toast(this.triggerEgg(hol.id));
      return;
    }
    const kind = a.action === "activate" ? "activate" : a.action === "revert" ? "revert" : "music";
    const withMusic = kind === "activate" && hol.music_on_activate;
    const ci = confirmInfo(this.config.confirm_threshold, hol, kind, withMusic);
    if (ci.needed) {
      // A single tap must not skip a confirmation: hand over to the panel, which asks.
      this.panel.open(this.launcher, `${hol.name} ${kind} needs confirmation (${ci.reasons.join("; ")}). Use the buttons below.`);
      return;
    }
    const label = `${hol.name} ${kind}`;
    this.toast(`${label}: working...`);
    try {
      const res: StepResult[] =
        kind === "activate"
          ? await runActivate(this.mustHass(), hol, { music: withMusic })
          : kind === "revert"
            ? await runRevert(this.mustHass(), hol)
            : await runMusic(this.mustHass(), hol);
      const risk = res.find((r) => r.code === "lost-snapshot-risk");
      if (risk) {
        // A single tap must not decide this: hand over to the panel, which asks "keep current as normal" or cancel.
        this.toast(summarize(label, res));
        this.panel.open(this.launcher, risk.message);
        return;
      }
      this.toast(summarize(label, res));
    } catch (e) {
      this.toast(`${label} failed: ${e instanceof Error ? clip(e.message, 160) : "unknown error"}`);
    }
  }

  private mustHass(): Hass {
    if (!this._hass) throw new Error("Home Assistant connection not ready yet.");
    return this._hass;
  }

  /** Visible, announced message under the launcher (direct tap_action outcomes and errors). */
  private toast(msg: string): void {
    this.toastMsg = msg;
    if (this.toastEl) this.toastEl.textContent = msg;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastMsg = "";
      if (this.toastEl) this.toastEl.textContent = "";
    }, TOAST_MS);
  }

  private seasonSummary(): { emoji: string; text: string } {
    const now = this.now();
    const hols: HolidayCfg[] = this.config.holidays;
    const live = hols.filter((x) => x.enabled && isInSeason(x.window, now));
    const first = live[0];
    if (!first) {
      const configured = hols.some((x) => x.devices.length > 0 || x.speakers.length > 0);
      return { emoji: "🎁", text: configured ? `${hols.length} holidays configured` : "Not set up yet: edit the card to add devices" };
    }
    const more = live.length > 1 ? ` +${live.length - 1}` : "";
    return { emoji: first.emoji, text: `${first.name} season${more}` };
  }

  private renderLauncher(): void {
    if (!this.isConnected && !this._config) return;
    clear(this.root);
    const sum = this.seasonSummary();
    const btn = h(
      "button",
      { class: "launch", type: "button", "aria-haspopup": this.launcherAction().action === "open-panel" ? "dialog" : undefined, "aria-label": this.launcherLabel() },
      h("span", { class: "emoji", "aria-hidden": "true", text: sum.emoji }),
      h("span", {}, h("span", { class: "t", text: this.config.title }), h("span", { class: "s", text: sum.text })),
    );
    btn.addEventListener("click", () => void this.onTap());
    this.launcher = btn;
    const wrap = h("ha-card" as "div", { class: "card" }, btn);
    this.toastEl = h("div", { class: "toast", role: "status", "aria-live": "polite", text: this.toastMsg });
    const parts: Node[] = [h("style", { text: CARD_CSS }), wrap, this.toastEl];
    if (this.warnings.length) {
      parts.push(h("div", { class: "warn", role: "note", text: `Config notes: ${this.warnings.slice(0, 3).join("; ")}${this.warnings.length > 3 ? " ..." : ""}` }));
    }
    this.root.append(...parts);
  }

  /** test helpers */
  get panelForTest(): HolidayPanel {
    return this.panel;
  }
  get launcherForTest(): HTMLButtonElement | null {
    return this.launcher;
  }
  get toastForTest(): string {
    return this.toastEl?.textContent ?? "";
  }
}
