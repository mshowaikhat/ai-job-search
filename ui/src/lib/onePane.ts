import { useEffect, useRef, useSyncExternalStore } from "react";
import { pushParam, setParam, useParam } from "./nav.ts";

// Below this width a list and its open job do not fit side by side (seen: the job squeezed to a sliver at 711px), so
// the Inbox and the Tracker show one at a time. Kept in step with inbox.css.
const NARROW = "(width < 1000px)";

const subscribe = (onChange: () => void) => {
  const query = matchMedia(NARROW);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

export type OnePaneView = "list" | "job";

// In a narrow window the open job is a view of its own, and a step in the browser's history (?view=job): Back, a
// mouse's back button and Alt+Left return to the list, and so does `back`. A page loaded at that step starts at the list,
// since which job was open is not kept. Focus follows the view: to the way back when a job opens, to its row on return.
// In a wide window `view` is null and both show.
export function useOnePane() {
  const narrow = useSyncExternalStore(subscribe, () => matchMedia(NARROW).matches, () => false);
  const reading = useParam("view") === "job";
  const view: OnePaneView | null = narrow ? (reading ? "job" : "list") : null;

  useEffect(() => {
    if (new URLSearchParams(location.search).get("view") === "job") setParam("view", "");
  }, []);

  const was = useRef(view);
  useEffect(() => {
    const before = was.current;
    was.current = view;
    if (before === "list" && view === "job") document.querySelector<HTMLElement>(".pane-back")?.focus();
    if (before === "job" && view === "list") document.querySelector<HTMLElement>(".row[data-selected] .row-btn")?.focus();
  }, [view]);

  return {
    view,
    open: () => {
      if (narrow && !reading) pushParam("view", "job");
    },
    back: () => {
      if ((history.state as { view?: string } | null)?.view === "job") history.back();
      else setParam("view", "");
    },
  };
}
