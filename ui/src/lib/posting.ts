// A posting's text as the page shows it: paragraphs, and the "- " or "* " lists that postings write in plain text
// drawn as real lists, so no line starts with a stray dash (taste review: markdown markers shown as typed).
export type PostingBlock = { kind: "text"; text: string } | { kind: "list"; items: string[] };

const MARKER = /^\s*(?:[-*•▪–])\s+/;

export function postingBlocks(text: string): PostingBlock[] {
  const blocks: PostingBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "text", text: para.join("\n") });
    para = [];
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (MARKER.test(line)) {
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
  }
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
