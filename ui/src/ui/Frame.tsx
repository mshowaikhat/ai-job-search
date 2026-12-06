import type { ComponentPropsWithRef, CSSProperties, ReactNode } from "react";
import { Art } from "../art/Art.tsx";
import type { SceneName } from "../art/scenes.ts";
import type { OnePaneView } from "../lib/onePane.ts";

// The frame every screen sits in: the same margins under the bar on every screen, panels inside, and the screen's
// scenery behind them. `cols` is the grid's column template; leave a column empty and put <OpenSpace /> in it to show
// the scenery there. A screen with no `scene` (Settings) has a plain page. `view` is which pane a narrow window shows
// (lib/onePane.ts).
export function Frame({ scene, cols, className = "", view, children }: { scene?: SceneName; cols?: string; className?: string; view?: OnePaneView | null; children: ReactNode }) {
  return (
    <main className={`frame ${className}`} data-view={view ?? undefined} style={cols ? ({ "--frame-cols": cols } as CSSProperties) : undefined}>
      {scene && <Art scene={scene} />}
      {children}
    </main>
  );
}

// A solid surface on the page. All text sits on a panel (or in the bar), never on the scenery.
export function Panel({ className = "", children, ...rest }: ComponentPropsWithRef<"section">) {
  return (
    <section {...rest} className={`panel ${className}`}>
      {children}
    </section>
  );
}

// An empty column that shows the scenery; the scene puts its sun or moon here.
export function OpenSpace() {
  return <div data-art-open="" aria-hidden="true" />;
}
