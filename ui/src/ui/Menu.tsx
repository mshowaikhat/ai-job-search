import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { Icon, type IconName } from "./Icon.tsx";

export type MenuAction = { id: string; label: string; icon?: IconName; onSelect: () => void } | "separator";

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
        {actions.map((a, i) =>
          a === "separator" ? (
            <MenuSeparator key={`sep-${i}`} className="menu-sep" />
          ) : (
            <MenuItem key={a.id} value={a.id} onSelect={a.onSelect} className="menu-item" data-action={a.id}>
              {a.icon && <Icon name={a.icon} size={17} />}
              {a.label}
            </MenuItem>
          ),
        )}
      </MenuContent>
    </Menu>
  );
}
