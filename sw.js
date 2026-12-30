// Offline cache for 4th Rock Mons Mouton Rover Engineering Simulation (v11 — Immersive Lunar Ephemeris & Quest 2 VR)
const CACHE = 'mmvr-v11';
const PRECACHE = [
  './',
  './index.html',
  './mesa_manifest.json',
  './mesa_quadtree_0.bin',
  './mesa_quadtree_1.bin',
  './mesa_quadtree_2.bin',
  './mesa_quadtree_3.bin',
  './orbital_shadow_boulders.json',
  './dtm_relief_unverified.json',
  './mesa_overview.png',
  './lowarms_body_v8.glb',
  './draco/draco_decoder.js',
  './draco/draco_wasm_wrapper.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then(async (c) => {
      await c.addAll(PRECACHE).catch(() => {});
      try {
        const html = await (await fetch('./index.html', { cache: 'reload' })).text();
        const m = html.match(/src="(\.\/assets\/[^"]+\.js)"/);
        if (m) await c.add(m[1]).catch(() => {});
      } catch {}
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => {
      const net = fetch(e.request).then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, clone));
        }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
