"use strict";
/* Ek baar khulne ke baad website bina internet ke bhi khulegi. Koi file badlo to V ka number yahan, index.html aur transfer.js teeno mein badhao. */
const V = 2, CACHE = "phone-transfer-" + V;
const FILES = ["./", "index.html", "font.woff2", "icon.png", "manifest.webmanifest", ...["app", "link", "room", "transfer", "store", "qr", "jsqr"].map(f => `${f}.js?v=${V}`)];
self.addEventListener("install", e => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(FILES.map(f => new Request(f, { cache: "reload" })));
  const page = await (await cache.match("index.html")).text();
  if (!page.includes(`app.js?v=${V}"`)) { await caches.delete(CACHE); throw new Error("purana page mila, baad mein dobara"); }       // aadha naya aadha purana kabhi save mat karo
  await self.skipWaiting();
})()));
self.addEventListener("activate", e => e.waitUntil((async () => {
  const old = (await caches.keys()).filter(k => k.startsWith("phone-transfer-") && k !== CACHE);
  await Promise.all(old.map(k => caches.delete(k)));
  await self.clients.claim();
  if (old.includes("phone-transfer-1")) for (const c of await self.clients.matchAll({ type: "window" })) c.navigate(c.url).catch(() => {});       // sabse pehla version khud reload nahi hota tha
})()));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(hit => hit || fetch(e.request)));
});
