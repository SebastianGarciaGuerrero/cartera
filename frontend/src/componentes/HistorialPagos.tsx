import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import { DetallePago } from './DetallePago'
import type { Pago } from '../api/tipos'
import { Paginacion, useFilasQueCaben, usePaginado } from './Paginacion'
import { BotonCerrar, cierreDeFondo, fechaLegible, NOMBRE_FORMA, nombreCuota, Plata } from './utiles'

// Cuánto debía al llegar, cuánto ha pagado y cuánto debe hoy, con el
// historial de pagos a un clic: solo los pagos, con su fecha, y al abrir uno
// su desglose (capital, honorarios, interés, gastos, comprobante…).
// Un pago mal ingresado se ANULA (no se borra): queda tachado con su motivo,
// fuera de los totales, y su gestión original sigue en el historial.

const vigente = (p: Pago) => !p.anulado_at

export interface FiltroPagos { deudor_id?: string; cobranza_id?: string; desde?: string; hasta?: string; solo_mios?: boolean }

export function usePagos(filtro: FiltroPagos) {
  const general = !filtro.deudor_id && !filtro.cobranza_id
  const clave = filtro.deudor_id ? ['pagos-deudor', filtro.deudor_id]
    : general ? ['pagos-deudor', 'general', filtro.desde, filtro.hasta, filtro.solo_mios] : ['pagos', filtro.cobranza_id]
  return useQuery({
    queryKey: clave,
    enabled: Boolean(filtro.deudor_id || filtro.cobranza_id || filtro.desde),
    queryFn: async () => (await api.get<Pago[]>('/pagos/', { params: { ...filtro, limit: 500 } })).data,
  })
}

export function ResumenDeuda({ original, saldo, pagos, alAbonar, enlaceAbonar, deudorId, cobranzaId, alVerHistorial,
  nombreAbonar = 'Registrar abono' }: {
  original: number
  saldo: number
  pagos: Pago[] | undefined
  alAbonar?: () => void
  enlaceAbonar?: string
  deudorId?: string
  cobranzaId?: string
  /** Si se da, "Historial de pagos" lleva ahí (la pestaña de pagos de la ficha) en vez de abrir la ventana. */
  alVerHistorial?: () => void
  nombreAbonar?: string
}) {
  const [historial, setHistorial] = useState(false)
  const validos = (pagos ?? []).filter(vigente)
  const pagado = validos.reduce((s, p) => s + Number(p.monto), 0)
  const avance = original > 0 ? Math.min(100, Math.round(((original - saldo) / original) * 100)) : 0
  return (
    <section className="resumen-deuda" aria-label="Resumen de la deuda">
      <div className="resumen-deuda-cifra">
        <span className="suave">Llegó con</span>
        <strong><Plata valor={original} /></strong>
      </div>
      <div className="resumen-deuda-cifra">
        <span className="suave">Ha pagado</span>
        <strong className="texto-verde"><Plata valor={pagado} /></strong>
        <span className="suave">{validos.length} pago{validos.length === 1 ? '' : 's'}</span>
      </div>
      <div className="resumen-deuda-cifra">
        <span className="suave">Debe hoy</span>
        <strong className={saldo > 0 ? 'texto-rojo-fuerte' : 'texto-verde'}><Plata valor={saldo} /></strong>
        <span className="medidor" title={`${avance} % del capital recuperado`}><span style={{ width: `${avance}%` }} /></span>
      </div>
      <div className="resumen-deuda-acciones">
        <button className="btn btn-secundario btn-chico" onClick={() => (alVerHistorial ? alVerHistorial() : setHistorial(true))}
          disabled={!pagos || pagos.length === 0}>
          Historial de pagos
        </button>
        {alAbonar && <button className="btn btn-primario btn-chico" onClick={alAbonar}>{nombreAbonar}</button>}
        {enlaceAbonar && <Link className="btn btn-primario btn-chico" to={enlaceAbonar}>{nombreAbonar}</Link>}
      </div>
      {historial && (
        <HistorialPagos deudorId={deudorId} cobranzaId={cobranzaId} alCerrar={() => setHistorial(false)} />
      )}
    </section>
  )
}

