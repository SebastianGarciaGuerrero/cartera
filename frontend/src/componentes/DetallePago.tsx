import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError } from '../api/client'
import { refrescarCaso } from '../api/refrescar'
import { useAuth } from '../auth'
import type { CobranzaDetalle, Pago } from '../api/tipos'
import {
  BotonCerrar, NOMBRE_FORMA, Plata, cierreDeFondo, clp, copiar, fechaHoraLegible, fechaLegible, fechaLocal, nombreCuota,
  rutConPuntos,
} from './utiles'

// Todo lo que se puede hacer con un pago, igual en cualquier pantalla
// (Pagos y abonos, la ficha, el historial y la gestión del abono): ver su
// desglose, corregirlo, anularlo y copiar el correo de rendición.

type Accion = 'corregir' | 'anular' | 'rendicion' | null

export function DetallePago({ pago, conCobranza, alNavegar, accionInicial = null }: {
  pago: Pago
  accionInicial?: Accion
  /** Muestra el enlace a su cobranza (listas con pagos de varias). */
  conCobranza?: boolean
  alNavegar?: () => void
}) {
  const { puede, usuario } = useAuth()
  const [accion, setAccion] = useState<Accion>(accionInicial)
  const puedeCorregir = !pago.anulado_at && (pago.usuario_id === usuario?.id || puede('pagos_anular'))
  const puedeAnular = !pago.anulado_at && puede('pagos_anular')
  const cerrar = () => setAccion(null)
  return (
    <div className="detalle-pago">
      {pago.anulado_at && (
        <div className="aviso-anulado">
          <strong>Abono anulado</strong>{pago.motivo_anulacion && <>: {pago.motivo_anulacion}</>}
          <span className="suave">{fechaHoraLegible(pago.anulado_at)}{pago.anulado_por_nombre && ` · ${pago.anulado_por_nombre}`}</span>
        </div>
      )}
      <dl className="datos historial-desglose">
        <dt>Capital</dt><dd><Plata valor={pago.capital} /></dd>
        {Number(pago.honorarios) > 0 && <><dt>Honorarios</dt><dd><Plata valor={pago.honorarios} /></dd></>}
        {Number(pago.intereses) > 0 && <><dt>Interés</dt><dd><Plata valor={pago.intereses} /></dd></>}
        {Number(pago.gastos_judiciales) > 0 && <><dt>Gastos</dt><dd><Plata valor={pago.gastos_judiciales} /></dd></>}
        {Number(pago.comision ?? 0) > 0 && <><dt>Comisión Flow</dt><dd><Plata valor={pago.comision!} /></dd></>}
        {pago.numero_comprobante && <><dt>Comprobante</dt><dd className="mono">{pago.numero_comprobante}</dd></>}
        {pago.usuario_nombre && <><dt>Registró</dt><dd>{pago.usuario_nombre}{pago.created_at && ` · ${fechaHoraLegible(pago.created_at)}`}</dd></>}
        {(pago.ediciones ?? 0) > 0 && pago.editado_at && (
          <><dt>Corregido</dt><dd>{fechaHoraLegible(pago.editado_at)}{pago.editado_por_nombre && ` · ${pago.editado_por_nombre}`}</dd></>
        )}
        {pago.observaciones && <><dt>Comentario</dt><dd>{pago.observaciones}</dd></>}
        {pago.descuenta_saldo === false && (
          <><dt>Saldo</dt><dd>No lo movió: la cobranza ya estaba cerrada como pagada (pago cargado después, solo suma al recupero).</dd></>
        )}
        {conCobranza && (
          <><dt>Cobranza</dt><dd><Link to={`/cobranzas/${pago.cobranza_id}`} onClick={alNavegar}>Ver cobranza N° {pago.numero_cobranza}</Link></dd></>
        )}
      </dl>
      {accion === null && !pago.anulado_at && (
        <div className="acciones-fila">
          {puedeCorregir && <button className="btn btn-chico btn-secundario" onClick={() => setAccion('corregir')}>Corregir</button>}
          <button className="btn btn-chico btn-secundario" onClick={() => setAccion('rendicion')}>Rendición</button>
          {puedeAnular && <button className="btn btn-chico btn-peligro" onClick={() => setAccion('anular')}>Anular</button>}
        </div>
      )}
      {accion === 'corregir' && <CorregirPago pago={pago} alCerrar={cerrar} />}
      {accion === 'anular' && <AnularPago pago={pago} alCerrar={cerrar} />}
      {accion === 'rendicion' && <RendicionPago pagoId={pago.id} cobranzaId={pago.cobranza_id} alCerrar={cerrar} />}
    </div>
  )
}

