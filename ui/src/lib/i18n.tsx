import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { ar } from "../messages/ar.ts";
import { en, type MessageKey, type Messages } from "../messages/en.ts";
import type { Lang } from "./format.ts";

const MESSAGES: Record<Lang, Messages> = { en, ar };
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

type LangContext = { lang: Lang; dir: "ltr" | "rtl"; t: (key: MessageKey) => string; setLang: (lang: Lang) => void };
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
    () => ({ lang, dir: lang === "ar" ? "rtl" : "ltr", t: (key) => MESSAGES[lang][key], setLang }),
    [lang, setLang],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLang(): LangContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useLang outside LangProvider");
  return ctx;
}
