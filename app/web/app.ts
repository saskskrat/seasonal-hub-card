import type { Behavior, CardConfig, DeviceCfg, HolidayCfg, PlaylistCfg, RevertCfg, SpeakerCfg } from "../../src/types";
import { builtinLookFor, holidayLook, pickEffect, resolveDevice, suggestScenes, type LightCaps } from "../../src/looks";
import { emptySettings, inherits, type Inherit, type Section, type Settings } from "../src/layers";
import { COLOR_RE, defaultColor } from "../../src/holidays";
import { allSnippets } from "./cards";

/** Admin panel. Every string goes into the page through textContent, never innerHTML. */

interface PublicHoliday {
  id: string;
  name: string;
  emoji: string;
  enabled: boolean;
  in_season: boolean;
  active: boolean;
  window: string;
  has_music: boolean;
  last: { at: string; action: string; ok: boolean; summary: string } | null;
}
interface RunLine { label: string; ok: boolean; warn?: boolean; message: string }
interface RunResult { summary: string; ok: boolean; results: RunLine[] }
interface Ent { entity_id: string; name: string; caps?: LightCaps }
interface DashInfo { url_path: string | null; title: string }
interface PlacedCard { path: string | null; dashboard: string; view: number; view_title: string; section: number | null; section_title: string | null; card: number; kind: string; fingerprint: string }
interface ViewInfo { index: number; title: string; type: string; sections?: Array<{ index: number; title: string }> }
interface Ambience { snow: boolean; leaves: boolean }
type AccessMode = "admin" | "anyone" | "password";
interface AccessReply { mode?: AccessMode; has_password?: boolean; problem?: string | null }
interface ConfigReply { config: CardConfig; defaults: Settings; inherit: Inherit; ambience?: Ambience; warnings: string[] }

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el) {
      // Some DOM properties are read-only (an input's `list`), and assigning one throws. Fall back to the attribute.
      try {
        (el as unknown as Record<string, unknown>)[k] = v;
      } catch {
        el.setAttribute(k, String(v));
      }
    } else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

async function api<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch(`./api/${path}`, init ? { method: init.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) } : undefined);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `request failed (${res.status})`);
  return data;
}

type Tab = "main" | "holidays" | "cards" | "status";

const S = {
  tab: "main" as Tab,
  connected: false,
  tz: "",
  hols: [] as PublicHoliday[],
  cfg: null as CardConfig | null,
  defaults: emptySettings() as Settings,
  inherit: {} as Inherit,
  ambience: { snow: true, leaves: true } as Ambience,
  /** Who may run a holiday from a dashboard card. Saved on its own, not with the main settings. */
  access: { mode: "admin" as AccessMode, has_password: false, problem: null as string | null },
  accessDraft: "admin" as AccessMode,
  accessPw: "",
  warnings: [] as string[],
  ents: [] as Ent[],
  editing: null as string | null,
  dirty: false,
  notice: null as { text: string; kind: "" | "bad" | "warn" } | null,
  run: null as { id: string; result: RunResult } | null,
  maEntries: [] as Array<{ entry_id: string; title: string }>,
  playlists: [] as Array<{ name: string; uri: string }>,
  search: "",
  placed: null as PlacedCard[] | null,
  removing: null as string | null,
  dash: { list: null as DashInfo[] | null, views: [] as ViewInfo[], path: null as string | null, view: -1, at: "bottom", place: "", width: "", colour: "system", busy: false, undo: null as string | null, note: null as { text: string; bad: boolean } | null },
};

const root = document.getElementById("root") as HTMLElement;

function say(text: string, kind: "" | "bad" | "warn" = ""): void {
  S.notice = { text, kind };
  render();
}

async function loadAccess(): Promise<void> {
  const a = await api<AccessReply>("access").catch(() => ({}) as AccessReply);
  S.access = { mode: a.mode ?? "admin", has_password: a.has_password === true, problem: a.problem ?? null };
  S.accessDraft = S.access.mode;
}

async function saveAccess(removePassword = false): Promise<void> {
  try {
    const body: Record<string, unknown> = { mode: S.accessDraft };
    if (S.accessPw) body.password = S.accessPw;
    if (removePassword) body.remove_password = true;
    await api<AccessReply>("access", { method: "PUT", body });
    S.accessPw = "";
    await loadAccess();
    say(removePassword ? "Password removed." : "Saved who can run holidays.");
  } catch (e) {
    say(e instanceof Error ? e.message : "Could not save.", "bad");
  }
}

/** Who may run a holiday from a dashboard card, and the simple password that can guard it. */
function accessSection(): Node {
  const radio = (mode: AccessMode, label: string, hint: string): Node =>
    h("label", { class: "switch" },
      h("input", { type: "radio", name: "access-mode", checked: S.accessDraft === mode, onchange: () => { S.accessDraft = mode; render(); } }),
      h("span", {}, label, h("span", { class: "hint" }, ` ${hint}`)));
  const pwId = "access-password";
  return h("div", {},
    h("h2", {}, "Who can run holidays from a card"),
    h("p", { class: "hint" }, "This is about the buttons and taps on a dashboard card. Settings and this panel are always for admins."),
    h("div", { role: "radiogroup", "aria-label": "Who can run holidays from a card" },
      radio("admin", "Admins only", "Others see the card but are told only admins can use it."),
      radio("anyone", "Anyone signed in to Home Assistant", "Good for a tablet or a family account."),
      radio("password", "Anyone who knows a password", "A simple password you choose, asked once per page load."),
    ),
    S.accessDraft === "password"
      ? h("div", { class: "row" },
          h("label", { for: pwId }, S.access.has_password ? "New password (leave empty to keep the current one)" : "Choose a password"),
          h("input", { id: pwId, type: "password", autocomplete: "new-password", maxlength: "64", value: S.accessPw, oninput: (e: Event) => { S.accessPw = (e.target as HTMLInputElement).value; } }),
          h("p", { class: "hint" }, "Any password works, no rules. It keeps guests and kids out, not a determined person on your network. Five wrong tries pause it for a minute."))
      : null,
    S.access.problem ? h("p", { class: "hint warn", role: "alert" }, `The app could not set this up in Home Assistant: ${S.access.problem}`) : null,
    h("div", { class: "row" },
      h("button", { class: "btn primary", onclick: () => void saveAccess() }, "Save access"),
      S.access.has_password ? h("button", { class: "btn danger", onclick: () => { if (S.accessDraft === "password") S.accessDraft = "admin"; void saveAccess(true); } }, "Remove password") : null,
    ),
  );
}

