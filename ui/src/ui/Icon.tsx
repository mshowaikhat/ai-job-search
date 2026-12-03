import { ICON_PATHS, type IconName } from "./icon-paths.ts";

export type { IconName };

// Icons that point along the reading direction flip in Arabic. Everything else (checks, clocks, search, the gear)
// stays as drawn.
const MIRRORED: ReadonlySet<IconName> = new Set(["arrow-left", "arrow-right", "arrow-square-out", "arrow-u-up-left", "arrows-split", "caret-left", "caret-right"]);

// The one glyph for "look for new jobs now": the Find button, "Look again", and the empty states that offer the same
// action. To try another, add its Phosphor name to scripts/icons.ts, run `bun run icons`, and change this one word.
export const FIND_ICON: IconName = "tray-arrow-down";

// Phosphor's light weight is a 12-unit line on a 256 grid, which is 0.75 px at 16 px and 0.56 px at 12 px: every line
// lands as grey smear on a screen that is not 2x. Below this size the line is grown to one CSS px (the regular weight
// is 16 units, exactly 1 px at 16 px), so it is a whole device pixel at 1x and 2x. A "-fill" icon is solid and keeps
// its shape. Chrome already snaps the svg's box to the pixel grid, so position needs no help.
const LIGHT_UNITS = 12;
export function strokeGrow(name: IconName, size: number): number {
  return name.endsWith("-fill") ? 0 : Math.max(0, 256 / size - LIGHT_UNITS);
}

// One Phosphor icon (light weight, grown to a 1 px line when small; a "-fill" name is the solid one), sized in px and
// coloured by the text around it.
export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  const grow = strokeGrow(name, size);
  return (
    <svg
      className={className ? `ic ${className}` : "ic"}
      width={size}
      height={size}
      viewBox="0 0 256 256"
      aria-hidden="true"
      data-mirror={MIRRORED.has(name) ? "" : undefined}
      stroke={grow ? "currentColor" : undefined}
      strokeWidth={grow || undefined}
      strokeLinejoin={grow ? "round" : undefined}
    >
      {ICON_PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
