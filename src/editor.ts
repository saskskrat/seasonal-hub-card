import { buildAutomationYaml } from "./automation";
import { clip, stripBraces } from "./text";
import { applyImport, ENTITY_DOMAINS, exportConfig, importConfig, LIMITS, normalizeConfig } from "./config";
import { clear, h } from "./dom";
import { defaultColor, describeWindow, parseMD } from "./holidays";
import { ignoredConfig, mergeConfig } from "./merge";
import { listMaEntries, listPlaylists, type MaEntry } from "./music";
import { describeTouches } from "./plan";
import type { Behavior, CardConfig, DeviceCfg, Hass, HolidayCfg, RevertMode, SpeakerCfg } from "./types";

interface PendingImport {
  config: CardConfig;
  warnings: string[];
}

const MAX_DATALIST = 500;

type Mutator = () => void;

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
}

/** Visual editor. Built from plain inputs so it does not depend on HA-internal elements. */
export class SeasonalHubCardEditor extends HTMLElement {
  private model: CardConfig = normalizeConfig({}).config;
  private lastEmitted = "";
  private _hass: Hass | null = null;
  private maEntries: MaEntry[] = [];
  private playlists = new Map<string, Array<{ name: string; uri: string }>>();
  private msg = "";
  /** The config exactly as Home Assistant gave it to us, and its normalised form then. */
  private raw: unknown = { type: "custom:seasonal-hub-card" };
  private baseline: CardConfig = normalizeConfig({}).config;
  /** An imported file waiting for the user to look at what it touches and press Apply. */
  private pending: PendingImport | null = null;

  set hass(v: Hass) {
    const first = this._hass === null;
    this._hass = v;
    if (first) {
      void listMaEntries(v).then((e) => {
        this.maEntries = e;
        this.render();
      });
    }
  }

  setConfig(raw: unknown): void {
    const norm = normalizeConfig(raw).config;
    this.raw = raw;
    this.baseline = structuredClone(norm);
    const s = JSON.stringify(norm);
    if (s === this.lastEmitted) return; // echo of our own change: keep focus and partial input
    this.model = norm;
    this.pending = null;
    this.render();
  }

  connectedCallback(): void {
    this.render();
  }

  private commit(): void {
    const { config: normalised } = normalizeConfig(this.model);
    this.lastEmitted = JSON.stringify(normalised);
    // Hand back the user's original config with only their changes merged in: unknown keys
    // survive and untouched defaults are not written out.
    const config = mergeConfig(this.raw, this.baseline, normalised);
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
  }

  private change(fn: Mutator, rerender = false): void {
    fn();
    this.commit();
    if (rerender) this.render();
  }

  private entityList(id: string, domains: readonly string[]): HTMLElement {
    const dl = h("datalist", { id });
    const ids = Object.keys(this._hass?.states ?? {})
      .filter((e) => domains.includes(e.split(".")[0] ?? ""))
      .sort()
      .slice(0, MAX_DATALIST);
    for (const e of ids) dl.append(h("option", { value: e }));
    return dl;
  }

  private text(label: string, value: string, on: (v: string) => void, opts: { list?: string; type?: string; ph?: string } = {}): HTMLElement {
    const input = h("input", { type: opts.type ?? "text", value, list: opts.list, placeholder: opts.ph, "aria-label": label, maxlength: LIMITS.maxString });
    input.addEventListener("input", () => this.change(() => on(input.value.trim())));
    return h("label", { class: "f" }, h("span", { text: label }), input);
  }

  private check(label: string, value: boolean, on: (v: boolean) => void): HTMLElement {
    const input = h("input", { type: "checkbox", checked: value });
    input.checked = value;
    input.addEventListener("change", () => this.change(() => on(input.checked)));
    return h("label", { class: "f c" }, input, h("span", { text: label }));
  }

  private select(label: string, value: string, options: Array<[string, string]>, on: (v: string) => void, rerender = false): HTMLElement {
    const sel = h("select", { "aria-label": label });
    for (const [v, t] of options) {
      const o = h("option", { value: v, text: t });
      sel.append(o);
    }
    sel.value = value;
    sel.addEventListener("change", () => this.change(() => on(sel.value), rerender));
    return h("label", { class: "f" }, h("span", { text: label }), sel);
  }

  private button(text: string, fn: () => void): HTMLButtonElement {
    const b = h("button", { type: "button", class: "b", text });
    b.addEventListener("click", fn);
    return b;
  }

