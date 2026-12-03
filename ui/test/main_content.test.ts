// The text stored from a company's own job page is the posting, not the site's menu before it: the JobPosting data's
// description first, then <main>, then an <article> that is most of the page, then the block holding most of the text.
// The pages are made up; each has the chrome real careers sites wrap a job in.
import { expect, test } from "bun:test";
import { mainContent } from "../server/fetch/main_content.ts";

const words = (html: string) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const POSTING = `<h1>Senior Data Analyst</h1><p>You will build dashboards for the finance team in Riyadh and answer questions from the business with SQL.</p>
<h2>What you will do</h2><ul><li>Own the monthly reporting pack</li><li>Work with engineers on data quality</li></ul><h2>What you bring</h2><p>Four years of analytics experience and strong SQL.</p>`;
const MENU = `<nav><ul><li><a href="/">Home</a></li><li><a href="/about">About Acme</a></li><li><a href="/jobs">All jobs</a></li><li><a href="/ar">العربية</a></li></ul></nav>`;
const COOKIES = `<div id="cookie-banner"><p>We use cookies to improve your visit.</p><button>Accept all cookies</button></div>`;
const FOOTER = `<footer><p>Acme Holdings, King Fahd Road, Riyadh</p><a href="/privacy">Privacy</a><a href="/terms">Terms</a></footer>`;
const page = (body: string, head = "") => `<!doctype html><html><head><title>Senior Data Analyst - Acme</title>${head}</head><body>${body}</body></html>`;
const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

function expectPosting(html: string) {
  const text = words(mainContent(html));
  expect(text).toContain("Senior Data Analyst");
  expect(text).toContain("Own the monthly reporting pack");
  expect(text).toContain("Four years of analytics experience");
  for (const chrome of ["About Acme", "All jobs", "العربية", "We use cookies", "Accept all cookies", "King Fahd Road", "Privacy", "Similar jobs"]) {
    expect(text).not.toContain(chrome);
  }
}

test("the JobPosting data's description is the posting, when the page has one", () => {
  const description = `<p>You will build dashboards for the finance team in Riyadh with SQL.</p><ul><li>Own the monthly reporting pack</li></ul><p>Four years of analytics experience.</p>`;
  const html = page(`${COOKIES}${MENU}<main>Loading...</main>${FOOTER}`, ld({ "@type": "JobPosting", title: "Senior Data Analyst", description }));
  const text = words(mainContent(html));
  expect(text).toBe("You will build dashboards for the finance team in Riyadh with SQL. Own the monthly reporting pack Four years of analytics experience.");
});

test("a description written as escaped HTML, or as plain lines, is read as the posting too", () => {
  const escaped = "&lt;p&gt;You will build dashboards for the finance team in Riyadh and own the reporting pack.&lt;/p&gt;&lt;p&gt;Four years of analytics experience &amp;amp; SQL.&lt;/p&gt;";
  expect(words(mainContent(page(MENU, ld({ "@type": "JobPosting", description: escaped }))))).toContain("Four years of analytics experience &amp; SQL.");
  const plain = "You will build dashboards for the finance team in Riyadh and own the reporting pack.\nFour years of analytics experience & SQL.";
  const text = mainContent(page(MENU, ld({ "@type": "JobPosting", description: plain })));
  expect(text).toBe("<div><p>You will build dashboards for the finance team in Riyadh and own the reporting pack.</p><p>Four years of analytics experience &amp; SQL.</p></div>");
});

test("a description too short to be the posting is not trusted over the page", () => {
  const html = page(`${MENU}<main>${POSTING}</main>`, ld({ "@type": "JobPosting", description: "Apply now" }));
  expectPosting(html);
});

test("the page's <main> is the posting: the menu, header, cookie notice and footer around it are left out", () => {
  expectPosting(page(`${COOKIES}<header><a href="/">Acme</a>${MENU}</header><main>${POSTING}</main>${FOOTER}`));
});

test("menus and a list of similar jobs inside <main> are dropped, and the header that names the job is kept", () => {
  const html = page(`<main><header><h1>Senior Data Analyst</h1></header>${MENU}<section>${POSTING.replace("<h1>Senior Data Analyst</h1>", "")}</section><aside><h2>Similar jobs</h2><a href="/j/2">Analyst II</a></aside></main>`);
  expectPosting(html);
});

test("an <article> that is most of the page is the posting, with no <main>", () => {
  expectPosting(page(`${COOKIES}${MENU}<article>${POSTING}</article>${FOOTER}`));
});

test("a small <article> card in a list of similar jobs is not taken for the posting", () => {
  const html = page(`${MENU}<div class="job">${POSTING}</div><article><h3>Similar jobs</h3><p>Analyst II, Jeddah</p></article>${FOOTER}`);
  const text = words(mainContent(html));
  expect(text).toContain("Own the monthly reporting pack");
});

test("with no <main> or <article>, the block holding most of the text is the posting", () => {
  const html = page(`${COOKIES}<header>${MENU}</header><div id="wrap"><div class="sidebar"><a href="/x">Careers home</a></div><div class="job-detail"><div>${POSTING}</div></div></div>${FOOTER}`);
  expectPosting(html);
});

test("a cookie notice is dropped by what it says, not only by what its markup is called", () => {
  const html = page(`<div class="top"><p>We use cookies to improve your visit. Accept all cookies.</p></div><div class="content">${POSTING}</div>${FOOTER}`);
  const text = words(mainContent(html));
  expect(text).not.toContain("We use cookies");
  expect(text).toContain("Own the monthly reporting pack");
});

test("an unclosed tag, an unknown tag and a script in the page do not break it", () => {
  const html = page(`<main><p>First line<p>Second line ${POSTING}<custom-tag>x<script>var a = "<nav>not a menu</nav>"</script></main>`);
  const text = words(mainContent(html));
  expect(text).toContain("First line");
  expect(text).toContain("Four years of analytics experience");
});

test("a page with nothing to pick from is returned as it was", () => {
  expect(mainContent("<html><body></body></html>")).toBe("<html><body></body></html>");
  expect(mainContent("just some text")).toBe("just some text");
});

test("an Arabic posting keeps its own text, and the menu in Arabic goes", () => {
  const html = page(`<nav><a href="/">الرئيسية</a><a href="/jobs">كل الوظائف</a></nav><main><h1>محلل بيانات</h1><p>ستبني لوحات متابعة لفريق المالية في الرياض وتجيب عن أسئلة الأعمال باستخدام SQL، وتعمل مع المهندسين على جودة البيانات كل شهر.</p></main>`);
  const text = words(mainContent(html));
  expect(text).toContain("محلل بيانات");
  expect(text).not.toContain("كل الوظائف");
});
