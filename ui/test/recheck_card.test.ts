// What the "check again" card offers and says, from the server's view, in both languages.
import { expect, test } from "bun:test";
import { backJobs, canRun, cardStage, companiesSaid, costSaid, standing, ticked } from "../src/inbox/recheck.ts";
import type { RecheckGroup } from "../src/lib/api.ts";
import { counted, message } from "../src/lib/i18n.tsx";
import type { Lang } from "../src/lib/format.ts";

const words = (lang: Lang) => ({ lang, t: (key: Parameters<typeof message>[1], vars?: Parameters<typeof message>[2]) => message(lang, key, vars), count: (key: Parameters<typeof message>[1], n: number, vars?: Parameters<typeof message>[2]) => counted(lang, key, n, vars) });
const moved = (over: object = {}): RecheckGroup => ({ id: "moved", jobs: ["a", "b"], count: 2, left: 2, state: "open", minutes: 2, usd: 0.24, chosen: true, ...over });
const cities = (over: object = {}): RecheckGroup => ({ id: "cities", companies: ["A Co"], count: 1, left: 1, state: "open", minutes: 1, found: 0, scores: false, ...over });

test("the free group starts ticked, one that uses the AI does not, and one that stopped does", () => {
  expect([ticked(cities(), {}), ticked(moved(), {}), ticked(moved({ state: "stopped", left: 1 }), {})]).toEqual([true, false, true]);
  expect([ticked(cities(), { cities: false }), ticked(moved(), { moved: true })]).toEqual([false, true]);
  expect(ticked(cities({ state: "done" }), { cities: true })).toBe(false);
});

test("with no AI the jobs that came back are news, and the card only closes", () => {
  expect(canRun(moved({ chosen: false }))).toBe(false);
  expect(cardStage([moved({ chosen: false })])).toBe("over");
  expect(cardStage([moved(), cities({ state: "running" })])).toBe("pick");
  expect(cardStage([cities({ state: "running" })])).toBe("running");
});

test("the cost says the time and the price it knows, and that the AI is used when it knows neither", () => {
  const en = words("en");
  expect(costSaid(moved(), en)).toBe("Uses your AI for about 2 minutes, about \u2066$0.24\u2069.");
  expect(costSaid(moved({ usd: null }), en)).toBe("Uses your AI for about 2 minutes.");
  expect(costSaid(moved({ usd: null, minutes: null }), en)).toBe("Uses your AI.");
  expect(costSaid(cities(), en)).toBe("Free, about a minute.");
  expect(costSaid(cities({ scores: true }), en)).toBe("Free, about a minute. Your AI then scores new ones.");
  expect(costSaid(moved({ usd: null }), words("ar"))).toBe("يستخدم ذكاءك الاصطناعي نحو دقيقتين.");
});

test("a group says where it stands", () => {
  const en = words("en");
  expect(standing(moved(), en)).toBeNull();
  expect(standing(moved({ state: "running", left: 1 }), en)).toBe("Scoring again, 1 of 2 done");
  expect(standing(moved({ state: "stopped", left: 1 }), en)).toBe("1 of 2 checked so far.");
  expect(standing(cities({ state: "done", left: 0 }), en)).toBe("Read again, nothing new for your Inbox");
  expect(standing(cities({ state: "done", left: 0, found: 3 }), en)).toBe("Read again, 3 new jobs in your Inbox");
});

test("many companies are named by the first three and a count", () => {
  const bare = (text: string) => text.replace(/[\u2068\u2069]/g, "");
  expect(bare(companiesSaid(["A", "B"], words("en")))).toBe("A and B");
  expect(bare(companiesSaid(["A", "B", "C", "D", "E"], words("en")))).toBe("A, B, C and 2 more");
  expect(bare(companiesSaid(["A", "B", "C", "D", "E"], words("ar")))).toBe("A، B، C وشركتان أخريان");
});

test("Show them lists the jobs that came back, and nothing when there are none", () => {
  expect([...backJobs({ answer: null, groups: [cities(), moved()] })!]).toEqual(["a", "b"]);
  expect(backJobs({ answer: null, groups: [cities()] })).toBeNull();
  expect(backJobs(null)).toBeNull();
});
