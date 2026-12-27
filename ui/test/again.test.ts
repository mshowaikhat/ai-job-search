// A burst of changes: the list keeps moving with every read, and what it ends on is the last state.
import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { readsAgain } from "../src/lib/again.ts";

const READ_MS = 40;

// A page that shows a server's `state`, each read taking READ_MS and answering with the state it began with.
async function page() {
  const client = new QueryClient();
  const server = { state: 0, reads: 0 };
  const shown: number[] = [];
  const observer = new QueryObserver(client, {
    queryKey: ["inbox"],
    queryFn: async () => {
      server.reads++;
      const then = server.state;
      await Bun.sleep(READ_MS);
      return then;
    },
  });
  const leave = observer.subscribe((r) => r.data !== undefined && shown.at(-1) !== r.data && shown.push(r.data));
  const again = readsAgain(client);
  await Bun.sleep(READ_MS * 2);
  const change = () => {
    server.state++;
    again.stale();
  };
  const quiet = async () => {
    while (client.isFetching()) await Bun.sleep(5);
    await Bun.sleep(5);
    if (client.isFetching()) await quiet();
  };
  return { client, server, shown, change, quiet, stop: () => (again.stop(), leave(), client.clear()) };
}

test("changes that come faster than a read do not hold the list back, and the last one lands", async () => {
  const p = await page();
  for (let i = 0; i < 20; i++) {
    p.change();
    await Bun.sleep(READ_MS / 4);
  }
  // Still in the burst's wake: the list has moved several times, not waited for the end.
  expect(p.shown.length).toBeGreaterThan(3);
  await p.quiet();
  expect(p.shown.at(-1)).toBe(20);
  p.stop();
});

test("a change during a read costs one more read, however many came", async () => {
  const p = await page();
  const before = p.server.reads;
  p.change();
  p.change();
  p.change();
  await p.quiet();
  expect(p.server.reads - before).toBe(2);
  expect(p.shown.at(-1)).toBe(3);
  p.stop();
});

test("a read given up for a change made on the page is not put back by itself", async () => {
  const p = await page();
  p.change();
  p.change();
  await p.client.cancelQueries({ queryKey: ["inbox"] });
  p.client.setQueryData(["inbox"], 99);
  await Bun.sleep(READ_MS * 2);
  expect(p.shown.at(-1)).toBe(99);
  p.change();
  await p.quiet();
  expect(p.shown.at(-1)).toBe(3);
  p.stop();
});
