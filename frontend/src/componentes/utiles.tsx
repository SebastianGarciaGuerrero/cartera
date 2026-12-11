import type { MouseEvent as ReactMouseEvent } from 'react'
import type { EstadoCobranza, SituacionCobranza, TipoDocumento } from '../api/tipos'

// Piezas chicas reutilizables: montos en pesos y etiquetas de estado.

const formatoCLP = new Intl.NumberFormat('es-CL', {
  style: 'currency',
  currency: 'CLP',
})

/** Monto listo para pegar en otro lado: entero con punto de miles ("263.236"), sin "$". */
export function montoParaCopiar(valor: string | number): string {
  return String(Math.round(Number(valor))).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

/** Un monto en pesos. Con `copiable`, un clic lo copia al portapapeles como "263.236". */
export function Plata({ valor, copiable = false }: { valor: string | number; copiable?: boolean }) {
  const texto = formatoCLP.format(Number(valor))
  if (!copiable) return <span className="mono">{texto}</span>
  const numero = montoParaCopiar(valor)
  return (
    <button type="button" className="mono plata-copiable" title={`Clic para copiar ${numero}`}
      onClick={() => void copiar(numero)}>{texto}</button>
  )
}

export const NOMBRE_ESTADO: Record<EstadoCobranza, string> = {
  activa: 'Activa',
  acuerdo_pago: 'Acuerdo de pago',
  judicial: 'Judicial',
  pagada: 'Pagada',
  archivada: 'Archivada',
  castigo: 'Castigo',
  eliminada: 'Eliminada de cartera',
}

// Situaciones que se marcan como resultado de la gestión (mismo catálogo que el backend).
export const SITUACIONES: Record<SituacionCobranza, { nombre: string; ayuda: string }> = {
  reclamo: { nombre: 'Reclamo', ayuda: 'El deudor reclama la deuda o su monto; se espera respuesta del cliente. En 20 días te llega a la agenda revisar la respuesta.' },
  solo_gastos: { nombre: 'Pendiente GGCC', ayuda: 'El capital está pagado; quedan pendientes los gastos de cobranza (GGCC).' },
  pago_por_confirmar: { nombre: 'Pago por confirmar', ayuda: 'El deudor informa que pagó; se está verificando con el cliente.' },
  suspendida_cliente: { nombre: 'Suspendida por el cliente', ayuda: 'El cliente pidió detener la cobranza por ahora. En 20 días te llega a la agenda revisar el estado de cuenta.' },
  fallecido: { nombre: 'Deudor fallecido', ayuda: 'El deudor falleció; se espera instrucción o se gestiona con herederos.' },
  quiebra: { nombre: 'Deudor en quiebra', ayuda: 'El deudor está en liquidación o reorganización (Ley 20.720); se verifica el crédito en el procedimiento.' },
  inubicable: { nombre: 'Inubicable', ayuda: 'No se ubica al deudor: desconocido en el domicilio y sin teléfono que funcione.' },
  sin_contacto: { nombre: 'Sin datos de contacto', ayuda: 'No hay teléfono, correo ni dirección que funcionen.' },
  antieconomico: { nombre: 'Antieconómico demandar', ayuda: 'No conviene demandar (monto bajo o sin bienes); se recomienda al cliente devolver o castigar.' },
  otra: { nombre: 'Otra situación', ayuda: 'Escribe cuál en el detalle.' },
}

/** Pendiente GGCC no es un estado de la base: es una cobranza abierta con el capital pagado y los gastos de cobranza por pagar. */
/** Nombre de la situación con la palabra de la organización para "cliente" (ej. "Suspendida por clínica"). */
export function nombreSituacion(clave: SituacionCobranza, cliente = 'Cliente'): string {
  const nombre = SITUACIONES[clave].nombre
  return clave === 'suspendida_cliente' && cliente !== 'Cliente' ? `Suspendida por ${cliente.toLowerCase()}` : nombre
}

export function EtiquetaEstado({ estado, situacion }: { estado: EstadoCobranza; situacion?: string | null }) {
  if (situacion === 'solo_gastos' && ['activa', 'acuerdo_pago', 'judicial'].includes(estado)) {
    return <span className="etiqueta etiqueta-ggcc" title={SITUACIONES.solo_gastos.ayuda}>Pendiente GGCC</span>
  }
  return <span className={`etiqueta etiqueta-${estado}`}>{NOMBRE_ESTADO[estado]}</span>
}

export function fechaLegible(iso: string | null): string {
  if (!iso) return '—'
  // Una fecha sola ('2026-10-06') el navegador la lee como medianoche UTC,
  // que en Chile es el día anterior: se arma como fecha local.
  const soloFecha = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  const d = soloFecha
    ? new Date(Number(soloFecha[1]), Number(soloFecha[2]) - 1, Number(soloFecha[3]))
    : new Date(iso)
  return d.toLocaleDateString('es-CL', {
    day: '2-digit', month: '2-digit', year: 'numeric',
  })
}

export function fechaHoraLegible(iso: string): string {
  // Formato compacto 24h: "23-07-2026 14:34". Se arma a mano para evitar
  // las variaciones de locale (comas, a.m./p.m.).
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}`
}

export const NOMBRE_DOCUMENTO: Record<TipoDocumento, string> = {
  pagare: 'Pagaré',
  factura: 'Factura',
  letra: 'Letra',
  cheque: 'Cheque',
  contrato: 'Contrato',
  boleta: 'Boleta',
  credito: 'Crédito',
  otro: 'Otro',
}

/** Fecha de hoy en la zona horaria del equipo (no UTC): AAAA-MM-DD. */
export function fechaLocal(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

/** $1.234.567 (sin decimales). */
export const clp = (v: number) => '$' + Math.round(v).toLocaleString('es-CL')

/** Monto corto para ejes y tarjetas: $1,2 M · $350 mil. */
export const compacto = (v: number) =>
  v >= 1_000_000 ? `$${(v / 1_000_000).toLocaleString('es-CL', { maximumFractionDigits: 1 })} M`
    : v >= 1000 ? `$${Math.round(v / 1000).toLocaleString('es-CL')} mil` : clp(v)

/** '12345678-5' → '12.345.678-5' */
export function rutConPuntos(rut: string | null | undefined): string {
  if (!rut) return '—'
  const [cuerpo, dv] = rut.split('-')
  return `${Number(cuerpo).toLocaleString('es-CL')}${dv ? '-' + dv : ''}`
}

export const MESES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
]

/** Suma meses a una fecha AAAA-MM-DD; si el mes es más corto, queda en su último día. */
export function sumarMeses(iso: string, meses: number): string {
  const [a, m, d] = iso.split('-').map(Number)
  const total = m - 1 + meses
  const anio = a + Math.floor(total / 12)
  const mes = (total % 12) + 1
  const dia = Math.min(d, new Date(anio, mes, 0).getDate())
  return `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
}

