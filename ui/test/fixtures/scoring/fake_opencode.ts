// A stand-in for opencode 1.19.6. `run` prints the recorded events of
// FAKE_OPENCODE_RUN; `export <id>` prints FAKE_OPENCODE_EXPORTS/opencode-export-<id>.json,
// or fails as opencode does for a session it does not have.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [command, id] = process.argv.slice(2);
if (command === "run") process.stdout.write(readFileSync(process.env.FAKE_OPENCODE_RUN!, "utf8"));
else if (command === "export") {
  console.error(`Exporting session: ${id}`);
  const file = join(process.env.FAKE_OPENCODE_EXPORTS!, `opencode-export-${id}.json`);
  if (existsSync(file)) process.stdout.write(readFileSync(file, "utf8"));
  else {
    console.error(`Error: Session not found: ${id}`);
    process.exit(1);
  }
} else process.exit(2);
