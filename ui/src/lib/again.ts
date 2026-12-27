// Reading again what a change made stale, without dropping a read under way: the read finishes and shows, and if
// anything changed while it ran, it is read once more. In a burst of changes the page then moves with every read, where
// dropping each read for the next change held the list back until the burst was over, and the last state still lands.
import type { QueryClient, QueryFilters } from "@tanstack/react-query";

export function readsAgain(client: QueryClient): { stale: (filters?: QueryFilters) => void; stop: () => void } {
  const cache = client.getQueryCache();
  // The reads under way that something changed under, by their key's hash.
  const changedUnder = new Set<string>();
  const stale = (filters: QueryFilters = {}) => {
    for (const query of cache.findAll({ ...filters, fetchStatus: "fetching" })) changedUnder.add(query.queryHash);
    void client.invalidateQueries({ ...filters, fetchStatus: "idle" });
  };
  const stop = cache.subscribe((event) => {
    const { query } = event;
    if (event.type === "removed") changedUnder.delete(query.queryHash);
    if (event.type !== "updated" || query.state.fetchStatus !== "idle" || !changedUnder.delete(query.queryHash)) return;
    // A read the page gave up on is not asked again here: the page was left, or a change made on it is on its way.
    if (event.action.type === "success" || event.action.type === "error") stale({ queryKey: query.queryKey, exact: true });
  });
  return { stale, stop };
}
