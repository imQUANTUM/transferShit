"use strict";
/* Ek baar khulne ke baad website bina internet ke bhi khulegi (hotspot par kaam aata hai). */
const CACHE = "phone-transfer-1";
const FILES = ["./", "index.html", "app.js", "link.js", "transfer.js", "store.js", "qr.js", "jsqr.js", "font.woff2", "icon.png", "manifest.webmanifest"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(all => Promise.all(all.filter(k => k.startsWith("phone-transfer-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});
