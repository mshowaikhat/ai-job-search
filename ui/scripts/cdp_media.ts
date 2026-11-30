// Emulates media features on the page an agent-browser session drives, over the session's CDP endpoint.
// agent-browser's `set media` has no prefers-reduced-transparency, and Chrome on a machine with transparency
// effects turned off reports `reduce`, which would screenshot every glass surface as its solid fallback.
type Pending = (message: { result?: unknown; error?: { message: string } }) => void;

export type MediaFeature = { name: string; value: string };
export type MediaEmulator = {
  set: (theme: "light" | "dark", extra?: MediaFeature[]) => Promise<void>;
  // A touch screen, so ui-sdk's presentation="auto" picks the sheet, as on a phone.
  touch: () => Promise<void>;
  close: () => void;
};

export async function mediaEmulator(cdpUrl: string, pageUrlPrefix: string): Promise<MediaEmulator> {
  const ws = new WebSocket(cdpUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error(`cannot reach ${cdpUrl}`));
  });
  let nextId = 0;
  const pending = new Map<number, Pending>();
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const send = <T>(method: string, params: object = {}, sessionId?: string) =>
    new Promise<T>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result as T)));
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

  const { targetInfos } = await send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets");
  const page = targetInfos.find((t) => t.type === "page" && t.url.startsWith(pageUrlPrefix));
  if (!page) throw new Error(`no page at ${pageUrlPrefix} among ${targetInfos.length} targets`);
  const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId: page.targetId, flatten: true });

  return {
    set: async (theme, extra = []) => {
      await send(
        "Emulation.setEmulatedMedia",
        {
          // Keyed by name, so an `extra` feature replaces a default (reduced transparency back on).
          features: [
            ...new Map(
              [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-transparency", value: "no-preference" }, ...extra].map(
                (f) => [f.name, f],
              ),
            ).values(),
          ],
        },
        sessionId,
      );
    },
    touch: async () => {
      await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
    },
    close: () => ws.close(),
  };
}
