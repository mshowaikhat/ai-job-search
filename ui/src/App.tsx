import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Toaster } from "sonner";
import { Icon } from "./components/icons.tsx";
import { useLang } from "./lib/i18n.tsx";
import { SCREENS, screenForPath } from "./screens.ts";

export function App() {
  const { t, lang, dir, setLang } = useLang();
  const [path, setPath] = useState(location.pathname);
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

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[16rem_minmax(0,1fr)]">
      <nav
        aria-label={t("nav.label")}
        className="glass-bar fixed inset-x-0 bottom-0 z-10 pb-[env(safe-area-inset-bottom)] md:sticky md:top-0 md:bottom-auto md:min-h-dvh md:self-start md:border-e md:border-border md:bg-bg md:p-4 md:pt-8 md:shadow-none md:backdrop-filter-none"
      >
        <ul className="flex md:flex-col md:gap-1">
          {SCREENS.map((s) => (
            <li key={s.id} className="flex-1">
              <a
                href={s.path}
                data-row
                aria-current={s.id === screen.id ? "page" : undefined}
                onClick={(e) => go(e, s.path)}
                className="group relative flex min-h-14 flex-col items-center justify-center gap-1 px-1 py-2 text-label font-medium text-text-muted hover:text-text aria-[current=page]:font-semibold aria-[current=page]:text-accent-text md:min-h-11 md:flex-row md:justify-start md:gap-3 md:rounded-md md:px-3 md:text-base md:hover:bg-surface-hover md:aria-[current=page]:bg-surface-active md:aria-[current=page]:text-text"
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 top-0 mx-auto hidden h-[3px] w-8 rounded-full bg-accent-solid group-aria-[current=page]:block md:inset-y-0 md:end-auto md:my-auto md:h-6 md:w-[3px]"
                />
                <Icon name={s.icon} />
                <span className="text-center text-balance">{t(`${s.id}.title`)}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <main data-screen={screen.id} className="px-4 pt-6 pb-28 md:px-10 md:pt-8 md:pb-10">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold outline-none">
            {title}
          </h1>
          <button
            type="button"
            data-lang-toggle
            data-row
            onClick={() => setLang(other)}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border-strong px-4 text-base transition-transform duration-(--dur-press) ease-out hover:bg-surface-hover active:scale-(--press-scale) motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            <Icon name="language" size={20} />
            <span lang={other}>{t("lang.switch")}</span>
          </button>
        </header>

        <section className="mx-auto mt-20 flex max-w-md flex-col items-center gap-3 text-center">
          <span className="mb-2 grid size-16 place-items-center rounded-full bg-surface-active text-text-muted">
            <Icon name={screen.icon} size={28} />
          </span>
          <h2 className="text-lg font-semibold">{t(`${screen.id}.empty.title`)}</h2>
          <p className="text-text-muted">{t(`${screen.id}.empty.body`)}</p>
        </section>
      </main>

      <Toaster dir={dir} position={dir === "rtl" ? "bottom-left" : "bottom-right"} theme="system" mobileOffset={{ bottom: 96 }} />
    </div>
  );
}
