// A posting's text as the page shows it: paragraphs, and the "- " or "* " lists that postings write in plain text
// drawn as real lists, so no line starts with a stray dash (taste review: markdown markers shown as typed). A short
// line that opens a block and has more under it ("About the role", "What you will do:") is the posting's own sub-head,
// set apart from the reading text (taste review: the sub-heads were muted like the body, so they vanished).
export type PostingBlock = { kind: "heading"; text: string } | { kind: "text"; text: string } | { kind: "list"; items: string[] };

const MARKER = /^\s*(?:[-*•▪–])\s+/;
// A sub-head is a label, not a sentence: short, and ending without a full stop or question mark.
const HEADING = /^[^.!?؟]{1,60}$/u;
const SENTENCE_END = /[.!?؟،,;؛]$/u;

export function postingBlocks(text: string): PostingBlock[] {
  const blocks: PostingBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "text", text: para.join("\n") });
    para = [];
  };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  lines.forEach((line, i) => {
    const next = lines[i + 1]?.trim();
    const own = line.trim();
    // A label over the lines right under it, or a label ending in a colon that stands alone with more text below.
    const labels = next ? !SENTENCE_END.test(own) : /[:：]$/u.test(own) && lines.slice(i + 1).some((l) => l.trim());
    if (!para.length && !MARKER.test(line) && HEADING.test(own) && labels) {
      flush();
      blocks.push({ kind: "heading", text: line.trim().replace(/[:：]$/u, "") });
    } else if (MARKER.test(line)) {
      flush();
      const item = line.replace(MARKER, "").trim();
      const last = blocks.at(-1);
      if (last?.kind === "list") last.items.push(item);
      else blocks.push({ kind: "list", items: [item] });
    } else if (line.trim()) {
      para.push(line.trim());
    } else {
      flush();
    }
  });
  flush();
  return blocks;
}

// The language a text is written in, by the script most of its letters use, so it takes its own line height and face
// whichever language the page is in (an English posting in an Arabic page reads at Latin spacing).
export function textLang(text: string): "ar" | "en" {
  const arabic = text.match(/[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  return arabic > latin ? "ar" : "en";
}