async function loadAll(): Promise<void> {
  const [st, cf, en] = await Promise.all([
    api<{ connected: boolean; time_zone: string; holidays: PublicHoliday[] }>("state"),
    api<ConfigReply>("config"),
    api<{ entities: Ent[] }>("entities"),
  ]);
  S.connected = st.connected;
  S.tz = st.time_zone;
  S.hols = st.holidays;
  S.cfg = cf.config;
  S.defaults = cf.defaults;
  S.inherit = cf.inherit;
  S.ambience = cf.ambience ?? { snow: true, leaves: true };
  S.warnings = cf.warnings;
  S.ents = en.entities;
  await loadAccess();
  S.dirty = false;
}

async function save(): Promise<void> {
  if (!S.cfg) return;
  try {
    const r = await api<ConfigReply>("config", { method: "PUT", body: { ...S.cfg, defaults: S.defaults, inherit: S.inherit, ambience: S.ambience } });
    await loadAll();
    say(r.warnings.length ? `Saved. ${r.warnings.length} value(s) were dropped as unsafe or invalid.` : "Saved.", r.warnings.length ? "warn" : "");
  } catch (e) {
    say(e instanceof Error ? e.message : "Save failed", "bad");
  }
}

function touch(): void {
  S.dirty = true;
  render();
}

function holiday(id: string): HolidayCfg | undefined {
  return S.cfg?.holidays.find((x) => x.id === id);
}

function listFor(domains: string[]): Ent[] {
  return S.ents.filter((e) => domains.includes(e.entity_id.split(".")[0] ?? ""));
}

const PICKABLE: Record<string, string[]> = {
  "dl-device": ["light", "switch", "input_boolean", "scene", "script", "input_button"],
  "dl-media": ["media_player"],
  "dl-scene": ["scene"],
  "dl-script": ["script"],
};

/**
 * A searchable entity picker. The browser's own datalist dropdown is unreliable inside Home
 * Assistant's panel frame, so this draws its own list: type to filter by name or id, click to choose.
 */
interface Opt { value: string; label: string; hint?: string }

function picker(value: string, options: () => Opt[], onSet: (v: string) => void, placeholder: string): HTMLElement {
  const input = h("input", { type: "text", value, placeholder, autocomplete: "off", role: "combobox", "aria-autocomplete": "list" });
  const menu = h("div", { class: "menu", role: "listbox", hidden: true });
  const open = (): void => {
    const q = input.value.trim().toLowerCase();
    const hits = options().filter((o) => !q || o.value.toLowerCase().includes(q) || o.label.toLowerCase().includes(q)).slice(0, 60);
    menu.replaceChildren(...(hits.length
      ? hits.map((o) => h("div", {
          class: "opt", role: "option",
          // mousedown, not click: it fires before the input loses focus, so the pick is not lost.
          onmousedown: (ev: Event) => { ev.preventDefault(); input.value = o.value; menu.hidden = true; onSet(o.value); },
        }, h("span", {}, o.label), o.hint ? h("small", {}, o.hint) : null))
      : [h("div", { class: "opt none" }, "No match. You can still type a value.")]));
    menu.hidden = false;
  };
  input.addEventListener("focus", open);
  input.addEventListener("input", open);
  input.addEventListener("blur", () => { menu.hidden = true; });
  input.addEventListener("change", () => onSet(input.value.trim()));
  return h("div", { class: "picker grow" }, input, menu);
}

function entInput(value: string, kind: string, onSet: (v: string) => void, placeholder = "Search or type an entity"): HTMLElement {
  const domains = PICKABLE[kind] ?? [];
  return picker(value, () => listFor(domains).map((e) => ({ value: e.entity_id, label: e.name, hint: e.entity_id })), onSet, placeholder);
}

const capsOf = (entity: string): LightCaps | undefined => S.ents.find((e) => e.entity_id === entity)?.caps;

/** Every effect any of your lights offers, for choosing one for a whole holiday. */
function allEffects(): string[] {
  return [...new Set(S.ents.flatMap((e) => e.caps?.effects ?? []))].sort((a, b) => a.localeCompare(b));
}

