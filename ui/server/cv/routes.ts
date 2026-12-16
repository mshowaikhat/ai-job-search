// A job's CV on the server: its background work, its requests, and what each of them checks. Mounted by api.ts.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Stop, type Gate, type ScoringProblem } from "../scoring/score.ts";
import type { Workspace } from "../workspace.ts";
import { isObj, str, strings, type CvAsk, type CvChatChoice } from "./ask.ts";
import { applyOp, choose, isBullets, showFact, type Op } from "./changes.ts";
import { chatTurn } from "./chat.ts";
import { canTailor, carryChoices, MAX_POSTING, newId, SECTIONS, viewOf, type ChatMessage, type Cv, type CvJob, type CvRecord, type CvView, type Include, type Past, type ToggleKey } from "./model.ts";
import { MAX_HTML, NoBrowser, type PdfMaker } from "./pdf.ts";
import { NoProfile, profileCv, readProfile, restoreProfile, saveFact } from "./profile.ts";
import { researchJob } from "./research.ts";
import { BadCvFile, CvChanged, loadProfileCv, loadRecord, saveProfileCv, saveRecord } from "./store.ts";
import { tailorCv } from "./tailor.ts";

// What a tailored CV needs from outside; fakes in tests, which never call a model, start a browser or run Python.
export interface CvDeps {
  ask: CvAsk;
  gate: Gate;
  pdf: PdfMaker;
}

export type CvErrorCode = `ai_${ScoringProblem}` | "cv_changed" | "cv_file" | "cv_empty" | "cv_profile" | "cv_posting" | "no_browser";
// A refusal the page words itself, by its code.
export class CvRefused extends Error {
  constructor(readonly code: CvErrorCode | "bad_request" | "not_found", message: string, readonly status: 400 | 404 | 409 | 413 | 422 = 422) {
    super(message);
  }
}

// A job from the Inbox or the Tracker, as its CV needs it.
export type CvSource = { id: string; title: string; company: string; location: string; description: string };
// What the page opens with. `posting` is false when the job has no posting text to tailor to.
export type CvPage = { title: string; company: string; posting: boolean; profile: boolean; record: CvView | null };

type Lang = "en" | "ar";
export type CvStart =
  | { kind: "cvTailor"; id: string; tighter: boolean; onePage: boolean; research: boolean; lang: Lang }
  // With no text, `interview` starts the questions, and a plain call asks again about the last message.
  | { kind: "cvChat"; id: string; text: string; interview: boolean; lang: Lang };
export type CvResults = { cvTailor: CvView; cvChat: CvView };

const bad = (message: string) => new CvRefused("bad_request", message, 400);
const MAX_BODY = 1024 * 1024;
const MAX_TEXT = 4000;

// Any failure of the CV's own modules as the refusal the page knows.
function refusal(err: unknown): unknown {
  if (err instanceof Stop) return new CvRefused(`ai_${err.problem}`, err.message);
  if (err instanceof CvChanged) return new CvRefused("cv_changed", err.message, 409);
  if (err instanceof BadCvFile) return new CvRefused("cv_file", err.message, 409);
  if (err instanceof NoProfile) return new CvRefused("cv_profile", err.message);
  if (err instanceof NoBrowser) return new CvRefused("no_browser", err.message);
  return err;
}
async function guarded<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw refusal(err);
  }
}

const cut = (v: unknown, max: number) => str(v).slice(0, max);

// A CV task from a request body, every field checked; null when the body asks for another kind.
export function cvStart(sent: unknown): CvStart | null {
  if (!isObj(sent) || (sent.kind !== "cvTailor" && sent.kind !== "cvChat")) return null;
  const id = cut(sent.id, 500);
  if (!id) throw bad('send "id"');
  const lang: Lang = sent.lang === "ar" ? "ar" : "en";
  if (sent.kind === "cvTailor") return { kind: sent.kind, id, tighter: sent.tighter === true, onePage: sent.onePage !== false, research: sent.research === true, lang };
  return { kind: sent.kind, id, text: cut(sent.text, MAX_TEXT), interview: sent.interview === true, lang };
}

