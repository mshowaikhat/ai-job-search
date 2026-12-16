// telegram-search over a channel's recorded preview pages (the TELEGRAM_CORPUS folder: the .html pages saved from
// t.me/s/<channel> and its ?before= pages; the channel is the one most of the pages' posts name). It never reaches
// Telegram. Skipped without TELEGRAM_CORPUS, which is private data: only the counts below are kept here, measured on
// the recording of 2026-12-16 (300 posts).
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePage, type ChannelMessage } from "../../.agents/skills/telegram-search/cli/src/message.ts";
import { isApplyLink, isPing, toResults } from "../../.agents/skills/telegram-search/cli/src/results.ts";
import { checkChannel, reportLines } from "../../.agents/skills/telegram-search/cli/src/commands/check.ts";

const CORPUS = process.env.TELEGRAM_CORPUS;

// Each saved page with the channel its posts name; a page with none (a group's join page) is left out.
function pages(dir: string): { file: string; html: string; channel: string }[] {
  const all = readdirSync(dir).filter((f) => f.endsWith(".html")).map((file) => {
    const html = readFileSync(join(dir, file), "utf8");
    return { file, html, channel: /data-post="([^"/]+)\//.exec(html)?.[1] ?? "" };
  });
  const counts = new Map<string, number>();
  for (const p of all) if (p.channel) counts.set(p.channel, (counts.get(p.channel) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  return all.filter((p) => p.channel === top);
}

test.skipIf(!CORPUS || !existsSync(CORPUS))("every recorded post parses, and the counts match the recording's", () => {
  const files = pages(CORPUS!);
  const posts = new Map<number, ChannelMessage>();
  let title: string | null = null;
  for (const { html, channel } of files) {
    const page = parsePage(html, channel);
    title ??= page.title;
    for (const m of page.messages) posts.set(m.id, m);
  }
  const all = [...posts.values()];
  const applyLinks = (m: ChannelMessage) => m.links.filter((l) => isApplyLink(l, m.lines[l.line] ?? ""));
  const count = (test: (m: ChannelMessage) => boolean) => all.filter(test).length;
  expect({
    files: files.length,
    posts: all.length,
    first: Math.min(...all.map((m) => m.id)),
    last: Math.max(...all.map((m) => m.id)),
    dated: count((m) => m.date !== null),
    onePicture: count((m) => m.photos === 1),
    edited: count((m) => m.edited),
    replies: count((m) => m.replyTo !== null),
    // 18 say only "Updated"; one says "Updated: " and a note, with no link of its own.
    pings: count(isPing),
    forwards: count((m) => m.forwardedFrom !== null),
    service: count((m) => m.service),
    noText: count((m) => m.lines.length === 0),
    severalLinks: count((m) => m.links.length > 1),
    // Counted as the plan does: a pin's link to the channel and a bare link to another channel are no link to apply.
    noLink: count((m) => m.links.length === 0 || m.service || m.links.every((l) => /^https:\/\/t\.me\//.test(l.url))),
    // Of the 73 posts with several links, 9 hold one apply link and a "Learn More" about the programme.
    severalApplyLinks: count((m) => applyLinks(m).length > 1),
    // The 27 above, and 6 whose only links are "Learn More".
    noApplyLink: count((m) => applyLinks(m).length === 0),
  }).toEqual({
    files: 15, posts: 300, first: 1203, last: 1513, dated: 300, onePicture: 277, edited: 110, replies: 24, pings: 19, forwards: 4, service: 2,
    noText: 1, severalLinks: 73, noLink: 27, severalApplyLinks: 64, noApplyLink: 33,
  });
  const { results, dropped } = toResults(all, title);
  // The post with no text is a poll, which gives no row (empty); no recorded post is a picture without words.
  expect({ rows: results.length, dropped }).toEqual({ rows: 344, dropped: { service: 2, ping: 19, soon: 7, cross_channel: 1, empty: 1, repeat: 14 } });
  expect(results.filter((r) => r.missing === "picture").length).toBe(0);
  expect(results.every((r) => r.title && r.url.startsWith("http") && r.date)).toBe(true);
});

test.skipIf(!CORPUS || !existsSync(CORPUS))("the check of the recorded channel reads its newest three pages", async () => {
  const files = pages(CORPUS!);
  const channel = files[0]!.channel;
  const byName = new Map(files.map((f) => [f.file, f.html]));
  const read = async (name: string, before?: number) => {
    const html = byName.get(before === undefined ? `${name}.html` : `${name}_before_${before}.html`);
    if (!html) throw new Error(`no recorded page before ${before}`);
    return parsePage(html, name);
  };
  const report = await checkChannel(channel, read, new Date("2026-12-16T12:00:00Z"));
  console.log(reportLines(report).slice(0, 5).join("\n"));
  expect(report.status).toBe("ok");
  expect(report.posts).toBe(60);
  expect(report.jobs).toBeGreaterThan(report.posts / 2);
  expect(report.withRole + report.kindOnly + report.pictureOnly).toBe(report.jobs);
});
