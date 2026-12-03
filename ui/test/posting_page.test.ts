import { expect, test } from "bun:test";
import { postingFacts } from "../server/fetch/posting_page.ts";

const page = (body: string, head = "") => `<html><head><title>Role</title>${head}</head><body>${body}</body></html>`;
const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

test("a page's own JobPosting data gives the place and the date", () => {
  const html = page("<h1>Data Analyst</h1>", ld({
    "@context": "https://schema.org", "@type": "JobPosting", title: "Data Analyst", datePosted: "2026-11-20T08:00:00Z",
    jobLocation: { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: "Riyadh", addressCountry: { name: "Saudi Arabia" } } },
  }));
  expect(postingFacts(html)).toEqual({ location: "Riyadh, Saudi Arabia", locationFrom: "structured", postedAt: "2026-11-20" });
});

test("JobPosting data is found in a list and in a graph, and a site with several places lists them", () => {
  const html = page("", ld({ "@graph": [{ "@type": "WebSite" }, { "@type": ["JobPosting"], jobLocation: [{ address: { addressLocality: "Jeddah" } }, { address: { addressLocality: "Dammam" } }] }] }));
  expect(postingFacts(html).location).toBe("Jeddah; Dammam");
});

test("a remote posting with no address says Remote", () => {
  expect(postingFacts(page("", ld({ "@type": "JobPosting", jobLocationType: "TELECOMMUTE" }))).location).toBe("Remote");
});

test("a block that is not JSON says nothing and the next answer is tried", () => {
  const html = page("<p>Location: Dammam, Saudi Arabia</p>", '<script type="application/ld+json">{ not json</script>');
  expect(postingFacts(html)).toEqual({ location: "Dammam, Saudi Arabia", locationFrom: "labelled", postedAt: null });
});

test("a labelled line gives the place, in English or Arabic, when the value names a place", () => {
  expect(postingFacts(page("<ul><li>Department: Finance</li><li>Location: Riyadh</li></ul>")).location).toBe("Riyadh");
  expect(postingFacts(page("<div><span>الموقع: جدة</span></div>")).location).toBe("جدة");
});

test("a label whose value names no place is not taken", () => {
  expect(postingFacts(page("<p>Location: see the description below</p>")).location).toBeNull();
});

test("a labelled date is read when the page has no structured one", () => {
  expect(postingFacts(page("<p>Posted on: 2026-10-02</p>")).postedAt).toBe("2026-10-02");
  expect(postingFacts(page("<p>Posted on: soon</p>")).postedAt).toBeNull();
});

test("the one city a posting's text names is its place, only when nothing better answered", () => {
  const text = "You will join our data team in Dammam and build reports for the business.";
  expect(postingFacts(page("<p>Data Analyst</p>"), text)).toEqual({ location: "Dammam", locationFrom: "sole_city", postedAt: null });
  expect(postingFacts(page("<p>Location: Riyadh</p>"), text)).toMatchObject({ location: "Riyadh", locationFrom: "labelled" });
});

test("a text naming two cities, a region, or none gives no place", () => {
  expect(postingFacts(page(""), "Offices in Riyadh and Jeddah.").location).toBeNull();
  expect(postingFacts(page(""), "Based in Dammam, Eastern Province.").location).toBeNull();
  expect(postingFacts(page(""), "A role in the data team.").location).toBeNull();
});

test("the page's own menus and footer are not read for the weakest answer", () => {
  const html = page("<footer>Head office: Riyadh</footer><p>Data Analyst</p>");
  expect(postingFacts(html, null).location).toBeNull();
});
