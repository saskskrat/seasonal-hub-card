/**
 * Shared overlay engine for the holiday easter eggs.
 * One canvas for the whole page (singleton), pointer-events none, paused while the
 * tab is hidden, hard particle cap, off when prefers-reduced-motion is set, and torn
 * down when the last card disconnects.
 */

export const MAX_PARTICLES = 150;

import { drawSanta, isSantaDay } from "./santa";

export type EggKind = "fall" | "rise" | "fly" | "hop" | "firework" | "santa" | "flake";

interface Particle {
  kind: EggKind;
  glyph: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vr: number;
  age: number;
  ttl: number;
  phase: number;
  hue?: number;
}

interface EffectDef {
  duration: number; // ms of spawning (Infinity for an ambient effect)
  /** Ambient effects run until switched off and come back after a one-off egg has played. */
  ambient?: boolean;
  /** called each step to spawn; returns particles to add */
  spawn(t: SpawnState, w: number, h: number): Particle[];
}

interface SpawnState {
  elapsed: number;
  dt: number;
  snowy: boolean;
  rand: () => number;
  acc: Record<string, number>;
}

export interface OverlayOptions {
  snowy?: boolean;
  glyph?: string; // used by custom holidays
}

function rate(s: SpawnState, key: string, perSecond: number): number {
  s.acc[key] = (s.acc[key] ?? 0) + (perSecond * s.dt) / 1000;
  const n = Math.floor(s.acc[key] ?? 0);
  s.acc[key] = (s.acc[key] ?? 0) - n;
  return n;
}

function faller(s: SpawnState, w: number, glyphs: string[], size: [number, number], speed: [number, number]): Particle {
  const sz = size[0] + s.rand() * (size[1] - size[0]);
  return {
    kind: "fall",
    glyph: glyphs[Math.floor(s.rand() * glyphs.length)] ?? "*",
    x: s.rand() * w,
    y: -sz,
    vx: (s.rand() - 0.5) * 30,
    vy: speed[0] + s.rand() * (speed[1] - speed[0]),
    size: sz,
    rot: s.rand() * 6.28,
    vr: (s.rand() - 0.5) * 2,
    age: 0,
    ttl: 20_000,
    phase: s.rand() * 6.28,
  };
}

/** A plain white snowflake drawn as a dot. No glyph, so it is white on every device. */
function flake(s: SpawnState, w: number, speed: [number, number]): Particle {
  return {
    kind: "flake",
    glyph: "",
    x: s.rand() * w,
    y: -4,
    vx: (s.rand() - 0.5) * 24,
    vy: speed[0] + s.rand() * (speed[1] - speed[0]),
    size: 1.2 + s.rand() * 2.2,
    rot: 0,
    vr: 0,
    age: 0,
    ttl: 25_000,
    phase: s.rand() * 6.28,
  };
}

/** Santa's team, drawn in code. Starts off the left edge and flies right. */
function santaFlight(s: SpawnState, w: number, h: number): Particle {
  const scale = Math.max(0.6, Math.min(1.2, w / 800));
  return {
    kind: "santa", glyph: "", x: -260 * scale, y: 60 + s.rand() * h * 0.2, vx: 156 * scale,
    vy: 0, size: scale, rot: 0, vr: 0, age: 0, ttl: 40_000, phase: 0,
  };
}

function riser(s: SpawnState, w: number, h: number, glyphs: string[]): Particle {
  const sz = 16 + s.rand() * 18;
  return {
    kind: "rise",
    glyph: glyphs[Math.floor(s.rand() * glyphs.length)] ?? "*",
    x: s.rand() * w,
    y: h + sz,
    vx: 0,
    vy: -(40 + s.rand() * 60),
    size: sz,
    rot: 0,
    vr: 0,
    age: 0,
    ttl: 20_000,
    phase: s.rand() * 6.28,
  };
}

function flyer(s: SpawnState, w: number, h: number, glyph: string, size: number, speed: number): Particle {
  const dir = s.rand() < 0.5 ? 1 : -1;
  return {
    kind: "fly",
    glyph,
    x: dir === 1 ? -size : w + size,
    y: h * (0.1 + s.rand() * 0.5),
    vx: dir * (speed * (0.7 + s.rand() * 0.6)),
    vy: 0,
    size,
    rot: 0,
    vr: 0,
    age: 0,
    ttl: 30_000,
    phase: s.rand() * 6.28,
  };
}