  private deviceRow(hol: HolidayCfg, d: DeviceCfg, i: number): HTMLElement {
    const row = h("div", { class: "row" });
    row.append(
      this.text("Entity", d.entity, (v) => (d.entity = v), { list: "shc-dl-all", ph: "light.living_room_lamp" }),
      this.select(
        "Behavior",
        d.behavior,
        [["on", "Turn on"], ["off", "Turn off"], ["none", "No change"], ["scene", "Run a scene"]],
        (v) => (d.behavior = v as Behavior),
        true,
      ),
    );
    if (d.behavior === "on") {
      const color = h("input", { type: "color", value: d.color ?? "#ffffff", "aria-label": "Colour" });
      color.addEventListener("input", () => this.change(() => (d.color = color.value)));
      const clearColor = this.button("No colour", () => this.change(() => (d.color = undefined), true));
      row.append(
        h("label", { class: "f" }, h("span", { text: "Colour (lights)" }), color, clearColor),
        this.text("Brightness % (1-100)", d.brightness?.toString() ?? "", (v) => (d.brightness = v === "" ? undefined : Number(v)), { type: "number" }),
        this.text("Effect (lights)", d.effect ?? "", (v) => (d.effect = v || undefined)),
      );
    }
    if (d.behavior === "scene") row.append(this.text("Scene entity", d.scene ?? "", (v) => (d.scene = v), { list: "shc-dl-scene", ph: "scene.spooky_mood" }));
    row.append(this.button("Remove device", () => this.change(() => hol.devices.splice(i, 1), true)));
    return row;
  }

  private speakerRow(hol: HolidayCfg, s: SpeakerCfg, i: number): HTMLElement {
    return h(
      "div",
      { class: "row" },
      this.text("Speaker (media_player)", s.entity, (v) => (s.entity = v), { list: "shc-dl-mp", ph: "media_player.kitchen_speaker" }),
      this.text("Volume % (0-100)", s.volume?.toString() ?? "", (v) => (s.volume = v === "" ? undefined : Number(v)), { type: "number" }),
      this.check("Shuffle", s.shuffle === true, (v) => (s.shuffle = v)),
      this.button("Remove speaker", () => this.change(() => hol.speakers.splice(i, 1), true)),
    );
  }

  private holidayBlock(hol: HolidayCfg, idx: number): HTMLElement {
    const det = h("details", { class: "hol" }, h("summary", { text: `${hol.emoji} ${hol.name}` }));
    det.append(this.check("Enabled", hol.enabled, (v) => (hol.enabled = v)));
    if (hol.imported) {
      det.append(
        h("p", { class: "n", text: "Imported from a file: Activate, Revert and Play music always ask for confirmation." }),
        this.button("I have reviewed this holiday: stop forcing confirmation", () => this.change(() => (hol.imported = undefined), true)),
      );
    }
    if (!hol.builtin) {
      det.append(
        this.text("Name", hol.name, (v) => (hol.name = v || hol.id)),
        this.text("Emoji", hol.emoji, (v) => (hol.emoji = v || "🎉")),
      );
    }
    if (hol.window.type === "fixed") {
      const w = hol.window;
      const setW = (k: "start" | "end", v: string): void => {
        if (parseMD(v)) hol.window = { type: "fixed", start: k === "start" ? v : w.start, end: k === "end" ? v : w.end };
      };
      det.append(this.text("Season start (MM-DD)", w.start, (v) => setW("start", v)), this.text("Season end (MM-DD)", w.end, (v) => setW("end", v)));
    } else {
      det.append(h("p", { class: "n", text: `Moveable date: ${describeWindow(hol.window, new Date())}` }));
    }
    det.append(h("h4", { text: "Devices" }));
    hol.devices.forEach((d, i) => det.append(this.deviceRow(hol, d, i)));
    det.append(
      this.button("Add device", () =>
        this.change(() => {
          if (hol.devices.length < LIMITS.maxDevices) hol.devices.push({ entity: "", behavior: "on" });
        }, true),
      ),
    );
    det.append(h("h4", { text: "Music" }));
    hol.speakers.forEach((s, i) => det.append(this.speakerRow(hol, s, i)));
    det.append(
      this.button("Add speaker", () =>
        this.change(() => {
          if (hol.speakers.length < LIMITS.maxSpeakers) hol.speakers.push({ entity: "", volume: 30 });
        }, true),
      ),
    );
    det.append(this.playlistBlock(hol));
    det.append(this.check("Play music when activating", hol.music_on_activate, (v) => (hol.music_on_activate = v)));
    det.append(
      h("h4", { text: "Revert" }),
      this.select(
        "Revert behaviour",
        hol.revert.mode,
        [["snapshot", "Restore snapshot taken before activation"], ["script", "Run a script"], ["none", "Do nothing"]],
        (v) => (hol.revert.mode = v as RevertMode),
        true,
      ),
    );
    if (hol.revert.mode === "script") det.append(this.text("Script entity", hol.revert.script ?? "", (v) => (hol.revert.script = v), { list: "shc-dl-script", ph: "script.holiday_off" }));
    det.append(this.check("Stop speakers on revert", hol.revert.stop_music, (v) => (hol.revert.stop_music = v)));
    const out = h("textarea", { class: "ta", readonly: true, hidden: true, "aria-label": "Automation YAML" });
    det.append(
      this.button("Show automation YAML", () => {
        try {
          out.value = buildAutomationYaml(hol, new Date(), "07:00:00", Math.max(0, this.model.holidays.indexOf(hol)));
        } catch (e) {
          out.value = e instanceof Error ? e.message : "Could not build the automation.";
        }
        out.removeAttribute("hidden");
      }),
      out,
    );
    if (!hol.builtin) det.append(this.button("Remove holiday", () => this.change(() => this.model.holidays.splice(idx, 1), true)));
    return det;
  }

