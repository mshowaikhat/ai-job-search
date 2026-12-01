// One CDP connection to the page an agent-browser session drives, held for the whole session: it emulates media
// features, evaluates scripts and collects console messages and page errors. agent-browser's `set media` has no
// prefers-reduced-transparency, and Chrome on a machine with transparency effects turned off reports `reduce`, which
// would screenshot every glass surface as its solid fallback. Scripts, console and errors go over this connection
// rather than `agent-browser eval`, `console` and `errors` because each CLI command opens loopback connections of its
// own: at the thousands of commands a shots run sends, Windows ran out of ephemeral ports (TIME_WAIT holds each closed
// one for two minutes), and agent-browser, unable to reach its daemon, replaced the live browser with a blank one.
type Pending = (message: { result?: unknown; error?: { message: string } }) => void;

export type MediaFeature = { name: string; value: string };
// The shapes `agent-browser console` and `errors` give, so a page check reads either the same way.
export type ConsoleMessage = { type: string; text: string };
export type PageError = { text: string; line: number; column: number; url: string | null };
export type MediaEmulator = {
  set: (theme: "light" | "dark", extra?: MediaFeature[]) => Promise<void>;
  // Runs a script in the page, awaiting a promise it ends in, and gives back its value as `agent-browser eval` does.
  evaluate: (script: string) => Promise<unknown>;
  // What the page logged and threw since the last clear.
  console: () => ConsoleMessage[];
  errors: () => PageError[];
  clearConsole: () => void;
  clearErrors: () => void;
  latinFonts: () => Promise<{ text: string; fonts: string[] }[]>;
  close: () => void;
};

type DomNode = { nodeId: number; nodeType: number; localName?: string; nodeValue?: string; children?: DomNode[] };

const EVAL_TIMEOUT_MS = 60_000;

type RemoteValue = { value?: unknown; description?: string };
type ExceptionDetails = { text: string; lineNumber: number; columnNumber: number; url?: string; exception?: { description?: string } };
type Evaluated = { result: RemoteValue; exceptionDetails?: ExceptionDetails };

export async function mediaEmulator(cdpUrl: string, pageUrlPrefix: string): Promise<MediaEmulator> {
  const ws = new WebSocket(cdpUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error(`cannot reach ${cdpUrl}`));
  });
  let nextId = 0;
  let sessionId = "";
  const pending = new Map<number, Pending>();
  let logged: ConsoleMessage[] = [];
  let thrown: PageError[] = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id !== undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
      return;
    }
    if (message.sessionId !== sessionId) return;
    if (message.method === "Runtime.consoleAPICalled") {
      const { type, args } = message.params as { type: string; args: RemoteValue[] };
      logged.push({ type, text: args.map((a) => (typeof a.value === "string" ? a.value : (a.description ?? String(a.value)))).join(" ") });
    } else if (message.method === "Runtime.exceptionThrown") {
      const d = (message.params as { exceptionDetails: ExceptionDetails }).exceptionDetails;
      thrown.push({ text: d.exception?.description ?? d.text, line: d.lineNumber, column: d.columnNumber, url: d.url ?? null });
    }
  };
  const send = <T>(method: string, params: object = {}, session?: string) =>
    new Promise<T>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result as T)));
      ws.send(JSON.stringify({ id, method, params, sessionId: session }));
    });

  const { targetInfos } = await send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets");
  const page = targetInfos.find((t) => t.type === "page" && t.url.startsWith(pageUrlPrefix));
  if (!page) throw new Error(`no page at ${pageUrlPrefix} among ${targetInfos.length} targets`);
  ({ sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
  await send("Runtime.enable", {}, sessionId);
  // Runtime.enable replays what the page logged before it; collecting starts from here, as after a clear.
  logged = [];
  thrown = [];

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
    evaluate: async (script) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`eval did not settle in ${EVAL_TIMEOUT_MS / 1000}s: ${script.slice(0, 80)}`)), EVAL_TIMEOUT_MS);
      });
      try {
        const out = await Promise.race([
          send<Evaluated>("Runtime.evaluate", { expression: script, awaitPromise: true, returnByValue: true }, sessionId),
          late,
        ]);
        if (out.exceptionDetails) throw new Error(`Evaluation error: ${out.exceptionDetails.exception?.description ?? out.exceptionDetails.text}`);
        return out.result.value;
      } finally {
        clearTimeout(timer);
      }
    },
    // Every rendered element under <main> and the bar whose own text has a Latin letter, with the fonts Chrome drew
    // that text in (CSS.getPlatformFontsForNode): what a screenshot shows, not what the stack asks for.
    latinFonts: async () => {
      await send("DOM.enable", {}, sessionId);
      await send("CSS.enable", {}, sessionId);
      const { root } = await send<{ root: DomNode }>("DOM.getDocument", { depth: -1 }, sessionId);
      const found: { text: string; fonts: string[] }[] = [];
      const visit = async (n: DomNode, inside: boolean) => {
        const here = inside || (n.nodeType === 1 && (n.localName === "main" || n.localName === "nav"));
        if (n.nodeType === 1 && /^(script|style|head|template|svg)$/.test(n.localName ?? "")) return;
        const own = (n.children ?? []).filter((c) => c.nodeType === 3).map((c) => c.nodeValue ?? "").join("");
        if (here && n.nodeType === 1 && /[A-Za-z]/.test(own)) {
          const { fonts } = await send<{ fonts: { familyName: string }[] }>("CSS.getPlatformFontsForNode", { nodeId: n.nodeId }, sessionId);
          if (fonts.length) found.push({ text: own.trim().replace(/\s+/g, " "), fonts: fonts.map((f) => f.familyName) });
        }
        for (const c of n.children ?? []) await visit(c, here);
      };
      await visit(root, false);
      await send("CSS.disable", {}, sessionId);
      return found;
    },
    console: () => logged,
    errors: () => thrown,
    clearConsole: () => void (logged = []),
    clearErrors: () => void (thrown = []),
    close: () => ws.close(),
  };
}
