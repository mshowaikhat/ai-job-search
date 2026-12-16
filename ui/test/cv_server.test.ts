// A job's CV on the server: read from the profile, tailored, changed in the chat and by hand, and written back to the
// profile only on Save. Every AI call, gate and PDF maker here is a fake; no test calls a model or starts a browser.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { fillProfile } from "../scripts/profile_facts.ts";
import { createApi } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import type { CvView } from "../server/cv/model.ts";
import { cleanHtml, pdfDocument } from "../server/cv/pdf.ts";
import type { CvDeps, CvPage } from "../server/cv/routes.ts";
import { PROFILE, sampleCv, TAILORED } from "../server/cv/sample.ts";
import { open, upsertJob } from "../server/db/index.ts";
import { PROFILE_FILE } from "../server/scoring/rubric.ts";
import { claudeBatchArgs } from "../server/scoring/runtimes.ts";
import { Stop, type BatchCall } from "../server/scoring/score.ts";
import { runTask } from "./task_helper.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const USAGE = { model: "fake", costUsd: 0.01, tokensIn: 1, tokensOut: 1 };
const NOTHING = { reply: "Done.", changes: [], facts: [], question: "" };
const CHANGE = { section: "", id: "", text: "", items: [], groups: [], choice: "auto", remember: false };
const FACT = { section: "", id: "", field: "", category: "", text: "", fields: [] };
const kindOf = (call: BatchCall) => (/write back|You convert/.test(call.system) ? "read" : /market researcher/.test(call.system) ? "research" : /You help a candidate/.test(call.system) ? "chat" : "tailor");

