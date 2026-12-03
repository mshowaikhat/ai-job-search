import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.ts";

const dist = mkdtempSync(join(tmpdir(), "ui-dist-"));
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "index.html"), "<!doctype html><div id=root></div>");
writeFileSync(join(dist, "assets", "app.js"), "console.log(1)");
writeFileSync(join(tmpdir(), "outside-ui-dist.txt"), "secret");
const app = createApp({ distDir: dist });
afterAll(() => rmSync(dist, { recursive: true, force: true }));

test("health route answers", async () => {
  expect(await (await app.request("/api/health")).json()).toEqual({ ok: true });
});

test("health names the copy that is serving, so another copy's launcher can tell them apart", async () => {
  expect(await (await createApp({ distDir: dist, copy: "C:/jobs/one" }).request("/api/health")).json()).toEqual({ ok: true, copy: "C:/jobs/one" });
});

test("assets are served as files", async () => {
  expect(await (await app.request("/assets/app.js")).text()).toBe("console.log(1)");
});

test("client routes fall back to index.html", async () => {
  for (const path of ["/", "/tracker", "/less?lang=ar"]) expect(await (await app.request(path)).text()).toContain("id=root");
});

test("paths outside dist are refused", async () => {
  const res = await app.request("/..%2Foutside-ui-dist.txt");
  expect(await res.text()).not.toContain("secret");
});
