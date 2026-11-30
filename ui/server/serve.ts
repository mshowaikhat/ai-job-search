import { createApi } from "./api.ts";
import { createApp } from "./app.ts";
import { workspace } from "./workspace.ts";

const api = createApi(workspace());
const server = Bun.serve({ port: Number(process.env.PORT ?? 5180), fetch: createApp({ api: api.routes }).fetch });
console.log(`UI on ${server.url}`);
