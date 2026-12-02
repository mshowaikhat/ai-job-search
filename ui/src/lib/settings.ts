// The settings as the Settings and Preferences screens read and change them. A change shows the moment a control is
// used and is saved behind it: until its save answers, the change is laid over whatever the server last said, so a
// refetch that lands in between (every save makes the server say "changed") cannot put a control back for a moment.
// A save that fails drops its change, and the page shows what is stored.
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getSettings, saveSettings, SETTINGS_KEY, type SettingsChange, type SettingsSaved, type SettingsView } from "./api.ts";

type Shown = (settings: SettingsView) => SettingsView;

// The changes whose saves have not answered yet, oldest first.
let waiting: readonly Shown[] = [];
const listeners = new Set<() => void>();
const setWaiting = (next: readonly Shown[]) => {
  waiting = next;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

// What the page shows: the stored settings with every waiting change laid over them, in the order they were made.
export const withWaiting = (stored: SettingsView, changes: readonly Shown[]): SettingsView => changes.reduce((s, shown) => shown(s), stored);

export function useSettings() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: SETTINGS_KEY, queryFn: getSettings });
  const changes = useSyncExternalStore(subscribe, () => waiting, () => waiting);
  const settings = useMemo(() => (query.data ? withWaiting(query.data, changes) : null), [query.data, changes]);
  // `shown` is what the page shows at once; `sent` is what the server is asked to save. Rejects when the save failed.
  const change = useCallback(
    async (shown: Shown, sent: SettingsChange): Promise<SettingsSaved> => {
      setWaiting([...waiting, shown]);
      try {
        const saved = await saveSettings(sent);
        const { effect: _, ...stored } = saved;
        client.setQueryData<SettingsView>(SETTINGS_KEY, stored);
        return saved;
      } catch (err) {
        void client.invalidateQueries({ queryKey: SETTINGS_KEY });
        throw err;
      } finally {
        setWaiting(waiting.filter((w) => w !== shown));
      }
    },
    [client],
  );
  return { settings, query, change };
}
