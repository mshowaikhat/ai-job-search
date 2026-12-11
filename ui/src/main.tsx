import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App.tsx";
import { connectLive } from "./lib/api.ts";
import { keepFocus } from "./lib/focus.ts";
import { applyLang, initialLang, LangProvider } from "./lib/i18n.tsx";
import { startTheme } from "./lib/theme.ts";
import "./styles/app.css";

const lang = initialLang();
applyLang(lang);
startTheme();
keepFocus();

// The event stream says when data changes, so nothing refetches on a timer or on focus; a page shown again after it was
// hidden refetches once (connectLive), for what it may have missed.
const queries = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: false } } });
connectLive(queries);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <LangProvider initial={lang}>
        <App />
      </LangProvider>
    </QueryClientProvider>
  </StrictMode>,
);