/** Un pago en un cuadro (desde su gestión o desde la tabla de pagos). */
export function PagoModal({ pagoId, conCobranza, accionInicial, alCerrar }: {
  pagoId: string; conCobranza?: boolean; accionInicial?: Accion; alCerrar: () => void
}) {
  const { data: p, error } = useQuery({
    queryKey: ['pago', pagoId],
    queryFn: async () => (await api.get<Pago>(`/pagos/${pagoId}`)).data,
  })
  return (
    <div className="modal-fondo" {...cierreDeFondo(alCerrar)}>
      <div className="modal modal-pago" role="dialog" aria-modal="true" aria-label="Pago" onClick={(e) => e.stopPropagation()}>
        <BotonCerrar alCerrar={alCerrar} />
        {error ? <div className="alerta-error">{mensajeDeError(error)}</div> : !p ? <p className="suave">Cargando…</p> : (
          <>
            <div className="pago-titulo">
              <span className="suave">
                {p.numero_cuota != null ? nombreCuota(p.numero_cuota, null, 'Cuota ') : 'Abono'} · {fechaLegible(p.fecha_pago)}
                {p.forma_pago && ` · ${NOMBRE_FORMA[p.forma_pago] ?? p.forma_pago}`}
              </span>
              <h3 className={p.anulado_at ? 'tachado' : ''}><Plata valor={p.monto} /></h3>
              {p.deudor_nombre && <span>{p.deudor_nombre}</span>}
            </div>
            <DetallePago pago={p} conCobranza={conCobranza} accionInicial={accionInicial} alNavegar={alCerrar} />
          </>
        )}
      </div>
    </div>
  )
}

function useRefrescarPago(pago: Pago) {
  const qc = useQueryClient()
  return () => {
    refrescarCaso(qc, pago.cobranza_id)
    for (const queryKey of [['pagos-deudor'], ['pago', pago.id], ['gestiones']]) qc.invalidateQueries({ queryKey })
  }
}

const CONCEPTOS = [
  ['capital', 'Capital'], ['honorarios', 'Honorarios'], ['intereses', 'Interés'],
  ['gastos_judiciales', 'Gastos judiciales'], ['comision', 'Comisión Flow'],
] as const

