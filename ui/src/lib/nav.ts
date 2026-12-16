// Where the page is: the path, kept in step with the browser's history. Screens move with `navigate` or a <Link>,
// so the page never reloads.
import { useSyncExternalStore, type MouseEvent } from "react";

const listeners = new Set<() => void>();
const changed = () => {
  for (const l of listeners) l();
};

if (typeof window !== "undefined") window.addEventListener("popstate", changed);

// The look and the language chosen in the address (?theme=, ?mode=, ?lang=) travel with every move.
const KEPT = ["lang", "theme", "mode"];

export function hrefFor(to: string): string {
  const [path = "/", query = ""] = to.split("?");
  const next = new URLSearchParams(query);
  const now = new URLSearchParams(location.search);
  for (const key of KEPT) if (now.has(key) && !next.has(key)) next.set(key, now.get(key)!);
  const q = next.toString();
  return q ? `${path}?${q}` : path;
}

export function navigate(to: string) {
  history.pushState(null, "", hrefFor(to));
  changed();
}

export function usePath(): string {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => location.pathname,
    () => "/",
  );
}

// One value of the address's query (`?job=...`), kept in step with moves the same way the path is.
export function useParam(name: string): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => new URLSearchParams(location.search).get(name),
    () => null,
  );
}

// Sets one value of the address's query where the page is, or takes it out when empty, with no new step in the
// history: what a field the address mirrors calls as it is typed in.
export function setParam(name: string, value: string) {
  const url = new URL(location.href);
  if (value) url.searchParams.set(name, value);
  else url.searchParams.delete(name);
  history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
  changed();
}

// Sets one value of the address's query as a new step in the history, so the browser's Back takes it out again. The
// step remembers what it set (history.state), so the page can tell a step of its own from one it was loaded at.
export function pushParam(name: string, value: string) {
  const url = new URL(location.href);
  url.searchParams.set(name, value);
  history.pushState({ [name]: value }, "", `${url.pathname}${url.search}${url.hash}`);
  changed();
}

// A job's CV opens over the list it was opened from: ?cv=<job>. The entry it leaves behind names the job (?job=), so
// the list comes back with that job open, by the CV's own Back or the browser's.
function jobStep(name: "cv" | "job", id: string): URL {
  const url = new URL(location.href);
  for (const key of ["cv", "job"]) url.searchParams.delete(key);
  url.searchParams.set(name, id);
  return url;
}

export function openCv(id: string) {
  history.replaceState(history.state, "", jobStep("job", id));
  history.pushState(null, "", jobStep("cv", id));
  changed();
}

export function closeCv() {
  history.pushState(null, "", jobStep("job", new URLSearchParams(location.search).get("cv") ?? ""));
  changed();
}

// For an <a href>: a plain left click moves inside the app; anything else (a new tab, a middle click) is the browser's.
export function onLinkClick(to: string) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
}
