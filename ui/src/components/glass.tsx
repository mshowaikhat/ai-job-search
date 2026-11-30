import type { MouseEvent, ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { SOLID_GLASS, useMedia } from "../lib/media.ts";

// The round glass controls that float beside a phone's screen title.
const ROUND = "inline-flex size-12 items-center justify-center rounded-full";
// Before the first glass frame, and for good without WebGL2, GlassButton shows its own CSS glass.
// The `!` classes beat its `lg` size (padding, 18px icon), which the 48px circle replaces, and its own focus ring,
// which the app's focus outline replaces.
const GLASS = "!px-0 [&_svg]:!size-[22px] focus-visible:!ring-0 focus-visible:!ring-offset-0 aria-[current=page]:!text-accent-text";
const SOLID =
  "border border-border-strong bg-surface-raised text-text aria-[current=page]:text-accent-text forced-colors:aria-[current=page]:outline-2 forced-colors:aria-[current=page]:outline-[Highlight]";

export function GlassIconLink({
  href,
  label,
  current,
  onClick,
  children,
}: {
  href: string;
  label: string;
  current: boolean;
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
  children: ReactNode;
}) {
  const solid = useMedia(SOLID_GLASS);
  const link = (look: string) => (
    <a href={href} aria-label={label} aria-current={current ? "page" : undefined} onClick={onClick} className={`${ROUND} ${look}`}>
      {children}
    </a>
  );
  if (solid) return link(SOLID);
  return (
    <GlassButton asChild size="lg" pull={false} className={GLASS}>
      {link("")}
    </GlassButton>
  );
}

// `onClick` may return a Promise: the button stays pending, and says so to a screen reader, until it settles.
// `action` names it for scripts/shots.ts.
export function GlassIconButton({
  label,
  pending,
  action,
  popup,
  onClick,
  children,
}: {
  label: string;
  pending?: string;
  action?: string;
  // Set when it opens a dialog, as a DialogTrigger would say.
  popup?: "dialog";
  onClick: () => Promise<unknown>;
  children: ReactNode;
}) {
  const solid = useMedia(SOLID_GLASS);
  if (solid) {
    return (
      <Button aria-label={label} aria-haspopup={popup} data-action={action} pendingAnnouncement={pending} onClick={onClick} className={`${ROUND} ${SOLID} data-pending:opacity-70`}>
        {children}
      </Button>
    );
  }
  return (
    <GlassButton aria-label={label} aria-haspopup={popup} data-action={action} pendingAnnouncement={pending} onClick={onClick} size="lg" pull={false} className={`${ROUND} ${GLASS} data-pending:opacity-70`}>
      {children}
    </GlassButton>
  );
}
