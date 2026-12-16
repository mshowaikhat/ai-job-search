// The page-side half of "nothing moves that the person did not move" (shots.ts runs it on every shot). SHIFT_INIT_JS is
// registered with the browser as an init script, so it runs in each new document before any of the page's own scripts
// (agent-browser's --init-script; checked: the document has no element and no script yet when it runs). SHIFT_READ_JS is
// one expression, read just before the shot, answering the shifts the page made since it began to load.
//
// A shift within 500 ms of a person's click, key or typing is the page answering them, and does not count. The browser
// marks those itself (hadRecentInput) for real input; a step a shot takes from script (a `fill`, an `el.click()` in an
// eval) is not input to it, so shots.ts calls SHIFT_ACTED_JS just before each such step, and a shift that starts within
// INPUT_MS of one is the page answering that step. A shift later than that, or with no step before it, still counts.

// A shot whose summed score is above this fails, unless its state is on the allow list in shots.ts. 0.01 is a tenth of
// Chrome's own "good" CLS line (0.1): at 1280x720, a 0.01 shift is a row of text a full window wide moving about 7 px.
export const SHIFT_BAR = 0.01;

// The window the browser gives real input (Layout Instability API, hadRecentInput).
const INPUT_MS = 500;

export type ShiftRead = { score: number; early: boolean; moved: { what: string; score: number; dx: number; dy: number }[] };

export const SHIFT_INIT_JS = `(() => {
  const name = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + [...el.classList].slice(0, 2).map((c) => "." + c).join("");
  // Two levels, by tag, id and classes, never by text: the page shows made-up people's words.
  const short = (node) => {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !el.isConnected) return "(removed)";
    const up = el.parentElement;
    return (up && up !== document.body && up !== document.documentElement ? name(up) + " > " : "") + name(el);
  };
  const shift = { score: 0, early: document.readyState === "loading" && !document.documentElement, moved: {}, acts: [] };
  shift.acted = () => void shift.acts.push(performance.now());
  shift.take = (entries) => {
    for (const e of entries) {
      if (e.hadRecentInput || shift.acts.some((t) => e.startTime >= t && e.startTime < t + ${INPUT_MS})) continue;
      shift.score += e.value;
      for (const s of e.sources) {
        const what = short(s.node);
        const m = (shift.moved[what] ??= { what, score: 0, dx: 0, dy: 0 });
        m.score += e.value / e.sources.length;
        const dx = Math.round(s.currentRect.left - s.previousRect.left);
        const dy = Math.round(s.currentRect.top - s.previousRect.top);
        if (Math.abs(dx) > Math.abs(m.dx)) m.dx = dx;
        if (Math.abs(dy) > Math.abs(m.dy)) m.dy = dy;
      }
    }
  };
  shift.observer = new PerformanceObserver((list) => shift.take(list.getEntries()));
  shift.observer.observe({ type: "layout-shift", buffered: true });
  window.__shift = shift;
})()`;

// Called just before a step the person would take as input, so the shifts it causes in the next INPUT_MS do not count.
export const SHIFT_ACTED_JS = "window.__shift?.acted()";

export const SHIFT_READ_JS = `(() => {
  const shift = window.__shift;
  if (!shift) return null;
  shift.take(shift.observer.takeRecords());
  const moved = Object.values(shift.moved).sort((a, b) => b.score - a.score).slice(0, 4);
  return { score: shift.score, early: shift.early, moved: moved.map(({ what, score, dx, dy }) => ({ what, score, dx, dy })) };
})()`;
