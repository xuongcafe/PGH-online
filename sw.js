const CACHE_NAME = "pgh-static-v2-6-2-print-ios-v81-runam-account-online"
const APP_ROOT_URL = new URL("./", self.location.href);
const APP_ROOT_PATH = APP_ROOT_URL.pathname;
const APP_INDEX_PATH = new URL("index.html", APP_ROOT_URL).pathname;
const APP_SHELL = [
  "./",
  "./index.html",
  "./offline-storage.js?v=runam-20261204-logo-v2",
  "./app.js?v=runam-20261204-v53",
  "./history-migration-worker.js",
  "./setup.html",
  "./runam-online.css",
  "./fonts/fonts.css",
  "./fonts/bevietnampro-latin-400.woff2",
  "./fonts/bevietnampro-latin-500.woff2",
  "./fonts/bevietnampro-latin-600.woff2",
  "./fonts/bevietnampro-latin-700.woff2",
  "./fonts/bevietnampro-latin-800.woff2",
  "./fonts/bevietnampro-latin-ext-400.woff2",
  "./fonts/bevietnampro-latin-ext-500.woff2",
  "./fonts/bevietnampro-latin-ext-600.woff2",
  "./fonts/bevietnampro-latin-ext-700.woff2",
  "./fonts/bevietnampro-latin-ext-800.woff2",
  "./fonts/bevietnampro-vietnamese-400.woff2",
  "./fonts/bevietnampro-vietnamese-500.woff2",
  "./fonts/bevietnampro-vietnamese-600.woff2",
  "./fonts/bevietnampro-vietnamese-700.woff2",
  "./fonts/bevietnampro-vietnamese-800.woff2",
  "./fonts/inter-latin-400.woff2",
  "./fonts/inter-latin-ext-400.woff2",
  "./fonts/inter-vietnamese-400.woff2",
  "./fonts/playfairdisplay-latin-400.woff2",
  "./fonts/playfairdisplay-latin-ext-400.woff2",
  "./fonts/playfairdisplay-vietnamese-400.woff2",
  "./fonts/roboto-latin-400.woff2",
  "./fonts/roboto-latin-ext-400.woff2",
  "./fonts/roboto-vietnamese-400.woff2",
  "./manus-routes.json",
  "./manifest.webmanifest",
  "./vendor/react.production.min.js",
  "./vendor/react-dom.production.min.js",
  "./vendor/jsQR.js",
  "./vendor/qrcode.js",
  "./vendor/qrcode_UTF8.js",
  "./vendor/html2pdf.bundle-0.10.1.min.js",
  "./icons/favicon.png",
  "./icons/apple-touch-icon.png",
].map(path => new URL(path, APP_ROOT_URL).href);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith("pgh-static-") && key !== CACHE_NAME).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || !url.pathname.startsWith(APP_ROOT_PATH) || url.pathname.includes("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) caches.open(CACHE_NAME).then(cache => cache.put(APP_INDEX_PATH, response.clone()));
      return response;
    }).catch(async () => (await caches.match(APP_INDEX_PATH)) || (await caches.match(APP_ROOT_PATH))));
    return;
  }
  event.respondWith(caches.match(request).then(cached => {
    if (cached) return cached;
    return fetch(request).then(response => {
      if (response.ok && response.type === "basic") caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
      return response;
    });
  }));
});
