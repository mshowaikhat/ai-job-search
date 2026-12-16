// Every message, by language. Each screen owns one file per language (en/<screen>.ts and ar/<screen>.ts), so two
// people adding words to different screens never edit the same file. The Arabic file is typed by the English one:
// a key missing from either fails the type check.
import { companies as arCompanies } from "./ar/companies.ts";
import { cv as arCv } from "./ar/cv.ts";
import { inbox as arInbox } from "./ar/inbox.ts";
import { preferences as arPreferences } from "./ar/preferences.ts";
import { settings as arSettings } from "./ar/settings.ts";
import { shell as arShell } from "./ar/shell.ts";
import { tracker as arTracker } from "./ar/tracker.ts";
import { companies } from "./en/companies.ts";
import { cv } from "./en/cv.ts";
import { inbox } from "./en/inbox.ts";
import { preferences } from "./en/preferences.ts";
import { settings } from "./en/settings.ts";
import { shell } from "./en/shell.ts";
import { tracker } from "./en/tracker.ts";

const en = { ...shell, ...inbox, ...tracker, ...companies, ...preferences, ...settings, ...cv };
export type MessageKey = keyof typeof en;
export type Messages = Record<MessageKey, string>;

const ar: Messages = { ...arShell, ...arInbox, ...arTracker, ...arCompanies, ...arPreferences, ...arSettings, ...arCv };

export const MESSAGES: Record<"en" | "ar", Messages> = { en, ar };
