// Doors of a careers site (server/discover/doors.ts): a page that only takes a profile is its own outcome, a site can show
// several doors (jobs, internships, graduate programmes, future opportunities), a job from a programme door carries its
// door as data (its title stays as written), and a door the person said no to is noted and never opened. Pages are saved fixtures; nothing reaches the network.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { answerOf, findCompany } from "../scripts/setup_companies.ts";
import { createApi, type Followed } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { doorsDue, getCompanyDoors, getCompanySource, getJob, inboxEntries, markDoorDone, open, setCompanyDoors, setCompanySource, upsertJob } from "../server/db/index.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { discover, interestOnly, interestPage, viaDoors } from "../server/discover/discover.ts";
import { doorLinks, doorOf, findDoors, formKey, interestOn, skippedBy, type Door } from "../server/discover/doors.ts";
import { employmentTypeOf } from "../server/filters.ts";
import { followedViews, healthOf } from "../server/health.ts";
import { programFor, titleGate } from "../server/relevance.ts";
import { loadPreferences, parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { refreshSources } from "../server/run.ts";
import { loadCompanies } from "../server/companies.ts";
import { removeReasons } from "../src/inbox/model.ts";
import { fakeWeb, html, listRead } from "./fake_web.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", "doors", name), "utf8");
const run = (url: string, site: Record<string, { plain: string }>, skip?: Parameters<typeof discover>[1]["skip"]) => {
  const web = fakeWeb(site);
  return discover({ url }, { runner: web.runner, maxRung: "plain", skip, count: async () => ({ kind: "ok", count: 0 }) }).then((d) => ({ d, web }));
};

const NESR = "https://www.nesr.com/careers.html";
const SIP = "https://career.sipchem.com/";
const IOT = "https://iotsquared.com.sa/careers.php?lng=en";

