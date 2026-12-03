import { failureWhat } from "../../server/discover/failure.ts";
import { causeOf, lastLine } from "../../server/scoring/cause.ts";
import type { Failure } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { Button } from "../ui/Button.tsx";
import { FIND_ICON } from "../ui/Icon.tsx";
import { Modal } from "../ui/Controls.tsx";
import { portalName, stopWords } from "./findStatus.ts";

const COMPANY = "company:";

// What failed in the last look or in scoring, said one by one: which source, what it said, and what to do next. The bar
// opens it from "Last look failed". `onLook` and `onScore` try again; each failure that has a next step to press offers it.
export function Problems({ failures, open, onOpenChange, onLook, onScore }: {
  failures: readonly Failure[]; open: boolean; onOpenChange: (open: boolean) => void; onLook: () => void; onScore: () => void;
}) {
  const words = useLang();
  const { t } = words;
  const sources = failures.filter((f) => f.kind === "source");
  const scoring = failures.find((f) => f.kind === "scoring");
  const retryScoring = scoring !== undefined && scoring.problem !== "not_installed";
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={t("problems.title")} closeLabel={t("common.close")}>
      <ul className="problems">
        {sources.map((f) => {
          const company = f.source.startsWith(COMPANY);
          // A company's failure the app knows is told in one plain sentence with its next step. The engine's own English is
          // shown only for what no sentence is true of, and as technical detail: it is the app's wording, not the page's.
          const { kind, status } = company ? failureWhat(f.error) : { kind: "other" as const, status: null };
          return (
            <li className="problem" key={f.source} data-source={f.source} data-kind={kind}>
              <h3 className="problem-name" dir="auto">
                {company ? f.source.slice(COMPANY.length) : portalName(f.source)}
              </h3>
              {kind === "other" ? (
                <>
                  <p className="problem-body">{t(company ? "problems.company.what" : "problems.portal.what")}</p>
                  {f.error && (
                    <p className="problem-said" dir="ltr" lang="en">
                      {t("problems.detail", { said: lastLine(f.error) })}
                    </p>
                  )}
                  <p className="problem-body">{t(company ? "problems.company.next" : "problems.portal.next")}</p>
                </>
              ) : (
                <p className="problem-body">{t(`problems.why.${kind}`, { status: status ?? "" })}</p>
              )}
            </li>
          );
        })}
        {scoring && (
          <li className="problem" data-source="scoring">
            <h3 className="problem-name">{t("problems.scoring")}</h3>
            <p className="problem-body">{stopWords(scoring.problem, scoring.error, words).text}</p>
            {scoring.problem === "failed" && scoring.error && (
              <p className="problem-said" dir="ltr" lang="en">
                {t("cause.said", { said: lastLine(scoring.error) })}
              </p>
            )}
            {scoring.problem === "failed" && causeOf(scoring.error) === "signed_out" && <p className="problem-body">{t("problems.signedOut")}</p>}
          </li>
        )}
      </ul>
      <div className="dialog-foot">
        {sources.length > 0 && (
          <Button icon={FIND_ICON} onClick={onLook} data-action="look-again">
            {t("problems.lookAgain")}
          </Button>
        )}
        {retryScoring && (
          <Button variant={sources.length > 0 ? "outline" : "primary"} icon="sparkle" onClick={onScore} data-action="score-again">
            {t("score.tryAgain")}
          </Button>
        )}
      </div>
    </Modal>
  );
}
