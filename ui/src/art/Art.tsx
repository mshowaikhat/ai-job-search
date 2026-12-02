import { useEffect, useRef } from "react";
import { mountArt } from "./mount.ts";
import type { SceneName } from "./scenes.ts";

/** The page's scenery: one still, dithered scene on a canvas behind the panels. */
export function Art({ scene }: { scene: SceneName }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? mountArt(canvas.current, scene) : undefined), [scene]);
  return <canvas ref={canvas} className="art" aria-hidden="true" />;
}
