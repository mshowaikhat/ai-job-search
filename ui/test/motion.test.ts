// Motion written from script reads its durations from the CSS tokens. The built page writes them differently from the
// source, and a duration read wrong made every such animation end at once.
import { expect, test } from "bun:test";
import { toMs } from "../src/inbox/motion.ts";

test("a duration token reads the same whether the page writes it in milliseconds or, once built, in seconds", () => {
  expect(toMs("150ms")).toBe(150);
  expect(toMs(".15s")).toBe(150);
  expect(toMs(" 0.26s ")).toBe(260);
  expect(toMs("")).toBe(0);
});
