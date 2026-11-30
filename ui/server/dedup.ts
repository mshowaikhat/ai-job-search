// Duplicate detection. Certain duplicates merge automatically; likely ones are
// put to the user once.

// Drops the fragment, utm_* parameters and a trailing slash. Throws on a URL
// that does not parse.
export function cleanUrl(raw: string): string {
  const url = new URL(raw.trim());
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key)) url.searchParams.delete(key);
  return url.toString().replace(/\/+$/, "");
}
