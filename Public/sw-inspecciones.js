// ========================================================================
// Inspección de almacén — copia de la página en el celular (service worker).
//
// MIGRACIÓN #72 (01/12/2026, pedido por Julio): que el módulo abra aunque
// se recargue sin señal dentro del almacén. Mismo funcionamiento que
// sw-caja-roja.js: lo registra js/inspecciones/app.js con alcance
// '/inspecciones', así que SOLO actúa sobre esta página. No guarda datos
// (la inspección y la cola de envío las guarda app.js); las llamadas a
// /api/... van siempre directo al servidor.
//
// Responde primero con el servidor (las actualizaciones llegan apenas hay
// señal) y, si no hay red o tarda más de 4 s, con la copia guardada.
// Si se agrega un archivo nuevo al módulo, sumarlo a ARCHIVOS y subir
// VERSION (inspecciones-v2, v3...).
// ========================================================================

const VERSION = 'inspecciones-v1';
const ESPERA_RED_MS = 4000;

const ARCHIVOS = [
  '/inspecciones.html',
  '/css/comun.css',
  '/css/inspecciones.css',
  '/js/comun.js',
  '/js/inspecciones/app.js',
  '/favicon.png',
  '/fonts/rubik/rubik.css',
  '/fonts/rubik/rubik-latin-wght-normal.woff2',
  '/fonts/rubik/rubik-latin-ext-wght-normal.woff2',
  '/fonts/rubik/rubik-latin-wght-italic.woff2',
  '/fonts/rubik/rubik-latin-ext-wght-italic.woff2',
  '/css/vendor/fontawesome/css/all.min.css',
  '/css/vendor/fontawesome/webfonts/fa-solid-900.woff2',
  '/css/vendor/fontawesome/webfonts/fa-regular-400.woff2',
  '/css/vendor/fontawesome/webfonts/fa-brands-400.woff2',
  '/marca/logo-vertical.png',
  '/marca/logo-horizontal-ng.png',
  '/marca/logo-horizontal.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      // Uno por uno: si un archivo falla, los demás igual quedan guardados.
      .then((cache) => Promise.all(ARCHIVOS.map((url) =>
        cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(
        claves.filter((c) => c.startsWith('inspecciones-') && c !== VERSION).map((c) => caches.delete(c))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!ARCHIVOS.includes(url.pathname)) return; // /api/... y todo lo demás: normal
  event.respondWith(redPrimero(req, url.pathname));
});

function conLimite(promesa, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('sin respuesta del servidor')), ms);
    promesa.then((r) => { clearTimeout(t); resolve(r); }, (e) => { clearTimeout(t); reject(e); });
  });
}

async function redPrimero(req, clave) {
  const cache = await caches.open(VERSION);
  try {
    const resp = await conLimite(fetch(req), ESPERA_RED_MS);
    if (resp && resp.ok) {
      cache.put(clave, resp.clone()).catch(() => {});
      return resp;
    }
    // El servidor respondió con error (404/500): mejor la copia, si hay.
    return (await cache.match(clave)) || resp;
  } catch (e) {
    const guardada = await cache.match(clave);
    if (guardada) return guardada;
    throw e;
  }
}
