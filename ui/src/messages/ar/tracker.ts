import type { tracker as en } from "../en/tracker.ts";

// A counted message lists its forms split by "|" (Arabic: zero|one|two|few|many|other).
export const tracker: Record<keyof typeof en, string> = {};
