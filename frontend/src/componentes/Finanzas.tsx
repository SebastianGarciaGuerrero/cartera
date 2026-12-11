import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError, descargarArchivo } from '../api/client'
import { refrescarCaso } from '../api/refrescar'
import type {
  Cobranza, Acuerdo, AcuerdoDetalle, Cuota, EstadoCuota,
} from '../api/tipos'
import { BotonCerrar, NOMBRE_FORMA, Plata, cierreDeFondo, clp, fechaLegible, fechaLocal, nombreCuota } from './utiles'
import ConfirmarGestion from './ConfirmarGestion'
import { BajaAcuerdo, CorregirAcuerdo, EstadoAcuerdoEtiqueta } from './AccionesAcuerdo'
import { useAuth } from '../auth'
import { consultaUF, formatoUF, useUF } from './UF'
import EtapasAcuerdo from './EtapasAcuerdo'
import type { Modalidad, ResultadoHonorarios } from '../api/tipos'

// Pestaña "Acuerdos" de la ficha: el vigente con sus etapas y sus cuotas
// (pagadas, atrasadas, por vencer) y los pasados, cada uno con sus cuotas y
// por qué terminó. "Pagar" en una cuota lleva a "Registrar gestión" con esa
// cuota elegida; "Ya pagada" (cuotas vencidas) abre ese mismo formulario aquí,
// con la fecha de vencimiento. Los pagos están en su propia pestaña.
// También vive aquí FormPago, el formulario de pago que usan todos.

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

