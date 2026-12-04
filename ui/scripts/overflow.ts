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