export default function HistorialPagos({ deudorId, cobranzaId, alCerrar }: {
  deudorId?: string; cobranzaId?: string; alCerrar: () => void
}) {
  const { data: pagos } = usePagos(deudorId ? { deudor_id: deudorId } : { cobranza_id: cobranzaId })
  const total = (pagos ?? []).filter(vigente).reduce((s, p) => s + Number(p.monto), 0)

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') alCerrar() }
    document.addEventListener('keydown', tecla)
    return () => document.removeEventListener('keydown', tecla)
  }, [alCerrar])

  return (
    <div className="modal-fondo" {...cierreDeFondo(alCerrar)}>
      <div className="modal modal-ancho" role="dialog" aria-label="Historial de pagos" onClick={(e) => e.stopPropagation()}><BotonCerrar alCerrar={alCerrar} />
        <div className="tarjeta-cabecera">
          <h3>Historial de pagos</h3>
          <span>Total pagado: <strong><Plata valor={total} /></strong></span>
        </div>
        <ListaPagos deudorId={deudorId} cobranzaId={cobranzaId} alNavegar={alCerrar} />
        <div className="acciones-fila">
          <button className="btn btn-secundario" onClick={alCerrar}>Cerrar</button>
        </div>
      </div>
    </div>
  )
}

/** Los pagos con su fecha; al abrir uno, su desglose y (con permiso) "Anular este pago". */
export function ListaPagos({ deudorId, cobranzaId, filtro, alNavegar }: {
  deudorId?: string; cobranzaId?: string
  /** Pagos de todas las cobranzas (pantalla Pagos y abonos): por fechas y, si se pide, solo los míos. */
  filtro?: FiltroPagos
  alNavegar?: () => void
}) {
  const varias = Boolean(deudorId || filtro)
  const { data: pagos, isLoading } = usePagos(filtro ?? (deudorId ? { deudor_id: deudorId } : { cobranza_id: cobranzaId }))
  const [abierto, setAbierto] = useState<string | null>(null)
  // Los que caben en la pantalla, en páginas.
  const [refLista, porPagina] = useFilasQueCaben(Boolean(pagos))
  const { visibles, ...paginas } = usePaginado(pagos, porPagina, JSON.stringify(filtro ?? null))
  if (isLoading) return <p className="suave">Cargando…</p>
  return (
    <>
    <ul className="historial-pagos" ref={refLista}>
      {visibles.map((p) => {
        const abiertoEste = abierto === p.id
        return (
          <li key={p.id} className={[abiertoEste ? 'abierto' : '', p.anulado_at ? 'pago-anulado' : ''].join(' ')}>
            <button className="historial-pago" aria-expanded={abiertoEste}
              onClick={() => setAbierto(abiertoEste ? null : p.id)}>
              <span className="historial-fecha">{fechaLegible(p.fecha_pago)}</span>
              <span className="historial-detalle">
                {p.numero_cuota != null ? nombreCuota(p.numero_cuota, null, 'Cuota ') : p.estado_pago === 'abono' ? 'Abono' : 'Pago'}
                {varias && p.numero_cobranza && ` · N° ${p.numero_cobranza}`}
                {filtro && p.deudor_nombre && ` · ${p.deudor_nombre}`}
                {p.forma_pago && ` · ${NOMBRE_FORMA[p.forma_pago] ?? p.forma_pago}`}
                {p.anulado_at && <span className="etiqueta etiqueta-castigo">Anulado</span>}
              </span>
              <strong className="historial-monto"><Plata valor={p.monto} /></strong>
            </button>
            {abiertoEste && <DetallePago pago={p} conCobranza={varias} alNavegar={alNavegar} />}
          </li>
        )
      })}
      {pagos?.length === 0 && <li className="vacio">{filtro ? 'No hay pagos en estas fechas.' : 'Aún no hay pagos registrados.'}</li>}
    </ul>
    <Paginacion {...paginas} nombre="pagos" />
    </>
  )
}
