import type { MouseEvent, ReactNode } from "react";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { SOLID_GLASS, useMedia } from "../lib/media.ts";

const ICON_LINK = "inline-flex size-12 items-center justify-center rounded-full";
// Before the first glass frame, and for good without WebGL2, GlassButton shows its own CSS glass.
// The `!` classes beat its `lg` size (padding, 18px icon), which the 48px circle replaces.
const GLASS_ICON = "!px-0 [&_svg]:!size-[22px]";
const SOLID_ICON = "border border-border-strong bg-surface text-text shadow-pill";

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
    <a href={href} aria-label={label} aria-current={current ? "page" : undefined} onClick={onClick} className={`${ICON_LINK} ${look}`}>
      {children}
    </a>
  );
  if (solid) return link(SOLID_ICON);
  return (
    <GlassButton asChild size="lg" className={GLASS_ICON}>
      {link("")}
    </GlassButton>
  );
}
