import type { preferences as en } from "../en/preferences.ts";

// A counted message lists its forms split by "|" (Arabic: zero|one|two|few|many|other).
export const preferences: Record<keyof typeof en, string> = {};
