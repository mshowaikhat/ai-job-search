import type { StateOf, TransferLists } from "@ui-sdk/core";
import { createParts, usePart, usePrimitive, type PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";
import { board, type BoardOptions } from "./board.ts";

const parts = createParts(board, { column: "div", card: "div" });

type RootProps = BoardOptions &
  Omit<PartProps<"div", StateOf<typeof board, "root">>, "children" | "defaultValue"> & {
    // Renders the columns from the lists as they show now: the draft while a card moves.
    children: (lists: TransferLists, moving: string | null) => ReactNode;
  };

export function BoardRoot({ lists, onListsChange, order, cardLabel, columnLabel, message, onPress, children, ...props }: RootProps) {
  const handle = usePrimitive(board, { lists, onListsChange, order, cardLabel, columnLabel, message, onPress });
  return usePart(handle, "root", {}, { ...props, children: (state: StateOf<typeof board, "root">) => children(state.lists, state.moving) }, "div");
}

export const BoardColumn = parts.Column;
export const BoardCard = parts.Card;
