/**
 * Readable text on a coloured background. The card can use a holiday's colour as its background, and the
 * text on it must stay easy to read whatever the colour is, so the colour is nudged until the text reaches
 * the AAA contrast ratio (7:1) when the plain colour does not already.
 */

export const TARGET_CONTRAST = 7;
const LIGHT = "#ffffff";
const DARK = "#111111";

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (c: [number, number, number]): string => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

/** WCAG relative luminance of a #rrggbb colour. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two #rrggbb colours, from 1 (identical) to 21 (black on white). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mix(hex: string, toward: string, amount: number): string {
  const a = rgb(hex);
  const b = rgb(toward);
  return toHex([a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount]);
}

/**
 * The background to use for a holiday colour and the text colour to put on it. The text is white or near
 * black, whichever reads better. If even that is below the target, the background moves toward black (for
 * white text) or white (for dark text) a little at a time until it passes.
 */
export function readableOn(bg: string): { bg: string; fg: string } {
  let c = /^#[0-9a-fA-F]{6}$/.test(bg) ? bg.toLowerCase() : "#808080";
  for (let i = 0; i < 40; i++) {
    const w = contrastRatio(c, LIGHT);
    const k = contrastRatio(c, DARK);
    const useLight = w >= k;
    if ((useLight ? w : k) >= TARGET_CONTRAST) return { bg: c, fg: useLight ? LIGHT : DARK };
    c = mix(c, useLight ? "#000000" : "#ffffff", 0.06);
  }
  return { bg: c, fg: contrastRatio(c, LIGHT) >= contrastRatio(c, DARK) ? LIGHT : DARK };
}
