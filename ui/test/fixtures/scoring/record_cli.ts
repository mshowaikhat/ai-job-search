// A stand-in for claude or opencode, compiled to an executable of that name (as the real CLIs are: an npm .cmd shim
// cannot take the JSON Schema argument on Windows), that records how it was started
// (argv, working folder, stdin and the opencode config) to RECORD_TO, and answers RECORD_ANSWER (a JSON object) the way
// the real CLI prints a tool-free answer.
import { writeFileSync } from "node:fs";
import { basename } from "node:path";

const name = basename(process.execPath).replace(/\.exe$/i, "");
const argv = process.argv.slice(2);
const stdin = await new Response(Bun.stdin.stream()).text();
writeFileSync(process.env.RECORD_TO!, JSON.stringify({ argv, cwd: process.cwd(), stdin, config: process.env.OPENCODE_CONFIG_CONTENT ?? null }));
const answer: unknown = JSON.parse(process.env.RECORD_ANSWER!);
if (name === "claude") {
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, total_cost_usd: 0, modelUsage: {} }));
} else {
  const s = "ses_record";
  console.log(JSON.stringify({ type: "step_start", sessionID: s, part: { type: "step-start" } }));
  console.log(JSON.stringify({ type: "text", sessionID: s, part: { type: "text", text: JSON.stringify(answer) } }));
  console.log(JSON.stringify({ type: "step_finish", sessionID: s, part: { type: "step-finish", cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } }));
}
