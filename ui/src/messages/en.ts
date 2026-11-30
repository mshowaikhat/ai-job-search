export const en = {
  "nav.label": "Sections",
  "lang.switch": "العربية",
  "inbox.title": "Inbox",
  "inbox.empty.title": "Nothing new yet",
  "inbox.empty.body": "New jobs show up here after each refresh.",
  "tracker.title": "Tracker",
  "tracker.empty.title": "No applications yet",
  "tracker.empty.body": "Jobs you apply to show up here, from draft to offer.",
  "companies.title": "Companies",
  "companies.empty.title": "You don't follow any companies yet",
  "companies.empty.body": "Follow a company to check its jobs on every refresh.",
  "less.title": "Less of this",
  "less.empty.title": "Nothing to show less of yet",
  "less.empty.body": "The jobs you pass on help suggest what to show less of.",
  "settings.title": "Settings",
  "settings.empty.title": "Nothing to set yet",
  "settings.empty.body": "Your schedule and filters will live here.",
} as const;

export type MessageKey = keyof typeof en;
export type Messages = Record<MessageKey, string>;
