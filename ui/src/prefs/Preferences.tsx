import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, WORK_MODES } from "../../server/choices.ts";
import {
  addRule, ApiError, changeRule, getPreferences, keepTitle, INBOX_KEY, PREFERENCES_KEY, STATUS_KEY, type Apply, type Filters, type GroupCounts, type PreferencesView,
  type Status,
} from "../lib/api.ts";
import { formatNumber } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useParam } from "../lib/nav.ts";
import { useSettings } from "../lib/settings.ts";
import type { MessageKey } from "../messages/index.ts";
import { Button } from "../ui/Button.tsx";
import { Frame, OpenSpace, Panel } from "../ui/Frame.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Section } from "../ui/Sheet.tsx";
import { Skeleton, State } from "../ui/State.tsx";
import { toast, ToastSlot } from "../ui/Toast.tsx";
import { Aside } from "./Aside.tsx";
import { before } from "./model.ts";
import { ChoiceRow, PayRow, ProgramsRow, WordsRow, YearsRow, type Changes } from "./rows.tsx";

export function Preferences({ status }: { status: Status | null }) {
  const words = useLang();
  const { t } = words;
  const client = useQueryClient();
  const { settings, query, change } = useSettings();
  // Read before the screen opens (App.tsx), so it is shown at once; read again on arrival, since the Inbox may have
  // moved jobs since.
  const view = useQuery({ queryKey: PREFERENCES_KEY, queryFn: getPreferences, refetchOnMount: "always" });
  const jobId = useParam("job");

  const refresh = useCallback(() => {
    void client.invalidateQueries({ queryKey: PREFERENCES_KEY });
    void client.invalidateQueries({ queryKey: INBOX_KEY });
    void client.invalidateQueries({ queryKey: STATUS_KEY });
  }, [client]);
  const showCounts = useCallback((counts: GroupCounts) => client.setQueryData<PreferencesView>(PREFERENCES_KEY, (v) => v && { ...v, counts }), [client]);
  const failed = useCallback(() => {
    toast({ title: t("error.action"), icon: "warning-circle" });
    void client.invalidateQueries();
  }, [client, t]);
  const save = useCallback(
    async (patch: Partial<Filters>) => {
      const saved = await change((s) => ({ ...s, filters: { ...s.filters, ...patch } }), { filters: patch });
      if (saved.effect) showCounts(saved.effect.after);
      refresh();
      return saved.effect;
    },
    [change, refresh, showCounts],
  );
  const filters = settings?.filters ?? null;
  const make = useCallback(
    async (apply: Apply, forJob?: string): Promise<() => Promise<void>> => {
      if ("filters" in apply) {
        const old = before(filters!, apply.filters);
        await save(apply.filters);
        return async () => void (await save(old));
      }
      if ("rule" in apply) {
        const rule = await addRule(apply.rule, forJob);
        refresh();
        return async () => {
          await changeRule(rule.id, { state: "rejected" });
          refresh();
        };
      }
      if ("keepTitle" in apply) {
        await keepTitle(apply.keepTitle, true);
        refresh();
        return async () => {
          await keepTitle(apply.keepTitle, false);
          refresh();
        };
      }
      const { id, enabled } = apply.ruleEnabled;
      await changeRule(id, { enabled });
      refresh();
      return async () => {
        await changeRule(id, { enabled: !enabled });
        refresh();
      };
    },
    [filters, refresh, save],
  );
  const changes = useMemo<Changes | null>(() => (filters ? { filters, save, make, refresh, showCounts, failed } : null), [failed, filters, make, refresh, save, showCounts]);

  if (query.isError && !settings) {
    const kind = query.error instanceof ApiError && query.error.code === "offline" ? "offline" : query.error instanceof ApiError && query.error.code === "bad_files" ? "files" : "generic";
    return (
      <Frame scene="preferences" className="prefs">
        <Panel className="sheet">
          <div className="sheet-solo">
            <State tone="error" title={t(`error.${kind}.title`)} body={t(`error.${kind}.body`)}>
              <Button variant="primary" onClick={() => void query.refetch()}>
                {t("common.retry")}
              </Button>
            </State>
          </div>
        </Panel>
        <OpenSpace />
      </Frame>
    );
  }

  return (
    <Frame scene="preferences" className="prefs">
      <Panel className="sheet" aria-busy={!changes || undefined}>
        <Counts counts={view.data?.counts ?? null} />
        <Scroll className="sheet-body">
          <Section title={t("prefs.want.title")}>
            {changes ? (
              <>
                <WordsRow field="roles" label="prefs.roles.label" hint="prefs.roles.hint" add="prefs.roles.add" changes={changes} />
                <ChoiceRow field="experience" all={EXPERIENCE_LEVELS} label="prefs.level.label" hint="prefs.level.hint" name={(v) => `prefs.level.${v}`} changes={changes} />
                <YearsRow changes={changes} />
                <ProgramsRow kind="graduate" changes={changes} />
                <ProgramsRow kind="tamheer" changes={changes} />
                <ChoiceRow field="workModes" all={WORK_MODES} label="prefs.mode.label" hint="prefs.unsaid" name={(v) => `work.${v}`} changes={changes} />
                <ChoiceRow field="employmentTypes" all={EMPLOYMENT_TYPES} label="prefs.type.label" hint="prefs.unsaid" name={(v) => `type.${v}`} changes={changes} />
                <WordsRow
                  field="places"
                  label="prefs.places.label"
                  hint="prefs.places.hint"
                  more={settings?.placesAsked ? words.count("prefs.places.nextLook", settings.placesAsked) : undefined}
                  add="prefs.places.add"
                  empty="prefs.places.any"
                  changes={changes}
                />
                <PayRow changes={changes} />
              </>
            ) : (
              <div className="sheet-skeleton" aria-hidden="true">
                {Array.from({ length: 9 }, (_, i) => (
                  <div className="sheet-row" key={i}>
                    <Skeleton width={90} height={14} />
                    <Skeleton width={i % 2 ? 300 : 380} height={32} />
                  </div>
                ))}
              </div>
            )}
          </Section>
        </Scroll>
        <ToastSlot />
      </Panel>
      <Panel className="sheet">
        <Aside jobId={jobId} changes={changes} rules={view.data?.rules ?? null} status={status} canSuggest={settings ? settings.scoring !== null : null} />
      </Panel>
      <OpenSpace />
    </Frame>
  );
}

// The groups of the Inbox as the preferences leave them now, the unscored one while it holds a job. They change the moment a preference does.
function Counts({ counts }: { counts: GroupCounts | null }) {
  const { t, lang } = useLang();
  const facts: [MessageKey, number | null][] = [
    ["prefs.counts.main", counts?.main ?? null],
    ...(counts?.unscored ? ([["prefs.counts.unscored", counts.unscored]] as [MessageKey, number][]) : []),
    ["prefs.counts.lower", counts?.lower ?? null],
    ["prefs.counts.aside", counts?.setAside ?? null],
  ];
  return (
    <dl className="counts" aria-label={t("prefs.counts.label")}>
      {facts.map(([key, n]) => (
        <div key={key}>
          <dt>{t(key)}</dt>
          <dd>{n === null ? <Skeleton width={44} height={26} /> : <span key={n}>{formatNumber(n, lang)}</span>}</dd>
        </div>
      ))}
    </dl>
  );
}
