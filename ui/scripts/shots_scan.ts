// The computed-style scan shots.ts runs inside every page. It is serialised with Function#toString and
// evaluated in the browser, so it must not close over anything outside its own body.
export type ScanRule =
  | "physical-property"
  | "arabic-letter-spacing"
  | "arabic-uppercase"
  | "arabic-line-height"
  | "row-fixed-height"
  | "small-target"
  | "tall-control"
  | "band-wrap"
  | "hard-clip"
  | "heavy-weight"
  | "small-text"
  | "body-text-size"
  | "horizontal-scroll"
  | "bar-spill"
  | "mid-dot"
  | "arabic-indic-digit"
  | "latin-on-arabic"
  | "bar-fade-short"
  | "glass-off-surface"
  | "glass-on-content"
  | "glass-no-blur"
  | "glass-no-fallback"
  | "glass-no-progressive";

export type ScanProblem = { rule: ScanRule; detail: string };

export function scanPage(): ScanProblem[] {
  const problems: ScanProblem[] = [];
  const add = (rule: ScanRule, detail: string) => problems.push({ rule, detail });
  const PHYSICAL =
    /(?:^|[\s;{])((?:margin|padding|scroll-margin|scroll-padding)-(?:left|right)|left|right|border-(?:left|right)(?:-[a-z]+)?|border-(?:top|bottom)-(?:left|right)-radius)\s*:|(?:^|[\s;{])(?:text-align|float|clear)\s*:\s*(?:left|right)\b/;
  const describe = (el: Element) => {
    const text = (el.textContent ?? "").trim().slice(0, 30);
    return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${text ? ` "${text}"` : ""}`;
  };
  const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

  const styleRules: CSSStyleRule[] = [];
  const conditionOf = new Map<CSSStyleRule, string>();
  const walk = (rules: CSSRuleList, condition: string) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        styleRules.push(rule);
        conditionOf.set(rule, condition);
      }
      const inner = rule instanceof CSSConditionRule ? `${condition} ${rule.conditionText}` : condition;
      if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules) walk((rule as CSSGroupingRule).cssRules, inner);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules, "");
    } catch {}
  }

  for (const rule of styleRules) {
    // ui-sdk centres a toast region with left: 50%, which is the same in both directions.
    if (rule.selectorText.includes('[data-align="center"]')) continue;
    const m = rule.style.cssText.match(PHYSICAL);
    if (m) add("physical-property", `${rule.selectorText} { ${m[0].replace(/^[\s;{]/, "").trim()} }`);
  }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[style]"))) {
    // Equal left and right (ui-sdk's sheet) stretch the same in both directions. Liquid Glass UI's engine places
    // its canvas at a box it measured on the page, so that left is already right in either direction.
    if (el.style.left && el.style.left === el.style.right) continue;
    if (el.tagName === "CANVAS" && el.parentElement?.hasAttribute("data-glass-host")) continue;
    // ui-sdk's sheet snap points: invisible 1px scroll-snap anchors, which no reader sees in either direction.
    if (el.style.scrollSnapAlign && el.style.width === "1px") continue;
    const m = el.style.cssText.match(PHYSICAL);
    if (m) add("physical-property", `${describe(el)} style="${el.style.cssText.slice(0, 160)}"`);
  }

  const root = document.documentElement;
  // The text size chosen in Settings, as the root size over the standard 16px.
  const scale = parseFloat(getComputedStyle(root).fontSize) / 16;
  if (root.scrollWidth > root.clientWidth) add("horizontal-scroll", `page is ${root.scrollWidth}px wide in a ${root.clientWidth}px viewport`);

  const INTERACTIVE = "a[href], button, input, select, textarea, summary, [role=button], [role=link], [tabindex]:not([tabindex='-1'])";
  for (const el of Array.from(document.querySelectorAll(INTERACTIVE))) {
    if (!visible(el) || (el.closest("[aria-hidden='true']") && el.getAttribute("tabindex") === "-1")) continue;
    const box = el.getBoundingClientRect();
    // WCAG 2.2 AA target size; 44px was a touch rule and this app runs on desktops only (DESIGN, 2026-12-01).
    if (box.width < 24 || box.height < 24) add("small-target", `${describe(el)} is ${Math.round(box.width)}x${Math.round(box.height)}px`);
  }

  // Nothing in the floating bar runs past its own control into the next one: at a larger text size in a half-screen
  // window the Refresh button's words ran under the gear. A control whose words do not fit ends them in an ellipsis.
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-surface=bar] a[href], [data-surface=bar] button"))) {
    if (!visible(el)) continue;
    if (el.scrollWidth > el.clientWidth + 1) add("bar-spill", `${describe(el)} holds ${el.scrollWidth}px of content in ${el.clientWidth}px`);
  }

  // DESIGN: desktop controls are 36 to 40px tall at the standard text size, and grow with the size chosen in Settings. The floating bar keeps its capsules, and rows and board cards are
  // content that happens to be pressable, not controls.
  const CONTROL = "button, [role=button], input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select";
  const NOT_CONTROL = "[data-surface=bar], [data-row-button], [data-slot=board-card], [role=separator], [aria-hidden='true']";
  for (const el of Array.from(document.querySelectorAll(CONTROL))) {
    if (!visible(el) || el.closest(NOT_CONTROL)) continue;
    const h = el.getBoundingClientRect().height;
    if (h > 40.5 * scale) add("tall-control", `${describe(el)} is ${Math.round(h)}px tall; desktop controls are 36 to 40px at the standard text size`);
  }

  // A band label (icon and word) stays on one line: a wrapped "Strong match" strands its icon (taste, 2026-12-01).
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-band]"))) {
    if (!visible(el)) continue;
    const line = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.5;
    if (el.getBoundingClientRect().height > line * 1.5) add("band-wrap", `${describe(el)} takes more than one line`);
  }

  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-row]"))) {
    const fixed = el.style.height || styleRules.find((r) => r.style.height && !/auto|fit-content|max-content|min-content/.test(r.style.height) && el.matches(r.selectorText))?.style.height;
    if (fixed) add("row-fixed-height", `${describe(el)} has height ${fixed}; rows use min-height`);
  }

  for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim());
    if (!hasText || !visible(el)) continue;
    const cs = getComputedStyle(el);
    const size = parseFloat(cs.fontSize);
    const inRow = el.closest("[data-row]") !== null;
    const inHeading = el.closest("h1, h2, h3, h4, h5, h6") !== null;
    // Facts are separate elements or sentences, never joined by a mid dot.
    if (Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").includes(String.fromCharCode(183)))) add("mid-dot", `${describe(el)} joins text with a mid dot`);
    // Regular and medium everywhere; only the job title and the big score number take the display weight (DESIGN §3).
    if (Number(cs.fontWeight) > 500 && !el.closest("#job-title, [data-slot=score-number]")) add("heavy-weight", `${describe(el)} is weight ${cs.fontWeight}; only the job title and the score number are heavier than medium`);
    if (size < 13) add("small-text", `${describe(el)} is ${size}px`);
    else if (!inRow && !inHeading && size < 16) add("body-text-size", `${describe(el)} is ${size}px; body text is at least 16px`);
    if (!el.closest("[lang]")?.getAttribute("lang")?.startsWith("ar")) continue;
    if (cs.letterSpacing !== "normal" && parseFloat(cs.letterSpacing) !== 0) add("arabic-letter-spacing", `${describe(el)} has letter-spacing ${cs.letterSpacing}`);
    if (cs.textTransform === "uppercase") add("arabic-uppercase", `${describe(el)} is uppercased`);
    const ratio = cs.lineHeight === "normal" ? 0 : parseFloat(cs.lineHeight) / size;
    const need = inRow ? 1.5 : inHeading ? 1.35 : 1.7;
    if (ratio + 0.005 < need) add("arabic-line-height", `${describe(el)} has line-height ${ratio ? ratio.toFixed(2) : "normal"}, needs ${need}`);
  }
  // Digits are Latin (0 to 9) in both languages, never Arabic-Indic, in text, labels and field values alike (owner,
  // 2026-12-01). On an Arabic page every interface word is Arabic: Latin script may appear only in content (a posting,
  // a company, job or model name, a city, a link: dir="auto" or "ltr", <bdi>, a non-Arabic lang, or inside the
  // first-strong isolates a plain-string message puts around a name), in URLs and domains, and in the runtime names
  // people install (DESIGN §1: "Claude Code", "OpenCode").
  const INDIC = /[\u0660-\u0669\u06F0-\u06F9]/;
  const arabicPage = root.lang.startsWith("ar");
  const ALLOWED_LATIN = /\u2068[^\u2069]*\u2069|https?:\/\/\S+|\b[\w-]+(?:\.[\w-]+)+(?:\/\S*)?|Claude Code|OpenCode/gi;
  const content = (el: Element) => el.closest("bdi, [dir=auto], [dir=ltr], [aria-hidden=true], [data-content]") !== null || !(el.closest("[lang]")?.getAttribute("lang") ?? "ar").startsWith("ar");
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    const text = n.textContent ?? "";
    if (!el || !text.trim() || el.closest("script, style, noscript") || !visible(el)) continue;
    if (INDIC.test(text)) add("arabic-indic-digit", `${describe(el)} writes Arabic-Indic digits`);
    if (arabicPage && !content(el) && /[A-Za-z]{2,}/.test(text.replace(ALLOWED_LATIN, ""))) add("latin-on-arabic", `${describe(el)} has Latin-script words on an Arabic page`);
  }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[aria-label], [title], [placeholder], input, textarea"))) {
    const said = ["aria-label", "title", "placeholder"].map((a) => el.getAttribute(a) ?? "").join(" ") + " " + ((el as HTMLInputElement).value ?? "");
    if (INDIC.test(said)) add("arabic-indic-digit", `${describe(el)} has Arabic-Indic digits in its label or value`);
    const label = el.getAttribute("aria-label") ?? "";
    if (arabicPage && visible(el) && !content(el) && /[A-Za-z]{2,}/.test(label.replace(ALLOWED_LATIN, ""))) add("latin-on-arabic", `${describe(el)} has a Latin-script label on an Arabic page`);
  }

  // A single line of words cut by its box ends in an ellipsis, never a hard clip mid-letter (taste review: "Telecom
  // Jedda" cut with no ellipsis).
  for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
    const cs = getComputedStyle(el);
    if (cs.whiteSpace !== "nowrap" || !/hidden|clip/.test(cs.overflowX) || cs.textOverflow === "ellipsis") continue;
    // A visually hidden label (1px, clipped on purpose) is for assistive technology, not a cut line.
    if (!(el.textContent ?? "").trim() || !visible(el) || el.closest("[aria-hidden=true]") || el.getBoundingClientRect().width <= 1) continue;
    if (el.scrollWidth > el.clientWidth + 1) add("hard-clip", `${describe(el)} cuts its text off with no ellipsis`);
  }
  // Glass: only on data-surface bar/sheet/popover/menu (and the dialog's own scrim), always blurred, with a solid fallback for
  // reduced transparency and forced colours, and a progressive-blur edge under every bar content scrolls beneath.
  const SURFACES = ["bar", "sheet", "scrim", "popover", "menu"];
  const GLASS_CONTROL = "a[href], button, [role=button], [role=radiogroup], [role=tablist]";
  const blurred = (cs: CSSStyleDeclaration) => /blur\(/.test(cs.backdropFilter || cs.getPropertyValue("-webkit-backdrop-filter"));
  const matches = (el: Element, rule: CSSStyleRule) => {
    try {
      return el.matches(rule.selectorText);
    } catch {
      return false;
    }
  };
  const hasFallback = (el: Element, media: string) =>
    styleRules.some(
      (r) => (conditionOf.get(r) ?? "").includes(media) && matches(el, r) && (r.style.backdropFilter === "none" || r.style.display === "none"),
    );
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    if (!visible(el)) continue;
    const surface = el.getAttribute("data-surface");
    const cs = getComputedStyle(el);
    if (!surface || !SURFACES.includes(surface)) {
      // A Liquid Glass UI control (data-glass-host) is glass by design; one on anything but a control is glass on content.
      const control = el.matches(GLASS_CONTROL);
      if (el.hasAttribute("data-glass-host") && !control) add("glass-on-content", `${describe(el)} is Liquid Glass but not a control; content stays solid`);
      else if (cs.backdropFilter && cs.backdropFilter !== "none" && !(control && el.hasAttribute("data-glass-host"))) {
        add("glass-off-surface", `${describe(el)} has backdrop-filter ${cs.backdropFilter} but no data-surface`);
      }
      continue;
    }
    if (!blurred(cs)) add("glass-no-blur", `${describe(el)} is data-surface="${surface}" with no backdrop blur`);
    for (const media of ["prefers-reduced-transparency", "forced-colors"]) {
      if (!hasFallback(el, media)) add("glass-no-fallback", `${describe(el)} has no ${media} rule that turns its glass solid`);
    }
  }
  const main = document.querySelector("main")?.getBoundingClientRect();
  const floating = (el: Element) => {
    for (let at: Element | null = el; at && at !== document.body; at = at.parentElement) {
      if (["fixed", "sticky"].includes(getComputedStyle(at).position)) return true;
    }
    return false;
  };
  for (const bar of Array.from(document.querySelectorAll('[data-surface="bar"]:not([data-progressive])'))) {
    if (!visible(bar) || !main || !floating(bar)) continue;
    const box = bar.getBoundingClientRect();
    if (box.right <= main.left || box.left >= main.right) continue;
    const edge = bar.getAttribute("data-edge");
    const layer = edge ? document.querySelector(`[data-progressive="${edge}"]`) : null;
    const ls = layer && visible(layer) ? getComputedStyle(layer) : null;
    const mask = ls ? ls.maskImage || ls.getPropertyValue("-webkit-mask-image") : "";
    if (!ls || !/gradient/.test(mask) || !blurred(ls)) {
      add("glass-no-progressive", `${describe(bar)} floats over the content with no progressive-blur layer (data-edge="${edge ?? ""}")`);
      continue;
    }
    // The blur is whole down to the bar's lower edge and fades out over at least 24px below it, so content leaving the
    // page dissolves instead of being cut crisp at the bar's edge (taste review: headings half-hidden at y 75 to 98).
    if (edge === "top") {
      const l = layer!.getBoundingClientRect();
      const solidTo = l.top + (parseFloat(mask.match(/(\d+(?:\.\d+)?)%/)?.[1] ?? "0") / 100) * l.height;
      if (solidTo + 1 < box.bottom || l.bottom < box.bottom + 24) {
        add("bar-fade-short", `${describe(bar)} ends at ${Math.round(box.bottom)}px; its blur is whole to ${Math.round(solidTo)}px and gone at ${Math.round(l.bottom)}px`);
      }
      // From the bar's lower edge the band veils with the page colour at 0.6 or more, so a line leaving the page fades
      // into it rather than showing half-erased (release review). Each stop: its alpha and where it sits, in px.
      const stops = [...ls.backgroundImage.matchAll(/(?:oklch|rgba?)\(([^)]*)\)\s*(\d+(?:\.\d+)?)%/g)].map((m) => {
        const alpha = m[1]!.includes("/") ? parseFloat(m[1]!.split("/")[1]!) : m[1]!.split(",").length === 4 ? parseFloat(m[1]!.split(",")[3]!) : 1;
        return { alpha, at: l.top + (parseFloat(m[2]!) / 100) * l.height };
      });
      if (!stops.some((s) => s.alpha >= 0.6 && s.at >= box.bottom - 2 && s.at <= box.bottom + 8)) {
        add("bar-fade-short", `${describe(bar)} ends at ${Math.round(box.bottom)}px with no page-colour veil of 0.6 or more starting there (${ls.backgroundImage.slice(0, 120)})`);
      }
    }
  }
  return problems;
}
