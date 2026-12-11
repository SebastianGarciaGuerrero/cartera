import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { api } from '../api/client'

// Cargas en segundo plano (cartera, gestiones, paso a producción), vistas
// desde cualquier pantalla:
//  - mientras corren, una pastilla abajo a la derecha con su avance (lleva a la carga);
//  - al terminar, un aviso con el resumen y, si el navegador lo permite, una
//    notificación del sistema (aunque la persona esté en otra pestaña).

export interface TrabajoReciente {
  id: string
  tipo: string
  estado: 'en_cola' | 'procesando' | 'cancelando' | 'terminado' | 'cancelado' | 'error'
  archivo: string | null
  total: number
  procesadas: number
  creado_at: string | null
  terminado_at: string | null
  resumen: Record<string, number | string>
}

export const enCurso = (t: { estado: string }) => t.estado === 'en_cola' || t.estado === 'procesando' || t.estado === 'cancelando'

/** Pestaña de "Carga masiva" de cada tipo de trabajo. */
export const PESTANA_TRABAJO: Record<string, 'cobranzas' | 'gestiones' | 'acuerdos' | 'pagos'> = {
  carga_cobranzas: 'cobranzas', carga_gestiones: 'gestiones', carga_acuerdos: 'acuerdos', carga_pagos: 'pagos',
}

const NOMBRE_TIPO: Record<string, string> = {
  carga_cobranzas: 'Carga de cartera', carga_gestiones: 'Carga de gestiones', carga_acuerdos: 'Carga de acuerdos',
  carga_pagos: 'Carga de pagos', produccion: 'Paso a producción',
}

/** Mis cargas de las últimas 24 h; mientras alguna corre, se consulta cada pocos segundos. */
export function useMisTrabajos() {
  return useQuery({
    queryKey: ['mis-trabajos'],
    queryFn: async () => (await api.get<TrabajoReciente[]>('/importar/trabajos')).data,
    refetchInterval: (q) => (q.state.data?.some(enCurso) ? 2500 : false),
  })
}

/** Al lanzar una carga: que se vigile desde ya (y pedir permiso para avisar con una notificación). */
export function vigilarTrabajo(qc: QueryClient, t: { id: string; tipo: string; archivo: string | null }) {
  qc.setQueryData<TrabajoReciente[]>(['mis-trabajos'], (lista = []) => [
    { ...t, estado: 'en_cola', total: 0, procesadas: 0, creado_at: null, terminado_at: null, resumen: {} },
    ...lista.filter((x) => x.id !== t.id),
  ])
  qc.invalidateQueries({ queryKey: ['mis-trabajos'] })
  try {
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission()
  } catch { /* sin notificaciones: queda el aviso dentro de la app */ }
}

export function rutaTrabajo(t: TrabajoReciente): string {
  if (t.tipo === 'produccion') return '/configuracion'
  return `/carga-masiva?tipo=${PESTANA_TRABAJO[t.tipo] ?? 'cobranzas'}&trabajo=${t.id}`
}

const n = (v: number | string | undefined) => Number(v ?? 0).toLocaleString('es-CL')

function resumenFinal(t: TrabajoReciente): string {
  const r = t.resumen
  if (t.estado === 'error') return String(r.error ?? 'No se pudo completar.')
  if (t.estado === 'cancelado') return 'Cancelada: no se guardó nada de este archivo.'
  const errores = Number(r.total_errores ?? 0)
  const conError = errores > 0 ? ` · ${n(errores)} con error` : ''
  if (r.simulacion) return `Revisión lista${conError}. Nada se ha guardado todavía: entra para confirmar y subir.`
  if (t.tipo === 'carga_gestiones') return `${n(r.gestiones_creadas)} gestiones registradas${conError}.`
  if (t.tipo === 'carga_acuerdos') return `${n(r.acuerdos_creados)} acuerdos registrados${conError}.`
  if (t.tipo === 'carga_pagos') return `${n(r.pagos_creados)} pagos registrados${conError}.`
  if (t.tipo === 'carga_cobranzas') {
    const partes = [`${n(r.cobranzas_creadas)} cobranzas creadas`]
    if (Number(r.cobranzas_actualizadas ?? 0) > 0) partes.push(`${n(r.cobranzas_actualizadas)} actualizadas`)
    return partes.join(', ') + conError + '.'
  }
  return 'Listo.'
}

function tituloFinal(t: TrabajoReciente): string {
  return `${NOMBRE_TIPO[t.tipo] ?? 'Carga'} ${t.estado === 'error' ? 'con problemas' : t.estado === 'cancelado' ? 'cancelada' : t.resumen.simulacion ? 'revisada' : 'terminada'}`
}

function notificar(t: TrabajoReciente) {
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(`Plataforma · ${tituloFinal(t)}`, { body: `${t.archivo ?? ''}\n${resumenFinal(t)}`.trim(), tag: t.id })
    }
  } catch { /* algunos navegadores no permiten notificaciones aquí */ }
}

export default function TrabajosEnCurso() {
  const qc = useQueryClient()
  const { data } = useMisTrabajos()
  const estados = useRef<Map<string, string> | null>(null)
  const [avisos, setAvisos] = useState<TrabajoReciente[]>([])

  // Detecta los que pasan de "corriendo" a terminado (los que ya habían terminado al abrir la app no se avisan).
  useEffect(() => {
    if (!data) return
    const antes = estados.current
    estados.current = new Map(data.map((t) => [t.id, t.estado]))
    if (!antes) return
    const terminados = data.filter((t) => !enCurso(t) && enCurso({ estado: antes.get(t.id) ?? '' }))
    if (terminados.length === 0) return
    setAvisos((actuales) => [...terminados, ...actuales.filter((a) => !terminados.some((t) => t.id === a.id))].slice(0, 4))
    terminados.forEach(notificar)
    for (const queryKey of [['cobranzas'], ['deudores'], ['gestiones'], ['agenda'], ['avisos'], ['panel'], ['clientes'],
      ['campos'], ['seguimiento'], ['produccion']]) {
      qc.invalidateQueries({ queryKey })
    }
  }, [data, qc])

  const corriendo = (data ?? []).filter(enCurso)
  if (corriendo.length === 0 && avisos.length === 0) return null
  return (
    <div className="trabajos-flotantes" aria-live="polite">
      {corriendo.map((t) => (
        <Link key={t.id} to={rutaTrabajo(t)} className="trabajo-pastilla" title="Ver el avance">
          <span className="girando chico" aria-hidden="true" />
          <span>
            {NOMBRE_TIPO[t.tipo] ?? 'Carga'}…{' '}
            <strong>{t.total > 0 ? `${Math.round((t.procesadas / t.total) * 100)} %` : ''}</strong>
          </span>
        </Link>
      ))}
      {avisos.map((t) => (
        <div key={t.id} className={`trabajo-aviso ${t.estado === 'error' ? 'con-error' : ''}`} role="status">
          <div className="trabajo-aviso-texto">
            <strong>{t.estado === 'error' ? '⚠ ' : '✓ '}{tituloFinal(t)}</strong>
            {t.archivo && <span className="suave">{t.archivo}</span>}
            <span>{resumenFinal(t)}</span>
            <Link to={rutaTrabajo(t)} onClick={() => setAvisos((a) => a.filter((x) => x.id !== t.id))}>{t.resumen.simulacion ? 'Continuar' : 'Ver resultado'}</Link>
          </div>
          <button type="button" className="btn-cerrar" aria-label="Cerrar aviso"
            onClick={() => setAvisos((a) => a.filter((x) => x.id !== t.id))}>×</button>
        </div>
      ))}
    </div>
  )
}
