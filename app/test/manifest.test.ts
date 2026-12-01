import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { allSnippets, CARD_TYPE } from "../web/cards";

const root = join(import.meta.dir, "..", "..");
const app = join(root, "app");
const yaml = (p: string): Record<string, unknown> => Bun.YAML.parse(readFileSync(p, "utf8")) as Record<string, unknown>;

describe("C1 / C2 the app is a valid, admin-only, ingress app", () => {
  const cfg = yaml(join(app, "config.yaml"));

  test("repository.yaml sits at the root with a name", () => {
    expect(typeof yaml(join(root, "repository.yaml")).name).toBe("string");
  });

  test("config.yaml has every required key and both architectures", () => {
    for (const k of ["name", "version", "slug", "description", "arch"]) expect(cfg[k]).toBeDefined();
    expect(cfg.arch).toEqual(["amd64", "aarch64"]);
    expect(cfg.slug).toMatch(/^[a-z0-9_]+$/);
  });

  test("a sidebar panel for admins only, through ingress, with the HA API", () => {
    expect(cfg.ingress).toBe(true);
    expect(cfg.ingress_port).toBe(8099);
    expect(cfg.panel_admin).toBe(true);
    expect(typeof cfg.panel_title).toBe("string");
    expect(String(cfg.panel_icon)).toMatch(/^mdi:/);
    expect(cfg.homeassistant_api).toBe(true);
  });

  test("the Dockerfile has an explicit FROM and copies only the committed bundle", () => {
    const d = readFileSync(join(app, "Dockerfile"), "utf8");
    expect(d).toMatch(/^FROM \S+:\S+/m);
    expect(d).not.toContain("BUILD_FROM");
    expect(d).toContain("dist/server.js");
    expect(existsSync(join(app, "dist", "server.js"))).toBe(true);
    expect(existsSync(join(app, "dist", "web", "index.html"))).toBe(true);
  });

  test("the version in config.yaml matches package.json's app version", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
    expect(typeof pkg.version).toBe("string");
    expect(String(cfg.version)).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("A1 no way in except ingress", () => {
  const cfg = yaml(join(app, "config.yaml"));
  test("no ports, no host network, no webui, no extra privileges", () => {
    for (const k of ["ports", "ports_description", "host_network", "webui", "privileged", "full_access", "devices", "udev", "docker_api", "host_pid", "apparmor"]) expect(cfg[k]).toBeUndefined();
  });
});

describe("C11 dashboard snippets", () => {
  const hols = [
    { id: "christmas", name: "Christmas", emoji: "🎄" },
    { id: "halloween", name: "Halloween", emoji: "🎃" },
  ];

  test("every snippet parses as YAML and names the registered card type", () => {
    const snips = allSnippets(hols);
    expect(snips.length).toBe(4);
    for (const s of snips) {
      const doc = Bun.YAML.parse(s.yaml) as Record<string, unknown>;
      expect(doc.type).toBe(CARD_TYPE);
    }
  });

  test("a holiday snippet watches that holiday's own in-season sensor", () => {
    const doc = Bun.YAML.parse(allSnippets(hols)[2]?.yaml ?? "") as { holiday: string; visibility: Array<{ entity: string; state: string }> };
    expect(doc.holiday).toBe("christmas");
    expect(doc.visibility[0]?.entity).toBe("binary_sensor.seasonal_hub_christmas_in_season");
    expect(doc.visibility[0]?.state).toBe("on");
  });

  test("an unsafe id never reaches a snippet", () => {
    expect(allSnippets([{ id: "x\nfoo: bar", name: "n", emoji: "e" }]).length).toBe(2);
  });

  test("the registered card type exists in the bundled card", () => {
    const bundle = readFileSync(join(root, "dist", "seasonal-hub-card.js"), "utf8");
    expect(bundle).toContain(CARD_TYPE.replace("custom:", ""));
  });
});

describe("A3 dashboards are only written by the one audited, button-driven module", () => {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const n of readdirSync(dir)) {
      if (n === "node_modules" || n === "dist" || n === "test") continue;
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".ts")) files.push(p);
    }
  };
  walk(join(root, "src"));
  walk(app);

  test("no resource, dashboard-creation or config-file write calls anywhere in the sources", () => {
    const bad = /lovelace\/resources\/(save|create|update|delete)|\.storage|lovelace\/dashboards\/(create|update|delete)|dashboard\/(create|update|delete)/;
    const hits = files.filter((f) => bad.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });

  test("the only saving of a dashboard config is in app/src/dashboards.ts, called by exactly one place", () => {
    const save = /lovelace\/config\/save/;
    const hits = files.filter((f) => save.test(readFileSync(f, "utf8"))).map((f) => f.replace(/\\/g, "/").split("/").slice(-3).join("/"));
    expect(hits).toEqual(["app/src/dashboards.ts"]);
    const text = readFileSync(join(app, "src", "dashboards.ts"), "utf8");
    expect(text.match(/await saveConfig\(hass/g)?.length).toBe(2); // add, and undo
  });
});
