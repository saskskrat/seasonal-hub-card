import { clear, GestureDetector, h } from "./dom";
import { clip } from "./text";
import { describeWindow, isInSeason } from "./holidays";
import { confirmInfo, summarize } from "./plan";
import type { CardConfig, HolidayCfg, StepResult } from "./types";

export interface PanelActions {
  activate(hol: HolidayCfg, opts: { music: boolean; keepCurrentAsNormal?: boolean }): Promise<StepResult[]>;
  revert(hol: HolidayCfg): Promise<StepResult[]>;
  music(hol: HolidayCfg): Promise<StepResult[]>;
  egg(hol: HolidayCfg): string; // returns a short status message
  automationYaml(hol: HolidayCfg): string;
  exportJson(): string;
}

const STYLE_ID = "shc-modal-style";

/**
 * Every text/background pair below is at least 4.5:1 with its fallback colours (a test
 * parses this string and checks). Pairs that depend on the theme use the theme's text
 * colour on its own card colour, or the inverse of that pair, so they stay readable in
 * light and dark themes. Badge "on" and the confirm box use fixed colour pairs.
 */
export const PANEL_CSS = `
.shc-backdrop{position:fixed;inset:0;z-index:2147483600;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;overscroll-behavior:contain}
.shc-dialog{box-sizing:border-box;background:var(--card-background-color,#fff);color:var(--primary-text-color,#212121);width:min(640px,94vw);max-height:90vh;max-height:90dvh;overflow:auto;border-radius:16px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,.4);font-family:var(--paper-font-body1_-_font-family,system-ui,sans-serif)}
.shc-head{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.shc-head h2{flex:1;margin:0;font-size:1.25rem}
.shc-btn{min-height:44px;min-width:44px;padding:8px 12px;border-radius:10px;border:1px solid var(--divider-color,#bbb);background:var(--secondary-background-color,#f2f2f2);color:var(--primary-text-color,#212121);font:inherit;cursor:pointer}
.shc-btn:focus-visible,.shc-emoji:focus-visible{outline:3px solid var(--primary-color,#03a9f4);outline-offset:2px}
.shc-btn.primary{background:var(--primary-text-color,#212121);color:var(--card-background-color,#fff);border-color:transparent}
.shc-info{background:var(--secondary-background-color,#eee);color:var(--primary-text-color,#212121);border-radius:10px;padding:10px;margin:0 0 8px;font-size:.9rem}
.shc-row{border:1px solid var(--divider-color,#ddd);border-radius:12px;padding:10px;margin:8px 0}
.shc-row.in-season{border-color:var(--primary-color,#03a9f4)}
.shc-top{display:flex;align-items:center;gap:10px}
.shc-emoji{font-size:2rem;line-height:1;min-width:48px;min-height:48px;border:0;background:transparent;cursor:pointer;border-radius:12px}
.shc-main{flex:1;text-align:left;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;min-height:44px;padding:4px;touch-action:manipulation;user-select:none}
.shc-name{font-weight:600;display:block}
.shc-window{font-size:.85rem;opacity:.8;display:block}
.shc-badge{font-size:.75rem;border-radius:999px;padding:2px 8px;background:var(--secondary-background-color,#eee);color:var(--primary-text-color,#212121);border:1px solid var(--divider-color,#bbb);white-space:nowrap}
.shc-badge.on{background:#1b5e20;color:#fff;border-color:transparent}
.shc-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.shc-confirm{margin-top:8px;padding:8px;border-radius:8px;background:#ffb300;color:#000}
.shc-results{list-style:none;margin:8px 0 0;padding:0;font-size:.85rem}
.shc-results li{padding:2px 0;word-break:break-word}
.shc-fail{font-weight:600}
.shc-foot{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
.shc-pre{width:100%;box-sizing:border-box;min-height:120px;font-family:monospace;font-size:.8rem}
@media (max-width:600px){.shc-backdrop{align-items:flex-end}.shc-dialog{width:100%;max-height:92vh;max-height:92dvh;border-radius:16px 16px 0 0}}
`;

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement("style");
  st.id = STYLE_ID;
  st.textContent = PANEL_CSS;
  document.head.appendChild(st);
}

const FOCUSABLE = "button:not([disabled]),textarea,input,select,[tabindex]:not([tabindex='-1'])";

interface InertMemo {
  el: Element;
  inert: boolean;
  ariaHidden: string | null;
}

/**
 * Page lock shared by every panel on the page, reference counted. Each element keeps the
 * attributes it had BEFORE the first panel touched it, and is restored only when the last
 * panel that locked it closes, whatever order the panels close in. Body scrolling is
 * restored the same way.
 */
