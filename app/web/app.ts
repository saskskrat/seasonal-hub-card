import type { Behavior, CardConfig, DeviceCfg, HolidayCfg, SpeakerCfg } from "../../src/types";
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
interface Ent { entity_id: string; name: string }

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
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

const S = {
  tab: "holidays" as "holidays" | "cards" | "status",
  connected: false,
  tz: "",
  hols: [] as PublicHoliday[],
  cfg: null as CardConfig | null,
  warnings: [] as string[],
  ents: [] as Ent[],
  editing: null as string | null,
  dirty: false,
  notice: null as { text: string; kind: "" | "bad" | "warn" } | null,
  run: null as { id: string; result: RunResult } | null,
  maEntries: [] as Array<{ entry_id: string; title: string }>,
  playlists: [] as Array<{ name: string; uri: string }>,
};

const root = document.getElementById("root") as HTMLElement;

function say(text: string, kind: "" | "bad" | "warn" = ""): void {
  S.notice = { text, kind };
  render();
}

async function loadAll(): Promise<void> {
  const [st, cf, en] = await Promise.all([
    api<{ connected: boolean; time_zone: string; holidays: PublicHoliday[] }>("state"),
    api<{ config: CardConfig; warnings: string[] }>("config"),
    api<{ entities: Ent[] }>("entities"),
  ]);
  S.connected = st.connected;
  S.tz = st.time_zone;
  S.hols = st.holidays;
  S.cfg = cf.config;
  S.warnings = cf.warnings;
  S.ents = en.entities;
  S.dirty = false;
}

async function save(): Promise<void> {
  if (!S.cfg) return;
  try {
    const r = await api<{ config: CardConfig; warnings: string[] }>("config", { method: "PUT", body: S.cfg });
    S.cfg = r.config;
    S.warnings = r.warnings;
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

function datalists(): Node[] {
  const sets: Array<[string, string[]]> = [
    ["dl-device", ["light", "switch", "input_boolean", "scene", "script", "input_button"]],
    ["dl-media", ["media_player"]],
    ["dl-scene", ["scene"]],
    ["dl-script", ["script"]],
  ];
  return sets.map(([id, doms]) => h("datalist", { id }, ...listFor(doms).map((e) => h("option", { value: e.entity_id }, e.name))));
}

function entInput(value: string, list: string, onSet: (v: string) => void, placeholder = "Pick or type an entity"): HTMLInputElement {
  return h("input", { type: "text", class: "grow", value, list, placeholder, onchange: (ev: Event) => onSet((ev.target as HTMLInputElement).value.trim()) });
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
      id, name, emoji: "🎉", builtin: false, enabled: true,
      window: { type: "fixed", start: "06-01", end: "06-02" },
      devices: [], speakers: [], music_on_activate: false, revert: { mode: "snapshot", stop_music: true },
    });
    S.editing = id;
    touch();
  };
  return h("div", {},
    h("p", { class: "hint" }, "Tap a holiday to set up its lights, music and schedule. Everything runs by itself once configured."),
    h("div", { class: "grid" }, ...S.hols.map(tile)),
    h("div", { class: "row" }, h("button", { class: "btn", onclick: addCustom }, "+ Add a custom holiday")),
  );
}

/* ---------- Holiday editor ---------- */

