// The Saudi places the app knows, one entry each. An entry has the name setup stores for it (`name`, English, how the
// app writes it), its name on an Arabic page (`ar`), and every other spelling postings use, in English and in Arabic
// (`also`). A place a user stored in either language, or spelled either way, is the same entry as a posting that
// writes it in the other (text.ts matches on all of them), so nobody lists a place twice.
//
// A region holds its cities: choosing the region chooses every city in it. Choosing one city chooses that city only.
// Arabic spellings are written as people write them; text.ts folds hamza, ta marbuta and the article before matching.
export interface PlaceEntry {
  // The name setup stores in the user's places.
  name: string;
  ar: string;
  also: readonly string[];
}

export interface RegionEntry extends PlaceEntry {
  // Keys of CITIES.
  cities: readonly string[];
}

export const CITIES: Record<string, PlaceEntry> = {
  // Riyadh Region
  riyadh: { name: "Riyadh", ar: "الرياض", also: ["ar riyadh"] },
  kharj: { name: "Al Kharj", ar: "الخرج", also: ["kharj"] },
  diriyah: { name: "Diriyah", ar: "الدرعية", also: ["dir'iyah", "ad diriyah"] },
  majmaah: { name: "Al Majmaah", ar: "المجمعة", also: ["majmaah", "majmaa"] },
  dawadmi: { name: "Ad Dawadmi", ar: "الدوادمي", also: ["dawadmi", "dawadami"] },
  zulfi: { name: "Az Zulfi", ar: "الزلفي", also: ["zulfi"] },
  // Makkah Region
  jeddah: { name: "Jeddah", ar: "جدة", also: ["jiddah", "jedda", "jeddah city"] },
  makkah: { name: "Makkah", ar: "مكة المكرمة", also: ["mecca", "makka", "makkah al mukarramah", "مكة"] },
  taif: { name: "Taif", ar: "الطائف", also: ["at taif"] },
  thuwal: { name: "Thuwal", ar: "ثول", also: ["thuwal", "kaust"] },
  kaec: { name: "King Abdullah Economic City", ar: "مدينة الملك عبدالله الاقتصادية", also: ["kaec", "rabigh"] },
  qunfudhah: { name: "Al Qunfudhah", ar: "القنفذة", also: ["qunfudhah", "qunfudah", "qunfidhah"] },
  // Madinah Region
  madinah: { name: "Madinah", ar: "المدينة المنورة", also: ["medina", "madina", "al madinah", "al madinah al munawwarah"] },
  yanbu: { name: "Yanbu", ar: "ينبع", also: ["yanbu al bahr", "yanbu industrial city", "yanbu al sinaiyah"] },
  alula: { name: "AlUla", ar: "العلا", also: ["al ula", "al-ula"] },
  // Eastern Province
  dammam: { name: "Dammam", ar: "الدمام", also: ["ad dammam", "dammam city"] },
  khobar: { name: "Al Khobar", ar: "الخبر", also: ["khobar", "khubar", "al khubar", "alkhobar", "alkhubar"] },
  dhahran: { name: "Dhahran", ar: "الظهران", also: ["zahran", "az zahran"] },
  jubail: { name: "Jubail", ar: "الجبيل", also: ["al jubail", "jubail industrial city", "jubail 2"] },
  qatif: { name: "Qatif", ar: "القطيف", also: ["al qatif", "saihat", "سيهات", "safwa", "صفوى"] },
  ras_tanura: { name: "Ras Tanura", ar: "رأس تنورة", also: ["ras tannurah"] },
  ras_al_khair: { name: "Ras Al Khair", ar: "رأس الخير", also: ["ras al-khair", "ras alkhair"] },
  hofuf: { name: "Al Ahsa", ar: "الأحساء", also: ["hofuf", "hufuf", "al hofuf", "al hasa", "al-ahsa", "al hassa", "ahsa", "mubarraz", "الهفوف", "المبرز"] },
  hafar_al_batin: { name: "Hafar Al Batin", ar: "حفر الباطن", also: ["hafr al batin", "hafar albatin", "hafar al-batin", "hafer al batin"] },
  abqaiq: { name: "Abqaiq", ar: "بقيق", also: ["buqayq"] },
  khafji: { name: "Al Khafji", ar: "الخفجي", also: ["khafji", "khafjee"] },
  nairiyah: { name: "An Nuayriyah", ar: "النعيرية", also: ["nairiyah", "nuayriyah", "nairyah", "al nuairiyah"] },
  // Qassim Region
  buraydah: { name: "Buraydah", ar: "بريدة", also: ["buraidah", "buraida"] },
  unaizah: { name: "Unaizah", ar: "عنيزة", also: ["unayzah", "onaizah", "unaiza"] },
  rass: { name: "Ar Rass", ar: "الرس", also: ["al rass", "ar-rass", "rass"] },
  // Tabuk Region
  tabuk: { name: "Tabuk", ar: "تبوك", also: ["tabouk"] },
  neom: { name: "NEOM", ar: "نيوم", also: ["neom city"] },
  duba: { name: "Duba", ar: "ضباء", also: ["dhuba"] },
  wajh: { name: "Al Wajh", ar: "الوجه", also: ["wajh", "al-wajh"] },
  // Asir Region
  abha: { name: "Abha", ar: "أبها", also: ["abha city"] },
  khamis_mushait: { name: "Khamis Mushait", ar: "خميس مشيط", also: ["khamis mushayt", "khamis mushit"] },
  bisha: { name: "Bisha", ar: "بيشة", also: ["bishah"] },
  // Hail Region
  hail: { name: "Hail", ar: "حائل", also: ["ha'il", "hayil"] },
  // Northern Borders Region
  arar: { name: "Arar", ar: "عرعر", also: ["ar'ar"] },
  rafha: { name: "Rafha", ar: "رفحاء", also: ["rafhaa"] },
  turaif: { name: "Turaif", ar: "طريف", also: ["turayf"] },
  // Jazan Region
  jazan: { name: "Jazan", ar: "جازان", also: ["jizan", "gizan", "gazan", "جيزان"] },
  sabya: { name: "Sabya", ar: "صبيا", also: ["sabia"] },
  abu_arish: { name: "Abu Arish", ar: "أبو عريش", also: ["abu arish", "abu-arish"] },
  // Najran Region
  najran: { name: "Najran", ar: "نجران", also: ["najran city"] },
  sharurah: { name: "Sharurah", ar: "شرورة", also: ["sharorah", "sharourah"] },
  // Al Bahah Region
  bahah: { name: "Al Bahah", ar: "الباحة", also: ["al baha", "albaha", "bahah", "baha"] },
  baljurashi: { name: "Baljurashi", ar: "بلجرشي", also: ["baljurashy"] },
  // Al Jawf Region
  sakaka: { name: "Sakaka", ar: "سكاكا", also: ["sakakah"] },
  dumat_al_jandal: { name: "Dumat Al Jandal", ar: "دومة الجندل", also: ["dumat al-jandal", "dawmat al jandal"] },
  qurayyat: { name: "Al Qurayyat", ar: "القريات", also: ["qurayyat", "qurriyat", "al qurayat"] },
};

