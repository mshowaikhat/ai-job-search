// A Telegram channel checked before it is added (telegram-search `check`): whether the app can read it at all, and how
// its newest posts turn into jobs. Settings and `bun run app telegram` add through it.
import { cliRunner } from "./enrich.ts";
import { TELEGRAM_CHANNEL } from "./prefs.ts";

// What `check --format json` prints, as the app uses it.
export type ChannelCheck = {
  channel: string;
  // not_public: no public preview page (a group, a private channel), so it can never be read; error: the read failed.
  status: "ok" | "not_public" | "error";
  error: string | null;
  title: string | null;
  posts: number;
  recent: number;
  jobs: number;
  applyLink: number;
  withCompany: number;
  withRole: number;
  kindOnly: number;
  pictureOnly: number;
  dropped: Record<string, number>;
  samples: { title: string; company: string | null; host: string }[];
};

export type CheckChannel = (channel: string) => Promise<ChannelCheck>;

// A channel's name from what a person types: a username, with an @, or a t.me link. Null when it is none.
export function channelName(input: string): string | null {
  const name = input.trim().replace(/^@|^(https?:\/\/)?(www\.)?(t|telegram)\.me\/(s\/)?/i, "").replace(/[/?#].*$/, "");
  return TELEGRAM_CHANNEL.test(name) ? name : null;
}

export function liveChannelCheck(root: string): CheckChannel {
  const run = cliRunner(root, 90);
  return async (channel) => {
    const { code, stdout, stderr } = await run("telegram-search", ["check", channel, "--format", "json"]);
    if (code !== 0) throw new Error(stderr.trim() || `telegram-search check exited ${code}`);
    return JSON.parse(stdout) as ChannelCheck;
  };
}

// The report in plain lines, for the agent's command.
export function checkLines(r: ChannelCheck): string[] {
  if (r.status === "not_public") return [`${r.channel}: cannot be read: Telegram shows no public page for it (a group or a private channel)`];
  if (r.status === "error") return [`${r.channel}: could not be read this time (${r.error ?? "no answer"})`];
  const drops = Object.entries(r.dropped).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ");
  return [
    `${r.channel}${r.title ? ` (${r.title})` : ""}: ${r.posts} posts read, ${r.recent} from the last 14 days, ${r.jobs} jobs`,
    `${r.applyLink} with an apply link, ${r.withCompany} name a company, ${r.withRole} name a role, ${r.kindOnly} titled only by the kind of offer, ${r.pictureOnly} pictures with no words`,
    `no job from: ${drops || "none"}`,
    ...r.samples.map((s) => `  ${s.title} | ${s.company ?? "-"} | ${s.host}`),
  ];
}
