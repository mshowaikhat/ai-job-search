import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { CompanyNews } from "./companies/Announce.tsx";
import { Companies } from "./companies/Companies.tsx";
import { Inbox } from "./inbox/Inbox.tsx";
import { ApiError, getStatus, STATUS_KEY } from "./lib/api.ts";
import { useLang } from "./lib/i18n.tsx";
import { usePath } from "./lib/nav.ts";
import { screenForPath } from "./screens.ts";
import { Bar } from "./shell/Bar.tsx";
import { LoadFailed, Rebuilding, SetupNeeded } from "./shell/Solo.tsx";
import { Tracker } from "./tracker/Tracker.tsx";
import { Toasts } from "./ui/Toast.tsx";

export function App() {
  const { t } = useLang();
  const screen = screenForPath(usePath());
  const query = useQuery({ queryKey: STATUS_KEY, queryFn: getStatus });
  const status = query.data ?? null;
  const title = t(`nav.${screen.id}`);

  useEffect(() => {
    document.title = `${title} | ${t("app.title")}`;
  }, [title, t]);

  // Nothing works before /setup has run, and nothing can be shown when the app itself does not answer.
  if (status?.setup === "needed") return <SetupNeeded />;
  if (query.isError && !status) return <LoadFailed error={query.error instanceof ApiError ? query.error : null} retry={() => void query.refetch()} />;

  return (
    <div className="app">
      <a href="#screen" className="btn btn-primary btn-sm skip">
        {t("nav.skip")}
      </a>
      <Bar current={screen.id} status={status} />
      <div id="screen" className="contents">
        <h1 className="sr-only">{title}</h1>
        {screen.id === "inbox" ? (
          <Inbox status={status} />
        ) : screen.id === "tracker" ? (
          <Tracker status={status} />
        ) : screen.id === "companies" ? (
          <Companies status={status} />
        ) : (
          <Rebuilding screen={screen} />
        )}
      </div>
      <CompanyNews onCompanies={screen.id === "companies"} />
      <Toasts />
    </div>
  );
}
