// Service worker de MONTO.
//
// Objetivo modesto: que la app abra al toque y también sin señal.
// Los datos NO pasan por acá — de eso se encarga la caché de Firestore.
// Acá solo viven los archivos de la app y el SDK de Firebase.

const VERSION = "monto-v1";
const SHELL = `${VERSION}-shell`;
const VENDOR = `${VERSION}-vendor`;

const FILES = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./firebase-config.js",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(SHELL)
      .then((c) => c.addAll(FILES))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // El SDK de Firebase viene versionado en la URL: no cambia nunca.
  // Cache-first, así la app arranca offline.
  if (url.hostname === "www.gstatic.com" && url.pathname.includes("/firebasejs/")) {
    e.respondWith(
      caches.match(req).then((hit) =>
        hit || fetch(req).then((res) => {
          const copy = res.clone();
          caches.open(VENDOR).then((c) => c.put(req, copy)).catch(() => {});
          return res;
        })
      )
    );
    return;
  }

  // Nada de meterse con las APIs de Firestore / Auth: van derecho a la red.
  if (url.origin !== self.location.origin) return;

  // Archivos propios: red primero (para que un deploy nuevo se vea enseguida),
  // con la caché como red de contención si no hay señal.
  e.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(SHELL).then((c) => c.put(req, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match("./index.html")))
  );
});
