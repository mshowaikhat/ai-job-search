import { createApp } from "./app.ts";

const server = Bun.serve({ port: Number(process.env.PORT ?? 5180), fetch: createApp().fetch });
console.log(`UI on ${server.url}`);
