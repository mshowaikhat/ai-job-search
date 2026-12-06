import { useState } from "react";
import { langOf } from "../inbox/List.tsx";
import { useLang } from "../lib/i18n.tsx";
import { Button } from "../ui/Button.tsx";
import type { FollowChoices, FollowTask } from "./model.ts";

export type Pick = FollowChoices["companies"][number];

// The companies a description found, for the person to tick and follow. Nothing is followed until they press Follow;
// a company already followed shows as such and cannot be ticked. Each one followed is then a follow of its own, by name.
export function Picker({ task, choices, onPick, onDismiss }: { task: FollowTask; choices: FollowChoices; onPick: (task: FollowTask, picks: Pick[]) => void; onDismiss: (task: FollowTask) => void }) {
  const { t, lang, count } = useLang();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const toggle = (name: string) => setTicked((was) => {
    const next = new Set(was);
    if (!next.delete(name)) next.add(name);
    return next;
  });
  const picks = choices.companies.filter((c) => !c.followed && ticked.has(c.name));
  // The person's own words, kept apart from the sentence around them in either direction of text.
  const title = t("companies.choices.title", { query: `\u2068${choices.query}\u2069` });
  return (
    <li className="co-row" data-pending="choices" data-new="">
      <div className="co-main">
        <p className="co-name">{title}</p>
        <p className="co-fact">{t("companies.choices.body")}</p>
      </div>
      <div className="co-more">
        <ul className="co-picks" aria-label={title}>
          {choices.companies.map((c) => (
            <li key={c.name}>
              <label className="co-pick" data-pick={c.name} data-followed={c.followed ? "" : undefined}>
                <input type="checkbox" checked={c.followed || ticked.has(c.name)} disabled={c.followed} onChange={() => toggle(c.name)} />
                <span className="co-pick-text">
                  <span className="co-pick-name">
                    <bdi lang={langOf(c.name, lang)}>{c.name}</bdi>
                    {c.site && <bdi className="co-pick-site" dir="ltr">{c.site}</bdi>}
                    {c.followed && <span className="co-pick-site">{t("companies.choices.following")}</span>}
                  </span>
                  {c.why && <span className="co-cover" dir="auto" lang={langOf(c.why, lang)}>{c.why}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="co-fixes">
          <Button size="sm" variant="primary" icon="plus" disabled={picks.length === 0} onClick={() => onPick(task, picks)} data-action="follow-picks">
            {picks.length === 0 ? t("companies.add.action") : count("companies.choices.follow", picks.length)}
          </Button>
          <button type="button" className="text-btn co-quiet" onClick={() => onDismiss(task)} data-action="dismiss">
            {t("companies.failed.dismiss")}
          </button>
        </div>
      </div>
    </li>
  );
}
