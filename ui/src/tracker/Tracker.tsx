import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ApiError, getTracker, INBOX_KEY, moveTracked, noteTracked, removeTracked, STATUS_KEY, TRACKER_KEY, undoTracked, type Status, type TrackChange, type Tracked,
  type TrackerNote, type TrackerStatus,
} from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { setParam, useParam } from "../lib/nav.ts";
import { useListKeys } from "../lib/listKeys.ts";
import { useOnePane } from "../lib/onePane.ts";
import { useNow } from "../lib/now.ts";
import { useScoring } from "../lib/scoring.ts";
import { ListSkeleton } from "../inbox/List.tsx";
import { leaveRow, rowOf } from "../inbox/motion.ts";
import { PaneSkeleton } from "../inbox/Pane.tsx";
import { Button } from "../ui/Button.tsx";
import { Frame, OpenSpace, Panel } from "../ui/Frame.tsx";
import { Icon, type IconName } from "../ui/Icon.tsx";
import type { MenuAction } from "../ui/Menu.tsx";
import { State } from "../ui/State.tsx";
import { toast } from "../ui/Toast.tsx";
import { Empty } from "./Empty.tsx";
import { List } from "./List.tsx";
import { keyOfJob, linkOf, mainAction, nextAfter, PATH, removable, reopenTo, sections, titleOf, withItem, type Step } from "./model.ts";
import { glide } from "./motion.ts";
import { Pane } from "./Pane.tsx";

const NONE: Tracked[] = [];

// `view` counts the jobs opened, so the pane enters afresh for each one but stays put when a move renames the open
// item (a saved job that becomes an application gets a new key).
type Selection = { key: string | null; view: number; from: number };

