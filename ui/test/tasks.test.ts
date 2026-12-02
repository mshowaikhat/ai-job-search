import { expect, test } from "bun:test";
import { taskRunner } from "../server/tasks.ts";

test("a task's end time is when its work ended, not when it started", async () => {
  const tasks = taskRunner<{ slow: string }>(() => {}, (err) => ({ error: String(err), code: null }));
  const { task, done } = tasks.start("slow", "slow", async () => {
    await Bun.sleep(30);
    return "ok";
  });
  const { task: ended } = await done;
  expect(ended.finished).toMatchObject({ ok: true, result: "ok" });
  expect(Date.parse(ended.finished!.at) - Date.parse(task.startedAt)).toBeGreaterThanOrEqual(25);
});
