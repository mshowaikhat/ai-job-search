import type { MouseEvent, ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { GlassLayer, type GlassOptics } from "@/components/liquid-glass/glass-layer";
import { SOLID_GLASS, useMedia } from "../lib/media.ts";

// The round glass controls that float beside a phone's screen title: Liquid Glass UI's layer on a 48px circle, as its
// GlassButton builds it, tuned quieter. GlassButton passes no optics, and at its own strength the circle cast a wide
// soft shadow and mirrored the accent around its rim, a halo beside a calm title. Here the shadow stays a small
// ambient one close under the edge, and the rim mirrors nothing. The glass does not swell: pressed, the kit lit the
// whole circle into a glowing orb in dark (measured); a press answers with the app's own small scale instead.
const OPTICS: GlassOptics = { shadow: 0.3, shadowSoftness: 0.4, shadowOffset: 0.3, fresnel: 0.35, rim: 0.6, reflection: 0.6, caustic: 0, mirror: 0 };
const ROUND = "relative inline-flex size-12 shrink-0 items-center justify-center rounded-full outline-offset-2 select-none pressable";
// Before the first glass frame, and for good without WebGL2: the CSS glass of the bars, an inner light edge and a
// small ambient shadow.
const GLASS = "glass-control text-text aria-[current=page]:text-accent-text";
const SOLID =
  "border border-border-strong bg-surface-raised text-text aria-[current=page]:text-accent-text forced-colors:aria-[current=page]:outline-2 forced-colors:aria-[current=page]:outline-[Highlight]";

export function GlassIconLink({
  href,
  label,
  current = false,
  onClick,
  children,
}: {
  href: string;
  label: string;
  current?: boolean;
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
  children: ReactNode;
}) {
  const solid = useMedia(SOLID_GLASS);
  return (
    <a
      href={href}
      aria-label={label}
      aria-current={current ? "page" : undefined}
      data-glass-host={solid ? undefined : ""}
      onClick={onClick}
      className={`${ROUND} ${solid ? SOLID : GLASS}`}
    >
      {!solid && <GlassLayer tint={0.6} pull={false} swell={false} optics={OPTICS} />}
      {children}
    </a>
  );
}

// `onClick` may return a Promise: the button stays pending, and says so to a screen reader, until it settles.
// `action` names it for scripts/shots.ts. `working` marks a check running from anywhere, not only this press.
export function GlassIconButton({
  label,
  pending,
  action,
  popup,
  working = false,
  onClick,
  children,
}: {
  label: string;
  pending?: string;
  action?: string;
  // Set when it opens a dialog, as a DialogTrigger would say.
  popup?: "dialog";
  working?: boolean;
  onClick: () => Promise<unknown>;
  children: ReactNode;
}) {
  const solid = useMedia(SOLID_GLASS);
  return (
    <Button
      aria-label={label}
      aria-haspopup={popup}
      data-action={action}
      data-working={working ? "" : undefined}
      data-glass-host={solid ? undefined : ""}
      pendingAnnouncement={pending}
      onClick={onClick}
      className={`${ROUND} ${solid ? SOLID : GLASS}`}
    >
      {!solid && <GlassLayer tint={0.6} pull={false} swell={false} optics={OPTICS} />}
      {children}
    </Button>
  );
}
