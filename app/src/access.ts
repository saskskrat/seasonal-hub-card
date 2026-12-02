import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACCESS_MODES, type AccessMode, deriveKey, MAX_PASSWORD, proofFor, randomHex, sameProof } from "../../src/access";

/** Wrong answers in a row before the app stops listening for a while, and for how long. */
export const MAX_MISSES = 5;
export const LOCKOUT_MS = 60_000;
const NONCE_LIFE_MS = 5 * 60_000;
const NONCE_FRESH_MS = 2 * 60_000;
const MAX_NONCES = 20;
const MAX_RESULTS = 8;

export interface CommandResult {
  req: string;
  ok: boolean;
  message: string;
  /** A wrong password, so the card can ask for it again. */
  wrong?: boolean;
}

interface Saved {
  mode: AccessMode;
  salt: string;
  key: string;
}

/**
 * Who may run a holiday. Admins only is the default and needs nothing here. The other two modes are
 * reached through a script the app creates, because only HA admins may fire an event themselves.
 * The password is kept as a derived key in its own file, never in the configuration the panel reads.
 */
export class Access {
  private readonly path: string;
  mode: AccessMode = "admin";
  salt = "";
  private key = "";
  private nonces: Array<{ id: string; at: number }> = [];
  private misses = 0;
  private lockedUntil = 0;
  results: CommandResult[] = [];

  constructor(dir: string, private readonly clock: () => number = Date.now) {
    this.path = join(dir, "access.json");
    try {
      if (existsSync(this.path)) {
        const r = JSON.parse(readFileSync(this.path, "utf8")) as Partial<Saved>;
        if (r.mode && ACCESS_MODES.includes(r.mode)) this.mode = r.mode;
        if (typeof r.salt === "string") this.salt = r.salt;
        if (typeof r.key === "string") this.key = r.key;
      }
    } catch {
      /* a damaged file means admins only, the safe default */
    }
    // A password mode with no password would let anyone in. Fall back to the safe default.
    if (this.mode === "password" && !this.key) this.mode = "admin";
  }

  get hasPassword(): boolean {
    return this.key !== "";
  }

  /** Saves the mode and, when given, a new password (or removes it). Throws a plain message on a bad request. */
  save(input: { mode?: unknown; password?: unknown; remove_password?: unknown }): void {
    const mode = input.mode;
    if (typeof mode !== "string" || !ACCESS_MODES.includes(mode as AccessMode)) throw new Error("mode must be admin, anyone or password");
    if (input.remove_password === true) {
      this.key = "";
      this.salt = "";
    }
    if (input.password !== undefined && input.password !== null && input.password !== "") {
      if (typeof input.password !== "string" || input.password.length > MAX_PASSWORD) throw new Error(`the password must be text of at most ${MAX_PASSWORD} characters`);
      this.salt = randomHex(12);
      this.key = deriveKey(input.password, this.salt);
      this.misses = 0;
      this.lockedUntil = 0;
      this.nonces = [];
    }
    if (mode === "password" && !this.key) throw new Error("set a password first");
    this.mode = mode as AccessMode;
    mkdirSync(this.path.replace(/[\\/][^\\/]*$/, ""), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ mode: this.mode, salt: this.salt, key: this.key } satisfies Saved));
    renameSync(tmp, this.path);
  }

  /** The one-time number cards use. It stays the same until it is used or goes stale. */
  currentNonce(): string {
    const now = this.clock();
    this.nonces = this.nonces.filter((n) => now - n.at < NONCE_LIFE_MS);
    const last = this.nonces[this.nonces.length - 1];
    if (last && now - last.at < NONCE_FRESH_MS) return last.id;
    const id = randomHex(8);
    this.nonces.push({ id, at: now });
    if (this.nonces.length > MAX_NONCES) this.nonces.shift();
    return id;
  }

  /** What the cards may know. The salt and the number are public; the key never leaves the app. */
  publicView(): { mode: AccessMode; salt?: string; nonce?: string } {
    if (this.mode !== "password") return { mode: this.mode };
    return { mode: this.mode, salt: this.salt, nonce: this.currentNonce() };
  }

  /**
   * Decides a command that arrived through the script. Admin-direct events never come here: HA
   * already limits who can fire them.
   */
  check(data: Record<string, unknown>): { ok: boolean; message: string; wrong?: boolean } {
    const now = this.clock();
    if (this.mode === "admin") return { ok: false, message: "Only admins can run holidays." };
    if (this.mode === "anyone") return { ok: true, message: "" };
    if (now < this.lockedUntil) return { ok: false, message: "Too many wrong tries. Wait a minute." };
    const nonce = typeof data.nonce === "string" ? data.nonce : "";
    const proof = typeof data.proof === "string" ? data.proof : "";
    const holiday = typeof data.holiday === "string" ? data.holiday : "";
    const action = typeof data.action === "string" ? data.action : "";
    const at = this.nonces.findIndex((n) => n.id === nonce && now - n.at < NONCE_LIFE_MS);
    // An old or unknown number is not a wrong password: say try again, and do not count it.
    if (at < 0) return { ok: false, message: "That took too long. Try again." };
    this.nonces.splice(at, 1);
    if (!proof || !sameProof(proofFor(this.key, nonce, holiday, action), proof)) {
      this.misses++;
      if (this.misses >= MAX_MISSES) {
        this.lockedUntil = now + LOCKOUT_MS;
        this.misses = 0;
        return { ok: false, message: "Too many wrong tries. Wait a minute." };
      }
      return { ok: false, message: "Wrong password.", wrong: true };
    }
    this.misses = 0;
    return { ok: true, message: "" };
  }

  note(r: CommandResult): void {
    this.results.push(r);
    if (this.results.length > MAX_RESULTS) this.results.shift();
  }
}

/** The script non-admins call. It only forwards a request to the app, which makes every decision. */
export function runScriptConfig(): Record<string, unknown> {
  const field = (name: string, example: string): Record<string, unknown> => ({ name, description: name, example });
  const fwd = (k: string): string => `{{ ${k} | default('') }}`;
  return {
    alias: "Seasonal Hub (cards)",
    description: "Made and kept by the Seasonal Hub app so its dashboard cards work for people who are not admins. Do not edit; the app replaces it.",
    icon: "mdi:calendar-star",
    mode: "parallel",
    max: 10,
    fields: { holiday: field("holiday", "christmas"), action: field("action", "activate"), nonce: field("nonce", ""), proof: field("proof", ""), req: field("req", "") },
    sequence: [{ event: "seasonal_hub_command", event_data: { holiday: fwd("holiday"), action: fwd("action"), nonce: fwd("nonce"), proof: fwd("proof"), req: fwd("req"), via: "script" } }],
  };
}
