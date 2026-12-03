// The words a score says about the candidate. The profile holds no gender and the scorer must never guess one, so a
// reason that talks about the candidate in the third person ("match his work", "He may no longer count as a student")
// is put right here, in code, whatever the AI wrote: a pronoun that can be turned into "you" without changing the
// verb is rewritten, and one that cannot is refused, which sends the job back for another try. Pure.
//
// English is checked for "he, she, him, his, her, hers, himself, herself" and "the candidate". "They" and "their" are
// not touched: they carry no gender, and "their products" is as often the employer's. Arabic is checked for the nouns
// that name the candidate in the masculine or feminine ("المرشح", "المتقدمة"); Arabic third-person pronouns are not
// checked, because "هو" is as often the role as the person.

type Lang = "en" | "ar";

const PLAIN: [RegExp, string][] = [
  [/\bhimself\b|\bherself\b/gi, "yourself"],
  [/\bhis\b/gi, "your"],
  [/\bhers\b/gi, "yours"],
  [/\bhim\b/gi, "you"],
];
// A subject pronoun followed by a word that keeps its form after "you": "he may" is "you may", "he was" is "you were".
const SUBJECT = /\b(he|she)\s+(is|was|has|had|does|did|will|would|can|could|may|might|must|should|shall|do|have|cannot|can't|doesn't|isn't|hasn't|won't|wasn't)\b/gi;
const AFTER: Record<string, string> = { is: "are", was: "were", has: "have", does: "do", "isn't": "aren't", "hasn't": "haven't", "doesn't": "don't", "wasn't": "weren't" };
// "her work" is possessive; "tell her about it" is not, and is left for LEFT to refuse.
const POSSESSIVE = /\b(her)(\s+(?!(?:about|to|for|with|in|on|at|as|and|or|but|that|than|so|if|from|by|of|too|the|a|an|when|is|are|was|were)\b)[a-z])/gi;
const LEFT = /\b(he|she|her|he's|she's)\b|\bthe candidate\b/i;
const ARABIC_CANDIDATE = /(?<![\p{L}])(?:المرشح|المرشحة|المتقدم|المتقدمة)(?![\p{L}])/u;

const keepCase = (from: string, to: string) => (from[0] === from[0]!.toUpperCase() ? to[0]!.toUpperCase() + to.slice(1) : to);

// The text with each third-person pronoun for the candidate turned into "you", or an Error naming what is left.
export function neutral(text: string, lang: Lang): string {
  if (lang === "ar") {
    const bad = text.match(ARABIC_CANDIDATE)?.[0];
    if (bad) throw new Error(`refers to the candidate as "${bad}"; say "you" (the possessive ـك) or leave the person out`);
    return text;
  }
  let out = text.replace(SUBJECT, (_, who: string, verb: string) => `${keepCase(who, "you")} ${AFTER[verb.toLowerCase()] ?? verb}`);
  out = out.replace(POSSESSIVE, (_, her: string, next: string) => `${keepCase(her, "your")}${next}`);
  for (const [re, to] of PLAIN) out = out.replace(re, (m) => keepCase(m, to));
  const left = out.match(LEFT)?.[0];
  if (left) throw new Error(`speaks of the candidate in the third person ("${left}"); write to "you" and "your"`);
  return out;
}
