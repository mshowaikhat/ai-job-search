import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Toast, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { toaster } from "./components/actions.ts";
import { Icon } from "./components/icons.tsx";
import { ScreenBody } from "./components/Screens.tsx";
import { getStatus, type Status } from "./lib/api.ts";
import { formatNumber } from "./lib/format.ts";
import { useLang } from "./lib/i18n.tsx";
import { SCREENS, screenForPath } from "./screens.ts";

export function App() {
  const { t, lang, setLang } = useLang();
  const [path, setPath] = useState(location.pathname);
  const [status, setStatus] = useState<Status | null>(null);
  const screen = screenForPath(path);
  const title = t(`${screen.id}.title`);

  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  // Background read: until the server answers, the shell shows no counts rather than a toast.
  useEffect(() => {
    getStatus().then(setStatus, () => setStatus(null));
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

  const other = lang === "ar" ? "en" : "ar";
  const newJobs = status?.newJobs ?? 0;

  return (
    <div className="min-h-dvh md:flex md:items-start md:gap-3 md:p-3">
      <nav
        aria-label={t("nav.label")}
        data-surface="bar"
        data-edge="bottom"
        className="glass fixed inset-x-4 bottom-4 z-10 mb-[env(safe-area-inset-bottom)] rounded-full p-1 md:sticky md:inset-x-auto md:top-3 md:bottom-auto md:mb-0 md:flex md:h-[calc(100dvh-1.5rem)] md:w-63 md:shrink-0 md:flex-col md:rounded-panel md:p-3"
      >
        <ul className="flex gap-0.5 md:flex-1 md:flex-col md:gap-1">
          {SCREENS.map((s) => (
            <li key={s.id} className={`min-w-0 flex-1 md:flex-none ${s.id === "settings" ? "md:mt-auto" : ""}`}>
              <a
                href={s.path}
                data-row
                aria-current={s.id === screen.id ? "page" : undefined}
                onClick={(e) => go(e, s.path)}
                className="group flex min-h-16 flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1.5 text-label font-semibold text-text-muted transition-[color,background-color,box-shadow] duration-(--dur-fast) ease-(--ease-hover) hover:text-text aria-[current=page]:bg-selected aria-[current=page]:text-accent-text aria-[current=page]:shadow-pill md:min-h-13 md:flex-row md:justify-start md:gap-3 md:rounded-item md:px-3.5 md:py-0 md:text-base md:font-medium md:hover:bg-fill md:aria-[current=page]:font-semibold md:aria-[current=page]:text-text md:aria-[current=page]:hover:bg-selected forced-colors:aria-[current=page]:outline-2 forced-colors:aria-[current=page]:outline-[Highlight]"
              >
                <span className="relative flex md:group-aria-[current=page]:text-accent-solid">
                  <Icon name={s.icon} />
                  {s.id === "inbox" && newJobs > 0 && (
                    <span aria-hidden="true" className="absolute -end-1 -top-0.5 size-2.5 rounded-full bg-accent-solid md:hidden" />
                  )}
                </span>
                <span className="text-center text-balance max-[359px]:sr-only md:flex-1 md:text-start">{t(`${s.id}.title`)}</span>
                {s.id === "inbox" && newJobs > 0 && (
                  <>
                    <span aria-hidden="true" className="hidden min-w-7 items-center justify-center rounded-full bg-accent-solid px-2 text-label font-bold text-on-accent tabular-nums md:inline-flex">
                      {formatNumber(newJobs, lang)}
                    </span>
                    <span className="sr-only">{t("inbox.newCount").replace("{n}", formatNumber(newJobs, lang))}</span>
                  </>
                )}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <main data-screen={screen.id} className="flex min-w-0 flex-1 flex-col gap-3 px-4 pt-7 pb-32 md:p-0">
        <div data-surface="bar" data-progressive="top" aria-hidden="true" className="progressive-top pointer-events-none fixed inset-x-0 top-0 z-5 h-20 md:start-69 md:h-28" />
        <header className="relative z-10 flex items-center gap-3 md:sticky md:top-3 md:min-h-18 md:ps-6 md:pe-3">
          <div data-surface="bar" data-edge="top" aria-hidden="true" className="glass absolute inset-0 -z-1 hidden rounded-full md:block" />
          <h1 ref={heading} tabIndex={-1} className="flex-1 text-3xl font-bold outline-none md:text-2xl">
            {title}
          </h1>
          <Button
            data-lang-toggle
            data-row
            onClick={() => setLang(other)}
            className="inline-flex min-h-12 items-center gap-2 rounded-full bg-surface px-5 text-base font-semibold shadow-pill transition-transform duration-(--dur-press) ease-out active:scale-(--press-scale) md:bg-fill md:shadow-none motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            <Icon name="language" size={20} />
            <span lang={other}>{t("lang.switch")}</span>
          </Button>
        </header>

        <ScreenBody id={screen.id} status={status} go={go} />
      </main>
      <div data-surface="bar" data-progressive="bottom" aria-hidden="true" className="progressive-bottom pointer-events-none fixed inset-x-0 bottom-0 z-5 h-36 md:hidden" />

      <ToastRegion toaster={toaster} side="bottom" align="end" shortcut={null} className="toast-region">
        {() => (
          <Toast data-surface="popover" className="toast glass flex min-h-14 items-center rounded-card px-5 py-3 text-base font-medium">
            <ToastTitle />
          </Toast>
        )}
      </ToastRegion>
    </div>
  );
}
