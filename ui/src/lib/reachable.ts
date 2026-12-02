// Whether the app answers, as the event stream last showed (lib/api.ts): false once the app has been closed.
import { useSyncExternalStore } from "react";
import { isReachable, onReachable } from "./api.ts";

export const useReachable = (): boolean => useSyncExternalStore(onReachable, isReachable, () => true);