describe("a page that only takes a profile", () => {
  test("NESR: no job list, a CV form on the page: register interest only, not 'no careers page'", async () => {
    const { d } = await run(NESR, { [NESR]: { plain: fixture("nesr-careers.html") } });
    expect(d.method).toEqual({ kind: "none" });
    expect(d.doors).toEqual([{ program: "jobs", how: "form", url: NESR, label: "NESR - Careers" }]);
    expect(interestOnly(d)).toBe(true);
    expect(interestPage(d)).toBe(NESR);
  });

  test("a site search box and a newsletter sign-up are not a way to register interest", () => {
    expect(interestOn(`<form action="search.html"><input name="query" type="search"></form><footer><form id="newsletterForm"><input type="email"></form></footer>`, NESR).doors).toEqual([]);
    expect(interestOn(html(`<form method="get" action="/search"><input type="text" name="q"></form>`), NESR).doors).toEqual([]);
  });

  test("a mailbox for CVs counts, another mailbox does not", async () => {
    expect(interestOn(`<a href="mailto:careers@acme.sa?subject=CV">Send</a>`, "https://acme.sa/").doors).toEqual([{ how: "mailbox", url: "mailto:careers@acme.sa", label: "careers@acme.sa" }]);
    expect(interestOn(`<a href="mailto:info@acme.sa">Contact</a><a href="mailto:sales@acme.sa">Sales</a>`, "https://acme.sa/").doors).toEqual([]);
  });

  const boxes = (html: string) => interestOn(html, "https://acme.sa/").doors.map((d) => d.label);
  const box = (html: string) => boxes(html)[0] ?? null;
  const left = (html: string) => interestOn(html, "https://acme.sa/").undecided.map((d) => d.label);
  const link = (address: string) => `<p><a href="mailto:${address}">Write to us</a></p>`;

  test("an address counts on its own words: a local part that names careers, talent, recruiting, CVs or jobs", () => {
    for (const address of [
      "talentacquisition@acme.sa", "recruitment.sa@acme.sa", "hr-recruitment@acme.sa", "careers_ksa@acme.sa", "jobs2024@acme.sa", "saudi.careers@acme.sa",
      "careersksa@acme.sa", "توظيف@acme.sa", "tawzeef@acme.sa", "cv@acme.sa", "recruiter.riyadh@acme.sa", "future.talent@acme.sa",
    ]) {
      expect(boxes(link(address))).toEqual([address]);
      expect(boxes(`<footer><p>Reach us at ${address}</p></footer>`)).toEqual([address]);
    }
  });

  test("a name that only might mean jobs, or a sentence merely about jobs, leaves an address to the AI, and no rule makes it a door", () => {
    for (const address of ["ta.ksa@acme.sa", "humanresources@acme.sa", "hr+ksa@acme.sa", "joinus@acme.sa", "people@acme.sa"]) {
      expect(boxes(link(address))).toEqual([]);
      expect(left(link(address))).toEqual([address]);
    }
    expect(boxes(`<p>For vacancies, write to hello@acme.sa</p>`)).toEqual([]);
    expect(left(`<p>For vacancies, write to hello@acme.sa</p>`)).toEqual(["hello@acme.sa"]);
    expect(left(`<p>الوظائف: hello@acme.sa</p>`)).toEqual(["hello@acme.sa"]);
    expect(interestOn(`<p>For vacancies, write to hello@acme.sa</p>`, "https://acme.sa/").undecided[0]!.context).toBe("For vacancies, write to hello@acme.sa");
  });

  test("an address in a sentence about unsubscribing, privacy, fraud or an accommodation is never a door, nor left open", () => {
    for (const page of [
      `<p>If you need assistance or to request an accommodation due to a disability, please contact Acme at hr.direct@acme.sa.</p>`,
      `<p>To request an accommodation during the recruitment process, contact hr@acme.sa.</p>`,
      `<p>You may unsubscribe from the Talent Network at any time by contacting talent@acme.sa.</p>`,
      `<p>Recruitment fraud: report suspicious job offers to careers@acme.sa</p>`,
      `<p>Questions about how we use your personal data in recruitment? privacy@acme.sa</p>`,
    ]) {
      expect(boxes(page)).toEqual([]);
      expect(left(page)).toEqual([]);
    }
  });

  test("an address in data the page carries as text, or a placeholder's, is never a door, whatever the sentence around it", () => {
    // Eightfold prints its signed-in user in JSON; PepsiCo's page carries its message strings.
    const json = `<div>{"user_name": "Import acme.sa", "user_email": "import@acme.sa", "jobs": [], "careers_email": "careers@acme.sa"}</div>`;
    expect(interestOn(json, "https://acme.sa/")).toEqual({ doors: [], undecided: [] });
    const escaped = `<div>Apply now. For help with your job application &lt;a href=\&#34;mailto:jobs@acme.sa\&#34;&gt;contact us&lt;/a&gt;</div>`;
    expect(interestOn(escaped, "https://acme.sa/")).toEqual({ doors: [], undecided: [] });
    expect(interestOn(`<p>Send your CV to serviceomp@test957.com or noreply@acme.sa</p>`, "https://acme.sa/")).toEqual({ doors: [], undecided: [] });
  });

  test("a general box says nothing by its name, and a person's address does not either", () => {
    for (const address of ["info@acme.sa", "contact@acme.sa", "support@acme.sa", "sales@acme.sa", "press@acme.sa", "media@acme.sa", "marketing@acme.sa", "privacy@acme.sa", "noreply@acme.sa", "webmaster@acme.sa", "salma.alharbi@acme.sa", "jobin@acme.sa"]) {
      expect(box(link(address))).toBeNull();
      expect(box(`<p>Contact: ${address}</p>`)).toBeNull();
    }
  });

  test("an address in the sentence that asks for a CV counts, whatever its name", () => {
    expect(box(`<p>Interested? Send your CV to salma.alharbi@acme.sa and we will reply.</p>`)).toBe("salma.alharbi@acme.sa");
    expect(box(`<p>Please send your CV to info@acme.sa.</p>`)).toBe("info@acme.sa");
    expect(box(`<p>To apply, please email <a href="mailto:info@acme.sa">info@acme.sa</a></p>`)).toBe("info@acme.sa");
    expect(box(`<p>Apply by email: <a href="mailto:sales@acme.sa">here</a></p>`)).toBe("sales@acme.sa");
    expect(box(`<p>Share your profile at office@acme.sa</p>`)).toBe("office@acme.sa");
    // The request in one block and the address in the next.
    expect(box(`<p>Send your resume to:</p><p><a href="mailto:hello@acme.sa">hello@acme.sa</a></p>`)).toBe("hello@acme.sa");
    // Only the address of that sentence: another sentence's general box stays out.
    expect(box(`<p>Press: press@acme.sa. Send your CV to salma@acme.sa.</p>`)).toBe("salma@acme.sa");
    expect(box(`<p>Questions? info@acme.sa</p><p>Send your CV to someone.</p>`)).toBeNull();
  });

  test("every address that counts on a page is a door of its own", () => {
    expect(boxes(`<p>careers@acme.sa</p><p>Send your CV to salma@acme.sa</p>`)).toEqual(["careers@acme.sa", "salma@acme.sa"]);
    expect(boxes(`<p>Send your CV to info@acme.sa or careers@acme.sa</p>`)).toEqual(["info@acme.sa", "careers@acme.sa"]);
    expect(boxes(`<p>Jobs: info@acme.sa</p><p>Jobs: talent@acme.sa</p>`)).toEqual(["talent@acme.sa"]);
    expect(left(`<p>Jobs: info@acme.sa</p><p>Jobs: talent@acme.sa</p>`)).toEqual(["info@acme.sa"]);
  });

  test("the Arabic request for a CV counts too", () => {
    expect(box(`<p>أرسل سيرتك الذاتية إلى info@acme.sa</p>`)).toBe("info@acme.sa");
    expect(box(`<p>للتقديم راسلنا على <a href="mailto:hello@acme.sa">hello@acme.sa</a></p>`)).toBe("hello@acme.sa");
    expect(box(`<p>للتوظيف: ahmed@acme.sa</p>`)).toBe("ahmed@acme.sa");
    expect(box(`<p>للتواصل: info@acme.sa</p>`)).toBeNull();
  });

  test("an address written for Cloudflare's protection is read", () => {
    // careers@acme.sa, xor 0x41
    const hex = "41" + [..."careers@acme.sa"].map((c) => (c.charCodeAt(0) ^ 0x41).toString(16).padStart(2, "0")).join("");
    expect(interestOn(`<p>Send your CV to <a class="__cf_email__" data-cfemail="${hex}">[email protected]</a></p>`, "https://acme.sa/").doors[0]?.url).toBe("mailto:careers@acme.sa");
  });

  test("an invitation to register interest makes a plain form a door only beside words about jobs", () => {
    const form = (heading: string) => interestOn(`<h2>${heading}</h2><form method="post"><input type="text" name="n"><input type="email" name="e"></form>`, "https://acme.sa/ar").doors.map((d) => d.how);
    expect(form("سجّل اهتمامك بالوظائف المستقبلية")).toEqual(["form"]);
    expect(form("Join our talent network")).toEqual(["form"]);
    // The same words sign people up for homes or for supplying the company.
    expect(form("سجّل اهتمامك")).toEqual([]);
    expect(form("Register your interest as a supplier")).toEqual([]);
    expect(form("اتصل بنا")).toEqual([]);
    // A sales enquiry that asks for a job title is still a sales enquiry.
    expect(interestOn(`<form method="post"><input name="name"><input name="Job-Title"><input type="email"><input name="Company-Name"></form>`, "https://acme.sa/").doors).toEqual([]);
  });

  test("iot squared: an empty openings list and a careers@ mailbox is a mailbox to write to, and the footer mailboxes are not", async () => {
    const { d } = await run(IOT, { [IOT]: { plain: fixture("iotsquared-careers.html") } });
    expect(d.method).toEqual({ kind: "none" });
    expect(d.doors).toEqual([{ program: "jobs", how: "mailbox", url: "mailto:careers@iotsquared.com.sa", label: "careers@iotsquared.com.sa" }]);
    expect(interestOnly(d)).toBe(true);
  });
});

describe("a list and a way to register interest on one site", () => {
  test("iot squared with openings listed: followed for its jobs, and the mailbox is still a task", async () => {
    const { d } = await run(IOT, { [IOT]: { plain: fixture("iotsquared-openings.html") } });
    expect(d.method).toMatchObject({ kind: "list", url: IOT });
    expect(d.doors).toEqual([
      { program: "jobs", how: "list", url: IOT, label: "Careers - iot squared" },
      { program: "jobs", how: "mailbox", url: "mailto:careers@iotsquared.com.sa", label: "careers@iotsquared.com.sa" },
    ]);
    expect(interestOnly(d)).toBe(false);
  });

  test("Sipchem's talent network sign-up beside View All Jobs: the list is followed, and the job site's own sign-up is part of it", async () => {
    const all = `${SIP}viewalljobs/`;
    const { d } = await run(SIP, {
      [SIP]: { plain: fixture("sipchem-talent.html") },
      [all]: { plain: html(`<h1>All jobs</h1><a href="/job/Jubail-Engineer/30001/">Engineer</a><a href="/job/Khobar-Analyst/30002/">Analyst</a>`) },
    });
    expect(d.method).toMatchObject({ kind: "list", url: all });
    expect(d.doors?.map((x) => [x.program, x.how, x.url])).toEqual([["jobs", "list", all]]);
  });
});

