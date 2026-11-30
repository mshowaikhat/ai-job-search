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

// Serves the built UI: real files as they are, every other path as index.html so client routes reload.
export function createApp(distDir = DIST_DIR) {
  const root = resolve(distDir);
  const app = new Hono();
  app.get("/api/health", (c) => c.json({ ok: true }));
  app.get("*", (c) => {
    const target = resolve(root, "." + decodeURIComponent(new URL(c.req.url).pathname));
    if (target !== root && !target.startsWith(root + sep)) return c.notFound();
    return new Response(Bun.file(isFile(target) ? target : join(root, "index.html")));
  });
  return app;
}
