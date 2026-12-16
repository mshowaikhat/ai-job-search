import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App.tsx";
import { COMPANIES_KEY, connectLive, getCompanies, getInbox, getStatus, INBOX_KEY, STATUS_KEY, type Status } from "./lib/api.ts";
import { keepFocus } from "./lib/focus.ts";
import { applyLang, initialLang, LangProvider } from "./lib/i18n.tsx";
import { startTheme } from "./lib/theme.ts";
import { screenForPath } from "./screens.ts";
import "./styles/app.css";

// How long the first paint waits for the app's first answer and its fonts. The server is on this machine and answers in
// a few dozen ms; one slower than this gets the loading screens, which fill in as it answers.
const FIRST_ANSWER_MS = 1000;

const lang = initialLang();
applyLang(lang);
startTheme();
keepFocus();

// The event stream says when data changes, so nothing refetches on a timer or on focus; a page shown again after it was
// hidden refetches once (connectLive), for what it may have missed.
const queries = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: false } } });
connectLive(queries);

// The first paint is the app as it is, not a frame that moves when its data and fonts land: the bar's counts and status
// come from these two answers, and a word set in a fallback face is wider or narrower than in its own. Text is hidden
// until its face loads (font-display: block), so waiting for the faces shows nothing later than before.
const faces = lang === "ar" ? ['400 1em "IBM Plex Sans Arabic"', '500 1em "IBM Plex Sans Arabic"', "500 1em Geist"] : ["500 1em Geist"];
// The Inbox is asked for once the app has answered, as the bar does: a server that does not answer then holds one
// connection, not two, and the browser has few to spare for the page's own files.
const first = Promise.all([
  queries.prefetchQuery({ queryKey: STATUS_KEY, queryFn: getStatus }).then(() => {
    const status = queries.getQueryData<Status>(STATUS_KEY);
    if (status && status.setup !== "needed") return queries.prefetchQuery({ queryKey: INBOX_KEY, queryFn: getInbox });
  }),
  // Below a 1000 px window Companies stacks its two panels, so the list's skeleton would give way to a taller list and
  // push the suggestions down.
  ...(screenForPath(location.pathname).id === "companies" ? [queries.prefetchQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies })] : []),
  ...faces.map((face) => document.fonts.load(face, face.includes("Arabic") ? "ب" : "a").catch(() => [])),
]);

void Promise.race([first, new Promise((done) => setTimeout(done, FIRST_ANSWER_MS))]).then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={queries}>
        <LangProvider initial={lang}>
          <App />
        </LangProvider>
      </QueryClientProvider>
    </StrictMode>,
  ),
);