describe("a talent network beside the jobs", () => {
  const ERIC = "https://jobs.ericsson.com/careers";
  const JOIN = "https://jobs.ericsson.com/careers/join?domain=ericsson.com";

  test("Ericsson: the Join Talent Network link is a task even though its form is drawn by script, and the posting's accommodation address is not", async () => {
    const { d, web } = await run(ERIC, { [ERIC]: { plain: fixture("ericsson-careers.html") }, [JOIN]: { plain: fixture("ericsson-join.html") } });
    expect(d.method).toMatchObject({ kind: "list", url: ERIC });
    expect(d.doors).toEqual([
      { program: "jobs", how: "list", url: ERIC, label: "Careers at Ericsson | Ericsson" },
      { program: "jobs", how: "form", url: JOIN, label: "Join Talent Network" },
    ]);
    // A job card that says "Early Career Program" is a posting, not a graduate door.
    expect(web.fetched).not.toContain("https://jobs.ericsson.com/careers/job/563121777275133");
  });

  const PAGE = "https://www.acme.sa/careers";
  const doors = (body: string) => doorLinks(body, PAGE, () => true).map((l) => [l.label, l.url, l.program]);

  test("talent network wording names a door, in English and Arabic, on a link or a button", () => {
    const labels = [
      "Join Talent Network", "Join our talent community", "Talent Pool", "Join our network", "Register your interest in future roles", "General application",
      "Employment application form", "سجّل اهتمامك بالوظائف", "انضم إلى شبكة المواهب", "قاعدة المواهب", "طلب توظيف عام", "نموذج التوظيف",
    ];
    for (const [i, label] of labels.entries()) {
      expect(doors(`<a href="/careers/door-${i}">${label}</a>`)).toEqual([[label, `https://www.acme.sa/careers/door-${i}`, "jobs"]]);
    }
    expect(doors(`<button type="button" data-href="/talent/join">Join our talent community</button>`)).toEqual([["Join our talent community", "https://www.acme.sa/talent/join", "jobs"]]);
    expect(doors(`<button onclick="location.href='/ar/interest'">سجل اهتمامك للتوظيف</button>`)).toEqual([["سجل اهتمامك للتوظيف", "https://www.acme.sa/ar/interest", "jobs"]]);
    expect(doors(`<a href="/about">About us</a><button type="submit">Search</button>`)).toEqual([]);
    // "Register interest" alone is ROSHN's for homes and NUPCO's for suppliers.
    expect(doors(`<a href="/interest">Register Interest</a><a href="/ar/interest">سجّل اهتمامك</a><a href="/suppliers/register-your-interest/">Register Your Interest</a>`)).toEqual([]);
  });

  test("a single job posting is never a door, whatever its title says", () => {
    expect(doors(`<a href="/careers/job/563121777275133">Talent Pool - General Application</a>`)).toEqual([]);
    expect(doors(`<a href="/careers/job/563121777275133">AI Lead Engineer | Early Career Program</a>`)).toEqual([]);
    expect(doors(`<a href="/jobs/30001/graduate-program">Graduate Program 2027</a>`)).toEqual([]);
  });
});

describe("a site with several doors", () => {
  const site = {
    [SIP]: { plain: fixture("sipchem-home.html") },
    [`${SIP}internships/`]: { plain: fixture("sipchem-internships.html") },
    [`${SIP}future-opportunities/`]: { plain: fixture("sipchem-future.html") },
  };

  test("Sipchem: an internship door with jobs and a future-opportunities form are both recorded", async () => {
    const { d } = await run(SIP, site);
    expect(d.doors).toEqual([
      { program: "jobs", how: "form", url: `${SIP}future-opportunities/`, label: "Future opportunities - SIPCHEM Careers" },
      { program: "internship", how: "list", url: `${SIP}internships/`, label: "Internships" },
    ]);
    // The internship list is not the company's main list, so the company is followed through its door and the form is its task.
    expect(d.method).toEqual({ kind: "none" });
    expect(viaDoors(d)).toBe(true);
    expect(interestOnly(d)).toBe(false);
  });

  test("setup lists such a company as a follow, with its register-interest link", async () => {
    const found = await findCompany("Sipchem Sample", [], async () => (await run(SIP, site)).d);
    expect(found).toMatchObject({ name: "Sipchem Sample", careersUrl: SIP });
    const out = answerOf(["Sipchem Sample"], [found]);
    expect(out.follow).toHaveLength(1);
    expect(out.follow[0]!.register).toEqual([{ url: `${SIP}future-opportunities/`, how: "form", label: "Future opportunities - SIPCHEM Careers" }]);
    expect(out.interest).toEqual([]);
  });

  test("setup reports a company with no list at all as `interest`, with each link, and still lists it to follow", async () => {
    const found = await findCompany("NESR Sample", [], async () => (await run(NESR, { [NESR]: { plain: fixture("nesr-careers.html") } })).d);
    const out = answerOf(["NESR Sample"], [found]);
    expect(out.follow).toEqual([]);
    expect(out.notFollowed).toEqual([]);
    expect(out.interest).toMatchObject([{ name: "NESR Sample", careersUrl: NESR, tasks: [{ url: NESR, how: "form" }] }]);
  });
});

