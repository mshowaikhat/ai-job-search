// What an address alone says about a page, for discovery: no page is read here.

// A percent-escape that does not decode (a stray "%" in a search result's path) is read as written, so one bad address
// never ends a company's search.
export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// Words that start a part of an address of a page that is about the company and never its jobs: news, press releases,
// media, investor relations and announcements, and the notices careers sites carry about fake job offers. A page there
// is never a careers page, a list or a door, and a search result there is never a place to start.
const OFF_TOPIC = new Set([
  "news", "newsroom", "press", "pressroom", "media", "mediacenter", "mediacentre", "investor", "investors", "announcement",
  "announcements", "blog", "blogs", "fraud", "fraudulent", "scam", "scams", "phishing", "report", "reports",
]);
const OFF_TOPIC_HOST = new Set([...OFF_TOPIC, "ir"]);

// The first word of each part of a path, split at -, _, . and a lower-to-upper case change ("NewsViewAction.do").
const firstWords = (path: string) =>
  safeDecode(path).split("/").filter(Boolean).map((part) => part.split(/[-_.\s]+|(?<=[a-z])(?=[A-Z])/)[0]!.toLowerCase());

export function offTopic(url: string | URL): boolean {
  const u = typeof url === "string" ? (URL.canParse(url) ? new URL(url) : null) : url;
  if (!u) return false;
  const host = u.hostname.toLowerCase().replace(/^www\./, "").split(".")[0]!;
  return OFF_TOPIC_HOST.has(host) || firstWords(u.pathname).some((w) => OFF_TOPIC.has(w));
}
