import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Toast, ToastAction, ToastClose, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { OUTLINE, ROUND } from "./components/actions.ts";
import { toaster } from "./components/actions.ts";
import { GlassIconLink } from "./components/glass.tsx";
import { Icon } from "./components/icons.tsx";
import { hasNoSources, isRunning, rememberStatus, RefreshButton, RefreshStatus } from "./components/Refresh.tsx";
import { AddCompany } from "./components/Companies.tsx";
import { NoiseArt } from "./components/NoiseArt.tsx";
import { ScreenBody } from "./components/Screens.tsx";
import { getStatus, STATUS_KEY } from "./lib/api.ts";
import { formatNumber } from "./lib/format.ts";
import { useLang } from "./lib/i18n.tsx";
import { useMedia } from "./lib/media.ts";
import { SCREENS, screenForPath, type Screen, type ScreenId } from "./screens.ts";

// A section link. On a phone it is a tab, icon over a short label; from md up it sits in the top bar, icon beside
// label. The current one sits on a tint of the accent, so it reads as chosen on a white bar and on a dark one.
const TAB =
  "relative flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-full px-1 text-meta font-semibold text-text pressable border border-transparent hover:bg-hover aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-text md:min-h-12 md:min-w-12 md:flex-row md:gap-2.5 md:text-body md:font-medium md:aria-[current=page]:font-semibold forced-colors:aria-[current=page]:outline-2 forced-colors:aria-[current=page]:outline-[Highlight]";
// From md up a link shows its label where the bar has room for it, and is a round icon button where it has not.
// Settings gives up its word below 100rem with Refresh, so the last and next check keep one line in the bar.
const LABELLED = { always: "md:px-4.5", lg: "md:px-3 lg:px-4.5", wide: "md:px-3 min-[100rem]:px-4.5" };
const LABEL = { always: "", lg: "md:max-lg:sr-only", wide: "md:max-[100rem]:sr-only" };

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
  // Where a phone's Settings goes back to: the last section shown before it.
  const from = useRef<Screen>(screen.id === "settings" ? SCREENS[0]! : screen);
  if (screen.id !== "settings") from.current = screen;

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

  const newJobs = status?.newJobs ?? 0;
  // Refreshing is the whole app's, so its status and button sit in the bar on every section, while loading and after
  // a failure too. Only with nothing to check does the bar leave them out.
  const checks = !hasNoSources(status);
  const running = isRunning(status);
  const onSettings = screen.id === "settings";
  // Companies offers Add in the bar once something is followed; with nothing followed its empty state offers it.
  const adds = screen.id === "companies" && (status?.followedCompanies ?? 0) > 0;

  const link = (s: Screen, label: keyof typeof LABEL) => {
    const current = s.id === screen.id;
    const count = s.id === "inbox" && newJobs > 0;
    const shows = current && label === "lg" ? "always" : label;
    return (
      <a href={s.path} data-row aria-current={current ? "page" : undefined} onClick={(e) => go(e, s.path)} className={`${TAB} ${LABELLED[shows]}`}>
        <span className="relative flex">
          <Icon name={s.icon} filled={current} size={24} />
          {/* Past the glyph's top inline-end corner on both axes, so it never touches the outline. */}
          {count && <span aria-hidden="true" data-slot="tab-badge" className="absolute -end-2.5 -top-1.5 size-2.5 rounded-full bg-accent-text md:hidden" />}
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
    <div className="relative isolate min-h-dvh">
      {screen.id === "companies" && <NoiseArt />}
      <nav
        aria-label={t("nav.label")}
        data-surface="bar"
        data-edge={barOnTop ? "top" : "bottom"}
        className="glass max-md:glass-tabbar fixed inset-x-4 bottom-5 z-10 mb-[env(safe-area-inset-bottom)] rounded-full p-1 md:inset-x-6 md:top-4 md:bottom-auto md:mx-auto md:mb-0 md:max-w-348 md:px-2 md:py-0"
      >
        <ul className="flex gap-0.5 md:min-h-16 md:items-center md:gap-1">
          {TABS.map((s) => (
            <li key={s.id} className="min-w-0 flex-1 md:flex-none">
              {link(s, "lg")}
            </li>
          ))}
          <li aria-hidden="true" className="flex-1 max-md:hidden" />
          <li className="flex min-w-0 items-center gap-1 max-md:hidden">
            <RefreshStatus status={status} failed={query.isError} className="hidden min-w-0 justify-end px-3 xl:flex" />
            {checks && <RefreshButton look="bar" running={running} />}
          </li>
          {adds && barOnTop && (
            <li className="max-md:hidden">
              <AddCompany look="bar" />
            </li>
          )}
          <li className="max-md:hidden">{link(SETTINGS, "wide")}</li>
        </ul>
      </nav>
      <div data-surface="bar" data-progressive="top" aria-hidden="true" className="progressive-top pointer-events-none fixed inset-x-0 top-0 z-5 h-[calc(3rem+env(safe-area-inset-top))] md:h-28" />

      <main data-screen={screen.id} className={`mx-auto flex w-full flex-col gap-8 px-5 pt-7 pb-36 md:px-6 md:pt-28 md:pb-16 max-w-300`}>
        <header className="flex flex-col gap-1 px-1">
          <div className="flex min-h-12 items-center justify-between gap-3">
            {/* On a phone, Settings opens over the tabs, so its header leads with the way back instead of a Settings button. */}
            {onSettings && (
              <span className="flex md:hidden">
                <GlassIconLink href={from.current.path} label={t("nav.back").replace("{screen}", t(`nav.${from.current.id}`))} onClick={(e) => go(e, from.current.path)}>
                  <Icon name="back" />
                </GlassIconLink>
              </span>
            )}
            <h1 ref={heading} tabIndex={-1} className="min-w-0 flex-1 text-title font-bold outline-none">
              {title}
            </h1>
            <div className="flex gap-2.5 md:hidden">
              {checks && screen.id === "inbox" && <RefreshButton look="glass" running={running} />}
              {adds && !barOnTop && <AddCompany look="glass" />}
              {!onSettings && (
                <GlassIconLink href={SETTINGS.path} label={t(`nav.${SETTINGS.id}`)} onClick={(e) => go(e, SETTINGS.path)}>
                  <Icon name={SETTINGS.icon} />
                </GlassIconLink>
              )}
            </div>
          </div>
          {!onSettings && <RefreshStatus status={status} failed={query.isError} className="flex xl:hidden" />}
        </header>

        <ScreenBody id={screen.id} {...loaded} go={go} />
      </main>
      <div data-surface="bar" data-progressive="bottom" aria-hidden="true" className="progressive-bottom pointer-events-none fixed inset-x-0 bottom-0 z-5 h-20 md:hidden" />

      <ToastRegion toaster={toaster} side="bottom" align="end" className="toast-region">
        {(item) => (
          <Toast data-surface="popover" className="toast glass flex min-h-14 items-center gap-2 rounded-group py-2 ps-5 pe-2 text-body font-medium">
            <ToastTitle className="me-auto py-1 pe-2" />
            {item.action && <ToastAction className={OUTLINE} />}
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
