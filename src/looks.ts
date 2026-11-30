import type { DeviceCfg, HolidayCfg } from "./types";

/**
 * Holiday looks. Each holiday has a preset look (colour, brightness and the effect names that
 * suit it). A device set to "Holiday look" gets that look, adapted to what the light can do:
 * a plain on/off light is simply turned on, a dimmable one also gets the brightness, a colour
 * one the colour, and a light that offers a matching effect gets that effect instead of a colour.
 * Anything a device sets itself wins over the look.
 */

export interface Look {
  color: string;
  brightness: number;
  /** Effect names to look for, best first. Matched without regard to case, then as a substring. */
  effects: string[];
  noEffect: boolean;
}

export interface LightCaps {
  colour: boolean;
  dimmable: boolean;
  effects: string[];
}

const BUILTIN_LOOKS: Record<string, Omit<Look, "noEffect">> = {
  halloween: { color: "#ff6a00", brightness: 70, effects: ["halloween", "spooky", "fire", "candlelight"] },
  christmas: { color: "#d62828", brightness: 75, effects: ["christmas", "candy", "holiday", "carnival"] },
  valentines: { color: "#ff3d7f", brightness: 60, effects: ["valentine", "romantic", "romance", "love"] },
  stpatricks: { color: "#1fbf4a", brightness: 75, effects: ["patrick", "clover", "forest"] },
  easter: { color: "#b9a3ff", brightness: 75, effects: ["easter", "spring", "flower field", "flower"] },
  canadaday: { color: "#e5251d", brightness: 80, effects: ["canada", "fireworks", "firework"] },
  thanksgiving: { color: "#e08a1e", brightness: 70, effects: ["thanksgiving", "harvest", "autumn", "fall", "sunset glow"] },
};

const FALLBACK = { color: "#ffb347", brightness: 80, effects: [] as string[] };

export function builtinLookFor(id: string): Omit<Look, "noEffect"> {
  return BUILTIN_LOOKS[id] ?? FALLBACK;
}

/** The look a holiday really uses: its own settings over the built-in preset. */
export function holidayLook(h: Pick<HolidayCfg, "id" | "look">): Look {
  const base = builtinLookFor(h.id);
  const o = h.look;
  return {
    color: o?.color ?? base.color,
    brightness: o?.brightness ?? base.brightness,
    effects: o?.effect ? [o.effect] : base.effects,
    noEffect: o?.no_effect === true,
  };
}

export function pickEffect(hints: readonly string[], offered: readonly string[]): string | undefined {
  const low = offered.map((x) => x.toLowerCase());
  for (const hint of hints) {
    const h = hint.toLowerCase();
    let i = low.indexOf(h);
    if (i < 0) i = low.findIndex((x) => x.includes(h));
    if (i >= 0) return offered[i];
  }
  return undefined;
}

const COLOUR_MODES = new Set(["hs", "xy", "rgb", "rgbw", "rgbww"]);

/** What a light can do, from the attributes Home Assistant reports for it. */
export function lightCaps(attrs: Record<string, unknown> | undefined): LightCaps {
  if (!attrs) return { colour: true, dimmable: true, effects: [] };
  const modes = Array.isArray(attrs.supported_color_modes) ? attrs.supported_color_modes.filter((m): m is string => typeof m === "string") : [];
  const effects = Array.isArray(attrs.effect_list) ? attrs.effect_list.filter((e): e is string => typeof e === "string").slice(0, 200) : [];
  return {
    colour: modes.some((m) => COLOUR_MODES.has(m)),
    dimmable: modes.length === 0 ? true : modes.some((m) => m !== "onoff"),
    effects,
  };
}

/** A device set to "look" becomes a plain "on" with the values that suit this holiday and this light. */
export function resolveDevice(h: Pick<HolidayCfg, "id" | "look">, d: DeviceCfg, caps?: LightCaps): DeviceCfg {
  if (d.behavior !== "look") return d;
  const out: DeviceCfg = { entity: d.entity, behavior: "on" };
  if (!d.entity.startsWith("light.")) return out;
  const look = holidayLook(h);
  const c = caps ?? { colour: true, dimmable: true, effects: [] };
  const effect = d.effect ?? (look.noEffect ? undefined : pickEffect(look.effects, c.effects));
  if (effect) out.effect = effect;
  // An effect brings its own colours; send the preset colour only when nothing took over.
  const colour = d.color ?? (effect ? undefined : look.color);
  if (c.colour && colour) out.color = colour;
  const brightness = d.brightness ?? look.brightness;
  if (c.dimmable) out.brightness = brightness;
  return out;
}

/** The holiday as it will run now, with every "look" device resolved against the lights' real abilities. */
export function applyLooks(h: HolidayCfg, attrsOf: (entity: string) => Record<string, unknown> | undefined): HolidayCfg {
  if (!h.devices.some((d) => d.behavior === "look")) return h;
  return { ...h, devices: h.devices.map((d) => resolveDevice(h, d, d.entity.startsWith("light.") ? lightCaps(attrsOf(d.entity)) : undefined)) };
}

/** Scenes whose name suggests this holiday, for the panel's "suggested" list. */
export function suggestScenes(h: Pick<HolidayCfg, "id" | "name">, scenes: ReadonlyArray<{ entity_id: string; name: string }>): Array<{ entity_id: string; name: string }> {
  const words = [h.name, h.id, ...builtinLookFor(h.id).effects.slice(0, 1)]
    .map((w) => w.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim())
    .filter((w) => w.length >= 4);
  return scenes.filter((s) => {
    const text = `${s.name} ${s.entity_id}`.toLowerCase();
    return words.some((w) => text.includes(w));
  });
}