describe("a graduate door the person said no to", () => {
  const HOME = "https://www.acme.sa/careers";
  const page = html(`<a href="/careers/jobs/">Search jobs</a><a href="/careers/graduate-program/">Graduate Program</a><a href="/careers/internships/">Internship Program</a>`);
  const list = (what: string) => html(`<h1>${what}</h1><a href="/job/Riyadh-${what}-Analyst/70001/">Analyst</a><a href="/job/Jeddah-${what}-Engineer/70002/">Engineer</a>`);
  const site = {
    [HOME]: { plain: page },
    "https://www.acme.sa/careers/jobs/": { plain: list("Jobs") },
    "https://www.acme.sa/careers/graduate-program/": { plain: list("Graduate") },
    "https://www.acme.sa/careers/internships/": { plain: list("Intern") },
  };

  test("with no answer, every door is read", async () => {
    const { d } = await run(HOME, site);
    expect(d.doors?.map((x) => [x.program, x.how])).toEqual([["jobs", "list"], ["graduate", "list"], ["internship", "list"]]);
  });

  test("with graduatePrograms false, its door is noted as skipped and its page is never fetched", async () => {
    const { d, web } = await run(HOME, site, skippedBy({ graduatePrograms: false }));
    expect(d.doors?.map((x) => [x.program, x.how])).toEqual([["jobs", "list"], ["graduate", "skipped"], ["internship", "list"]]);
    expect(web.fetched).not.toContain("https://www.acme.sa/careers/graduate-program/");
  });

  test("only a no skips: not answering does not, and an internship door is never skipped", () => {
    expect(skippedBy({})("graduate")).toBe(false);
    expect(skippedBy({ graduatePrograms: true })("graduate")).toBe(false);
    expect(skippedBy({ tamheer: false })("tamheer")).toBe(true);
    expect(skippedBy({ graduatePrograms: false, tamheer: false })("internship")).toBe(false);
  });
});

