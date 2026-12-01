// Runs impeccable's read-only rule checker on every screen of the shell, plus the suggested companies and the open "Add a company" sheet,
// in both languages, both widths and both themes, with transparency forced on. Same page setup as shots.ts:
// headless agent-browser drives the page and impeccable scans it as shown through the session's CDP port.
//
//   bun scripts/impeccable.ts [--tag <pr>] [--skip-build]
//
// impeccable is not a dependency. It runs through npx at the pinned version below, from a scratch folder
// outside the repo, with telemetry off, and only its `detect` command. Exits 1 when it finds anything.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemRunner } from "../server/fetch/ladder.ts";
import { SCREENS } from "../src/screens.ts";
import { mediaEmulator, type MediaEmulator } from "./cdp_media.ts";
import { serveScenarios } from "./scenarios.ts";
import { browserSession, evalJson } from "./shots.ts";

// Pinned to a release at least 7 days old, the same policy as bunfig.toml's minimumReleaseAge.
export const IMPECCABLE = "impeccable@4.10.0";
const LANGS = ["en", "ar"] as const;
const THEMES = ["light", "dark"] as const;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  // A half-screen snapped window: the narrowest the desktop app is designed for.
  { width: 720, height: 900 },
] as const;
const TIMEOUT_MS = 120_000;
// Two frames first: a transition that an opening dialog is about to start is not in getAnimations() until then.
const SETTLED_JS = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))).then(() => document.fonts.ready).then(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => 0)))).then(() => '1')";

type Finding = { antipattern: string; snippet: string; severity?: string };
type Scan = { header: string; findings: Finding[]; error?: string };

const npx = process.platform === "win32" ? "npx.cmd" : "npx";

async function impeccable(cwd: string, args: string[]) {
  const proc = Bun.spawn([npx, "-y", IMPECCABLE, ...args], { cwd, stdout: "pipe", stderr: "pipe", windowsHide: true });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, stdout, stderr };
}

// Each session's browser holds one page, so the server's host picks it. A full URL would carry `&`, which
// Windows refuses to pass to npx.cmd.
async function detect(cwd: string, cdpUrl: string, host: string): Promise<Finding[]> {
  const out = await impeccable(cwd, ["detect", "--json", "--cdp", new URL(cdpUrl).port, "--target", host]);
  try {
    return JSON.parse(out.stdout) as Finding[];
  } catch {
    throw new Error(`detect exited ${out.code}: ${(out.stderr || out.stdout).trim().slice(-300)}`);
  }
}

const TAG = process.argv.includes("--tag") ? process.argv[process.argv.indexOf("--tag") + 1] ?? "local" : "local";

async function runSession(servers: ReturnType<typeof serveScenarios>, cwd: string, lang: (typeof LANGS)[number], viewport: (typeof VIEWPORTS)[number]) {
  const base = servers.base("normal", lang);
  // Named by the run's tag too, so runs from two checkouts at once never share a browser.
  const session = `impeccable-${TAG}-${lang}-${viewport.width}`;
  const ab = browserSession(session);
  const scans: Scan[] = [];
  let media: MediaEmulator | undefined;
  try {
    await ab("open", `${base}/?lang=${lang}`);
    await ab("set", "viewport", String(viewport.width), String(viewport.height));
    const cdpUrl = String((await ab("get", "cdp-url")).cdpUrl);
    media = await mediaEmulator(cdpUrl, base);
    for (const theme of THEMES) {
      await media.set(theme);
      for (const screen of SCREENS) {
        for (const scenario of screen.scenarios) {
          const at = servers.base(scenario, lang);
          const url = `${at}${screen.path}?lang=${lang}&scenario=${scenario}`;
          const where = `${screen.id} ${viewport.width}x${viewport.height} ${lang} ${theme}`;
          await ab("open", url);
          await ab("wait", `main[data-screen="${screen.id}"]`);
          await evalJson(ab, SETTLED_JS);
          scans.push(await scan(`${where} ${scenario}`, () => detect(cwd, cdpUrl, new URL(at).host)));
          if (screen.id === "companies" && scenario === "normal") {
            await ab("click", 'main [data-action="suggest"]');
            await ab("wait", '[data-slot="suggestions"] li');
            await evalJson(ab, SETTLED_JS);
            scans.push(await scan(`companies+suggested ${viewport.width}x${viewport.height} ${lang} ${theme}`, () => detect(cwd, cdpUrl, new URL(at).host)));
            await ab("click", 'main [data-action="add-company"]');
            await ab("wait", '[data-surface="sheet"]');
            await evalJson(ab, SETTLED_JS);
            scans.push(await scan(`companies+add ${viewport.width}x${viewport.height} ${lang} ${theme}`, () => detect(cwd, cdpUrl, new URL(at).host)));
          }
        }
      }
    }
  } catch (e) {
    scans.push({ header: session, findings: [], error: e instanceof Error ? e.message : String(e) });
  } finally {
    media?.close();
    await systemRunner.exec(["agent-browser", "--session", session, "close"], TIMEOUT_MS);
  }
  return scans;
}

async function scan(header: string, run: () => Promise<Finding[]>): Promise<Scan> {
  try {
    return { header, findings: await run() };
  } catch (e) {
    return { header, findings: [], error: e instanceof Error ? e.message : String(e) };
  }
}

if (import.meta.main) {
  const uiDir = join(import.meta.dir, "..");
  if (!process.argv.includes("--skip-build")) {
    const build = Bun.spawnSync([process.execPath, "run", "build"], { cwd: uiDir, stdout: "inherit", stderr: "inherit", windowsHide: true });
    if (build.exitCode !== 0) process.exit(1);
  }
  const cwd = mkdtempSync(join(tmpdir(), "impeccable-"));
  const telemetry = await impeccable(cwd, ["telemetry", "off"]);
  if (telemetry.code !== 0) {
    console.error(`could not turn impeccable telemetry off: ${telemetry.stderr.trim()}`);
    process.exit(1);
  }
  // The same made-up user shots.ts screenshots.
  const servers = serveScenarios();
  const results = await Promise.all(LANGS.flatMap((lang) => VIEWPORTS.map((vp) => runSession(servers, cwd, lang, vp))));
  await servers.stop();
  rmSync(cwd, { recursive: true, force: true });

  const scans = results.flat().sort((a, b) => a.header.localeCompare(b.header));
  const lines = [IMPECCABLE];
  let failures = 0;
  let advisories = 0;
  for (const s of scans) {
    lines.push(`=== ${s.header}`);
    if (s.error) lines.push(`  [driver] ${s.error}`);
    for (const f of s.findings) {
      const advisory = f.severity === "advisory";
      if (advisory) advisories++;
      else failures++;
      lines.push(`  [${f.antipattern}]${advisory ? " (advisory)" : ""} ${f.snippet}`);
    }
  }
  const errors = scans.filter((s) => s.error).length;
  const expected = LANGS.length * VIEWPORTS.length * THEMES.length * (SCREENS.reduce((n, s) => n + s.scenarios.length, 0) + 2);
  lines.push(
    `${IMPECCABLE}: ${failures} findings, ${advisories} advisory, ${scans.length - errors}/${expected} scans` +
      (errors ? `, ${errors} driver errors` : ""),
  );
  console.log(lines.join("\n"));
  process.exit(failures || errors || scans.length !== expected ? 1 : 0);
}
