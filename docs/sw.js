// Keeps a copy of the page on the phone, so it still opens with weak signal.
// It uses the newest version when online.
const CACHE = "vehicle-alert";
const FILES = ["./", "style.css", "app.js", "logic.js", "mic-worklet.js", "config.json",
  "models/yamnet.tflite", "vendor/audio_bundle.mjs",
  "vendor/wasm/audio_wasm_internal.js", "vendor/wasm/audio_wasm_internal.wasm"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