/** "3/6" (o "Cuota 3/6" con prefijo); la cuota 0 es el pie del acuerdo. */
export function nombreCuota(numero: number, total?: number | null, prefijo = ''): string {
  if (numero === 0) return 'Pie'
  return `${prefijo}${numero}${total ? `/${total}` : ''}`
}

/** Fecha local de hoy + N días (AAAA-MM-DD). */
export function enDias(n: number): string {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return fechaLocal(d)
}

/** 'Rol: — → C-12-2026; Cuantía: 100.000 → 120.000' (solo lo que cambió). */
export function describirCambios(antes: Record<string, unknown>, despues: Record<string, unknown>,
                                 nombres: Record<string, string>): string {
  const valor = (v: unknown) => {
    if (v === null || v === undefined || v === '') return '—'
    const s = String(v)
    if (/^-?\d+(\.\d+)?$/.test(s)) return Math.round(Number(s)).toLocaleString('es-CL')
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fechaLegible(s)
    return s
  }
  return Object.keys(despues)
    .filter((k) => valor(antes[k]) !== valor(despues[k]))
    .map((k) => `${nombres[k] ?? k}: ${valor(antes[k])} → ${valor(despues[k])}`)
    .join('; ')
}

/** El deudor volvió a deber después de cerrar una deuda; cada cobranza sigue siendo una cuenta aparte. */
export function EtiquetaReincidente({ cerradas }: { cerradas: number }) {
  return (
    <span className="etiqueta etiqueta-reincidente"
      title={`Volvió a deber después de cerrar ${cerradas} ${cerradas === 1 ? 'cobranza' : 'cobranzas'}. Cada cobranza es una cuenta aparte.`}>
      Reincidente
    </span>
  )
}

