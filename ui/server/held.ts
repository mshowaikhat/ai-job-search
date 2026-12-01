// The jobs a "Same job?" question holds out of the Inbox while it waits. Each open pair stays with the first of its jobs
// the list shows, and the others leave the list until the answer. The page draws the list by it and the server counts
// the bar's number by it, so the two always count the same jobs. No file access, so the page can import it.
export function heldBack(listed: readonly { id: string }[], pairs: readonly { jobs: readonly { id: string }[] }[]): Set<string> {
  const held = new Set<string>();
  for (const pair of pairs) {
    const ids = new Set(pair.jobs.map((j) => j.id));
    for (const job of listed.filter((j) => ids.has(j.id)).slice(1)) held.add(job.id);
  }
  return held;
}
