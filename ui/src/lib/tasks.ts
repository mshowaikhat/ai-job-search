// Background tasks, the one way every screen starts and reads them: the list they share, a start that shows at once,
// and the failures a person has dismissed.
import { useSyncExternalStore } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { getTasks, startTask, tagOf, TASKS_KEY, type Task, type TaskStart } from "./api.ts";

const NONE: Task[] = [];

// The list, or undefined until it has been read once. `enabled` false leaves it unread until the screen has something
// to follow.
export function useTaskList(enabled = true): Task[] | undefined {
  return useQuery({ queryKey: TASKS_KEY, queryFn: getTasks, enabled }).data;
}

export function useTasks(enabled = true): Task[] {
  return useTaskList(enabled) ?? NONE;
}

// Starts a task and puts it in the list at once, so its row shows before the first event. An event that already
// brought this task, or a later one, wins: the answer to the start is never newer than the stream.
export async function begin(client: QueryClient, start: TaskStart): Promise<Task> {
  const task = await startTask(start);
  if (client.getQueryData(TASKS_KEY)) {
    client.setQueryData<Task[]>(TASKS_KEY, (list) => (!list || list.some((t) => t.key === task.key && t.id >= task.id) ? list : [task, ...list.filter((t) => t.key !== task.key)]));
  } else {
    void client.invalidateQueries({ queryKey: TASKS_KEY });
  }
  return task;
}

// A failed task stays in the server's list until the app restarts. Dismissing one hides it for this browser tab.
const STORE = "companies.dismissed";

function stored(): ReadonlySet<string> {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(STORE) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((v) => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

let dismissed = typeof sessionStorage === "undefined" ? new Set<string>() : stored();
const listeners = new Set<() => void>();

export function dismiss(task: Task) {
  dismissed = new Set([...dismissed, tagOf(task)]);
  try {
    sessionStorage.setItem(STORE, JSON.stringify([...dismissed].slice(-50)));
  } catch {}
  for (const l of listeners) l();
}

export function useDismissed(): ReadonlySet<string> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => dismissed,
    () => dismissed,
  );
}
