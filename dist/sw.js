// v7 offline cache. Versioned name: bump CACHE when releasing so old caches are dropped.
const CACHE = 'mons-mouton-vr-v7';
const BASE = '/mons-mouton-vr/';
const PRECACHE = [
  BASE, BASE + 'index.html', BASE + 'terrain.json', BASE + 'lowarms_rover.glb',
  BASE + 'draco/draco_decoder.js', BASE + 'draco/draco_wasm_wrapper.js', BASE + 'draco/draco_decoder.wasm'
];

// Cache the hashed scripts and styles referenced by the current page, including on the first visit.
async function cachePageAssets(c, html) {
  const urls = new Set();
  for (const m of html.matchAll(/(?:src|href)=["']([^"']+\/assets\/[^"']+)["']/g)) {
    const u = new URL(m[1], new URL(BASE, self.location.origin));
    if (u.origin === self.location.origin) urls.add(u.pathname);
  }
  await Promise.all([...urls].map(async (u) => {
    if (!(await c.match(u))) await c.add(u);
  }));
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    const get = (u) => c.add(new Request(u, { cache: 'reload' }));
    await Promise.all(PRECACHE.filter((u) => !u.includes('draco/draco_wasm_wrapper') && !u.includes('draco/draco_decoder.wasm')).map(get));
    await Promise.all(PRECACHE.filter((u) => u.includes('draco/draco_wasm_wrapper') || u.includes('draco/draco_decoder.wasm')).map((u) => get(u).catch(() => null)));
    const page = await c.match(BASE + 'index.html');
    await cachePageAssets(c, await page.text());
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('mons-mouton-vr-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
  // navigations and the page itself: network first so new releases roll out, cache when offline
  if (req.mode === 'navigate' || url.pathname === BASE || url.pathname === BASE + 'index.html') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil((async () => {
            const c = await caches.open(CACHE);
            const html = await copy.text();
            await cachePageAssets(c, html);
            await c.put(BASE + 'index.html', new Response(html, { status: res.status, headers: res.headers }));
          })());
        }
        return res;
      } catch (err) {
        const c = await caches.open(CACHE);
        return (await c.match(BASE + 'index.html')) || (await c.match(BASE)) || Response.error();
      }
    })());
    return;
  }
  // assets (hashed JS, GLB, terrain, decoder): cache first, then network and store
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res && res.ok) {
      const copy = res.clone();
      e.waitUntil(c.put(req, copy));
    }
    return res;
  })());
});
