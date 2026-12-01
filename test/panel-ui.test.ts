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
let added: Array<{ path: string | null; view: number; card: string }> = [];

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
    if (u.endsWith("api/dashboards")) return body({ dashboards: [{ url_path: null, title: "Overview" }, { url_path: "johnhub", title: "JohnHub" }, { url_path: "tablet", title: "Tablet" }] });
    if (u.includes("api/dashboards/views")) return body({ views: [{ index: 0, title: "Home", type: "sections" }, { index: 1, title: "Kiosk", type: "panel" }] });
    if (u.endsWith("api/dashboards/add")) { added.push(JSON.parse(String(init?.body))); return body({ backup: "2026-11-29T10-00-00-000Z-abcd", message: 'Added to "Home".' }); }
    if (u.endsWith("api/dashboards/undo")) return body({ message: "Undone: the dashboard is back as it was." });
    if (u.endsWith("api/entities")) return body({ entities: [{ entity_id: "light.tree", name: "Tree", caps: { colour: true, dimmable: true, effects: ["Aurora", "Christmas"] } }, { entity_id: "scene.christmas_tree", name: "Christmas Tree" }, { entity_id: "media_player.kitchen", name: "Kitchen" }] });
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

/** The "Use the main settings" switches, in page order: devices, music, revert. */
const useMainBoxes = (root: HTMLElement): HTMLInputElement[] =>
  ([...root.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]).filter((b) => b.closest("label")?.textContent?.includes("Use the main settings"));

beforeEach(() => {
  localStorage.clear();
  added = [];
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
    const boxes = useMainBoxes(root);
    expect(boxes.filter((b) => b.checked).length).toBeGreaterThanOrEqual(3);
  });

  test("a holiday with its own devices is shown as customised, and Christmas shows its own list", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    const devicesBox = useMainBoxes(root)[0] as HTMLInputElement;
    expect(devicesBox.checked).toBe(false);
    expect([...root.querySelectorAll("input")].map((i) => i.value)).toContain("light.tree");
  });

  test("switching a section to the main settings and saving sends the flag", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    const devicesBox = useMainBoxes(root)[0] as HTMLInputElement;
    devicesBox.checked = true;
    devicesBox.dispatchEvent(new Event("change"));
    click(root, "Save changes");
    await new Promise((r) => setTimeout(r, 20));
    expect((cfg.inherit as Record<string, { devices?: boolean }>).christmas?.devices).toBe(true);
  });
});

describe("V1 holiday looks and discovery in the panel", () => {
  test("a new device defaults to the holiday look and says what it will do", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    click(root, "+ Add a device");
    const box = [...root.querySelectorAll(".picker input")].find((i) => (i as HTMLInputElement).value === "" && (i as HTMLInputElement).placeholder.startsWith("Search or type")) as HTMLInputElement;
    box.value = "light.tree";
    box.dispatchEvent(new Event("change"));
    expect(root.textContent).toContain("Will use:");
    expect(root.textContent).toContain('effect "Christmas"');
    expect(root.textContent).toContain("2 effects available");
  });

  test("the holiday shows its look and the effects found in the home", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    expect(root.textContent).toContain("Holiday look");
    expect(root.textContent).toContain("Found in your home: Tree → Christmas");
  });

  test("a scene named for the holiday is offered and added with one click", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    click(root, "+ Christmas Tree");
    expect([...root.querySelectorAll("input")].map((i) => i.value)).toContain("scene.christmas_tree");
  });

  test("the effect picker lists what the lights offer", async () => {
    const root = await mount();
    click(root, "Holidays");
    click(root, "Christmas");
    const box = [...root.querySelectorAll(".picker input")].find((i) => (i as HTMLInputElement).placeholder.startsWith("Automatic")) as HTMLInputElement;
    box.dispatchEvent(new Event("focus"));
    const opts = [...root.querySelectorAll(".picker .menu .opt")].map((o) => o.textContent ?? "");
    expect(opts).toContain("Aurora");
    expect(opts).toContain("Christmas");
  });
});

