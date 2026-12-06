// The page-side check behind "nothing scrolls sideways" (shots.ts runs it before every shot). It is one expression, so
// the browser CLI can evaluate it, and it answers a list of findings: empty when the page fits its window.
//
// Three things count:
//  1. the document scrolls sideways (scrollWidth is wider than clientWidth);
//  2. an element sticks out past the window's edge with nothing between it and the page to clip it (an ancestor with
//     overflow other than visible hides it, so ellipsis text and a scrolled list are fine);
//  3. a panel that scrolls sideways inside (overflow-x auto or scroll with more width than room).
// Shots are taken at the page's rest, so a menu or toast that is not open cannot trip it.
export const OVERFLOW_JS = `(() => {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const found = [];
  const name = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + [...el.classList].slice(0, 2).map((c) => "." + c).join("");
  if (de.scrollWidth > vw) found.push("document scrolls sideways: scrollWidth " + de.scrollWidth + " > clientWidth " + vw);
  for (const el of document.body.querySelectorAll("*")) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.position === "fixed") continue;
    const box = el.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    if ((style.overflowX === "auto" || style.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1) {
      found.push("scrolls sideways inside: " + name(el) + " " + el.scrollWidth + " > " + el.clientWidth);
    }
    if (box.right <= vw + 1 && box.left >= -1) continue;
    let clipped = false;
    for (let up = el.parentElement; up && up !== document.body && up !== de; up = up.parentElement) {
      const o = getComputedStyle(up);
      if (o.overflowX !== "visible") { clipped = true; break; }
    }
    if (!clipped) found.push("past the window edge: " + name(el) + " " + Math.round(box.left) + ".." + Math.round(box.right) + " of " + vw);
  }
  return found.slice(0, 6);
})()`;

// The checks behind "every screen fits a narrow window" (scripts/narrow.ts runs it at 600 to 900 px). One expression too,
// answering a list of findings, empty when the screen holds together:
//  1. two items of the top bar overlap;
//  2. what a control or a line of text shows (its own words and the boxes in it, not its padding) is cut by a box that hides what
//     sticks out of it, short of an ellipsis the box draws on purpose (seen: "Not for me" cut at the pane's edge);
//  3. a word of a heading is broken across lines (seen: "Fresh / grad / uate");
//  4. a panel is squeezed narrower than a row of text can be read in (seen: the open job a sliver beside the list).
export const FIT_JS = `(() => {
  const found = [];
  const name = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + [...el.classList].slice(0, 2).map((c) => "." + c).join("");
  const says = (el) => JSON.stringify((el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 30));
  const shown = (el) => el.checkVisibility({ opacityProperty: false, visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
  const bar = document.querySelector("header.bar");
  if (bar) {
    const items = [...bar.querySelectorAll("a, button, p.status")].filter((el) => shown(el) && !el.parentElement.closest("a, button, p.status"));
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i].getBoundingClientRect();
        const b = items[j].getBoundingClientRect();
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 1 && y > 1) found.push("bar items overlap: " + name(items[i]) + " " + says(items[i]) + " and " + name(items[j]) + " " + says(items[j]));
      }
    }
  }
  const hasText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  for (const el of document.body.querySelectorAll("button, a, input, select, label, p, span, bdi, h1, h2, h3, dd, dt, li")) {
    if (!(el.matches("button, a, input, select") || hasText(el)) || !shown(el) || el.closest(".sr-only")) continue;
    const parts = getComputedStyle(el).overflowX !== "visible" ? [] : [...el.childNodes].flatMap((n) => {
      if (n.nodeType === 1) return [n.getBoundingClientRect()];
      if (n.nodeType !== 3 || !n.textContent.trim()) return [];
      const r = document.createRange();
      r.selectNodeContents(n);
      return [r.getBoundingClientRect()];
    }).filter((b) => b.width > 0);
    const box = parts.length ? { left: Math.min(...parts.map((b) => b.left)), right: Math.max(...parts.map((b) => b.right)) } : el.getBoundingClientRect();
    for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
      const o = getComputedStyle(up);
      if (o.overflowX === "visible") continue;
      if (o.overflowX === "hidden" || o.overflowX === "clip") {
        if (o.textOverflow === "ellipsis") break;
        const room = up.getBoundingClientRect();
        if (box.left < room.left - 1 || box.right > room.right + 1) found.push("cut off: " + name(el) + " " + says(el) + " by " + name(up));
      }
      break;
    }
  }
  for (const h of document.body.querySelectorAll("h1, h2, h3, .title")) {
    if (!shown(h) || h.closest(".sr-only")) continue;
    const walk = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      for (const m of n.textContent.matchAll(/\\S{2,}/gu)) {
        const r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        const tops = [...r.getClientRects()].filter((b) => b.width > 0).map((b) => b.top);
        if (Math.max(...tops) - Math.min(...tops) > 4) found.push("word broken across lines: " + JSON.stringify(m[0]) + " in " + name(h));
      }
    }
  }
  for (const p of document.querySelectorAll(".panel")) {
    if (!shown(p)) continue;
    const w = p.getBoundingClientRect().width;
    if (w < 320) found.push("panel squeezed: " + name(p) + " " + Math.round(w) + "px wide");
  }
  return [...new Set(found)].slice(0, 8);
})()`;
