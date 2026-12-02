import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { MESSAGES, type MessageKey } from "../messages/index.ts";
import { formatNumber, pluralForm, type Lang, type PluralForm } from "./format.ts";

const STORAGE_KEY = "lang";

const isLang = (v: unknown): v is Lang => v === "en" || v === "ar";

export function initialLang(): Lang {
  const fromUrl = new URLSearchParams(location.search).get("lang");
  if (isLang(fromUrl)) return fromUrl;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isLang(stored)) return stored;
  } catch {}
  return navigator.language.toLowerCase().startsWith("ar") ? "ar" : "en";
}

export function applyLang(lang: Lang) {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
}

export type Vars = Record<string, string | number>;

// The forms a counted message lists, in order, split by "|": English "one|other", Arabic all six.
const FORMS: Record<Lang, readonly PluralForm[]> = { en: ["one", "other"], ar: ["zero", "one", "two", "few", "many", "other"] };

const fill = (text: string, vars: Vars | undefined, lang: Lang) =>
  vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? (typeof vars[name] === "number" ? formatNumber(vars[name], lang) : String(vars[name])) : whole)) : text;

// One message in `lang`, with `{name}` filled from `vars` (numbers in Western digits).
export function message(lang: Lang, key: MessageKey, vars?: Vars): string {
  return fill(MESSAGES[lang][key], vars, lang);
}

// A counted message: its forms are written in one string split by "|", and `n` picks the form the language uses.
export function counted(lang: Lang, key: MessageKey, n: number, vars?: Vars): string {
  const forms = MESSAGES[lang][key].split("|");
  const at = FORMS[lang].indexOf(pluralForm(n, lang));
  return fill(forms[Math.min(at === -1 ? forms.length - 1 : at, forms.length - 1)]!, { n, ...vars }, lang);
}

type LangContext = {
  lang: Lang;
  dir: "ltr" | "rtl";
  t: (key: MessageKey, vars?: Vars) => string;
  count: (key: MessageKey, n: number, vars?: Vars) => string;
  setLang: (lang: Lang) => void;
};
const Ctx = createContext<LangContext | null>(null);

export function LangProvider({ initial, children }: { initial: Lang; children: ReactNode }) {
  const [lang, setState] = useState(initial);
  const setLang = useCallback((next: Lang) => {
    applyLang(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {}
    const url = new URL(location.href);
    if (url.searchParams.has("lang")) {
      url.searchParams.set("lang", next);
      history.replaceState(history.state, "", url);
    }
    setState(next);
  }, []);
  const value = useMemo<LangContext>(
    () => ({
      lang,
      dir: lang === "ar" ? "rtl" : "ltr",
      t: (key, vars) => message(lang, key, vars),
      count: (key, n, vars) => counted(lang, key, n, vars),
      setLang,
    }),
    [lang, setLang],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLang(): LangContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useLang outside LangProvider");
  return ctx;
}
