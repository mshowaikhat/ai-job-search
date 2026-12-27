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

// The names this computer has for itself.
const HERE = new Set(["localhost", "127.0.0.1", "[::1]"]);
const isHere = (url: string) => URL.canParse(url) && HERE.has(new URL(url).hostname);

// Serves the API under /api and the built UI: real files as they are, every
// other path as index.html so client routes reload. `copy` is the folder of the copy of the app that is serving:
// health reports it, so the launcher of another copy does not open this one as its own.
export function createApp({ distDir = DIST_DIR, api, copy }: { distDir?: string; api?: Hono; copy?: string } = {}) {
  const root = resolve(distDir);
  const app = new Hono();
  // Any website open in the browser can send a request to this computer, and one can point its own name here. The
  // browser names the sending page in Origin and the name it asked for in Host, so only the app's own pages are
  // answered. A program (the launcher, a script) sends no Origin.
  app.use("/api/*", async (c, next) => {
    const from = c.req.header("Origin");
    if (isHere(c.req.url) && (from === undefined || isHere(from))) return next();
    return c.json({ error: "only the app's own pages on this computer may ask this", code: "bad_request" }, 403);
  });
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