/** What a settings block edits: a holiday and the main settings have the same shape for these fields. */
interface Holder {
  devices: DeviceCfg[];
  speakers: SpeakerCfg[];
  playlist?: PlaylistCfg;
  music_on_activate: boolean;
  revert: RevertCfg;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/* ---------- Section editors (shared by Main settings and each holiday) ---------- */

const BEHAVIOR_CHOICES = [
  ["look", "Holiday look (recommended)"],
  ["on", "Turn on"],
  ["off", "Turn off"],
  ["scene", "Activate scene"],
  ["none", "No change"],
] as const;

/** A holiday editor passes itself (it has an id); the Main settings do not, so no single holiday applies. */
const holidayOf = (t: Holder): HolidayCfg | null => ("id" in t ? (t as unknown as HolidayCfg) : null);

/** What a device will do, in words, for this holiday. */
function describeDevice(hol: HolidayCfg | null, d: DeviceCfg): string {
  if (d.behavior !== "look") return d.behavior === "on" ? "turn on" : d.behavior === "off" ? "turn off" : d.behavior === "scene" ? `scene ${d.scene ?? "(none)"}` : "no change";
  if (!hol) return "uses each holiday's own look";
  const r = resolveDevice(hol, d, capsOf(d.entity));
  const parts = [r.effect ? `effect "${r.effect}"` : null, r.color ? `colour ${r.color}` : null, r.brightness !== undefined ? `${r.brightness}% brightness` : null].filter(Boolean);
  return parts.length ? `${parts.join(", ")}` : "turned on";
}

function lightControls(d: DeviceCfg): HTMLElement {
  const caps = capsOf(d.entity);
  return h("div", { class: "row" },
    h("label", {}, "Look"),
    h("input", { type: "color", value: d.color ?? "#ffffff", oninput: (e: Event) => { d.color = (e.target as HTMLInputElement).value; S.dirty = true; } }),
    h("input", { type: "range", min: "1", max: "100", value: String(d.brightness ?? 100), oninput: (e: Event) => { d.brightness = Number((e.target as HTMLInputElement).value); S.dirty = true; } }),
    h("span", { class: "sub" }, "colour and brightness"),
    picker(d.effect ?? "", () => (caps?.effects ?? []).map((x) => ({ value: x, label: x })),
      (v) => { if (v) d.effect = v; else delete d.effect; touch(); }, caps?.effects.length ? "Choose an effect" : "Effect (optional)"),
  );
}

function deviceRow(t: Holder, d: DeviceCfg, i: number): HTMLElement {
  const isLight = d.entity.startsWith("light.");
  const caps = isLight ? capsOf(d.entity) : undefined;
  const hol = holidayOf(t);
  const custom = d.color !== undefined || d.brightness !== undefined || d.effect !== undefined;
  return h("div", { class: "list-item" },
    h("div", { class: "row" },
      entInput(d.entity, "dl-device", (v) => { d.entity = v; touch(); }),
      h("select", { onchange: (e: Event) => { d.behavior = (e.target as HTMLSelectElement).value as Behavior; touch(); } },
        ...BEHAVIOR_CHOICES.map(([v, text]) => h("option", { value: v, selected: d.behavior === v }, text))),
      h("button", { class: "btn danger", title: "Remove", onclick: () => { t.devices.splice(i, 1); touch(); } }, "Remove"),
    ),
    caps ? h("div", { class: "sub" }, `${caps.colour ? "Colour" : caps.dimmable ? "Dimmable" : "On/off only"} light, ${caps.effects.length ? `${caps.effects.length} effects available` : "no effects offered"}.`) : null,
    d.behavior === "scene" ? h("div", { class: "row" }, h("label", {}, "Scene"), entInput(d.scene ?? "", "dl-scene", (v) => { d.scene = v; touch(); })) : null,
    d.behavior === "look" ? h("div", { class: "sub" }, `Will use: ${describeDevice(hol, d)}.`) : null,
    d.behavior === "look" && isLight
      ? h("div", { class: "row" }, h("label", { class: "switch" },
          h("input", { type: "checkbox", checked: custom, onchange: (e: Event) => {
            if (!(e.target as HTMLInputElement).checked) { delete d.color; delete d.brightness; delete d.effect; touch(); return; }
            const r = resolveDevice(hol ?? { id: "", look: undefined }, d, caps);
            d.color = r.color ?? holidayLook(hol ?? { id: "", look: undefined }).color;
            d.brightness = r.brightness ?? 100;
            if (r.effect) d.effect = r.effect;
            touch();
          } }),
          "Set this light's look myself"))
      : null,
    (d.behavior === "on" && isLight) || (d.behavior === "look" && isLight && custom) ? lightControls(d) : null,
  );
}

function devicesEditor(t: Holder): Node[] {
  return [
    h("p", { class: "hint" }, "Before anything changes, the app remembers how each light and switch was, and puts it back when the season ends. A device set to the holiday look gets that holiday's colour, brightness and a matching effect if the light has one."),
    ...t.devices.map((d, i) => deviceRow(t, d, i)),
    h("div", { class: "row" }, h("button", { class: "btn", onclick: () => { t.devices.push({ entity: "", behavior: "look" }); touch(); } }, "+ Add a device")),
  ];
}

/* ---------- Holiday look ---------- */

function lookEditor(hd: HolidayCfg): Node[] {
  return lookRows(hd).filter((n): n is Node => n !== null);
}

function lookRows(hd: HolidayCfg): Array<Node | null> {
  const look = holidayLook(hd);
  const base = builtinLookFor(hd.id);
  const setLook = (patch: Partial<NonNullable<HolidayCfg["look"]>>): void => { hd.look = { ...hd.look, ...patch }; touch(); };
  const matches = S.ents
    .filter((e) => e.caps && e.caps.effects.length)
    .map((e) => ({ e, fx: look.noEffect ? undefined : pickEffect(look.effects, e.caps?.effects ?? []) }))
    .filter((m) => m.fx);
  const scenes = suggestScenes(hd, listFor(["scene"])).filter((s) => !(inherits(hd, S.inherit, "devices") ? S.defaults.devices : hd.devices).some((d) => d.entity === s.entity_id));
  return [
    h("h2", {}, "Holiday look"),
    h("p", { class: "hint" }, "The preset used by every device set to “Holiday look”. Lights that offer a matching effect use it; the rest get this colour and brightness."),
    h("div", { class: "row" },
      h("label", {}, "Colour"),
      h("input", { type: "color", value: look.color, oninput: (e: Event) => { hd.look = { ...hd.look, color: (e.target as HTMLInputElement).value }; S.dirty = true; } }),
      h("input", { type: "range", min: "1", max: "100", value: String(look.brightness), oninput: (e: Event) => { hd.look = { ...hd.look, brightness: Number((e.target as HTMLInputElement).value) }; S.dirty = true; } }),
      h("span", { class: "sub" }, "brightness"),
      hd.look ? h("button", { class: "btn", onclick: () => { delete hd.look; touch(); } }, "Reset to the preset") : null,
    ),
    h("div", { class: "row" },
      h("label", {}, "Effect"),
      picker(hd.look?.effect ?? "", () => allEffects().map((x) => ({ value: x, label: x })),
        (v) => { const l = { ...hd.look }; if (v) l.effect = v; else delete l.effect; if (Object.keys(l).length) hd.look = l; else delete hd.look; touch(); },
        base.effects.length ? `Automatic: looks for ${base.effects.slice(0, 3).join(", ")}…` : "Automatic (none for this holiday)"),
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: look.noEffect, onchange: (e: Event) => setLook({ no_effect: (e.target as HTMLInputElement).checked }) }), "Never use an effect"),
    ),
    matches.length
      ? h("p", { class: "hint" }, `Found in your home: ${matches.slice(0, 6).map((m) => `${m.e.name} → ${m.fx}`).join("; ")}${matches.length > 6 ? `; and ${matches.length - 6} more` : ""}.`)
      : h("p", { class: "hint" }, look.noEffect ? "Effects are off for this holiday." : "None of your lights offers an effect that matches this holiday, so they will use the colour above."),
    scenes.length
      ? h("div", { class: "row" }, h("label", {}, "Scenes found"),
          ...scenes.slice(0, 6).map((s) => h("button", { class: "btn", title: s.entity_id, onclick: () => {
            if (inherits(hd, S.inherit, "devices")) setInherit(hd, "devices", false);
            hd.devices.push({ entity: s.entity_id, behavior: "on" });
            touch();
          } }, `+ ${s.name}`)))
      : null,
  ];
}