export default function Finanzas({ cobranza, alPedirAcuerdo, alPagar }: {
  cobranza: Cobranza
  /** Abre "Registrar gestión" en modo acuerdo; con uno vigente, para renegociarlo. */
  alPedirAcuerdo?: (renegocia?: AcuerdoDetalle) => void
  /** Abre "Registrar gestión" en modo pago, con esa cuota elegida. */
  alPagar?: (cuotaId?: string) => void
}) {
  const qc = useQueryClient()
  const cobranzaId = cobranza.id
  const refrescarTodo = () => refrescarCaso(qc, cobranzaId)
  // Cuota que se está marcando como ya pagada (formulario en un cuadro, sin salir de aquí).
  const [marcando, setMarcando] = useState<Cuota | null>(null)
  const [corrigiendo, setCorrigiendo] = useState(false)
  const [dandoBaja, setDandoBaja] = useState(false)

  const { data: acuerdos, isLoading } = useQuery({
    queryKey: ['acuerdos', cobranzaId],
    queryFn: async () => (await api.get<Acuerdo[]>('/acuerdos/', { params: { cobranza_id: cobranzaId } })).data,
  })
  const vigente = acuerdos?.find((a) => a.estado === 'vigente')
  const pasados = (acuerdos ?? []).filter((a) => a.id !== vigente?.id)
  const { data: detalle } = useQuery({
    queryKey: ['acuerdo', vigente?.id],
    enabled: vigente !== undefined,
    queryFn: async () => (await api.get<AcuerdoDetalle>(`/acuerdos/${vigente!.id}`)).data,
  })

  return (
    <div className="finanzas">
      <section className="tarjeta">
        {vigente && detalle ? (
          <>
            <div className="acuerdo-encabezado">
              <div>
                <h2>Acuerdo vigente</h2>
                <span><strong><Plata valor={detalle.monto_total_acordado} /></strong> en {detalle.numero_cuotas} cuota(s)
                  {Number(detalle.pie) > 0 && <> · pie <Plata valor={detalle.pie} /></>}
                  <span className="suave"> · del {fechaLegible(detalle.fecha_acuerdo)}{(detalle.version ?? 0) > 0 && ' · corregido'}</span></span>
              </div>
              <div className="acciones-fila">
                <button className="btn btn-chico btn-primario" onClick={() => descargarArchivo(`/documentos/acuerdo/${detalle.id}`, undefined, 'Preparando el documento del acuerdo…')}>
                  Descargar {cobranza.tipo === 'judicial' ? 'avenimiento' : 'acuerdo'}
                </button>
                <button className="btn btn-chico btn-secundario" onClick={() => setCorrigiendo(true)}
                  title="Un dato mal escrito: sigue siendo el mismo acuerdo">Corregir</button>
                {alPedirAcuerdo && (
                  <button className="btn btn-chico btn-secundario" onClick={() => alPedirAcuerdo(detalle)}
                    title="Cambiaron los términos con el deudor: un acuerdo nuevo reemplaza a este">Renegociar</button>
                )}
                <button className="btn btn-chico btn-peligro" onClick={() => setDandoBaja(true)}>Dar de baja</button>
              </div>
            </div>
            <EtapasAcuerdo acuerdo={detalle} alCambiar={refrescarTodo} />
            <TablaCuotas acuerdo={detalle} alMarcar={setMarcando} alPagar={alPagar} />
          </>
        ) : isLoading || vigente ? <p className="suave">Cargando…</p> : (
          <div className="sin-acuerdo">
            <h2>Acuerdo vigente</h2>
            <p className="suave">No hay un acuerdo vigente en esta cobranza.</p>
            {alPedirAcuerdo && Number(cobranza.monto_actual) > 0 && (
              <button className="btn btn-primario" onClick={() => alPedirAcuerdo()}>Nuevo acuerdo</button>
            )}
          </div>
        )}
      </section>

      {pasados.length > 0 && (
        <section className="tarjeta">
          <h2>Acuerdos pasados ({pasados.length})</h2>
          <ul className="acuerdos-pasados">
            {pasados.map((a) => <AcuerdoPasado key={a.id} acuerdo={a} hayVigente={Boolean(vigente)} alCambiar={refrescarTodo} />)}
          </ul>
        </section>
      )}

      {corrigiendo && vigente && <CorregirAcuerdo acuerdoId={vigente.id} alCerrar={() => setCorrigiendo(false)} />}
      {dandoBaja && vigente && <BajaAcuerdo acuerdoId={vigente.id} cobranzaId={cobranzaId} alCerrar={() => setDandoBaja(false)} />}
      {marcando && detalle && (
        <div className="modal-fondo" {...cierreDeFondo(() => setMarcando(null))}>
          <div className="modal modal-ancho" role="dialog" aria-modal="true" aria-label="Marcar cuota como pagada"
            onClick={(e) => e.stopPropagation()}><BotonCerrar alCerrar={() => setMarcando(null)} />
            <p className="suave">
              {nombreCuota(marcando.numero_cuota, detalle.numero_cuotas, 'Cuota ')} · vencía el{' '}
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

/** Las cuotas de un acuerdo: pagadas, atrasadas y por vencer. Sin acciones, solo se miran (acuerdos pasados). */
function TablaCuotas({ acuerdo, alMarcar, alPagar }: {
  acuerdo: AcuerdoDetalle; alMarcar?: (c: Cuota) => void; alPagar?: (id: string) => void
}) {
  const hoy = fechaLocal()
  const activo = acuerdo.estado === 'vigente'
  return (
    <div className="tabla-desplazable">
      <table className="tabla tabla-cuotas">
        <thead><tr><th>Cuota</th><th>Vence</th><th className="der">Monto</th><th className="der">Pagado</th><th>Estado</th>{activo && <th></th>}</tr></thead>
        <tbody>
          {acuerdo.cuotas.map((c) => {
            const atrasada = activo && c.estado !== 'pagada' && c.fecha_vencimiento < hoy
            return (
              <tr key={c.id}>
                <td className="mono">{nombreCuota(c.numero_cuota, acuerdo.numero_cuotas)}</td>
                <td>{fechaLegible(c.fecha_vencimiento)}</td>
                <td className="der"><Plata valor={c.monto} /></td>
                <td className="der"><Plata valor={c.monto_pagado} /></td>
                <td><span className={`etiqueta ${atrasada ? 'etiqueta-castigo' : CLASE_CUOTA[c.estado]}`}>
                  {atrasada ? (c.estado === 'pagada_parcial' ? 'Atrasada, pago parcial' : 'Atrasada') : NOMBRE_CUOTA[c.estado]}</span></td>
                {activo && (
                  <td className="der acciones-cuota">
                    {atrasada && alMarcar && (
                      <button className="btn btn-chico btn-secundario" onClick={() => alMarcar(c)}
                        title="Registra el pago de esta cuota con su fecha de vencimiento (puedes cambiarla)">Ya pagada</button>
                    )}
                    {c.estado !== 'pagada' && alPagar && (
                      <button className="btn btn-chico btn-secundario" onClick={() => alPagar(c.id)}>Pagar</button>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** Un acuerdo que ya no corre: por qué terminó y, al abrirlo, sus cuotas. */
function AcuerdoPasado({ acuerdo: a, hayVigente, alCambiar }: { acuerdo: Acuerdo; hayVigente: boolean; alCambiar: () => void }) {
  const [abierto, setAbierto] = useState(false)
  const { data } = useQuery({
    queryKey: ['acuerdo', a.id],
    enabled: abierto,
    queryFn: async () => (await api.get<AcuerdoDetalle>(`/acuerdos/${a.id}`)).data,
  })
  const error = useMutation({ mutationFn: () => api.post(`/acuerdos/${a.id}/fue-error`), onSuccess: alCambiar })
  return (
    <li>
      <div className="acuerdo-pasado">
        <button type="button" className="enlace-boton" aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
          <span className="flecha-abrir" aria-hidden="true">{abierto ? '▾' : '▸'}</span> {fechaLegible(a.fecha_acuerdo)}
        </button>
        <EstadoAcuerdoEtiqueta estado={a.estado} />
        <span><Plata valor={a.monto_total_acordado} /> en {a.numero_cuotas} cuota(s) desde el {fechaLegible(a.fecha_primera_cuota)}</span>
        {a.estado === 'renegociado' && (
          <button type="button" className="btn btn-chico btn-secundario" disabled={error.isPending} onClick={() => error.mutate()}
            title={hayVigente ? 'Sale de los renegociados: lo reemplaza el vigente' : 'Vuelve a estar vigente para que lo corrijas'}>
            {hayVigente ? 'Fue un error de tipeo' : 'Reactivar para corregir'}
          </button>
        )}
      </div>
      {a.motivo_termino && <p className="razon-termino"><span className="suave">{a.estado === 'incumplido' ? 'Razón de la baja:' : 'Motivo:'}</span> {a.motivo_termino}</p>}
      {error.error && <div className="alerta-error">{mensajeDeError(error.error)}</div>}
      {abierto && (data ? <TablaCuotas acuerdo={data} /> : <p className="suave">Cargando…</p>)}
    </li>
  )
}

// ------------------------------------------------------------
// Formulario para registrar un pago (de una cuota o directo)
// ------------------------------------------------------------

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
  // El pago salda el capital pero el deudor aún debe los gastos de cobranza.
  const [quedanGgcc, setQuedanGgcc] = useState(false)
  // UF para los honorarios 3-6-9: la del día del pago. Si esa no se pudo traer, la de
  // hoy (y se avisa). Mientras llega, el desglose espera en vez de irse todo a capital.
  const qc = useQueryClient()
  const pasada = fecha < fechaLocal()
  const { data: ufFecha, isError: sinUFFecha } = useUF(pasada ? fecha : undefined)
  const { data: ufHoy, isError: sinUFHoy } = useUF()
  const ufDeHoy = pasada && sinUFFecha && Boolean(ufHoy)
  const uf = ufFecha ?? (ufDeHoy ? ufHoy : undefined)
  const sinUF = sinUFFecha && (!pasada || sinUFHoy)
  const esperandoUF = !uf && !sinUF
  const cualUF = (deHoy: boolean) => (deHoy || !pasada ? 'UF de hoy' : `UF del ${fechaLegible(fecha)}`)
  const textoUF = uf ? `${cualUF(ufDeHoy)}: ${formatoUF(uf.valor)}` : ''

  // Automático: lo recibido se separa en capital + honorarios (salvo que la
  // cuota ya traiga su desglose y el total sea el de la cuota).
  useEffect(() => {
    if (editando) return
    const monto = Number(total)
    if (!(monto > 0)) return
    if (desgloseGuardado && monto === Math.round(saldoCuota)) return
    const conHonorarios = conCalculadora && (judicial || Boolean(uf))
    const tope = saldo == null ? null : Math.round(Number(saldo))
    if (tope === 0) {
      // El capital ya está pagado: lo que llega son los gastos de cobranza (GGCC).
      setCapital('0'); setHonorarios(String(monto)); setInteres('0'); setGastos('0'); setComision('0')
      setOrigen('El capital ya está pagado: todo va a honorarios (gastos de cobranza). Ajusta en "Editar desglose" si corresponde.')
      return
    }
    if (conCalculadora && !judicial && esperandoUF) {
      setOrigen(`Trayendo la UF del ${fechaLegible(fecha)} para separar los honorarios…`)
      return
    }
    const t = setTimeout(async () => {
      let cap = monto
      let hon = 0
      let pctUsado = pct !== '' ? Number(pct) : null
      let nota = conCalculadora && !judicial && sinUF
        ? `No se pudo traer la UF${pasada ? ` del ${fechaLegible(fecha)}` : ''}: todo el monto va a capital, sin honorarios. Agrégalos en "Editar desglose" si corresponde.`
        : 'Todo el monto va a capital. Usa "Editar desglose" si incluye honorarios, interés o comisión.'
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
            : `Separado con la tabla 3-6-9 (${textoUF}${ufDeHoy ? ', porque la del día del pago no se pudo traer' : ''}).`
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
  }, [total, editando, conCalculadora, judicial, modalidad, uf, desgloseGuardado, saldoCuota, pct, cobranzaId, saldo,
    esperandoUF, sinUF, fecha, pasada, textoUF, ufDeHoy])

  // A mano, extrajudicial: al cambiar el capital, honorarios 3-6-9 de ese capital.
  useEffect(() => {
    if (!editando || judicial || honorariosAMano || !conCalculadora || !uf) return
    const cap = Number(capital)
    if (!(cap > 0)) return
    const t = setTimeout(() => {
      api.post<ResultadoHonorarios>('/calculadora/honorarios', { capital: cap, uf: uf.valor, modalidad })
        .then(({ data }) => {
          setHonorarios(entero(data.total_honorarios))
          if (esTotal) setOrigen(`Pagó el total: saldo capital completo y honorarios 3-6-9 de ese capital (${textoUF}). Ajusta si corresponde.`)
        })
        .catch(() => undefined)
    }, 350)
    return () => clearTimeout(t)
  }, [capital, editando, judicial, honorariosAMano, conCalculadora, uf, modalidad, esTotal, textoUF])

  const suma = (Number(capital) || 0) + (Number(honorarios) || 0) + (Number(interes) || 0) + (Number(gastos) || 0)
    + (Number(comision) || 0)
  // A mano, lo recibido es la suma del desglose.
  const monto = editando ? suma : Number(total) || 0
  const cuadra = Math.round(suma) === Math.round(monto)
  const saldoCapital = saldo == null ? null : Number(saldo)
  const excede = saldoCapital != null && Math.round(Number(capital) || 0) > Math.round(saldoCapital)
  const restante = saldoCapital != null ? Math.max(0, saldoCapital - (Number(capital) || 0)) : null
  const saldaCapital = saldoCapital != null && saldoCapital > 0 && restante === 0
  const pctEquivalente = Number(capital) > 0 ? (Number(honorarios) || 0) / Number(capital) * 100 : 0
  // Extrajudicial sin honorarios escritos a mano: hace falta la UF para calcularlos.
  const honorariosPorUF = conCalculadora && !judicial && !honorariosAMano && Number(capital) > 0
  const faltaUF = honorariosPorUF && esperandoUF
  const avisoHonorarios = honorariosPorUF && sinUF && !(Number(honorarios) > 0)
    ? `Sin honorarios: no se pudo traer la UF${pasada ? ` del ${fechaLegible(fecha)}` : ''} para calcularlos. `
      + 'Agrégalos en el desglose si corresponde.'
    : honorariosPorUF && ufDeHoy && Number(honorarios) > 0
    ? `Honorarios calculados con la UF de hoy: la del ${fechaLegible(fecha)} no se pudo traer.`
    : ''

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
  // ajustarlo y se abre la confirmación con los montos. Si la UF de la fecha
  // aún no llega se espera: no se arma sin honorarios por apuro.
  async function pagarTotal() {
    const cap = Math.round(Number(saldo) || 0)
    if (!(cap > 0)) return
    setError('')
    setCalculandoTotal(true)
    let hon = 0
    let nota = 'Pagó el total: el saldo capital completo. Si incluye honorarios, interés o comisión, agrégalos aquí.'
    try {
      let valorUF = uf?.valor
      let deHoy = ufDeHoy
      if (conCalculadora && !judicial && !valorUF) {
        try {
          valorUF = (await qc.fetchQuery(consultaUF(pasada ? fecha : undefined))).valor
        } catch {
          if (pasada) {
            try { valorUF = (await qc.fetchQuery(consultaUF())).valor; deHoy = true } catch { /* sin UF */ }
          }
        }
      }
      if (conCalculadora && (judicial || valorUF)) {
        const { data } = await api.post<ResultadoHonorarios>('/calculadora/honorarios', {
          capital: cap, modalidad, uf: judicial ? null : valorUF, cobranza_id: cobranzaId,
          pct_judicial: judicial && pct !== '' ? pct : null,
        })
        hon = Math.round(Number(data.total_honorarios))
        if (judicial && data.pct_judicial != null) setPct(String(Number(data.pct_judicial)))
        nota = judicial
          ? 'Pagó el total: saldo capital completo y honorarios judiciales de ese capital. Ajusta si corresponde.'
          : `Pagó el total: saldo capital completo y honorarios 3-6-9 de ese capital (${cualUF(deHoy)}: `
            + `${formatoUF(valorUF!)}). Ajusta si corresponde.`
      } else if (conCalculadora) {
        nota = `Pagó el total: no se pudo traer la UF${pasada ? ` del ${fechaLegible(fecha)}` : ''}, así que no hay `
          + 'honorarios calculados. Agrégalos aquí si corresponde.'
      }
    } catch {
      nota = 'Pagó el total: no se pudieron calcular los honorarios; agrégalos aquí si corresponde.'
    }
    setEditando(true)
    // Los honorarios siguen al capital y a la UF de la fecha (si se cambia) hasta que se escriban.
    setHonorariosAMano(false)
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
        quedan_ggcc: saldaCapital && quedanGgcc,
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
    if (faltaUF) { setError('Espera un momento: se está trayendo la UF para calcular los honorarios.'); return }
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
  const textoGestion = [
    (cuota ? `Pago de ${cuota.numero_cuota === 0 ? 'pie' : `cuota ${cuota.numero_cuota}`}` : 'Se realizó un abono')
      + ` por un total de ${clp(monto)}.`
      + (conceptos.length ? ` Desglose: ${conceptos.join(' · ')}.` : '')
      + (restante != null ? ` Saldo capital restante: ${clp(restante)}.` : ''),
    comentario.trim(),
    saldaCapital && quedanGgcc
      ? 'Además: PENDIENTE GGCC. El capital está pagado; la cobranza sigue abierta hasta que se paguen los gastos de cobranza.'
      : restante === 0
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
              {editando ? (esTotal ? origen : 'A mano: el monto recibido es la suma de capital, honorarios, interés, comisión y gastos.')
                : origen}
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
          {avisoHonorarios && editando && !esTotal && <p className="aviso-honorarios">{avisoHonorarios}</p>}
          {cuadra && excede && (
            <div className="alerta-error">
              El monto es mayor que la deuda: el capital de este pago (<Plata valor={capital} />)
              {' '}supera el saldo capital de <Plata valor={saldoCapital!} />.
            </div>
          )}
        </div>
      )}

      {saldaCapital && (
        <label className="check" title="La cobranza no se cierra: queda como Pendiente GGCC hasta que se paguen los gastos de cobranza">
          <input type="checkbox" checked={quedanGgcc} onChange={(e) => setQuedanGgcc(e.target.checked)} />
          Quedan pendientes los gastos de cobranza (GGCC): no cerrar la cobranza
        </label>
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
        <button className="btn btn-primario" disabled={pagar.isPending || monto <= 0 || !cuadra || excede || faltaUF}>
          {`Registrar ${cuota ? 'pago' : 'abono'} de ${monto > 0 ? clp(monto) : ''}`}
        </button>
        <button type="button" className="btn btn-secundario" onClick={alCancelar}>Cancelar</button>
      </div>

      {confirmando && (
        <ConfirmarGestion
          titulo={esTotal ? `Pagó el total: ${clp(monto)}` : `Registrar ${cuota ? 'pago' : 'abono'} de ${clp(monto)}`}
          detalle={esTotal || avisoHonorarios ? (
            <>
              {esTotal && (
                <p className="suave">
                  Capital <strong>{clp(Number(capital) || 0)}</strong>
                  {Number(honorarios) > 0 && <> + honorarios <strong>{clp(Number(honorarios))}</strong></>}
                  {monto - (Number(capital) || 0) - (Number(honorarios) || 0) > 0 && (
                    <> + otros <strong>{clp(monto - (Number(capital) || 0) - (Number(honorarios) || 0))}</strong></>
                  )}
                  {' '}= total <strong>{clp(monto)}</strong> · fecha {fechaLegible(fecha)}. Si algo no calza, vuelve y ajusta el desglose.
                </p>
              )}
              {avisoHonorarios && <p className="aviso-honorarios">{avisoHonorarios}</p>}
            </>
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
