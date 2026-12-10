import { useState } from 'react'
import type { Pago } from '../api/tipos'
import { PagoModal } from './DetallePago'
import { usePagos } from './HistorialPagos'
import { Paginacion, useFilasQueCaben, usePaginado } from './Paginacion'
import { NOMBRE_FORMA, Plata, fechaLegible, nombreCuota } from './utiles'

// Pagos en una tabla con su desglose completo (las columnas sin montos no se
// muestran). Un clic abre el pago: corregir, anular o copiar la rendición.

const MONTOS = [
  ['capital', 'Capital'], ['honorarios', 'Honorarios'], ['intereses', 'Interés'],
  ['gastos_judiciales', 'Gastos'], ['comision', 'Comisión'],
] as const

export function TablaPagos({ pagos, conDeudor, vacio }: { pagos: Pago[]; conDeudor?: boolean; vacio: string }) {
  const [abierto, setAbierto] = useState<string | null>(null)
  const validos = pagos.filter((p) => !p.anulado_at)
  const columnas = MONTOS.filter(([c]) => c === 'capital' || pagos.some((p) => Number(p[c] ?? 0) > 0))
  const suma = (c: 'monto' | (typeof MONTOS)[number][0]) => validos.reduce((t, p) => t + Number(p[c] ?? 0), 0)
  // Las filas que caben en la pantalla, en páginas; los totales de abajo son de todos.
  const [refTabla, porPagina] = useFilasQueCaben(pagos.length > 0, undefined, 170)
  const { visibles, ...paginas } = usePaginado(pagos, porPagina, String(pagos.length))
  if (pagos.length === 0) return <p className="vacio">{vacio}</p>
  return (
    <>
      <div className="tabla-desplazable" ref={refTabla}>
        <table className="tabla tabla-pagos">
          <thead><tr>
            <th>Fecha</th>{conDeudor && <th>Deudor</th>}<th>Concepto</th>
            {columnas.map(([c, nombre]) => <th key={c} className="der">{nombre}</th>)}
            <th className="der">Total</th><th>Registró</th>
          </tr></thead>
          <tbody>
            {visibles.map((p) => (
              <tr key={p.id} className={`fila-abrible ${p.anulado_at ? 'fila-anulada' : ''}`} onClick={() => setAbierto(p.id)}>
                <td><button className="enlace-boton" onClick={(e) => { e.stopPropagation(); setAbierto(p.id) }}>{fechaLegible(p.fecha_pago)}</button></td>
                {conDeudor && <td>{p.deudor_nombre}<div className="suave mono">N° {p.numero_cobranza}</div></td>}
                <td>{p.numero_cuota != null ? nombreCuota(p.numero_cuota, null, 'Cuota ') : 'Abono'}
                  <div className="suave">{p.anulado_at ? `Anulado: ${p.motivo_anulacion}` : p.forma_pago ? NOMBRE_FORMA[p.forma_pago] ?? p.forma_pago : ''}</div></td>
                {columnas.map(([c]) => <td key={c} className="der"><Plata valor={p[c] ?? 0} /></td>)}
                <td className="der negrita"><Plata valor={p.monto} /></td>
                <td className="suave">{p.usuario_nombre}</td>
              </tr>
            ))}
          </tbody>
          {validos.length > 0 && (
            <tfoot><tr>
              <td colSpan={conDeudor ? 3 : 2}>{validos.length} pago{validos.length === 1 ? '' : 's'}</td>
              {columnas.map(([c]) => <td key={c} className="der"><Plata valor={suma(c)} /></td>)}
              <td className="der"><Plata valor={suma('monto')} /></td><td></td>
            </tr></tfoot>
          )}
        </table>
      </div>
      <Paginacion {...paginas} nombre="pagos" />
      {abierto && <PagoModal pagoId={abierto} conCobranza={conDeudor} alCerrar={() => setAbierto(null)} />}
    </>
  )
}

/** Pestaña Pagos de la ficha: todo lo recibido en la cobranza, cuotas y abonos. */
export default function PagosCobranza({ cobranzaId, alPagar }: { cobranzaId: string; alPagar: () => void }) {
  const { data: pagos, isLoading } = usePagos({ cobranza_id: cobranzaId })
  return (
    <section className="tarjeta">
      <div className="tarjeta-cabecera">
        <h2>Pagos recibidos</h2>
        <button className="btn btn-chico btn-primario" onClick={alPagar}>Registrar pago</button>
      </div>
      {isLoading ? <p className="suave">Cargando…</p>
        : <TablaPagos pagos={pagos ?? []} vacio="Aún no hay pagos en esta cobranza." />}
    </section>
  )
}
