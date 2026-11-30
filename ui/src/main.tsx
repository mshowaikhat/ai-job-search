import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { applyLang, initialLang, LangProvider } from "./lib/i18n.tsx";
import { followSystemTheme } from "./lib/theme.ts";
import "./styles/app.css";

const lang = initialLang();
applyLang(lang);
followSystemTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LangProvider initial={lang}>
      <App />
    </LangProvider>
  </StrictMode>,
);
