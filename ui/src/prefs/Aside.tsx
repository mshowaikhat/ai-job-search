// The second panel of Preferences: what the app has learned from the person, in one place. "Learned from you" opens
// with the job they came from ("Fewer like this"), then every proposal (the app's own, from the jobs they removed, and
// the AI's) and every rule, each with where it came from, the jobs it moves, and the way back. Under it are the title
// words they leave out.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { asideReason } from "../inbox/model.ts";
import {
  ApiError, changeRule, getJobOptions, jobOptionsKey, markRulesSeen, PREFERENCES_KEY, PROPOSE_KEY, PROPOSE_TASK, STATUS_KEY, type Effect,
  type JobOptions, type Option, type PreferencesView, type RuleView, type Status,
} from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { placeName } from "../lib/places.ts";
import { hrefFor, navigate, onLinkClick } from "../lib/nav.ts";
import { begin, useTasks } from "../lib/tasks.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Switch } from "../ui/Controls.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Section } from "../ui/Sheet.tsx";
import { Skeleton } from "../ui/State.tsx";
import { toast } from "../ui/Toast.tsx";
import { evidenceKey, movedWords, optionKey, ruleWords, whatWords } from "./model.ts";
import { WordsRow, type Changes } from "./rows.tsx";

export function Aside({ jobId, changes, rules, status, canSuggest }: {
  jobId: string | null; changes: Changes | null; rules: RuleView[] | null; status: Status | null; canSuggest: boolean | null;
}) {
  const { t } = useLang();
  return (
    <Scroll className="sheet-body">
      <Section title={t("prefs.learned.title")}>
        {jobId && changes && <ForJob key={jobId} id={jobId} changes={changes} />}
        {/* The list waits for the app's status too: it says whether to offer suggestions, and a button that arrived
            after the list would push what is under it down. */}
        {changes && rules && status ? (
          <Learned rules={rules} changes={changes} skips={status.lessOfThis.unreviewedSkips} canSuggest={canSuggest ?? false} />
        ) : (
          <div className="sheet-skeleton" aria-hidden="true">
            <Skeleton width="70%" height={14} />
            <Skeleton width="45%" height={12} />
          </div>
        )}
      </Section>
      {changes && changes.filters.excludeTitleTerms.length > 0 && (
        <Section title={t("prefs.words.title")}>
          <div className="plain-words">
            <WordsRow field="excludeTitleTerms" label="prefs.words.title" add="prefs.words.add" changes={changes} />
          </div>
        </Section>
      )}
    </Scroll>
  );
}

// A change made from the list: what it did when it was made, and its way back.
type Made = { undo: () => Promise<void>; effect: Effect };