describe("a job from a programme door is marked as one", () => {
  test("the door a job was read from is read before the title's words, and a jobs door sets nothing", () => {
    expect(doorOf("graduate")).toBe("graduate");
    expect(doorOf("internship")).toBe("internship");
    expect(doorOf("jobs")).toBeNull();
    // A graduate or Tamheer door makes its jobs programmes of that kind, whatever the title says.
    expect(programFor("Data Analyst", "graduate")).toEqual({ kind: "graduate", term: "graduate program" });
    expect(programFor("محلل بيانات", "tamheer")).toEqual({ kind: "tamheer", term: "tamheer" });
    expect(programFor("Data Analyst", null)).toBeNull();
    expect(programFor("Data Analyst", "internship")).toBeNull();
    // The door wins over a different kind in the title; the title's own term is kept when it agrees.
    expect(programFor("Tamheer Data Analyst", "graduate")?.kind).toBe("graduate");
    expect(programFor("Graduate Development Program", "graduate")).toEqual({ kind: "graduate", term: "graduate development program" });
    // A title's own programme still counts with no door.
    expect(programFor("Graduate Development Program", null)?.kind).toBe("graduate");
    // Nobody's trainee: a hiring or senior title.
    expect(programFor("Senior Manager, Analytics", "graduate")).toBeNull();
    expect(programFor("Recruiter", "tamheer")).toBeNull();
  });

  const GATE = { roles: ["Data Analyst"], experience: ["entry"] as ("intern" | "entry" | "mid" | "senior")[], excludeTitleTerms: [] };
  test("the title gate reads the door: the person's no to a kind of programme sets its door's jobs aside, a yes keeps them", () => {
    const no = titleGate({ ...GATE, graduatePrograms: false, tamheer: false });
    expect(no("Data Analyst", "graduate")).toEqual({ tier: "off_target", why: { code: "program_off", term: "graduate program" } });
    expect(no("Data Analyst", "tamheer")).toEqual({ tier: "off_target", why: { code: "tamheer_off", term: "tamheer" } });
    expect(no("Data Analyst", null).tier).toBe("on_target");
    const yes = titleGate({ ...GATE, experience: ["senior"], graduatePrograms: true });
    // A yes also lifts the stage rule, as it does for a title that names the programme.
    expect(yes("Junior Data Analyst", "graduate").tier).toBe("on_target");
    expect(yes("Junior Data Analyst", null).tier).toBe("off_target");
  });

  test("an internship door's jobs are interns' to the career stage and are internships to the job type", () => {
    const entry = titleGate({ ...GATE, experience: ["entry"] });
    expect(entry("Data Analyst", "internship")).toEqual({ tier: "off_target", why: { code: "stage", term: "internship" } });
    expect(entry("Data Analyst", null).tier).toBe("on_target");
    const intern = titleGate({ ...GATE, experience: ["intern", "entry"] });
    expect(intern("Data Analyst", "internship").tier).toBe("on_target");
    expect(employmentTypeOf({ title: "Data Analyst", employmentType: null, description: null, door: "internship" })).toBe("internship");
    expect(employmentTypeOf({ title: "Data Analyst", employmentType: null, description: null, door: null })).toBeNull();
    // The source's own type and a co-op title come first.
    expect(employmentTypeOf({ title: "Data Analyst", employmentType: "contract", description: null, door: "internship" })).toBe("contract");
    expect(employmentTypeOf({ title: "Co-op Data Analyst", employmentType: null, description: null, door: "internship" })).toBe("coop");
    expect(removeReasons({ title: "Data Analyst", company: null, location: null, tier: "on_target", workMode: null, employmentType: null, door: "internship" }, { experience: ["entry"], places: [], employmentTypes: ["full_time"] }, []).map((r) => r.reason)).toEqual(["seniority", "job_type"]);
  });

  test("a job keeps its door in the store, and the same job read again without one keeps it", () => {
    const store = open(":memory:");
    const job = { source: "company:Acme", url: "https://www.acme.sa/job/1", company: "Acme", title: "Data Analyst" };
    const { id } = upsertJob(store, { ...job, door: "graduate" });
    expect(getJob(store, id)?.door).toBe("graduate");
    upsertJob(store, job);
    expect(getJob(store, id)?.door).toBe("graduate");
    const entry = inboxEntries(store).find((e) => e.id === id);
    expect(entry).toMatchObject({ title: "Data Analyst", door: "graduate", program: "graduate" });
    expect(getJob(store, upsertJob(store, { ...job, url: "https://www.acme.sa/job/2" }).id)?.door).toBeNull();
  });

  // A refresh reads the main list and each door that has jobs.
  const ACME = { name: "Acme", careersUrl: "https://www.acme.sa/careers", robotsOverride: null };
  const MAIN = "https://www.acme.sa/careers/jobs/";
  const GRAD = "https://www.acme.sa/careers/graduate-program/";
  const INTERN = "https://www.acme.sa/careers/internships/";
  const doors: Door[] = [
    { program: "jobs", how: "list", url: MAIN, label: "Jobs" },
    { program: "graduate", how: "list", url: GRAD, label: "Graduate Program" },
    { program: "internship", how: "list", url: INTERN, label: "Internship Program" },
  ];
  const pages: Record<string, string> = {
    [MAIN]: html(`<a href="/job/Riyadh-Analyst/80001/">Data Analyst</a><a href="/job/Jeddah-Engineer/80002/">Cloud Engineer</a>`),
    [GRAD]: html(`<a href="/job/Riyadh-Grad/80011/">Network Engineer</a><a href="/job/Riyadh-Grad-2/80012/">Graduate Development Program</a>`),
    [INTERN]: html(`<a href="/job/Khobar-Intern/80021/">Data Analytics</a>`),
  };
  const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
  const deps = (read: string[], skip?: CompanyDeps["skip"]): CompanyDeps => ({
    discover: async () => ({ method: { kind: "none" }, trail: [] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async (url) => {
      read.push(url);
      return listRead({ kind: "ok", rung: "plain", html: pages[url]!, finalUrl: url });
    },
    skip,
  });
  const titles = (store: ReturnType<typeof open>) =>
    store.db.query<{ title: string; company: string; door: string | null }, []>("SELECT j.title, c.name AS company, j.door FROM jobs j JOIN companies c ON c.id = j.company_id ORDER BY j.title, j.door").all();

  test("a refresh reads every door with jobs, keeps every title as written and marks the jobs of the programme doors", async () => {
    const store = open(":memory:");
    setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: { kind: "list", url: MAIN, vendor: null }, trail: [], doors });
    const read: string[] = [];
    const report = await refreshSource(store, followedSource(store, ACME, deps(read)), NO_FILTERS);
    expect(report).toMatchObject({ outcome: "ok", fetched: 5 });
    expect(read.sort()).toEqual([GRAD, INTERN, MAIN].sort());
    expect(titles(store).map((t) => [t.title, t.door])).toEqual([
      ["Cloud Engineer", null], ["Data Analyst", null], ["Data Analytics", "internship"], ["Graduate Development Program", "graduate"], ["Network Engineer", "graduate"],
    ]);
    expect(titles(store).every((t) => t.company === "Acme")).toBe(true);
    // The graduate door's jobs are graduate programmes to the Programs filter; the internship door's are not a kind of programme.
    const programs = inboxEntries(store).map((e) => [e.title, e.door, e.program]).sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`));
    expect(programs).toEqual([
      ["Cloud Engineer", null, null], ["Data Analyst", null, null], ["Data Analytics", "internship", null], ["Graduate Development Program", "graduate", "graduate"],
      ["Network Engineer", "graduate", "graduate"],
    ]);
  });

  test("a graduate door the person said no to is never read, whatever was stored", async () => {
    const store = open(":memory:");
    setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: { kind: "list", url: MAIN, vendor: null }, trail: [], doors });
    const read: string[] = [];
    await refreshSource(store, followedSource(store, ACME, deps(read, skippedBy({ graduatePrograms: false }))), NO_FILTERS);
    expect(read.sort()).toEqual([INTERN, MAIN].sort());
    expect(titles(store).map((t) => [t.title, t.door])).toEqual([["Cloud Engineer", null], ["Data Analyst", null], ["Data Analytics", "internship"]]);
  });

  test("a site whose jobs are all behind doors is read through them, and a form is no failure", async () => {
    const store = open(":memory:");
    const form: Door = { program: "jobs", how: "form", url: "https://www.acme.sa/careers/future/", label: "Future opportunities" };
    setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: { kind: "none" }, trail: [], doors: [form, doors[2]!] });
    const read: string[] = [];
    const report = await refreshSource(store, followedSource(store, ACME, deps(read)), NO_FILTERS);
    expect(report).toMatchObject({ outcome: "ok", fetched: 1 });
    expect(read).toEqual([INTERN]);
  });
});

// Seen on a real install: register-interest rows changed only when a company was followed or its link changed, so a
// way to register interest the site added later never showed, and one it took down stayed.
describe("a check looks at the ways to register interest again", () => {
  const ACME = { name: "Acme", careersUrl: "https://www.acme.sa/careers", robotsOverride: null };
  const MAIN = "https://www.acme.sa/careers/jobs/";
  const form = (path: string, label: string): Door => ({ program: "jobs", how: "form", url: `https://www.acme.sa${path}`, label });
  const [GONE, USED, DISMISSED, KEPT, NEW] = [form("/old-form", "Old form"), form("/used-form", "Used form"), form("/dismissed-form", "Dismissed form"), form("/talent", "Talent network"), form("/future", "Future opportunities")];
  const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
  const stored = () => {
    const store = open(":memory:");
    setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: { kind: "list", url: MAIN, vendor: null }, trail: [], doors: [{ program: "jobs", how: "list", url: MAIN, label: "Jobs" }, GONE, USED, DISMISSED, KEPT] });
    markDoorDone(store, "Acme", USED.url, true);
    return store;
  };
  const deps = (looked: string[], answered = true, lookDoors = true): CompanyDeps => ({
    discover: async ({ url }: { url: string }) => {
      looked.push(url);
      return { method: { kind: "list", url: MAIN, vendor: null }, trail: [{ url, depth: 0, result: answered ? "ok" : "error" }], doors: answered ? [{ program: "jobs", how: "list", url: MAIN, label: "Jobs" }, KEPT, NEW] : [] };
    },
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async (url) => listRead({ kind: "ok", rung: "plain", html: html(`<a href="/job/Riyadh-Analyst/80001/">Data Analyst</a>`), finalUrl: url }),
    ...(lookDoors && { lookDoors: { keep: (url: string) => url === DISMISSED.url } }),
  });
  const urls = (store: ReturnType<typeof open>) => getCompanyDoors(store, "Acme").filter((d) => d.how === "form").map((d) => d.url).sort();

  test("finds a new one and drops one gone, keeping the ones the person marked done or skipped", async () => {
    const store = stored();
    const looked: string[] = [];
    expect(await refreshSource(store, followedSource(store, ACME, deps(looked)), NO_FILTERS)).toMatchObject({ outcome: "ok" });
    expect(looked).toEqual([ACME.careersUrl]);
    expect(urls(store)).toEqual([DISMISSED.url, NEW.url, KEPT.url, USED.url].sort());
    expect(getCompanyDoors(store, "Acme").find((d) => d.url === USED.url)!.doneAt).not.toBeNull();
  });

  test("a look whose careers page did not answer changes nothing, and a company not chosen for this check is not looked at", async () => {
    const before = urls(stored());
    for (const [answered, lookDoors] of [[false, true], [true, false]] as const) {
      const store = stored();
      const looked: string[] = [];
      await refreshSource(store, followedSource(store, ACME, deps(looked, answered, lookDoors)), NO_FILTERS);
      expect(urls(store)).toEqual(before);
      expect(looked.length).toBe(lookDoors ? 1 : 0);
    }
  });

  test("each check looks at the companies looked at longest ago and not lately, up to its cap", async () => {
    const store = open(":memory:");
    for (const name of ["A", "B", "C"]) setCompanySource(store, name, { startUrl: `https://${name}.example/careers`, method: { kind: "none" }, trail: [] });
    const later = new Date(Date.now() + 60_000);
    expect(doorsDue(store, ["A", "B", "C"], 2, later)).toEqual(["A", "B"]);
    // A company followed just now was looked at just now.
    expect(doorsDue(store, ["A", "B", "C"], 2, new Date(Date.now() - 60_000))).toEqual([]);
    await Bun.sleep(5);
    setCompanyDoors(store, "A", [NEW]);
    expect(doorsDue(store, ["A", "B", "C"], 2, later)).toEqual(["B", "C"]);
    expect(doorsDue(store, ["C", "Unfollowed"], 5, later)).toEqual(["C"]);
  });

  test("a check looks again at a company whose doors were found more than a week ago, and not at one found lately", async () => {
    const BOARD = "https://careers.beta.sa/jobs";
    const site = {
      [BOARD]: { plain: html(`<a href="/jobs/20001">Data Analyst</a><a href="/jobs/20002">BI Developer</a><a href="/talent-network">Join our talent network</a>`) },
      "https://careers.beta.sa/talent-network": { plain: html(`<h1>Talent network</h1><form method="post"><input type="text" name="name"><input type="file" name="cv"></form>`) },
    };
    const check = async (daysAgo: number) => {
      const { ws, cleanup } = fixtureWorkspace({ followed: [{ name: "Beta", careers_url: BOARD }] });
      const store = open(ws.db, ws.repo);
      try {
        setCompanySource(store, "Beta", { startUrl: BOARD, method: { kind: "list", url: BOARD, vendor: null }, trail: [], doors: [{ program: "jobs", how: "form", url: "https://careers.beta.sa/old-form", label: "Old form" }] });
        store.db.query("UPDATE company_sources SET doors_at = ?").run(new Date(Date.now() - daysAgo * 86_400_000).toISOString());
        const prefs = loadPreferences(ws.prefs);
        const followed = loadCompanies(ws.companies, "followed");
        if (!prefs.ok || !followed.ok) throw new Error("the fixture's files did not load");
        const [source] = refreshSources(ws, store, prefs.prefs, followed.companies, 5, fakeWeb(site).runner);
        await refreshSource(store, source!, prefs.prefs);
        return getCompanyDoors(store, "Beta").filter((d) => d.how === "form").map((d) => d.url);
      } finally {
        store.db.close();
        cleanup();
      }
    };
    expect(await check(8)).toEqual(["https://careers.beta.sa/talent-network"]);
    expect(await check(1)).toEqual(["https://careers.beta.sa/old-form"]);
  });
});

