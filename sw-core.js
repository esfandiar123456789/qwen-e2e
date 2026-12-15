/* Shared by the classic worker, launcher, and Node tests. */
globalThis.qwenSW = (() => {
  const { buildRequest, frames, HEAD, DATA, END, ERROR } = globalThis.qwenCrypto;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const staticFiles = new Set([
    "", "index.html", "launcher.js", "sw.js", "sw-core.js", "config.js",
    "e2e-crypto.js", "e2e-crypto-classic.js", "manifest.webmanifest",
  ]);

  function routeRequest(url, scope) {
    const target = new URL(url);
    const base = new URL(scope);
    if (target.origin !== base.origin) return null;
    const path = target.pathname;
    const inScope = path.startsWith(base.pathname);
    const relative = inScope ? path.slice(base.pathname.length) : null;
    if (inScope && (staticFiles.has(relative) || relative.startsWith("simple/"))) return null;
    const upstream = relative === null ? path :
      relative.startsWith("ui/") ? relative.slice(2) : "/" + relative;
    return { path: upstream + target.search, blocked: upstream === "/service-worker.js" };
  }

  async function sealRequest(request, path, key) {
    const body = request.body === null ? null : new Uint8Array(await request.arrayBuffer());
    return buildRequest(key, request.method, path, request.headers.get("Content-Type"),
      body, request.headers.get("Accept"));
  }

  function failure(error) {
    return new Response(JSON.stringify({
      error: { message: "qwen-e2e: " + error.message },
    }), { status: 502, headers: { "Content-Type": "application/json" } });
  }

  async function streamResponse(response, key, id) {
    const iterator = frames(response, key, id);
    async function nextFrame() {
      const { value, done } = await iterator.next();
      if (done) throw new Error("Missing response frame");
      if (value.kind === ERROR) {
        const { error } = JSON.parse(decoder.decode(value.payload));
        if (typeof error !== "string" || !error) throw new Error("Invalid response ERROR");
        throw new Error(error);
      }
      if (value.kind === END) await iterator.next(); // Verify that END is the last frame.
      return value;
    }

    try {
      const head = await nextFrame();
      if (head.kind !== HEAD) throw new Error("Missing response HEAD");
      const { status, headers } = JSON.parse(decoder.decode(head.payload));
      const contentType = headers["content-type"];
      if (!Number.isInteger(status) || status < 200 || status > 599 ||
          typeof contentType !== "string" || /[\0\r\n]/.test(contentType)) {
        throw new Error("Invalid response HEAD");
      }
      const options = { status, headers: { "Content-Type": contentType } };
      let first = await nextFrame();
      if (first.kind === END) return new Response(null, options);
      if ([204, 205, 304].includes(status)) throw new Error("Unexpected response body");

      const body = new ReadableStream({
        async pull(controller) {
          try {
            const frame = first || await nextFrame();
            first = null;
            if (frame.kind === DATA) controller.enqueue(frame.payload);
            else controller.close();
          } catch (error) {
            controller.error(error);
            await iterator.return();
          }
        },
        cancel() {
          return iterator.return();
        },
      });
      return new Response(body, options);
    } catch (error) {
      await iterator.return();
      return failure(error);
    }
  }

  async function handleRequest(request, path, config, transport = fetch) {
    try {
      const { id, blob } = await sealRequest(request, path, config.req);
      const relay = await transport(new URL("/e2e/v1", config.endpoint), {
        method: "POST", headers: { "Content-Type": "text/plain" }, body: blob,
        credentials: "omit", redirect: "error", cache: "no-store",
        referrerPolicy: "no-referrer", signal: request.signal,
      });
      return await streamResponse(relay, config.resp, id);
    } catch (error) {
      return failure(error);
    }
  }

  const relayUiPolicy = `<style>
[data-slot="input-area"] button:has(:is(svg.lucide-mic, svg.lucide-mic-off)) {
  display: none !important;
}
</style>
<script>
window.WebSocket = class WebSocket {
  constructor() {
    throw new Error("WebSockets are not available through the encrypted relay");
  }
};
</script>`;

  async function rewriteUiResponse(request, scope, response) {
    const url = new URL(request.url);
    const ui = new URL("ui/", scope);
    const mime = response.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
    if (request.method !== "GET" || url.origin !== ui.origin ||
        !url.pathname.startsWith(ui.pathname) || response.status !== 200 || mime !== "text/html") {
      return response;
    }

    const html = await response.text();
    const body = html.replace(/<head\b[^>]*>/i, head => head + "\n" + relayUiPolicy);
    return new Response(body, { status: response.status, headers: response.headers });
  }

  return { routeRequest, handleRequest, rewriteUiResponse, failure };
})();
