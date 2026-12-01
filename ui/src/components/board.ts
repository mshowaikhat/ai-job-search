// The one board primitive (DESIGN §4): columns of cards moved by pointer and by keyboard on ui-sdk's createTransfer,
// with screen-reader announcements. It knows nothing about jobs; Tracker.tsx styles it through data-slot and the
// state attributes below, and decides what a move means.
//
// Keys on a card: Space or Enter picks it up; then Up and Down move it in its column, Left and Right move it to the
// column visually beside it (mirrored in Arabic by createTransfer), Space or Enter drops it, Escape puts it back.
// Before it is picked up, the arrows move focus between cards the same way. A click (a press with no drag), the menu
// key or Shift+F10 opens the card's own menu, the single-pointer way to move it.
import {
  createChange,
  createRovingFocus,
  createTransfer,
  definePrimitive,
  type ChangeDetails,
  type TransferDraft,
  type TransferLists,
  type TransferMessage,
  type TransferReason,
} from "@ui-sdk/core";

export type BoardChange = ChangeDetails<TransferReason> & { key?: string; from?: string; to?: string; index?: number };

export type BoardOptions = {
  lists?: TransferLists;
  onListsChange?: (value: TransferLists, details: BoardChange) => void;
  order?: () => string[];
  cardLabel?: (key: string) => string | undefined;
  columnLabel?: (list: string) => string | undefined;
  message?: (message: TransferMessage) => string;
  onPress?: (key: string, el: HTMLElement) => void;
};

type BoardState = {
  lists: TransferLists;
  moving: TransferDraft | null;
  focused: string | null;
};

const columnOf = (lists: TransferLists, key: string) => Object.keys(lists).find((list) => lists[list]!.includes(key));

export const board = definePrimitive({
  name: "board",
  options: {
    lists: "value",
    onListsChange: "callback",
    order: "callback",
    cardLabel: "callback",
    columnLabel: "callback",
    message: "callback",
    onPress: "callback",
  },
  controlled: ["lists"],
  state: (options: BoardOptions): BoardState => ({ lists: options.lists ?? {}, moving: null, focused: null }),
  sync: (options) => (options.lists === undefined ? {} : { lists: options.lists }),
  api: (context) => {
    const change = createChange(context);
    const opts = () => context.options();
    const order = () => opts().order?.() ?? Object.keys(context.store.get().lists);
    const transfer = createTransfer(context, {
      key: "lists",
      draft: "moving",
      set: (value, details) => change("lists", value, details),
      order,
      label: (key) => opts().cardLabel?.(key),
      listLabel: (list) => opts().columnLabel?.(list),
      message: (m) => opts().message?.(m) ?? "",
    });
    // Arrow keys move focus the way a picked-up card would move: along its column, or to the nearest card in the
    // next column that has one, in visual order.
    const roving = createRovingFocus(context, {
      slot: "card",
      key: "focused",
      move: (event, { from, items, rtl }) => {
        const lists = transfer.lists(context.store.get());
        const list = columnOf(lists, from.key);
        if (!list) return undefined;
        const inList = lists[list]!;
        const i = inList.indexOf(from.key);
        const present = new Set(items.map((item) => item.key));
        switch (event.key) {
          case "ArrowDown":
            return inList[i + 1];
          case "ArrowUp":
            return inList[i - 1];
          case "Home":
            return inList[0];
          case "End":
            return inList.at(-1);
          case "ArrowLeft":
          case "ArrowRight": {
            const forward = (event.key === "ArrowRight") !== rtl;
            const names = order();
            for (let c = names.indexOf(list) + (forward ? 1 : -1); c >= 0 && c < names.length; c += forward ? 1 : -1) {
              const cards = (lists[names[c]!] ?? []).filter((k) => present.has(k));
              if (cards.length) return cards[Math.min(i, cards.length - 1)];
            }
            return undefined;
          }
        }
        return undefined;
      },
    });
    const idle = () => !context.store.get().moving;
    return { transfer, roving, idle, press: (key: string, el: HTMLElement) => opts().onPress?.(key, el) };
  },
  slots: (slot) => ({
    root: slot({
      state: (state, { api }) => ({ lists: api.transfer.lists(state), moving: state.moving?.key ?? null }),
    }),
    column: slot<{ value: string }>({
      props: { value: "string" },
      role: "listbox",
      keys: { none: "The cards inside the column handle the keys." },
      attrs: (state, part) => ({
        "aria-orientation": "vertical",
        // The column a picked-up card would land in, when that is not where it started.
        "data-over": state.moving && columnOf(state.moving.lists, state.moving.key) === part.key && state.moving.from !== part.key ? "" : undefined,
      }),
      bind: (el, { api, key }) => api.transfer.bindList(el, key),
    }),
    card: slot<{ value: string }>({
      props: { value: "string" },
      role: "option",
      focus: "roving",
      keys: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " ", "Escape", "ContextMenu", "F10"],
      attrs: (state, part) => ({
        tabindex: part.api.roving.tabIndex(state, part),
        "aria-selected": String(part.api.transfer.moving(state, part.key)),
        "aria-haspopup": "menu",
        "data-moving": part.api.transfer.moving(state, part.key) ? "" : undefined,
        "data-dragging": part.api.transfer.dragging(state, part.key) ? "" : undefined,
      }),
      press: ({ key, api, el }) => {
        if (api.idle() && el) api.press(key, el);
      },
      on: {
        keydown: (event, { el, api, key }) => {
          // The menu key, or Shift+F10, opens the card's menu, as a click does: the platform's own keys, never advertised.
          if (api.idle() && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
            event.preventDefault();
            api.press(key, el!);
            return;
          }
          if (api.transfer.keydown(event, key)) return;
          api.roving.keydown(event, el!);
        },
        // A finger scrolls the page; on touch the card's menu moves it instead.
        pointerdown: (event, { api, key }) => {
          if (event.pointerType !== "touch") api.transfer.pointerdown(event, key);
        },
      },
      bind: (el, part) => {
        const cleanups = [part.api.roving.bind(el, part), part.api.transfer.bindItem(el, part.key)];
        return () => cleanups.forEach((cleanup) => cleanup());
      },
    }),
  }),
  agent: { actions: [] },
});
