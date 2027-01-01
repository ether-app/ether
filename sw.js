// ── ÉTHER Service Worker ─────────────────────────────────────────────
// Utilise self.registration.scope pour fonctionner en sous-répertoire
// (GitHub Pages : /ether/) comme en racine (localhost)

const VERSION = 'ether-v1.16';

self.addEventListener('install', e => {
  const scope = self.registration.scope;
  const ASSETS = [
    '', 'app.html', 'manifest.json',
    'src/style.css', 'src/config.js', 'src/crypto.js',
    'src/store.js', 'src/vault.js', 'src/peer.js', 'src/ui.js',
    'src/app.js', 'src/voice.js', 'src/sync.js', 'src/chunks.js',
    'src/vendor/peerjs.min.js', 'src/vendor/qrcode.min.js', 'src/vendor/jsQR.js',
    'src/radio/packet.js', 'src/radio/radio.js', 'src/radio/meshtastic.js',
  ].map(p => scope + p);

  e.waitUntil(
    caches.open(VERSION)
      // cache: 'reload' contourne le cache HTTP : sinon une mise à jour peut
      // mélanger anciens et nouveaux fichiers (ex. fonction introuvable au démarrage)
      .then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
      .catch(() => {}) // ne pas bloquer si un asset manque
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== VERSION).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  if (!e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request))
  );
});
