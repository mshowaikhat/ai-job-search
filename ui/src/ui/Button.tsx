import type { ComponentPropsWithRef, ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { Icon, type IconName } from "./Icon.tsx";

type Native = Omit<ComponentPropsWithRef<"button">, "onClick" | "children">;

type ButtonProps = Native & {
  onClick: () => void;
  variant?: "outline" | "primary";
  size?: "md" | "sm";
  icon?: IconName;
  // While true the button shows `busyLabel` and a turning mark, keeps its width, and does not press.
  busy?: boolean;
  busyLabel?: string;
  children: string;
};

// The app's button. Outline for most actions, primary for the one main action of a view.
export function Button({ onClick, variant = "outline", size = "md", icon, busy = false, busyLabel, className = "", children, ...rest }: ButtonProps) {
  const cls = `btn${variant === "primary" ? " btn-primary" : ""}${size === "sm" ? " btn-sm" : ""} ${className}`;
  // 16 in both: the size Phosphor draws on (one grid unit is 1/16 px), and even, so it centres in a small button.
  const mark = 16;
  return (
    <button type="button" {...rest} className={cls} aria-disabled={busy || undefined} data-busy={busy || undefined} onClick={() => !busy && onClick()}>
      {busy ? <Icon name="circle-notch" size={mark} className="spin" /> : icon ? <Icon name={icon} size={mark} /> : null}
      {busyLabel === undefined ? (
        children
      ) : (
        <span className="swap">
          <span aria-hidden={busy}>{children}</span>
          <span aria-hidden={!busy}>{busyLabel}</span>
        </span>
      )}
    </button>
  );
}

// A link drawn as a quiet text button, for the secondary way out of a view ("Open posting").
export function TextLink({ href, icon, children, ...rest }: Omit<ComponentPropsWithRef<"a">, "children"> & { href: string; icon?: IconName; children: string }) {
  return (
    <a {...rest} href={href} className="text-btn">
      {children}
      {icon && <Icon name={icon} size={16} />}
    </a>
  );
}

// A small tip beside a control that has no words of its own.
export function Tip({ label, side = "bottom", children }: { label: string; side?: "top" | "bottom"; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} sideOffset={8} className="tooltip">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

type IconButtonProps = Native & { onClick: () => void; icon: IconName; label: string; name?: string; size?: number; tip?: "top" | "bottom" | false };

// An icon alone: `label` names it for screen readers and shows as a tip on hover and focus. `name`, on a row's
// button, is the fuller name a screen reader hears (`label`, then the row: common.forItem).
export function IconButton({ onClick, icon, label, name, size = 18, tip = "bottom", className = "", ...rest }: IconButtonProps) {
  const button = (
    <button type="button" {...rest} aria-label={name ?? label} className={`icon-btn ${className}`} onClick={onClick}>
      <Icon name={icon} size={size} />
    </button>
  );
  return tip ? (
    <Tip label={label} side={tip}>
      {button}
    </Tip>
  ) : (
    button
  );
}
