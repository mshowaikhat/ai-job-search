// What a posting's own words say of the level it wants, read by code for a posting no AI has read (db evaluateJobs,
// saveText). It orders the list and never sets a job aside (inboxGroup), and whatever is unsure reads as nothing.
import { programFor, stageOf, type DoorKind } from "./relevance.ts";
import { normalize } from "./text.ts";

// Text as the patterns below read it: normalized, digits in Latin, one kind of dash and apostrophe.
const plain = (text: string) =>
  normalize(text)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[‐-―−]/g, "-")
    .replace(/[’‘`]/g, "'")
    .replace(/[^\S\n]+/g, " ");

const EN_NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const AR_NUMBERS: Record<string, number> = { ثلاث: 3, اربع: 4, خمس: 5, ست: 6, سبع: 7, ثمان: 8, ثماني: 8, تسع: 9, عشر: 10 };
const numberOf = (word: string): number => {
  if (/^\d+$/.test(word)) return Number(word);
  const en = EN_NUMBERS.indexOf(word);
  return en >= 0 ? en : AR_NUMBERS[word.replace(/ه$/, "")]!;
};

const EN = `(?:\\d{1,2}|${EN_NUMBERS.join("|")})`;
const AR = `(?:\\d{1,2}|(?:${Object.keys(AR_NUMBERS).join("|")})ه?)`;
// A number of years, or a range of them, whose low end counts: "3", "3+", "three (3)", "3 to 5", "between 4 and 6".
const YEARS_EN = new RegExp(`(?<![\\p{L}\\d.,$/-])(${EN})(?: ?\\(\\d{1,2}\\+?\\))? ?(\\+|plus)? ?(?:(?:-|to|or|and) ?${EN}(?: ?\\(\\d{1,2}\\))? ?\\+? ?)?(?:or more |-)?(years?|yrs?)(?!\\p{L})`, "gu");
const YEARS_AR = new RegExp(`(?<![\\p{L}\\d.,/-])(?:(${AR}) ?\\+? ?(?:(?:-|الي|او) ?${AR} ?\\+? ?)?(?:سنوات|سنه|سنين|اعوام|عام)|(سنتين|سنتان|عامين|عامان)|(سنه|عام))(?!\\p{L})`, "gu");

// The most years read as a requirement. A larger number is a company's age.
const MOST = 15;
const PREFERRED = /\b(?:prefer\w*|nice to have|a plus|bonus|desir\w+|ideally|advantage\w*|an asset)\b|يفضل|مفضل|افضليه|ميزه/;
// Headings that say whether the lines under them are asked for or only welcome.
const HEADING = /^[^\p{L}\n]*(?:(preferred|desired|desirable|nice to have|bonus|good to have|المفضله|يفضل)|(required|requirements|minimum|basic|essential|must have|mandatory|qualifications|what you|who you|المتطلبات|الشروط|المؤهلات))[^\n.]{0,40}$/gmu;
const WELCOME = /\b(?:fresh|recent|new) (?:\w+ )?grad(?:uate)?s?\b|\bnewly graduated\b|حديثي? التخرج|حديثو التخرج|خريجين جدد|الخريجين الجدد/gu;
const UNWELCOME_BEFORE = /\b(?:not|no|mentor\w*|train|training|coach\w*|supervis\w+|guid\w+|hire|hiring|recruit\w*|onboard\w*|manag\w+|support\w*|lead|leading|than)\b[^.\n]{0,30}$|(?:لا|ليست|غير|تدريب|توجيه|الاشراف)(?!\p{L})[^.\n]{0,20}$/u;
const UNWELCOME_AFTER = /^[^.\n]{0,20}\b(?:not|cannot|need not)\b|^[^.\n]{0,15}(?:لا|غير)(?!\p{L})/u;

const welcomes = (hay: string) =>
  [...hay.matchAll(WELCOME)].some((m) => !UNWELCOME_BEFORE.test(hay.slice(Math.max(0, m.index - 60), m.index)) && !UNWELCOME_AFTER.test(hay.slice(m.index + m[0].length, m.index + m[0].length + 40)));

// The sentence or line around a match, as what comes before the match in it and what comes after.
function around(hay: string, at: number, length: number): { before: string; after: string } {
  const before = hay.slice(Math.max(0, at - 160), at).split(/\n|[.!?؟;؛•●▪] /).at(-1)!;
  const after = hay.slice(at + length, at + length + 160).split(/\n|[.!?؟;؛•●▪](?:\s|$)/)[0]!;
  return { before, after };
}

// Whether the lines above `at` head a list of what is only preferred.
function underPreferred(hay: string, at: number): boolean {
  const last = [...hay.slice(0, at).matchAll(HEADING)].at(-1);
  return last !== undefined && last[1] !== undefined;
}

// Years that are a length, an age or a time and not experience.
const LENGTH_BEFORE = /\bmonths? (?:to|or|-) ?$|\b(?:within|last|past|first|next|every|after|in|previous|recent|for|aged?)(?: the| its| your| a)? ?$|(?:خلال|لمده|مده|منذ|قبل|بعد|كل|عمر|العمر)(?: لا (?:يقل|تقل) عن)? ?$/;
const LENGTH_AFTER = /^ ?(?:of )?(?:fixed|rotation\w*|contract|program\w*|degree|diploma|bachelor\w*|master\w*|old|internship|course|warranty|period|plan|study|studies|university|college|age|ago|renewable|term|bond|commitment|validity)\b/;
// Years counted inside others in the same sentence: "6 years of experience, with at least 2 years in cloud".
const PART = /\b(?:years?|yrs?)\b(?:(?!\bor\b).)*\b(?:including|with|of which)(?: (?:at least|(?:a )?min(?:imum)?(?: of)?))? ?$|(?:سنوات|سنه)(?:(?! او ).)*منها ?$/;
// Who holds the years: the company, not the person asked for.
const COMPANY = /\b(?:we|our|us|company|founded|established|history|heritage|combined|collective)\b|(?:شركتنا|الشركه|تاسست|لدينا|نحن)/;
const UPPER = /\b(?:up to|maximum(?: of)?|max|less than|no more than|not more than|not exceeding|under|below) ?$|(?:لا (?:تزيد|يزيد|تتجاوز|يتجاوز) عن|حد اقصي|بحد اقصي|اقل من|حتي) ?$/;
const AT_LEAST = /\b(?:at least|min(?:imum)?(?: of)?|more than|over)[ :]*$/;
const WORK_AFTER = /^ ?(?:of |in |as |within |working|\w+ing\b|hands-on|professional|relevant|related|similar)/;
const EXPERIENCE = /\bexperienced?\b|\bexp\b|خبر/;
const EXPERIENCE_HEAD = /(?:^|\n)[^\p{L}\n]*(?:(?:years of|work|required|minimum|professional) )?experience(?: level| required| needed| range)?:? *\n+[^\p{L}\d\n]*$/u;

// The fewest years of work experience a posting's text asks for, or null when it does not say, or is unclear. An upper
// limit alone is 0. A year beside three or more, and more than a year beside a welcome to fresh graduates, are unclear.
export function yearsStated(text: string | null): number | null {
  if (!text) return null;
  const hay = plain(text);
  const asked: number[] = [];
  for (const m of [...hay.matchAll(YEARS_EN), ...hay.matchAll(YEARS_AR)]) {
    const english = m[3] !== undefined && /^y/.test(m[3]);
    const years = english ? numberOf(m[1]!) : m[1] ? numberOf(m[1]) : m[2] ? 2 : 1;
    const { before, after } = around(hay, m.index, m[0].length);
    if (years > MOST || LENGTH_BEFORE.test(before) || LENGTH_AFTER.test(after) || COMPANY.test(before)) continue;
    // "a 2-year scheme" is a length; "5-year experience" is not.
    if (english && /-year$/.test(m[0]) && !/^ ?experience/.test(after)) continue;
    if (PART.test(before)) continue;
    // "5 years of experience, preferably in banking" prefers the field, not the years.
    if (PREFERRED.test(before) || PREFERRED.test(after.replace(/\bpreferably\b.*/, "")) || underPreferred(hay, m.index)) continue;
    const firm = english && (m[2] !== undefined || AT_LEAST.test(before));
    if (!EXPERIENCE.test(before) && !EXPERIENCE.test(after) && !(firm && WORK_AFTER.test(after)) && !EXPERIENCE_HEAD.test(hay.slice(Math.max(0, m.index - 60), m.index))) continue;
    asked.push(UPPER.test(before) ? 0 : years);
  }
  if (asked.length === 0) return null;
  const least = Math.min(...asked);
  if (least > 1 ? welcomes(hay) : Math.max(...asked) >= 3) return null;
  return least;
}

// Whether a posting says it is for fresh graduates: its title does, it is a graduate programme, or its text welcomes
// them. A senior title never is.
export function forGraduates(title: string, door: DoorKind | null, text: string | null): boolean {
  if (stageOf(title)?.stage === "senior") return false;
  return programFor(title, door)?.kind === "graduate" || welcomes(plain(title)) || (text !== null && welcomes(plain(text)));
}
