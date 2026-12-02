export interface HassState {
  state: string;
  attributes: Record<string, unknown>;
}

export interface Hass {
  states: Record<string, HassState>;
  callService(
    domain: string,
    service: string,
    data?: Record<string, unknown>,
    target?: Record<string, unknown>,
  ): Promise<unknown>;
  callWS<T = unknown>(msg: Record<string, unknown>): Promise<T>;
}

/** "look" = use the holiday's own look (colour, brightness, matched effect); the app resolves it per light. */
export type Behavior = "on" | "off" | "none" | "scene" | "look";

/** A holiday's preset look. Anything left out falls back to the built-in look for that holiday. */
export interface LookCfg {
  color?: string; // #rrggbb
  brightness?: number; // 1..100
  /** An effect name to use on lights that offer it. Blank: pick one that matches the holiday. */
  effect?: string;
  /** Never use an effect, even when a matching one exists. */
  no_effect?: boolean;
}

export interface DeviceCfg {
  entity: string;
  behavior: Behavior;
  color?: string; // #rrggbb
  brightness?: number; // 1..100
  effect?: string;
  scene?: string; // scene entity, for behavior "scene"
}

export interface SpeakerCfg {
  entity: string;
  volume?: number; // 0..100
  shuffle?: boolean;
}

export interface PlaylistCfg {
  uri: string;
  name?: string;
}

export type RevertMode = "snapshot" | "script" | "none";

export interface RevertCfg {
  mode: RevertMode;
  script?: string;
  stop_music: boolean;
}

export type WindowSpec =
  | { type: "fixed"; start: string; end: string } // MM-DD, may wrap the year
  | { type: "easter"; before: number; after: number }
  | { type: "thanksgiving_ca"; before: number; after: number };

export interface HolidayCfg {
  id: string;
  name: string;
  emoji: string;
  /** #rrggbb. Always set after normalisation: a built-in holiday's own colour, or a palette colour. */
  color: string;
  builtin: boolean;
  enabled: boolean;
  window: WindowSpec;
  look?: LookCfg;
  devices: DeviceCfg[];
  speakers: SpeakerCfg[];
  playlist?: PlaylistCfg;
  music_on_activate: boolean;
  revert: RevertCfg;
  /** Set on holidays that arrived through JSON import. They always ask for confirmation. */
  imported?: boolean;
}

export interface LauncherAction {
  action: "open-panel" | "seasonal-hub.egg" | "activate" | "revert" | "music";
  holiday?: string;
}

export interface CardConfig {
  type: string;
  title: string;
  weather_entity?: string;
  music_assistant_entry?: string;
  confirm_threshold: number;
  holidays: HolidayCfg[];
  tap_action?: LauncherAction;
}

export interface StepResult {
  label: string;
  entity: string;
  ok: boolean;
  message: string;
  /** A plain-language warning (for example "No devices configured") rather than a failed call. */
  warn?: boolean;
  /**
   * Machine-readable outcome the UI reacts to. "lost-snapshot-risk": nothing was changed
   * because activating now would record the holiday look as "normal"; the caller must ask
   * the user and, if they agree, call again with keepCurrentAsNormal.
   */
  code?: "lost-snapshot-risk";
}

export interface PlanStep {
  label: string;
  entity: string;
  domain: string;
  service: string;
  data: Record<string, unknown>;
  target?: Record<string, unknown>;
  /** Label of an earlier step in the same batch. This step is skipped when that one failed. */
  requires?: string;
}