function speakerRow(t: Holder, s: SpeakerCfg, i: number): HTMLElement {
  return h("div", { class: "list-item" },
    h("div", { class: "row" },
      entInput(s.entity, "dl-media", (v) => { s.entity = v; touch(); }, "Pick a speaker"),
      h("button", { class: "btn danger", onclick: () => { t.speakers.splice(i, 1); touch(); } }, "Remove"),
    ),
    h("div", { class: "row" },
      h("label", {}, "Volume"),
      h("input", { type: "range", min: "0", max: "100", value: String(s.volume ?? 30), oninput: (e: Event) => { s.volume = Number((e.target as HTMLInputElement).value); S.dirty = true; } }),
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: s.shuffle === true, onchange: (e: Event) => { s.shuffle = (e.target as HTMLInputElement).checked; touch(); } }), "Shuffle"),
    ),
  );
}

async function loadPlaylists(): Promise<void> {
  try {
    const entry = S.cfg?.music_assistant_entry ?? "";
    const q = S.search.trim();
    S.playlists = (await api<{ playlists: Array<{ name: string; uri: string }> }>(`music/playlists?entry=${encodeURIComponent(entry)}${q ? `&q=${encodeURIComponent(q)}` : ""}`)).playlists;
    if (S.playlists.length === 0) S.notice = { text: q ? `No playlists match "${q}".` : "No playlists found.", kind: "warn" };
    render();
  } catch (e) {
    say(e instanceof Error ? e.message : "Could not load playlists", "bad");
  }
}

function musicEditor(t: Holder): Node[] {
  return [
    h("div", { class: "row" },
      h("label", {}, "Music Assistant"),
      h("select", { onchange: (e: Event) => {
        if (!S.cfg) return;
        const v = (e.target as HTMLSelectElement).value;
        if (v) S.cfg.music_assistant_entry = v; else delete S.cfg.music_assistant_entry;
        touch();
      } },
        h("option", { value: "" }, S.maEntries.length ? "Choose an instance" : "None found (press Find instances)"),
        ...S.maEntries.map((m) => h("option", { value: m.entry_id, selected: S.cfg?.music_assistant_entry === m.entry_id }, m.title))),
      h("button", { class: "btn", onclick: async () => { S.maEntries = (await api<{ entries: Array<{ entry_id: string; title: string }> }>("music/entries")).entries; render(); } }, "Find instances"),
    ),
    h("div", { class: "row" },
      h("label", {}, "Playlist"),
      h("span", { class: "grow" }, t.playlist?.name ?? t.playlist?.uri ?? "None chosen"),
      t.playlist ? h("button", { class: "btn", onclick: () => { delete t.playlist; touch(); } }, "Clear") : null,
    ),
    h("div", { class: "row" },
      h("label", {}, "Find a playlist"),
      h("input", { type: "search", class: "grow", placeholder: "Search your library (blank lists the first 100)", value: S.search,
        onchange: (e: Event) => { S.search = (e.target as HTMLInputElement).value; },
        onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === "Enter") { S.search = (e.target as HTMLInputElement).value; void loadPlaylists(); } } }),
      h("button", { class: "btn", onclick: () => void loadPlaylists() }, "Search"),
      S.playlists.length ? h("select", { onchange: (e: Event) => { const p = S.playlists[Number((e.target as HTMLSelectElement).value)]; if (p) { t.playlist = { uri: p.uri, name: p.name }; touch(); } } },
        h("option", { value: "" }, `Choose from ${S.playlists.length}…`), ...S.playlists.map((p, i) => h("option", { value: String(i) }, p.name || p.uri))) : null,
    ),
    ...t.speakers.map((s, i) => speakerRow(t, s, i)),
    h("div", { class: "row" },
      h("button", { class: "btn", onclick: () => { t.speakers.push({ entity: "", volume: 30 }); touch(); } }, "+ Add a speaker"),
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: t.music_on_activate, onchange: (e: Event) => { t.music_on_activate = (e.target as HTMLInputElement).checked; touch(); } }), "Start music when the season starts"),
    ),
  ];
}

function revertEditor(t: Holder): Node[] {
  return [h("div", { class: "row" },
    h("label", {}, "Put things back by"),
    h("select", { onchange: (e: Event) => { t.revert.mode = (e.target as HTMLSelectElement).value as RevertCfg["mode"]; touch(); } },
      ...([["snapshot", "Restoring how they were"], ["script", "Running a script"], ["none", "Doing nothing"]] as const).map(([v, text]) => h("option", { value: v, selected: t.revert.mode === v }, text))),
    t.revert.mode === "script" ? entInput(t.revert.script ?? "", "dl-script", (v) => { t.revert.script = v; touch(); }, "script.entity") : null,
    h("label", { class: "switch" }, h("input", { type: "checkbox", checked: t.revert.stop_music, onchange: (e: Event) => { t.revert.stop_music = (e.target as HTMLInputElement).checked; touch(); } }), "Stop the music"),
  )];
}

const SECTION_EDITORS: Record<Section, { title: string; editor: (t: Holder) => Node[]; summary: (t: Holder) => string }> = {
  devices: {
    title: "Lights and devices",
    editor: devicesEditor,
    summary: (t) => (t.devices.length ? t.devices.map((d) => `${d.entity || "(empty)"} → ${d.behavior === "look" ? "holiday look" : d.behavior}`).join(", ") : "no devices yet"),
  },
  music: {
    title: "Music",
    editor: musicEditor,
    summary: (t) => `${t.speakers.length} speaker(s), ${t.playlist?.name ?? (t.playlist ? "a playlist" : "no playlist")}${t.music_on_activate ? ", starts with the season" : ""}`,
  },
  revert: {
    title: "When the season ends",
    editor: revertEditor,
    summary: (t) => ({ snapshot: "restore how things were", script: `run ${t.revert.script ?? "a script"}`, none: "do nothing" })[t.revert.mode] + (t.revert.stop_music ? ", stop the music" : ""),
  },
};

/** Turn "use the main settings" on or off for one section of one holiday. Going to "own" starts from a copy of the main ones. */
function setInherit(hd: HolidayCfg, s: Section, on: boolean): void {
  S.inherit[hd.id] = { ...S.inherit[hd.id], [s]: on };
  if (!on) {
    if (s === "devices" && hd.devices.length === 0) hd.devices = clone(S.defaults.devices);
    if (s === "music" && hd.speakers.length === 0 && !hd.playlist) {
      hd.speakers = clone(S.defaults.speakers);
      hd.music_on_activate = S.defaults.music_on_activate;
      if (S.defaults.playlist) hd.playlist = clone(S.defaults.playlist);
    }
    if (s === "revert") hd.revert = clone(S.defaults.revert);
  }
  touch();
}

