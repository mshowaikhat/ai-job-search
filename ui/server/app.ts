import { statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { Hono } from "hono";

export const DIST_DIR = join(import.meta.dir, "..", "dist");

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// Serves the API under /api and the built UI: real files as they are, every
// other path as index.html so client routes reload. `copy` is the folder of the copy of the app that is serving:
// health reports it, so the launcher of another copy does not open this one as its own.
export function createApp({ distDir = DIST_DIR, api, copy }: { distDir?: string; api?: Hono; copy?: string } = {}) {
  const root = resolve(distDir);
  const app = new Hono();
  app.get("/api/health", (c) => c.json({ ok: true, ...(copy && { copy }) }));
  if (api) app.route("/api", api);
  app.all("/api/*", (c) => c.json({ error: "no such API route", code: "bad_request" }, 404));
  app.get("*", (c) => {
    const target = resolve(root, "." + decodeURIComponent(new URL(c.req.url).pathname));
    if (target !== root && !target.startsWith(root + sep)) return c.notFound();
    return new Response(Bun.file(isFile(target) ? target : join(root, "index.html")));
  });
  return app;
}