function CorregirPago({ pago, alCerrar }: { pago: Pago; alCerrar: () => void }) {
  const refrescar = useRefrescarPago(pago)
  const entero = (v: string | null | undefined) => String(Math.round(Number(v ?? 0)))
  const [montos, setMontos] = useState<Record<string, string>>(() =>
    Object.fromEntries(CONCEPTOS.map(([c]) => [c, entero(pago[c])])))
  const [fecha, setFecha] = useState(pago.fecha_pago.slice(0, 10))
  const [forma, setForma] = useState<string>(pago.forma_pago ?? '')
  const [comprobante, setComprobante] = useState(pago.numero_comprobante ?? '')
  const [comentario, setComentario] = useState(pago.observaciones ?? '')
  const [motivo, setMotivo] = useState('')
  const total = CONCEPTOS.reduce((s, [c]) => s + (Number(montos[c]) || 0), 0)
  const guardar = useMutation({
    mutationFn: () => {
      const cambios: Record<string, unknown> = { motivo: motivo.trim() }
      // Pagos antiguos sin desglose: si no se tocan los montos, no se envían.
      if (CONCEPTOS.some(([c]) => montos[c] !== entero(pago[c]))) {
        for (const [c] of CONCEPTOS) cambios[c] = montos[c] || '0'
        cambios.monto = String(total)
      }
      if (fecha !== pago.fecha_pago.slice(0, 10)) cambios.fecha_pago = fecha
      if (forma !== (pago.forma_pago ?? '')) cambios.forma_pago = forma || null
      if (comprobante !== (pago.numero_comprobante ?? '')) cambios.numero_comprobante = comprobante || null
      if (comentario !== (pago.observaciones ?? '')) cambios.observaciones = comentario || null
      return api.put(`/pagos/${pago.id}`, cambios)
    },
    onSuccess: () => { refrescar(); alCerrar() },
  })
  return (
    <form className="form-corregir" onSubmit={(e: FormEvent) => { e.preventDefault(); guardar.mutate() }}>
      <div className="campos-grilla">
        {CONCEPTOS.map(([c, nombre]) => (
          <label key={c}>{nombre}
            <input type="number" min="0" value={montos[c]} onChange={(e) => setMontos({ ...montos, [c]: e.target.value })} />
          </label>
        ))}
        <div className="total-corregido"><span>Total del pago</span><strong><Plata valor={total} /></strong></div>
        <label>Fecha del pago
          <input type="date" value={fecha} max={fechaLocal()} required onChange={(e) => setFecha(e.target.value)} />
        </label>
        <label>Forma de pago
          <select value={forma} onChange={(e) => setForma(e.target.value)}>
            <option value="">Sin indicar</option>
            {Object.entries(NOMBRE_FORMA).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </label>
        <label>N° comprobante
          <input value={comprobante} maxLength={100} onChange={(e) => setComprobante(e.target.value)} />
        </label>
      </div>
      <label>Comentario
        <input value={comentario} maxLength={500} onChange={(e) => setComentario(e.target.value)} />
      </label>
      <label>Motivo de la corrección *
        <input value={motivo} required minLength={3} maxLength={500} onChange={(e) => setMotivo(e.target.value)}
          placeholder="Ej.: honorarios mal separados" />
      </label>
      <p className="nota">Se recalculan el saldo y la cuota. El pago anterior queda guardado y el cambio, como gestión.</p>
      {guardar.error && <div className="alerta-error">{mensajeDeError(guardar.error)}</div>}
      <div className="acciones-fila">
        <button className="btn btn-chico btn-primario" disabled={guardar.isPending || total <= 0 || motivo.trim().length < 3}>
          {guardar.isPending ? 'Guardando…' : 'Guardar corrección'}
        </button>
        <button type="button" className="btn btn-chico btn-secundario" onClick={alCerrar}>Cancelar</button>
      </div>
    </form>
  )
}

function AnularPago({ pago, alCerrar }: { pago: Pago; alCerrar: () => void }) {
  const refrescar = useRefrescarPago(pago)
  const [motivo, setMotivo] = useState('')
  const anular = useMutation({
    mutationFn: () => api.post(`/pagos/${pago.id}/anular`, { motivo: motivo.trim() }),
    onSuccess: () => { refrescar(); alCerrar() },
  })
  return (
    <form className="form-corregir" onSubmit={(e: FormEvent) => { e.preventDefault(); anular.mutate() }}>
      <label>Motivo de la anulación *
        <input value={motivo} onChange={(e) => setMotivo(e.target.value)} required minLength={3} maxLength={500} autoFocus
          placeholder="Ej.: se ingresó en la cobranza equivocada" />
      </label>
      <p className="nota">
        No se borra: queda tachado y fuera de los totales, el saldo vuelve atrás y su gestión se ve en gris con el motivo.
      </p>
      {anular.error && <div className="alerta-error">{mensajeDeError(anular.error)}</div>}
      <div className="acciones-fila">
        <button className="btn btn-chico btn-peligro" disabled={anular.isPending || motivo.trim().length < 3}>
          {anular.isPending ? 'Anulando…' : 'Anular pago'}
        </button>
        <button type="button" className="btn btn-chico btn-secundario" onClick={alCerrar}>Cancelar</button>
      </div>
    </form>
  )
}

/** El correo de rendición de un pago al cliente, listo para copiar y pegar. */
export function RendicionPago({ pagoId, cobranzaId, alCerrar }: { pagoId: string; cobranzaId: string; alCerrar: () => void }) {
  const { usuario, etiqueta } = useAuth()
  const { data: p } = useQuery({
    queryKey: ['pago', pagoId],
    queryFn: async () => (await api.get<Pago>(`/pagos/${pagoId}`)).data,
  })
  const { data: c } = useQuery({
    queryKey: ['cobranza', cobranzaId],
    queryFn: async () => (await api.get<CobranzaDetalle>(`/cobranzas/${cobranzaId}`)).data,
  })
  if (!p || !c) return <p className="suave">Preparando el correo…</p>
  const idCliente = c.id_externo ? `${etiqueta('id_externo', 'ID cliente')} ${c.id_externo}` : `N° ${c.numero}`
  const asunto = `Rendición de pago - ${c.deudor?.nombre ?? ''} - ${idCliente}`
  const paciente = c.terceros.find((t) => t.rol === 'paciente')
  const montos: [string, string | undefined][] = [
    ['Capital', p.capital], ['Honorarios', p.honorarios], ['Interés', p.intereses],
    ['Gastos judiciales', p.gastos_judiciales], ['Comisión pago en línea', p.comision],
  ]
  const cuerpo = [
    'Estimados:', '',
    'Junto con saludar, informamos el siguiente pago recibido:', '',
    `Deudor: ${c.deudor?.nombre ?? '—'}`,
    c.deudor?.rut && `RUT: ${rutConPuntos(c.deudor.rut)}`,
    paciente && `Paciente: ${paciente.nombre}${paciente.rut ? ` (${rutConPuntos(paciente.rut)})` : ''}`,
    c.id_externo && `${etiqueta('id_externo', 'ID cliente')}: ${c.id_externo}`,
    c.filial && `${etiqueta('filial', 'Filial')}: ${c.filial.nombre}`,
    `Concepto: ${p.numero_cuota != null ? nombreCuota(p.numero_cuota, null, 'Cuota ') : 'Abono'}`,
    `Fecha de pago: ${fechaLegible(p.fecha_pago)}`,
    p.forma_pago && `Forma de pago: ${NOMBRE_FORMA[p.forma_pago] ?? p.forma_pago}`,
    p.numero_comprobante && `N° comprobante: ${p.numero_comprobante}`, '',
    `Total recibido: ${clp(Number(p.monto))}`,
    ...montos.filter(([, v]) => Number(v ?? 0) > 0).map(([n, v]) => `${n}: ${clp(Number(v))}`),
    `Saldo capital pendiente: ${clp(Number(c.monto_actual))}`, '',
    'Saludos cordiales,', usuario?.nombre, usuario?.organizacion.nombre,
  ].filter((l) => l != null).join('\n')
  return (
    <div className="rendicion">
      <label>Asunto
        <span className="con-boton">
          <input readOnly value={asunto} onFocus={(e) => e.target.select()} />
          <button type="button" className="btn btn-chico btn-secundario" onClick={() => copiar(asunto, 'Asunto copiado')}>Copiar</button>
        </span>
      </label>
      <label>Correo
        <textarea readOnly rows={14} value={cuerpo} onFocus={(e) => e.target.select()} />
      </label>
      <div className="acciones-fila">
        <button type="button" className="btn btn-chico btn-primario" onClick={() => copiar(cuerpo, 'Correo copiado', false)}>Copiar correo</button>
        <button type="button" className="btn btn-chico btn-secundario" onClick={alCerrar}>Cerrar</button>
      </div>
    </div>
  )
}
