/**
 * Safe DOM construction. Config and entity strings only ever reach the DOM through
 * textContent / setAttribute, never through innerHTML.
 */
type Attrs = Record<string, string | number | boolean | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined) continue;
    el.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

export function clear(el: Element | ShadowRoot): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
};

export const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * tap = activate, hold = activate + music, double tap = revert.
 * Pointer-event driven with injectable timers so it can be unit tested.
 */
export class GestureDetector {
  private holdTimer: unknown = null;
  private tapTimer: unknown = null;
  private held = false;
  private taps = 0;

  constructor(
    private cb: { tap(): void; hold(): void; double(): void },
    private timers: Timers = realTimers,
    private holdMs = 500,
    private doubleMs = 300,
  ) {}

  down(): void {
    this.held = false;
    this.cancelHold();
    this.holdTimer = this.timers.set(() => {
      this.holdTimer = null;
      this.held = true;
      this.taps = 0;
      this.cancelTap();
      this.cb.hold();
    }, this.holdMs);
  }

  up(): void {
    this.cancelHold();
    if (this.held) {
      this.held = false;
      return;
    }
    this.taps += 1;
    if (this.taps >= 2) {
      this.taps = 0;
      this.cancelTap();
      this.cb.double();
      return;
    }
    this.cancelTap();
    this.tapTimer = this.timers.set(() => {
      this.tapTimer = null;
      this.taps = 0;
      this.cb.tap();
    }, this.doubleMs);
  }

  cancel(): void {
    this.cancelHold();
    this.cancelTap();
    this.taps = 0;
    this.held = false;
  }

  private cancelHold(): void {
    if (this.holdTimer !== null) this.timers.clear(this.holdTimer);
    this.holdTimer = null;
  }

  private cancelTap(): void {
    if (this.tapTimer !== null) this.timers.clear(this.tapTimer);
    this.tapTimer = null;
  }
}
