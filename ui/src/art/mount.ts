// The DOM half of the art: measures the page, gets a frame from the worker (or an idle callback), caches it and
// paints it on the canvas. It watches the theme, the direction, the window size and the marked elements itself.
import { INKS, paint, renderScene, type Frame, type Rect, type Rgb, type SceneParams } from "./scene.ts";
import type { SceneName } from "./scenes.ts";
import type { Done, Job } from "./worker.ts";

const CELL = 2;
const BAR_HEIGHT = 56;
const FOCAL_IN_OPEN = 0.58;
const FOCAL_ALONG_PAGE = 0.84;
const SETTLE_MS = 140;
const CACHED_FRAMES = 16;

const frames = new Map<string, Promise<Frame>>();
const waiting = new Map<number, { params: SceneParams; done: (frame: Frame) => void }>();
let worker: Worker | null | undefined;
let jobs = 0;

function whenIdle(params: SceneParams, done: (frame: Frame) => void) {
  const run = () => done(renderScene(params));
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 600 });
  else setTimeout(run, 0);
}

function startWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<Done>) => {
      const job = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      job?.done({ cols: e.data.cols, rows: e.data.rows, cells: e.data.cells });
    };
    // A worker that cannot load or throws hands its jobs to the idle path, and later frames go there too.
    w.onerror = () => {
      worker = null;
      for (const job of waiting.values()) whenIdle(job.params, job.done);
      waiting.clear();
    };
    return w;
  } catch {
    return null;
  }
}

function frameFor(params: SceneParams): Promise<Frame> {
  const key = JSON.stringify(params), hit = frames.get(key);
  if (hit) {
    frames.delete(key);
    frames.set(key, hit);
    return hit;
  }
  const made = new Promise<Frame>((done) => {
    if (worker === undefined) worker = startWorker();
    if (!worker) return whenIdle(params, done);
    const id = ++jobs;
    waiting.set(id, { params, done });
    worker.postMessage({ id, params } satisfies Job);
  });
  frames.set(key, made);
  if (frames.size > CACHED_FRAMES) frames.delete(frames.keys().next().value!);
  return made;
}

const round = (r: DOMRect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });

let faded = false;

/** Draws `scene` on `canvas` and keeps it current. Returns the function that stops watching. */
export function mountArt(canvas: HTMLCanvasElement, scene: SceneName): () => void {
  const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
  const probe = ctx && document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ctx || !probe) return () => {};
  const root = document.documentElement;
  let shown = "", timer = 0, stopped = false;
  canvas.dataset.scene = scene;

  const toRgb = (value: string): Rgb => {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = value;
    probe.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = probe.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  };

  const marked = new ResizeObserver(() => soon(false));
  const refresh = () => {
    const width = innerWidth, height = innerHeight;
    if (!width || !height) return;
    const style = getComputedStyle(canvas), inks = INKS.map((name) => style.getPropertyValue(`--art-${name}`).trim());
    if (inks.some((value) => !value)) return;
    const rtl = root.dir === "rtl", open = document.querySelector("[data-art-open]")?.getBoundingClientRect();
    const clearEls = [...document.querySelectorAll("[data-art-clear]")];
    marked.disconnect();
    for (const el of [...clearEls, ...document.querySelectorAll("[data-art-open]")]) marked.observe(el);
    const along = (k: number, start: number, size: number) => start + size * (rtl ? 1 - k : k);
    const params: SceneParams = {
      scene, width, height, cell: CELL, rtl, night: root.dataset.mode === "dark", barHeight: BAR_HEIGHT,
      focalX: Math.round(open && open.width > 0 ? along(FOCAL_IN_OPEN, open.x, open.width) : along(FOCAL_ALONG_PAGE, 0, width)),
      ...(open && open.width > 0 ? { openWidth: Math.round(open.width) } : {}),
      clear: clearEls.map((el) => round(el.getBoundingClientRect())).filter((r) => r.width > 0 && r.height > 0),
    };
    const want = JSON.stringify([params, inks]);
    if (want === shown) return;
    shown = want;
    void frameFor(params).then((frame) => {
      if (stopped || shown !== want) return;
      canvas.width = frame.cols;
      canvas.height = frame.rows;
      ctx.putImageData(new ImageData(paint(frame, inks.map(toRgb)), frame.cols, frame.rows), 0, 0);
      // The scenery fades in once, on the page's first paint. A screen change after that swaps it at once: a fade
      // there would drop the page to bare paper on every visit to another screen.
      if (faded) canvas.classList.add("art-now");
      canvas.classList.add("art-on");
      faded = true;
    });
  };
  // A resize restarts the wait; other changes only start one, so a busy page cannot put the redraw off for ever.
  function soon(restart: boolean) {
    if (timer && !restart) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = 0;
      refresh();
    }, SETTLE_MS);
  }
  const onResize = () => soon(true);
  const theme = new MutationObserver(refresh);
  const page = new MutationObserver(() => soon(false));
  theme.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-mode", "dir"] });
  page.observe(document.body, { childList: true, subtree: true });
  addEventListener("resize", onResize);
  // After the first layout, so the marked elements of the screen that mounted with the art are measured.
  const first = requestAnimationFrame(refresh);

  return () => {
    stopped = true;
    cancelAnimationFrame(first);
    clearTimeout(timer);
    theme.disconnect();
    page.disconnect();
    marked.disconnect();
    removeEventListener("resize", onResize);
  };
}