interface PageLock {
  memo: InertMemo;
  count: number;
}
const pageLocks = new Map<Element, PageLock>();
const bodyLock = { count: 0, overflow: "" };
/** Open panels, oldest first. Only the newest one answers Escape and Tab. */
const openPanels: HolidayPanel[] = [];

function acquirePageLock(except: Element | null): Element[] {
  const mine: Element[] = [];
  for (const el of [...document.body.children]) {
    if (el === except || el.hasAttribute("data-seasonal-hub-overlay")) continue; // our own click-through canvas
    const have = pageLocks.get(el);
    if (have) have.count++;
    else pageLocks.set(el, { count: 1, memo: { el, inert: el.hasAttribute("inert"), ariaHidden: el.getAttribute("aria-hidden") } });
    el.setAttribute("inert", "");
    el.setAttribute("aria-hidden", "true");
    mine.push(el);
  }
  if (bodyLock.count++ === 0) bodyLock.overflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  return mine;
}

function releasePageLock(mine: readonly Element[]): void {
  for (const el of mine) {
    const l = pageLocks.get(el);
    if (!l || --l.count > 0) continue;
    pageLocks.delete(el);
    if (!l.memo.inert) el.removeAttribute("inert");
    if (l.memo.ariaHidden === null) el.removeAttribute("aria-hidden");
    else el.setAttribute("aria-hidden", l.memo.ariaHidden);
  }
  if (bodyLock.count > 0 && --bodyLock.count === 0) document.body.style.overflow = bodyLock.overflow;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export class HolidayPanel {
  private backdrop: HTMLElement | null = null;
  private dialog: HTMLElement | null = null;
  private returnFocus: HTMLElement | null = null;
  private gestures: GestureDetector[] = [];
  private status: HTMLElement | null = null;
  private idSeq = 0;
  private locked: Element[] | null = null;
  private pushed = false;

  constructor(
    private cfg: () => CardConfig,
    private actions: PanelActions,
    private now: () => Date = () => new Date(),
  ) {}

  get isOpen(): boolean {
    return this.backdrop !== null;
  }

  /** Android / companion app back button and browser Back close the panel instead of leaving the page. */
  private onPop = (): void => {
    if (!this.backdrop) return;
    this.pushed = false; // the entry is already gone: do not call history.back() again
    this.close();
  };

  open(returnTo?: HTMLElement | null, message?: string): void {
    if (this.backdrop) {
      if (message) this.say(message);
      return;
    }
    ensureStyle();
    this.returnFocus = returnTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const titleId = `shc-title-${++this.idSeq}`;
    const dialog = h("div", { class: "shc-dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, tabindex: "-1" });
    const backdrop = h("div", { class: "shc-backdrop" }, dialog);
    backdrop.addEventListener("pointerdown", (e) => {
      if (e.target === backdrop) this.close();
    });
    this.backdrop = backdrop;
    this.dialog = dialog;
    this.render(titleId);
    this.lockPage(backdrop);
    document.body.appendChild(backdrop);
    // On document, not on the backdrop: when the focused button is removed (Confirm clears its
    // own box) focus falls to <body>, and key events then never reach the backdrop.
    document.addEventListener("keydown", this.onKey, true);
    openPanels.push(this);
    this.pushHistory();
    const first = dialog.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? dialog).focus();
    if (message) this.say(message);
  }

  close(): void {
    for (const g of this.gestures) g.cancel();
    this.gestures = [];
    const wasOpen = this.backdrop !== null;
    document.removeEventListener("keydown", this.onKey, true);
    const at = openPanels.indexOf(this);
    if (at >= 0) openPanels.splice(at, 1);
    this.backdrop?.remove();
    this.backdrop = null;
    this.dialog = null;
    this.status = null;
    if (wasOpen) this.unlockPage();
    this.popHistory();
    const rf = this.returnFocus;
    this.returnFocus = null;
    if (rf && rf.isConnected) rf.focus();
  }

  /** Make the rest of the page inert and non-scrolling while the modal is open. */
  private lockPage(own: Element): void {
    this.locked = acquirePageLock(own);
  }

  private unlockPage(): void {
    if (this.locked) releasePageLock(this.locked);
    this.locked = null;
  }

  private pushHistory(): void {
    try {
      const prev = isRecord(history.state) ? history.state : {};
      history.pushState({ ...prev, shcPanel: true }, "");
      this.pushed = true;
      window.addEventListener("popstate", this.onPop);
    } catch {
      this.pushed = false;
    }
  }

  private popHistory(): void {
    window.removeEventListener("popstate", this.onPop);
    if (!this.pushed) return;
    this.pushed = false;
    try {
      // Only undo our own entry. If the page navigated meanwhile, leave history alone.
      if (isRecord(history.state) && history.state.shcPanel === true) history.back();
    } catch {
      /* nothing to undo */
    }
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.backdrop || openPanels[openPanels.length - 1] !== this) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    if (e.key !== "Tab" || !this.dialog) return;
    const items = [...this.dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hasAttribute("disabled"));
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const firstEl = items[0] as HTMLElement;
    const lastEl = items[items.length - 1] as HTMLElement;
    const active = document.activeElement;
    if (e.shiftKey && (active === firstEl || active === this.dialog || !this.dialog.contains(active))) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && (active === lastEl || !this.dialog.contains(active))) {
      e.preventDefault();
      firstEl.focus();
    }
  };

  private say(msg: string): void {
    if (this.status) this.status.textContent = msg;
  }

  private render(titleId: string): void {
    const dialog = this.dialog;
    if (!dialog) return;
    clear(dialog);
    for (const g of this.gestures) g.cancel();
    this.gestures = [];
    const cfg = this.cfg();
    const info = h(
      "div",
      { class: "shc-info", id: `${titleId}-info`, hidden: true },
      "Tap a holiday name: activate. Hold: activate and play music. Double tap: revert. The emoji plays its easter egg. In season / off season uses this browser's clock; generated automations use Home Assistant's time zone. Automatic date-based activation needs an automation: use Copy automation.",
    );
    const infoBtn = h("button", { class: "shc-btn", type: "button", "aria-label": "How to use", "aria-expanded": "false", "aria-controls": info.id }, "ⓘ");
    infoBtn.addEventListener("click", () => {
      const show = info.hasAttribute("hidden");
      if (show) info.removeAttribute("hidden");
      else info.setAttribute("hidden", "");
      infoBtn.setAttribute("aria-expanded", String(show));
    });
    const closeBtn = h("button", { class: "shc-btn", type: "button", "aria-label": "Close" }, "✕");
    closeBtn.addEventListener("click", () => this.close());
    dialog.append(h("div", { class: "shc-head" }, h("h2", { id: titleId, text: cfg.title }), infoBtn, closeBtn), info);

    this.status = h("div", { class: "shc-info", role: "status", "aria-live": "polite" });
    const list = h("div", { role: "list" });
    const now = this.now();
    if (cfg.holidays.every((x) => x.devices.length === 0 && x.speakers.length === 0)) {
      dialog.append(
        h("p", { class: "shc-info", "data-empty": "true", text: "Nothing is set up yet. No holiday has any devices or speakers, so Activate has nothing to do. Close this, edit the card (pencil icon) and add devices or speakers to a holiday." }),
      );
    }
    for (const hol of cfg.holidays) list.append(this.renderRow(hol, now, cfg));
    dialog.append(list, this.status, this.renderFooter());
  }

  private renderRow(hol: HolidayCfg, now: Date, cfg: CardConfig): HTMLElement {
    const inSeason = isInSeason(hol.window, now);
    const row = h("div", { class: `shc-row${inSeason ? " in-season" : ""}`, role: "listitem", "data-holiday": hol.id });
    const eggBtn = h("button", { class: "shc-emoji", type: "button", "aria-label": `Play ${hol.name} easter egg`, text: hol.emoji });
    eggBtn.addEventListener("click", () => this.say(this.actions.egg(hol)));
    const main = h("button", { class: "shc-main", type: "button", "aria-label": `${hol.name}: activate` }, h("span", { class: "shc-name", text: hol.name }), h("span", { class: "shc-window", text: describeWindow(hol.window, now) }));
    const badge = h("span", { class: `shc-badge${inSeason ? " on" : ""}`, text: inSeason ? "In season" : "Off season" });
    const results = h("ul", { class: "shc-results" });
    const confirmBox = h("div");

    // One action at a time per row: a double tap, Enter twice or a second click while one is
    // running is ignored here (and, for other panels, by the per-holiday lock in plan.ts).
    let busy = false;
    /** Remove the confirm box without dropping keyboard focus onto <body>. */
    const clearConfirm = (): void => {
      const hadFocus = confirmBox.contains(document.activeElement);
      clear(confirmBox);
      if (hadFocus) main.focus();
    };

    const run = (label: string, kind: "activate" | "music" | "revert", withMusic: boolean, fn: (keepCurrentAsNormal: boolean) => Promise<StepResult[]>): void => {
      const ci = confirmInfo(cfg.confirm_threshold, hol, kind, withMusic);
      const ask = (text: string, yesText: string, onYes: () => void): void => {
        clearConfirm();
        const msgId = `shc-confirm-${++this.idSeq}`;
        const yes = h("button", { class: "shc-btn primary", type: "button", text: yesText });
        const no = h("button", { class: "shc-btn", type: "button", text: "Cancel" });
        yes.addEventListener("click", onYes);
        no.addEventListener("click", clearConfirm);
        confirmBox.append(h("div", { class: "shc-confirm", role: "alertdialog", "aria-labelledby": msgId }, h("span", { id: msgId, text }), yes, " ", no));
        yes.focus();
      };
      const go = async (keep = false): Promise<void> => {
        if (busy) {
          this.say(`${label}: still working, ignored the extra request.`);
          return;
        }
        busy = true;
        clearConfirm();
        this.say(`${label}: working...`);
        let res: StepResult[];
        try {
          res = await fn(keep);
        } catch (e) {
          res = [{ label, entity: "", ok: false, message: e instanceof Error ? clip(e.message, 200) : "failed" }];
        } finally {
          busy = false;
        }
        this.showResults(results, res);
        this.say(summarize(label, res));
        const risk = res.find((r) => r.code === "lost-snapshot-risk");
        if (risk) ask(risk.message, "Keep current as normal", () => void go(true));
      };
      if (ci.needed) {
        ask(`${label} will change ${ci.count} entities. Asking because ${ci.reasons.join("; ")}. `, "Confirm", () => void go());
      } else void go();
    };

    const doActivate = (m: boolean): void => run(`${hol.name} activate`, "activate", m, (keep) => this.actions.activate(hol, { music: m, keepCurrentAsNormal: keep }));
    const doRevert = (): void => run(`${hol.name} revert`, "revert", false, () => this.actions.revert(hol));
    const doMusic = (): void => run(`${hol.name} music`, "music", false, () => this.actions.music(hol));

    const g = new GestureDetector({
      tap: () => doActivate(hol.music_on_activate),
      hold: () => doActivate(true),
      double: doRevert,
    });
    this.gestures.push(g);
    main.addEventListener("pointerdown", () => g.down());
    main.addEventListener("pointerup", () => g.up());
    main.addEventListener("pointerleave", () => g.cancel());
    main.addEventListener("pointercancel", () => g.cancel());
    main.addEventListener("contextmenu", (e) => e.preventDefault());
    // keyboard: Enter/Space produce a click with detail 0 (no pointer)
    main.addEventListener("click", (e) => {
      if (e.detail === 0) doActivate(hol.music_on_activate);
    });

    const mk = (text: string, fn: () => void, primary = false): HTMLButtonElement => {
      const b = h("button", { class: `shc-btn${primary ? " primary" : ""}`, type: "button", text });
      b.addEventListener("click", fn);
      return b;
    };
    const yamlBox = h("div");
    const actionsEl = h(
      "div",
      { class: "shc-actions" },
      mk("Activate", () => doActivate(hol.music_on_activate), true),
      mk("Revert", doRevert),
      mk("Play music only", doMusic),
      mk("Copy automation", () => void this.copyAutomation(hol, yamlBox)),
    );
    row.append(h("div", { class: "shc-top" }, eggBtn, main, badge), actionsEl, confirmBox, results, yamlBox);
    return row;
  }

  private showResults(ul: HTMLElement, res: StepResult[]): void {
    clear(ul);
    for (const r of res) {
      const mark = r.ok ? "✓" : r.warn ? "⚠" : "✗";
      ul.append(h("li", { class: r.ok ? "shc-ok" : "shc-fail", text: `${mark} ${r.label}: ${r.message}` }));
    }
  }

  private async copyText(text: string, box: HTMLElement, what: string): Promise<void> {
    clear(box);
    try {
      await navigator.clipboard.writeText(text);
      this.say(`${what} copied to the clipboard.`);
    } catch {
      this.say(`Could not use the clipboard; ${what} is shown below. Select it and copy.`);
    }
    const ta = h("textarea", { class: "shc-pre", readonly: true, "aria-label": what });
    ta.value = text;
    box.append(ta);
  }

  private copyAutomation(hol: HolidayCfg, box: HTMLElement): Promise<void> {
    return this.copyText(this.actions.automationYaml(hol), box, `${hol.name} automation YAML`);
  }

  private renderFooter(): HTMLElement {
    const box = h("div");
    const exp = h("button", { class: "shc-btn", type: "button", text: "Export JSON" });
    exp.addEventListener("click", () => void this.copyText(this.actions.exportJson(), box, "Export JSON"));
    return h("div", {}, h("div", { class: "shc-foot" }, exp), box);
  }
}
