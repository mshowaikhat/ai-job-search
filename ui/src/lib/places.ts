// Place names in the page's language. Postings write Saudi cities in Latin script; an Arabic page says them in
// Arabic. Only known places are mapped; anything else stays as the posting wrote it.
import type { Lang } from "./format.ts";

const ARABIC: Record<string, string> = {
  riyadh: "الرياض",
  jeddah: "جدة",
  jiddah: "جدة",
  mecca: "مكة المكرمة",
  makkah: "مكة المكرمة",
  medina: "المدينة المنورة",
  madinah: "المدينة المنورة",
  "al madinah": "المدينة المنورة",
  dammam: "الدمام",
  khobar: "الخبر",
  "al khobar": "الخبر",
  dhahran: "الظهران",
  jubail: "الجبيل",
  "al jubail": "الجبيل",
  yanbu: "ينبع",
  tabuk: "تبوك",
  abha: "أبها",
  taif: "الطائف",
  "al taif": "الطائف",
  buraidah: "بريدة",
  buraydah: "بريدة",
  hail: "حائل",
  "ha'il": "حائل",
  jazan: "جازان",
  jizan: "جازان",
  najran: "نجران",
  hofuf: "الهفوف",
  "al hofuf": "الهفوف",
  "al ahsa": "الأحساء",
  "al hasa": "الأحساء",
  qatif: "القطيف",
  "al qatif": "القطيف",
  "al kharj": "الخرج",
  "khamis mushait": "خميس مشيط",
  qassim: "القصيم",
  "al qassim": "القصيم",
  neom: "نيوم",
  "king abdullah economic city": "مدينة الملك عبدالله الاقتصادية",
  "eastern province": "المنطقة الشرقية",
  "saudi arabia": "السعودية",
  "kingdom of saudi arabia": "السعودية",
  ksa: "السعودية",
};

// "Al-Khobar", "al khobar" and "AL KHOBAR" are one key.
const key = (part: string) => part.trim().toLowerCase().replace(/[-\s]+/g, " ");

// "Riyadh, Saudi Arabia" reads "الرياض، السعودية" in Arabic. In English, or with no known part, the text is unchanged.
export function placeName(location: string, lang: Lang): string {
  if (lang !== "ar") return location;
  const parts = location.split(",");
  const named = parts.map((p) => ARABIC[key(p)]);
  if (named.every((n) => n === undefined)) return location;
  return parts.map((p, i) => named[i] ?? p.trim()).join("، ");
}

// The parts of where a job is, joined as the language writes a list of places.
export const joinPlaces = (parts: readonly string[], lang: Lang) => parts.join(lang === "ar" ? "، " : ", ");
