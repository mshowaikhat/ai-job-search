import type { ReactNode } from "react";

// `filled` is the current-tab variant (HIG tab bars); icons without one stay outlined.
type IconDef = { mirror: boolean; body: ReactNode; filled?: ReactNode };

// `mirror` is true only for icons that encode direction or progression; test/ui_content.test.ts holds the never-mirror list.
export const ICONS = {
  inbox: {
    mirror: false,
    body: (
      <>
        <path d="M3 13l2.5-7.5A2 2 0 0 1 7.4 4h9.2a2 2 0 0 1 1.9 1.5L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        <path d="M3 13h5l1.5 3h5L16 13h5" />
      </>
    ),
    filled: (
      <>
        <path d="M3 13l2.5-7.5A2 2 0 0 1 7.4 4h9.2a2 2 0 0 1 1.9 1.5L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        <path d="M3 13h5l1.5 3h5L16 13h5v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="currentColor" />
      </>
    ),
  },
  tracker: {
    mirror: false,
    body: (
      <>
        <rect x="3" y="4" width="5" height="16" rx="1.5" />
        <rect x="9.5" y="4" width="5" height="11" rx="1.5" />
        <rect x="16" y="4" width="5" height="7" rx="1.5" />
      </>
    ),
    filled: (
      <g fill="currentColor">
        <rect x="3" y="4" width="5" height="16" rx="1.5" />
        <rect x="9.5" y="4" width="5" height="11" rx="1.5" />
        <rect x="16" y="4" width="5" height="7" rx="1.5" />
      </g>
    ),
  },
  companies: {
    mirror: false,
    body: (
      <>
        <path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16" />
        <path d="M16 9h2a2 2 0 0 1 2 2v10M3 21h18M8 7h4M8 11h4M8 15h4" />
      </>
    ),
    filled: (
      <>
        <path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16z" fill="currentColor" />
        <path d="M16 9h2a2 2 0 0 1 2 2v10M3 21h18" />
        <path d="M8 7h4M8 11h4M8 15h4" stroke="var(--color-surface-raised)" />
      </>
    ),
  },
  less: {
    mirror: false,
    body: (
      <>
        <path d="M4 6h13M4 12h8M4 18h4" />
        <path d="M18 10v9m0 0l-3-3m3 3l3-3" />
      </>
    ),
    filled: (
      <>
        <path d="M4 6h13M4 12h8M4 18h4M18 10v6" />
        <path d="M14.5 16h7L18 20z" fill="currentColor" />
      </>
    ),
  },
  settings: {
    mirror: false,
    body: (
      <>
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
    filled: <path fillRule="evenodd" fill="currentColor" d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z" />,
  },
  refresh: {
    mirror: false,
    body: (
      <>
        <path d="M20 11a8 8 0 0 0-14.3-4.4L4 8.5M4 4v4.5h4.5" />
        <path d="M4 13a8 8 0 0 0 14.3 4.4L20 15.5M20 20v-4.5h-4.5" />
      </>
    ),
  },
  close: { mirror: false, body: <path d="M6 6l12 12M18 6L6 18" /> },
  plus: { mirror: false, body: <path d="M12 5v14M5 12h14" /> },
  check: { mirror: false, body: <path d="M5 12.5l4.5 4.5L19 7.5" /> },
  // Opens and closes a section in place: it points down, the same in both directions.
  chevronDown: { mirror: false, body: <path d="M6 9.5l6 6 6-6" /> },
  back: { mirror: true, body: <path d="M15 5l-7 7 7 7" /> },
  external: {
    mirror: true,
    body: (
      <>
        <path d="M14 5h5v5M19 5l-8 8" />
        <path d="M19 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4" />
      </>
    ),
  },
  // Company health, each a ringed shape beside its word: a check for working, a warning triangle for needs a look, a
  // crossed circle for can't reach, a clock for not checked yet (taste review: a plain dot for working read as a bullet).
  working: {
    mirror: false,
    body: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M8 12.4l2.8 2.8L16.2 9.8" />
      </>
    ),
  },
  // Score bands (owner pick C3): the shape carries the band, so it reads without colour. Strong is a full disc with
  // the check cut through it, Worth a look a half-filled disc, Weak an empty ring. None mirrors: they are not directions.
  bandStrong: {
    mirror: false,
    body: (
      <path
        fill="currentColor"
        stroke="none"
        fillRule="evenodd"
        d="M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM6.7 12.9l1.4-1.4l2.4 2.4l5.4-5.4l1.4 1.4l-6.8 6.8z"
      />
    ),
  },
  bandWorth: {
    mirror: false,
    body: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor" stroke="none" />
      </>
    ),
  },
  bandWeak: { mirror: false, body: <circle cx="12" cy="12" r="8" /> },
  warning: {
    mirror: false,
    body: (
      <>
        <path d="M10.3 4.2L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z" />
        <path d="M12 10v3.5M12 17h.01" />
      </>
    ),
  },
  unreachable: {
    mirror: false,
    body: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M9 9l6 6M15 9l-6 6" />
      </>
    ),
  },
  clock: {
    mirror: false,
    body: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5V12l3 2" />
      </>
    ),
  },
  more: {
    mirror: false,
    body: (
      <g fill="currentColor" stroke="none">
        <circle cx="5.5" cy="12" r="1.75" />
        <circle cx="12" cy="12" r="1.75" />
        <circle cx="18.5" cy="12" r="1.75" />
      </g>
    ),
  },
} satisfies Record<string, IconDef>;

export type IconName = keyof typeof ICONS;

// `size` is in px at the standard text size; the icon is drawn in rem, so the text size chosen in Settings scales it
// with the words beside it.
export function Icon({ name, size = 22, filled = false }: { name: IconName; size?: number; filled?: boolean }) {
  const icon: IconDef = ICONS[name];
  const rem = `${size / 16}rem`;
  return (
    <svg
      width={rem}
      height={rem}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-mirror={icon.mirror ? "" : undefined}
    >
      {(filled && icon.filled) || icon.body}
    </svg>
  );
}
