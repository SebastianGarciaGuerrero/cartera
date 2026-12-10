import axios from 'axios'
import type { AxiosError, InternalAxiosRequestConfig } from 'axios'

// Cliente HTTP central.
//
// Seguridad de la sesión:
//  - El access token (15 min) vive SOLO en memoria de esta pestaña: no va a
//    localStorage, así un script inyectado no puede robarlo para usarlo
//    después.
//  - La sesión larga es una cookie httpOnly que JavaScript no puede leer;
//    con ella se pide un access token nuevo (/auth/refresh) al cargar la
//    página y cuando el actual vence. Si dos peticiones fallan a la vez,
//    se hace un solo refresh y ambas se reintentan.

// MODO DEMO (npm run build:demo): sin servidor, los datos viven en el
// navegador. Sirve para publicar solo el frontend (ej. Vercel).
export const ES_DEMO = import.meta.env.MODE === 'demo'

let accessToken: string | null = null

export function fijarToken(token: string | null) {
  accessToken = token
}

// La cookie de sesión es UNA por navegador: la app instalada y las pestañas la
// comparten. Si en otra ventana entra otra cuenta, al renovar el token aquí
// llegaría el de esa otra cuenta y lo que se guardara quedaría a su nombre.
// Por eso se compara con la persona que se ve en pantalla: si cambió, no se
// envía nada más y la ventana se recarga mostrando la cuenta real.
let usuarioEnPantalla: string | null = null
const CLAVE_CAMBIO = 'cartera.cuenta-cambiada'
const canal = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('cartera-sesion') : null

function cambioDeCuenta(nombre: string) {
  accessToken = null
  try {
    sessionStorage.setItem(CLAVE_CAMBIO, nombre)
  } catch { /* sin almacenamiento: se recarga igual */ }
  window.location.reload()
}

/** La persona que se ve en esta ventana; con `avisar`, las demás ventanas se enteran de que entró. */
export function fijarUsuario(u: { id: string; nombre: string } | null, avisar = false) {
  usuarioEnPantalla = u?.id ?? null
  if (u && avisar) canal?.postMessage({ id: u.id, nombre: u.nombre })
}

canal?.addEventListener('message', (e: MessageEvent<{ id: string; nombre: string }>) => {
  if (usuarioEnPantalla && e.data.id !== usuarioEnPantalla) cambioDeCuenta(e.data.nombre)
})

/** Después de recargar por un cambio de cuenta: explica qué pasó. */
export function avisarCambioDeCuenta() {
  try {
    const nombre = sessionStorage.getItem(CLAVE_CAMBIO)
    if (!nombre) return
    sessionStorage.removeItem(CLAVE_CAMBIO)
    avisoDescarga(`En otra ventana de este navegador se entró como ${nombre}: esta quedó con esa misma cuenta.`, 9000)
  } catch { /* nada que avisar */ }
}

export const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  // Cabecera que un formulario de otro sitio no puede mandar: el backend la
  // exige en los endpoints que usan la cookie de sesión.
  headers: { 'X-Requested-With': 'cartera' },
})

// En modo demo, el transporte HTTP se reemplaza por el backend simulado del
// navegador. Se exporta la promesa para que main.tsx espere a que el
// adaptador esté instalado ANTES de montar la app.
export const adaptadorListo: Promise<void> = ES_DEMO
  ? import('./demo').then(({ adaptadorDemo }) => {
      api.defaults.adapter = adaptadorDemo
    })
  : Promise.resolve()

