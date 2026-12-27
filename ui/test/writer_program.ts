// Another program that writes to the same jobs file without a pause, for two_writers.test.ts:
// `bun test/writer_program.ts <db> <ms>` opens the file again and again, changes one job each time as a check does, and
// prints { writes, errors } once its time is up.
import { open, setStatus, upsertJob } from "../server/db/index.ts";

const [, , path, ms] = process.argv;
const end = Date.now() + Number(ms);
const errors: string[] = [];
let writes = 0;
console.log("ready");
while (Date.now() < end) {
  try {
    const store = open(path!);
    try {
      for (let i = 0; i < 20; i++) {
        const { id } = upsertJob(store, { source: "other", url: `https://jobs.example.com/other/${i}`, title: `Other ${i}`, company: "Example Co", location: "Riyadh" });
        setStatus(store, id, "saved");
        setStatus(store, id, "new");
        writes += 3;
      }
    } finally {
      store.db.close();
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
}
console.log(JSON.stringify({ writes, errors }));