/* ---------- Main settings tab ---------- */

function mainTab(): Node {
  const d = S.defaults;
  return h("div", {},
    h("p", { class: "hint" }, "Set things up once here. Every holiday uses these unless you open it and choose to customise a section."),
    ...(["devices", "music", "revert"] as Section[]).flatMap((s) => [h("h2", {}, SECTION_EDITORS[s].title), ...SECTION_EDITORS[s].editor(d)]),
    h("h2", {}, "Ambience"),
    h("p", { class: "hint" }, "Gentle falling snow or leaves on any dashboard that shows a Seasonal Hub card, only while the season lasts. A card can opt out with ambience: false. Anyone who has asked their device to reduce motion sees none."),
    h("div", { class: "row" },
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: S.ambience.snow, onchange: (e: Event) => { S.ambience.snow = (e.target as HTMLInputElement).checked; touch(); } }), "Falling snow while Christmas is in season"),
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: S.ambience.leaves, onchange: (e: Event) => { S.ambience.leaves = (e.target as HTMLInputElement).checked; touch(); } }), "Falling leaves in September, October and November"),
    ),
    h("p", { class: "hint" }, "A device set to “Holiday look” gets each holiday's own colour, brightness and effect, so one list of devices dresses every season differently. Open a holiday to change its look."),
    accessSection(),
  );
}

/* ---------- Holidays tab ---------- */

function tile(p: PublicHoliday): HTMLElement {
  return h(
    "button",
    { class: `card tile${p.enabled ? "" : " off"}`, onclick: () => { S.editing = p.id; S.run = null; render(); } },
    h("span", { class: "big" }, p.emoji),
    h("h3", {}, p.name),
    h("span", { class: "sub" }, p.window),
    h("span", { class: "badges" },
      h("span", { class: `badge${p.in_season ? " live" : ""}` }, p.in_season ? "In season" : "Off season"),
      p.active ? h("span", { class: "badge good" }, "Active now") : null,
      !p.enabled ? h("span", { class: "badge" }, "Disabled") : null,
      p.last && !p.last.ok ? h("span", { class: "badge badc" }, "Last run had errors") : null,
    ),
  );
}

function holidaysTab(): Node {
  const addCustom = (): void => {
    if (!S.cfg) return;
    const name = (prompt("Name of the holiday?") ?? "").trim();
    if (!name) return;
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[0-9_]+/, "").slice(0, 20) || "custom";
    if (S.cfg.holidays.some((x) => x.id === id)) return say("A holiday with that id already exists.", "bad");
    S.cfg.holidays.push({
      id, name, emoji: "🎉", color: defaultColor(id), builtin: false, enabled: true,
      window: { type: "fixed", start: "06-01", end: "06-02" },
      devices: [], speakers: [], music_on_activate: false, revert: { mode: "snapshot", stop_music: true },
    });
    S.editing = id;
    touch();
  };
  return h("div", {},
    h("p", { class: "hint" }, "Each holiday uses your Main settings. Tap one to change its dates, or to give it its own devices, music or way of putting things back."),
    h("div", { class: "grid" }, ...S.hols.map(tile)),
    h("div", { class: "row" }, h("button", { class: "btn", onclick: addCustom }, "+ Add a custom holiday")),
  );
}

/* ---------- Holiday editor ---------- */

function resultLog(r: RunResult): Node {
  return h("div", { class: "card" },
    h("strong", {}, r.summary),
    h("ul", { class: "log" }, ...r.results.map((x) => h("li", { class: x.ok ? (x.warn ? "wn" : "ok") : x.warn ? "wn" : "no" }, `${x.label}: ${x.message}`))),
  );
}

async function runAction(id: string, action: "activate" | "revert" | "music"): Promise<void> {
  if (S.dirty) return say("Save your changes first, so the test runs what you see.", "warn");
  try {
    const r = await api<RunResult>("run", { method: "POST", body: { holiday: id, action } });
    S.run = { id, result: r };
    await loadAll();
    render();
  } catch (e) {
    say(e instanceof Error ? e.message : "Run failed", "bad");
  }
}

function sectionBlock(hd: HolidayCfg, s: Section): Node[] {
  const info = SECTION_EDITORS[s];
  const uses = inherits(hd, S.inherit, s);
  const out: Node[] = [
    h("h2", {}, info.title),
    h("div", { class: "row" },
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: uses, onchange: (e: Event) => setInherit(hd, s, (e.target as HTMLInputElement).checked) }), "Use the main settings"),
      h("button", { class: "btn", onclick: () => { S.tab = "main"; S.editing = null; render(); } }, "Edit main settings"),
    ),
  ];
  if (uses) {
    out.push(h("p", { class: "hint" }, `Main settings: ${info.summary(S.defaults)}.`));
    // What the shared devices will do for THIS holiday, since the look differs per holiday.
    if (s === "devices" && S.defaults.devices.some((d) => d.behavior === "look")) {
      out.push(h("ul", { class: "log" }, ...S.defaults.devices.filter((d) => d.behavior === "look").map((d) => h("li", {}, `${d.entity || "(empty)"}: ${describeDevice(hd, d)}`))));
    }
  } else out.push(...info.editor(hd));
  return out;
}