function deviceRow(hd: HolidayCfg, d: DeviceCfg, i: number): HTMLElement {
  const isLight = d.entity.startsWith("light.");
  return h("div", { class: "list-item" },
    h("div", { class: "row" },
      entInput(d.entity, "dl-device", (v) => { d.entity = v; touch(); }),
      h("select", { onchange: (e: Event) => { d.behavior = (e.target as HTMLSelectElement).value as Behavior; touch(); } },
        ...([["on", "Turn on"], ["off", "Turn off"], ["scene", "Activate scene"], ["none", "No change"]] as const).map(([v, t]) => h("option", { value: v, selected: d.behavior === v }, t))),
      h("button", { class: "btn danger", title: "Remove", onclick: () => { hd.devices.splice(i, 1); touch(); } }, "Remove"),
    ),
    d.behavior === "scene" ? h("div", { class: "row" }, h("label", {}, "Scene"), entInput(d.scene ?? "", "dl-scene", (v) => { d.scene = v; touch(); })) : null,
    d.behavior === "on" && isLight
      ? h("div", { class: "row" },
          h("label", {}, "Look"),
          h("input", { type: "color", value: d.color ?? "#ffffff", oninput: (e: Event) => { d.color = (e.target as HTMLInputElement).value; S.dirty = true; } }),
          h("input", { type: "range", min: "1", max: "100", value: String(d.brightness ?? 100), oninput: (e: Event) => { d.brightness = Number((e.target as HTMLInputElement).value); S.dirty = true; } }),
          h("span", { class: "sub" }, "colour and brightness"),
          h("input", { type: "text", placeholder: "Effect (optional)", value: d.effect ?? "", onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); if (v) d.effect = v; else delete d.effect; touch(); } }),
        )
      : null,
  );
}

function speakerRow(hd: HolidayCfg, s: SpeakerCfg, i: number): HTMLElement {
  return h("div", { class: "list-item" },
    h("div", { class: "row" },
      entInput(s.entity, "dl-media", (v) => { s.entity = v; touch(); }, "Pick a speaker"),
      h("button", { class: "btn danger", onclick: () => { hd.speakers.splice(i, 1); touch(); } }, "Remove"),
    ),
    h("div", { class: "row" },
      h("label", {}, "Volume"),
      h("input", { type: "range", min: "0", max: "100", value: String(s.volume ?? 30), oninput: (e: Event) => { s.volume = Number((e.target as HTMLInputElement).value); S.dirty = true; } }),
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: s.shuffle === true, onchange: (e: Event) => { s.shuffle = (e.target as HTMLInputElement).checked; touch(); } }), "Shuffle"),
    ),
  );
}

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

    h("h2", {}, "Lights and devices"),
    h("p", { class: "hint" }, "Before anything changes, the app remembers how each light and switch was, and puts it back when the season ends."),
    ...hd.devices.map((d, i) => deviceRow(hd, d, i)),
    h("div", { class: "row" }, h("button", { class: "btn", onclick: () => { hd.devices.push({ entity: "", behavior: "on" }); touch(); } }, "+ Add a device")),

    h("h2", {}, "Music"),
    h("div", { class: "row" },
      h("label", {}, "Music Assistant"),
      h("select", { onchange: (e: Event) => {
        if (!S.cfg) return;
        const v = (e.target as HTMLSelectElement).value;
        if (v) S.cfg.music_assistant_entry = v; else delete S.cfg.music_assistant_entry;
        touch();
      } },
        h("option", { value: "" }, S.maEntries.length ? "Choose an instance" : "None found (press Load)"),
        ...S.maEntries.map((m) => h("option", { value: m.entry_id, selected: S.cfg?.music_assistant_entry === m.entry_id }, m.title))),
      h("button", { class: "btn", onclick: async () => { S.maEntries = (await api<{ entries: Array<{ entry_id: string; title: string }> }>("music/entries")).entries; render(); } }, "Find instances"),
    ),
    h("div", { class: "row" },
      h("label", {}, "Playlist"),
      h("span", { class: "grow" }, hd.playlist?.name ?? hd.playlist?.uri ?? "None chosen"),
      h("button", { class: "btn", onclick: async () => {
        try {
          const entry = S.cfg?.music_assistant_entry ?? "";
          S.playlists = (await api<{ playlists: Array<{ name: string; uri: string }> }>(`music/playlists?entry=${encodeURIComponent(entry)}`)).playlists;
          render();
        } catch (e) { say(e instanceof Error ? e.message : "Could not load playlists", "bad"); }
      } }, "Load playlists"),
      S.playlists.length ? h("select", { onchange: (e: Event) => { const p = S.playlists[Number((e.target as HTMLSelectElement).value)]; if (p) { hd.playlist = { uri: p.uri, name: p.name }; touch(); } } },
        h("option", { value: "" }, "Choose…"), ...S.playlists.map((p, i) => h("option", { value: String(i) }, p.name))) : null,
    ),
    ...hd.speakers.map((s, i) => speakerRow(hd, s, i)),
    h("div", { class: "row" },
      h("button", { class: "btn", onclick: () => { hd.speakers.push({ entity: "", volume: 30 }); touch(); } }, "+ Add a speaker"),
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: hd.music_on_activate, onchange: (e: Event) => { hd.music_on_activate = (e.target as HTMLInputElement).checked; touch(); } }), "Start music when the season starts"),
    ),

    h("h2", {}, "When the season ends"),
    h("div", { class: "row" },
      h("label", {}, "Put things back by"),
      h("select", { onchange: (e: Event) => { hd.revert.mode = (e.target as HTMLSelectElement).value as HolidayCfg["revert"]["mode"]; touch(); } },
        ...([["snapshot", "Restoring how they were"], ["script", "Running a script"], ["none", "Doing nothing"]] as const).map(([v, t]) => h("option", { value: v, selected: hd.revert.mode === v }, t))),
      hd.revert.mode === "script" ? entInput(hd.revert.script ?? "", "dl-script", (v) => { hd.revert.script = v; touch(); }, "script.entity") : null,
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: hd.revert.stop_music, onchange: (e: Event) => { hd.revert.stop_music = (e.target as HTMLInputElement).checked; touch(); } }), "Stop the music"),
    ),

    h("h2", {}, "Try it now"),
    h("p", { class: "hint" }, "Runs for real on your house. Save first."),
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

