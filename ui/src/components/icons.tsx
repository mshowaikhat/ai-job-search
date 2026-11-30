import type { ReactNode } from "react";

type IconDef = { mirror: boolean; body: ReactNode };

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
  },
  companies: {
    mirror: false,
    body: (
      <>
        <path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16" />
        <path d="M16 9h2a2 2 0 0 1 2 2v10M3 21h18M8 7h4M8 11h4M8 15h4" />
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
  },
  settings: {
    mirror: false,
    body: (
      <>
        <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="8" cy="17" r="2" />
      </>
    ),
  },
  language: {
    mirror: false,
    body: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
      </>
    ),
  },
} satisfies Record<string, IconDef>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  const icon: IconDef = ICONS[name];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-mirror={icon.mirror ? "" : undefined}
    >
      {icon.body}
    </svg>
  );
}
