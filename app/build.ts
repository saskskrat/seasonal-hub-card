import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Bundles the server and the admin panel into app/dist (committed, because the Supervisor builds from this folder alone). */
const here = import.meta.dir;
const dist = join(here, "dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "web"), { recursive: true });

const server = await Bun.build({ entrypoints: [join(here, "src/main.ts")], outdir: dist, target: "bun", naming: "server.js", minify: true });
const web = await Bun.build({ entrypoints: [join(here, "web/app.ts")], outdir: join(dist, "web"), target: "browser", naming: "app.js", minify: true });
for (const r of [server, web]) {
  if (!r.success) {
    for (const l of r.logs) console.error(String(l));
    process.exit(1);
  }
}
cpSync(join(here, "web/index.html"), join(dist, "web/index.html"));
cpSync(join(here, "web/app.css"), join(dist, "web/app.css"));
console.log("built app/dist");
