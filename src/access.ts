/**
 * Who may run a holiday, and the simple password that can guard it.
 *
 * Shared by the card and the app so both sides compute the same thing. SHA-256 is written out here
 * on purpose: the browser's own crypto is missing on a plain http address (a tablet on the local
 * network), and the card must work there too.
 *
 * The password is a house-guest gate, not strong security. The card never sends it: it sends a
 * proof built from the password, a one-time number the app published, and what is being asked.
 */

export type AccessMode = "admin" | "anyone" | "password";
export const ACCESS_MODES: readonly AccessMode[] = ["admin", "anyone", "password"];
/** The script the app creates so a non-admin can send a command (only HA admins can fire events). */
export const RUN_SCRIPT = "seasonal_hub_run";
export const MAX_PASSWORD = 64;
const ROUNDS = 5000;

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/** SHA-256 of a UTF-8 string, as lowercase hex. */
export function sha256(text: string): string {
  const data = new TextEncoder().encode(text);
  const len = data.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((len * 8) / 0x100000000));
  view.setUint32(padded.length - 4, (len * 8) >>> 0);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15] as number;
      const b = w[i - 2] as number;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = ((w[i - 16] as number) + s0 + (w[i - 7] as number) + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = H as unknown as number[] as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + (K[i] as number) + (w[i] as number)) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = ((H[0] as number) + a) | 0; H[1] = ((H[1] as number) + b) | 0; H[2] = ((H[2] as number) + c) | 0; H[3] = ((H[3] as number) + d) | 0;
    H[4] = ((H[4] as number) + e) | 0; H[5] = ((H[5] as number) + f) | 0; H[6] = ((H[6] as number) + g) | 0; H[7] = ((H[7] as number) + hh) | 0;
  }
  return [...H].map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

/** What the app keeps instead of the password, and what the card works out from what the person types. */
export function deriveKey(password: string, salt: string): string {
  let k = sha256(`${salt}:${password}`);
  for (let i = 0; i < ROUNDS; i++) k = sha256(`${k}:${salt}`);
  return k;
}

/** The proof for one request: tied to the one-time number and to exactly what is asked. */
export function proofFor(key: string, nonce: string, holiday: string, action: string): string {
  return sha256(`${key}|${nonce}|${holiday}|${action}`);
}

/** Compares two hex strings without stopping at the first difference. */
export function sameProof(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((x) => x.toString(16).padStart(2, "0")).join("");
}