function editor(hd: HolidayCfg): Node {
  const w = hd.window;
  return h("div", {},
    h("div", { class: "row" },
      h("button", { class: "btn", onclick: () => { S.editing = null; render(); } }, "← All holidays"),
      h("h2", { style: "margin:0" }, `${hd.emoji} ${hd.name}`),
    ),

    h("h2", {}, "Schedule"),
    h("div", { class: "row" },
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: hd.enabled, onchange: (e: Event) => { hd.enabled = (e.target as HTMLInputElement).checked; touch(); } }), "Enabled (the house changes by itself during the season)"),
    ),
    h("div", { class: "row" },
      h("label", { for: "holiday-colour" }, "Colour"),
      h("input", { id: "holiday-colour", type: "color", value: COLOR_RE.test(hd.color) ? hd.color : defaultColor(hd.id), onchange: (e: Event) => { hd.color = (e.target as HTMLInputElement).value; touch(); } }),
      h("button", { class: "btn", onclick: () => { hd.color = defaultColor(hd.id); touch(); } }, "Reset to the default colour"),
      h("span", { class: "sub" }, "Used for the icon circle on the card, and as its background in holiday colour mode (text stays easy to read).")),
    !hd.builtin ? h("div", { class: "row" }, h("label", {}, "Name and icon"),
      h("input", { type: "text", value: hd.name, onchange: (e: Event) => { hd.name = (e.target as HTMLInputElement).value.trim() || hd.name; touch(); } }),
      h("input", { type: "text", value: hd.emoji, size: 4, onchange: (e: Event) => { hd.emoji = (e.target as HTMLInputElement).value.trim() || hd.emoji; touch(); } })) : null,
    w.type === "fixed"
      ? h("div", { class: "row" }, h("label", {}, "Runs from"),
          h("input", { type: "text", value: w.start, size: 6, placeholder: "MM-DD", onchange: (e: Event) => { w.start = (e.target as HTMLInputElement).value.trim(); touch(); } }),
          h("span", {}, "to"),
          h("input", { type: "text", value: w.end, size: 6, placeholder: "MM-DD", onchange: (e: Event) => { w.end = (e.target as HTMLInputElement).value.trim(); touch(); } }),
          h("span", { class: "sub" }, "month-day; may cross New Year"))
      : h("div", { class: "row" }, h("label", {}, "Days around"),
          h("input", { type: "number", min: "0", max: "30", value: String((w as { before: number }).before), onchange: (e: Event) => { (w as { before: number }).before = Number((e.target as HTMLInputElement).value); touch(); } }),
          h("span", {}, "before and"),
          h("input", { type: "number", min: "0", max: "30", value: String((w as { after: number }).after), onchange: (e: Event) => { (w as { after: number }).after = Number((e.target as HTMLInputElement).value); touch(); } }),
          h("span", { class: "sub" }, "after (the date itself moves each year)")),

    ...lookEditor(hd),
    ...sectionBlock(hd, "devices"),
    ...sectionBlock(hd, "music"),
    ...sectionBlock(hd, "revert"),

    h("h2", {}, "Try it now"),
    h("p", { class: "hint" }, "Runs for real on your house and stays on until you press Revert now. Save first."),
    h("div", { class: "row" },
      h("button", { class: "btn", onclick: () => void runAction(hd.id, "activate") }, "Activate now"),
      h("button", { class: "btn", onclick: () => void runAction(hd.id, "revert") }, "Revert now"),
      h("button", { class: "btn", onclick: () => void runAction(hd.id, "music") }, "Play music"),
    ),
    S.run && S.run.id === hd.id ? resultLog(S.run.result) : null,

    !hd.builtin ? h("div", { class: "row" }, h("button", { class: "btn danger", onclick: () => { if (S.cfg && confirm(`Delete ${hd.name}?`)) { S.cfg.holidays = S.cfg.holidays.filter((x) => x.id !== hd.id); S.editing = null; touch(); } } }, "Delete this holiday")) : null,
  );
}

/* ---------- Cards and Status tabs ---------- */

/* ---------- Add a card to a dashboard ---------- */

let dashLoading = false;

/** What the person chose last time, remembered in this browser so it is not asked again every visit. */
const DASH_KEY = "seasonalHub.dashboard";
interface DashMemory { path: string | null; views: Record<string, string> }

function readMemory(): DashMemory | null {
  try {
    const m = JSON.parse(localStorage.getItem(DASH_KEY) ?? "null") as DashMemory | null;
    return m && typeof m === "object" && typeof m.views === "object" && m.views !== null ? m : null;
  } catch {
    return null;
  }
}

function remember(): void {
  try {
    const old = readMemory();
    const views = { ...(old?.views ?? {}) };
    const v = S.dash.views.find((x) => x.index === S.dash.view);
    if (v) views[S.dash.path ?? ""] = v.title;
    localStorage.setItem(DASH_KEY, JSON.stringify({ path: S.dash.path, views } satisfies DashMemory));
  } catch {
    /* storage unavailable: the choice just is not remembered */
  }
}

/** The dashboard this person set as their own default in Home Assistant (stored in this browser), if it can be read. */
function userDefaultPath(list: readonly DashInfo[]): string | null | undefined {
  try {
    const raw = localStorage.getItem("defaultPanel");
    if (!raw) return undefined;
    const v = JSON.parse(raw) as unknown;
    if (v === "lovelace") return null;
    if (typeof v === "string" && list.some((d) => d.url_path === v)) return v;
  } catch {
    /* not set, or not readable */
  }
  return undefined;
}

async function loadDashboards(): Promise<void> {
  if (dashLoading) return;
  dashLoading = true;
  try {
    const list = (await api<{ dashboards?: DashInfo[] }>("dashboards")).dashboards ?? [];
    S.dash.list = list;
    // Last choice first, then the person's own default dashboard, then the Overview.
    const saved = readMemory();
    const known = (p: string | null | undefined): p is string | null => p !== undefined && list.some((d) => d.url_path === p);
    const start = known(saved?.path) ? saved?.path ?? null : (userDefaultPath(list) ?? null);
    await loadViews(start);
  } catch (e) {
    S.dash.list = [];
    S.dash.note = { text: e instanceof Error ? e.message : "Could not list dashboards", bad: true };
    render();
  }
}

async function loadViews(path: string | null): Promise<void> {
  S.dash.path = path;
  S.dash.views = [];
  S.dash.view = -1;
  S.dash.place = "";
  S.dash.width = "";
  try {
    S.dash.views = (await api<{ views?: ViewInfo[] }>(`dashboards/views${path ? `?path=${encodeURIComponent(path)}` : ""}`)).views ?? [];
    const want = readMemory()?.views[path ?? ""];
    const usable = S.dash.views.filter((v) => v.type !== "panel");
    S.dash.view = (usable.find((v) => v.title === want) ?? usable[0])?.index ?? -1;
    S.dash.note = null;
  } catch (e) {
    S.dash.note = { text: e instanceof Error ? e.message : "Could not read that dashboard", bad: true };
  }
  render();
}

async function addToDashboard(card: string, title: string): Promise<void> {
  if (S.dash.view < 0 || S.dash.busy) return;
  S.dash.busy = true;
  try {
    const r = await api<{ backup: string; message: string }>("dashboards/add", { method: "POST", body: { path: S.dash.path, view: S.dash.view, card, at: S.dash.at, place: S.dash.place === "" ? undefined : S.dash.place === "new" || S.dash.place === "wide" ? S.dash.place : Number(S.dash.place), width: S.dash.width === "" ? undefined : Number(S.dash.width), color_mode: S.dash.colour } });
    S.dash.undo = r.backup;
    S.placed = null;
    S.dash.note = { text: `${title}: ${r.message} Open the dashboard and refresh it to see the card.`, bad: false };
  } catch (e) {
    S.dash.note = { text: e instanceof Error ? e.message : "Could not add the card", bad: true };
  }
  S.dash.busy = false;
  render();
}

