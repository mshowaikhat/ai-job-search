import { useId, useState } from "react";
import { langOf } from "../inbox/List.tsx";
import { useLang } from "../lib/i18n.tsx";
import { Button } from "../ui/Button.tsx";
import type { FollowChoices, FollowTask } from "./model.ts";

export type Pick = FollowChoices["companies"][number];

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

// The companies the pages found for a description name, for the person to tick and follow. Nothing is ticked and nothing
// is followed until they press Follow; each one followed is then a follow of its own, by name. Each company is two lines:
// its name with the page that names it, and why it fits as that page shows.
export function Picker({ task, choices, onPick, onDismiss }: { task: FollowTask; choices: FollowChoices; onPick: (task: FollowTask, picks: Pick[]) => void; onDismiss: (task: FollowTask) => void }) {
  const { t, lang, count } = useLang();
  const id = useId();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const toggle = (name: string) => setTicked((was) => {
    const next = new Set(was);
    if (!next.delete(name)) next.add(name);
    return next;
  });
  const picks = choices.companies.filter((c) => ticked.has(c.name));
  // The person's own words, kept apart from the sentence around them in either direction of text.
  const title = t("companies.choices.title", { query: `⁨${choices.query}⁩` });
  return (
    <li className="co-row" data-pending="choices" data-new="">
      <div className="co-main">
        <p className="co-name">{title}</p>
        <p className="co-fact">{t("companies.choices.body")}</p>
      </div>
      <div className="co-more">
        <ul className="co-picks" aria-label={title}>
          {choices.companies.map((c, i) => {
            const box = `${id}-${i}`;
            const host = hostOf(c.source.url);
            return (
              <li key={c.name} className="co-pick">
                <input id={box} type="checkbox" checked={ticked.has(c.name)} onChange={() => toggle(c.name)} aria-describedby={c.why ? `${box}-why` : undefined} />
                <span className="co-pick-text">
                  <span className="co-pick-name">
                    <label htmlFor={box} data-pick={c.name}>
                      <bdi lang={langOf(c.name, lang)}>{c.name}</bdi>
                    </label>
                    <a
                      className="co-pick-site"
                      href={c.source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={c.source.title || undefined}
                      aria-label={t("companies.choices.source", { name: c.name, host })}
                      data-action="open-source"
                    >
                      <bdi dir="ltr">{host}</bdi>
                    </a>
                  </span>
                  {c.why && (
                    <span id={`${box}-why`} className="co-cover" dir="auto" lang={langOf(c.why, lang)}>
                      {c.why}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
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
