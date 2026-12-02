import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon.tsx";

// What a view says when it has nothing to list, is waiting, or failed: a title, one plain sentence, and the next
// step as buttons. An error shows its mark in the danger colour, with words, never colour alone.
export function State({ title, body, tone = "plain", icon, children }: { title: string; body?: string; tone?: "plain" | "error"; icon?: IconName; children?: ReactNode }) {
  const mark = icon ?? (tone === "error" ? "warning-circle" : undefined);
  return (
    <div className="state" data-tone={tone} role={tone === "error" ? "alert" : undefined}>
      <h2 className="state-title">
        {mark && <Icon name={mark} size={22} />}
        {title}
      </h2>
      {body && <p className="state-body">{body}</p>}
      {children && <div className="state-actions">{children}</div>}
    </div>
  );
}

// A grey bar the size of the text that is coming.
export function Skeleton({ width, height = 12 }: { width: number | string; height?: number }) {
  return <span className="skeleton" aria-hidden="true" style={{ display: "block", inlineSize: width, blockSize: height }} />;
}
