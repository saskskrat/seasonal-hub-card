/**
 * Text helpers shared by config loading, plans and the generated YAML.
 *
 * Template safety: Home Assistant renders `{{ }}`, `{% %}` and `{# #}` in the data of an
 * action and in an automation's own text fields, so a user string that carries a brace can
 * make Home Assistant evaluate it. The card therefore never lets a brace through in any
 * string that reaches a service call or generated YAML. Names and similar display text have
 * their braces removed; values that must stay exact (a playlist URI) are rejected instead.
 */

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Remove unpaired UTF-16 surrogates (they cannot be encoded as UTF-8 and break JSON/YAML consumers). */
export function stripLoneSurrogates(s: string): string {
  return s.replace(LONE_SURROGATE, "");
}

/** Cut to at most `max` code points (never in the middle of an emoji) and drop lone surrogates. */
export function clip(s: string, max: number): string {
  return [...stripLoneSurrogates(s)].slice(0, max).join("");
}

/** Remove every brace, which neutralises `{{`, `{%` and `{#` in one go. */
export function stripBraces(s: string): string {
  return s.replace(/[{}]/g, "");
}

export function hasBraces(v: unknown): boolean {
  if (typeof v === "string") return /[{}]/.test(v);
  if (Array.isArray(v)) return v.some(hasBraces);
  if (typeof v === "object" && v !== null) return Object.entries(v).some(([k, x]) => hasBraces(k) || hasBraces(x));
  return false;
}
