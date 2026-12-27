import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getInbox, INBOX_KEY, setJobStatus, startRefresh, type InboxEntry, type Status } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { navigate } from "../lib/nav.ts";
import { placeName } from "../lib/places.ts";
import { langOf } from "../inbox/List.tsx";
import { readsTexts } from "../inbox/model.ts";
import { Button } from "../ui/Button.tsx";
import { FIND_ICON } from "../ui/Icon.tsx";
import { FitMark } from "../ui/FitMark.tsx";
import { Panel } from "../ui/Frame.tsx";
import { State } from "../ui/State.tsx";
import { toast } from "../ui/Toast.tsx";
import { picks } from "./model.ts";

// Nothing tracked: say what the Tracker is for and offer the step that fills it, here. With jobs in the Inbox that
// step is saving one of the best matches; with none it is looking for jobs, or adding a company to look at.
export function Empty({ status }: { status: Status | null }) {
  const { t, lang } = useLang();
  const client = useQueryClient();
  const inbox = useQuery({ queryKey: INBOX_KEY, queryFn: getInbox });
  const best = picks(inbox.data ? [...inbox.data.main, ...inbox.data.unscored] : []);
  const looking = readsTexts(status);
  const noSources = status ? status.followedCompanies === 0 && !status.linkedin : false;
  const failed = () => {
    toast({ title: t("error.action"), icon: "warning-circle" });
    void client.invalidateQueries();
  };

  const save = async (job: InboxEntry) => {
    const put = (to: "saved" | "new") => setJobStatus(job.id, { status: to }).then(() => client.invalidateQueries());
    try {
      await put("saved");
    } catch {
      return failed();
    }
    toast({ title: t("toast.saved"), what: job.title, icon: "bookmark-simple-fill", actions: [{ label: t("common.undo"), onAction: () => void put("new").catch(failed) }] });
  };

  const state = inbox.isPending || best.length > 0 ? "picks" : looking ? "looking" : noSources ? "no-sources" : "no-jobs";
  return (
    <Panel className="inbox-solo tracker-empty" data-empty={state}>
      {state === "picks" ? (
        <State title={t("tracker.empty.title")} body={t("tracker.empty.body")} />
      ) : state === "looking" ? (
        <State title={t("tracker.empty.title")} body={t("tracker.empty.looking")} />
      ) : state === "no-sources" ? (
        <State title={t("tracker.empty.title")} body={t("empty.noSources.body")}>
          <Button variant="primary" icon="plus" onClick={() => navigate("/companies")}>
            {t("empty.noSources.action")}
          </Button>
        </State>
      ) : (
        <State title={t("tracker.empty.title")} body={t("tracker.empty.noJobs")}>
          <Button variant="primary" icon={FIND_ICON} onClick={() => void startRefresh().catch(failed)}>
            {t("find.action")}
          </Button>
        </State>
      )}
      {best.length > 0 && (
        <section className="picks" aria-labelledby="picks-title">
          <h3 id="picks-title">{t("tracker.empty.pick")}</h3>
          <ul>
            {best.map((job) => (
              <li key={job.id} data-pick={job.id}>
                <span className="row-title" dir="auto" lang={langOf(job.title, lang)}>
                  {job.title}
                </span>
                <span className="row-meta">
                  {job.company && (
                    <bdi className="co" lang={langOf(job.company, lang)}>
                      {job.company}
                    </bdi>
                  )}
                  {job.location && <span className="place">{placeName(job.location, lang).split(/[,،]/)[0]!.trim()}</span>}
                </span>
                {job.score && (
                  <span className="match" data-fit={job.score.fit}>
                    {t(`fit.${job.score.fit}`)}
                    <FitMark fit={job.score.fit} />
                  </span>
                )}
                <Button size="sm" icon="bookmark-simple" onClick={() => void save(job)} aria-label={t("common.forItem", { action: t("action.save"), title: job.title })} data-action="save">
                  {t("action.save")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Panel>
  );
}
