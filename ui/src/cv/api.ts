// A job's CV, as the screen reads and changes it, and why something about it failed in words.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, call, post, type TaskStart } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { begin, useTaskList } from "../lib/tasks.ts";
import { toast } from "../ui/Toast.tsx";
import type { Op } from "../../server/cv/changes.ts";
import type { CvView } from "../../server/cv/model.ts";
import type { CvPage, CvStart } from "../../server/cv/routes.ts";
import { causeOf, lastLine } from "../../server/scoring/cause.ts";

const cvKey = (id: string) => ["cv", id] as const;
const at = (id: string, rest = "") => `/cv/job/${encodeURIComponent(id)}${rest}`;

export async function makePdf(html: string, fontSize: number): Promise<Blob> {
  const res = await fetch("/api/cv/pdf", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ html, fontSize }) }).catch((err: unknown) => {
    throw new ApiError("offline", String(err));
  });
  if (res.ok) return res.blob();
  const said = (await res.json().catch(() => null)) as { code?: ApiError["code"]; error?: string } | null;
  throw new ApiError(said?.code ?? "bad_request", said?.error ?? res.statusText);
}

export type Problem = { code: string | null; error: string };
export const problemOf = (err: unknown): Problem => (err instanceof ApiError ? { code: err.code, error: err.message } : { code: null, error: err instanceof Error ? err.message : String(err) });

// One sentence, and the AI program's own last line when that is all there is to go by.
export function problemWords({ code, error }: Problem, t: ReturnType<typeof useLang>["t"]): { text: string; said?: string } {
  switch (code) {
    case "offline":
      return { text: t("error.offline.body") };
    case "ai_limit":
    case "ai_timeout":
    case "ai_not_installed":
    case "ai_parse":
    case "cv_changed":
    case "cv_file":
    case "cv_empty":
    case "cv_profile":
    case "no_browser":
      return { text: t(`cv.error.${code}`) };
    case "ai_failed":
      return { text: t("cv.error.ai_failed", { cause: t(`cause.${causeOf(error)}`) }), said: lastLine(error) };
    default:
      return { text: t("error.action"), said: lastLine(error) };
  }
}

type Ask<K extends CvStart["kind"]> = Omit<Extract<CvStart, { kind: K }>, "kind" | "id" | "lang">;
type Run = { busy: boolean; problem: Problem | null };

// Everything the screen does with one job's CV. The work runs on the server, so it goes on when the screen is left.
export function useCv(id: string) {
  const { t, lang } = useLang();
  const client = useQueryClient();
  const page = useQuery({ queryKey: cvKey(id), queryFn: () => call<CvPage>(at(id)) });
  const tasks = useTaskList();
  const [refused, setRefused] = useState<{ kind: CvStart["kind"]; problem: Problem } | null>(null);

  const patch = useCallback((change: (record: CvView) => CvView) => client.setQueryData<CvPage>(cvKey(id), (p) => (p?.record ? { ...p, record: change(p.record) } : p)), [client, id]);
  const set = useCallback((record: CvView) => client.setQueryData<CvPage>(cvKey(id), (p) => p && { ...p, record }), [client, id]);
  const run = (kind: CvStart["kind"]): Run => {
    const task = tasks?.find((x) => x.key === `${kind}:${id}`);
    const failed = task?.finished && !task.finished.ok ? { code: task.finished.code, error: task.finished.error } : null;
    return { busy: task !== undefined && !task.finished, problem: refused?.kind === kind ? refused.problem : failed };
  };
  // What a task made is read when it ends, whichever page started it.
  const ended = (tasks ?? []).filter((x) => x.finished && x.key.endsWith(`:${id}`)).map((x) => x.id).join();
  useEffect(() => {
    if (ended) void client.invalidateQueries({ queryKey: cvKey(id) });
  }, [client, id, ended]);

  const start = useCallback(
    async (kind: CvStart["kind"], asked: object) => {
      setRefused(null);
      try {
        await begin(client, { kind, id, lang, ...asked } as TaskStart);
      } catch (err) {
        setRefused({ kind, problem: problemOf(err) });
      }
    },
    [client, id, lang],
  );
  const change = useCallback(
    async (path: string, body: unknown = {}) => {
      try {
        set(await post<CvView>(at(id, path), body));
      } catch (err) {
        const { text } = problemWords(problemOf(err), t);
        toast({ title: text, icon: "warning-circle" });
        await client.invalidateQueries({ queryKey: cvKey(id) });
        // What was typed on the page gives way to what is saved.
        patch((r) => ({ ...r, result: { ...r.result } }));
      }
    },
    [client, id, patch, set, t],
  );

  const act = useMemo(
    () => ({
      tailor: (asked: Partial<Ask<"cvTailor">> = {}) => start("cvTailor", { tighter: false, onePage: true, research: false, ...asked }),
      say: (text: string) => {
        // The person's words show at once; the server's copy replaces them.
        if (text) patch((r) => ({ ...r, messages: [...r.messages, { id: "sent", role: "user", text }] }));
        return start("cvChat", { text, interview: false });
      },
      interview: () => {
        patch((r) => ({ ...r, interviewing: true }));
        return start("cvChat", { text: "", interview: true });
      },
      edit: (edit: Op) => change("/edit", { edit }),
      onePage: (onePage: boolean) => change("/edit", { onePage }),
      fact: (message: string, fact: number, save: boolean) => change("/fact", { message, fact, save }),
      undo: () => change("/undo"),
      stop: () => change("/stop"),
    }),
    [change, patch, start],
  );
  return { page, ready: tasks !== undefined, tailoring: run("cvTailor"), chatting: run("cvChat"), act };
}
export type CvActions = ReturnType<typeof useCv>["act"];
