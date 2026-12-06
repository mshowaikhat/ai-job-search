// The doors the rules leave open (doors.ts `Undecided`), put to the AI the person chose for scoring once per followed
// company, when it is followed or its link changes, never on a check. Only the candidates go: each address with its
// sentence, each link with its words and its page's title, never a page. The verdicts are stored with the company's
// source (db company_sources.door_verdicts) and every later discovery of the company reads them; a candidate with no
// verdict is no door. With no AI chosen, or when the AI stops, the open candidates are dropped.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { batchRunnerFor, isInstalled, scoringProblem, type Runtime, type ScoringChoice } from "../scoring/runtimes.ts";
import { answerObject, Stop, type BatchRunner, type ScoringProblem } from "../scoring/score.ts";
import type { Discovery } from "./discover.ts";
import type { Door, Undecided } from "./doors.ts";

// Each candidate's address (its door's url) and whether the AI said it is a door.
export type DoorVerdicts = Record<string, boolean>;

// Asks about the candidates of one company. Injected everywhere, so tests use a fake and never call a model.
export type DoorJudge = (input: { company: string; candidates: readonly Undecided[] }, choice: ScoringChoice) => Promise<DoorVerdicts>;

// The doors a discovery found, with the open candidates the verdicts make doors.
export function judgedDoors(found: Pick<Discovery, "doors" | "undecided">, verdicts: DoorVerdicts): Door[] {
  const doors = found.doors ?? [];
  const yes = (found.undecided ?? []).filter((u) => verdicts[u.url] === true && !doors.some((d) => d.url === u.url));
  return [...doors, ...yes.map(({ program, how, url, label }) => ({ program, how, url, label }))];
}

export type Judged = { doors: Door[]; verdicts: DoorVerdicts; problem?: ScoringProblem };

// At follow or relink time: the open candidates put to the AI in one call, when there are any and an AI is chosen. A
// failed call leaves them out and the company is followed all the same.
export async function judgeOnce(company: string, found: Pick<Discovery, "doors" | "undecided">, choice: ScoringChoice | null, judge: DoorJudge): Promise<Judged> {
  const candidates = found.undecided ?? [];
  if (candidates.length === 0 || choice === null) return { doors: judgedDoors(found, {}), verdicts: {} };
  try {
    const verdicts = await judge({ company, candidates }, choice);
    return { doors: judgedDoors(found, verdicts), verdicts };
  } catch (err) {
    const problem = err instanceof Stop ? err.problem : scoringProblem(err instanceof Error ? err.message : String(err));
    return { doors: judgedDoors(found, {}), verdicts: {}, problem };
  }
}

const PROMPT = readFileSync(join(import.meta.dir, "doors_prompt.md"), "utf8");
// The answer: a yes or no for each candidate, by its id.
export const DOORS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["doors"],
  properties: {
    doors: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["id", "door"], properties: { id: { type: "integer" }, door: { type: "boolean" } } },
    },
  },
} as const;

// The judge that runs the AI the user chose for scoring, through the same tool-free call scoring makes (runtimes.ts):
// the instructions as the system prompt and the candidates inline, numbered from 1. A candidate the answer leaves out is
// no door.
export function liveJudge(
  runner: (choice: ScoringChoice) => BatchRunner = (c) => batchRunnerFor(c.runtime),
  installed: (r: Runtime) => boolean = isInstalled,
): DoorJudge {
  return async ({ company, candidates }, choice) => {
    if (!installed(choice.runtime)) throw new Error(`${choice.runtime} is not installed`);
    const input = {
      company,
      candidates: candidates.map((c, i) => ({ id: i + 1, kind: c.how === "mailbox" ? "address" : "link", url: c.url, label: c.label, context: c.context })),
    };
    const { answer } = await runner(choice)({ system: PROMPT, input: JSON.stringify(input), schema: DOORS_SCHEMA, model: choice.model, effort: choice.effort });
    const doors = answerObject(answer).doors;
    if (!Array.isArray(doors)) throw new Stop("parse", "the answer has no doors list");
    const verdicts: DoorVerdicts = Object.fromEntries(candidates.map((c) => [c.url, false]));
    for (const d of doors) {
      const c = typeof d?.id === "number" ? candidates[d.id - 1] : undefined;
      if (c) verdicts[c.url] = d.door === true;
    }
    return verdicts;
  };
}