  private playlistBlock(hol: HolidayCfg): HTMLElement {
    const box = h("div", { class: "row" });
    box.append(h("p", { class: "n", text: `Playlist: ${hol.playlist?.name ?? hol.playlist?.uri ?? "none chosen"}` }));
    const loaded = this.playlists.get(hol.id);
    box.append(
      this.button("Load playlists from Music Assistant", () => {
        void (async (): Promise<void> => {
          try {
            if (!this._hass) throw new Error("Home Assistant connection not ready.");
            this.playlists.set(hol.id, await listPlaylists(this._hass, this.model.music_assistant_entry ?? ""));
            this.msg = "";
          } catch (e) {
            this.msg = e instanceof Error ? e.message : "Could not load playlists.";
          }
          this.render();
        })();
      }),
    );
    if (loaded) {
      if (loaded.length === 0) box.append(h("p", { class: "n", text: "No playlists found." }));
      else {
        box.append(
          this.select(
            "Choose playlist",
            hol.playlist?.uri ?? "",
            [["", "(none)"], ...loaded.map((p): [string, string] => [p.uri, p.name])],
            (v) => {
              const p = loaded.find((x) => x.uri === v);
              hol.playlist = p ? { uri: p.uri, name: p.name } : undefined;
            },
            true,
          ),
        );
      }
    }
    return box;
  }

  private addCustom(name: string, emoji: string, start: string, end: string): string {
    const id = slug(name);
    if (!id) return "Give the holiday a name.";
    if (this.model.holidays.some((x) => x.id === id)) return `A holiday with id "${id}" already exists.`;
    if (!parseMD(start) || !parseMD(end)) return "Dates must be MM-DD.";
    if (this.model.holidays.length >= LIMITS.maxHolidays) return `At most ${LIMITS.maxHolidays} holidays.`;
    this.model.holidays.push({
      id,
      name: clip(stripBraces(name), 40),
      emoji: emoji || "🎉",
      color: defaultColor(id),
      builtin: false,
      enabled: true,
      window: { type: "fixed", start, end },
      devices: [],
      speakers: [],
      music_on_activate: false,
      revert: { mode: "snapshot", stop_music: true },
    });
    return "";
  }