// `chat` answers the chat, one answer per turn.
function setup({ chat = [], profile = PROFILE, description = "Build React apps with Docker.", over = {} }: {
  chat?: object[]; profile?: string | null; description?: string | null; over?: Partial<CvDeps>;
} = {}) {
  const { ws, cleanup } = fixtureWorkspace();
  const path = join(ws.repo, "profile", PROFILE_FILE);
  if (profile !== null) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, profile);
  }
  const store = open(ws.db, ws.repo);
  const { id } = upsertJob(store, { ...fixtureJob(1), title: "Frontend Engineer", description });
  store.db.close();
  const calls: { kind: string; call: BatchCall }[] = [];
  const turns = [...chat];
  const deps = fakeDeps();
  const ask: CvDeps["ask"] = async (call) => {
    const kind = kindOf(call);
    calls.push({ kind, call });
    const answer = kind === "read" ? sampleCv() : kind === "tailor" ? TAILORED : kind === "research" ? { description: "A role", seniority: "Mid-level", sources: [{ title: "x", url: "javascript:alert(1)" }, { title: "y", url: "https://example.com/a" }] } : (turns.shift() ?? NOTHING);
    return { answer, usage: USAGE };
  };
  const server = createApi(ws, { ...deps, cv: { ...deps.cv, ask, ...over } });
  cleanups.push(cleanup, () => server.close());
  const app = createApp({ api: server.routes });
  const send = async (path_: string, body?: unknown) => {
    const res = await app.request(`/api/cv${path_}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as CvView & { code?: string } };
  };
  const job = `/job/${encodeURIComponent(id)}`;
  return {
    ws, app, calls, send, id, job,
    read: () => readFileSync(path, "utf8"),
    write: (text: string) => writeFileSync(path, text),
    page: async () => (await (await app.request(`/api/cv${job}`)).json()) as CvPage,
    tailor: (more = {}) => runTask<CvView>(app, { kind: "cvTailor", id, ...more }),
    say: (text: string, more = {}) => runTask<CvView>(app, { kind: "cvChat", id, text, ...more }),
  };
}
const body = (r: { body: unknown }) => r.body as CvView;

test("the CV comes from the profile, which the AI sorts once and again only when it changes", async () => {
  const s = setup();
  expect(await s.page()).toMatchObject({ title: "Frontend Engineer", posting: true, profile: true, record: null });
  const made = await s.tailor();
  expect(made).toMatchObject({ status: 200, body: { cv: { contact: { name: "Alex Morgan" } }, result: { summary: TAILORED.summary }, canUndo: false } });
  await s.tailor();
  expect(s.calls.map((c) => c.kind)).toEqual(["read", "tailor", "tailor"]);
  // What is not for a CV, or is still a placeholder, is not sent.
  expect(s.calls[0]!.call.input).not.toContain("YOUR_GITHUB");
  s.write(`${s.read()}\n- New line\n`);
  await s.tailor();
  expect(s.calls.map((c) => c.kind)).toEqual(["read", "tailor", "tailor", "read", "tailor"]);
  expect((await s.page()).record).toMatchObject({ canUndo: true });
});

test("with a blank profile, no posting or an unknown job, nothing is asked of the AI", async () => {
  const blank = setup({ profile: null });
  expect((await blank.page()).profile).toBe(false);
  expect((await blank.tailor()).body).toMatchObject({ code: "cv_profile" });
  const template = readFileSync(join(import.meta.dir, "..", "..", PROFILE_FILE), "utf8");
  expect((await setup({ profile: template }).page()).profile).toBe(false);
  const bare = setup({ description: null });
  expect((await bare.page()).posting).toBe(false);
  expect((await bare.tailor()).body).toMatchObject({ code: "cv_posting" });
  expect([...blank.calls, ...bare.calls]).toEqual([]);
  expect((await runTask(bare.app, { kind: "cvTailor", id: "nope" })).body).toMatchObject({ code: "not_found" });
  expect((await bare.send("/job/nope")).status).toBe(404);
});

test("a job with no posting can be researched, and only that call may use the web", async () => {
  const s = setup({ description: null });
  expect(body(await s.tailor({ research: true })).job).toMatchObject({ description: "A role", research: { sources: [{ title: "y", url: "https://example.com/a" }] } });
  expect(s.calls.map((c) => [c.kind, c.call.tools])).toEqual([["read", undefined], ["research", ["WebSearch", "WebFetch"]], ["tailor", undefined]]);
  await s.tailor({ tighter: true });
  expect(s.calls.filter((c) => c.kind === "research")).toHaveLength(1);
});

test("the chat rewords, hides and reorders, and Undo takes back one reply at a time", async () => {
  const s = setup({
    chat: [
      { ...NOTHING, changes: [{ ...CHANGE, do: "summary", text: "Software engineer who builds React apps." }, { ...CHANGE, do: "sections", items: ["projects", "experience", "nonsense"] }] },
      { ...NOTHING, changes: [{ ...CHANGE, do: "choose", section: "projects", choice: "never" }] },
    ],
  });
  const first = body(await s.tailor());
  const one = body(await s.say("Make the summary shorter"));
  expect(one.result).toMatchObject({ summary: "Software engineer who builds React apps.", order: ["projects", "experience"] });
  expect(one.messages).toMatchObject([{ role: "user", text: "Make the summary shorter" }, { role: "assistant", changes: 2 }]);
  expect(body(await s.say("Hide my projects")).cv.sectionInclude).toEqual({ projects: "never" });
  const back = body(await s.send(`${s.job}/undo`, {}));
  expect(back.cv.sectionInclude).toEqual({});
  expect(back.messages.at(-1)).toMatchObject({ undone: true });
  expect(body(await s.send(`${s.job}/undo`, {})).result).toEqual(first.result);
  expect(body(await s.send(`${s.job}/undo`, {})).canUndo).toBe(false);
});

test("a choice for every CV is kept for the next job, and Undo takes that back too", async () => {
  const s = setup({ chat: [{ ...NOTHING, changes: [{ ...CHANGE, do: "choose", section: "awards", choice: "never", remember: true }] }] });
  const store = open(s.ws.db, s.ws.repo);
  const other = upsertJob(store, { ...fixtureJob(2), description: "Another" }).id;
  store.db.close();
  await s.tailor();
  await s.say("Never show awards on any CV");
  const next = () => runTask<CvView>(s.app, { kind: "cvTailor", id: other });
  expect(body(await next()).cv.sectionInclude).toEqual({ awards: "never" });
  await s.send(`${s.job}/undo`, {});
  const kept = JSON.parse(readFileSync(join(s.ws.cv, "profile.json"), "utf8")) as { cv: { sectionInclude: object } };
  expect(kept.cv.sectionInclude).toEqual({});
});

test("a new fact changes nothing until Save, which writes exactly the line shown", async () => {
  const s = setup({
    chat: [{
      ...NOTHING, question: "", reply: "Written down.",
      facts: [{ ...FACT, kind: "skill", category: "Tools", text: "Docker" }, { ...FACT, kind: "bullet", section: "experience", id: "exp1", text: "Packaged the dashboard with Docker" }],
    }],
  });
  const before = s.read();
  await s.tailor();
  const asked = body(await s.say("Yes, I used Docker at Brightline"));
  const message = asked.messages.at(-1)!;
  expect(message.facts).toMatchObject([{ line: "- Docker", state: "open" }, { line: "- Packaged the dashboard with Docker", under: "Software Engineer, Brightline Analytics", state: "open" }]);
  expect(asked.result).toEqual(TAILORED);
  expect(s.read()).toBe(before);

  const skipped = body(await s.send(`${s.job}/fact`, { message: message.id, fact: 0, save: false }));
  expect(skipped.messages.at(-1)!.facts![0]!.state).toBe("skipped");
  expect(s.read()).toBe(before);

  const saved = body(await s.send(`${s.job}/fact`, { message: message.id, fact: 1, save: true }));
  expect(saved.result.experience.find((e) => e.id === "exp1")!.bullets).toContain("Packaged the dashboard with Docker");
  const added = s.read().split("\n").filter((l) => !before.split("\n").includes(l));
  expect(added).toEqual(["- Packaged the dashboard with Docker"]);
  expect(s.read().split("\n")).toHaveLength(before.split("\n").length + 1);
  // The profile the app wrote itself is not read by the AI again.
  await s.tailor();
  expect(s.calls.filter((c) => c.kind === "read")).toHaveLength(1);
  await s.send(`${s.job}/undo`, {});

  const undone = body(await s.send(`${s.job}/undo`, {}));
  expect(undone.messages.at(-1)!.facts![1]!.state).toBe("open");
  expect(s.read()).toBe(before);
});

test("a saved fact survives /setup filling the profile in again, and a profile changed elsewhere is not written over", async () => {
  const s = setup({ chat: [{ ...NOTHING, facts: [{ ...FACT, kind: "skill", category: "Tools", text: "Docker" }] }] });
  await s.tailor();
  const asked = body(await s.say("I know Docker"));
  const answer = { message: asked.messages.at(-1)!.id, fact: 0, save: true };
  const own = `${s.read()}\n- Mine\n`;
  s.write(own);
  expect(await s.send(`${s.job}/fact`, answer)).toMatchObject({ status: 409, body: { code: "cv_changed" } });
  expect(s.read()).toBe(own);
  s.write(PROFILE);
  await s.send(`${s.job}/fact`, answer);
  expect(s.read()).toContain("- Docker");
  expect(fillProfile(PROFILE_FILE, s.read(), { name: "Alex Morgan", github: "github.com/alexmorgan-example" })).toContain("- Docker");
  expect(existsSync(join(s.ws.repo, PROFILE_FILE)) && readFileSync(join(s.ws.repo, PROFILE_FILE), "utf8").includes("- Docker")).toBe(false);
});

test("what the AI claims with nothing behind it is left out, or becomes a question", async () => {
  const s = setup({
    chat: [{
      ...NOTHING,
      changes: [
        { ...CHANGE, do: "summary", text: "Engineer at Google with 11 years of experience." },
        { ...CHANGE, do: "skills", groups: [{ category: "Tools", items: ["Git", "Kubernetes"] }] },
        { ...CHANGE, do: "bullets", section: "experience", id: "exp1", items: ["Cut costs by 75% with Terraform"] },
        { ...CHANGE, do: "bullets", section: "experience", id: "not-there", items: ["x"] },
      ],
    }],
  });
  const first = body(await s.tailor());
  const now = body(await s.say("Make me sound better"));
  expect(now.result.summary).toBe(first.result.summary);
  expect(now.result.experience).toEqual(first.result.experience);
  expect(now.result.skills).toEqual([{ category: "Tools", items: ["Git"] }]);
  const said = now.messages.at(-1)!;
  expect(said.left).toContain("Google");
  expect(said.left).toContain("11");
  expect(said.facts!.map((f) => f.line)).toEqual(["- Kubernetes", "- Cut costs by 75% with Terraform"]);
});

test("the interview asks about what is missing until nothing is left or it is stopped", async () => {
  const s = setup({ chat: [{ ...NOTHING, question: "Have you used Docker?" }, { ...NOTHING, question: "Have you used GraphQL?" }, NOTHING, { ...NOTHING, question: "Ignored?" }] });
  await s.tailor();
  expect(body(await s.say("", { interview: true }))).toMatchObject({ interviewing: true, messages: [{ question: "Have you used Docker?" }] });
  const sent = JSON.parse(s.calls.at(-1)!.call.input) as { gaps: { skill: string }[]; interviewing: boolean };
  expect([sent.interviewing, sent.gaps.map((g) => g.skill)]).toEqual([true, ["Docker", "GraphQL"]]);
  expect(body(await s.say("No")).interviewing).toBe(true);
  expect(body(await s.say("No")).interviewing).toBe(false);
  expect(body(await s.say("Hello")).messages.at(-1)!.question).toBeUndefined();
  expect((await s.send(`${s.job}/stop`, {})).body.interviewing).toBe(false);
});

test("words typed on the CV are kept as they are, and writing it again can be undone", async () => {
  const s = setup();
  await s.tailor();
  const typed = { do: "bullets", section: "experience", id: "exp1", bullets: ["Grew revenue by 99%", " "] };
  expect(body(await s.send(`${s.job}/edit`, { edit: typed })).result.experience[0]).toEqual({ id: "exp1", bullets: ["Grew revenue by 99%"] });
  expect((await s.send(`${s.job}/edit`, { edit: { do: "choose" } })).status).toBe(400);
  expect(body(await s.send(`${s.job}/edit`, { onePage: false })).onePage).toBe(false);
  await s.tailor({ tighter: true });
  await s.send(`${s.job}/undo`, {});
  expect((await s.page()).record).toMatchObject({ onePage: false, tighter: false, result: { experience: [{ bullets: ["Grew revenue by 99%"] }, {}] } });
});

test("the AI's limit and an unreadable answer reach the page as what they are, and the message stays", async () => {
  const s = setup({ chat: [{ reply: "" }] });
  await s.tailor();
  expect((await s.say("Hi")).body).toMatchObject({ code: "ai_parse" });
  expect((await s.page()).record!.messages).toMatchObject([{ role: "user", text: "Hi" }]);
  expect(body(await s.say("")).messages).toHaveLength(2);
  const limited = setup({ over: { ask: async () => { throw new Stop("limit", "claude: usage limit reached"); } } });
  expect((await limited.tailor()).body).toMatchObject({ code: "ai_limit" });
});

test("the chat uses the model Settings names, and scoring's own arguments are as they were", async () => {
  const s = setup();
  const save = await s.app.request("/api/settings", { method: "PUT", body: JSON.stringify({ cvChat: { model: "haiku", effort: "low" } }) });
  expect(save.status).toBe(200);
  await s.tailor();
  await s.say("Hi");
  expect(s.calls.at(-1)!.call).toMatchObject({ model: "haiku", effort: "low" });
  const args = claudeBatchArgs({ system: "s", schema: {}, model: "sonnet", effort: null });
  expect(args[args.indexOf("--tools") + 1]).toBe("");
  expect(args).not.toContain("--allowedTools");
});

test("the PDF is made from words, classes and web links alone", () => {
  const dirty = `<section class="a" style="color:red" onclick="x()"><h2>Hi</h2><script>bad()</script><style>p{}</style><img src=x onerror=bad()><font>kept</font>
    <a href="https://ok.example" target="_blank">l</a><a href=" javascript:bad()">m</a><a href="mailto:a@b.c">n</a><iframe src="file:///c:/x">z</iframe><!-- c --></section>`;
  const clean = cleanHtml(dirty);
  expect(clean).toContain('<section class="a"><h2>Hi</h2>');
  expect(clean).toContain("kept");
  expect(clean).toContain('<a href="https://ok.example">l</a><a>m</a><a href="mailto:a@b.c">n</a>');
  expect(clean).not.toMatch(/bad|script|style|iframe|img|font|onclick|<!--/);
  expect(pdfDocument("<p>x</p>", 99, "")).toContain("--cv-fs:11pt");
  expect(pdfDocument("<p>x</p>", 9.5, "")).toContain("--cv-fs:9.5pt");
});

test("the PDF request hands over the CV as drawn and answers with the file", async () => {
  const made: [string, number][] = [];
  const s = setup({ over: { pdf: async (html, size) => (made.push([html, size]), new TextEncoder().encode("%PDF-fake")) } });
  const res = await s.app.request("/api/cv/pdf", { method: "POST", body: JSON.stringify({ html: "<p>CV</p>", fontSize: 10 }) });
  expect([res.headers.get("content-type"), await res.text()]).toEqual(["application/pdf", "%PDF-fake"]);
  expect(made).toEqual([["<p>CV</p>", 10]]);
  expect((await s.send("/pdf", {})).status).toBe(400);
});
