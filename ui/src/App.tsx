import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { Toast, ToastAction, ToastClose, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { OUTLINE, ROUND } from "./components/actions.ts";
import { toaster } from "./components/actions.ts";
import { Icon } from "./components/icons.tsx";
import { rememberStatus, RefreshControl } from "./components/Refresh.tsx";
import { ScreenBody } from "./components/Screens.tsx";
import { getStatus, STATUS_KEY } from "./lib/api.ts";
import { formatNumber } from "./lib/format.ts";
import { useLang } from "./lib/i18n.tsx";
import { SCREENS, screenForPath, type Screen } from "./screens.ts";

// A section link in the top bar, icon beside label. The current one sits on a tint of the accent, so it reads as
// chosen on a white bar and on a dark one.
const TAB =
  "relative flex min-h-12 min-w-12 items-center justify-center gap-2.5 rounded-full border border-transparent text-body font-medium text-text pressable hover:bg-hover aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-text forced-colors:aria-[current=page]:outline-2 forced-colors:aria-[current=page]:outline-[Highlight]";
// A link shows its label where the bar has room for it, and is a round icon button where it has not: in a
// half-screen window every section but the current one is an icon. Settings gives up its word below 100rem with
// Refresh, so the last and next check keep one line in the bar.
const LABELLED = { always: "px-4.5", lg: "px-3 lg:px-4.5", wide: "px-3 min-[100rem]:px-4.5" };
const LABEL = { always: "", lg: "max-lg:sr-only", wide: "max-[100rem]:sr-only" };
// The tooltip shows only where the word is hidden.
const TIP = { always: "hidden", lg: "lg:hidden", wide: "min-[100rem]:hidden" };

const SETTINGS = SCREENS.at(-1)!;
const TABS = SCREENS.filter((s) => s !== SETTINGS);

export function App() {
  const { t, lang } = useLang();
  const [path, setPath] = useState(location.pathname);
  // Until the server answers, the shell shows no counts, and each screen says it is loading or cannot reach the app.
  const query = useQuery({ queryKey: STATUS_KEY, queryFn: getStatus });
  const status = query.data ?? null;
  const loaded = { status, pending: query.isPending, failed: query.isError, retry: () => query.refetch() };
  const screen = screenForPath(path);
  const title = t(`${screen.id}.title`);

  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    if (status) rememberStatus(status);
  }, [status]);

  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(screen.id);
  useEffect(() => {
    if (shown.current === screen.id) return;
    shown.current = screen.id;
    heading.current?.focus();
  }, [screen.id]);

  const go = (event: MouseEvent<HTMLAnchorElement>, to: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, "", to + location.search);
    setPath(to);
  };

  // The Inbox's count is its "New" group, the jobs the latest check found (taste review: 480 beside a "New" of 40).
  const newJobs = status?.freshJobs ?? 0;

  const link = (s: Screen, label: keyof typeof LABEL) => {
    const current = s.id === screen.id;
    const count = s.id === "inbox" && newJobs > 0;
    const shows = current && label === "lg" ? "always" : label;
    const anchor = (
      <a href={s.path} data-row aria-current={current ? "page" : undefined} onClick={(e) => go(e, s.path)} className={`${TAB} ${LABELLED[shows]}`}>
        <Icon name={s.icon} filled={current} size={24} />
        <span className={LABEL[shows]}>{t(`nav.${s.id}`)}</span>
        {count && (
          <>
            <span aria-hidden="true" data-slot="inbox-count" className="inline-flex h-6 min-w-6.5 items-center justify-center rounded-full bg-accent-solid px-2 text-label font-medium text-on-accent tabular-nums">
              {formatNumber(newJobs, lang)}
            </span>
            <span className="sr-only">{t("inbox.newCount").replace("{n}", formatNumber(newJobs, lang))}</span>
          </>
        )}
      </a>
    );
    if (shows === "always") return anchor;
    // Where a link gives up its word for its icon, the word comes back as a tooltip on hover and focus.
    return (
      <Tooltip>
        <TooltipTrigger render={anchor} />
        <TooltipContent side="bottom" sideOffset={10} className={`tooltip glass z-30 rounded-full px-3 py-1.5 text-meta text-text ${TIP[shows]}`} data-surface="popover">
          {t(`nav.${s.id}`)}
        </TooltipContent>
      </Tooltip>
    );
  };

  return (
    <div className="relative isolate min-h-dvh">
      {/* The first stop for the keyboard: past the bar to the screen itself (its hidden title takes focus). */}
      <a
        href="#screen-title"
        data-action="skip-to-content"
        className="fixed start-6 top-24 z-40 -translate-y-40 rounded-full bg-accent-solid px-4 py-2.5 text-body font-medium text-on-accent focus-visible:translate-y-0"
      >
        {t("nav.skip")}
      </a>
      <nav aria-label={t("nav.label")} data-surface="bar" data-edge="top" className="glass fixed inset-x-6 top-4 z-10 mx-auto max-w-348 rounded-full px-2">
        <ul className="flex min-h-16 items-center gap-1">
          {TABS.map((s) => (
            <li key={s.id} className="shrink-0">
              {link(s, "lg")}
            </li>
          ))}
          <li aria-hidden="true" className="flex-1" />
          <li className="flex min-w-0 items-center">
            <RefreshControl status={status} failed={query.isError} />
          </li>
          <li className="shrink-0">{link(SETTINGS, "wide")}</li>
        </ul>
      </nav>
      <div data-surface="bar" data-progressive="top" aria-hidden="true" className="progressive-top pointer-events-none fixed inset-x-0 top-0 z-5 h-34" />

      {/* Every section keeps one centred column, except the Inbox, whose every state starts at the bar's start edge
          where its list does (taste review: the error block sat 124px inside the list's edge) and whose list and job
          split runs to the window's inline-end edge where the job pane's surface sits, and the Tracker, whose five columns take the bar's own width,
          edge to edge under it, so the board and the bar share both inline margins (about 270px a column at 1440).
          The 96px under the content clears a toast (56px, 16px off the edge) with room to spare, so scrolled to the
          end the last row's band never sits under one (taste review at 720). */}
      <main
        data-screen={screen.id}
        className="mx-auto flex w-full max-w-300 flex-col gap-6 px-6 pt-24 pb-24 data-[screen=inbox]:max-w-none has-[[data-split]]:pe-0 data-[screen=tracker]:lg:max-w-360"
      >
        {/* The selected section in the bar already says where you are, so the title is for screen readers only. It
            stays the place focus lands on arriving at a section. */}
        <header className="flex flex-col px-1">
          <h1 id="screen-title" ref={heading} tabIndex={-1} className="sr-only">
            {title}
          </h1>
        </header>

        <ScreenBody id={screen.id} {...loaded} go={go} />
      </main>

      <ToastRegion toaster={toaster} side="bottom" align="end" aria-label={t("toasts.label")} className="toast-region">
        {(item) => (
          <Toast data-surface="popover" className="toast glass flex min-h-14 items-center gap-2 rounded-group py-2 ps-5 pe-2 text-body font-medium">
            <ToastTitle className="me-auto py-1 pe-2" />
            {/* A row-sized action, like every outlined action in a line (data-row: compact text, row line height). */}
            {item.action && <ToastAction data-row className={OUTLINE} />}
            {item.cancel && (
              <ToastClose action={item.cancel.onCancel} aria-label={String(item.cancel.label)} className={`${ROUND} bg-transparent hover:bg-hover`}>
                <Icon name="close" size={18} />
              </ToastClose>
            )}
          </Toast>
        )}
      </ToastRegion>
    </div>
  );
}
