// Place names in the page's language. Postings write Saudi and Gulf places in Latin script; an Arabic page says them in
// Arabic, from the same table the filters match places with (server/text.ts). Only known places are mapped; anything
// else stays as the posting wrote it.
import { arabicPlace } from "../../server/text.ts";
import type { Lang } from "./format.ts";

// The work mode a job board writes after the place ("Riyadh, Saudi Arabia (on-site)").
const MODES: Record<string, string> = { remote: "عن بُعد", hybrid: "هجين", "on site": "حضوري", onsite: "حضوري" };

// "Al-Khobar", "al khobar" and "AL KHOBAR" are one key.
const key = (part: string) => part.trim().toLowerCase().replace(/[-\s]+/g, " ");

// "Riyadh, Saudi Arabia" reads "الرياض، السعودية" in Arabic. In English, or with no known part, the text is as the
// posting wrote it, except that a city named again as its own region ("Riyadh, Riyadh, Saudi Arabia") is said once.
// Places a board lists together ("Dubai; Jeddah (hybrid)") are each said in Arabic, with Arabic punctuation.
export function placeName(location: string, lang: Lang): string {
  const all = location.split(",");
  const parts = all.filter((p, i) => i === 0 || key(p) !== key(all[i - 1]!));
  const once = parts.length < all.length ? parts.map((p) => p.trim()).join(", ") : location;
  if (lang !== "ar") return once;
  let known = false;
  const said = once.split(/([,;()])/).map((segment) => {
    if (segment === ",") return "،";
    if (segment === ";") return "؛";
    if (segment === "(" || segment === ")" || !segment.trim()) return segment;
    const name = arabicPlace(segment) ?? MODES[key(segment)];
    if (!name) return segment;
    known = true;
    return segment.replace(segment.trim(), name);
  });
  return known ? said.join("").replace(/\s+([،؛])/g, "$1").trim() : once;
}

// The parts of where a job is, joined as the language writes a list of places.
export const joinPlaces = (parts: readonly string[], lang: Lang) => parts.join(lang === "ar" ? "، " : ", ");
