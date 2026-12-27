// Keyboard focus, kept where the person is working. Two parts, both for someone who uses the keys:
//
// keepFocus, installed once for the app. When the control that holds focus leaves the page (a row removed, a toast
// closed by its own Undo, a menu whose row went), the browser drops focus to the page and the next Tab starts from the
// top. Focus goes instead to the same job's row when it is still the open one (a score moved it to another part of the
// list), else to the row that took the place, on the same control; else to the open row of the panel it
// was in; else to the panel itself, so the next Tab starts inside it. Never to another screen's controls: when the
// whole panel went, the page changed. Only after a key press: a click has no focus to keep, and moving focus then
// could scroll the list under the pointer.
//
// useRovingRows, for a list of rows beside its open item. The list is one Tab stop: Tab reaches the open row (the
// first one when none is open) and that row's actions, and the arrow keys walk the rest (listKeys.ts), taking focus
// along when it is in the list. Without it every row costs a Tab stop for each of its buttons.
import { useEffect, useLayoutEffect, type RefObject } from "react";

const CONTROLS = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])";
const usable = (el: Element | null | undefined): el is HTMLElement => el instanceof HTMLElement && el.isConnected && !el.closest("[inert]");

// Whether the person last used a key, not the pointer.
let byKey = false;

export function keepFocus(): void {
  // What held focus last: the control, which control of its row it was, the rows beside its row, and its ancestors.
  let held: { el: Element; mark: string | null; job: string | null; beside: Element[]; within: Element[] } | null = null;
  addEventListener("keydown", () => (byKey = true), true);
  addEventListener("pointerdown", () => (byKey = false), true);
  addEventListener("focusin", (e) => {
    const el = e.target;
    if (!(el instanceof Element)) return;
    const row = el.closest("li");
    const within: Element[] = [];
    for (let p = el.parentElement; p; p = p.parentElement) within.push(p);
    const mark = el.hasAttribute("data-action") ? `[data-action="${el.getAttribute("data-action")}"]` : el.hasAttribute("data-menu-trigger") ? "[data-menu-trigger]" : null;
    held = { el, mark, job: row?.getAttribute("data-job") ?? null, beside: row ? [row.nextElementSibling, row.previousElementSibling].filter((r) => r !== null) : [], within };
  });
  new MutationObserver(() => {
    if (!held || held.el.isConnected) return;
    const { mark, job, beside, within } = held;
    held = null;
    if (!byKey || (document.activeElement && document.activeElement !== document.body)) return;
    const panel = within.find((p) => p.isConnected && p.matches(".panel"));
    if (!(panel instanceof HTMLElement)) return;
    const moved = job && panel.querySelector(`li[data-selected][data-job="${CSS.escape(job)}"]`);
    const row = moved && usable(moved) ? moved : beside.find(usable);
    // The open row may be in the panel beside this one: a toast sits in the pane, its row in the list.
    const open = [...(panel.parentElement ?? panel).querySelectorAll('[aria-current="true"]')].find(usable);
    const to = (row && ((mark && row.querySelector(mark)) || row.querySelector(CONTROLS))) || open;
    if (usable(to)) return to.focus();
    panel.tabIndex = -1;
    panel.focus();
  }).observe(document.body, { childList: true, subtree: true });
}

export function useRovingRows(list: RefObject<HTMLElement | null>, selected: string | null): void {
  // After every render of the list: rows come and go with it.
  useLayoutEffect(() => {
    const rows = [...(list.current?.querySelectorAll("li.row") ?? [])];
    const home = rows.find((r) => r.hasAttribute("data-selected") && usable(r)) ?? rows.find(usable);
    for (const row of rows) for (const el of row.querySelectorAll<HTMLElement>(CONTROLS)) el.tabIndex = row === home ? 0 : -1;
  });
  useEffect(() => {
    const at = document.activeElement;
    if (!byKey || !selected || !at || !list.current?.contains(at) || !at.closest("li.row") || at.closest("li.row[data-selected]")) return;
    list.current.querySelector<HTMLElement>("li.row[data-selected] .row-btn")?.focus();
  }, [list, selected]);
}
