import { useSyncExternalStore } from 'react'

// App instalable (PWA): Chrome y Edge avisan con "beforeinstallprompt" que se
// puede instalar; se guarda ese aviso y el botón "Descargar la app" lo usa.

interface AvisoInstalacion extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let aviso: AvisoInstalacion | null = null
const oyentes = new Set<() => void>()
const avisar = () => oyentes.forEach((f) => f())

export function prepararInstalacion() {
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => undefined) })
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    aviso = e as AvisoInstalacion
    avisar()
  })
  window.addEventListener('appinstalled', () => { aviso = null; avisar() })
}

/** Ya abierta como app instalada (ventana propia). */
export const enAppInstalada = () => window.matchMedia('(display-mode: standalone)').matches

export function useInstalacion() {
  const disponible = useSyncExternalStore(
    (f) => { oyentes.add(f); return () => oyentes.delete(f) },
    () => aviso !== null,
  )
  async function instalar(): Promise<'instalando' | 'manual'> {
    if (!aviso) return 'manual'
    await aviso.prompt()
    await aviso.userChoice
    aviso = null
    avisar()
    return 'instalando'
  }
  return { disponible, instalada: enAppInstalada(), instalar }
}
