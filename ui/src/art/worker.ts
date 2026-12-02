import { renderScene, type SceneParams } from "./scene.ts";

export type Job = { id: number; params: SceneParams };
export type Done = { id: number; cols: number; rows: number; cells: Uint8Array };

// The project compiles against the DOM library only, so the worker's own global is described here.
const scope = self as unknown as { onmessage: ((e: MessageEvent<Job>) => void) | null; postMessage(message: Done, transfer: Transferable[]): void };

scope.onmessage = (e) => {
  const frame = renderScene(e.data.params);
  scope.postMessage({ id: e.data.id, ...frame }, [frame.cells.buffer]);
};