export function Tracker({ status }: { status: Status | null }) {
  const { t } = useLang();
  const now = useNow();
  const client = useQueryClient();
  const tracker = useQuery({ queryKey: TRACKER_KEY, queryFn: getTracker });
  const { queue, run, score } = useScoring(status);
  // While a row slides out the list is drawn from this copy, so a refresh that lands mid-slide (the server tells every
  // page when a file changes) cannot cut the slide short or hand the selection to the wrong job.
  const [held, setHeld] = useState<Tracked[] | null>(null);
  const list = held ?? tracker.data ?? NONE;
  const parts = useMemo(() => sections(list), [list]);
  const [endedOpen, setEndedOpen] = useState(false);
  // With nothing still open, what has ended is the list.
  const endedShown = endedOpen || parts.open.length === 0;
  // The rows a person can reach, in the order they are drawn.
  const order = useMemo(() => [...parts.open.flatMap((s) => s.items), ...(endedShown ? parts.ended : [])].map((i) => i.key), [parts, endedShown]);

  const [sel, setSel] = useState<Selection>({ key: null, view: 0, from: 0 });
  const item = list.find((i) => i.key === sel.key) ?? null;
  const scroller = useRef<HTMLDivElement>(null);
  const pane = useOnePane();
  const reveal = (key: string) => requestAnimationFrame(() => rowOf(key)?.scrollIntoView({ block: "nearest" }));

  const open = useCallback(
    (key: string) => setSel((s) => (key === s.key ? s : { key, view: s.view + 1, from: s.key === null ? 0 : order.indexOf(key) > order.indexOf(s.key) ? 1 : -1 })),
    [order],
  );

  // The first job opens by itself so the pane is never blank. One that has left the list hands over to the first too.
  useEffect(() => {
    if (!tracker.data || item) return;
    const first = order[0] ?? null;
    if (first !== sel.key) setSel((s) => ({ key: first, view: s.view + 1, from: 0 }));
  }, [tracker.data, item, order, sel.key]);

  // A job asked for in the address (the Inbox's "Open Tracker" after a save) opens in place of the first. The list may
  // still be the one from before the save, so a job not in it yet waits for the fresh list; the ask is then dropped
  // from the address, found or not, so a later visit opens as usual.
  const wanted = useParam("job");
  useEffect(() => {
    if (!wanted || !tracker.data) return;
    const key = keyOfJob(tracker.data, wanted);
    if (!key && tracker.isFetching) return;
    setParam("job", "");
    if (!key) return;
    if (!order.includes(key)) setEndedOpen(true);
    setSel((s) => (s.key === key ? s : { key, view: s.view + 1, from: 0 }));
    reveal(key);
    // In a narrow window the saved job opens in its own view, as a press on its row would.
    pane.open();
  }, [wanted, tracker.data, tracker.isFetching, order]);

  // Saving a first job from the empty Tracker swaps the whole screen for the list and its pane. Focus, lost with the
  // Save button, goes to the open row instead of the page.
  const wasEmpty = useRef(false);
  useEffect(() => {
    if (tracker.data && list.length === 0) {
      wasEmpty.current = true;
      return;
    }
    if (!wasEmpty.current || !item) return;
    wasEmpty.current = false;
    if (document.activeElement === document.body) rowOf(item.key)?.querySelector<HTMLElement>(".row-btn")?.focus();
  }, [tracker.data, list.length, item]);

  // A job opened by a click or an arrow key is brought fully into view, clear of the pinned group.
  const pick = useCallback(
    (key: string) => {
      open(key);
      reveal(key);
    },
    [open],
  );
  // A step by arrow key swaps the pane at once: a key held down must never show a blank pane mid-fade.
  useListKeys(
    order,
    sel.key,
    useCallback((key: string) => {
      setSel((s) => (key === s.key ? s : { key, view: s.view + 1, from: 0 }));
      reveal(key);
    }, []),
  );

  const patch = useCallback((change: (list: Tracked[]) => Tracked[]) => client.setQueryData<Tracked[]>(TRACKER_KEY, (l) => l && change(l)), [client]);
  // The bar's count and the Inbox's Set aside group both follow what the Tracker holds.
  const others = useCallback(() => {
    void client.invalidateQueries({ queryKey: STATUS_KEY });
    void client.invalidateQueries({ queryKey: INBOX_KEY });
  }, [client]);
  // A change the server would not make: the item changed or left somewhere else. Say so and show what is there now.
  const refused = useCallback(
    (err: unknown) => {
      const moved = err instanceof ApiError && (err.code === "changed" || err.code === "not_found");
      toast({ title: t(moved ? "tracker.toast.changed" : "error.action"), icon: "warning-circle" });
      void client.invalidateQueries();
    },
    [client, t],
  );

  // Undo: the server puts the change back exactly, and the item returns to where it was, open.
  const undo = useCallback(
    async (after: Tracked | null, token: string) => {
      let back: Tracked | null;
      try {
        back = (await undoTracked(token)).item;
      } catch (err) {
        return refused(err);
      }
      if (back?.stage === "ended") setEndedOpen(true);
      glide(
        scroller.current,
        () => {
          patch((l) => withItem(l, after?.key ?? back?.key ?? "", back));
          if (back) setSel((s) => (s.key === back.key ? s : { key: back.key, view: s.key === after?.key ? s.view : s.view + 1, from: 0 }));
        },
        after && back ? { from: after.key, to: back.key } : undefined,
      );
      if (back) reveal(back.key);
      others();
    },
    [others, patch, refused],
  );

  // Every change goes to the server first; what it answers is drawn. An item that stays in the open list glides to
  // its new stage and stays open. One that leaves (removed, or ended) slides out and the next one opens. Either way
  // a toast says what happened, with the way back.
  const act = useCallback(
    async (it: Tracked, call: () => Promise<TrackChange>, said: { title: string; icon: IconName }) => {
      let change: TrackChange;
      try {
        change = await call();
      } catch (err) {
        return refused(err);
      }
      const after = change.item;
      if (after && after.stage !== "ended") {
        glide(
          scroller.current,
          () => {
            patch((l) => withItem(l, it.key, after));
            setSel((s) => (s.key === it.key ? { ...s, key: after.key } : s));
          },
          { from: it.key, to: after.key },
        );
        reveal(after.key);
      } else {
        const next = nextAfter(order, it.key);
        setHeld(client.getQueryData<Tracked[]>(TRACKER_KEY) ?? null);
        await leaveRow(rowOf(it.key), "removed");
        glide(scroller.current, () => {
          setHeld(null);
          patch((l) => withItem(l, it.key, after));
          setSel((s) => (s.key === it.key ? { key: next, view: s.view + 1, from: 1 } : s));
        });
      }
      others();
      const token = change.undo;
      toast({ ...said, what: titleOf(it), actions: token ? [{ label: t("common.undo"), onAction: () => void undo(after, token) }] : [] });
    },
    [client, order, others, patch, refused, t, undo],
  );

  const move = useCallback(
    (it: Tracked, to: "saved" | TrackerStatus) => {
      // An application that ends goes to Closed, and the toast says so, as it names any other stage.
      const stage = (PATH as readonly string[]).includes(to) ? (to as Step) : "ended";
      void act(it, () => moveTracked(it, to), { title: t("tracker.toast.moved", { stage: t(`tracker.stage.${stage}`) }), icon: stage === "ended" ? "check" : "arrow-right" });
    },
    [act, t],
  );
  const remove = useCallback((it: Tracked) => void act(it, () => removeTracked(it), { title: t("tracker.toast.removed"), icon: "eye-slash" }), [act, t]);
  const note = useCallback(
    (it: Tracked, what: TrackerNote) => {
      const said =
        what.kind === "followed_up" ? { title: t("tracker.toast.followedUp"), icon: "envelope-simple" as const }
        : what.kind === "interview" ? { title: t("tracker.toast.day"), icon: "calendar-blank" as const }
        : { title: t("tracker.toast.noted"), icon: "pencil-simple" as const };
      void act(it, () => noteTracked(it, what), said);
    },
    [act, t],
  );
  const copy = useCallback(
    (command: string) => {
      navigator.clipboard.writeText(command).then(
        () => toast({ title: t("tracker.toast.copied"), what: command, icon: "copy-simple" }),
        () => toast({ title: t("error.action"), icon: "warning-circle" }),
      );
    },
    [t],
  );

  // A row's menu holds its stage's one main action and the way out; how an application ended is asked in its pane.
  const menuFor = useCallback(
    (it: Tracked): MenuAction[] => {
      const main = mainAction(it, now);
      const link = linkOf(it);
      const actions: MenuAction[] = [];
      if (main?.kind === "move") actions.push({ id: "main", label: t(main.label), icon: "arrow-right", onSelect: () => move(it, main.to) });
      if (main?.kind === "followUp") actions.push({ id: "main", label: t(main.label), icon: "envelope-simple", onSelect: () => note(it, { kind: "followed_up" }) });
      if (it.stage === "ended") actions.push({ id: "reopen", label: t("tracker.do.reopen"), icon: "arrow-u-up-left", onSelect: () => move(it, reopenTo(it)) });
      if (removable(it)) actions.push({ id: "remove", label: t("tracker.do.removeLong"), icon: "x", onSelect: () => remove(it) });
      if (link) actions.push("separator", { id: "open", label: t("action.open"), icon: "arrow-square-out", onSelect: () => window.open(link, "_blank", "noopener,noreferrer") });
      return actions;
    },
    [move, note, now, remove, t],
  );

  if (tracker.isPending) {
    return (
      <Frame scene="tracker" className="tracker">
        <Panel className="list" aria-busy="true">
          <ListSkeleton />
        </Panel>
        <Panel className="pane" aria-busy="true">
          <PaneSkeleton />
        </Panel>
        <OpenSpace />
      </Frame>
    );
  }
  if (tracker.isError && !tracker.data) {
    // A tracker file the app cannot read is the one failure with its own repair: saving the file again as CSV.
    const code = tracker.error instanceof ApiError ? tracker.error.code : null;
    const says = code === "bad_files" ? (["tracker.error.title", "tracker.error.body"] as const) : code === "offline" ? (["error.offline.title", "error.offline.body"] as const) : (["error.generic.title", "error.generic.body"] as const);
    return (
      <Frame scene="tracker" className="tracker">
        <Panel className="inbox-solo">
          <State tone="error" title={t(says[0])} body={t(says[1])}>
            <Button variant="primary" onClick={() => void tracker.refetch()}>
              {t("common.retry")}
            </Button>
          </State>
        </Panel>
        <OpenSpace />
      </Frame>
    );
  }
  if (list.length === 0) {
    return (
      <Frame scene="tracker" className="tracker">
        <Empty status={status} />
        <OpenSpace />
      </Frame>
    );
  }

  return (
    <Frame scene="tracker" className="tracker" view={pane.view}>
      <Panel className="list" aria-label={t("tracker.list.label")}>
        <List list={list} selected={sel.key} endedOpen={endedShown} onToggleEnded={() => setEndedOpen(!endedShown)} handlers={{
            onOpen: (it) => {
              pick(it.key);
              pane.open();
            },
            onRemove: remove,
            menuFor,
          }} scroller={scroller} />
      </Panel>
      <Panel className="pane" aria-label={item ? titleOf(item) : undefined}>
        {pane.view === "job" && (
          <button type="button" className="text-btn pane-back" onClick={pane.back}>
            <Icon name="arrow-left" size={16} />
            {t("tracker.back")}
          </button>
        )}
        {item && (
          <Pane
            key={sel.view}
            item={item}
            from={sel.from}
            queue={queue}
            run={run}
            status={status}
            handlers={{ onMove: move, onRemove: remove, onNote: note, onCopy: copy, onScore: (job) => void score([job.id]).catch(refused), menuFor }}
          />
        )}
      </Panel>
      <OpenSpace />
    </Frame>
  );
}
