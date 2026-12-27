// A web page open in the same browser can send requests to this computer. The app answers its own pages only.
import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createApp } from "../server/app.ts";

const changed: string[] = [];
const api = new Hono();
api.get("/jobs", (c) => c.json({ jobs: ["one"] }));
api.post("/save", async (c) => {
  changed.push(await c.req.text());
  return c.json({ ok: true });
});
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createApp({ api, copy: "here" }).fetch });
afterAll(() => server.stop(true));

const base = `http://127.0.0.1:${server.port}`;
const save = (headers: Record<string, string>) => fetch(`${base}/api/save`, { method: "POST", body: "x", headers });

describe("requests to the app's server", () => {
  test("a page of another website changes nothing", async () => {
    changed.length = 0;
    for (const origin of ["https://example.com", "http://localhost.example.com", "http://127.0.0.1.example.com:5180", "null"]) {
      expect((await save({ Origin: origin, "Content-Type": "text/plain" })).status).toBe(403);
    }
    expect(changed).toEqual([]);
  });

  test("a website whose name was pointed at this computer reads and changes nothing", async () => {
    changed.length = 0;
    const Host = `example.com:${server.port}`;
    expect((await fetch(`${base}/api/jobs`, { headers: { Host } })).status).toBe(403);
    expect((await save({ Host, Origin: `http://${Host}` })).status).toBe(403);
    expect(changed).toEqual([]);
  });

  test("the app's own pages, the dev server's and programs on this computer work", async () => {
    for (const origin of [`http://localhost:${server.port}`, base, "http://localhost:5173", `http://[::1]:${server.port}`]) {
      expect((await save({ Origin: origin })).status).toBe(200);
    }
    expect((await save({})).status).toBe(200);
    expect(await (await fetch(`${base}/api/health`)).json()).toEqual({ ok: true, copy: "here" });
    expect((await fetch(`${base}/api/jobs`, { headers: { Host: `localhost:${server.port}` } })).status).toBe(200);
  });
});
