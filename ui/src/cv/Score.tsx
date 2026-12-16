// The ATS score tab: how well hiring software can match this CV to this job, and what is missing from it.
import { useLang } from "../lib/i18n.tsx";
import { Button } from "../ui/Button.tsx";
import { FitMark } from "../ui/FitMark.tsx";
import { Icon } from "../ui/Icon.tsx";
import type { AtsReport, Check } from "../../server/cv/ats.ts";
import { gapsOf } from "../../server/cv/changes.ts";
import type { CvView } from "../../server/cv/model.ts";

const band = (score: number) => (score >= 80 ? "strong" : score >= 60 ? "good" : "weak");

type Gap = { name: string; tip: string; required: boolean };
// What the job asks for and this CV does not say: the profile's own gaps first, then terms it has but the CV left out.
function gaps(record: CvView, report: AtsReport): Gap[] {
  const out: Gap[] = gapsOf(record).map((m) => ({ name: m.skill, tip: m.tip, required: m.importance === "required" }));
  for (const k of report.keywords) {
    if (k.count || out.some((g) => g.name.toLowerCase() === k.keyword.toLowerCase())) continue;
    out.push({ name: k.keyword, tip: "", required: k.importance === "critical" });
  }
  return out.toSorted((a, b) => Number(b.required) - Number(a.required));
}

export function Score({ record, report, busy, onInterview }: { record: CvView; report: AtsReport; busy: boolean; onInterview: () => void }) {
  const { t, count } = useLang();
  const level = band(report.score);
  const missing = gaps(record, report);
  const found = report.keywords.filter((k) => k.count);
  const failed = report.checks.filter((c) => !c.ok);
  const passed = report.checks.length - failed.length;

  const fix = ({ id, what = {} }: Check) => {
    if (id === "headings" || id === "layout") return "";
    if (id === "contact") return t("cv.check.contact", { missing: what.missing!.split(",").map((k) => t(`cv.check.contact.${k as "name" | "email" | "phone"}`)).join(", ") });
    if (id === "keywords") return [what.once && t("cv.check.keywords.once", { terms: what.once }), what.stuffed && t("cv.check.keywords.stuffed", { terms: what.stuffed })].filter(Boolean).join(" ");
    return t(`cv.check.${id}`, what);
  };
  return (
    <div className="pane-inner cv-score">
      <div className="score-top">
        <span className="score-num">{report.score}</span>
        <span className="score-band">
          <FitMark fit={level} size={18} />
          {t(`cv.ats.${level}`)}
        </span>
      </div>
      <p className="cv-lead">{t("cv.ats.lead")}</p>

      <section className="cv-block">
        <h3>{t(missing.length ? "cv.ats.missing" : "cv.ats.missing.none")}</h3>
        {missing.length > 0 && (
          <>
            <ul className="cv-gaps">
              {missing.map((g) => (
                <li key={g.name}>
                  <Icon name="minus" size={15} />
                  <span>
                    <bdi className="cv-gap-name">{g.name}</bdi>
                    <span className="cv-gap-kind">{t(g.required ? "cv.ats.required" : "cv.ats.nice")}</span>
                    {g.tip && <span className="cv-gap-tip" dir="auto">{g.tip}</span>}
                  </span>
                </li>
              ))}
            </ul>
            <div className="cv-ask">
              <Button variant="primary" icon="sparkle" busy={busy || record.interviewing} busyLabel={t("cv.interviewing")} onClick={onInterview} data-action="interview">
                {t("cv.interview")}
              </Button>
              <p>{t("cv.interview.hint")}</p>
            </div>
          </>
        )}
      </section>

      <section className="cv-block">
        <h3>{t("cv.ats.found", { found: String(found.length), all: String(report.keywords.length) })}</h3>
        <ul className="cv-terms">
          {found.map((k) => (
            <li key={k.keyword}>
              <Icon name="check" size={14} />
              <bdi>{k.keyword}</bdi>
            </li>
          ))}
        </ul>
      </section>

      <section className="cv-block">
        <h3>{t("cv.ats.page")}</h3>
        <ul className="cv-gaps">
          {failed.map((c) => (
            <li key={c.id}>
              <Icon name="warning-circle" size={15} />
              <span>{fix(c)}</span>
            </li>
          ))}
          <li>
            <Icon name="check" size={15} />
            <span>{count("cv.ats.passed", passed)}</span>
          </li>
        </ul>
      </section>
    </div>
  );
}
