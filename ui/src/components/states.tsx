import type { ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { useLang } from "../lib/i18n.tsx";
import { PRIMARY } from "./actions.ts";
import { Icon } from "./icons.tsx";

// A solid inset list: one surface per group, hairlines between rows, a modest corner.
export const GROUP = "overflow-hidden rounded-group border border-border bg-surface";
const ROW = "flex min-h-18 items-center gap-3.5 border-border px-4 py-3 not-last:border-b";

// What an empty screen says and offers, on the page itself rather than in a card: a measured block just under the
// title, on its leading edge, saying what this place is, then its next step as a button.
// A state that is only waiting (a check under way) has no next step to offer, so its children are optional. A failure
// says so at its heading with the crossed circle in red (DESIGN: errors are icon plus words, red), so it never reads as
// an empty screen.
export function Empty({ title, body, failed = false, children }: { title: string; body?: string; failed?: boolean; children?: ReactNode }) {
  return (
    <section aria-labelledby="empty-title" data-state={failed ? "error" : undefined} className="flex w-full max-w-140 flex-col items-start gap-5 px-1">
      <div className="flex flex-col gap-1.5">
        {/* A failure's title is body size: the red and the icon carry it, so it never outweighs the screen's own
            section headings (taste review: a 22px red title was the heaviest thing on the page). */}
        <h2 id="empty-title" className={`flex items-start gap-2.5 font-medium text-balance ${failed ? "text-body text-danger-text" : "text-section"}`}>
          {failed && (
            <span className="flex h-[1lh] shrink-0 items-center">
              <Icon name="unreachable" size={20} />
            </span>
          )}
          {title}
        </h2>
        {body && <p className="text-pretty text-text-muted">{body}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-3">{children}</div>}
    </section>
  );
}

// Rows at their real height while the server answers, so nothing jumps when they arrive. Shown only once a wait
// outlasts a blink.
function SkeletonRows() {
  return (
    <ul aria-hidden="true" data-slot="skeleton" className={`${GROUP} late-appear max-w-190`}>
      {[0, 1, 2].map((i) => (
        <li key={i} className={ROW}>
          <span className="size-11 shrink-0 rounded-tile bg-fill" />
          <span className="flex flex-1 flex-col gap-2.5">
            <span className="h-3.5 w-2/5 rounded-full bg-fill" />
            <span className="h-3 w-1/4 rounded-full bg-fill" />
          </span>
        </li>
      ))}
    </ul>
  );
}

// Until the server answers, a screen shows the shape of what is coming (rows, unless it says otherwise) rather than
// an empty state that may be untrue.
export function Loading({ shape = <SkeletonRows /> }: { shape?: ReactNode }) {
  const { t } = useLang();
  return (
    <div className="flex flex-col">
      <p role="status" className="sr-only">
        {t("state.loading")}
      </p>
      {shape}
    </div>
  );
}

// The screen could not reach the app's own server: the heading says what failed, one muted line says what to check,
// and the button tries again.
export function Unreachable({ title, retry }: { title: string; retry: () => unknown }) {
  const { t } = useLang();
  return (
    <Empty title={title} body={t("state.failed.why")} failed>
      <Button onClick={async () => void (await retry())} pendingAnnouncement={t("action.pending")} className={PRIMARY}>
        {t("state.retry")}
      </Button>
    </Empty>
  );
}
