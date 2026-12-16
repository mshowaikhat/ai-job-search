// The CV on the page as a real PDF: A4, selectable text and working links, printed by Chrome or Edge with no window.
// The page sends the CV as it is drawn, with any edits made by hand; the paper's styles are the page's own.
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export class NoBrowser extends Error {}
export type PdfMaker = (html: string, fontSize: number) => Promise<Uint8Array>;

const STYLES = join(import.meta.dir, "..", "..", "src", "styles", "cv-page.css");
const TIMEOUT_MS = 60_000;
export const MAX_HTML = 500_000;

function findBrowser(): string {
  const homes = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter((d) => d !== undefined);
  const found = [
    ...(process.env.CHROME_PATH ? [process.env.CHROME_PATH] : []),
    ...homes.map((d) => join(d, "Google", "Chrome", "Application", "chrome.exe")),
    ...homes.map((d) => join(d, "Microsoft", "Edge", "Application", "msedge.exe")),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((p) => existsSync(p));
  if (!found) throw new NoBrowser("Chrome or Edge was not found");
  return found;
}

// What the drawn CV is made of. Every other tag goes, with the text of one that is not words (a script, a style), and
// every attribute but a class and a web or mail link, so nothing pasted into "Edit text" comes along.
const TAGS = new Set(["header", "section", "div", "span", "p", "ul", "li", "h1", "h2", "strong", "b", "em", "i", "u", "br", "a"]);
const DROPPED = ["script", "style", "iframe", "object", "embed", "svg", "math", "template", "noscript", "title", "textarea", "head"];
export function cleanHtml(html: string): string {
  const rewriter = new HTMLRewriter();
  for (const tag of DROPPED) rewriter.on(tag, { element: (el) => void el.remove() });
  return rewriter
    .on("*", {
      element(el) {
        if (!TAGS.has(el.tagName.toLowerCase())) return void el.removeAndKeepContent();
        for (const [name, value] of [...el.attributes]) {
          if (name === "class" || (name === "href" && /^(?:https?:|mailto:)/i.test(value.trim()))) continue;
          el.removeAttribute(name);
        }
      },
      comments: (c) => void c.remove(),
    })
    .transform(html);
}

// The document printed. Its policy allows no script and no request, whatever the CV holds.
export function pdfDocument(html: string, fontSize: number, css: string): string {
  const size = fontSize >= 8 && fontSize <= 14 ? fontSize : 11;
  return `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><title>CV</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>${css}
@page { size: A4; margin: 13mm 0; }
html, body { margin: 0; background: #fff; }
.cv-page { inline-size: auto; min-block-size: 0; padding: 0 15mm; }
.cv-page .paper-item, .cv-page li, .cv-page .paper-skills-line { break-inside: avoid; }
.cv-page h2 { break-after: avoid; }
</style></head><body><article class="cv-page" style="--cv-fs:${size}pt">${cleanHtml(html)}</article></body></html>`;
}

export const livePdf: PdfMaker = async (html, fontSize) => {
  const browser = findBrowser();
  const dir = await mkdtemp(join(tmpdir(), "job-search-cv-"));
  try {
    const page = join(dir, "cv.html");
    const pdf = join(dir, "cv.pdf");
    await writeFile(page, pdfDocument(html, fontSize, await readFile(STYLES, "utf8")));
    const proc = Bun.spawn(
      [
        browser, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${join(dir, "profile")}`,
        "--no-pdf-header-footer", `--print-to-pdf=${pdf}`, pathToFileURL(page).href,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true, timeout: TIMEOUT_MS },
    );
    const said = await new Response(proc.stderr).text();
    const code = await proc.exited;
    if (!existsSync(pdf)) throw new Error(`the PDF was not made (exit ${code}): ${said.trim().slice(-300)}`);
    return await readFile(pdf);
  } finally {
    // Chrome lets go of its profile a moment after it ends.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
};
