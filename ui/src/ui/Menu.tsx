import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { Icon, type IconName } from "./Icon.tsx";

export type MenuAction = { id: string; label: string; icon?: IconName; onSelect: () => void } | "separator";

function Items({ actions }: { actions: readonly MenuAction[] }) {
  return actions.map((a, i) =>
    a === "separator" ? (
      <MenuSeparator key={`sep-${i}`} className="menu-sep" />
    ) : (
      <MenuItem key={a.id} value={a.id} onSelect={a.onSelect} className="menu-item" data-action={a.id}>
        {a.icon && <Icon name={a.icon} size={17} />}
        {a.label}
      </MenuItem>
    ),
  );
}

// The "..." menu: a quiet icon button that opens a list of actions. `label` names the button for screen readers.
export function ActionMenu({ label, actions, icon = "dots-three", className = "", align = "end" }: {
  label: string; actions: readonly MenuAction[]; icon?: IconName; className?: string; align?: "start" | "end";
}) {
  return (
    <Menu>
      <MenuTrigger aria-label={label} className={`icon-btn ${className}`} data-menu-trigger="">
        <Icon name={icon} size={20} />
      </MenuTrigger>
      <MenuContent side="bottom" align={align} sideOffset={6} collisionPadding={12} className="menu">
        <Items actions={actions} />
      </MenuContent>
    </Menu>
  );
}

// A button with words that opens a short list of choices, for an action that needs one more answer ("Close", then
// how it ended). `side` is where the list opens.
export function MenuButton({ children, actions, side = "top", ...rest }: { children: string; actions: readonly MenuAction[]; side?: "top" | "bottom"; "data-action"?: string }) {
  return (
    <Menu>
      <MenuTrigger {...rest} className="btn" data-menu-trigger="">
        {children}
        <Icon name="caret-down" size={14} className="btn-caret" />
      </MenuTrigger>
      <MenuContent side={side} align="start" sideOffset={6} collisionPadding={12} className="menu">
        <Items actions={actions} />
      </MenuContent>
    </Menu>
  );
}
