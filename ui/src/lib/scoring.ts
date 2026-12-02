// Where scoring stands and the one way to start it, for every screen that shows a job's score.
import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getScoreQueue, SCORE_KEY, startScoring, STATUS_KEY, type Status } from "./api.ts";
import { useReachable } from "./reachable.ts";

export function useScoring(status: Status | null) {
  const client = useQueryClient();
  const queue = useQuery({ queryKey: SCORE_KEY, queryFn: getScoreQueue }).data;
  // The run as the event stream last said it; the queue's own copy is from the last fetch. An app that has stopped
  // answering has no run going, whatever it last said.
  const reachable = useReachable();
  const run = reachable ? (status?.scoring.run ?? queue?.run) : null;
  // Scores `ids`, or without them everything waiting. The run shows at once, ahead of its first event.
  const score = useCallback(
    async (ids?: string[]) => {
      const started = await startScoring(ids);
      client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, scoring: { ...s.scoring, run: started } });
      void client.invalidateQueries({ queryKey: SCORE_KEY });
    },
    [client],
  );
  return { queue, run, score };
}