export const NOMBRE_FORMA: Record<string, string> = {
  transferencia: 'Transferencia', cheque: 'Cheque', efectivo: 'Efectivo', deposito: 'Depósito',
  flow: 'Pago en línea', presencial: 'Presencial', bonificacion: 'Bonificación', otro: 'Otro',
}

export const NOMBRE_CONTACTO: Record<string, string> = {
  telefono: 'Teléfono', celular: 'Celular', email: 'Correo', whatsapp: 'WhatsApp', otro: 'Otro',
}

/** Número para wa.me: con 56 delante (acepta 9 1234 5678, 1234 5678 o +56 9 …). */
export function soloDigitos(v: string) {
  const d = v.replace(/\D/g, '')
  return d.length === 9 && d.startsWith('9') ? '56' + d : d.length === 8 ? '569' + d : d
}

/** Nombre visible de cada rol (en la base van con su código: operador, viewer…). */
export const NOMBRE_ROL: Record<string, string> = {
  operador: 'Ejecutivo/a', supervisor: 'Supervisión', abogado: 'Abogado/a', procurador: 'Procurador/a',
  admin: 'Administración', viewer: 'Consulta', mandante: 'Cliente (portal)',
}

/** Orden en que se ofrecen los roles al crear o editar un usuario. */
export const ORDEN_ROLES = Object.keys(NOMBRE_ROL)

export function nombreRol(codigo: string | null | undefined): string {
  return codigo ? NOMBRE_ROL[codigo] ?? codigo : '—'
}

/**
 * Props para el fondo oscuro de un cuadro (modal-fondo): se cierra solo con
 * un clic que EMPIEZA y termina en el fondo. Si se selecciona texto dentro
 * del cuadro y se suelta el mouse afuera, el navegador lo toma como un clic
 * en el fondo: así ya no se cierra.
 */
export function cierreDeFondo(cerrar: () => void) {
  return {
    onMouseDown: (e: ReactMouseEvent<HTMLElement>) => {
      e.currentTarget.dataset.desdeFondo = e.target === e.currentTarget ? '1' : ''
    },
    onClick: (e: ReactMouseEvent<HTMLElement>) => {
      e.stopPropagation()
      const desdeFondo = e.currentTarget.dataset.desdeFondo === '1'
      e.currentTarget.dataset.desdeFondo = ''
      if (desdeFondo && e.target === e.currentTarget) cerrar()
    },
  }
}


/** Aviso flotante breve (ej. "Copiado"), abajo al centro; se va solo. */
export function avisoBreve(texto: string) {
  document.querySelector('.aviso-breve')?.remove()
  const d = document.createElement('div')
  d.className = 'aviso-breve'
  d.setAttribute('role', 'status')
  d.textContent = texto
  document.body.appendChild(d)
  window.setTimeout(() => d.classList.add('saliendo'), 1500)
  window.setTimeout(() => d.remove(), 1900)
}

/** Copia al portapapeles y lo avisa. */
export async function copiar(texto: string, que = 'Copiado', mostrar = true) {
  try {
    await navigator.clipboard.writeText(texto)
  } catch {
    // Respaldo para navegadores o páginas sin permiso de portapapeles.
    const area = document.createElement('textarea')
    area.value = texto
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    if (!ok) { avisoBreve('No se pudo copiar'); return }
  }
  avisoBreve(mostrar ? `${que}: ${texto}` : que)
}

/** La equis de la esquina para cerrar un cuadro. */
export function BotonCerrar({ alCerrar }: { alCerrar: () => void }) {
  return (
    <button type="button" className="modal-equis" aria-label="Cerrar" title="Cerrar" onClick={alCerrar}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round"><path d="M3 3l10 10M13 3L3 13" /></svg>
    </button>
  )
}