describe("the task on the Companies screen", () => {
  const form: Door = { program: "jobs", how: "form", url: NESR, label: "NESR - Careers" };
  const box: Door = { program: "jobs", how: "mailbox", url: "mailto:careers@nesr.com", label: "careers@nesr.com" };

  test("is stored with the company, and a done mark is remembered, also through a new discovery of the same door", () => {
    const store = open(":memory:");
    setCompanySource(store, "NESR", { startUrl: NESR, method: { kind: "none" }, trail: [], doors: [form, box, { program: "graduate", how: "skipped", url: "https://nesr.com/grad", label: "Graduates" }] });
    expect(getCompanyDoors(store, "NESR").map((d) => [d.how, d.doneAt])).toEqual([["form", null], ["mailbox", null], ["skipped", null]]);
    expect(markDoorDone(store, "NESR", NESR, true)).toBe(true);
    expect(markDoorDone(store, "NESR", "https://nesr.com/grad", true)).toBe(false);
    setCompanyDoors(store, "NESR", [form, box]);
    const after = getCompanyDoors(store, "NESR");
    expect(after.find((d) => d.url === NESR)!.doneAt).not.toBeNull();
    expect(after.find((d) => d.url === box.url)!.doneAt).toBeNull();
    expect(markDoorDone(store, "NESR", NESR, false)).toBe(true);
    expect(getCompanyDoors(store, "NESR").find((d) => d.url === NESR)!.doneAt).toBeNull();
  });

  test("a company with only an interest door is listed with its own state, one with a list keeps the list's", () => {
    const store = open(":memory:");
    setCompanySource(store, "NESR", { startUrl: NESR, method: { kind: "none" }, trail: [], doors: [form] });
    expect(healthOf(getCompanySource(store, "NESR"), [])).toEqual({ state: "interest" });
    setCompanySource(store, "NESR", { startUrl: NESR, method: { kind: "list", url: NESR, vendor: null }, trail: [], doors: [{ ...form, how: "list" }, box] });
    expect(healthOf(getCompanySource(store, "NESR"), [])).toEqual({ state: "unchecked" });
  });

  test("a blocked page is still a problem, whatever else the site showed", () => {
    const store = open(":memory:");
    setCompanySource(store, "NESR", { startUrl: NESR, method: { kind: "none" }, trail: [{ url: NESR, depth: 0, result: "captcha" }], doors: [form] });
    expect(healthOf(getCompanySource(store, "NESR"), [])).toMatchObject({ state: "blocked", why: "captcha" });
  });
});

