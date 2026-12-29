// Keeps a copy of the page on the phone, so it still opens with weak signal.
// It uses the newest version when online.
const VERSION = "7";
const CACHE = `vehicle-alert-${VERSION}`;
// ?v= makes sure that files from two different versions are never mixed.
const FILES = [new Request("./", { cache: "reload" }),
  ...["style.css", "app.js", "logic.js", "sound.js", "mic-worklet.js", "config.json"].map((f) => `${f}?v=${VERSION}`),
  "models/yamnet.tflite", "vendor/mediapipe-1.1.1/audio_bundle.mjs",
  "vendor/mediapipe-1.1.1/audio_wasm_internal.js", "vendor/mediapipe-1.1.1/audio_wasm_internal.wasm"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys()
    .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request)));
});
