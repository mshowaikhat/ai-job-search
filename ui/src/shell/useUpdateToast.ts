import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { getUpdateNotice, UPDATE_NOTICE_KEY } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { navigate } from "../lib/nav.ts";
import { ms, reducedMotion } from "../inbox/motion.ts";
import { showNotice } from "../ui/Toast.tsx";

const WAIT_MS = 3000;
let flashing: ReturnType<typeof setTimeout> | undefined;

// Settings opened at its Updates row, where the newer release and the sentence to say to the AI agent are: brought into
// view, lit with a soft tint that fades the way a linked message does in a chat app (held, then gone, with reduced
// motion), and its button focused. The row is
// in the page once Settings has loaded, so this waits for it a moment.
function showUpdatesRow() {
  navigate("/settings");
  const began = performance.now();
  const look = () => {
    const row = document.querySelector<HTMLElement>('[data-row="update"]');
    if (!row) {
      if (performance.now() - began < WAIT_MS) requestAnimationFrame(look);
      return;
    }
    row.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
    row.querySelector<HTMLElement>("[data-action=update]")?.focus({ preventScroll: true });
    row.removeAttribute("data-flash");
    void row.offsetWidth;
    row.setAttribute("data-flash", "");
    clearTimeout(flashing);
    flashing = setTimeout(() => row.removeAttribute("data-flash"), ms("--dur-highlight"));
  };
  requestAnimationFrame(look);
}

// The newer release this copy has not installed, as the app's last look found it, or null. It only reads what
// useUpdateToast fetched, so it never asks before the app has answered.
export function useKnownUpdate() {
  return useQuery({ queryKey: UPDATE_NOTICE_KEY, queryFn: getUpdateNotice, enabled: false }).data?.known ?? null;
}

// Once the app has answered, asks the server whether a newer version is out that the person has not been told about,
// and says so in a notice across the window that stays until it is closed. The server answers with a release once each
// time the app starts, so the toast comes back on the next start until the update is installed, and says nothing when the
// check found nothing, could not reach GitHub, or the copy is current. Nothing updates: the AI agent does that.
export function useUpdateToast(ready: boolean) {
  const { t } = useLang();
  const query = useQuery({ queryKey: UPDATE_NOTICE_KEY, queryFn: getUpdateNotice, enabled: ready });
  const notice = query.data?.notice ?? null;
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (!notice || told.current === notice.tag) return;
    told.current = notice.tag;
    showNotice({ title: t("update.toast"), icon: "info", actions: [{ label: t("update.how"), onAction: showUpdatesRow }], closeLabel: t("common.close") });
  }, [notice, t]);
}
