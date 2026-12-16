import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CompanyNews } from "./companies/Announce.tsx";
import { Companies } from "./companies/Companies.tsx";
import { Workspace } from "./cv/Workspace.tsx";
import { Inbox } from "./inbox/Inbox.tsx";
import { ApiError, getPreferences, getSettings, getStatus, PREFERENCES_KEY, SETTINGS_KEY, STATUS_KEY } from "./lib/api.ts";
import { useLang } from "./lib/i18n.tsx";
import { useParam, usePath } from "./lib/nav.ts";
import { Preferences } from "./prefs/Preferences.tsx";
import { screenForPath } from "./screens.ts";
import { Settings } from "./settings/Settings.tsx";
import { Bar } from "./shell/Bar.tsx";
import { LoadFailed, SetupNeeded } from "./shell/Solo.tsx";
import { useUpdateToast } from "./shell/useUpdateToast.ts";
import { Tracker } from "./tracker/Tracker.tsx";
import { Toasts } from "./ui/Toast.tsx";

export function App() {
  const { t } = useLang();
  const screen = screenForPath(usePath());
  const cv = useParam("cv");
  const query = useQuery({ queryKey: STATUS_KEY, queryFn: getStatus });
  const status = query.data ?? null;
  const title = t(`nav.${screen.id}`);

  useEffect(() => {
    document.title = `${title} | ${t("app.title")}`;
  }, [title, t]);

  // Preferences and Settings open with their data already here. It is fetched once the app has answered, so it never
  // holds a connection the screen's own first load (or its fonts) is waiting for.
  const client = useQueryClient();
  const answered = status !== null;
  useEffect(() => {
    if (!answered) return;
    void client.prefetchQuery({ queryKey: SETTINGS_KEY, queryFn: getSettings });
    void client.prefetchQuery({ queryKey: PREFERENCES_KEY, queryFn: getPreferences });
  }, [client, answered]);

  // A newer version, said once in a toast.
  useUpdateToast(answered);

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
        {cv && (screen.id === "inbox" || screen.id === "tracker") ? (
          <Workspace key={cv} id={cv} scene={screen.id} />
        ) : screen.id === "inbox" ? (
          <Inbox status={status} />
        ) : screen.id === "tracker" ? (
          <Tracker status={status} />
        ) : screen.id === "companies" ? (
          <Companies status={status} />
        ) : screen.id === "preferences" ? (
          <Preferences status={status} />
        ) : (
          <Settings status={status} />
        )}
      </div>
      <CompanyNews onCompanies={screen.id === "companies"} />
      <Toasts />
    </div>
  );
}
