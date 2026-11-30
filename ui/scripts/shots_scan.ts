// The computed-style scan shots.ts runs inside every page. It is serialised with Function#toString and
// evaluated in the browser, so it must not close over anything outside its own body.
export type ScanRule =
  | "physical-property"
  | "arabic-letter-spacing"
  | "arabic-uppercase"
  | "arabic-line-height"
  | "row-fixed-height"
  | "small-target"
  | "small-text"
  | "body-text-size"
  | "horizontal-scroll";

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
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) styleRules.push(rule);
      if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules) walk((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {}
  }

  for (const rule of styleRules) {
    // Sonner places toasts with physical sides from its `position` prop, which App.tsx sets per direction.
    if (rule.selectorText.includes("sonner")) continue;
    const m = rule.style.cssText.match(PHYSICAL);
    if (m) add("physical-property", `${rule.selectorText} { ${m[0].replace(/^[\s;{]/, "").trim()} }`);
  }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[style]"))) {
    const m = el.style.cssText.match(PHYSICAL);
    if (m) add("physical-property", `${describe(el)} style="${m[0].trim()}"`);
  }

  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) add("horizontal-scroll", `page is ${root.scrollWidth}px wide in a ${root.clientWidth}px viewport`);

  const INTERACTIVE = "a[href], button, input, select, textarea, summary, [role=button], [role=link], [tabindex]:not([tabindex='-1'])";
  for (const el of Array.from(document.querySelectorAll(INTERACTIVE))) {
    if (!visible(el)) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 44 || box.height < 44) add("small-target", `${describe(el)} is ${Math.round(box.width)}x${Math.round(box.height)}px`);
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
    if (size < 13) add("small-text", `${describe(el)} is ${size}px`);
    else if (!inRow && !inHeading && size < 16) add("body-text-size", `${describe(el)} is ${size}px; body text is at least 16px`);
    if (!el.closest("[lang]")?.getAttribute("lang")?.startsWith("ar")) continue;
    if (cs.letterSpacing !== "normal" && parseFloat(cs.letterSpacing) !== 0) add("arabic-letter-spacing", `${describe(el)} has letter-spacing ${cs.letterSpacing}`);
    if (cs.textTransform === "uppercase") add("arabic-uppercase", `${describe(el)} is uppercased`);
    const ratio = cs.lineHeight === "normal" ? 0 : parseFloat(cs.lineHeight) / size;
    const need = inRow ? 1.5 : inHeading ? 1.35 : 1.7;
    if (ratio + 0.005 < need) add("arabic-line-height", `${describe(el)} has line-height ${ratio ? ratio.toFixed(2) : "normal"}, needs ${need}`);
  }
  return problems;
}