describe("the route behind the Done button", () => {
  const form: Door = { program: "jobs", how: "form", url: NESR, label: "NESR - Careers" };
  const { ws, cleanup } = fixtureWorkspace({ followed: [{ name: "NESR", careers_url: NESR }], found: { NESR: { kind: "none" } }, doors: { NESR: [form] } });
  const api = createApi(ws, fakeDeps());
  const app = createApp({ api: api.routes });
  afterAll(() => {
    api.close();
    cleanup();
  });
  const mark = async (body: unknown) => {
    const res = await app.request("/api/companies/NESR/interest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Followed };
  };
  const listed = async () => ((await (await app.request("/api/companies")).json()) as Followed[])[0]!;

  test("lists the task with the company, marks it done, and takes the mark back", async () => {
    expect(await listed()).toMatchObject({ name: "NESR", health: { state: "interest" }, interest: [{ url: NESR, how: "form", state: "todo" }] });
    expect((await mark({ url: NESR, done: true })).body.interest[0]!.state).toBe("done");
    expect((await listed()).interest[0]!.state).toBe("done");
    expect((await mark({ url: NESR, done: false })).body.interest[0]!.state).toBe("todo");
  });

  test("refuses a task the company does not have, and a request without a link", async () => {
    expect((await mark({ url: "https://nesr.com/other", done: true })).status).toBe(404);
    expect((await mark({ url: NESR })).status).toBe(400);
  });
});

// Seen in an audit of real careers sites: job systems give every company a way to register interest at a fixed address,
// linked with words that say nothing about it ("Sign Up", "Connect", "Create an account"), and often drawn by script.
describe("a job system's own way to register interest", () => {
  const HOME = "https://careers.acme-example.sa/";
  const shell = html(`<title>Acme Careers</title><div id="root"></div><script src="/app.js"></script>`);
  const doorsFrom = async (links: string, pages: Record<string, string> = {}) =>
    (await findDoors({ pages: [{ finalUrl: HOME, html: html(links) }], method: { kind: "none" }, allowed: () => true, budget: 10, open: async (u) => ({ finalUrl: u, html: pages[u] ? html(pages[u]) : shell }) })).doors
      .filter((d) => d.how === "form").map((d) => d.url);

  test("Workday's introduceYourself, Teamtailor's Connect, Pinpoint's register your interest, SuccessFactors' talent community and Eightfold's careers/join are forms", async () => {
    const links = [
      `<a href="https://acme.wd3.myworkdayjobs.com/en-US/Acme_External/introduceYourself">Sign Up</a>`,
      `<a href="https://acme.teamtailor.com/connect">Connect</a>`,
      `<a href="https://acme.pinpointhq.com/register-your-interest/new">Register Your Interest</a>`,
      `<a href="/talentcommunity/subscribe/?locale=en_US" title="Create an account">Create an account</a>`,
      `<a href="/careers/join?domain=acme-example.sa">Join</a>`,
    ];
    // SuccessFactors' sign-up makes an account: its page asks for a password.
    const signUp = { [`${HOME}talentcommunity/subscribe/?locale=en_US`]: `<form method="post"><input type="email" name="email"><input type="password" name="password"></form>` };
    expect(await doorsFrom(links.join(""), signUp)).toEqual([
      "https://acme.wd3.myworkdayjobs.com/en-US/Acme_External/introduceYourself",
      "https://acme.teamtailor.com/connect",
      "https://acme.pinpointhq.com/register-your-interest/new",
      `${HOME}talentcommunity/subscribe/?locale=en_US`,
      `${HOME}careers/join?domain=acme-example.sa`,
    ]);
  });

  test("their sign-ins and one job's apply step are not", async () => {
    const links = [
      `<a href="https://acme.teamtailor.com/connect/login">Log in to Connect</a>`,
      `<a href="/talentcommunity/apply/114491/?locale=en_US">Apply now</a>`,
      `<a href="https://acme.wd3.myworkdayjobs.com/en-US/Acme_External">Sign Up</a>`,
    ];
    expect(await doorsFrom(links.join(""))).toEqual([]);
  });

  test("a Teamtailor posting for the talent community is a form, an ordinary posting is not", async () => {
    const TALENT = "https://acme.teamtailor.com/jobs/1234567-talent-community";
    const posting = (title: string) => `<title>${title} - Acme</title><script type="application/ld+json">{"@type":"JobPosting","title":"${title}"}</script><h1>${title}</h1><form method="post"><input type="text" name="name"><input type="file" name="cv"></form>`;
    const links = `<a href="${TALENT}">Talent Community</a><a href="https://acme.teamtailor.com/jobs/7654321-widget-engineer">Widget Engineer</a>`;
    expect(await doorsFrom(links, { [TALENT]: posting("Talent Community"), "https://acme.teamtailor.com/jobs/7654321-widget-engineer": posting("Widget Engineer") })).toEqual([TALENT]);
    // The same through discovery, which opens each door's page itself.
    const { d } = await run(HOME, { [HOME]: { plain: html(`<h1>Careers at Acme</h1>${links}`) }, [TALENT]: { plain: html(posting("Talent Community")) }, "https://acme.teamtailor.com/jobs/7654321-widget-engineer": { plain: html(posting("Widget Engineer")) } });
    expect(d.doors?.filter((x) => x.how === "form").map((x) => x.url)).toEqual([TALENT]);
  });
});

// Seen on a real check: one bank's talent form was listed three times (its English, Arabic and plain addresses), another
// company's "form" was one job's posting with and without ?apply=true, and a "Post your CV" link led to a sign-in.
describe("one task per form", () => {
  const BASE = "https://careers.example-bank.sa";
  const CV_FORM = `<h1>Join our talent network</h1><form method="post"><input type="text" name="name"><input type="file" name="cv"></form>`;

  test("the same form in another language, with its apply step or a tracking tag, is one form", () => {
    const key = formKey(`${BASE}/en/talent-network/`);
    for (const url of [`${BASE}/ar/talent-network`, `${BASE}/ar-sa/talent-network/`, "https://www.careers.example-bank.sa/talent-network?lang=ar", `${BASE}/talent-network?apply=true&utm_source=x`]) {
      expect(formKey(url)).toBe(key);
    }
    // A different page, or a query that names something else, is another form.
    expect(formKey(`${BASE}/graduates/`)).not.toBe(key);
    expect(formKey(`${BASE}/talent-network?track=engineering`)).not.toBe(key);
    expect(formKey("mailto:Careers@Example-Bank.sa")).toBe(formKey("mailto:careers@example-bank.sa"));
  });

  test("a site linking its form in two languages and with its apply step gives one task", async () => {
    const home = html(`<a href="/en/talent-network">Join our talent network</a><a href="/ar/talent-network">انضم إلى مجتمع المواهب</a><a href="/talent-network?apply=true">Register your interest in a career with us</a>`);
    const pages: Record<string, string> = { [`${BASE}/en/talent-network`]: CV_FORM, [`${BASE}/ar/talent-network`]: CV_FORM, [`${BASE}/talent-network?apply=true`]: CV_FORM };
    const { doors } = await findDoors({ pages: [{ finalUrl: `${BASE}/`, html: home }], method: { kind: "none" }, allowed: () => true, open: async (url) => (pages[url] ? { finalUrl: url, html: html(pages[url]) } : null) });
    expect(doors.filter((d) => d.how === "form").map((d) => d.url)).toEqual([`${BASE}/en/talent-network`]);
  });

  test("one job's posting is not a form, with or without its apply step", async () => {
    const posting = `<script type="application/ld+json">{"@type":"JobPosting","title":"Process Engineer"}</script><h1>Process Engineer</h1>${CV_FORM}`;
    const url = "https://example.hire.example-ats.com/jobs/proc-eng";
    expect(interestOn(html(posting), url).doors).toEqual([]);
    expect(interestOn(html(posting), `${url}?apply=true`).doors).toEqual([]);
    const home = html(`<a href="${url}?apply=true">Submit your CV</a>`);
    const { doors } = await findDoors({ pages: [{ finalUrl: `${BASE}/`, html: home }], method: { kind: "none" }, allowed: () => true, open: async (u) => ({ finalUrl: u, html: html(posting) }) });
    expect(doors).toEqual([]);
  });

  test("a \"Post your CV\" link that leads to a sign-in is not a form", async () => {
    const login = html(`<h1>Candidate login</h1><form method="post"><input type="email" name="email"><input type="password" name="password"><button>Sign in</button></form>`);
    const home = html(`<a href="/candidate/login">Post your CV</a>`);
    const found = await findDoors({ pages: [{ finalUrl: `${BASE}/`, html: home }], method: { kind: "none" }, allowed: () => true, open: async (u) => ({ finalUrl: u, html: login }) });
    expect(found).toEqual({ doors: [], undecided: [] });
  });

  // A job board's "Post Your CV" opens its candidate sign-in, with where to go after it in the address; the sign-in form
  // is drawn by script, so the page a reader gets shows no password field.
  test("a \"Post Your CV\" link to a sign-in drawn by script is not a form, nor is one stored before", async () => {
    const LOGIN = `${BASE}/en/login/?return_url=%2fen%2fnew-cv%2f`;
    const home = html(`<a href="/en/login/?return_url=%2fen%2fnew-cv%2f">Post Your CV</a>`);
    const shell = html(`<title>Login | Example Bank Careers</title><div id="app"></div>`);
    const found = await findDoors({ pages: [{ finalUrl: `${BASE}/`, html: home }], method: { kind: "none" }, allowed: () => true, open: async (u) => ({ finalUrl: u, html: shell }) });
    expect(found).toEqual({ doors: [], undecided: [] });
    const store = open(":memory:");
    const form = (url: string, label: string): Door => ({ program: "jobs", how: "form", url, label });
    setCompanySource(store, "Example Bank", { startUrl: `${BASE}/`, method: { kind: "none" }, trail: [], doors: [form(LOGIN, "Post Your CV"), form(`${BASE}/candidate/sign-in`, "Post your CV"), form(`${BASE}/talent-network`, "Talent network")] });
    expect(getCompanyDoors(store, "Example Bank").map((d) => d.url)).toEqual([`${BASE}/talent-network`]);
  });

  // Seen on a real install: rows stored by an older version stayed on the Companies screen after the rules that drop
  // them landed, because nothing judged a stored row again.
  test("a stored row that is no way to register interest is not listed: a posting, another region's mailbox, a page named only for the company", () => {
    const store = open(":memory:");
    const row = (how: "form" | "mailbox", url: string, label: string): Door => ({ program: "jobs", how, url, label });
    const good = [
      row("form", `${BASE}/en/talent-network`, "Talent network"),
      row("form", `${BASE}/en/careers/employment-application-form`, "Explore career opportunities"),
      row("form", `${BASE}/web/guest/job-application`, "Example Bank"),
      row("mailbox", "mailto:careers@example-bank.sa", "careers@example-bank.sa"),
    ];
    const bad = [
      row("form", `${BASE}/sa/careers/senior-widget-engineer-riyadh`, "Senior Widget Engineer Job, Riyadh | Example Bank"),
      row("form", "https://jobs.example-ats.com/example-bank/jobs/48213", "Widget Analyst"),
      row("mailbox", "mailto:hr.direct.americas@example-bank.sa", "hr.direct.americas@example-bank.sa"),
      row("mailbox", "mailto:careers.canada@example-bank.sa", "careers.canada@example-bank.sa"),
      row("mailbox", "mailto:accommodations@example-bank.sa", "accommodations@example-bank.sa"),
      row("form", `${BASE}/`, "Example Bank"),
    ];
    setCompanySource(store, "Example Bank", { startUrl: `${BASE}/`, method: { kind: "none" }, trail: [], doors: [...good, ...bad] });
    // A row the person already marked done stays: it is their record of what they did.
    markDoorDone(store, "Example Bank", "mailto:careers.canada@example-bank.sa", true);
    const [view] = followedViews(store, [{ name: "Example Bank", careersUrl: `${BASE}/`, aliases: [], robotsOverride: null }], { inbox: [], linkedinOn: false });
    expect(view!.interest.map((t) => t.url)).toEqual([...good.map((d) => d.url), "mailto:careers.canada@example-bank.sa"]);
  });

  test("a mailbox for another region is not a door when discovery finds it, whatever its sentence says", async () => {
    const page = html(`<h1>Careers</h1><p>Send your CV to careers@example-bank.sa.</p><p>In the Americas, send your CV to careers.americas@example-bank.sa.</p>`);
    expect(interestOn(page, `${BASE}/careers`).doors.map((d) => d.url)).toEqual(["mailto:careers@example-bank.sa"]);
  });

  test("doors stored before this are listed once per form, done when either was marked done", () => {
    const store = open(":memory:");
    const form = (url: string): Door => ({ program: "jobs", how: "form", url, label: "Talent network" });
    setCompanySource(store, "Example Bank", {
      startUrl: `${BASE}/`, method: { kind: "none" }, trail: [],
      doors: [form(`${BASE}/en/talent-network`), form(`${BASE}/ar/talent-network`), form(`${BASE}/talent-network`), form(`${BASE}/graduates`)],
    });
    markDoorDone(store, "Example Bank", `${BASE}/ar/talent-network`, true);
    const [view] = followedViews(store, [{ name: "Example Bank", careersUrl: `${BASE}/`, aliases: [], robotsOverride: null }], { inbox: [], linkedinOn: false });
    expect(view!.interest.map((t) => [t.url, t.state])).toEqual([[`${BASE}/en/talent-network`, "done"], [`${BASE}/graduates`, "todo"]]);
  });
});
