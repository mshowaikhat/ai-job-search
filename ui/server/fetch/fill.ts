// The step after a careers page's list: for the postings worth a look, open the job's own page and take its text, its
// place and its date, because the list gives only a title and a link. Without it a stored company job is judged by the
// place filter and the score on nothing, and the two can disagree.
//
// "Worth a look" is the first filter, the title gate: a job whose title the gate sets aside is not fetched, so a page
// of 300 jobs costs the few pages that matter. A job already stored with its text is not fetched again. The fill takes
// no new page once the company's read is out of time (a page read that throws an AbortError, run.ts), and the jobs not
// opened are stored as the list gave them; the text step after the check takes them up, and hides one whose page is
// not a posting the way the fill does (posting_page.ts notAPosting).
//
// A job's place is read in this order: the list row, the page's JobPosting data, the job's address, a place its title
// ends with, then what else the page says. A job none of them places is left without one.
import type { JobInput } from "../db/index.ts";
import { safeDecode } from "../discover/url.ts";
import { isLinkedInPosting } from "../linkedin.ts";
import { placeName } from "./detect.ts";
import type { PostingFacts } from "./posting_page.ts";

// `closesOn`: the last day to apply the page states, when it states one.
// `title`: the page's own JobPosting title, when it states one.
export type PostingFill = PostingFacts & { text: string | null; closesOn?: string | null; title?: string | null };
// A job page that gave no posting: `gone` holds none that is open (a 404, a closed notice, a page that is not a posting),
// `blocked` is one the site would not let the app read, `failed` any other failure, which says nothing of the job.
export type NoPosting = { missing: "gone" | "blocked" | "failed"; error: string };

export const FILL_MAX = 60;
export const FILL_CONCURRENCY = 4;

export type FillOptions = {
  worth(title: string, door?: JobInput["door"]): boolean;
  // Whether the job is already stored with its text, or with its page's answer that it is gone or blocked, or is
  // outside the person's places.
  known(posting: JobInput): boolean;
  // The job's own page. A page that is gone or blocked is stored as that answer on the job (JobInput `missing`): a gone
  // one leaves the lists, a blocked one says so. A failed read leaves the job as the list gave it. An AbortError ends
  // the fill.
  read(url: string): Promise<PostingFill | NoPosting>;
};

// `tried`: pages opened. `text`: postings that gained their text. `place`: postings whose place came from their own
// page. `skipped`: worth a look but left for the text step, for the cap or the read's time.
export type FillReport = { tried: number; text: number; place: number; skipped: number };

const STOPPED = Symbol("stopped");
const isAbort = (err: unknown) => (err as { name?: unknown } | null)?.name === "AbortError";

export async function fillPostings(postings: readonly JobInput[], { worth, known, read }: FillOptions): Promise<{ postings: JobInput[]; report: FillReport }> {
  const out = [...postings];
  // A LinkedIn job is never opened as a whole page: its text comes through linkedin-search, in the text step.
  const wanted = out.flatMap((p, i) => (!p.description && !isLinkedInPosting(p.url) && worth(p.title, p.door) &&!known(p) ? [i] : []));
  const report: FillReport = { tried: 0, text: 0, place: 0, skipped: Math.max(0, wanted.length - FILL_MAX) };
  const queue = wanted.slice(0, FILL_MAX);

  async function worker(): Promise<void> {
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
      const posting = out[i]!;
      const got = await read(posting.url).catch((err: unknown): NoPosting | typeof STOPPED => (isAbort(err) ? STOPPED : { missing: "failed", error: String(err) }));
      if (got === STOPPED) {
        report.skipped += 1 + queue.length;
        queue.length = 0;
        return;
      }
      report.tried++;
      if ("missing" in got) {
        if (got.missing !== "failed") out[i] = { ...posting, missing: { state: got.missing, error: got.error } };
        continue;
      }
      // The list row's place first, then the page's JobPosting data, then the address and the title, then what else the
      // page says.
      const structured = got.locationFrom === "structured" ? got.location : null;
      const location = posting.location || structured || listedPlace(posting.url, posting.title) || got.location;
      const place = !posting.location && !!got.location && location === got.location;
      if (got.text) report.text++;
      if (place) report.place++;
      out[i] = {
        ...posting,
        ...(got.text && { description: got.text, descriptionSource: "page" as const }),
        ...(location && { location }),
        ...(!posting.postedAt && got.postedAt && { postedAt: got.postedAt }),
        ...(!posting.closesOn && got.closesOn && { closesOn: got.closesOn }),
      };
    }
  }
  await Promise.all(Array.from({ length: Math.min(FILL_CONCURRENCY, queue.length) }, worker));
  // A row no page was opened for (its title set aside, past the cap, out of time, or already known) has the place its
  // address or title names, and none when neither does.
  return { postings: out.map(placed), report };
}

// A row with the place its address or title names when the list gave none.
export function placed(posting: JobInput): JobInput {
  const location = posting.location || listedPlace(posting.url, posting.title);
  return location ? { ...posting, location } : posting;
}

