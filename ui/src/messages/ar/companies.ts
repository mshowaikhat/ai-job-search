import type { companies as en } from "../en/companies.ts";

// A counted message lists its forms split by "|" (Arabic: zero|one|two|few|many|other).
export const companies: Record<keyof typeof en, string> = {};
