import { resolve } from "node:path";
import { createApi } from "./api.ts";
import { createApp } from "./app.ts";
import { workspace } from "./workspace.ts";

// KSA_ROOT points the server at another folder's profile/ (a scratch copy); the repo by default.
const api = createApi(workspace(process.env.KSA_ROOT ? resolve(process.env.KSA_ROOT) : undefined));
// Loopback only: the API holds the user's own data, and listening wider makes Windows Firewall ask on first start.
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 5180),
  fetch: createApp({ api: api.routes, copy: resolve(import.meta.dir, "..", "..") }).fetch,
  // A backstop only: long work runs as a background task (tasks.ts) and answers at once. Bun's default of 10 s cut the
  // older routes that still wait for it; 255 s is Bun's ceiling.
  idleTimeout: 255,
});
console.log(`UI on ${server.url}`);
// Posting texts a stop of the app left waiting are read now, and scored after, with no press of Find new jobs.
void api.resume();
