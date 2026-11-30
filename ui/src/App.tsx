import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Toast, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { toaster } from "./components/actions.ts";
import { GlassIconLink } from "./components/glass.tsx";
import { Icon } from "./components/icons.tsx";
import { RefreshButton, RefreshStatus } from "./components/Refresh.tsx";
import { AddCompany, hasNoSources, ScreenBody } from "./components/Screens.tsx";
import { getStatus, STATUS_KEY } from "./lib/api.ts";
import { formatNumber } from "./lib/format.ts";
import { useLang } from "./lib/i18n.tsx";
import { useMedia } from "./lib/media.ts";
import { SCREENS, screenForPath, type Screen } from "./screens.ts";

// A section link. On a phone it is a tab, icon over a short label; from md up it sits in the top bar, icon beside label.
const TAB =
  "relative flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-full px-1 text-label font-semibold text-text pressable border border-transparent hover:bg-hover aria-[current=page]:bg-lens aria-[current=page]:text-accent-text aria-[current=page]:shadow-lens md:min-h-12 md:min-w-12 md:flex-row md:gap-2.5 md:text-body md:font-medium md:aria-[current=page]:font-semibold forced-colors:aria-[current=page]:outline-2 forced-colors:aria-[current=page]:outline-[Highlight]";
// From md up a link shows its label where the bar has room for it, and is a round icon button where it has not.
const LABELLED = { always: "md:px-4.5", lg: "md:px-3 lg:px-4.5", "2xl": "md:px-3 2xl:px-4.5" };
const LABEL = { always: "", lg: "md:max-lg:sr-only", "2xl": "md:max-2xl:sr-only" };

const TABS = SCREENS.filter((s) => s.phone === "tab");
const SETTINGS = SCREENS.find((s) => s.phone === "top")!;

export function App() {
  const { t, lang } = useLang();
  const [path, setPath] = useState(location.pathname);
  // Until the server answers, the shell shows no counts, and each screen says it is loading or cannot reach the app.
  const query = useQuery({ queryKey: STATUS_KEY, queryFn: getStatus });
  const status = query.data ?? null;
  const loaded = { status, pending: query.isPending, failed: query.isError, retry: () => query.refetch() };
  const screen = screenForPath(path);
  const title = t(`${screen.id}.title`);
  const barOnTop = useMedia("(min-width: 48rem)");

  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    document.title = title;
  }, [title]);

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

  const newJobs = status?.newJobs ?? 0;
  const onInbox = screen.id === "inbox";
  // With nothing to check, Inbox offers following companies, not a check or its schedule.
  const checks = onInbox && !hasNoSources(status);

  const link = (s: Screen, label: keyof typeof LABEL) => {
    const current = s.id === screen.id;
    const count = s.id === "inbox" && newJobs > 0;
    const shows = current && label === "lg" ? "always" : label;
    return (
      <a href={s.path} data-row aria-current={current ? "page" : undefined} onClick={(e) => go(e, s.path)} className={`${TAB} ${LABELLED[shows]}`}>
        <span className="relative flex">
          <Icon name={s.icon} filled={current} size={24} />
          {count && <span aria-hidden="true" className="absolute -end-1 -top-0.5 size-2.5 rounded-full bg-accent-text md:hidden" />}
        </span>
        <span className={`max-[22.5em]:sr-only ${LABEL[shows]}`}>{t(`nav.${s.id}`)}</span>
        {count && (
          <>
            <span aria-hidden="true" className="hidden h-6 min-w-6.5 items-center justify-center rounded-full bg-accent-solid px-2 text-label font-semibold text-on-accent tabular-nums md:inline-flex">
              {formatNumber(newJobs, lang)}
            </span>
            <span className="sr-only">{t("inbox.newCount").replace("{n}", formatNumber(newJobs, lang))}</span>
          </>
        )}
      </a>
    );
  };

  return (
    <div className="min-h-dvh">
      <nav
        aria-label={t("nav.label")}
        data-surface="bar"
        data-edge={barOnTop ? "top" : "bottom"}
        className="glass fixed inset-x-4 bottom-5 z-10 mb-[env(safe-area-inset-bottom)] rounded-full p-1 md:inset-x-6 md:top-4 md:bottom-auto md:mx-auto md:mb-0 md:max-w-348 md:px-2 md:py-0"
      >
        <ul className="flex gap-0.5 md:min-h-16 md:items-center md:gap-1">
          {TABS.map((s) => (
            <li key={s.id} className="min-w-0 flex-1 md:flex-none">
              {link(s, "lg")}
            </li>
          ))}
          <li aria-hidden="true" className="flex-1 max-md:hidden" />
          {/* Space, not a rule, sets the screen's own controls apart from Settings. */}
          {checks && (
            <li className="flex min-w-0 items-center gap-1 max-md:hidden md:me-3">
              <RefreshStatus status={status} className="hidden max-h-[1lh] min-w-0 justify-end overflow-hidden px-3 xl:flex" />
              <RefreshButton look="bar" />
            </li>
          )}
          {screen.id === "companies" && barOnTop && (
            <li className="max-md:hidden md:me-3">
              <AddCompany look="bar" />
            </li>
          )}
          <li className="max-md:hidden">{link(SETTINGS, "2xl")}</li>
        </ul>
      </nav>
      <div data-surface="bar" data-progressive="top" aria-hidden="true" className="progressive-top pointer-events-none fixed inset-x-0 top-0 z-5 h-[calc(3rem+env(safe-area-inset-top))] md:h-32" />

      <main data-screen={screen.id} className="mx-auto flex max-w-360 flex-col gap-8 px-5 pt-7 pb-36 md:px-6 md:pt-26 md:pb-16">
        <header className="flex flex-col gap-0.5 px-1">
          <div className="flex items-center justify-between gap-3">
            <h1 ref={heading} tabIndex={-1} className="min-w-0 text-title font-bold outline-none">
              {title}
            </h1>
            <div className="flex gap-2 md:hidden">
              {checks && <RefreshButton look="glass" />}
              {screen.id === "companies" && !barOnTop && <AddCompany look="glass" />}
              <GlassIconLink href={SETTINGS.path} label={t(`nav.${SETTINGS.id}`)} current={SETTINGS.id === screen.id} onClick={(e) => go(e, SETTINGS.path)}>
                <Icon name={SETTINGS.icon} filled={SETTINGS.id === screen.id} />
              </GlassIconLink>
            </div>
          </div>
          {checks && <RefreshStatus status={status} className="flex xl:hidden" />}
        </header>

        <ScreenBody id={screen.id} {...loaded} go={go} />
      </main>
      <div data-surface="bar" data-progressive="bottom" aria-hidden="true" className="progressive-bottom pointer-events-none fixed inset-x-0 bottom-0 z-5 h-34 md:hidden" />

      <ToastRegion toaster={toaster} side="bottom" align="end" shortcut={null} className="toast-region">
        {() => (
          <Toast data-surface="popover" className="toast glass flex min-h-14 items-center rounded-group px-5 py-3 text-body font-medium">
            <ToastTitle />
          </Toast>
        )}
      </ToastRegion>
    </div>
  );
}
