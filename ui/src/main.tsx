import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App.tsx";
import {
  COMPANIES_KEY, connectLive, getCompanies, getInbox, getJobOptions, getPreferences, getRecheck, getSettings, getStatus, getSuggestions, getTasks, INBOX_KEY, jobOptionsKey,
  PREFERENCES_KEY, RECHECK_KEY, SETTINGS_KEY, STATUS_KEY, SUGGESTIONS_KEY, TASKS_KEY, type Status,
} from "./lib/api.ts";
import { keepFocus } from "./lib/focus.ts";
import { applyLang, initialLang, LangProvider } from "./lib/i18n.tsx";
import { startTheme } from "./lib/theme.ts";
import { type ScreenId, screenForPath } from "./screens.ts";
import "./styles/app.css";

// How long the first paint waits for the app's first answer and its fonts. The server is on this machine and answers in
// a few dozen ms, but a busy machine has been seen to take over a second, and a paint before the answer moves when it
// lands (the Settings sheet 600 px, the bar's links sideways). A server slower than this gets the loading screens, which
// fill in as it answers.
const FIRST_ANSWER_MS = 3000;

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
// until its face loads (font-display: block), so waiting for the faces shows nothing later than before. Both scripts in
// either language: an English page still shows Arabic job titles, places and words the person typed.
const faces = ['400 1em "IBM Plex Sans Arabic"', '500 1em "IBM Plex Sans Arabic"', "500 1em Geist"];
// The data the screen opened on paints with, where its skeleton is not the height of what replaces it: every answer the
// screen's first paint reads. Companies stacks its list over the suggestions below a 1000 px window, with a follow or a
// search under way (a task) above the list; the Preferences sheet's rows are the settings, and the job it was opened
// from (?job=) heads its second sheet; the Settings sheets hold many rows.
const opening: Partial<Record<ScreenId, () => Promise<unknown>>> = {
  companies: () => Promise.all([
    queries.prefetchQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies }),
    queries.prefetchQuery({ queryKey: SUGGESTIONS_KEY, queryFn: getSuggestions }),
    queries.prefetchQuery({ queryKey: TASKS_KEY, queryFn: getTasks }),
  ]),
  settings: () => queries.prefetchQuery({ queryKey: SETTINGS_KEY, queryFn: getSettings }),
  preferences: () => {
    const job = new URLSearchParams(location.search).get("job");
    return Promise.all([
      queries.prefetchQuery({ queryKey: PREFERENCES_KEY, queryFn: getPreferences }),
      queries.prefetchQuery({ queryKey: SETTINGS_KEY, queryFn: getSettings }),
      job && queries.prefetchQuery({ queryKey: jobOptionsKey(job), queryFn: () => getJobOptions(job) }),
    ]);
  },
};
// The Inbox is asked for once the app has answered, as the bar does: a server that does not answer then holds one
// connection, not two, and the browser has few to spare for the page's own files.
const first = Promise.all([
  queries.prefetchQuery({ queryKey: STATUS_KEY, queryFn: getStatus }).then(() => {
    const status = queries.getQueryData<Status>(STATUS_KEY);
    if (status && status.setup !== "needed") return Promise.all([queries.prefetchQuery({ queryKey: INBOX_KEY, queryFn: getInbox }), queries.prefetchQuery({ queryKey: RECHECK_KEY, queryFn: getRecheck })]);
  }),
  opening[screenForPath(location.pathname).id]?.(),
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
