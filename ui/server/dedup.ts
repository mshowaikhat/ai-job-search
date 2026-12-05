// Duplicate detection. Certain duplicates merge automatically; likely ones are
// recorded in duplicate_pairs and stay listed as separate jobs.
import type { Job } from "./db/index.ts";
import { stageOf } from "./relevance.ts";
import { isArabic, nameKey, places, samePlace, tokens } from "./text.ts";

const TRACKING = /^(utm_.*|gclid|fbclid|msclkid|trk|refid|trackingid|gh_src|lever-source.*|lever-origin)$/i;
// LinkedIn adds these to job links from search, feeds and email.
const LINKEDIN_NOISE = /^(currentjobid|trkinfo|ebp|lipi|licu|recommendedflavor|position|pagenum|originalsubdomain|original_referer|alternatechannel)$/i;
const isLinkedIn = (host: string) => /(^|\.)linkedin\.com$/.test(host);

// The URL with tracking parameters, the fragment and a trailing slash removed,
// the host lowercased and the remaining parameters sorted. Idempotent. Throws
// on a URL that does not parse.
export function cleanUrl(raw: string): string {
  const url = new URL(raw.trim());
  const params = [...url.searchParams]
    .filter(([key]) => !TRACKING.test(key) && !(isLinkedIn(url.hostname) && LINKEDIN_NOISE.test(key)))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = new URLSearchParams(params).toString();
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}${query ? `?${query}` : ""}`;
}

// How each vendor puts its own job ID in a URL. IDs that are only unique
// within one employer carry the employer's tenant name.
const VENDORS: readonly { vendor: string; host: RegExp; id: (url: URL) => string | null | undefined }[] = [
  {
    vendor: "linkedin",
    host: /(^|\.)linkedin\.com$/,
    id: (u) => /\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/.exec(u.pathname)?.[1] ?? u.searchParams.get("currentJobId")?.match(/^\d+$/)?.[0],
  },
  { vendor: "greenhouse", host: /(^|\.)greenhouse\.io$/, id: (u) => /\/jobs\/(\d+)/.exec(u.pathname)?.[1] ?? u.searchParams.get("gh_jid") },
  { vendor: "workable", host: /(^|\.)workable\.com$/, id: (u) => /\/j\/([0-9a-f]{6,})/i.exec(u.pathname)?.[1]?.toUpperCase() },
  { vendor: "lever", host: /(^|\.)lever\.co$/, id: (u) => /^\/[^/]+\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i.exec(u.pathname)?.[1]?.toLowerCase() },
  { vendor: "ashby", host: /^jobs\.ashbyhq\.com$/, id: (u) => /^\/[^/]+\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i.exec(u.pathname)?.[1]?.toLowerCase() },
  { vendor: "smartrecruiters", host: /(^|\.)smartrecruiters\.com$/, id: (u) => /^\/[^/]+\/(\d+)/.exec(u.pathname)?.[1] },
  // Breezy and Recruitee ids are the company's own (a Recruitee one is the posting's slug), so they carry its subdomain.
  {
    vendor: "breezy",
    host: /^[a-z0-9-]+\.breezy\.hr$/,
    id: (u) => {
      const id = /^\/p\/([0-9a-f]{6,32})(?:-|\/|$)/i.exec(u.pathname)?.[1];
      return id && `${u.hostname.split(".")[0]}/${id.toLowerCase()}`;
    },
  },
  {
    vendor: "recruitee",
    host: /^[a-z0-9-]+\.recruitee\.com$/,
    id: (u) => {
      const slug = /^\/o\/([a-z0-9-]+)/i.exec(u.pathname)?.[1];
      return slug && `${u.hostname.split(".")[0]}/${slug.toLowerCase()}`;
    },
  },
  { vendor: "teamtailor", host: /^[a-z0-9-]+\.teamtailor\.com$/, id: (u) => /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?jobs\/(\d+)/i.exec(u.pathname)?.[1] },
  { vendor: "rippling", host: /^ats\.rippling\.com$/, id: (u) => /\/jobs\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i.exec(u.pathname)?.[1]?.toLowerCase() },
  {
    vendor: "pinpoint",
    host: /^[a-z0-9-]+\.pinpointhq\.com$/,
    id: (u) => {
      const id = /\/(?:postings|jobs)\/([0-9a-z-]+)/i.exec(u.pathname)?.[1];
      return id && `${u.hostname.split(".")[0]}/${id.toLowerCase()}`;
    },
  },
  {
    vendor: "successfactors",
    host: /(^|\.)(successfactors|sapsf)\.(com|eu)$/,
    id: (u) => {
      const company = u.searchParams.get("company");
      const req = u.searchParams.get("career_job_req_id") ?? u.searchParams.get("jobId");
      return company && req && `${company.toLowerCase()}/${req}`;
    },
  },
  // A Greenhouse board embedded in the employer's own careers page.
  { vendor: "greenhouse", host: /./, id: (u) => u.searchParams.get("gh_jid")?.match(/^\d+$/)?.[0] },
];

// `vendor:id` when the URL carries a job board's own ID, else `url:<cleanUrl>`.
// Two jobs are the same posting exactly when their keys are equal.
export function certainKey(job: Pick<Job, "url">): string {
  const url = new URL(job.url.trim());
  for (const { vendor, host, id } of VENDORS) {
    if (!host.test(url.hostname)) continue;
    const found = id(url);
    if (found) return `${vendor}:${found}`;
  }
  return `url:${cleanUrl(job.url)}`;
}

// The certain key of a posting a portal CLI read off a vendor's board, given
// the vendor's own job id. The URL's key wins when certainKey recognises it, so
// the same posting found through another source still merges. SuccessFactors
// career sites sit on the employer's domain with a `<host>/<company id>` board;
// they get the key a classic SuccessFactors URL would.
export function portalKey(url: string, vendor: string, board: string, jobId: string): string {
  const key = certainKey({ url });
  if (!key.startsWith("url:")) return key;
  const tenant = vendor === "successfactors" ? board.split("/")[1]?.toLowerCase() : undefined;
  return tenant ? `successfactors:${tenant}/${jobId}` : `${vendor}:${board}/${jobId}`;
}

export type Pair = readonly [string, string];
export interface CompanyAlias {
  company: string;
  alias: string;
}
export type DedupJob = Pick<Job, "id" | "url" | "company" | "title" | "location">;

// Dice coefficient over normalised title token sets. Order does not matter
// ("Analyst, Data" = "Data Analyst"), and at 0.75 a title of two or three
// words may gain one word ("Senior Data Analyst" ~ "Data Analyst") while one
// different word in a short title is enough to tell jobs apart
// ("Data Analyst" vs "Data Engineer" is 0.5).
const SIMILAR_TITLE = 0.75;

function dice(a: string, b: string): number {
  const x = new Set(tokens(a));
  const y = new Set(tokens(b));
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return (2 * shared) / (x.size + y.size);
}

function sameLocation(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const pa = places(a);
  const pb = places(b);
  if (pa.size && pb.size) return [...pa].some((p) => pb.has(p));
  return nameKey(a) === nameKey(b);
}

// A pair worth asking about: two titles that may name one posting, and that silentMerges could not settle.
// Equal titles never ask: the same place merged silently, other places became one job with several places, and two
// ids from one board are two openings. Same-script titles must be similar, and the words that differ must not be a
// career stage, nor a place or a number on each side ("Lead QA Engineer" and "QA Engineer", the Najran and the Jizan
// posting are different jobs). An Arabic and an English title cannot be compared word by word, so the pair is asked when the place matches.
export function uncertain(a: Pick<DedupJob, "title" | "location">, b: Pick<DedupJob, "title" | "location">): boolean {
  if (nameKey(a.title) === nameKey(b.title)) return false;
  if (isArabic(a.title) !== isArabic(b.title)) return sameLocation(a.location, b.location);
  if (dice(a.title, b.title) < SIMILAR_TITLE) return false;
  const [x, y] = [new Set(tokens(a.title)), new Set(tokens(b.title))];
  const [onlyA, onlyB] = [[...x].filter((t) => !y.has(t)), [...y].filter((t) => !x.has(t))];
  // A stage on one side only is a different job; a place or a number only when each side names its own.
  if ([...onlyA, ...onlyB].some((t) => stageOf(t) !== null)) return false;
  const named = (words: string[], test: (t: string) => boolean) => words.some(test);
  for (const test of [(t: string) => places(t).size > 0, (t: string) => /^\d+$/.test(t)]) {
    if (named(onlyA, test) && named(onlyB, test)) return false;
  }
  return true;
}

// The employer board a certain key's ID comes from, or null for a URL or
// LinkedIn key. A board gives each posting its own ID, so two IDs from one
// board are two postings however alike they read. LinkedIn is left out
// because one job is often posted there more than once.
function board(key: string): string | null {
  const m = /^([a-z]+):(?:(.*)\/)?[^/]+$/.exec(key);
  return m && m[1] !== "url" && m[1] !== "linkedin" ? `${m[1]}:${m[2] ?? ""}` : null;
}

// Pairs [a, b] (a < b) at the same company, after aliases, that may be one
// posting. Certain duplicates, two postings from one employer board and pairs
// the user already answered are left out.
export function likelyDuplicates(jobs: readonly DedupJob[], aliases: readonly CompanyAlias[], answered: readonly Pair[] = []): Pair[] {
  const canonical = new Map(aliases.map(({ company, alias }) => [nameKey(alias), nameKey(company)]));
  const byCompany = new Map<string, DedupJob[]>();
  for (const job of jobs) {
    if (!job.company) continue;
    const key = canonical.get(nameKey(job.company)) ?? nameKey(job.company);
    const group = byCompany.get(key);
    if (group) group.push(job);
    else byCompany.set(key, [job]);
  }
  const done = new Set(answered.map(([a, b]) => `${a}\n${b}`));
  const keys = new Map(jobs.map((job) => [job.id, certainKey(job)]));
  const pairs: Pair[] = [];
  for (const group of byCompany.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const [a, b] = group[i]!.id < group[j]!.id ? [group[i]!, group[j]!] : [group[j]!, group[i]!];
        if (done.has(`${a.id}\n${b.id}`) || keys.get(a.id) === keys.get(b.id)) continue;
        if (board(a.id) !== null && board(a.id) === board(b.id)) continue;
        if (uncertain(a, b)) pairs.push([a.id, b.id]);
      }
    }
  }
  return pairs.sort(([a1, b1], [a2, b2]) => (a1 === a2 ? (b1 < b2 ? -1 : 1) : a1 < a2 ? -1 : 1));
}

export type MergeKind = "user" | "identical" | "places";
// A stored job silentMerges may merge: only `new` jobs not merged already. `hidden` is a job a hard filter hid.
export type MergeJob = DedupJob & { hidden: boolean; textLength: number; firstSeen: string };
export type Merge = { job: string; into: string; kind: Exclude<MergeKind, "user"> };

// The job a group keeps: one the filters show, then a copy that is not LinkedIn's (a followed company is read on its
// careers page and on LinkedIn, and the careers page's link is the main one), then the employer board's copy (it has
// the text and the real apply link), then the longer posting text, the one first seen, the lower id.
function keepOrder(a: MergeJob, b: MergeJob): number {
  const rank = (j: MergeJob) => [j.hidden ? 1 : 0, j.id.startsWith("linkedin:") ? 1 : 0, board(j.id) === null ? 1 : 0, -j.textLength] as const;
  const [ra, rb] = [rank(a), rank(b)];
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
  if (a.firstSeen !== b.firstSeen) return a.firstSeen < b.firstSeen ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}

// Two place texts that are different places: places the app knows that do not meet, or, where it knows neither (a
// city in another country), two different texts.
function otherPlace(a: string | null, b: string | null): boolean {
  if (!samePlace(a, b)) return true;
  const known = (t: string | null) => !!t && [...places(t)].some((p) => p !== "remote");
  return !known(a) && !known(b) && nameKey(a ?? "") !== nameKey(b ?? "");
}

// Merges no one needs to be asked about, within one company after aliases and one title after nameKey:
//   identical: a compatible place (text.ts samePlace) and not two ids from one employer board, which are two openings.
//   places:    the same job in other cities, shown as one job with several places. The jobs the filters show fold
//              together and the ones they hide fold together, so a city the user left out never hides behind one
//              they allow, and one job posted in six countries is not six rows of Set aside.
// A pair the user answered "different" is never merged. Every merge points at a job that is not merged itself.
export function silentMerges(jobs: readonly MergeJob[], aliases: readonly CompanyAlias[], different: readonly Pair[] = []): Merge[] {
  const canonical = new Map(aliases.map(({ company, alias }) => [nameKey(alias), nameKey(company)]));
  const apart = new Set(different.map(([a, b]) => (a < b ? `${a}\n${b}` : `${b}\n${a}`)));
  const differentPair = (a: string, b: string) => apart.has(a < b ? `${a}\n${b}` : `${b}\n${a}`);
  const groups = new Map<string, MergeJob[]>();
  for (const job of jobs) {
    if (!job.company) continue;
    const key = `${canonical.get(nameKey(job.company)) ?? nameKey(job.company)}\n${nameKey(job.title)}`;
    groups.set(key, [...(groups.get(key) ?? []), job]);
  }
  const merges: Merge[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Each copy joins the first kept job in a compatible place whose copies hold no other id from its own board.
    const clusters: MergeJob[][] = [];
    for (const job of [...group].sort(keepOrder)) {
      const mine = board(job.id);
      const into = clusters.find(
        ([k, ...copies]) =>
          samePlace(k!.location, job.location) && !differentPair(k!.id, job.id) && (mine === null || ![k!, ...copies].some((c) => board(c.id) === mine)),
      );
      if (into) {
        merges.push({ job: job.id, into: into[0]!.id, kind: "identical" });
        into.push(job);
      } else clusters.push([job]);
    }
    const kept = clusters.map(([k]) => k!);
    for (const side of [kept.filter((k) => !k.hidden), kept.filter((k) => k.hidden)]) {
      const [head, ...rest] = side;
      // Two openings of one board in one place stay two jobs.
      for (const job of rest) {
        if (!differentPair(head!.id, job.id) && otherPlace(head!.location, job.location)) merges.push({ job: job.id, into: head!.id, kind: "places" });
      }
    }
  }
  return merges;
}
