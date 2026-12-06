import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';

// Generates sw.js with the list of every emitted file, so the app works offline after the first load.
function serviceWorker(): Plugin {
  return {
    name: 'dojo-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const publicFiles = ['manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
      const all = ['./', ...files, ...publicFiles];
      const version = createHash('sha256').update(all.join('\n')).digest('hex').slice(0, 12);
      const source = `// Generated at build time. Cache-first for build assets, network-first for the page.
const CACHE = 'backend-dojo-${version}';
const PRECACHE = ${JSON.stringify(all)};
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('backend-dojo-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('./', copy));
        return res;
      }).catch(() => caches.match('./')),
    );
    return;
  }
  event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  base: '/backend-dojo/',
  plugins: [serviceWorker()],
  build: { target: 'es2020' },
});
