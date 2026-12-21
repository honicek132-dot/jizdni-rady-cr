// Lehký PWA Service Worker – umožňuje instalaci „Přidat na plochu“ v mobilu a rychlé načítání
const CACHE_NAME = 'jr-cr-pwa-v1';

self.addEventListener('install', event => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  // Živá data a API vždy čerstvě ze sítě
  if (event.request.method !== 'GET' || event.request.url.includes('/api/')) return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});
