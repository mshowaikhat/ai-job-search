// Preloaded for every test (bunfig.toml): a test that reaches past localhost fails at once, instead of waiting on a
// real site until the timeout, which under load is what made unrelated tests fail at random.
const real = globalThis.fetch;
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!LOCAL.has(url.hostname)) return Promise.reject(new Error(`tests do not reach the network: ${url.href}`));
    return real(input, init);
  },
  real,
);
