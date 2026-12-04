import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError, descargarArchivo } from '../api/client'
import { refrescarCaso } from '../api/refrescar'
import type {
  Cobranza, Acuerdo, AcuerdoDetalle, Cuota, EstadoCuota,
} from '../api/tipos'
import { BotonCerrar, NOMBRE_FORMA, Plata, cierreDeFondo, clp, fechaLegible, fechaLocal, nombreCuota } from './utiles'
import ConfirmarGestion, { useConfirmacion } from './ConfirmarGestion'
import { ListaPagos, usePagos } from './HistorialPagos'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { useUF } from './UF'
import EtapasAcuerdo from './EtapasAcuerdo'
import type { Modalidad, ResultadoHonorarios } from '../api/tipos'

// Pestaña "Acuerdo y pagos" de la ficha: el acuerdo con sus cuotas y los
// pagos recibidos (con su desglose y la anulación). Los pagos se registran
// con el formulario de "Registrar gestión" (deja la gestión del pago):
// "Pagar" en una cuota lleva allá con esa cuota elegida. "Ya pagada" (cuotas
// vencidas, típicamente de un acuerdo antiguo) abre ese mismo formulario aquí
// mismo, con la fecha de vencimiento y el monto de la cuota: solo se confirma.
// El backend aplica la cascada: saldo, estado de cuota, acuerdo y cobranza.

const FORMAS_PAGO = [
  'transferencia', 'cheque', 'efectivo', 'deposito',
  'flow', 'presencial', 'bonificacion', 'otro',
] as const

export const NOMBRE_CUOTA: Record<EstadoCuota, string> = {
  pendiente: 'Pendiente',
  pagada: 'Pagada',
  vencida: 'Vencida',
  pagada_parcial: 'Pago parcial',
}

// Reutiliza los colores de las etiquetas de cobranza.
export const CLASE_CUOTA: Record<EstadoCuota, string> = {
  pendiente: 'etiqueta-archivada',
  pagada: 'etiqueta-pagada',
  vencida: 'etiqueta-castigo',
  pagada_parcial: 'etiqueta-acuerdo_pago',
}

/** '2026-10-06' → '06-10-2026' (como lo escribe el servidor en las gestiones). */
const ddmmaaaa = (iso: string) => iso.slice(0, 10).split('-').reverse().join('-')