api.interceptors.request.use((config) => {
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`
  return config
})

// Respuesta del login / refresh.
export interface RespuestaToken {
  access_token: string
  expira_en: number
  usuario: import('./tipos').UsuarioActual
}

let refrescoEnCurso: Promise<RespuestaToken | null> | null = null
let alPerderSesion: () => void = () => {}

export function registrarSesionPerdida(fn: () => void) {
  alPerderSesion = fn
}

/** Pide un access token nuevo con la cookie. null si no hay sesión. */
export function refrescarSesion(): Promise<RespuestaToken | null> {
  if (!refrescoEnCurso) {
    refrescoEnCurso = api
      .post<RespuestaToken>('/auth/refresh')
      .then((r) => {
        if (usuarioEnPantalla && r.data.usuario.id !== usuarioEnPantalla) {
          cambioDeCuenta(r.data.usuario.nombre)
          return new Promise<never>(() => {})  // la ventana se está recargando: no se reintenta nada
        }
        fijarToken(r.data.access_token)
        return r.data
      })
      .catch(() => {
        fijarToken(null)
        return null
      })
      .finally(() => {
        refrescoEnCurso = null
      })
  }
  return refrescoEnCurso
}

type ConfigReintento = InternalAxiosRequestConfig & { _sinReintento?: boolean; _reintentado?: boolean }

api.interceptors.response.use(
  (res) => res,
  async (error: AxiosError) => {
    const config = error.config as ConfigReintento | undefined
    const esAuth = config?.url?.startsWith('/auth/login') || config?.url?.startsWith('/auth/refresh')
    if (error.response?.status === 401 && config && !config._sinReintento && !config._reintentado && !esAuth) {
      config._reintentado = true
      const nueva = await refrescarSesion()
      if (nueva) return api(config)
      alPerderSesion()
    }
    return Promise.reject(error)
  },
)

/**
 * Descarga un archivo del backend (Excel/Word) respetando el token.
 * Mientras el servidor lo genera, una pantalla de espera tapa la página (con
 * "Cancelar"): un informe grande tarda varios segundos y así nadie vuelve a
 * apretar ni se va creyendo que no pasó nada. Si falla, lo dice ahí mismo.
 * `titulo` es lo que se lee en la espera. Devuelve true si se descargó.
 */
export async function descargarArchivo(
  ruta: string, params?: Record<string, string>, titulo = 'Preparando el archivo…',
): Promise<boolean> {
  if (ES_DEMO) {
    alert('Las descargas (Excel y Word) funcionan en la versión completa, que corre con servidor y base de datos. Esta demo muestra la interfaz y el flujo de trabajo.')
    return false
  }
  const espera = pantallaDeEspera(titulo)
  let res
  try {
    res = await api.get(ruta, { params, responseType: 'blob', signal: espera.senal })
  } catch (e) {
    if (axios.isCancel(e) || espera.senal.aborted) return false
    espera.mostrarError(await mensajeDeErrorArchivo(e))
    return false
  }
  espera.quitar()
  const disposicion: string = res.headers['content-disposition'] ?? ''
  // filename* trae el nombre con tildes (UTF-8); filename, el de respaldo.
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposicion)?.[1]
  const nombre = (utf8 && decodeURIComponent(utf8)) || /filename="?([^";]+)"?/.exec(disposicion)?.[1] || 'archivo'
  const blob: Blob = res.data

  // En la app instalada (Chrome/Edge): la ventana de Windows/Mac para elegir carpeta y nombre.
  const elegir = (window as unknown as { showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle> }).showSaveFilePicker
  if (elegir && window.matchMedia('(display-mode: standalone)').matches) {
    try {
      const extension = nombre.includes('.') ? `.${nombre.split('.').pop()}` : ''
      const archivo = await elegir({
        suggestedName: nombre,
        types: extension ? [{ description: 'Documento', accept: { [blob.type || 'application/octet-stream']: [extension] } }] : undefined,
      })
      const escritor = await archivo.createWritable()
      await escritor.write(blob)
      await escritor.close()
      avisoDescarga('Archivo guardado', 1800)
      return true
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return false  // cerró la ventana sin guardar
      // Sin permiso para abrir la ventana (p. ej. tardó mucho): descarga normal.
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = nombre
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Se libera después: si se libera al tiro, algunos navegadores cortan la descarga.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return true
}

/**
 * Pantalla de espera de una descarga: círculo que gira, cuánto lleva y
 * "Cancelar" (o Esc). Se arma con el DOM porque la usan páginas de todo tipo.
 */
function pantallaDeEspera(titulo: string) {
  document.querySelector('.espera-descarga')?.remove()
  const control = new AbortController()
  const antes = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const crear = <K extends keyof HTMLElementTagNameMap>(etiqueta: K, clase: string, texto = '') => {
    const el = document.createElement(etiqueta)
    el.className = clase
    el.textContent = texto
    return el
  }

  const fondo = crear('div', 'modal-fondo espera-descarga')
  const caja = crear('div', 'modal espera-descarga-caja')
  caja.setAttribute('role', 'dialog')
  caja.setAttribute('aria-modal', 'true')
  caja.setAttribute('aria-labelledby', 'espera-descarga-titulo')
  caja.setAttribute('aria-describedby', 'espera-descarga-texto')
  const giro = crear('div', 'espera-descarga-giro')
  giro.setAttribute('aria-hidden', 'true')
  const h3 = crear('h3', '', titulo)
  h3.id = 'espera-descarga-titulo'
  const texto = crear('p', 'suave', 'Puede tardar unos segundos. Se descarga solo cuando esté listo: no cierres esta ventana.')
  texto.id = 'espera-descarga-texto'
  texto.setAttribute('aria-live', 'polite')
  const barra = crear('div', 'barra-avance indeterminada')
  barra.setAttribute('aria-hidden', 'true')
  barra.appendChild(document.createElement('span'))
  const tiempo = crear('p', 'espera-descarga-tiempo')
  const boton = crear('button', 'btn btn-secundario', 'Cancelar')
  boton.type = 'button'
  caja.append(giro, h3, texto, barra, tiempo, boton)
  fondo.appendChild(caja)
  document.body.appendChild(fondo)
  boton.focus()

  const inicio = Date.now()
  const reloj = window.setInterval(() => {
    const s = Math.round((Date.now() - inicio) / 1000)
    tiempo.textContent = s >= 3 ? `Van ${s} segundos` : ''
    if (s === 15) texto.textContent = 'Es un informe grande: puede tardar hasta un minuto. Sigue generándose…'
  }, 1000)

  const quitar = () => {
    window.clearInterval(reloj)
    document.removeEventListener('keydown', alTeclado)
    fondo.remove()
    antes?.focus()
  }
  const cancelar = () => { control.abort(); quitar() }
  function alTeclado(e: KeyboardEvent) {
    if (e.key === 'Escape') boton.click()
    // El foco no sale de la espera mientras está abierta.
    if (e.key === 'Tab') { e.preventDefault(); boton.focus() }
  }
  boton.addEventListener('click', cancelar)
  document.addEventListener('keydown', alTeclado)

  return {
    senal: control.signal,
    quitar,
    mostrarError(mensaje: string) {
      window.clearInterval(reloj)
      caja.removeAttribute('aria-describedby')
      giro.remove(); barra.remove(); tiempo.remove()
      h3.textContent = 'No se pudo generar el archivo'
      texto.className = 'alerta-error'
      texto.setAttribute('role', 'alert')
      texto.textContent = mensaje
      boton.textContent = 'Cerrar'
      boton.className = 'btn btn-primario'
      boton.removeEventListener('click', cancelar)
      boton.addEventListener('click', quitar)
      boton.focus()
    },
  }
}

/** Con responseType blob el detalle del error (JSON de FastAPI) llega como Blob: se lee antes. */
async function mensajeDeErrorArchivo(error: unknown): Promise<string> {
  if (axios.isAxiosError(error) && error.response?.data instanceof Blob) {
    try {
      error.response.data = JSON.parse(await error.response.data.text())
    } catch {
      // No era JSON: queda el mensaje general.
    }
  }
  return mensajeDeError(error)
}

/** Aviso flotante breve (p. ej. "Archivo guardado"); devuelve la función que lo quita. */
function avisoDescarga(texto: string, duracion?: number): () => void {
  document.querySelector('.aviso-breve')?.remove()
  const d = document.createElement('div')
  d.className = 'aviso-breve'
  d.setAttribute('role', 'status')
  d.textContent = texto
  document.body.appendChild(d)
  const quitar = () => { d.classList.add('saliendo'); window.setTimeout(() => d.remove(), 350) }
  if (duracion) window.setTimeout(quitar, duracion)
  return quitar
}

/** Extrae un mensaje legible del error de la API (detail de FastAPI). */
export function mensajeDeError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const detalle = error.response?.data?.detail
    if (typeof detalle === 'string') return detalle
    if (Array.isArray(detalle)) return detalle.map((d) => String(d.msg).replace(/^Value error, /, '')).join('; ')
    if (error.response?.status === 429) return 'Demasiados intentos. Espera unos minutos.'
  }
  return 'Error inesperado. Revisa la conexión con el servidor.'
}
