// The Inbox's three groups in full, read as the page reads them: the first read, then Set aside page by page.
import type { AsidePage, InboxEntry, InboxGroups, InboxView } from "../server/db/index.ts";

export async function readGroups(get: (path: string) => Promise<unknown>): Promise<InboxGroups> {
  const view = (await get("/inbox/groups")) as InboxView;
  const setAside: InboxEntry[] = [];
  while (setAside.length < view.setAside.count) {
    const page = (await get(`/inbox/aside?offset=${setAside.length}&limit=200`)) as AsidePage;
    if (page.jobs.length === 0) throw new Error(`Set aside counts ${view.setAside.count} jobs but pages only ${setAside.length}`);
    setAside.push(...page.jobs);
  }
  return { main: view.main, unscored: view.unscored, lower: view.lower, setAside };
}