function cardsTab(): Node {
  const snips = allSnippets((S.cfg?.holidays ?? []).map((x) => ({ id: x.id, name: x.name, emoji: x.emoji })));
  return h("div", {},
    h("p", { class: "hint" }, "Add these to any dashboard: Edit dashboard → Add card → Manual, then paste. The card must be installed from the Marketplace first (it ships in this same repository)."),
    ...snips.map((s) => h("div", { class: "card", style: "margin-bottom:12px" },
      h("strong", {}, s.title),
      h("div", { class: "sub" }, s.note),
      h("pre", {}, s.yaml),
      h("button", { class: "btn", onclick: async (e: Event) => {
        const b = e.target as HTMLButtonElement;
        try { await navigator.clipboard.writeText(s.yaml); b.textContent = "Copied"; } catch { b.textContent = "Select the text and copy it"; }
        setTimeout(() => { b.textContent = "Copy"; }, 1500);
      } }, "Copy"),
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
    : S.tab === "cards" ? cardsTab()
    : S.tab === "status" ? statusTab()
    : S.editing && holiday(S.editing) ? editor(holiday(S.editing) as HolidayCfg)
    : holidaysTab();
  const tabBtn = (id: typeof S.tab, label: string): HTMLElement =>
    h("button", { role: "tab", "aria-selected": String(S.tab === id), onclick: () => { S.tab = id; S.editing = null; render(); } }, label);
  const ui = h("div", { class: "wrap" },
    h("header", {}, h("h1", {}, "🎁 Seasonal Hub"),
      h("span", { class: `pill ${S.connected ? "ok" : "bad"}` }, S.connected ? "Connected to Home Assistant" : "Not connected")),
    h("nav", { role: "tablist" }, tabBtn("holidays", "Holidays"), tabBtn("cards", "Dashboard cards"), tabBtn("status", "Status")),
    S.notice ? h("div", { class: `msg ${S.notice.kind}`, role: "status" }, S.notice.text) : null,
    S.warnings.length ? h("div", { class: "msg warn" }, `Some stored values were dropped as invalid: ${S.warnings.slice(0, 3).join("; ")}`) : null,
    body,
    ...datalists(),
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
setInterval(() => { if (!S.dirty && S.cfg && !S.editing) void api<{ connected: boolean; holidays: PublicHoliday[] }>("state").then((s) => { S.connected = s.connected; S.hols = s.holidays; render(); }).catch(() => undefined); }, 30_000);
