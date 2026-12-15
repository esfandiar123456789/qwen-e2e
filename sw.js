importScripts("./e2e-crypto-classic.js", "./sw-core.js", "./config.js");

self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", event => {
  const route = qwenSW.routeRequest(event.request.url, self.registration.scope);
  if (route === null) return;
  if (route.blocked || event.request.destination === "serviceworker") {
    event.respondWith(new Response(null, { status: 404 }));
    return;
  }
  event.respondWith((async () => {
    try {
      const config = await qwenConfig.load();
      if (config) {
        const response = await qwenSW.handleRequest(event.request, route.path, config);
        return await qwenSW.rewriteUiResponse(event.request, self.registration.scope, response);
      }
      if (event.request.mode !== "navigate") return new Response(null, { status: 503 });
      const launcher = self.registration.scope.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
      return new Response(
        '<!doctype html><meta charset="utf-8"><title>Qwen setup</title>' +
        '<p><a href="' + launcher + '">Set up the encrypted connection</a></p>',
        { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    } catch (error) {
      return qwenSW.failure(error);
    }
  })());
});
