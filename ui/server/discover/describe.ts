// What a person typed in "Follow a company" when it is not a link: one company's name, or a description of the
// companies they want ("fintech companies", "Saudi banks"). The AI the person chose for scoring reads it once and names
// the company, or the companies in Saudi Arabia that fit, each with its website as far as it knows and why it fits. The
// AI never gives a careers link: discovery finds each careers page from the name, starting at that website.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { batchRunnerFor, isInstalled, type Runtime, type ScoringChoice } from "../scoring/runtimes.ts";
import { answerObject, Stop, type BatchRunner } from "../scoring/score.ts";
import { nameKey } from "../text.ts";

// A company the AI named. `site` is a bare host ("lendo.sa"), or null when the AI did not know it.
export type Fit = { name: string; site: string | null; why: string };
// `one`: the text names one company. `many`: it describes several, best fit first.
export type Reading = { kind: "one"; company: Fit } | { kind: "many"; companies: Fit[] };

export type Describer = (query: string, choice: ScoringChoice) => Promise<Reading>;

export const MAX_FITS = 12;

export const READING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "companies"],
  properties: {
    kind: { type: "string", enum: ["one", "many"] },
    companies: {
      type: "array",
      maxItems: MAX_FITS,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "website", "reason"],
        properties: { name: { type: "string" }, website: { type: "string" }, reason: { type: "string" } },
      },
    },
  },
} as const;

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

// The host of what the AI wrote as a website ("https://www.lendo.sa/en", "lendo.sa"), or null when it is none.
export function siteOf(website: string): string | null {
  const text = website.trim();
  if (!text) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(withScheme)) return null;
  const host = new URL(withScheme).hostname.toLowerCase().replace(/^www\./, "");
  return HOST.test(host) ? host : null;
}

const text = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

// The answer as a Reading. An answer that names no company, or says "one" and names several, is unreadable.
export function readingOf(answer: unknown): Reading {
  const { kind, companies } = answerObject(answer);
  if (kind !== "one" && kind !== "many") throw new Stop("parse", "the answer does not say one or many");
  if (!Array.isArray(companies)) throw new Stop("parse", "the answer has no companies list");
  const seen = new Set<string>();
  const fits: Fit[] = [];
  for (const c of companies as unknown[]) {
    const o = typeof c === "object" && c !== null ? (c as Record<string, unknown>) : {};
    const name = text(o.name);
    if (!name || seen.has(nameKey(name))) continue;
    seen.add(nameKey(name));
    fits.push({ name, site: siteOf(text(o.website)), why: text(o.reason) });
  }
  if (kind === "one") {
    if (fits.length !== 1) throw new Stop("parse", `the answer says one company and names ${fits.length}`);
    return { kind, company: fits[0]! };
  }
  return { kind, companies: fits.slice(0, MAX_FITS) };
}

const PROMPT = readFileSync(join(import.meta.dir, "describe_prompt.md"), "utf8");

// The describer that runs the AI the person chose for scoring, through the same tool-free call scoring makes.
export function liveDescriber(
  runner: (choice: ScoringChoice) => BatchRunner = (c) => batchRunnerFor(c.runtime),
  installed: (r: Runtime) => boolean = isInstalled,
): Describer {
  return async (query, choice) => {
    if (!installed(choice.runtime)) throw new Stop("not_installed", `${choice.runtime} is not installed`);
    const { answer } = await runner(choice)({ system: PROMPT, input: JSON.stringify({ text: query }), schema: READING_SCHEMA, model: choice.model, effort: choice.effort });
    return readingOf(answer);
  };
}