const words = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const fold = (word: string) => word.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const titleCase = (ws: readonly string[]) => ws.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
// The folder a posting sits under in its address.
const JOBS_FOLDER = /^(?:jobs?|careers?|vacanc(?:y|ies)|positions?|openings?)$/i;

// Where `title`'s words start in `ws`, compared without case or accents; -1 when they are not there in order.
function titleAt(ws: readonly string[], title: readonly string[]): number {
  const folded = ws.map(fold);
  for (let at = 0; title.length > 0 && at + title.length <= ws.length; at++) {
    if (title.every((w, k) => folded[at + k] === w)) return at;
  }
  return -1;
}

// The place at the end of some words, up to a country or a place the app knows: "maadi egypt jid" is "Maadi, Egypt".
function placeIn(ws: readonly string[]): string | null {
  for (let end = ws.length; end > 0; end--) {
    for (let start = Math.max(0, end - 4); start < end; start++) {
      const name = placeName(ws.slice(start, end).join(" "));
      if (name) return start > 0 ? `${titleCase(ws.slice(0, start))}, ${name}` : name;
    }
  }
  return null;
}

// The place a posting's address names, in the shapes careers sites share; null when it names none:
//   /job/<place>-<title>-<region>/<id>: the words before the row's title are the place and a short capital code after
//     it the region ("/job/Vancouver-Process-Engineer-BC/1234/" is "Vancouver, BC"). A one-word title needs the
//     region or a number after it, so "/job/Senior-Geologist/1234/" names no place "Senior";
//   .../<title>-in-<place>-<id>: the words after "in" up to a country or a known place ("data-analyst-in-riyadh-saudi-
//     arabia-jid-11098" is "Riyadh, Saudi Arabia");
//   .../<country>/<city>/...: a part that is a country or a known place, and the part after it as its city when that
//     is a short name and neither the title nor the jobs folder ("/en/saudi-arabia/jobs/..." is "Saudi Arabia").
export function addressPlace(url: string, title: string): string | null {
  const parts = new URL(url).pathname.split("/").filter(Boolean).map(safeDecode);
  const named = words(title).map(fold);
  for (const [i, part] of parts.entries()) {
    const ws = words(part);
    const at = titleAt(ws, named);
    if (at < 0) continue;
    const before = ws.slice(0, at);
    const after = ws.slice(at + named.length);
    const region = after.find((w) => /^[A-Z]{2,3}$/.test(w));
    const fits = before.length > 0 && before.length <= 4 && !before.some((w) => /\d/.test(w)) && (named.length >= 2 || after.length > 0);
    if (i > 0 && JOBS_FOLDER.test(parts[i - 1]!) && fits) return [before.join(" "), ...(region ? [region] : [])].join(", ");
    if (fold(after[0] ?? "") === "in") {
      const id = after.findIndex((w) => /\d/.test(w));
      const place = placeIn(after.slice(1, id < 0 ? undefined : id));
      if (place) return place;
    }
  }
  for (const [i, part] of parts.entries()) {
    const name = placeName(words(part).join(" "));
    if (!name) continue;
    const next = parts[i + 1];
    const city = next && !JOBS_FOLDER.test(next) && !/\d/.test(next) && words(next).length <= 3 && titleAt(words(next), named) < 0 ? titleCase(words(next)) : null;
    return city ? `${city}, ${name}` : name;
  }
  return null;
}

// A place the title ends with, after its last dash, bar or bracket: the first comma-separated part that is a place or
// ends with one, and the short names after it ("Process Engineer - United States, Houston" is "United States,
// Houston"; "Data Analyst (Riyadh)" is "Riyadh"). A title that is only a place, or a dash part that only mentions one
// ("Account Executive - Public Sector Germany - Defense"), has none.
export function titlePlace(title: string): string | null {
  const pieces = title.split(/\s+[-–—|]\s+|[()]/).map((p) => p.trim()).filter(Boolean);
  const tail = pieces.at(-1);
  if (!tail) return null;
  const parts = tail.split(/\s*[,،]\s*/).filter(Boolean);
  const whole = pieces.length === 1;
  for (const [i, part] of parts.entries()) {
    const ws = part.split(/\s+/);
    // The longest run of last words that is a place, leaving a word before it when it opens the title.
    const keep = whole && i === 0 ? 1 : 0;
    const n = [4, 3, 2, 1].find((k) => ws.length - k >= keep && placeName(ws.slice(-k).join(" ")) !== null);
    if (n === undefined) continue;
    const rest = parts.slice(i + 1);
    if (!rest.every((p) => /^[\p{L} .'-]{2,40}$/u.test(p) && p.split(/\s+/).length <= 3)) return null;
    return [ws.slice(-n).join(" "), ...rest].join(", ");
  }
  return null;
}

// Where a row is when the list gave no place: its address, then its title.
export const listedPlace = (url: string, title: string): string | null => addressPlace(url, title) ?? titlePlace(title);
