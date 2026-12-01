import { createApi } from "./api.ts";
import { createApp } from "./app.ts";
import { workspace } from "./workspace.ts";

const api = createApi(workspace());
// Loopback only: the API holds the user's own data, and listening wider makes Windows Firewall ask on first start.
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 5180),
  fetch: createApp({ api: api.routes }).fetch,
});
console.log(`UI on ${server.url}`);
