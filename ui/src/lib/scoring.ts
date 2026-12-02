// Where scoring stands and the way to start and stop it, for every screen that shows a job's score.
import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getScoreQueue, SCORE_KEY, startScoring, STATUS_KEY, stopScoring, type ScoringRun, type Status } from "./api.ts";
import { useReachable } from "./reachable.ts";

export function useScoring(status: Status | null) {
  const client = useQueryClient();
  const queue = useQuery({ queryKey: SCORE_KEY, queryFn: getScoreQueue }).data;
  // The run as the event stream last said it; the queue's own copy is from the last fetch. An app that has stopped
  // answering has no run going, whatever it last said.
  const reachable = useReachable();
  const run = reachable ? (status?.scoring.run ?? queue?.run) : null;
  // The run as the server answered, shown at once, ahead of its first event.
  const show = useCallback(
    (next: ScoringRun) => {
      client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, scoring: { ...s.scoring, run: next } });
      void client.invalidateQueries({ queryKey: SCORE_KEY });
    },
    [client],
  );
  // Scores `ids`, or without them everything waiting.
  const score = useCallback(async (ids?: string[]) => show(await startScoring(ids)), [show]);
  // Ends the run after the batch in flight is saved.
  const stop = useCallback(async () => show(await stopScoring()), [show]);
  return { queue, run, score, stop };
}