export default function Finanzas({ cobranza, alPedirAcuerdo, alPagar }: {
  cobranza: Cobranza
  /** Abre "Registrar gestión" en modo acuerdo (gestión + acuerdo en un paso). */
  alPedirAcuerdo?: (renegocia?: AcuerdoDetalle) => void
  /** Abre "Registrar gestión" en modo pago, con esa cuota elegida. */
  alPagar?: (cuotaId?: string) => void
}) {
  const qc = useQueryClient()
  const cobranzaId = cobranza.id
  const { pedir, modal } = useConfirmacion()
  const motivoBaja = useRef<HTMLInputElement>(null)
  // Cuota que se está marcando como ya pagada (formulario en un cuadro, sin salir de aquí).
  const [marcando, setMarcando] = useState<Cuota | null>(null)
  const hoy = fechaLocal()

  const { data: acuerdos } = useQuery({
    queryKey: ['acuerdos', cobranzaId],
    queryFn: async () =>
      (await api.get<Acuerdo[]>('/acuerdos/', { params: { cobranza_id: cobranzaId } })).data,
  })

  // El acuerdo relevante: el vigente si existe, si no el más reciente.
  const acuerdo = acuerdos?.find((a) => a.estado === 'vigente') ?? acuerdos?.[0]

  const { data: acuerdoDetalle } = useQuery({
    queryKey: ['acuerdo', acuerdo?.id],
    enabled: acuerdo !== undefined,
    queryFn: async () =>
      (await api.get<AcuerdoDetalle>(`/acuerdos/${acuerdo!.id}`)).data,
  })

  const { data: pagos } = usePagos({ cobranza_id: cobranzaId })
  const vigentes = (pagos ?? []).filter((p) => !p.anulado_at)

  // Refresca todo lo que la cascada del backend puede haber cambiado.
  const refrescarTodo = () => refrescarCaso(qc, cobranzaId)

  function pedirBaja(a: AcuerdoDetalle) {
    const hoy = fechaLocal()
    const atrasadas = a.cuotas.filter((c) => c.estado !== 'pagada' && c.fecha_vencimiento < hoy)
    const monto = atrasadas.reduce((s, c) => s + Number(c.monto) - Number(c.monto_pagado), 0)
    const ids = new Set(a.cuotas.map((c) => c.id))
    const ultimo = vigentes.filter((p) => p.cuota_id && ids.has(p.cuota_id)).map((p) => p.fecha_pago).sort().at(-1)
    pedir({
      titulo: 'Dar de baja el acuerdo',
      gestion: `ACUERDO DADO DE BAJA por no pago: ${atrasadas.length} cuota(s) atrasada(s) por ${clp(monto)}; `
        + `último pago de cuota: ${ultimo ? ddmmaaaa(ultimo) : 'ninguno'}.`,
      detalle: (
        <>
          <p className="suave">El acuerdo pasa a incumplido y la cobranza vuelve a gestión.</p>
          <label className="campo-ancho">
            Motivo (opcional, se agrega a la gestión)
            <input ref={motivoBaja} maxLength={500} placeholder="Ej.: no contesta desde agosto" />
          </label>
        </>
      ),
      confirmar: 'Sí, dar de baja',
      accion: async () => {
        await api.post(`/acuerdos/${a.id}/baja`, { motivo: motivoBaja.current?.value.trim() || null })
        refrescarTodo()
      },
    })
  }

  const anteriores = (acuerdos ?? []).filter((a) => a.id !== acuerdo?.id)

  return (
    <div className="finanzas">
      <section className="tarjeta">
        <h2>Acuerdo de pago</h2>
        {acuerdoDetalle ? (
          <>
            <div className="acuerdo-resumen">
              <div>
                <span className="suave">Acuerdo del {fechaLegible(acuerdoDetalle.fecha_acuerdo)}</span>{' '}
                <span className={`etiqueta ${acuerdoDetalle.estado === 'vigente'
                  ? 'etiqueta-activa'
                  : acuerdoDetalle.estado === 'cumplido'
                    ? 'etiqueta-pagada'
                    : acuerdoDetalle.estado === 'renegociado' ? 'etiqueta-archivada' : 'etiqueta-castigo'}`}>
                  {acuerdoDetalle.estado}
                </span>
              </div>
              <div>
                <Plata valor={acuerdoDetalle.monto_total_acordado} /> en{' '}
                {acuerdoDetalle.numero_cuotas} cuota(s)
                {Number(acuerdoDetalle.pie) > 0 && (
                  <span className="suave"> · pie <Plata valor={acuerdoDetalle.pie} /></span>
                )}
              </div>
              <div className="acuerdo-acciones">
                <button className="btn btn-chico btn-secundario"
                  onClick={() => descargarArchivo(`/documentos/acuerdo/${acuerdoDetalle.id}`)}>
                  {cobranza.tipo === 'judicial' ? 'Avenimiento' : 'Acuerdo'}
                </button>
                {acuerdoDetalle.estado === 'vigente' && alPedirAcuerdo && (
                  <button className="btn btn-chico btn-secundario" onClick={() => alPedirAcuerdo(acuerdoDetalle)}>
                    Renegociar
                  </button>
                )}
                {acuerdoDetalle.estado === 'vigente' && (
                  <button className="btn btn-chico btn-peligro" onClick={() => pedirBaja(acuerdoDetalle)}>
                    Dar de baja
                  </button>
                )}
              </div>
            </div>

            {acuerdoDetalle.estado === 'vigente' && <EtapasAcuerdo acuerdo={acuerdoDetalle} alCambiar={refrescarTodo} />}
            {acuerdoDetalle.motivo_termino && <p className="nota">Quedó sin efecto: {acuerdoDetalle.motivo_termino}</p>}

            <div className="tabla-desplazable">
              <table className="tabla tabla-cuotas">
                <thead>
                  <tr>
                    <th>Cuota</th><th>Vence</th>
                    <th className="der">Monto</th><th className="der">Pagado</th>
                    <th>Estado</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {acuerdoDetalle.cuotas.map((c) => (
                    <tr key={c.id}>
                      <td className="mono">{nombreCuota(c.numero_cuota, acuerdoDetalle.numero_cuotas)}</td>
                      <td>{fechaLegible(c.fecha_vencimiento)}</td>
                      <td className="der"><Plata valor={c.monto} /></td>
                      <td className="der"><Plata valor={c.monto_pagado} /></td>
                      <td>
                        <span className={`etiqueta ${CLASE_CUOTA[c.estado]}`}>
                          {NOMBRE_CUOTA[c.estado]}
                        </span>
                      </td>
                      <td className="der acciones-cuota">
                        {c.estado !== 'pagada' && acuerdoDetalle.estado === 'vigente' && c.fecha_vencimiento < hoy && (
                          <button className="btn btn-chico btn-secundario" onClick={() => setMarcando(c)}
                            title="Registra el pago de esta cuota con su fecha de vencimiento (puedes cambiarla)">
                            Ya pagada
                          </button>
                        )}
                        {c.estado !== 'pagada' && acuerdoDetalle.estado === 'vigente' && alPagar && (
                          <button className="btn btn-chico btn-secundario" onClick={() => alPagar(c.id)}>
                            Pagar
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {acuerdoDetalle.estado === 'vigente'
              && acuerdoDetalle.cuotas.some((c) => c.estado !== 'pagada' && c.fecha_vencimiento < hoy) && (
              <p className="nota">
                ¿Acuerdo antiguo o pagos que no se registraron? Usa "Ya pagada" en cada cuota que el deudor
                ya pagó: queda el pago con su fecha y descuenta el saldo, como cualquier pago.
              </p>
            )}
            {acuerdoDetalle.estado === 'cumplido' && acuerdoDetalle.cuotas.some((c) => c.estado !== 'pagada') && (
              <p className="nota">Cumplido por adelantado: el deudor pagó el total antes de terminar las cuotas.</p>
            )}
            {anteriores.length > 0 && (
              <details className="acuerdos-pasados" open={anteriores.length < 3}>
                <summary>Acuerdos pasados ({anteriores.length})</summary>
                <ul>
                  {anteriores.map((a) => (
                    <li key={a.id}>
                      <div>
                        <strong>{fechaLegible(a.fecha_acuerdo)}</strong>
                        <span className={`etiqueta ${a.estado === 'cumplido' ? 'etiqueta-pagada' : a.estado === 'renegociado' ? 'etiqueta-archivada' : 'etiqueta-castigo'}`}>{a.estado}</span>
                        <span><Plata valor={a.monto_total_acordado} /> en {a.numero_cuotas} cuota(s) desde el {fechaLegible(a.fecha_primera_cuota)}</span>
                      </div>
                      {a.motivo_termino && <div className="suave">Motivo: {a.motivo_termino}</div>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        ) : (
          <div className="sin-acuerdo">
            <p className="suave">Esta cobranza no tiene un acuerdo de pago.</p>
            {alPedirAcuerdo && (
              <button className="btn btn-secundario" onClick={() => alPedirAcuerdo()}>+ Registrar acuerdo de pago</button>
            )}
            <LinkCalculadora cobranzaId={cobranzaId} />
          </div>
        )}
      </section>

      <section className="tarjeta">
        <div className="tarjeta-cabecera">
          <h2>Pagos recibidos ({vigentes.length})</h2>
          {vigentes.length > 0 && (
            <span className="suave">
              Total: <strong><Plata valor={vigentes.reduce((s, p) => s + Number(p.monto), 0)} /></strong>
            </span>
          )}
        </div>
        <ListaPagos cobranzaId={cobranzaId} />
        <p className="nota">
          Abre un pago para ver su desglose. Un pago mal ingresado se anula (no se borra): queda tachado,
          fuera de los totales, y su gestión sigue en el historial.
        </p>
      </section>
      {modal}
      {marcando && acuerdoDetalle && (
        <div className="modal-fondo" {...cierreDeFondo(() => setMarcando(null))}>
          <div className="modal modal-ancho" role="dialog" aria-modal="true" aria-label="Marcar cuota como pagada"
            onClick={(e) => e.stopPropagation()}><BotonCerrar alCerrar={() => setMarcando(null)} />
            <p className="suave">
              {nombreCuota(marcando.numero_cuota, acuerdoDetalle.numero_cuotas, 'Cuota ')} · vencía el{' '}
              {fechaLegible(marcando.fecha_vencimiento)}. Revisa la fecha y los montos y confirma.
            </p>
            <FormPago cobranzaId={cobranzaId} cuota={marcando} saldo={cobranza.monto_actual} modalidad={cobranza.tipo}
              fechaInicial={marcando.fecha_vencimiento}
              alTerminar={() => { setMarcando(null); refrescarTodo() }}
              alCancelar={() => setMarcando(null)} />
          </div>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------
// Formulario para registrar un pago (de una cuota o directo)
// ------------------------------------------------------------

function LinkCalculadora({ cobranzaId }: { cobranzaId: string }) {
  const { tiene } = useAuth()
  if (!tiene('calculadora_369')) return null
  return (
    <p className="nota">
      <Link to={`/calculadora?cobranza=${cobranzaId}`}>Armar el acuerdo con la calculadora 3-6-9</Link>
      {' '}(interés, pie, honorarios por tramos y texto del acuerdo).
    </p>
  )
}


// ------------------------------------------------------------
// Formulario de pago (de una cuota o abono libre)
// ------------------------------------------------------------
// Se ingresa lo que pagó el deudor; el desglose se arma solo:
//  - cuota de un acuerdo calculado: el desglose guardado de la cuota;
//  - plan con calculadora: capital y honorarios 3-6-9 con la UF del día
//    del pago;
//  - si no: todo a capital.
// Siempre se puede editar el desglose a mano: entonces lo recibido es la
// suma. En judicial se elige el % de honorarios (por defecto el del cliente).

const entero = (v: string | null | undefined) => (v == null ? '' : String(Math.round(Number(v))))

export interface PagoRegistrado {
  id: string
  monto: number
  capital: number
  honorarios: number
  intereses: number
  gastos: number
  comision: number
  fecha: string
  cuota: number | null
}

export function FormPago({
  cobranzaId, cuota, saldo, modalidad = 'extrajudicial', total: pagaTodo = false, acuerdoVigente = false,
  fechaInicial, alTerminar, alCancelar,
}: {
  cobranzaId: string
  cuota: Cuota | null
  /** Saldo capital de la cobranza: el capital del pago no puede superarlo. */
  saldo?: string | number
  modalidad?: Modalidad
  /** "Pagó el total": deja listo el saldo capital + honorarios y abre la confirmación. */
  total?: boolean
  /** Hay un acuerdo vigente (pagar el total lo deja cumplido). */
  acuerdoVigente?: boolean
  /** Fecha del pago con la que parte (ej. el vencimiento de una cuota ya pagada). */
  fechaInicial?: string
  alTerminar: (pago: PagoRegistrado) => void
  alCancelar: () => void
}) {
  const { tiene } = useAuth()
  const conCalculadora = tiene('calculadora_369')
  const judicial = modalidad === 'judicial'
  const saldoCuota = cuota ? Math.max(0, Number(cuota.monto) - Number(cuota.monto_pagado)) : 0
  const desgloseGuardado = cuota != null && cuota.capital != null && Number(cuota.monto_pagado) === 0

  const [total, setTotal] = useState(cuota ? String(Math.round(saldoCuota)) : '')
  const [fecha, setFecha] = useState(fechaInicial && fechaInicial < fechaLocal() ? fechaInicial : fechaLocal())
  const [forma, setForma] = useState('transferencia')
  const [comprobante, setComprobante] = useState('')
  const [comentario, setComentario] = useState('')
  const [editando, setEditando] = useState(false)
  const [capital, setCapital] = useState(desgloseGuardado ? entero(cuota!.capital) : '')
  const [honorarios, setHonorarios] = useState(desgloseGuardado ? entero(cuota!.honorarios) : '0')
  const [interes, setInteres] = useState(desgloseGuardado ? entero(cuota!.intereses) : '0')
  const [gastos, setGastos] = useState(desgloseGuardado ? entero(cuota!.gastos_judiciales ?? '0') : '0')
  const [comision, setComision] = useState(desgloseGuardado ? entero(cuota!.comision ?? '0') : '0')
  // % de honorarios judiciales: el del cliente (o el general) hasta que se elija otro.
  const [pct, setPct] = useState('')
  // Extrajudicial a mano: los honorarios siguen al capital (3-6-9) hasta que se escriban.
  const [honorariosAMano, setHonorariosAMano] = useState(false)
  const [origen, setOrigen] = useState(desgloseGuardado ? 'Desglose de la cuota según el acuerdo.' : '')
  const [confirmando, setConfirmando] = useState(false)
  const [error, setError] = useState('')
  const [esTotal, setEsTotal] = useState(false)
  const [calculandoTotal, setCalculandoTotal] = useState(false)
  const { data: uf, isError: sinUF } = useUF(fecha < fechaLocal() ? fecha : undefined)

  // Automático: lo recibido se separa en capital + honorarios (salvo que la
  // cuota ya traiga su desglose y el total sea el de la cuota).
  useEffect(() => {
    if (editando) return
    const monto = Number(total)
    if (!(monto > 0)) return
    if (desgloseGuardado && monto === Math.round(saldoCuota)) return
    const conHonorarios = conCalculadora && (judicial || Boolean(uf))
    const tope = saldo == null ? null : Math.round(Number(saldo))
    const t = setTimeout(async () => {
      let cap = monto
      let hon = 0
      let pctUsado = pct !== '' ? Number(pct) : null
      let nota = 'Todo el monto va a capital. Usa "Editar desglose" si incluye honorarios, interés o comisión.'
      try {
        if (conHonorarios) {
          const { data } = await api.post<ResultadoHonorarios>('/calculadora/abono', {
            abono: monto, modalidad, uf: judicial ? null : uf?.valor, cobranza_id: cobranzaId,
            pct_judicial: judicial && pct !== '' ? pct : null,
          })
          cap = Math.round(Number(data.capital))
          hon = Math.round(Number(data.total_honorarios))
          if (judicial && pct === '' && data.pct_judicial != null) {
            pctUsado = Number(data.pct_judicial)
            setPct(String(pctUsado))
          }
          nota = judicial
            ? 'Separado con el porcentaje de honorarios judiciales.'
            : `Separado con la tabla 3-6-9 (UF ${Number(uf!.valor).toLocaleString('es-CL')}).`
        }
        let int = 0
        // Paga toda la deuda y más (interés, gastos…): el capital llega justo al saldo, los
        // honorarios son los de ese capital y lo que sobra queda como interés.
        if (tope != null && cap > tope) {
          cap = tope
          if (conHonorarios && judicial) {
            hon = Math.round(tope * (pctUsado ?? 0) / 100)
          } else if (conHonorarios) {
            const { data } = await api.post<ResultadoHonorarios>('/calculadora/honorarios',
              { capital: tope, uf: uf!.valor, modalidad })
            hon = Math.round(Number(data.total_honorarios))
          } else {
            hon = 0
          }
          hon = Math.min(hon, monto - cap)
          int = monto - cap - hon
          nota = `Paga toda la deuda: capital completo (${clp(cap)})${hon ? `, honorarios ${clp(hon)}` : ''}`
            + `${int ? ` y ${clp(int)} como interés` : ''}. Si incluye comisión Flow u otro concepto, ajústalo en "Editar desglose".`
        }
        setCapital(String(cap)); setHonorarios(String(hon)); setInteres(String(int)); setGastos('0'); setComision('0')
        setOrigen(nota)
      } catch {
        const capital = tope != null ? Math.min(monto, tope) : monto
        setCapital(String(capital)); setHonorarios('0'); setInteres(String(monto - capital)); setGastos('0'); setComision('0')
        setOrigen('No se pudieron calcular los honorarios: revisa el desglose con "Editar desglose".')
      }
    }, conHonorarios ? 350 : 0)
    return () => clearTimeout(t)
  }, [total, editando, conCalculadora, judicial, modalidad, uf, desgloseGuardado, saldoCuota, pct, cobranzaId, saldo])

  // A mano, extrajudicial: al cambiar el capital, honorarios 3-6-9 de ese capital.
  useEffect(() => {
    if (!editando || judicial || honorariosAMano || !conCalculadora || !uf) return
    const cap = Number(capital)
    if (!(cap > 0)) return
    const t = setTimeout(() => {
      api.post<ResultadoHonorarios>('/calculadora/honorarios', { capital: cap, uf: uf.valor, modalidad })
        .then(({ data }) => setHonorarios(entero(data.total_honorarios)))
        .catch(() => undefined)
    }, 350)
    return () => clearTimeout(t)
  }, [capital, editando, judicial, honorariosAMano, conCalculadora, uf, modalidad])

  const suma = (Number(capital) || 0) + (Number(honorarios) || 0) + (Number(interes) || 0) + (Number(gastos) || 0)
    + (Number(comision) || 0)
  // A mano, lo recibido es la suma del desglose.
  const monto = editando ? suma : Number(total) || 0
  const cuadra = Math.round(suma) === Math.round(monto)
  const saldoCapital = saldo == null ? null : Number(saldo)
  const excede = saldoCapital != null && Math.round(Number(capital) || 0) > Math.round(saldoCapital)
  const pctEquivalente = Number(capital) > 0 ? (Number(honorarios) || 0) / Number(capital) * 100 : 0

  function cambiarCapital(v: string) {
    setCapital(v)
    if (judicial && pct !== '') setHonorarios(String(Math.round((Number(v) || 0) * Number(pct) / 100)))
  }
  function cambiarHonorarios(v: string) {
    setHonorarios(v)
    setHonorariosAMano(true)
    if (judicial && Number(capital) > 0) setPct(String(Math.round((Number(v) || 0) / Number(capital) * 10000) / 100))
  }
  function cambiarPct(v: string) {
    setPct(v)
    if (editando) setHonorarios(String(Math.round((Number(capital) || 0) * (Number(v) || 0) / 100)))
  }
  function cambiarTotal(v: string) {
    setTotal(v)
    setEditando(false)
    setHonorariosAMano(false)
  }
  function alternarModo() {
    if (editando) { setTotal(String(Math.round(suma))); setHonorariosAMano(false) }
    setEditando(!editando)
  }

  // "Pagó el total": capital = todo el saldo y los honorarios de ese capital
  // (3-6-9 con la UF del día del pago, o el % judicial). Queda a mano para
  // ajustarlo y se abre la confirmación con los montos.
  async function pagarTotal() {
    const cap = Math.round(Number(saldo) || 0)
    if (!(cap > 0)) return
    setError('')
    setCalculandoTotal(true)
    let hon = 0
    let nota = 'Pagó el total: el saldo capital completo. Si incluye honorarios, interés o comisión, agrégalos aquí.'
    try {
      if (conCalculadora && (judicial || uf)) {
        const { data } = await api.post<ResultadoHonorarios>('/calculadora/honorarios', {
          capital: cap, modalidad, uf: judicial ? null : uf!.valor, cobranza_id: cobranzaId,
          pct_judicial: judicial && pct !== '' ? pct : null,
        })
        hon = Math.round(Number(data.total_honorarios))
        if (judicial && data.pct_judicial != null) setPct(String(Number(data.pct_judicial)))
        nota = `Pagó el total: saldo capital completo y honorarios ${judicial ? 'judiciales' : '3-6-9'} de ese capital. Ajusta si corresponde.`
      }
    } catch {
      nota = 'Pagó el total: no se pudieron calcular los honorarios; agrégalos aquí si corresponde.'
    }
    setEditando(true)
    setHonorariosAMano(true)
    setCapital(String(cap)); setHonorarios(String(hon)); setInteres('0'); setGastos('0'); setComision('0')
    setOrigen(nota)
    setEsTotal(true)
    setCalculandoTotal(false)
    setConfirmando(true)
  }

  // Abierto como "Pagó el total": se arma solo apenas está la UF (o si no se pudo traer).
  const totalHecho = useRef(false)
  useEffect(() => {
    if (!pagaTodo || totalHecho.current) return
    if (conCalculadora && !judicial && !uf && !sinUF) return
    totalHecho.current = true
    void pagarTotal()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagaTodo, uf, sinUF])

  const pagar = useMutation({
    mutationFn: async () => {
      return (await api.post<{ id: string }>('/pagos/', {
        cobranza_id: cobranzaId,
        cuota_id: cuota?.id ?? null,
        fecha_pago: fecha,
        monto: String(monto),
        capital: capital || '0',
        honorarios: honorarios || '0',
        intereses: interes || '0',
        gastos_judiciales: gastos || '0',
        comision: comision || '0',
        forma_pago: forma,
        numero_comprobante: comprobante || null,
        observaciones: comentario.trim() || null,
        estado_pago: cuota ? 'cuota' : 'abono',
      })).data.id
    },
    onSuccess: (id) => {
      setConfirmando(false)
      alTerminar({
        id, monto, capital: Number(capital) || 0, honorarios: Number(honorarios) || 0,
        intereses: Number(interes) || 0, gastos: Number(gastos) || 0, comision: Number(comision) || 0, fecha,
        cuota: cuota?.numero_cuota ?? null,
      })
    },
    onError: (err) => setError(mensajeDeError(err)),
  })

  function alEnviar(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (!cuadra) { setError('El desglose debe sumar exactamente el monto recibido.'); return }
    if (excede) { setError('El monto es mayor que la deuda.'); return }
    setConfirmando(true)
  }

  // La gestión que dejará el pago (el mismo texto que arma el servidor).
  const conceptos = [
    Number(capital) > 0 && `Saldo Capital: ${clp(Number(capital))}`,
    Number(honorarios) > 0 && `Honorarios: ${clp(Number(honorarios))}`,
    Number(interes) > 0 && `Interés: ${clp(Number(interes))}`,
    Number(gastos) > 0 && `Gastos judiciales: ${clp(Number(gastos))}`,
    Number(comision) > 0 && `Comisión pago en línea: ${clp(Number(comision))}`,
  ].filter(Boolean)
  const restante = saldoCapital != null ? Math.max(0, saldoCapital - (Number(capital) || 0)) : null
  const textoGestion = [
    (cuota ? `Pago de ${cuota.numero_cuota === 0 ? 'pie' : `cuota ${cuota.numero_cuota}`}` : 'Se realizó un abono')
      + ` por un total de ${clp(monto)}.`
      + (conceptos.length ? ` Desglose: ${conceptos.join(' · ')}.` : '')
      + (restante != null ? ` Saldo capital restante: ${clp(restante)}.` : ''),
    comentario.trim(),
    restante === 0
      ? `Además: CUENTA SALDADA. La cobranza queda en estado pagada.${!cuota && acuerdoVigente
        ? ' El acuerdo de pago queda cumplido (pagó el total por adelantado).' : ''}`
      : '',
  ].filter(Boolean).join('\n')

  return (
    <form className="form-finanzas form-pago" onSubmit={alEnviar}>
      <div className="form-pago-cabecera">
        <h3>{esTotal || pagaTodo ? 'Pagó el total' : !cuota ? 'Abono'
          : cuota.numero_cuota === 0 ? 'Pago del pie' : `Pago de la cuota ${cuota.numero_cuota}`}</h3>
        {!cuota && Number(saldo) > 0 && (
          <button type="button" className="btn btn-chico btn-primario" onClick={() => void pagarTotal()}
            disabled={calculandoTotal} title="Deja listo el saldo capital completo más sus honorarios: solo confirmas los montos">
            {calculandoTotal ? 'Calculando…' : `Pagó el total (${clp(Number(saldo))} + honorarios)`}
          </button>
        )}
      </div>
      <div className="fila">
        <label className="campo-destacado">
          Monto recibido *
          <input type="number" min="1" value={editando ? String(Math.round(suma)) : total}
            onChange={(e) => cambiarTotal(e.target.value)} required autoFocus placeholder="$" />
          {editando && <span className="nota">Suma del desglose</span>}
        </label>
        <label>
          Fecha del pago
          <input type="date" value={fecha} max={fechaLocal()} onChange={(e) => setFecha(e.target.value)} required />
        </label>
        <label>
          Forma de pago
          <select value={forma} onChange={(e) => setForma(e.target.value)}>
            {FORMAS_PAGO.map((f) => <option key={f} value={f}>{NOMBRE_FORMA[f]}</option>)}
          </select>
        </label>
        <label>
          N° comprobante
          <input value={comprobante} onChange={(e) => setComprobante(e.target.value)} placeholder="opcional" />
        </label>
      </div>

      {(monto > 0 || editando) && (
        <div className="desglose">
          {judicial && conCalculadora && (
            <div className="desglose-pct">
              <label>
                Honorarios judiciales
                <span className="con-sufijo">
                  <input type="number" min="0" max="100" step="0.5" value={pct} placeholder="%"
                    onChange={(e) => cambiarPct(e.target.value)} aria-label="Porcentaje de honorarios judiciales" />
                  <span>%</span>
                </span>
              </label>
              <div className="chips">
                {[5, 10, 15, 20].map((p) => (
                  <button key={p} type="button" className={`chip ${Number(pct) === p ? 'elegido' : ''}`}
                    onClick={() => cambiarPct(String(p))}>{p} %</button>
                ))}
              </div>
            </div>
          )}
          {editando ? (
            <div className="fila desglose-campos">
              <label>Capital *<input type="number" min="0" value={capital} onChange={(e) => cambiarCapital(e.target.value)} /></label>
              <label>
                Honorarios
                <input type="number" min="0" value={honorarios} onChange={(e) => cambiarHonorarios(e.target.value)} />
                {Number(capital) > 0 && <span className="nota">= {formatoPct(pctEquivalente)} del capital</span>}
              </label>
              <label>Interés<input type="number" min="0" value={interes} onChange={(e) => setInteres(e.target.value)} /></label>
              <label>
                Comisión Flow
                <input type="number" min="0" value={comision} onChange={(e) => setComision(e.target.value)} />
                <span className="nota">pago en línea</span>
              </label>
              {(judicial || Number(gastos) > 0) && (
                <label>Gastos judiciales<input type="number" min="0" value={gastos} onChange={(e) => setGastos(e.target.value)} /></label>
              )}
            </div>
          ) : (
            <div className="desglose-resumen">
              <span>Capital <strong><Plata valor={capital || 0} /></strong></span>
              {Number(honorarios) > 0 && (
                <span>Honorarios <strong><Plata valor={honorarios} /></strong>
                  <span className="suave"> · {formatoPct(pctEquivalente)} del capital</span></span>
              )}
              {Number(interes) > 0 && <span>Interés <strong><Plata valor={interes} /></strong></span>}
              {Number(gastos) > 0 && <span>Gastos <strong><Plata valor={gastos} /></strong></span>}
              {Number(comision) > 0 && <span>Comisión Flow <strong><Plata valor={comision} /></strong></span>}
            </div>
          )}
          <div className="desglose-pie">
            <span className="suave">
              {editando ? 'A mano: el monto recibido es la suma de capital, honorarios, interés, comisión y gastos.' : origen}
            </span>
            <button type="button" className="btn btn-chico btn-secundario" onClick={alternarModo}>
              {editando ? 'Volver al automático' : 'Editar desglose'}
            </button>
          </div>
          {!cuadra && (editando ? (
            <div className="alerta-error">
              El desglose suma <Plata valor={suma} /> y el monto es <Plata valor={monto} />
              {' '}(diferencia <Plata valor={monto - suma} />).
            </div>
          ) : <p className="nota">Calculando el desglose…</p>)}
          {cuadra && excede && (
            <div className="alerta-error">
              El monto es mayor que la deuda: el capital de este pago (<Plata valor={capital} />)
              {' '}supera el saldo capital de <Plata valor={saldoCapital!} />.
            </div>
          )}
        </div>
      )}

      <label className="campo-ancho">
        Comentario (opcional)
        <input value={comentario} onChange={(e) => setComentario(e.target.value)} maxLength={500}
          placeholder="Ej.: pagó en la oficina, envió comprobante por WhatsApp…" />
      </label>
      <p className="nota">
        Solo el capital descuenta el saldo; los honorarios van aparte. El pago entra al recupero del mes y
        queda en el historial junto con tu comentario.
      </p>
      {error && !confirmando && <div className="alerta-error">{error}</div>}
      <div className="fila">
        <button className="btn btn-primario" disabled={pagar.isPending || monto <= 0 || !cuadra || excede}>
          {`Registrar ${cuota ? 'pago' : 'abono'} de ${monto > 0 ? clp(monto) : ''}`}
        </button>
        <button type="button" className="btn btn-secundario" onClick={alCancelar}>Cancelar</button>
      </div>

      {confirmando && (
        <ConfirmarGestion
          titulo={esTotal ? `Pagó el total: ${clp(monto)}` : `Registrar ${cuota ? 'pago' : 'abono'} de ${clp(monto)}`}
          detalle={esTotal ? (
            <p className="suave">
              Capital <strong>{clp(Number(capital) || 0)}</strong>
              {Number(honorarios) > 0 && <> + honorarios <strong>{clp(Number(honorarios))}</strong></>}
              {' '}· fecha {fechaLegible(fecha)}. Si algo no calza, vuelve y ajusta el desglose.
            </p>
          ) : undefined}
          gestion={textoGestion}
          confirmar={`Sí, registrar ${cuota ? 'pago' : 'abono'}`}
          pendiente={pagar.isPending}
          error={error}
          alConfirmar={() => { setError(''); pagar.mutate() }}
          alCancelar={() => { setConfirmando(false); setError('') }}
        />
      )}
    </form>
  )
}

/** 9.5 → "9,5 %" */
function formatoPct(v: number): string {
  return `${(Math.round(v * 100) / 100).toLocaleString('es-CL')} %`
}

export { NOMBRE_FORMA }