async function undoDashboard(): Promise<void> {
  if (!S.dash.undo || S.dash.busy) return;
  S.dash.busy = true;
  try {
    const r = await api<{ message: string }>("dashboards/undo", { method: "POST", body: { backup: S.dash.undo } });
    S.dash.undo = null;
    S.placed = null;
    S.dash.note = { text: r.message, bad: false };
  } catch (e) {
    S.dash.note = { text: e instanceof Error ? e.message : "Could not undo", bad: true };
  }
  S.dash.busy = false;
  render();
}

/** Where in the view the card goes, and how wide. Width and section only exist in a sections view. */
function placementRow(): Node {
  const v = S.dash.views.find((x) => x.index === S.dash.view);
  if (!v) return h("span", {});
  const choose = (id: string, label: string, value: string, options: Array<[string, string]>, set: (x: string) => void): Node => {
    const sel = h("select", { id, onchange: (e: Event) => set((e.target as HTMLSelectElement).value) }, ...options.map(([val, text]) => h("option", { value: val }, text)));
    sel.value = value;
    return h("span", { class: "row" }, h("label", { for: id }, label), sel);
  };
  const where: Array<[string, string]> = [["", "The last section"], ...(v.sections ?? []).map((s): [string, string] => [String(s.index), s.title]), ["wide", "A new section across the whole dashboard"], ["new", "A new section, one column wide"]];
  const widths: Array<[string, string]> = [["", "The card's own size (half the section)"], ["12", "Full width of the section"], ["6", "Half the section"], ["4", "A third of the section"], ["3", "A quarter of the section"]];
  const sections = v.type === "sections";
  const colours: Array<[string, string]> = [["system", "System colour (follows your theme)"], ["holiday", "Holiday colour as the background"]];
  const note = S.dash.place === "wide" ? "This spans every column, so the other sections start below it." : S.dash.place === "new" ? "A new section takes a column of its own, so the sections after it move over by one." : "";
  return h("div", {},
    h("div", { class: "row" },
      choose("place-colour", "Card colour", S.dash.colour, colours, (x) => { S.dash.colour = x; render(); }),
    ),
    S.dash.colour === "holiday" ? h("p", { class: "hint" }, "The card takes the holiday's colour, with white or dark text chosen for easy reading. A holiday without a colour of its own keeps the system colour.") : null,
    h("div", { class: "row" },
      choose("place-at", "Position", S.dash.at, [["bottom", "Bottom"], ["top", "Top"]], (x) => { S.dash.at = x; render(); }),
      sections ? choose("place-where", "In", S.dash.place, where, (x) => { S.dash.place = x; render(); }) : null,
      sections ? choose("place-width", "Width", S.dash.width, widths, (x) => { S.dash.width = x; render(); }) : null,
    ),
    note ? h("p", { class: "hint" }, note) : null,
    sections ? null : h("p", { class: "hint" }, "This view lays its cards out by itself, so there is no section or width to choose."),
  );
}

function dashboardPicker(): Node {
  if (S.dash.list === null) return h("p", { class: "hint" }, "Loading your dashboards…");
  const usable = S.dash.views.filter((v) => v.type !== "panel");
  const dashSel = h("select", { onchange: async (e: Event) => { await loadViews((e.target as HTMLSelectElement).value || null); remember(); } },
    ...S.dash.list.map((d) => h("option", { value: d.url_path ?? "" }, d.title)));
  const viewSel = h("select", { onchange: (e: Event) => { S.dash.view = Number((e.target as HTMLSelectElement).value); S.dash.place = ""; S.dash.width = ""; remember(); render(); } },
    ...(usable.length ? usable.map((v) => h("option", { value: String(v.index) }, v.title)) : [h("option", { value: "-1" }, "No usable view")]));
  // Chosen after the options exist: that is what every browser agrees on.
  dashSel.value = S.dash.path ?? "";
  viewSel.value = String(S.dash.view);
  return h("div", { class: "card", style: "margin-bottom:12px" },
    h("strong", {}, "Add to a dashboard"),
    h("div", { class: "sub" }, "Choose where, then press Add on a card below. I save the dashboard as it was first, and Undo puts it back."),
    h("div", { class: "row" },
      h("label", {}, "Dashboard"),
      dashSel,
      h("label", {}, "View"),
      viewSel,
    ),
    placementRow(),
    S.dash.note ? h("div", { class: `msg ${S.dash.note.bad ? "bad" : ""}`, role: "status" }, S.dash.note.text) : null,
    S.dash.undo ? h("div", { class: "row" }, h("button", { class: "btn", onclick: () => void undoDashboard() }, "Undo the last change")) : null,
    h("p", { class: "hint" }, "Only dashboards you edit in the Home Assistant interface can be changed. Dashboards written in YAML are not listed."),
  );
}

const placedKey = (p: PlacedCard): string => [p.path ?? "", p.view, p.section ?? "", p.card].join("|");

async function loadPlaced(): Promise<void> {
  S.placed = [];
  try {
    S.placed = (await api<{ cards?: PlacedCard[] }>("dashboards/cards")).cards ?? [];
  } catch (e) {
    S.dash.note = { text: e instanceof Error ? e.message : "Could not look for your cards", bad: true };
  }
  render();
}

async function removePlaced(p: PlacedCard): Promise<void> {
  if (S.dash.busy) return;
  S.dash.busy = true;
  S.removing = null;
  try {
    const r = await api<{ backup: string; message: string }>("dashboards/remove", { method: "POST", body: { path: p.path, view: p.view, section: p.section, card: p.card, fingerprint: p.fingerprint } });
    S.dash.undo = r.backup;
    S.dash.note = { text: `${p.kind}: ${r.message} Refresh the dashboard to see it gone.`, bad: false };
  } catch (e) {
    S.dash.note = { text: e instanceof Error ? e.message : "Could not remove the card", bad: true };
  }
  S.dash.busy = false;
  S.placed = null;
  render();
}

