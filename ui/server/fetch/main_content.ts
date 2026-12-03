// The part of a company's own job page that is the posting. A page wraps the job in the site's menu, header, footer,
// cookie notice and "similar jobs", and the text stored for a job used to start with all of that: the first line the
// person read was the site's menu. Pure: HTML in, the HTML of the posting out, to go through the integrity gate as the
// whole page used to.
//
// Where the posting is, in this order:
//   json_ld:  the page's own JobPosting data has a description, which is the posting and nothing else.
//   main:     the page's <main> (or role="main"), with the menus and notices inside it dropped.
//   article:  its <article>, when that is most of what the page says (a card in a list of similar jobs is not).
//   largest:  the block holding most of the page's text, found by going down into the one child that holds most of it.
// A page none of this finds anything in is returned as it was.
import { jobPostings } from "./posting_page.ts";

// A tag, or a part the page does not show (comment, script, style, template, svg), which is never a node.
const TOKEN = /<!--[\s\S]*?-->|<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>|<(\/?)([a-z][a-z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

type Node = { tag: string; attrs: string; start: number; innerStart: number; innerEnd: number; end: number; children: Node[]; text: number };

function tree(html: string): Node {
  const root: Node = { tag: "#root", attrs: "", start: 0, innerStart: 0, innerEnd: html.length, end: html.length, children: [], text: 0 };
  const stack: Node[] = [root];
  let last = 0;
  const addText = (to: number) => {
    const n = html.slice(last, to).replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/gi, " ").replace(/\s+/g, " ").trim().length;
    for (const node of stack) node.text += n;
  };
  for (const m of html.matchAll(TOKEN)) {
    if (m[3] === undefined) continue;
    addText(m.index);
    last = m.index + m[0].length;
    const tag = m[3].toLowerCase();
    if (m[2]) {
      const open = stack.findLastIndex((n) => n.tag === tag);
      if (open < 1) continue;
      // A tag left open inside the one that closes ends with it.
      for (const node of stack.splice(open)) {
        node.innerEnd = m.index;
        node.end = m.index + m[0].length;
      }
      continue;
    }
    const node: Node = { tag, attrs: m[4] ?? "", start: m.index, innerStart: last, innerEnd: html.length, end: html.length, children: [], text: 0 };
    stack.at(-1)!.children.push(node);
    if (!VOID.has(tag) && !m[0].endsWith("/>")) stack.push(node);
    else node.end = node.innerEnd = last;
  }
  addText(html.length);
  return root;
}

const attr = (node: Node, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(node.attrs)?.slice(1).find((v) => v !== undefined) ?? "";

// What a page puts around its content: menus, side lists, dialogs, and what its own markup calls a cookie notice or a menu.
const CHROME_TAGS = new Set(["nav", "footer", "aside", "dialog"]);
const CHROME_ROLES = /^(?:navigation|banner|contentinfo|dialog|alertdialog|search|complementary)$/i;
const CHROME_NAMES = /(?:^|[\s_-])(?:cookie|cookies|consent|gdpr|cc-banner|navbar|nav-bar|mega-?menu|breadcrumbs?|skip-link|site-header|site-footer|global-header|global-footer)(?:$|[\s_-])/i;
const COOKIE_TEXT = /\b(?:we use cookies|this (?:web)?site uses cookies|accept (?:all )?cookies|cookie (?:settings|preferences|policy|notice))\b/i;

function chrome(node: Node, html: string, headers: boolean): boolean {
  if (CHROME_TAGS.has(node.tag) || (headers && node.tag === "header")) return true;
  if (CHROME_ROLES.test(attr(node, "role"))) return true;
  if (CHROME_NAMES.test(`${attr(node, "class")} ${attr(node, "id")}`)) return true;
  // A short block that is a cookie notice by what it says, whatever its markup is called.
  return /^(?:div|section|p|form)$/.test(node.tag) && node.text < 500 && COOKIE_TEXT.test(html.slice(node.innerStart, node.innerEnd));
}

// The text a node holds once its chrome is left out.
function textOf(node: Node, html: string, headers: boolean): number {
  if (chrome(node, html, headers)) return 0;
  return node.children.reduce((n, c) => n - c.text + textOf(c, html, headers), node.text);
}

// The chrome inside a node, as ranges of the page, not going into a piece of chrome for the chrome in it.
function cuts(node: Node, html: string, headers: boolean, found: [number, number][] = []): [number, number][] {
  for (const child of node.children) {
    if (chrome(child, html, headers)) found.push([child.start, child.end]);
    else cuts(child, html, headers, found);
  }
  return found;
}

// The node's HTML with its chrome cut out.
function render(node: Node, html: string, headers: boolean): string {
  let out = "";
  let at = node.innerStart;
  for (const [from, to] of cuts(node, html, headers)) {
    out += html.slice(at, from);
    at = to;
  }
  return out + html.slice(at, node.innerEnd);
}

function all(node: Node, found: Node[] = []): Node[] {
  for (const child of node.children) {
    found.push(child);
    all(child, found);
  }
  return found;
}

// Down into the one child that holds most of the text, until none does.
function dominant(from: Node, html: string, headers: boolean): Node {
  let node = from;
  for (;;) {
    const total = textOf(node, html, headers);
    const heavy = node.children.find((c) => CONTAINERS.test(c.tag) && textOf(c, html, headers) >= total * 0.6);
    if (!heavy) return node;
    node = heavy;
  }
}

const MIN_JSON_LD = 100;
const MIN_MAIN = 80;
// The containers the search goes down into: a paragraph or a heading is a part of the posting, not where it is.
const CONTAINERS = /^(?:div|section|article|main|form|table|tbody|tr|td|span)$/;

function describe(raw: string): string {
  const text = /<\w/.test(raw) ? raw : /&lt;\w/.test(raw) ? raw.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&") : null;
  if (text) return `<div>${text}</div>`;
  return `<div>${raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").split(/\r?\n/).map((l) => `<p>${l}</p>`).join("")}</div>`;
}

export function mainContent(html: string): string {
  const posting = jobPostings(html).find((p) => typeof p.description === "string" && p.description.trim().length >= MIN_JSON_LD);
  if (posting) return describe((posting.description as string).trim());

  const root = tree(html);
  const nodes = all(root);
  const body = nodes.find((n) => n.tag === "body") ?? root;
  const bodyText = textOf(body, html, true);
  const biggest = (found: Node[]) => found.map((n) => ({ n, text: textOf(n, html, false) })).sort((a, b) => b.text - a.text)[0];

  const main = biggest(nodes.filter((n) => n.tag === "main" || attr(n, "role").toLowerCase() === "main"));
  if (main && main.text >= MIN_MAIN) return render(main.n, html, false);
  const article = biggest(nodes.filter((n) => n.tag === "article"));
  if (article && article.text >= MIN_MAIN && article.text >= bodyText * 0.4) return render(article.n, html, false);
  if (bodyText === 0) return html;
  return render(dominant(body, html, true), html, true);
}
