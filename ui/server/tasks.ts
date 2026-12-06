// Work that takes longer than a request should wait: a network sweep or an AI call. Each runs in the background as a
// task the page starts, follows over the event stream (or by polling), and reads the result of. A task is keyed by
// what it works on, so a second press while one runs joins it instead of starting another.
export type Finished<R> = { at: string; ok: true; result: R } | { at: string; ok: false; error: string; code: string | null };

// `subject` is what the task works on in the user's own words (the company name or link they typed), for a page that
// shows the task before it has a result. `stage` is the step a running task is on, when its work names its steps.
export type TaskOf<K extends string, R> = { id: number; kind: K; key: string; subject?: string; stage?: string; startedAt: string; finished: Finished<R> | null };

// `results` maps each kind to its result type.
export type AnyTask<Results> = { [K in keyof Results & string]: TaskOf<K, Results[K]> }[keyof Results & string];

export interface Tasks<Results> {
  // Starts `work` as a task of `kind` under `key`, or returns the task running under that key. `done` settles when it
  // finishes, never rejecting: a failure is the task's `finished`, and `thrown` is what the work threw. `work` may call
  // `stage` to say which step it is on; each call reaches the page.
  start<K extends keyof Results & string>(kind: K, key: string, work: (stage: (name: string) => void) => Promise<Results[K]>, subject?: string): {
    task: TaskOf<K, Results[K]>;
    done: Promise<{ task: TaskOf<K, Results[K]>; thrown: unknown }>;
  };
  // The latest task under each key, running ones first, then the newest.
  list(): AnyTask<Results>[];
  get(id: number): AnyTask<Results> | null;
}

// `fail` turns a thrown error into the task's error and code (the API's own error codes).
export function taskRunner<Results>(
  publish: (task: AnyTask<Results>) => void,
  fail: (err: unknown) => { error: string; code: string | null },
): Tasks<Results> {
  type Any = AnyTask<Results>;
  let ids = 0;
  const latest = new Map<string, Any>();
  const running = new Map<string, Promise<{ task: Any; thrown: unknown }>>();
  const set = (task: Any) => {
    latest.set(task.key, task);
    publish(task);
  };
  return {
    start(kind, key, work, subject) {
      type T = TaskOf<typeof kind, Results[typeof kind]>;
      const going = running.get(key);
      if (going) return { task: latest.get(key) as unknown as T, done: going as unknown as Promise<{ task: T; thrown: unknown }> };
      let task = { id: ++ids, kind, key, ...(subject ? { subject } : {}), startedAt: new Date().toISOString(), finished: null } as T;
      set(task as unknown as Any);
      const stage = (name: string) => {
        if (task.finished !== null) return;
        task = { ...task, stage: name };
        set(task as unknown as Any);
      };
      const done = (async (): Promise<{ task: T; thrown: unknown }> => {
        let finished: Finished<Results[typeof kind]>;
        let thrown: unknown;
        try {
          const result = await work(stage);
          finished = { at: new Date().toISOString(), ok: true, result };
        } catch (err) {
          thrown = err;
          finished = { at: new Date().toISOString(), ok: false, ...fail(err) };
        }
        task = { ...task, finished } as T;
        running.delete(key);
        set(task as unknown as Any);
        return { task, thrown };
      })();
      running.set(key, done as unknown as Promise<{ task: Any; thrown: unknown }>);
      return { task, done };
    },
    list: () => [...latest.values()].sort((a, b) => Number(a.finished !== null) - Number(b.finished !== null) || b.id - a.id),
    get: (id) => [...latest.values()].find((t) => t.id === id) ?? null,
  };
}
