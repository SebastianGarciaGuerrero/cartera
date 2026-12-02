// Service worker de la app instalable.
// No guarda datos ni la app en caché (cada deploy se ve al tiro): solo, si no
// hay internet al abrir una pantalla, muestra un aviso en vez del error del navegador.
const AVISO = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Sin conexión</title><body style="font-family:system-ui;background:#1c1c20;color:#eee;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-weight:600">Sin conexión</h1><p>La Plataforma necesita internet. Revisa tu conexión y vuelve a intentar.</p>
<button onclick="location.reload()" style="padding:10px 18px;border:0;border-radius:8px;cursor:pointer">Reintentar</button></div>`

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  // La página se pide en paralelo mientras el worker despierta (no agrega espera).
  if (self.registration.navigationPreload) await self.registration.navigationPreload.enable()
  await self.clients.claim()
})()))
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return
  e.respondWith((async () => {
    try {
      return (await e.preloadResponse) || (await fetch(e.request))
    } catch {
      return new Response(AVISO, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    }
  })())
})
