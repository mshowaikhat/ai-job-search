// Dev only, loaded by art-preview.html: the real <Art> behind a stand-in bar and stand-in panels.
import "../styles/art.css";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Art } from "./Art.tsx";
import { renderScene } from "./scene.ts";
import { SCENES, type SceneName } from "./scenes.ts";

const q = new URLSearchParams(location.search);
const scene = SCENES.find((s) => s === q.get("scene")) ?? "inbox";
const layout = q.get("layout") ?? (scene === "inbox" ? "inbox" : "side");
const strip = Number(q.get("strip") ?? (layout === "inbox" ? 200 : 300));
const html = document.documentElement;
html.dataset.theme = q.get("theme") ?? "neutral";
html.dataset.mode = q.get("mode") ?? "light";
html.dir = q.get("dir") ?? "ltr";

const el = (className: string, style = "", children: HTMLElement[] = []) => {
  const node = document.createElement(className === "line" ? "i" : "div");
  if (className !== "line") node.className = className;
  node.style.cssText = style;
  node.append(...children);
  return node;
};
const lines = (widths: number[]) => widths.map((w) => el("line", `inline-size:${w}px`));
const open = el("open", `inline-size:${strip}px`);
open.dataset.artOpen = "";
const panels: Record<string, HTMLElement[]> = {
  inbox: [el("panel", "inline-size:460px;flex:none", lines([120, 300, 260, 320, 240, 300, 280])), el("panel", "flex:1", lines([420, 260, 520, 480, 500, 300])), open],
  side: [el("panel", "flex:1", lines([220, 560, 620, 480, 600, 520])), open],
  wide: [el("panel", "flex:1", lines([220, 560, 620, 480, 600, 520]))],
  bare: [],
};
document.body.append(el("bar", "", lines([60, 70, 90, 100])), el("frame", "", panels[layout] ?? []));

if (q.has("bench")) {
  const out = document.createElement("pre");
  out.id = "bench";
  document.body.append(out);
  const time = (name: SceneName) => {
    const runs = Array.from({ length: 7 }, () => {
      const start = performance.now();
      renderScene({ scene: name, width: innerWidth, height: innerHeight, cell: 2, focalX: innerWidth * 0.84, rtl: false, night: true, clear: [], barHeight: 56 });
      return performance.now() - start;
    }).sort((a, b) => a - b);
    return `${name} median ${runs[3]!.toFixed(0)}ms min ${runs[0]!.toFixed(0)}ms max ${runs[6]!.toFixed(0)}ms`;
  };
  out.textContent = [`${innerWidth}x${innerHeight}`, ...SCENES.map(time)].join("\n");
} else {
  createRoot(document.getElementById("root")!).render(createElement(Art, { scene }));
}
