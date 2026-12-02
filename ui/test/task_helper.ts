// Runs one background task the way a page does: POST /api/tasks starts it (or joins the one running), then the task
// is read until it has finished. The answer is shaped like a plain request's: the result with 200, the refusal the
// start was given, or the task's failure with 500.
import type { Task, TaskStart } from "../server/api.ts";

type App = { request(path: string, init?: RequestInit): Response | Promise<Response> };

export async function runTask<R>(app: App, start: TaskStart | Record<string, unknown>): Promise<{ status: number; body: R }> {
  const res = await app.request("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(start) });
  if (res.status !== 202) return { status: res.status, body: (await res.json()) as R };
  let task = (await res.json()) as Task;
  while (!task.finished) {
    await Bun.sleep(2);
    task = (await (await app.request(`/api/tasks/${task.id}`)).json()) as Task;
  }
  return task.finished.ok ? { status: 200, body: task.finished.result as R } : { status: 500, body: { error: task.finished.error, code: task.finished.code } as R };
}
