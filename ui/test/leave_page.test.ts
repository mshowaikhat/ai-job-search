// A page that is left lets go of the reads it still waits on. Chrome keeps a page that was left for Back with its requests
// still open, and allows six connections to one server: on a server that does not answer, the Companies or Preferences
// page held five, and the next page could not load its fonts for about 90 s. A write is left to finish.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

type Sent = { path: string; method: string; signal?: AbortSignal };
const sent: Sent[] = [];
const saved = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, EventSource: globalThis.EventSource };

beforeAll(() => {
  Object.assign(globalThis, {
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    EventSource: class { close() {} },
    // A server that never answers: a request ends only when it is aborted, as the browser's fetch does.
    fetch: (url: string, init?: RequestInit) => {
      sent.push({ path: url, method: init?.method ?? "GET", signal: init?.signal ?? undefined });
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    },
  });
});
afterAll(() => void Object.assign(globalThis, saved));

test("leaving the page aborts the reads under way and leaves their queries loading, not failed; a write goes on", async () => {
  const { COMPANIES_KEY, connectLive, getCompanies, unfollowCompany } = await import("../src/lib/api.ts");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const stop = connectLive(client);
  const observer = new QueryObserver(client, { queryKey: COMPANIES_KEY, queryFn: getCompanies });
  const unsubscribe = observer.subscribe(() => {});
  void unfollowCompany("Example Co").catch(() => {});
  await Bun.sleep(0);
  const read = sent.find((s) => s.path === "/api/companies")!;
  const write = sent.find((s) => s.method === "DELETE")!;
  expect(read.signal?.aborted).toBe(false);

  window.dispatchEvent(new Event("pagehide"));
  await Bun.sleep(0);

  expect(read.signal?.aborted).toBe(true);
  expect(write.signal?.aborted ?? false).toBe(false);
  const state = client.getQueryState(COMPANIES_KEY)!;
  expect([state.status, state.fetchStatus, state.error]).toEqual(["pending", "idle", null]);

  // The page shown again from Back asks again, on a connection of its own.
  client.invalidateQueries();
  await Bun.sleep(0);
  const again = sent.filter((s) => s.path === "/api/companies").at(-1)!;
  expect(again).not.toBe(read);
  expect(again.signal?.aborted).toBe(false);
  unsubscribe();
  stop();
});