function burst(s: SpawnState, x: number, y: number): Particle[] {
  const hue = Math.floor(s.rand() * 360);
  const out: Particle[] = [];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const sp = 90 + s.rand() * 60;
    out.push({ kind: "firework", glyph: "•", x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, size: 14, rot: 0, vr: 0, age: 0, ttl: 1400, phase: 0, hue });
  }
  return out;
}

const EFFECTS: Record<string, EffectDef> = {
  christmas: {
    duration: 18_000,
    spawn(s, w, h) {
      const out: Particle[] = [];
      const n = rate(s, "snow", s.snowy ? 60 : 18);
      for (let i = 0; i < n; i++) out.push(flake(s, w, [25, 75]));
      if (s.elapsed >= 3000 && !s.acc.santa) {
        s.acc.santa = 1;
        out.push(santaFlight(s, w, h));
      }
      return out;
    },
  },
  halloween: {
    duration: 12_000,
    spawn(s, w, h) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "bat", 2.5); i < n; i++) out.push(flyer(s, w, h, "🦇", 26 + s.rand() * 14, 160));
      for (let i = 0, n = rate(s, "ghost", 1.2); i < n; i++) out.push(riser(s, w, h, ["👻"]));
      return out;
    },
  },
  valentines: {
    duration: 12_000,
    spawn(s, w, h) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "heart", 6); i < n; i++) out.push(riser(s, w, h, ["❤️", "💕", "💗", "💖"]));
      return out;
    },
  },
  stpatricks: {
    duration: 12_000,
    spawn(s, w) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "clover", 9); i < n; i++) out.push(faller(s, w, ["☘️", "🍀"], [16, 30], [50, 110]));
      return out;
    },
  },
  easter: {
    duration: 12_000,
    spawn(s, w, h) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "egg", 4); i < n; i++) out.push(faller(s, w, ["🥚", "🐣", "🌷"], [16, 28], [60, 120]));
      if (rate(s, "bunny", 0.5) > 0) {
        out.push({
          kind: "hop", glyph: "🐰", x: -40, y: h - 50, vx: 140, vy: 0, size: 38, rot: 0, vr: 0, age: 0, ttl: 30_000, phase: 0,
        });
      }
      return out;
    },
  },
  canadaday: {
    duration: 14_000,
    spawn(s, w, h) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "leaf", 7); i < n; i++) out.push(faller(s, w, ["🍁"], [16, 30], [50, 110]));
      for (let i = 0, n = rate(s, "fw", 0.9); i < n; i++) out.push(...burst(s, w * (0.15 + s.rand() * 0.7), h * (0.1 + s.rand() * 0.35)));
      return out;
    },
  },
  thanksgiving: {
    duration: 12_000,
    spawn(s, w) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "leaf", 9); i < n; i++) out.push(faller(s, w, ["🍂", "🍁", "🍃"], [16, 30], [45, 100]));
      return out;
    },
  },
  // Always-on weather for the season. Gentle on purpose: a few flakes a second, so it never covers the dashboard.
  "snow-ambient": {
    duration: Infinity,
    ambient: true,
    spawn(s, w, h) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "snow", s.snowy ? 12 : 6); i < n; i++) out.push(flake(s, w, [25, 75]));
      // On the 24th and 25th Santa also drops by on his own, about once a minute or two.
      if (isSantaDay(new Date()) && s.elapsed >= (s.acc.nextSanta ?? 15_000)) {
        s.acc.nextSanta = s.elapsed + 60_000 + s.rand() * 60_000;
        out.push(santaFlight(s, w, h));
      }
      return out;
    },
  },
  "leaves-ambient": {
    duration: Infinity,
    ambient: true,
    spawn(s, w) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "leaf", 3); i < n; i++) out.push(faller(s, w, ["🍂", "🍁", "🍃"], [16, 28], [40, 90]));
      return out;
    },
  },
  confetti: {
    duration: 8000,
    spawn(s, w) {
      const out: Particle[] = [];
      for (let i = 0, n = rate(s, "c", 14); i < n; i++) out.push(faller(s, w, ["🎉", "✨", "🎊"], [14, 26], [60, 140]));
      return out;
    },
  },
};

export type PlayResult = "started" | "reduced-motion" | "unknown-effect";

const GLOBAL_KEY = Symbol.for("seasonal-hub-card.overlay");

export class OverlayEngine {
  static get(): OverlayEngine {
    const g = globalThis as unknown as Record<symbol, OverlayEngine | undefined>;
    let e = g[GLOBAL_KEY];
    if (!e) {
      e = new OverlayEngine();
      g[GLOBAL_KEY] = e;
    }
    return e;
  }

