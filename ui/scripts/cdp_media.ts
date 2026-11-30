// Emulates media features on the page an agent-browser session drives, over the session's CDP endpoint.
// agent-browser's `set media` has no prefers-reduced-transparency, and Chrome on a machine with transparency
// effects turned off reports `reduce`, which would screenshot every glass surface as its solid fallback.
type Pending = (message: { result?: unknown; error?: { message: string } }) => void;

export type MediaEmulator = { set: (theme: "light" | "dark") => Promise<void>; close: () => void };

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
    set: async (theme) => {
      await send(
        "Emulation.setEmulatedMedia",
        {
          features: [
            { name: "prefers-color-scheme", value: theme },
            { name: "prefers-reduced-transparency", value: "no-preference" },
          ],
        },
        sessionId,
      );
    },
    close: () => ws.close(),
  };
}