// The job a person came from, and the one-press changes drawn from it. The rows stay where they are after a press:
// the pressed row says what it did and offers Undo, and the others are counted again.
function ForJob({ id, changes }: { id: string; changes: Changes }) {
  const words = useLang();
  const { t, count } = words;
  // A page opened on this job has its answer already (main.tsx), a job that is gone included: it is shown, not asked again.
  const first = useQuery({ queryKey: jobOptionsKey(id), queryFn: () => getJobOptions(id), staleTime: Infinity, gcTime: 0, retryOnMount: false });
  const [offered, setOffered] = useState<JobOptions | null>(null);
  const [made, setMade] = useState<Record<string, Made>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // Each option's button is named by its own words too, or a screen reader hears "Set aside" three times over.
  const uid = useId();
  useEffect(() => {
    if (first.data && !offered) setOffered(first.data);
  }, [first.data, offered]);
  // The card is what the person asked for, so focus arrives on it: the next Tab is its first change, not whichever
  // control the page happens to start with.
  const card = useRef<HTMLElement>(null);
  const arrived = offered !== null;
  useEffect(() => {
    if (arrived) card.current?.focus({ preventScroll: true });
  }, [arrived]);

  // The same rows, counted again: a row the server no longer offers would now move no job.
  const recount = useCallback(async () => {
    if (!offered) return;
    const fresh = await getJobOptions(id, offered.offer).catch(() => null);
    if (!fresh) return;
    const byKey = new Map(fresh.options.map((o) => [optionKey(o), o]));
    setOffered((was) => was && { ...was, options: was.options.map((o) => byKey.get(optionKey(o)) ?? { ...o, effect: { ...o.effect, aside: 0, back: 0 } }) });
  }, [id, offered]);

  const close = () => navigate("/preferences");
  const head = (kicker: string, job?: JobOptions["job"]) => (
    <header className="for-job">
      <p className="for-kicker">{kicker}</p>
      {job && (
        <>
          <h2 dir="auto">{job.title}</h2>
          <p className="for-facts">
            {job.company && <bdi>{job.company}</bdi>}
            {job.location && <bdi>{placeName(job.location, words.lang)}</bdi>}
          </p>
        </>
      )}
      <IconButton icon="x" label={t("prefs.job.close")} className="for-close" onClick={close} />
    </header>
  );

  if (first.isError && !offered) {
    const gone = first.error instanceof ApiError && first.error.code === "not_found";
    return (
      <section className="for" data-for="gone">
        {head(t("prefs.fewer.kicker"))}
        <p className="for-note">{t(gone ? "prefs.job.gone" : "error.generic.body")}</p>
      </section>
    );
  }
  if (!offered) {
    return (
      <section className="for" aria-busy="true">
        <div className="sheet-skeleton" aria-hidden="true">
          <Skeleton width={110} height={12} />
          <Skeleton width="80%" height={22} />
          <Skeleton width="100%" height={44} />
          <Skeleton width="100%" height={44} />
        </div>
      </section>
    );
  }

  const back = offered.offer === "back";
  const reason = asideReason(offered.job);
  const apply = async (option: Option) => {
    const key = optionKey(option);
    setBusy(key);
    try {
      const way = await changes.make(option.apply, id);
      const undo = async () => {
        await way();
        setMade(({ [key]: _, ...rest }) => rest);
        await recount();
      };
      changes.showCounts(option.effect.after);
      setMade((m) => ({ ...m, [key]: { undo, effect: option.effect } }));
      toast({
        title: movedWords(option.effect, words) ?? t("save.saved"),
        what: whatWords(option.what, words),
        icon: back ? "check" : "eye-slash",
        actions: [{ label: t("common.undo"), onAction: () => void undo().catch(changes.failed) }],
      });
      await recount();
    } catch {
      changes.failed();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="for" data-for={offered.offer} ref={card} tabIndex={-1}>
      {head(t(back ? "prefs.why.kicker" : "prefs.fewer.kicker"), offered.job)}
      {back && reason && <p className="for-note">{t(reason.key, reason.vars)}</p>}
      {offered.options.length === 0 ? (
        <p className="for-note" data-quiet="">
          {t(back ? (offered.fixed ? "prefs.why.fixed" : "prefs.why.none") : "prefs.fewer.none")}
        </p>
      ) : (
        <ul className="items" aria-label={t(back ? "prefs.why.kicker" : "prefs.fewer.kicker")}>
          {offered.options.map((option, index) => {
            const key = optionKey(option);
            const ids = { words: `${uid}-${index}-words`, button: `${uid}-${index}-button` };
            const done = made[key];
            const n = back ? option.effect.back : option.effect.aside;
            return (
              <li key={key} className="item" data-done={done ? "" : undefined}>
                <div className="item-main">
                  <p className="item-words" id={ids.words}>
                    {whatWords(option.what, words)}
                  </p>
                  <p className="item-sub">
                    {done ? (
                      <>
                        <Icon name="check" size={14} />
                        {movedWords(done.effect, words) ?? t("save.saved")}
                      </>
                    ) : n === 0 ? (
                      t("prefs.fewer.zero")
                    ) : (
                      count(back ? "prefs.why.count" : "prefs.fewer.count", n)
                    )}
                  </p>
                </div>
                {done ? (
                  <Button size="sm" onClick={() => void done.undo().catch(changes.failed)} data-action="undo" id={ids.button} aria-labelledby={`${ids.button} ${ids.words}`}>
                    {t("common.undo")}
                  </Button>
                ) : (
                  <Button size="sm" variant={offered.options.length === 1 ? "primary" : "outline"} busy={busy === key} disabled={n === 0 || (busy !== null && busy !== key)} onClick={() => void apply(option)} data-action="apply" id={ids.button} aria-labelledby={`${ids.button} ${ids.words}`}>
                    {t(back ? "prefs.why.do" : "prefs.fewer.do")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// Every proposal, then every rule, in one list. A proposal says where it came from and how many jobs it would set aside
// now, and is accepted or dismissed; a rule is switched on or off, or deleted. Every change has its Undo. The
// proposals the person had not seen are marked New for this visit, and seen from now on, so the bar's dot goes.
function Learned({ rules, changes, skips, canSuggest }: { rules: RuleView[]; changes: Changes; skips: number; canSuggest: boolean }) {
  const words = useLang();
  const { t, count } = words;
  const client = useQueryClient();
  const own = rules.filter((r) => r.state === "approved");
  const proposed = rules.filter((r) => r.state === "proposed");
  const patch = (change: (rules: RuleView[]) => RuleView[]) => client.setQueryData<PreferencesView>(PREFERENCES_KEY, (v) => v && { ...v, rules: change(v.rules) });
  // The one rule whose jobs are shown.
  const [opened, setOpened] = useState<number | null>(null);
  const toggle = (id: number) => () => setOpened((was) => (was === id ? null : id));

  // New on this visit: marked for the whole visit, though the server hears at once that they have been seen. One that
  // arrives while the screen is open is new too.
  const [fresh, setFresh] = useState<ReadonlySet<number>>(() => new Set());
  const unseen = proposed.filter((r) => r.seenAt === null && !fresh.has(r.id)).map((r) => r.id).join(",");
  useEffect(() => {
    if (!unseen) return;
    setFresh((was) => new Set([...was, ...unseen.split(",").map(Number)]));
    markRulesSeen().then(() => client.invalidateQueries({ queryKey: STATUS_KEY }), () => {});
  }, [client, unseen]);

  // One change with its way back: the list shows it at once, and a toast says what moved. A read of the list already under
  // way (the one Preferences makes as it opens) is dropped first: it would answer with the list from before the change and
  // put the rule back where it was until the next read.
  const act = async (rule: RuleView, to: Parameters<typeof changeRule>[1], from: Parameters<typeof changeRule>[1], title: string, moved: "aside" | "back" | null) => {
    await client.cancelQueries({ queryKey: PREFERENCES_KEY });
    patch((list) => (to.state === "rejected" ? list.filter((r) => r.id !== rule.id) : list.map((r) => (r.id === rule.id ? { ...r, ...to } : r))));
    try {
      await changeRule(rule.id, to);
      changes.refresh();
      toast({
        title: (moved && rule.jobs ? movedWords({ aside: moved === "aside" ? rule.jobs : 0, back: moved === "back" ? rule.jobs : 0 }, words) : null) ?? title,
        what: ruleWords(rule.match, words),
        icon: moved === "aside" ? "eye-slash" : "check",
        actions: [{ label: t("common.undo"), onAction: () => void changeRule(rule.id, from).then(changes.refresh, changes.failed) }],
      });
    } catch {
      changes.failed();
    }
  };

  const covers = (rule: RuleView) =>
    rule.state === "proposed"
      ? rule.jobs === 0 ? t("prefs.fewer.zero") : count("prefs.fewer.count", rule.jobs)
      : rule.jobs === 0 ? t("prefs.rule.jobs.none") : count(rule.enabled ? "prefs.rule.jobs.on" : "prefs.rule.jobs.off", rule.jobs);

  if (own.length === 0 && proposed.length === 0) {
    return (
      <>
        <div className="rules-empty">
          <p>{t("prefs.learned.empty")}</p>
          <a className="btn btn-sm" href={hrefFor("/")} onClick={onLinkClick("/")}>
            {t("prefs.rules.inbox")}
          </a>
        </div>
        <Suggest skips={skips} canSuggest={canSuggest} refresh={changes.refresh} />
      </>
    );
  }
  return (
    <>
      <ul className="items" aria-label={t("prefs.learned.title")}>
        {proposed.map((rule) => (
          <li key={rule.id} className="item" data-rule={rule.id} data-proposal="" data-new={fresh.has(rule.id) ? "" : undefined}>
            <div className="item-main">
              <p className="item-words" dir="auto">
                {fresh.has(rule.id) && <span className="item-new">{t("prefs.learned.new")}</span>}
                {ruleWords(rule.match, words)}
              </p>
              <p className="item-sub">{covers(rule)}</p>
              <Evidence rule={rule} open={opened === rule.id} onToggle={toggle(rule.id)} />
            </div>
            <Button size="sm" onClick={() => void act(rule, { state: "approved", enabled: true }, { state: "proposed" }, t("prefs.suggest.added"), "aside")} data-action="add-rule">
              {t("prefs.learned.accept")}
            </Button>
            <IconButton icon="x" label={t("prefs.suggest.dismiss")} onClick={() => void act(rule, { state: "rejected" }, { state: "proposed" }, t("prefs.suggest.dismissed"), null)} data-action="dismiss-rule" />
            {opened === rule.id && <EvidenceJobs rule={rule} />}
          </li>
        ))}
        {own.map((rule) => (
          <li key={rule.id} className="item" data-rule={rule.id} data-off={rule.enabled ? undefined : ""}>
            <div className="item-main">
              <p className="item-words" dir="auto">
                {ruleWords(rule.match, words)}
              </p>
              <p className="item-sub">{covers(rule)}</p>
              <Evidence rule={rule} open={opened === rule.id} onToggle={toggle(rule.id)} />
            </div>
            <Switch
              label={t("prefs.rule.use", { rule: ruleWords(rule.match, words) })}
              checked={rule.enabled}
              onChange={(enabled) => void act(rule, { enabled }, { enabled: !enabled }, t(enabled ? "prefs.rule.on" : "prefs.rule.off"), enabled ? "aside" : "back")}
            />
            <IconButton
              icon="trash"
              label={t("prefs.rule.delete")}
              onClick={() => void act(rule, { state: "rejected" }, { state: "approved" }, t("prefs.rule.deleted"), rule.enabled ? "back" : null)}
              data-action="delete-rule"
            />
            {opened === rule.id && <EvidenceJobs rule={rule} />}
          </li>
        ))}
      </ul>
      <Suggest skips={skips} canSuggest={canSuggest} refresh={changes.refresh} />
    </>
  );
}

// Where a rule came from, in plain words, with the press that shows the jobs themselves.
function Evidence({ rule, open, onToggle }: { rule: RuleView; open: boolean; onToggle: () => void }) {
  const { t, count } = useLang();
  const key = evidenceKey(rule);
  if (!key) return null;
  const n = rule.evidence.length;
  return (
    <p className="item-from">
      <span>{key.counted ? count(key.key, n) : t(key.key)}</span>
      {n > 0 && (
        <button type="button" className="link item-see" aria-expanded={open} onClick={onToggle} data-action="see-evidence">
          {t(open ? "prefs.learned.hide" : n === 1 ? "prefs.learned.seeOne" : "prefs.learned.see")}
        </button>
      )}
    </p>
  );
}

// The jobs a rule came from, on a line of their own under the rule, so its buttons stay where they were.
function EvidenceJobs({ rule }: { rule: RuleView }) {
  const { t } = useLang();
  return (
    <ul className="item-jobs" aria-label={t("prefs.learned.jobs")}>
      {rule.evidence.map((job) => (
        <li key={job.id}>
          <bdi dir="auto">{job.title}</bdi>
          {job.company && (
            <bdi className="item-company" dir="auto">
              {job.company}
            </bdi>
          )}
          {job.note && (
            <span className="item-note">
              {t("prefs.learned.said")} <bdi dir="auto">{t("prefs.learned.quoted", { text: job.note })}</bdi>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

// Asks the AI chosen for scoring to read the jobs the person removed and suggest rules. Offered only while there are
// removed jobs it has not read. The work runs in the background; what it found arrives in the list above.
function Suggest({ skips, canSuggest, refresh }: { skips: number; canSuggest: boolean; refresh: () => void }) {
  const { t, count } = useLang();
  const [asked, setAsked] = useState(false);
  const [failed, setFailed] = useState(false);
  // What it was asked about stays on the button while it works and after, so the button does not change under the pointer.
  const [about, setAbout] = useState(skips);
  const client = useQueryClient();
  const tasks = useTasks(asked);
  const task = asked ? tasks.find((x) => x.key === PROPOSE_KEY && x.kind === "propose") : undefined;
  const end = task?.kind === "propose" ? task.finished : null;
  const outcome = end?.ok ? end.result : null;
  const running = asked && !failed && !end;
  const broke = failed || (end ? !end.ok : false) || outcome?.outcome === "error";
  const found = outcome?.outcome === "ok" ? outcome.proposed.length : null;
  useEffect(() => {
    if (end) refresh();
  }, [end, refresh]);

  const start = async () => {
    if (!canSuggest) return setAsked(true);
    setAbout(skips);
    setAsked(true);
    setFailed(false);
    try {
      await begin(client, PROPOSE_TASK);
    } catch {
      setFailed(true);
    }
  };
  if (!asked && skips === 0) return null;
  const note = !canSuggest
    ? "notChosen"
    : broke
      ? "failed"
      : found === 0 || outcome?.outcome === "nothing"
        ? "nothing"
        : null;
  return (
    <div className="suggest">
      {(skips > 0 || running) && (
        <Button size="sm" icon="sparkle" busy={running} busyLabel={t("prefs.suggest.working")} onClick={() => void start()} data-action="suggest">
          {count("prefs.suggest.action", running ? about : skips)}
        </Button>
      )}
      {asked && note === "notChosen" && (
        <p className="for-note" data-quiet="" role="status">
          {t("prefs.suggest.notChosen")}{" "}
          <a className="link" href={hrefFor("/settings")} onClick={onLinkClick("/settings")}>
            {t("prefs.suggest.choose")}
          </a>
        </p>
      )}
      {/* What the AI's answer says, in the room the longer of its two sentences needs, kept while it works: the answer
          lands when it lands, and the words under the list stay where they are. */}
      {asked && (running || note === "failed" || note === "nothing") && (
        <p className="for-note sheet-notes" data-quiet="" role="status" data-tone={note === "failed" ? "error" : undefined}>
          {(["failed", "nothing"] as const).map((key) => (
            <span key={key} aria-hidden={key === note ? undefined : true}>
              {t(`prefs.suggest.${key}`)}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