// The posting as the AI may read it: hidden text and invisible characters are gone (tools/posting_guard.py).
function gated(gate: Gate, posting: string): string {
  const dir = mkdtempSync(join(tmpdir(), "job-search-cv-"));
  try {
    const out = join(dir, "posting.txt");
    if (!gate(posting, out)) throw new CvRefused("cv_posting", "the posting has no text to read");
    return readFileSync(out, "utf8").replace(/\r\n/g, "\n").trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The CV as it is now, as one step Undo can take back.
const past = ({ cv, result, job, onePage, tighter }: CvRecord, more: Pick<Past, "message" | "fact" | "profile" | "remembered">): Past => ({ cv, result, job, onePage, tighter, ...more });
const edited = (messages: ChatMessage[], id: string | null, change: (m: ChatMessage) => ChatMessage) => messages.map((m) => (m.id === id ? change(m) : m));

const choiceOf = (cv: Cv, section: ToggleKey, id: string): Include =>
  (id ? SECTIONS.flatMap((s) => (s.key === section ? cv[s.key] : [])).find((e) => e.id === id)?.include : cv.sectionInclude[section]) ?? "auto";

export type CvContext = { source: (id: string) => CvSource | null; chat: () => CvChatChoice };

type Start<K extends CvStart["kind"]> = Extract<CvStart, { kind: K }>;
// The work behind each CV task.
export const cvWork = (ws: Workspace, deps: CvDeps, { source, chat }: CvContext) => {
  const record = (id: string): CvRecord => {
    const found = loadRecord(ws, id);
    if (!found) throw new CvRefused("not_found", "this job has no CV yet", 404);
    return found;
  };
  // Applies one change made by hand or by the chat, as a step of its own.
  const commit = (next: CvRecord): CvView => viewOf(saveRecord(ws, next));

  return {
    page: (id: string): CvPage => {
      const job = source(id);
      if (!job) throw new CvRefused("not_found", "no such job", 404);
      let profile = true;
      try {
        readProfile(ws);
      } catch (err) {
        if (!(err instanceof NoProfile)) throw err;
        profile = false;
      }
      const kept = loadRecord(ws, id);
      return { title: job.title, company: job.company, posting: Boolean(job.description.trim()), profile, record: kept && viewOf(kept) };
    },

    tailor: ({ id, tighter, onePage, research, lang }: Start<"cvTailor">) =>
      guarded(async () => {
        const from = source(id);
        if (!from) throw new CvRefused("not_found", "no such job", 404);
        readProfile(ws);
        const start = loadRecord(ws, id);
        // Written again, a researched description is used as it was.
        const posting = from.description.trim();
        if (!posting && !research && !start?.job.research) throw new CvRefused("cv_posting", "the job has no posting text");
        const read = await profileCv(ws, deps.ask);
        // What was hidden or kept on this job's CV stays so.
        const cv = start ? carryChoices(start.cv, read) : read;
        if (!canTailor(cv)) throw new CvRefused("cv_empty", "the profile has no experience, projects or education");
        let job: CvJob;
        if (posting) job = { title: from.title, company: from.company, location: from.location, description: gated(deps.gate, posting.slice(0, MAX_POSTING)), research: null };
        else if (start?.job.research && !research) job = start.job;
        else {
          const { description, seniority, sources } = await researchJob(deps.ask, from);
          job = { title: from.title, company: from.company, location: from.location, description, research: { seniority, sources } };
        }
        const { result } = await tailorCv(deps.ask, { cv, job, onePage, tighter, lang });
        // The chat may have gone on meanwhile, and its words stay.
        const now = loadRecord(ws, id);
        const order = now?.result.order;
        const headline = now?.result.headline;
        return commit({
          v: 2, key: id, at: new Date().toISOString(), job, onePage, tighter, cv,
          result: { ...result, ...(order ? { order } : {}), ...(headline === undefined ? {} : { headline }) },
          messages: now?.messages ?? [], interviewing: now?.interviewing ?? false,
          history: now ? [...now.history, past(now, { message: null })] : [],
        });
      }),

    chat: ({ id, text, interview, lang }: Start<"cvChat">) =>
      guarded(async () => {
        let asked = record(id);
        const mine: ChatMessage[] = text ? [{ id: newId(), role: "user", text }] : [];
        if (mine.length || interview) asked = saveRecord(ws, { ...asked, messages: [...asked.messages, ...mine], interviewing: asked.interviewing || interview });
        const turn = await chatTurn(deps.ask, asked, { profile: readProfile(ws), lang, ...chat() });
        const now = record(id);
        if (now.at !== asked.at) throw new CvChanged("the CV was written again since");
        let made = { cv: now.cv, result: now.result };
        for (const op of turn.ops) made = applyOp(made, op);
        // A choice for every CV is kept with the profile's own.
        const kept = loadProfileCv(ws);
        const remembered: NonNullable<Past["remembered"]> = [];
        if (kept) {
          let cv = kept.cv;
          for (const op of turn.ops) {
            if (op.do !== "choose" || !op.remember) continue;
            remembered.push({ section: op.section, id: op.id, choice: choiceOf(cv, op.section, op.id) });
            cv = choose(cv, op.section, op.id, op.choice);
          }
          if (remembered.length) saveProfileCv(ws, { ...kept, cv });
        }
        return commit({
          ...now, ...made, messages: [...now.messages, turn.message], interviewing: now.interviewing && !turn.done,
          history: turn.ops.length ? [...now.history, past(now, { message: turn.message.id, ...(remembered.length ? { remembered } : {}) })] : now.history,
        });
      }),

    edit: (id: string, op: Op): CvView => {
      const now = record(id);
      const made = applyOp({ cv: now.cv, result: now.result }, op);
      return made.cv === now.cv && made.result === now.result ? viewOf(now) : commit({ ...now, ...made, history: [...now.history, past(now, { message: null })] });
    },

    onePage: (id: string, onePage: boolean): CvView => {
      const now = record(id);
      return now.onePage === onePage ? viewOf(now) : commit({ ...now, onePage, history: [...now.history, past(now, { message: null })] });
    },

    // The answer to "add this to your profile?". Save writes the one line shown, and shows the fact on this CV.
    fact: (id: string, message: string, at: number, save: boolean): CvView => {
      const now = record(id);
      const asked = now.messages.find((m) => m.id === message)?.facts?.[at];
      if (!asked) throw new CvRefused("not_found", "no such fact", 404);
      if (asked.state === "saved" || (asked.state === "skipped" && !save)) return viewOf(now);
      const mark = (state: "saved" | "skipped") => edited(now.messages, message, (m) => ({ ...m, facts: m.facts!.map((f, i) => (i === at ? { ...f, state } : f)) }));
      if (!save) return commit({ ...now, messages: mark("skipped") });
      const made = newId();
      const profile = saveFact(ws, asked.fact, made);
      const shown = showFact({ cv: now.cv, result: now.result }, asked.fact, made);
      return commit({ ...now, ...shown, messages: mark("saved"), history: [...now.history, past(now, { message, fact: at, profile })] });
    },

    undo: (id: string): CvView => {
      const now = record(id);
      const last = now.history.at(-1);
      if (!last) return viewOf(now);
      if (last.profile) restoreProfile(ws, last.profile);
      const kept = last.remembered && loadProfileCv(ws);
      if (kept) saveProfileCv(ws, { ...kept, cv: last.remembered!.reduceRight((cv, r) => choose(cv, r.section, r.id, r.choice), kept.cv) });
      const { cv, result, job, onePage, tighter, message, fact } = last;
      return commit({
        ...now, cv, result, job, onePage, tighter, history: now.history.slice(0, -1),
        messages: edited(now.messages, message, (m) => (fact === undefined ? { ...m, undone: true } : { ...m, facts: m.facts!.map((f, i) => (i === fact ? { ...f, state: "open" as const } : f)) })),
      });
    },

    stop: (id: string): CvView => commit({ ...record(id), interviewing: false }),
  };
};

// A JSON body, or null when it is not JSON. Larger than any CV is refused.
async function body(c: { req: { text(): Promise<string> } }): Promise<unknown> {
  const raw = await c.req.text();
  if (raw.length > MAX_BODY) throw new CvRefused("bad_request", "that is too large to be a CV", 413);
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// An edit a person made by typing on the CV. The words are theirs, so nothing is checked but their place.
function handEdit(sent: unknown): Op | null {
  if (!isObj(sent)) return null;
  if (sent.do === "summary" || sent.do === "headline") return typeof sent.text === "string" ? { do: sent.do, text: cut(sent.text, MAX_TEXT) } : null;
  if (sent.do === "bullets") return isBullets(sent.section) && str(sent.id) && Array.isArray(sent.bullets) ? { do: "bullets", section: sent.section, id: str(sent.id), bullets: strings(sent.bullets) } : null;
  if (sent.do !== "skills" || !Array.isArray(sent.groups)) return null;
  return { do: "skills", groups: sent.groups.filter(isObj).map((g) => ({ category: str(g.category) || "Skills", items: strings(g.items) })).filter((g) => g.items.length) };
}

export function cvRoutes(work: ReturnType<typeof cvWork>, pdf: PdfMaker) {
  const app = new Hono();
  app.onError((raw, c) => {
    const err = refusal(raw);
    if (err instanceof CvRefused) return c.json({ error: err.message, code: err.code }, err.status);
    throw err;
  });

  app.get("/job/:id", (c) => c.json<CvPage>(work.page(c.req.param("id"))));

  // Body: { edit } for words changed by hand, or { onePage } for the length.
  app.post("/job/:id/edit", async (c) => {
    const sent = await body(c);
    if (isObj(sent) && typeof sent.onePage === "boolean") return c.json<CvView>(work.onePage(c.req.param("id"), sent.onePage));
    const op = isObj(sent) ? handEdit(sent.edit) : null;
    if (!op) throw bad('send { "edit" } or { "onePage" }');
    return c.json<CvView>(work.edit(c.req.param("id"), op));
  });

  // Body: { message, fact, save }: which fact of which message, and the answer.
  app.post("/job/:id/fact", async (c) => {
    const sent = await body(c);
    if (!isObj(sent) || !str(sent.message) || !Number.isInteger(sent.fact) || typeof sent.save !== "boolean") throw bad('send { "message", "fact", "save" }');
    return c.json<CvView>(work.fact(c.req.param("id"), str(sent.message), sent.fact as number, sent.save));
  });

  app.post("/job/:id/undo", (c) => c.json<CvView>(work.undo(c.req.param("id"))));
  app.post("/job/:id/stop", (c) => c.json<CvView>(work.stop(c.req.param("id"))));

  // Body: { html, fontSize }: the CV as drawn. Answers with the PDF.
  app.post("/pdf", async (c) => {
    const sent = await body(c);
    if (!isObj(sent) || !str(sent.html) || str(sent.html).length > MAX_HTML) throw bad("send the CV's html");
    return new Response(new Uint8Array(await pdf(str(sent.html), Number(sent.fontSize))), { headers: { "Content-Type": "application/pdf" } });
  });
  return app;
}
