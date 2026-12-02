import type { settings as en } from "../en/settings.ts";

// A counted message lists its forms split by "|" (Arabic: zero|one|two|few|many|other).
export const settings: Record<keyof typeof en, string> = {};
