import { ICON_PATHS, type IconName } from "./icon-paths.ts";

export type { IconName };

// Icons that point along the reading direction flip in Arabic. Everything else (checks, clocks, search, the gear)
// stays as drawn.
const MIRRORED: ReadonlySet<IconName> = new Set(["arrow-left", "arrow-right", "arrow-square-out", "arrow-u-up-left", "arrows-split", "caret-left", "caret-right"]);

// One Phosphor icon (light weight; a "-fill" name is the solid one), sized in px and coloured by the text around it.
export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={className ? `ic ${className}` : "ic"} width={size} height={size} viewBox="0 0 256 256" aria-hidden="true" data-mirror={MIRRORED.has(name) ? "" : undefined}>
      {ICON_PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
