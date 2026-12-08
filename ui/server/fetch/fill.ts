// The step after a careers page's list: for the postings worth a look, open the job's own page and take its text, its
// place and its date, because the list gives only a title and a link. Without it a stored company job is judged by the
// place filter and the score on nothing, and the two can disagree.
//
// "Worth a look" is the first filter, the title gate: a job whose title the gate sets aside is not fetched, so a page
// of 300 jobs costs the few pages that matter. A job already stored with its text is not fetched again. A read stops
// taking new pages at its budget, and the job is stored as the list gave it; the text step after the check takes it up.
import type { JobInput } from "../db/index.ts";
import { isLinkedInPosting } from "../linkedin.ts";
import type { PostingFacts } from "./posting_page.ts";

// `closesOn`: the last day to apply the page states, when it states one.
export type PostingFill = PostingFacts & { text: string | null; closesOn?: string | null };
// A job page that gave no posting: `gone` holds none that is open (a 404, a closed notice, a page that is not a posting),
// `blocked` is one the site would not let the app read, `failed` any other failure, which says nothing of the job.
export type NoPosting = { missing: "gone" | "blocked" | "failed"; error: string };

export const FILL_MAX = 60;
export const FILL_CONCURRENCY = 4;
export const FILL_BUDGET_MS = 120_000;

export type FillOptions = {
  worth(title: string, door?: JobInput["door"]): boolean;
  // Whether the job is already stored with its text, or with its page's answer that it is gone or blocked.
  known(posting: JobInput): boolean;
  // The job's own page. A page that is gone or blocked is stored as that answer on the job (JobInput `missing`): a gone
  // one leaves the lists, a blocked one says so. A failed read leaves the job as the list gave it.
  read(url: string): Promise<PostingFill | NoPosting>;
  now?: () => number;
};

// `tried`: pages opened. `text`: postings that gained their text. `place`: postings that gained a place the list did
// not give. `skipped`: worth a look but left for the text step, for the cap or the budget.
export type FillReport = { tried: number; text: number; place: number; skipped: number };

export async function fillPostings(
  postings: readonly JobInput[],
  { worth, known, read, now = Date.now }: FillOptions,
): Promise<{ postings: JobInput[]; report: FillReport }> {
  const out = [...postings];
  // A LinkedIn job is never opened as a whole page: its text comes through linkedin-search, in the text step.
  const wanted = out.flatMap((p, i) => (!p.description && !isLinkedInPosting(p.url) && worth(p.title, p.door) &&!known(p) ? [i] : []));
  const report: FillReport = { tried: 0, text: 0, place: 0, skipped: Math.max(0, wanted.length - FILL_MAX) };
  const queue = wanted.slice(0, FILL_MAX);
  const deadline = now() + FILL_BUDGET_MS;

  async function worker(): Promise<void> {
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
      if (now() > deadline) {
        report.skipped += 1 + queue.length;
        queue.length = 0;
        return;
      }
      report.tried++;
      const posting = out[i]!;
      const got = await read(posting.url).catch((err: unknown): NoPosting => ({ missing: "failed", error: String(err) }));
      if ("missing" in got) {
        if (got.missing !== "failed") out[i] = { ...posting, missing: { state: got.missing, error: got.error } };
        continue;
      }
      const place = !posting.location && got.location;
      if (got.text) report.text++;
      if (place) report.place++;
      out[i] = {
        ...posting,
        ...(got.text && { description: got.text, descriptionSource: "page" as const }),
        ...(place && { location: got.location }),
        ...(!posting.postedAt && got.postedAt && { postedAt: got.postedAt }),
        ...(!posting.closesOn && got.closesOn && { closesOn: got.closesOn }),
      };
    }
  }
  await Promise.all(Array.from({ length: Math.min(FILL_CONCURRENCY, queue.length) }, worker));
  return { postings: out, report };
}