describe("V3 add a card to a dashboard from the panel", () => {
  test("pressing Add sends the chosen dashboard, view and card, then offers Undo", async () => {
    const root = await mount();
    click(root, "Dashboard cards");
    await new Promise((r) => setTimeout(r, 30));
    expect(root.textContent).toContain("Add to a dashboard");
    click(root, "Add to the dashboard above");
    await new Promise((r) => setTimeout(r, 20));
    expect(added).toEqual([{ path: null, view: 0, card: "current" }]);
    expect(root.textContent).toContain('Added to "Home".');
    click(root, "Undo the last add");
    await new Promise((r) => setTimeout(r, 20));
    expect(root.textContent).toContain("the dashboard is back as it was");
  });

  test("the current holiday card leads as recommended and the per-holiday cards say v1, older method", async () => {
    const root = await mount();
    click(root, "Dashboard cards");
    await new Promise((r) => setTimeout(r, 30));
    const titles = [...root.querySelectorAll(".card strong")].map((x) => x.textContent ?? "");
    expect(titles[1]).toContain("Current holiday card");
    expect(root.textContent).toContain("Recommended");
    expect(root.textContent).toContain("v1 · older method");
    expect(titles.some((t) => t.includes("(v1, older method)"))).toBe(true);
  });

  test("a panel view is never offered as a place to add", async () => {
    const root = await mount();
    click(root, "Dashboard cards");
    await new Promise((r) => setTimeout(r, 30));
    expect([...root.querySelectorAll("option")].map((o) => o.textContent)).not.toContain("Kiosk");
  });
});

describe("V4 the dashboard picker starts where the person already is", () => {
  const picked = (root: HTMLElement): string => {
    const sel = [...root.querySelectorAll("select")].find((x) => [...x.options].some((o) => o.textContent === "JohnHub")) as HTMLSelectElement;
    return sel.options[sel.selectedIndex]?.textContent ?? "";
  };

  test("with nothing remembered it uses the dashboard set as the person's own default", async () => {
    localStorage.setItem("defaultPanel", JSON.stringify("johnhub"));
    const root = await mount();
    click(root, "Dashboard cards");
    await new Promise((r) => setTimeout(r, 40));
    expect(picked(root)).toBe("JohnHub");
  });

  test("with no default set it falls back to the Overview", async () => {
    const root = await mount();
    click(root, "Dashboard cards");
    await new Promise((r) => setTimeout(r, 40));
    expect(picked(root)).toBe("Overview");
  });

  test("a choice made once is remembered next time, over the default", async () => {
    localStorage.setItem("defaultPanel", JSON.stringify("johnhub"));
    let root = await mount();
    click(root, "Dashboard cards");
    await new Promise((r) => setTimeout(r, 40));
    const sel = [...root.querySelectorAll("select")].find((x) => [...x.options].some((o) => o.textContent === "Tablet")) as HTMLSelectElement;
    sel.value = "tablet";
    sel.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 40));
    root = await mount();
    click(root, "Dashboard cards");
    await new Promise((r) => setTimeout(r, 40));
    expect(picked(root)).toBe("Tablet");
  });
});

describe("V5 ambience switches", () => {
  const box = (root: HTMLElement, label: string): HTMLInputElement =>
    [...root.querySelectorAll('input[type="checkbox"]')].find((b) => b.closest("label")?.textContent?.includes(label)) as HTMLInputElement;

  test("both are on by default, and turning snow off is saved", async () => {
    const root = await mount();
    expect(box(root, "Falling snow").checked).toBe(true);
    expect(box(root, "Falling leaves").checked).toBe(true);
    const snow = box(root, "Falling snow");
    snow.checked = false;
    snow.dispatchEvent(new Event("change"));
    click(root, "Save changes");
    await new Promise((r) => setTimeout(r, 20));
    expect((cfg.ambience as { snow: boolean; leaves: boolean })).toEqual({ snow: false, leaves: true });
  });
});