  private render(): void {
    clear(this);
    const m = this.model;
    const root = h("div", { class: "shc-editor" });
    root.append(
      h("style", {
        text: ".shc-editor .f{display:flex;flex-direction:column;gap:2px;margin:6px 0}.shc-editor .f.c{flex-direction:row;align-items:center;gap:8px}.shc-editor input,.shc-editor select,.shc-editor textarea{min-height:36px;font:inherit}.shc-editor .row{border-left:3px solid var(--divider-color,#ccc);padding-left:8px;margin:6px 0}.shc-editor .b{min-height:36px;margin:4px 4px 4px 0}.shc-editor .ta{width:100%;min-height:140px;font-family:monospace}.shc-editor .n{opacity:.8;font-size:.9em}.shc-editor .err{color:var(--error-color,#c62828)}.shc-editor .warn{border:2px solid var(--warning-color,#b26a00);border-radius:8px;padding:8px;margin:8px 0}",
      }),
      this.entityList("shc-dl-all", ENTITY_DOMAINS),
      this.entityList("shc-dl-mp", ["media_player"]),
      this.entityList("shc-dl-scene", ["scene"]),
      this.entityList("shc-dl-script", ["script"]),
      this.entityList("shc-dl-weather", ["weather"]),
    );
    const ignored = ignoredConfig(this.raw);
    if (ignored.length > 0) {
      const ul = h("ul");
      for (const t of ignored.slice(0, 8)) ul.append(h("li", { text: t }));
      if (ignored.length > 8) ul.append(h("li", { text: `and ${ignored.length - 8} more` }));
      root.append(
        h(
          "div",
          { class: "warn", role: "note", "data-ignored": "true" },
          h("strong", { text: "The card ignores these parts of your config. The editor leaves them in your YAML exactly as written; fix or remove them in the YAML editor." }),
          ul,
        ),
      );
    }
    if (this.msg) root.append(h("p", { class: "err", role: "alert", text: this.msg }));
    root.append(
      this.text("Title", m.title, (v) => (m.title = v || "Seasons")),
      this.text("Weather entity (optional, heavier Christmas snow)", m.weather_entity ?? "", (v) => (m.weather_entity = v || undefined), { list: "shc-dl-weather", ph: "weather.home" }),
      this.text("Confirm when an action touches this many entities (0 = always)", String(m.confirm_threshold), (v) => (m.confirm_threshold = Number(v) || 0), { type: "number" }),
    );
    // Music Assistant entry
    if (this.maEntries.length > 0) {
      root.append(
        this.select(
          "Music Assistant instance",
          m.music_assistant_entry ?? "",
          [["", "(none)"], ...this.maEntries.map((e): [string, string] => [e.entry_id, e.title])],
          (v) => (m.music_assistant_entry = v || undefined),
        ),
      );
    } else {
      root.append(
        this.text("Music Assistant config entry id (listing may need an admin user; paste it by hand, optional)", m.music_assistant_entry ?? "", (v) => (m.music_assistant_entry = v || undefined)),
      );
    }
    m.holidays.forEach((hol, i) => root.append(this.holidayBlock(hol, i)));
    // custom holiday form
    const nm = h("input", { type: "text", "aria-label": "New holiday name", placeholder: "Name", maxlength: 40 });
    const em = h("input", { type: "text", "aria-label": "New holiday emoji", placeholder: "Emoji", maxlength: 8 });
    const st = h("input", { type: "text", "aria-label": "Start MM-DD", placeholder: "MM-DD start", maxlength: 5 });
    const en = h("input", { type: "text", "aria-label": "End MM-DD", placeholder: "MM-DD end", maxlength: 5 });
    root.append(
      h("h4", { text: "Add a custom holiday" }),
      nm,
      em,
      st,
      en,
      this.button("Add holiday", () => {
        const err = this.addCustom(nm.value.trim(), em.value.trim(), st.value.trim(), en.value.trim());
        this.msg = err;
        if (!err) this.commit();
        this.render();
      }),
    );
    // export / import
    const io = h("textarea", { class: "ta", "aria-label": "Export or import JSON", placeholder: "Export appears here. Paste an export here and press Import." });
    const file = h("input", { type: "file", accept: "application/json,.json", "aria-label": "Import JSON file" });
    file.addEventListener("change", () => {
      const f = file.files?.[0];
      if (!f) return;
      if (f.size > LIMITS.maxImportChars) {
        this.msg = "Import file is too large.";
        this.render();
        return;
      }
      void f.text().then((t) => {
        io.value = t;
      });
    });
    root.append(
      h("h4", { text: "Export / import" }),
      this.button("Export JSON", () => {
        io.value = exportConfig(normalizeConfig(this.model).config);
      }),
      this.button("Import JSON", () => {
        const r = importConfig(io.value);
        if (!r.ok) {
          this.msg = r.error;
          this.pending = null;
        } else {
          // Nothing is changed yet: show what the file would touch and wait for Apply.
          this.pending = { config: r.config, warnings: r.warnings };
          this.msg = "";
        }
        this.render();
      }),
      file,
      io,
    );
    if (this.pending) root.append(this.importPreview(this.pending));
    this.append(root);
  }

  /** Lists every entity the imported holidays would touch and requires an explicit Apply. */
  private importPreview(p: PendingImport): HTMLElement {
    const box = h("div", { class: "row", role: "region", "aria-label": "Import preview" });
    const groups = describeTouches(p.config);
    const total = groups.reduce((n, g) => n + g.lines.length, 0);
    box.append(
      h("h4", { text: "Review before applying" }),
      h("p", {
        class: "n",
        text: `This file would REPLACE all ${this.model.holidays.length} holidays with ${p.config.holidays.length} and touch ${total} entities. Your title, launcher tap action, confirmation threshold and Music Assistant entry stay as they are. Imported holidays always ask for confirmation before Activate, Revert or Play music.`,
      }),
    );
    if (p.warnings.length) box.append(h("p", { class: "n", text: `Notes: ${p.warnings.slice(0, 5).join("; ")}` }));
    if (groups.length === 0) box.append(h("p", { class: "n", text: "It touches no entities." }));
    for (const g of groups) {
      const ul = h("ul");
      for (const l of g.lines) ul.append(h("li", { text: l }));
      box.append(h("strong", { text: g.holiday }), ul);
    }
    box.append(
      this.button("Apply import", () => {
        this.model = applyImport(this.model, p.config);
        this.pending = null;
        this.msg = "Import applied.";
        this.commit();
        this.render();
      }),
      this.button("Discard import", () => {
        this.pending = null;
        this.msg = "";
        this.render();
      }),
    );
    return box;
  }

  /** test helper */
  get currentModel(): CardConfig {
    return this.model;
  }
}
