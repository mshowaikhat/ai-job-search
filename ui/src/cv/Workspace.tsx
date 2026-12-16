// One job's CV, opened from the Inbox or the Tracker in place of the list: the CV or its ATS score, and the chat beside it.
import { useEffect, useRef, useState } from "react";
import type { SceneName } from "../art/scenes.ts";
import { ApiError } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { closeCv } from "../lib/nav.ts";
import { langOf } from "../inbox/List.tsx";
import { Button, IconButton } from "../ui/Button.tsx";
import { Segmented } from "../ui/Controls.tsx";
import { Frame, OpenSpace, Panel } from "../ui/Frame.tsx";
import { Icon } from "../ui/Icon.tsx";
import { ActionMenu } from "../ui/Menu.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Skeleton, State } from "../ui/State.tsx";
import { toast, ToastSlot } from "../ui/Toast.tsx";
import { makePdf, problemOf, problemWords, useCv } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { Page, type Drawn } from "./Page.tsx";
import { Score } from "./Score.tsx";

type Tab = "cv" | "score";

export function Workspace({ id, scene }: { id: string; scene: SceneName }) {
  const { t, lang, count } = useLang();
  const { page, ready, tailoring, chatting, act } = useCv(id);
  const [tab, setTab] = useState<Tab>("cv");
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const data = page.data;
  const record = data?.record ?? null;
  const { tailor } = act;

  // Opening a job's CV for the first time writes it: that is what the person pressed the button for. A failed try
  // waits for them to ask again.
  const started = useRef(false);
  const first = data !== undefined && ready && !record && data.profile && data.posting && !tailoring.busy && !tailoring.problem;
  useEffect(() => {
    if (!first || started.current) return;
    started.current = true;
    void tailor();
  }, [first, tailor]);

  const [making, setMaking] = useState(false);
  const pdf = async () => {
    if (!drawn || !record) return;
    setMaking(true);
    try {
      const url = URL.createObjectURL(await makePdf(drawn.html, drawn.size));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${record.cv.contact.name.trim().replace(/[^\p{L}\p{N}]+/gu, "_") || "My"}_Resume.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      toast({ title: t("cv.pdf.failed"), what: problemWords(problemOf(err), t).text, icon: "warning-circle" });
    } finally {
      setMaking(false);
    }
  };
  const copy = () =>
    navigator.clipboard.writeText(drawn?.text ?? "").then(
      () => toast({ title: t("cv.copied"), icon: "check" }),
      () => toast({ title: t("error.action"), icon: "warning-circle" }),
    );

  const body = () => {
    if (page.isError && !data) {
      const gone = page.error instanceof ApiError && page.error.code === "not_found";
      return (
        <State tone="error" title={t(gone ? "cv.gone.title" : "error.generic.title")} body={gone ? t("cv.gone.body") : problemWords(problemOf(page.error), t).text}>
          <Button onClick={() => (gone ? closeCv() : void page.refetch())}>{t(gone ? "cv.back" : "common.retry")}</Button>
        </State>
      );
    }
    if (!data || !ready) return null;
    if (tailoring.busy) {
      return (
        <div className="cv-turning" role="status">
          <State icon="circle-notch" title={t("cv.writing.title")} body={t("cv.writing.body")} />
        </div>
      );
    }
    if (!data.profile) return <State title={t("cv.noProfile.title")} body={t("cv.noProfile.body")} />;
    const { problem } = tailoring;
    if (problem && problem.code !== "cv_posting") {
      const { text, said } = problemWords(problem, t);
      return (
        <State tone="error" title={t("cv.failed.title")} body={said ? `${text} ${said}` : text}>
          <Button variant="primary" onClick={() => void tailor({ research: !data.posting })}>
            {t("common.retry")}
          </Button>
        </State>
      );
    }
    if (!data.posting) {
      return (
        <State title={t("cv.noPosting.title")} body={t("cv.noPosting.body")}>
          <Button variant="primary" icon="globe" onClick={() => void tailor({ research: true })} data-action="research">
            {t("cv.noPosting.action")}
          </Button>
        </State>
      );
    }
    return null;
  };

  const over = record !== null && drawn !== null && record.onePage && drawn.pages > 1.001;
  const length = drawn && (over ? t("cv.over", { n: (Math.ceil(drawn.pages * 10) / 10).toFixed(1) }) : record?.onePage ? t("cv.onePage") : count("cv.pages", Math.max(1, Math.ceil(drawn.pages - 0.02))));
  const again = { onePage: record?.onePage ?? true };
  // Written again and failed: the CV there is stays, and the reason shows above it.
  const failed = record && tailoring.problem && !tailoring.busy ? problemWords(tailoring.problem, t) : null;
  const state = record ? null : body();
  return (
    <Frame scene={scene} className="cv-work">
      <Panel className="pane" aria-label={data?.title}>
        <header className="cv-head">
          <IconButton icon="arrow-left" label={t("cv.back")} onClick={closeCv} data-action="back" />
          <div className="cv-job">
            {data ? (
              <>
                <h2 dir="auto" lang={langOf(data.title, lang)}>
                  {data.title}
                </h2>
                <p>
                  <bdi>{data.company}</bdi>
                </p>
              </>
            ) : (
              <Skeleton width={220} height={18} />
            )}
          </div>
          {record && (
            <Segmented<Tab>
              label={t("cv.view")}
              value={tab}
              onChange={setTab}
              options={[
                { value: "cv", label: t("cv.tab.cv") },
                { value: "score", label: drawn ? t("cv.tab.score.n", { n: String(drawn.report.score) }) : t("cv.tab.score") },
              ]}
            />
          )}
        </header>
        {record ? (
          <Scroll className="cv-body" data-tab={tab}>
            {failed && (
              <p className="cv-alert" role="alert">
                {failed.text}
              </p>
            )}
            <Page record={record} shown={tab === "cv"} busy={tailoring.busy} onDrawn={setDrawn} onEdit={act.edit} />
            {tab === "score" && drawn && <Score record={record} report={drawn.report} busy={chatting.busy || tailoring.busy} onInterview={() => void act.interview()} />}
          </Scroll>
        ) : state ? (
          <div className="pane-state">{state}</div>
        ) : (
          <div className="pane-skeleton" aria-hidden="true">
            <Skeleton width="40%" height={28} />
            <Skeleton width="78%" />
            <Skeleton width="62%" />
          </div>
        )}
        <ToastSlot />
        {record && (
          <footer className="actions">
            <Button variant="primary" icon="download-simple" busy={making} busyLabel={t("cv.pdf.making")} onClick={() => void pdf()} data-action="pdf">
              {t("cv.pdf")}
            </Button>
            <Button icon="arrow-u-up-left" disabled={!record.canUndo || tailoring.busy} onClick={() => void act.undo()} data-action="undo">
              {t("common.undo")}
            </Button>
            <span className="spacer" />
            <span className="cv-length" data-over={over ? "" : undefined} role="status">
              {tailoring.busy ? (
                <>
                  <Icon name="circle-notch" size={14} className="spin" />
                  {t("cv.writing")}
                </>
              ) : (
                length
              )}
            </span>
            {over && !tailoring.busy && (
              <Button size="sm" onClick={() => void tailor({ ...again, tighter: true })} data-action="shorten">
                {t("cv.shorten")}
              </Button>
            )}
            <ActionMenu
              label={t("common.more")}
              actions={
                tailoring.busy
                  ? [{ id: "copy", label: t("cv.copy"), icon: "copy-simple", onSelect: () => void copy() }]
                  : [
                      { id: "copy", label: t("cv.copy"), icon: "copy-simple", onSelect: () => void copy() },
                      "separator",
                      { id: "length", label: t(record.onePage ? "cv.anyLength" : "cv.fitOne"), icon: "file-text", onSelect: () => void act.onePage(!record.onePage) },
                      { id: "again", label: t("cv.again"), icon: "arrows-clockwise", onSelect: () => void tailor(again) },
                    ]
              }
            />
          </footer>
        )}
      </Panel>
      <Panel className="cv-chat" aria-label={t("cv.chat.title")}>
        <Chat record={record} busy={chatting.busy} off={tailoring.busy} problem={chatting.problem} act={act} />
      </Panel>
      <OpenSpace />
    </Frame>
  );
}
