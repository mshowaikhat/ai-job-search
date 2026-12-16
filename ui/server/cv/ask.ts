// Every AI call behind a tailored CV: one question to Claude Code with a system prompt, a JSON message and the answer's
// schema, through the same runner scoring uses (scoring/runtimes.ts). No tool is given except web search, to research.
import { claudeBatchRunner, isInstalled } from "../scoring/runtimes.ts";
import { answerObject, Stop, type BatchRunner, type Usage } from "../scoring/score.ts";

// Writing a CV is worth the strongest model. The chat uses this faster one until Settings names another.
export const CV_MODEL = "claude-opus-5-5";
export const CHAT_MODEL = "sonnet";
// The model the chat uses, as Settings keeps it.
export type CvChatChoice = { model: string; effort: string | null };
export const DEFAULT_CHAT: CvChatChoice = { model: CHAT_MODEL, effort: null };

// Asks once. A fake in tests, which must never call a model.
export type CvAsk = BatchRunner;
export type Obj = Record<string, unknown>;

export const liveCvAsk = (runner: BatchRunner = claudeBatchRunner(), installed = () => isInstalled("claude")): CvAsk => async (call) => {
  if (!installed()) throw new Stop("not_installed", "claude is not installed");
  return runner(call);
};

export async function askJson(ask: CvAsk, { effort = null, ...call }: { system: string; input: Obj; schema: object; model?: string; effort?: string | null; tools?: string[] }): Promise<{ answer: Obj; usage: Usage }> {
  const { answer, usage } = await ask({ ...call, input: JSON.stringify(call.input), model: call.model ?? CV_MODEL, effort });
  return { answer: answerObject(answer), usage };
}

// ---------- JSON Schema, in short ----------
const about = (description?: string) => (description ? { description } : {});
export const text = (description?: string) => ({ type: "string", ...about(description) });
export const oneOf = (values: readonly string[], description?: string) => ({ type: "string", enum: values, ...about(description) });
export const list = (items: object, description?: string) => ({ type: "array", items, ...about(description) });
export const object = (properties: Record<string, object>, description?: string) => ({
  type: "object", additionalProperties: false, required: Object.keys(properties), properties, ...about(description),
});

// ---------- Reading an answer, which is checked again here whatever the schema asked for ----------
export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
export const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
export const unreadable = (what: string) => new Stop("parse", what);