  /** test helper */
  static reset(): void {
    const g = globalThis as unknown as Record<symbol, OverlayEngine | undefined>;
    g[GLOBAL_KEY]?.destroy();
    g[GLOBAL_KEY] = undefined;
  }

  particles: Particle[] = [];
  private owners = new Set<object>();
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private raf = 0;
  private last = 0;
  private effect: EffectDef | null = null;
  private opts: OverlayOptions = {};
  private state: SpawnState = { elapsed: 0, dt: 0, snowy: false, rand: Math.random, acc: {} };
  private listening = false;
  rand: () => number = Math.random;

  get running(): boolean {
    return this.effect !== null;
  }

  get canvasElement(): HTMLCanvasElement | null {
    return this.canvas;
  }

  acquire(owner: object): void {
    this.owners.add(owner);
  }

  /** The last owner leaving tears everything down. */
  release(owner: object): void {
    this.owners.delete(owner);
    if (this.owners.size === 0) this.destroy();
  }

  static reducedMotion(): boolean {
    try {
      return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  }

  static has(id: string): boolean {
    return Object.prototype.hasOwnProperty.call(EFFECTS, id);
  }

  play(id: string, opts: OverlayOptions = {}): PlayResult {
    if (OverlayEngine.reducedMotion()) return "reduced-motion";
    const key = OverlayEngine.has(id) ? id : "confetti";
    const eff = EFFECTS[key];
    if (!eff) return "unknown-effect";
    this.stopEffect();
    this.effect = eff;
    this.opts = opts;
    this.state = { elapsed: 0, dt: 0, snowy: opts.snowy === true, rand: this.rand, acc: {} };
    this.ensureCanvas();
    this.attach();
    this.last = 0;
    this.schedule();
    return "started";
  }

  stop(): void {
    this.ambientId = null;
    this.stopEffect();
    this.particles = [];
    this.clear();
  }

  private ambientId: string | null = null;
  private ambientOpts: OverlayOptions = {};

  /** The id of the ambient effect that is switched on, or null. */
  get ambient(): string | null {
    return this.ambientId;
  }

  /**
   * Keeps a gentle seasonal effect running (snow, falling leaves) until it is switched off with
   * null. Safe to call again and again with the same id, as every card on the page does. A
   * one-off egg still plays over it and the ambient effect carries on afterwards.
   */
  setAmbient(id: string | null, opts: OverlayOptions = {}): PlayResult {
    if (id !== null && !EFFECTS[id]?.ambient) return "unknown-effect";
    this.ambientOpts = opts;
    if (id === this.ambientId) {
      if (this.effect?.ambient) this.state.snowy = opts.snowy === true;
      return id === null || this.effect || OverlayEngine.reducedMotion() ? "started" : this.startAmbient();
    }
    this.ambientId = id;
    if (id === null) {
      // Let the flakes already in the air finish falling, but spawn no more.
      if (this.effect?.ambient) this.effect = null;
      return "started";
    }
    if (OverlayEngine.reducedMotion()) return "reduced-motion";
    if (this.effect && !this.effect.ambient) return "started"; // an egg is playing; ambient resumes after it
    return this.startAmbient();
  }

  private startAmbient(): PlayResult {
    const eff = this.ambientId ? EFFECTS[this.ambientId] : undefined;
    if (!eff || OverlayEngine.reducedMotion()) return "reduced-motion";
    this.effect = eff;
    this.opts = this.ambientOpts;
    this.state = { elapsed: 0, dt: 0, snowy: this.ambientOpts.snowy === true, rand: this.rand, acc: {} };
    this.ensureCanvas();
    this.attach();
    this.last = 0;
    this.schedule();
    return "started";
  }

  private stopEffect(): void {
    this.effect = null;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private onVisibility = (): void => {
    if (document.hidden) {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else if (this.effect || this.particles.length) {
      this.last = 0; // do not simulate the time we were hidden
      this.schedule();
    }
  };

  private onResize = (): void => this.sizeCanvas();

  private attach(): void {
    if (this.listening) return;
    this.listening = true;
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("resize", this.onResize);
  }

  private detach(): void {
    if (!this.listening) return;
    this.listening = false;
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("resize", this.onResize);
  }

  private ensureCanvas(): void {
    if (this.canvas) return;
    const c = document.createElement("canvas");
    c.setAttribute("aria-hidden", "true");
    c.dataset.seasonalHubOverlay = "1";
    const st = c.style;
    st.position = "fixed";
    st.left = "0";
    st.top = "0";
    st.width = "100vw";
    st.height = "100vh";
    st.pointerEvents = "none";
    st.zIndex = "2147483000";
    document.body.appendChild(c);
    this.canvas = c;
    try {
      this.ctx = c.getContext("2d");
    } catch {
      this.ctx = null; // no canvas support: simulate only
    }
    this.sizeCanvas();
  }

  private sizeCanvas(): void {
    if (!this.canvas) return;
    this.canvas.width = Math.max(1, window.innerWidth || 800);
    this.canvas.height = Math.max(1, window.innerHeight || 600);
  }

  private schedule(): void {
    if (this.raf || (typeof document !== "undefined" && document.hidden)) return;
    this.raf = requestAnimationFrame((ts) => {
      this.raf = 0;
      const dt = this.last ? Math.min(100, ts - this.last) : 16;
      this.last = ts;
      this.step(dt);
      if (this.effect || this.particles.length) this.schedule();
    });
  }

  /** Advance the simulation by dt ms. Public so tests can drive it without rAF. */
  step(dt: number): void {
    const w = this.canvas?.width ?? 800;
    const h = this.canvas?.height ?? 600;
    const eff = this.effect;
    if (eff) {
      this.state.dt = dt;
      this.state.elapsed += dt;
      if (this.state.elapsed >= eff.duration) {
        this.effect = null;
        // A one-off egg is over: the season's ambient effect carries on.
        if (this.ambientId && !eff.ambient) this.startAmbient();
      } else {
        for (const p of eff.spawn(this.state, w, h)) {
          if (this.particles.length >= MAX_PARTICLES) break;
          this.particles.push(p);
        }
      }
    }
    const sec = dt / 1000;
    for (const p of this.particles) {
      p.age += dt;
      p.phase += sec * 2;
      switch (p.kind) {
        case "fall":
          p.x += (p.vx + Math.sin(p.phase) * 20) * sec;
          p.y += p.vy * sec;
          p.rot += p.vr * sec;
          break;
        case "rise":
          p.x += Math.sin(p.phase) * 25 * sec;
          p.y += p.vy * sec;
          break;
        case "fly":
          p.x += p.vx * sec;
          p.y += Math.sin(p.phase * 2) * 40 * sec;
          break;
        case "hop":
          p.x += p.vx * sec;
          p.y = h - 50 - Math.abs(Math.sin(p.phase * 1.5)) * 50;
          break;
        case "santa":
          p.x += p.vx * sec;
          p.y += Math.sin(p.phase) * 15 * sec;
          break;
        case "flake":
          p.x += (p.vx + Math.sin(p.phase) * 14) * sec;
          p.y += p.vy * sec;
          break;
        case "firework":
          p.x += p.vx * sec;
          p.y += p.vy * sec;
          p.vy += 60 * sec; // gravity
          break;
      }
    }
    this.particles = this.particles.filter((p) => p.age < p.ttl && p.x > (p.kind === "santa" ? -420 : -120) && p.x < w + 120 && p.y > -120 && p.y < h + 120);
    this.draw(w, h);
  }

  private clear(): void {
    if (this.ctx && this.canvas) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private draw(w: number, h: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    for (const p of this.particles) {
      ctx.save();
      ctx.translate(p.x, p.y);
      if (p.rot) ctx.rotate(p.rot);
      if (p.kind === "firework") {
        ctx.globalAlpha = Math.max(0, 1 - p.age / p.ttl);
        ctx.fillStyle = `hsl(${p.hue ?? 0}, 90%, 60%)`;
        ctx.beginPath();
        ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === "flake") {
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        ctx.strokeStyle = "rgba(110,130,160,0.35)";
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.arc(0, 0, p.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (p.kind === "santa") {
        drawSanta(ctx, 0, Math.sin(p.x / 70) * 14 * p.size, p.size, p.age);
      } else {
        ctx.font = `${Math.round(p.size)}px sans-serif`;
        ctx.textBaseline = "middle";
        ctx.fillText(p.kind === "fall" && this.opts.glyph ? this.opts.glyph : p.glyph, 0, 0);
      }
      ctx.restore();
    }
    // Finished: drop the canvas pixels (and the canvas itself on the next play/teardown).
    if (!this.effect && this.particles.length === 0) this.clear();
  }

  destroy(): void {
    this.ambientId = null;
    this.stopEffect();
    this.particles = [];
    this.detach();
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
    this.owners.clear();
  }
}

/** Weather states that count as "snowy" for the heavier Christmas snow. */
export function isSnowy(state: string | undefined): boolean {
  return state === "snowy" || state === "snowy-rainy";
}