/** The cards this app put on dashboards, each with a Remove button (asks once, and Undo is there afterwards). */
function placedList(): Node {
  if (S.placed === null) {
    void loadPlaced();
    return h("p", { class: "hint" }, "Looking for your Seasonal Hub cards…");
  }
  const where = (p: PlacedCard): string => `${p.kind}, on ${p.dashboard} › ${p.view_title}${p.section_title ? ` › ${p.section_title}` : ""}`;
  return h("div", { class: "card", style: "margin-bottom:12px" },
    h("strong", {}, "Seasonal Hub cards on your dashboards"),
    h("div", { class: "sub" }, "Remove one here. The dashboard is saved first, and Undo puts it back. Cards inside stacks are not listed; remove those in Home Assistant's own editor."),
    S.placed.length === 0
      ? h("p", { class: "hint" }, "None yet.")
      : h("ul", { class: "placed" }, ...S.placed.map((p) =>
          h("li", {},
            h("span", {}, where(p)), " ",
            S.removing === placedKey(p)
              ? h("span", { class: "row" },
                  h("button", { class: "btn danger", disabled: S.dash.busy, onclick: () => void removePlaced(p) }, "Yes, remove it"),
                  h("button", { class: "btn", onclick: () => { S.removing = null; render(); } }, "Keep it"))
              : h("button", { class: "btn danger", "aria-label": `Remove ${where(p)}`, onclick: () => { S.removing = placedKey(p); render(); } }, "Remove")))),
    h("div", { class: "row" }, h("button", { class: "btn", onclick: () => { S.placed = null; render(); } }, "Refresh the list")),
  );
}

function cardsTab(): Node {
  if (S.dash.list === null) void loadDashboards();
  const snips = allSnippets((S.cfg?.holidays ?? []).map((x) => ({ id: x.id, name: x.name, emoji: x.emoji })));
  return h("div", {},
    h("p", { class: "hint" }, "Press Add to put a card on a dashboard, or copy the code: Edit dashboard → Add card → Manual, then paste. The card must be installed from the Marketplace first (it ships in this same repository)."),
    dashboardPicker(),
    placedList(),
    ...snips.map((s) => h("div", { class: "card", style: "margin-bottom:12px" },
      h("strong", {}, s.title), " ",
      s.tag === "recommended" ? h("span", { class: "badge live" }, "Recommended") : null,
      s.tag === "legacy" ? h("span", { class: "badge" }, "v1 · older method") : null,
      h("div", { class: "sub" }, s.note),
      h("pre", {}, s.yaml),
      h("div", { class: "row" },
        h("button", { class: "btn primary", disabled: S.dash.view < 0 || S.dash.busy, onclick: () => void addToDashboard(s.key, s.title) }, "Add to the dashboard above"),
        h("button", { class: "btn", onclick: async (e: Event) => {
          const b = e.target as HTMLButtonElement;
          try { await navigator.clipboard.writeText(s.yaml); b.textContent = "Copied"; } catch { b.textContent = "Select the text and copy it"; }
          setTimeout(() => { b.textContent = "Copy"; }, 1500);
        } }, "Copy")),
    )),
  );
}

function statusTab(): Node {
  return h("div", {},
    h("p", { class: "hint" }, `Clock: Home Assistant time zone ${S.tz || "unknown"}. The app checks the calendar every minute.`),
    ...S.hols.map((p) => h("div", { class: "card", style: "margin-bottom:10px" },
      h("strong", {}, `${p.emoji} ${p.name}`), " ",
      h("span", { class: "badge" }, p.window),
      h("div", { class: "sub" }, p.last ? `${p.last.action} at ${new Date(p.last.at).toLocaleString()}: ${p.last.summary}` : "No run yet"),
    )),
  );
}

/* ---------- Shell ---------- */

function render(): void {
  const body = !S.cfg ? h("p", {}, "Loading…")
    : S.tab === "main" ? mainTab()
    : S.tab === "cards" ? cardsTab()
    : S.tab === "status" ? statusTab()
    : S.editing && holiday(S.editing) ? editor(holiday(S.editing) as HolidayCfg)
    : holidaysTab();
  const tabBtn = (id: Tab, label: string): HTMLElement =>
    h("button", { role: "tab", id: `tab-${id}`, "aria-controls": "tabpanel", tabindex: S.tab === id ? 0 : -1, "aria-selected": String(S.tab === id), onkeydown: (e: KeyboardEvent) => {
      const order: Tab[] = ["main", "holidays", "cards", "status"];
      const i = order.indexOf(id) + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0);
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      S.tab = order[(i + order.length) % order.length] as Tab; S.editing = null; render();
      (document.getElementById(`tab-${S.tab}`) as HTMLElement | null)?.focus();
    }, onclick: () => { S.tab = id; S.editing = null; render(); } }, label);
  const ui = h("div", { class: "wrap" },
    h("header", {}, h("h1", {}, "🎁 Seasonal Hub"),
      h("span", { class: `pill ${S.connected ? "ok" : "bad"}` }, S.connected ? "Connected to Home Assistant" : "Not connected")),
    h("nav", { role: "tablist" }, tabBtn("main", "Main settings"), tabBtn("holidays", "Holidays"), tabBtn("cards", "Dashboard cards"), tabBtn("status", "Status")),
    S.notice ? h("div", { class: `msg ${S.notice.kind}`, role: "status" }, S.notice.text) : null,
    S.warnings.length ? h("div", { class: "msg warn" }, `Some stored values were dropped as invalid: ${S.warnings.slice(0, 3).join("; ")}`) : null,
    h("div", { role: "tabpanel", id: "tabpanel", "aria-labelledby": `tab-${S.tab}` }, body),
    S.dirty ? h("div", { class: "sticky" },
      h("button", { class: "btn primary", onclick: () => void save() }, "Save changes"),
      h("button", { class: "btn", onclick: async () => { await loadAll(); S.notice = null; render(); } }, "Discard"),
      h("span", { class: "sub" }, "You have unsaved changes")) : null,
  );
  root.replaceChildren(ui);
}

render();
loadAll().then(render).catch((e: unknown) => say(e instanceof Error ? e.message : "Could not load", "bad"));
// Refresh the live badges only while no editor is open, so a re-render never eats what is being typed.
setInterval(() => { if (!S.dirty && S.cfg && !S.editing && S.tab !== "main") void api<{ connected: boolean; holidays: PublicHoliday[] }>("state").then((s) => { S.connected = s.connected; S.hols = s.holidays; render(); }).catch(() => undefined); }, 30_000);
