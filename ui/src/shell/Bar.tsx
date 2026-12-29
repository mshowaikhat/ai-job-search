import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getInbox, INBOX_KEY, startRefresh, startScoring, stopScoring, type Status } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { hrefFor, onLinkClick } from "../lib/nav.ts";
import { useNow } from "../lib/now.ts";
import { useReachable } from "../lib/reachable.ts";
import { setMode, useLook } from "../lib/theme.ts";
import { unreadOf } from "../inbox/model.ts";
import { SCREENS, type Screen, type ScreenId } from "../screens.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { FIND_ICON } from "../ui/Icon.tsx";
import { toast } from "../ui/Toast.tsx";
import { findView, offersReadAgain } from "./findStatus.ts";
import { Problems } from "./Problems.tsx";
import { useKnownUpdate } from "./useUpdateToast.ts";

const SETTINGS = SCREENS.at(-1)!;
const SECTIONS = SCREENS.filter((s) => s !== SETTINGS);
const FLASH_MS = 1600;

// A count that went up since the last render: true for one animation's length, so the figure lifts and its word is
// underlined once. Never on the first paint.
function useRose(value: number | null): boolean {
  const before = useRef(value);
  const [rose, setRose] = useState(false);
  useEffect(() => {
    const was = before.current;
    before.current = value;
    if (was === null || value === null || value <= was) return;
    setRose(true);
    const timer = setTimeout(() => setRose(false), FLASH_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return rose;
}

function NavItem({ screen, current, count, countLabel, dot }: {
  screen: Screen; current: boolean; count?: number | null; countLabel?: string; dot?: string | null;
}) {
  const { t } = useLang();
  const rose = useRose(count ?? null);
  return (
    <a
      href={hrefFor(screen.path)}
      className="nav-item"
      data-screen={screen.id}
      data-flash={rose ? "" : undefined}
      aria-current={current ? "page" : undefined}
      onClick={onLinkClick(screen.path)}
    >
      {t(`nav.${screen.id}`)}
      {count ? (
        <>
          <span className="nav-count" aria-hidden="true" data-bump={rose ? "" : undefined} key={rose ? `up-${count}` : "still"}>
            {count}
          </span>
          <span className="sr-only">{countLabel}</span>
        </>
      ) : null}
      {/* Something new to look at there. It takes no room of its own, so nothing in the bar moves when it comes. */}
      <span className="nav-dot" aria-hidden="true" data-on={dot ? "" : undefined} />
      {dot && <span className="sr-only">{dot}</span>}
    </a>
  );
}

// The status of looking for jobs and the button that starts it. The button keeps one width and place whatever the
// status says; the status is cut short before it can push anything.
function FindJobs({ status }: { status: Status | null }) {
  const words = useLang();
  const now = useNow();
  const [starting, setStarting] = useState(false);
  const reachable = useReachable();
  const view = status ? findView(status, now, words, reachable) : null;
  const busy = starting || (view?.busy ?? false);
  const again = status !== null && !busy && reachable && offersReadAgain(status, now);
  const find = async (readAgain?: true) => {
    setStarting(true);
    try {
      await startRefresh(undefined, undefined, readAgain);
    } catch {
      toast({ title: words.t("find.failedToStart"), icon: "warning-circle" });
    } finally {
      setStarting(false);
    }
  };
  const stop = () => stopScoring().catch(() => toast({ title: words.t("error.action"), icon: "warning-circle" }));
  const scoreAgain = () => startScoring().catch(() => toast({ title: words.t("error.action"), icon: "warning-circle" }));
  const [opened, setOpened] = useState(false);
  const line = view ? (view.detail ? `${view.text}${words.lang === "ar" ? "، " : ", "}${view.detail}` : view.text) : "";
  // A failure opens what failed: which source or scoring, what it said, and the next step.
  const shown = starting && !view?.busy ? words.t("find.starting") : line;
  return (
    <>
      <p className="status" role="status" data-tone={view?.tone} title={[line, view?.cause].filter(Boolean).join("\n")}>
        {/* Keyed by the words without their numbers, so a new step settles in and a moving count does not flicker. */}
        <span className="status-text" key={view?.text.replace(/\d+/g, "#") ?? "none"}>
          {view?.problems && !starting ? (
            <button type="button" className="link" data-action="problems" aria-haspopup="dialog" onClick={() => setOpened(true)}>
              {shown}
            </button>
          ) : (
            shown
          )}
        </span>
      </p>
      {/* The look just made left LinkedIn out, read within the hour: this reads it now. */}
      {again && (
        <button type="button" className="link read-again" title={words.t("find.again.why")} onClick={() => void find(true)} data-action="read-again">
          {words.t("find.again")}
        </button>
      )}
      <Problems
        failures={status?.failures ?? []}
        open={opened && (status?.failures.length ?? 0) > 0}
        onOpenChange={setOpened}
        onLook={() => {
          setOpened(false);
          void find();
        }}
        onScore={() => {
          setOpened(false);
          void scoreAgain();
        }}
      />
      {/* While scoring runs it can be stopped; it ends after the batch in flight is saved. */}
      {view?.stop && (
        <Button size="sm" icon="stop" busy={view.stop === "stopping"} busyLabel={words.t("find.stoppingScoring")} onClick={() => void stop()} data-action="stop-scoring">
          {words.t("find.stopScoring")}
        </Button>
      )}
      <Button size="sm" icon={FIND_ICON} busy={busy} busyLabel={words.t("find.working")} onClick={() => void find()} disabled={!status} data-action="find">
        {words.t("find.action")}
      </Button>
    </>
  );
}

export function Bar({ current, status }: { current: ScreenId; status: Status | null }) {
  const { t, count } = useLang();
  const { mode } = useLook();
  const inbox = useQuery({ queryKey: INBOX_KEY, queryFn: getInbox, enabled: status !== null });
  const unread = inbox.data ? unreadOf(inbox.data) : null;
  const saved = status?.savedJobs ?? null;
  // Proposals learned from what the person removed that they have not seen yet. Not on Preferences itself: there they
  // are being seen.
  const unseen = current === "preferences" ? 0 : (status?.lessOfThis.unseen ?? 0);
  const known = useKnownUpdate();
  const dots: Partial<Record<ScreenId, string | null>> = { preferences: unseen ? count("nav.learned", unseen) : null };
  const counts: Partial<Record<ScreenId, { n: number | null; label: string }>> = {
    inbox: { n: unread, label: count("nav.unread", unread ?? 0) },
    tracker: { n: saved, label: count("nav.saved", saved ?? 0) },
  };
  return (
    <header className="bar">
      <nav className="nav" aria-label={t("nav.label")}>
        {SECTIONS.map((s) => (
          <NavItem key={s.id} screen={s} current={s.id === current} count={counts[s.id]?.n} countLabel={counts[s.id]?.label} dot={dots[s.id]} />
        ))}
      </nav>
      <div className="bar-end">
        <FindJobs status={status} />
        <span className="bar-rule" aria-hidden="true" />
        <IconButton
          icon={mode === "dark" ? "sun" : "moon"}
          label={t(mode === "dark" ? "mode.toLight" : "mode.toDark")}
          onClick={() => setMode(mode === "dark" ? "light" : "dark")}
          data-action="mode"
        />
        {/* A newer version is out and not installed yet: the Updates row in Settings says what to do. */}
        <NavItem screen={SETTINGS} current={current === "settings"} dot={known ? t("nav.update") : null} />
      </div>
    </header>
  );
}
