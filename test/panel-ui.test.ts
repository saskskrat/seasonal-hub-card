import { beforeEach, describe, expect, test } from "bun:test";

/**
 * The admin panel, driven in a simulated DOM against a fake app API. It exists because the
 * panel once rendered fine for holidays with no devices and silently died for any holiday that
 * had one (a read-only DOM property was assigned), which unit tests of the backend cannot see.
 */

const hol = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, emoji: "🎄", builtin: true, enabled: true,
  window: { type: "fixed", start: "12-01", end: "12-26" },
  devices: [], speakers: [], music_on_activate: false, revert: { mode: "snapshot", stop_music: true }, ...over,
});

let cfg: Record<string, unknown>;

function install(): void {
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    const body = (o: unknown): Response => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.endsWith("api/state")) {
      const hs = (cfg.holidays as Array<Record<string, unknown>>).map((h) => ({ id: h.id, name: h.name, emoji: h.emoji, enabled: true, in_season: false, active: false, window: "Dec 1 – Dec 26", has_music: false, last: null }));
      return body({ connected: true, time_zone: "UTC", warnings: [], holidays: hs });
    }
    if (u.endsWith("api/config")) {
      if (init?.method === "PUT") cfg = JSON.parse(String(init.body));
      return body({ config: cfg, defaults: cfg.defaults ?? { devices: [], speakers: [], music_on_activate: false, revert: { mode: "snapshot", stop_music: true } }, inherit: cfg.inherit ?? {}, warnings: [] });
    }
    if (u.endsWith("api/entities")) return body({ entities: [{ entity_id: "light.tree", name: "Tree" }, { entity_id: "media_player.kitchen", name: "Kitchen" }] });
    return body({});
  };
}

async function mount(): Promise<HTMLElement> {
  document.body.innerHTML = '<div id="root"></div>';
  install();
  await import(`../app/web/app?${Math.random()}`);
  await new Promise((r) => setTimeout(r, 20));
  return document.getElementById("root") as HTMLElement;
}

const click = (root: HTMLElement, text: string): void => {
  const el = [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  if (!el) throw new Error(`no button containing "${text}"`);
  (el as HTMLButtonElement).click();
};

beforeEach(() => {
  cfg = {
    type: "custom:seasonal-hub-card",
    title: "Seasons",
    confirm_threshold: 5,
    holidays: [
      hol("halloween", "Halloween"),
      hol("christmas", "Christmas", {
        devices: [{ entity: "light.tree", behavior: "on", brightness: 40, effect: "Christmas", color: "#ff0000" }],
        speakers: [{ entity: "media_player.kitchen", volume: 25, shuffle: true }],
        playlist: { uri: "library://playlist/7", name: "Mix" },
      }),
    ],
  };
});

describe("C16 every holiday opens in the editor", () => {
  test("a holiday with no devices opens", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Halloween");
    expect(root.textContent).toContain("Lights and devices");
  });

  test("a holiday WITH a device, a speaker and a playlist opens too (regression)", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    expect(root.textContent).toContain("Lights and devices");
    const inputs = [...root.querySelectorAll("input")].map((i) => i.value);
    expect(inputs).toContain("light.tree");
    expect(inputs).toContain("media_player.kitchen");
  });

  test("the device picker lists lights and switches, not speakers", async () => {
    const root = await mount();
    click(root, "+ Add a device");
    const box = root.querySelector(".picker input") as HTMLInputElement;
    box.dispatchEvent(new Event("focus"));
    const opts = [...root.querySelectorAll(".picker .menu .opt")].map((o) => o.textContent ?? "");
    expect(opts.some((t) => t.includes("light.tree"))).toBe(true);
    expect(opts.some((t) => t.includes("media_player.kitchen"))).toBe(false);
  });
});

describe("C15 main settings in the panel", () => {
  test("the panel opens on Main settings, where devices are added once", async () => {
    const root = await mount();
    expect(root.textContent).toContain("Set things up once here");
    expect(root.textContent).toContain("Lights and devices");
  });

  test("a device added under Main settings is sent with Save as defaults", async () => {
    const root = await mount();
    click(root, "+ Add a device");
    const box = root.querySelector(".picker input") as HTMLInputElement;
    box.dispatchEvent(new Event("focus"));
    const opt = [...root.querySelectorAll(".picker .menu .opt")].find((o) => o.textContent?.includes("light.tree")) as HTMLElement;
    opt.dispatchEvent(new Event("mousedown", { cancelable: true }));
    click(root, "Save changes");
    await new Promise((r) => setTimeout(r, 20));
    expect((cfg.defaults as { devices: Array<{ entity: string }> }).devices[0]?.entity).toBe("light.tree");
  });

  test("a holiday with nothing of its own says it uses the main settings and shows them", async () => {
    cfg.defaults = { devices: [{ entity: "light.tree", behavior: "on" }], speakers: [], music_on_activate: false, revert: { mode: "snapshot", stop_music: true } };
    const root = await mount();
    click(root, "Holidays");
    click(root, "Halloween");
    expect(root.textContent).toContain("Use the main settings");
    expect(root.textContent).toContain("Main settings: light.tree → on");
    const boxes = [...root.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
    expect(boxes.filter((b) => b.checked).length).toBeGreaterThanOrEqual(3);
  });

  test("a holiday with its own devices is shown as customised, and Christmas shows its own list", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    const devicesBox = [...root.querySelectorAll('input[type="checkbox"]')][1] as HTMLInputElement;
    expect(devicesBox.checked).toBe(false);
    expect([...root.querySelectorAll("input")].map((i) => i.value)).toContain("light.tree");
  });

  test("switching a section to the main settings and saving sends the flag", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    const devicesBox = [...root.querySelectorAll('input[type="checkbox"]')][1] as HTMLInputElement;
    devicesBox.checked = true;
    devicesBox.dispatchEvent(new Event("change"));
    click(root, "Save changes");
    await new Promise((r) => setTimeout(r, 20));
    expect((cfg.inherit as Record<string, { devices?: boolean }>).christmas?.devices).toBe(true);
  });
});