export const REGIONS: Record<string, RegionEntry> = {
  eastern_province: {
    name: "Eastern Province", ar: "المنطقة الشرقية",
    also: ["eastern region", "eastern saudi arabia", "الشرقية", "ash sharqiyah", "sharqiyah", "ash sharqiyyah"],
    cities: ["dammam", "khobar", "dhahran", "jubail", "qatif", "ras_tanura", "ras_al_khair", "hofuf", "hafar_al_batin", "abqaiq", "khafji", "nairiyah"],
  },
  riyadh_region: {
    name: "Riyadh Region", ar: "منطقة الرياض", also: ["riyadh province"],
    cities: ["riyadh", "kharj", "diriyah", "majmaah", "dawadmi", "zulfi"],
  },
  makkah_region: {
    name: "Makkah Region", ar: "منطقة مكة المكرمة", also: ["makkah province", "mecca region", "mecca province", "makka region", "منطقة مكة"],
    cities: ["jeddah", "makkah", "taif", "thuwal", "kaec", "qunfudhah"],
  },
  madinah_region: {
    name: "Madinah Region", ar: "منطقة المدينة المنورة", also: ["madinah province", "medina region", "al madinah region", "منطقة المدينة"],
    cities: ["madinah", "yanbu", "alula"],
  },
  qassim_region: {
    name: "Qassim Region", ar: "القصيم", also: ["qassim", "qassim province", "al qassim", "qasim", "al qassim region", "منطقة القصيم"],
    cities: ["buraydah", "unaizah", "rass"],
  },
  asir_region: {
    name: "Asir Region", ar: "منطقة عسير", also: ["asir province", "aseer", "aseer region", "assir", "asir", "عسير"],
    cities: ["abha", "khamis_mushait", "bisha"],
  },
  tabuk_region: {
    name: "Tabuk Region", ar: "منطقة تبوك", also: ["tabuk province"],
    cities: ["tabuk", "neom", "duba", "wajh"],
  },
  hail_region: {
    name: "Hail Region", ar: "منطقة حائل", also: ["hail province", "ha'il region", "hayil region"],
    cities: ["hail"],
  },
  northern_borders_region: {
    name: "Northern Borders Region", ar: "منطقة الحدود الشمالية", also: ["northern borders", "northern borders province", "northern border region", "al hudud ash shamaliyah", "الحدود الشمالية"],
    cities: ["arar", "rafha", "turaif"],
  },
  jazan_region: {
    name: "Jazan Region", ar: "منطقة جازان", also: ["jazan province", "jizan region", "jizan province", "gizan region", "منطقة جيزان"],
    cities: ["jazan", "sabya", "abu_arish"],
  },
  najran_region: {
    name: "Najran Region", ar: "منطقة نجران", also: ["najran province"],
    cities: ["najran", "sharurah"],
  },
  bahah_region: {
    name: "Al Bahah Region", ar: "منطقة الباحة", also: ["al baha region", "albaha region", "bahah region", "baha region", "al bahah province", "al baha province"],
    cities: ["bahah", "baljurashi"],
  },
  jawf_region: {
    name: "Al Jawf Region", ar: "منطقة الجوف", also: ["al jouf region", "al jawf province", "jawf region", "jouf region", "al jouf", "al jawf", "jawf", "الجوف"],
    cities: ["sakaka", "dumat_al_jandal", "qurayyat"],
  },
};

// Gulf places outside Saudi Arabia, and the countries: only ever shown in Arabic, never matched as a place a user
// allows (every city and region above is Saudi, and inSaudiArabia relies on that).
export const SHOWN_ONLY: readonly { names: readonly string[]; ar: string }[] = [
  { names: ["saudi arabia", "kingdom of saudi arabia", "ksa", "saudi"], ar: "السعودية" },
  { names: ["united arab emirates", "uae"], ar: "الإمارات" },
  { names: ["dubai"], ar: "دبي" },
  { names: ["abu dhabi"], ar: "أبوظبي" },
  { names: ["sharjah"], ar: "الشارقة" },
  { names: ["qatar"], ar: "قطر" },
  { names: ["doha"], ar: "الدوحة" },
  { names: ["kuwait"], ar: "الكويت" },
  { names: ["kuwait city"], ar: "مدينة الكويت" },
  { names: ["bahrain"], ar: "البحرين" },
  { names: ["manama"], ar: "المنامة" },
  { names: ["oman"], ar: "عُمان" },
  { names: ["muscat"], ar: "مسقط" },
];
