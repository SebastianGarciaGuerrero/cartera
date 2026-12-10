import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError } from '../api/client'
import { refrescarCaso } from '../api/refrescar'
import type { Acuerdo, AcuerdoDetalle, CobranzaDetalle, Gestion, PlanAcuerdo, SituacionCobranza, TipoGestion } from '../api/tipos'
import { FormPago } from './Finanzas'
import { SITUACIONES, clp, nombreSituacion, enDias, fechaLegible, fechaLocal, nombreCuota, sumarMeses } from './utiles'
import { useAuth } from '../auth'
import AcuerdoCalculado from './AcuerdoCalculado'
import type { CuerpoAcuerdo } from './AcuerdoCalculado'
import ConfirmarGestion from './ConfirmarGestion'
import BorradorAcuerdo from './BorradorAcuerdo'
import type { DatosBorrador } from './BorradorAcuerdo'
import { PagoModal } from './DetallePago'

/**
 * Gestiones predefinidas: un menú bajo "¿Qué pasó?". Al elegir una se escribe
 * su texto y quedan listos el tipo y el próximo contacto (en días hábiles).
 * Pendiente (ROADMAP): que cada usuario edite las suyas.
 */
interface Rapida { texto: string; codigo: string; descripcion: string; dias: number }
const RAPIDAS: [string, Rapida[]][] = [
  ['Contacto', [
    { texto: 'No contesta', codigo: 'no_contesta', descripcion: 'Se llama, no contesta.', dias: 1 },
    { texto: 'Volver a llamar', codigo: 'llamada', descripcion: 'Se acuerda volver a llamar.', dias: 1 },
    { texto: 'Buzón de voz / apagado', codigo: 'llamada', descripcion: 'Teléfono apagado o buzón de voz.', dias: 1 },
    { texto: 'Número equivocado', codigo: 'llamada', descripcion: 'Número equivocado: no corresponde al deudor.', dias: 1 },
    { texto: 'Sin contacto', codigo: 'llamada', descripcion: 'Sin contacto: no se logra hablar con el deudor.', dias: 2 },
    { texto: 'Contesta un tercero, deja recado', codigo: 'llamada', descripcion: 'Contesta un tercero; se deja recado para que se comunique.', dias: 2 },
    { texto: 'Corta / no quiere hablar', codigo: 'llamada', descripcion: 'Contesta y corta; no quiere hablar.', dias: 3 },
    { texto: 'Pide detalle de la deuda', codigo: 'llamada', descripcion: 'Solicita el detalle de la deuda; se le envía.', dias: 2 },
    { texto: 'WhatsApp enviado', codigo: 'whatsapp', descripcion: 'Se envía mensaje de cobranza por WhatsApp.', dias: 2 },
    { texto: 'Correo enviado', codigo: 'email', descripcion: 'Se envía correo de cobranza.', dias: 3 },
    { texto: 'SMS enviado', codigo: 'sms', descripcion: 'Se envía SMS de cobranza.', dias: 2 },
    { texto: 'Carta enviada', codigo: 'carta', descripcion: 'Se envía carta de cobranza.', dias: 7 },
  ]],
  ['Lo que dice el deudor', [
    { texto: 'Se compromete a abonar próximamente', codigo: 'llamada', descripcion: 'Deudor se compromete a abonar próximamente.', dias: 3 },
    { texto: 'Intenta convenio de pago', codigo: 'llamada', descripcion: 'Deudor intenta un convenio de pago; se le explican las opciones.', dias: 3 },
    { texto: 'Indica que ya pagó', codigo: 'nota', descripcion: 'Indica que ya pagó: se le solicita el comprobante.', dias: 2 },
    { texto: 'Documenta deuda', codigo: 'nota', descripcion: 'Deudor documenta la deuda.', dias: 5 },
    { texto: 'Múltiples acreedores', codigo: 'nota', descripcion: 'Deudor tiene múltiples acreedores.', dias: 7 },
    { texto: 'Sin intención de pago', codigo: 'negativa_pago', descripcion: 'Sin intención de pago.', dias: 7 },
    { texto: 'Se niega a pagar', codigo: 'negativa_pago', descripcion: 'Se niega a pagar la deuda.', dias: 7 },
  ]],
  ['Terreno', [
    { texto: 'Se visita en terreno', codigo: 'visita', descripcion: 'Se visita en terreno.', dias: 7 },
    { texto: 'Vecinos informan que vive allí', codigo: 'visita', descripcion: 'Se visita en terreno: vecinos informan que el deudor vive allí.', dias: 7 },
    { texto: 'Desconocido en domicilio', codigo: 'visita', descripcion: 'Se visita en terreno: desconocido en el domicilio.', dias: 7 },
  ]],
  ['Con el cliente', [
    { texto: 'Se solicitan instrucciones al cliente', codigo: 'nota', descripcion: 'Se solicitan instrucciones al cliente.', dias: 5 },
    { texto: 'Se solicita informe de bienes', codigo: 'nota', descripcion: 'Se solicita informe de bienes del deudor.', dias: 10 },
    { texto: 'Recomendamos demandar', codigo: 'nota', descripcion: 'Se recomienda al cliente demandar.', dias: 5 },
    { texto: 'Se envía a abogado corresponsal', codigo: 'nota', descripcion: 'Se envía la cobranza a abogado corresponsal.', dias: 10 },
  ]],
]
const TODAS_RAPIDAS = RAPIDAS.flatMap(([, lista]) => lista)

/** Dentro de n días; si cae sábado o domingo, el lunes. */
function enDiasHabiles(n: number): string {
  const d = new Date()
  d.setDate(d.getDate() + n)
  if (d.getDay() === 6) d.setDate(d.getDate() + 2)
  if (d.getDay() === 0) d.setDate(d.getDate() + 1)
  return fechaLocal(d)
}

/** Segundos en que se puede corregir la gestión recién guardada (como "deshacer" en Gmail). */
const SEGUNDOS_EDICION = 10

// Registrar gestión en un paso: qué pasó y cuál fue el resultado.
//   - Gestión: tipo + comentario (+ próximo contacto, opcional).
//   - Promesa: fecha y monto prometidos → sale en la agenda ese día.
//   - Acuerdo: montos y cuotas (se reparten solas y se pueden escribir a mano)
//     → queda el acuerdo y UNA gestión con sus términos; las cuotas avisan a
//     quien lo registró.
//   - Pago: la próxima cuota viene elegida; el pago deja su gestión. "Pagó el
//     total" deja listo el saldo capital + honorarios y solo se confirman los montos.
//   - Acuerdo antiguo: con su fecha (pasada); queda con las cuotas impagas y
//     se marcan las ya pagadas en "Acuerdos".
// Todo lo demás es opcional: quien prefiera anotar a mano, usa los
// recordatorios de la agenda.

export type ResultadoGestion = 'gestion' | 'promesa' | 'acuerdo' | 'pago' | 'situacion'

const RESULTADOS: { valor: ResultadoGestion; nombre: string; ayuda: string }[] = [
  { valor: 'gestion', nombre: 'Gestión', ayuda: 'Llamada, mensaje, visita…' },
  { valor: 'promesa', nombre: 'Promesa', ayuda: 'Promesa de pago: pagará en una fecha' },
  { valor: 'acuerdo', nombre: 'Acuerdo', ayuda: 'Acuerdo de pago en cuotas' },
  { valor: 'pago', nombre: 'Pago', ayuda: 'Pago o abono: ya pagó' },
  { valor: 'situacion', nombre: 'Situación', ayuda: 'Reclamo, suspendida, quiebra, inubicable, pendiente GGCC… o eliminada de cartera' },
]
const ABIERTAS = ['activa', 'acuerdo_pago', 'judicial']

// Los que deja el sistema solo (al registrar el acuerdo, el pago, la demanda, una
// anulación, una baja o un cambio): no se eligen a mano.
export const TIPOS_AUTOMATICOS = new Set(['automatica', 'ingreso', 'acuerdo', 'abono', 'pagado', 'promesa_pago', 'demanda',
  'gasto', 'tramite', 'embargo', 'etapa', 'cambio_datos', 'pago_anulado', 'eliminada_cartera', 'acuerdo_baja',
  ...Object.keys(SITUACIONES).map((s) => `situacion_${s}`), 'situacion_fin'])

// Se ven primero los 5 tipos que más usa cada persona (últimos 90 días);
// el resto, con "Más…". Sin historial, este orden.
const PRIORIDAD = ['llamada', 'no_contesta', 'whatsapp', 'email', 'sms', 'visita', 'carta', 'negativa_pago', 'nota']
const TIPOS_VISIBLES = 4

function ordenarTipos(tipos: TipoGestion[]): TipoGestion[] {
  const lugar = (t: TipoGestion) => {
    const i = PRIORIDAD.indexOf(t.codigo ?? '')
    return i < 0 ? PRIORIDAD.length : i
  }
  return [...tipos].sort((a, b) => (b.usos ?? 0) - (a.usos ?? 0) || lugar(a) - lugar(b)
    || a.nombre.localeCompare(b.nombre, 'es'))
}

interface CuotaEditable { fecha: string; monto: string }

/** Reparte lo que queda después del pie en N cuotas mensuales; el resto de pesos va en la última. */
function repartir(total: number, pie: number, n: number, primera: string): CuotaEditable[] {
  const resto = Math.round(total - pie)
  if (!(n >= 1 && n <= 120) || !primera || !(resto > 0)) return []
  const base = Math.floor(resto / n)
  return Array.from({ length: n }, (_, i) => ({
    fecha: sumarMeses(primera, i),
    monto: String(i === n - 1 ? resto - base * (n - 1) : base),
  }))
}

function proximoViernes(): string {
  const d = new Date()
  const faltan = ((5 - d.getDay() + 7) % 7) || 7
  d.setDate(d.getDate() + faltan)
  return fechaLocal(d)
}

function finDeMes(): string {
  const d = new Date()
  return fechaLocal(new Date(d.getFullYear(), d.getMonth() + 1, 0))
}

const ATAJOS_FECHA: [string, () => string][] = [
  ['Mañana', () => enDias(1)], ['En 3 días', () => enDias(3)],
  ['Viernes', proximoViernes], ['En una semana', () => enDias(7)], ['Fin de mes', finDeMes],
]

export default function RegistrarGestion({ cobranza, resultado, setResultado, cuota, setCuota, alAcuerdoAntiguo,
  renegocia = null, alDejarRenegociacion }: {
  cobranza: CobranzaDetalle
  resultado: ResultadoGestion
  setResultado: (r: ResultadoGestion) => void
  /** Cuota elegida para el pago ('' = la próxima; 'libre' = abono sin cuota; 'total' = pagó todo). La ficha la elige al pulsar "Pagar" en una cuota. */
  cuota: string
  setCuota: (id: string) => void
  /** Tras registrar un acuerdo antiguo: llevar a "Acuerdos" para marcar las cuotas ya pagadas. */
  alAcuerdoAntiguo?: () => void
  /** Se está renegociando este acuerdo: queda sin efecto al registrar el nuevo. */
  renegocia?: AcuerdoDetalle | null
  /** Terminó (listo) o se canceló la renegociación. */
  alDejarRenegociacion?: (listo: boolean) => void
}) {
  const qc = useQueryClient()
  const { tiene, puede, usuario, etiqueta } = useAuth()
  const conCalculadora = tiene('calculadora_369')
  const [modoAcuerdo, setModoAcuerdo] = useState<'calculado' | 'manual'>(conCalculadora ? 'calculado' : 'manual')
  const [cuerpoCalculado, setCuerpoCalculado] = useState<CuerpoAcuerdo | null>(null)
  const [planCalculado, setPlanCalculado] = useState<PlanAcuerdo | null>(null)
  const [confirmando, setConfirmando] = useState(false)
  const [tipoId, setTipoId] = useState<number | null>(null)
  const [descripcion, setDescripcion] = useState('')
  const [proximo, setProximo] = useState('')
  const [promesaFecha, setPromesaFecha] = useState('')
  const [promesaMonto, setPromesaMonto] = useState('')
  // Situación (reclamo, solo gastos…): es la resolución del informe general. 'ninguna' la quita.
  const [situacion, setSituacion] = useState<SituacionCobranza | 'ninguna' | ''>('')
  const [error, setError] = useState('')
  const [listo, setListo] = useState('')
  // La recién guardada se puede corregir unos segundos (vuelve al formulario y se guarda encima).
  const [ultima, setUltima] = useState<{ id: string; tipo_id: number | null; descripcion: string; proximo: string } | null>(null)
  const [segundos, setSegundos] = useState(0)
  const [editandoId, setEditandoId] = useState<string | null>(null)
  const [sacando, setSacando] = useState(false)
  const [motivoSacar, setMotivoSacar] = useState('')
  const [faltaMotivo, setFaltaMotivo] = useState(false)
  const texto = useRef<HTMLTextAreaElement>(null)

  // Acuerdo (con fecha pasada = acuerdo antiguo: sus cuotas quedan impagas)
  const [fechaAcuerdo, setFechaAcuerdo] = useState(fechaLocal())
  const antiguo = fechaAcuerdo < fechaLocal()
  const [total, setTotal] = useState(String(Math.round(Number(cobranza.monto_actual))))
  const [pie, setPie] = useState('0')
  const [fechaPie, setFechaPie] = useState(fechaLocal())
  const [nCuotas, setNCuotas] = useState('6')
  const [primera, setPrimera] = useState(() => sumarMeses(fechaLocal(), 1))
  const [cuotasEditadas, setCuotasEditadas] = useState<CuotaEditable[] | null>(null)
  const cuotasAuto = useMemo(() => repartir(Number(total), Number(pie) || 0, Number(nCuotas), primera),
    [total, pie, nCuotas, primera])
  const cuotas = cuotasEditadas ?? cuotasAuto
  const sumaCuotas = cuotas.reduce((s, c) => s + (Number(c.monto) || 0), 0)
  const enCuotas = Math.round(Number(total) - (Number(pie) || 0))
  const cuadra = cuotas.length > 0 && Math.round(sumaCuotas) === enCuotas
    && cuotas.every((c) => c.fecha && Number(c.monto) > 0)

  const [todosLosTipos, setTodosLosTipos] = useState(false)
  const [motivoRenegocia, setMotivoRenegocia] = useState('')
  const [borrador, setBorrador] = useState<DatosBorrador | null>(null)
  const [pagoRendir, setPagoRendir] = useState<string | null>(null)   // recién registrado: ofrece la rendición
  const [rindiendo, setRindiendo] = useState<string | null>(null)
  // Al renegociar se parte de los términos que ya tenía: se corrige solo lo que cambia.
  useEffect(() => {
    setMotivoRenegocia('')
    if (!renegocia) return
    const tienePie = Number(renegocia.pie) > 0
    setTotal(String(Math.round(Number(renegocia.monto_total_acordado))))
    setPie(String(Math.round(Number(renegocia.pie))))
    // Se conservan las fechas que tenía, salvo que ya hayan pasado.
    const hoy = fechaLocal()
    const fechaDelPie = renegocia.cuotas.find((c) => c.numero_cuota === 0)?.fecha_vencimiento
    if (tienePie) setFechaPie(fechaDelPie && fechaDelPie >= hoy ? fechaDelPie : hoy)
    setNCuotas(String(renegocia.numero_cuotas))
    setPrimera(renegocia.fecha_primera_cuota >= hoy ? renegocia.fecha_primera_cuota : sumarMeses(hoy, 1))
    setCuotasEditadas(null)
  }, [renegocia])
  const datosRenegocia = renegocia ? { renegocia_id: renegocia.id, motivo_renegociacion: motivoRenegocia.trim() } : {}
  const faltaMotivoRenegocia = Boolean(renegocia) && motivoRenegocia.trim().length < 3

  const { data: tipos } = useQuery({
    queryKey: ['tipos-gestion'],
    queryFn: async () => (await api.get<TipoGestion[]>('/gestiones/tipos')).data,
  })
  const { data: acuerdos } = useQuery({
    queryKey: ['acuerdos', cobranza.id],
    queryFn: async () => (await api.get<Acuerdo[]>('/acuerdos/', { params: { cobranza_id: cobranza.id } })).data,
  })
  const vigente = acuerdos?.find((a) => a.estado === 'vigente')
  const { data: detalle } = useQuery({
    queryKey: ['acuerdo', vigente?.id],
    enabled: vigente !== undefined,
    queryFn: async () => (await api.get<AcuerdoDetalle>(`/acuerdos/${vigente!.id}`)).data,
  })
  const pendientes = vigente && detalle
    ? detalle.cuotas.filter((c) => c.estado !== 'pagada').sort((a, b) => a.numero_cuota - b.numero_cuota) : []
  const idCuota = (cuota && (cuota === 'libre' || cuota === 'total' || pendientes.some((c) => c.id === cuota)) ? cuota : '')
    || pendientes[0]?.id || 'libre'
  const cuotaPago = pendientes.find((c) => c.id === idCuota) ?? null

  function cambiarFechaAcuerdo(f: string) {
    // Las fechas por defecto siguen al acuerdo (un mes después la primera cuota; el pie, ese día).
    setFechaAcuerdo(f)
    if (!f) return
    setPrimera(sumarMeses(f, 1))
    setFechaPie(f)
    setCuotasEditadas(null)
  }

  const opcionesTipo = ordenarTipos((tipos ?? []).filter((t) => t.activo && !TIPOS_AUTOMATICOS.has(t.codigo ?? '')
    && (resultado === 'gestion' || (t.categoria === 'contacto' && t.codigo !== 'no_contesta'))))
  const tiposVisibles = todosLosTipos ? opcionesTipo
    : opcionesTipo.filter((t, i) => i < TIPOS_VISIBLES || t.id === tipoId)
  const tiposOcultos = opcionesTipo.length - tiposVisibles.length

  function terminar(texto: string) {
    setDescripcion(''); setProximo(''); setPromesaFecha(''); setPromesaMonto(''); setSituacion('')
    setTipoId(null); setCuotasEditadas(null); setCuota(''); setTodosLosTipos(false); setError('')
    setFechaAcuerdo(fechaLocal())
    setListo(texto)
    setPagoRendir(null)
    setResultado('gestion')
    refrescarCaso(qc, cobranza.id)
  }

  useEffect(() => {
    if (!listo) return
    const t = window.setTimeout(() => setListo(''), SEGUNDOS_EDICION * 1000)
    return () => window.clearTimeout(t)
  }, [listo])
  useEffect(() => {
    if (!ultima) return
    setSegundos(SEGUNDOS_EDICION)
    const t = window.setInterval(() => setSegundos((s) => {
      if (s <= 1) { setUltima(null); return 0 }
      return s - 1
    }), 1000)
    return () => window.clearInterval(t)
  }, [ultima])

  function editarUltima() {
    if (!ultima) return
    setResultado('gestion')
    setTipoId(ultima.tipo_id); setDescripcion(ultima.descripcion); setProximo(ultima.proximo)
    setEditandoId(ultima.id); setUltima(null); setListo('')
    window.setTimeout(() => texto.current?.focus(), 0)
  }

  const idTipo = (codigo: string) => tipos?.find((x) => x.codigo === codigo && x.activo)?.id ?? null
  // Gestión predefinida (menú bajo el texto): escribe el texto y deja listos el tipo y el próximo contacto.
  function usarRapida(r: Rapida) {
    setTipoId(idTipo(r.codigo)); setDescripcion(r.descripcion); setProximo(enDiasHabiles(r.dias))
    window.setTimeout(() => texto.current?.focus(), 0)
  }
  const sacar = useMutation({
    mutationFn: () => api.post('/cartera/eliminar', { cobranza_ids: [cobranza.id], motivo: motivoSacar.trim() }),
    onSuccess: () => { setSacando(false); setMotivoSacar(''); terminar('Cobranza eliminada de cartera.') },
  })
  // "Eliminada de cartera" va en Situación, pero no es una situación: saca la cobranza (pide confirmación y motivo).
  const puedeSacar = puede('cartera_gestionar')
  function abrirSacar() { setMotivoSacar(descripcion.trim()); setFaltaMotivo(false); setSacando(true) }

  const guardar = useMutation({
    mutationFn: async (): Promise<Gestion | undefined> => {
      if (editandoId && resultado === 'gestion') {
        return (await api.put<Gestion>(`/gestiones/${editandoId}`, {
          tipo_id: tipoId, descripcion: descripcion.trim(), fecha_proximo_contacto: proximo || null,
        })).data
      }
      const cuerpo: Record<string, unknown> = {
        cobranza_id: cobranza.id, resultado, tipo_id: tipoId, descripcion: descripcion.trim() || null,
      }
      if (resultado === 'gestion' || resultado === 'situacion') cuerpo.fecha_proximo_contacto = proximo || null
      if (resultado === 'situacion') cuerpo.situacion = situacion
      if (resultado === 'promesa') cuerpo.promesa = { fecha: promesaFecha, monto: Number(promesaMonto) || null }
      if (resultado === 'acuerdo' && modoAcuerdo === 'calculado' && cuerpoCalculado) {
        // Mismo cálculo de la calculadora 3-6-9; deja el acuerdo y su gestión.
        const canal = tipos?.find((t) => t.id === tipoId)?.nombre
        const observaciones = [canal ? `Vía: ${canal}.` : '', descripcion.trim()].filter(Boolean).join(' ')
        await api.post('/calculadora/acuerdo/crear', {
          ...cuerpoCalculado, cobranza_id: cobranza.id, observaciones: observaciones || null, fecha_acuerdo: fechaAcuerdo,
          ...datosRenegocia,
        })
        return
      }
      if (resultado === 'acuerdo') {
        cuerpo.acuerdo = {
          ...datosRenegocia,
          fecha_acuerdo: fechaAcuerdo,
          monto_total_acordado: Number(total), pie: Number(pie) || 0, numero_cuotas: cuotas.length,
          fecha_pie: Number(pie) > 0 ? fechaPie : null,
          fecha_primera_cuota: cuotas[0].fecha,
          cuotas: cuotas.map((c) => ({ fecha_vencimiento: c.fecha, monto: Number(c.monto) })),
        }
      }
      return (await api.post<Gestion>('/gestiones/completa', cuerpo)).data
    },
    onSuccess: (creada) => {
      setConfirmando(false)
      if (editandoId) {
        setEditandoId(null)
        terminar('Gestión corregida.')
        return
      }
      const recien = resultado === 'gestion' && creada
        ? { id: creada.id, tipo_id: tipoId, descripcion: descripcion.trim(), proximo } : null
      const eraAntiguo = resultado === 'acuerdo' && antiguo
      terminar(
        resultado === 'promesa' ? `Promesa registrada: te aparecerá en la agenda el ${fechaLegible(promesaFecha)}.`
          : eraAntiguo ? 'Acuerdo antiguo registrado con sus cuotas impagas. Marca las que ya pagó con "Ya pagada".'
            : resultado === 'acuerdo' ? 'Acuerdo registrado. El pie y cada cuota te aparecerán en la agenda y en los avisos (el día antes y el día que vence).'
              : resultado === 'situacion' ? (situacion === 'ninguna'
                ? 'Situación resuelta: la resolución del informe vuelve a calcularse sola.'
                : `Situación registrada: en el informe general sale como «${SITUACIONES[situacion as SituacionCobranza].nombre}».`
                  + (situacion === 'suspendida_cliente' ? ' En 15 días te aparece en la agenda revisar el estado de cuenta.' : ''))
              : proximo ? `Gestión registrada. Próximo contacto el ${fechaLegible(proximo)}.` : 'Gestión registrada.',
      )
      if (eraAntiguo) alAcuerdoAntiguo?.()
      if (resultado === 'acuerdo' && renegocia) alDejarRenegociacion?.(true)
      if (recien) setUltima(recien)
    },
    onError: (e) => setError(mensajeDeError(e)),
  })

  // El acuerdo se confirma antes de guardarlo, mostrando la gestión que dejará.
  function textoAcuerdo(): string {
    const canal = tipos?.find((t) => t.id === tipoId)?.nombre
    const extras = [canal ? `Vía: ${canal}.` : '', descripcion.trim()].filter(Boolean)
    const sinEfecto = renegocia ? `ACUERDO RENEGOCIADO: el del ${fechaLegible(renegocia.fecha_acuerdo)} queda sin efecto. Motivo: ${motivoRenegocia.trim()}.\n` : ''
    const notaAntiguo = antiguo
      ? ` Acuerdo del ${fechaLegible(fechaAcuerdo)}, registrado el ${fechaLegible(fechaLocal())} (las cuotas ya pagadas se marcan en Acuerdos).`
      : ''
    if (modoAcuerdo === 'calculado' && planCalculado) {
      const nombre = planCalculado.modalidad === 'judicial' ? 'AVENIMIENTO' : 'ACUERDO DE PAGO'
      return [`${sinEfecto}${nombre}: ${planCalculado.texto}${notaAntiguo}`, ...extras].join('\n')
    }
    const iguales = new Set(cuotas.map((c) => Math.round(Number(c.monto)))).size === 1
    let texto = `ACUERDO DE PAGO: ${clp(Number(total))} en ${cuotas.length} cuota(s)`
      + (iguales ? ` de ${clp(Number(cuotas[0]?.monto))}` : ' de montos distintos')
    if (Number(pie) > 0) texto += `, pie de ${clp(Number(pie))} el ${fechaLegible(fechaPie)}`
    texto += `. Primera cuota vence el ${fechaLegible(cuotas[0]?.fecha ?? null)}, última el ${fechaLegible(cuotas.at(-1)?.fecha ?? null)}.`
    return [sinEfecto + texto + notaAntiguo, ...extras].join('\n')
  }

  function editarCuota(i: number, campo: keyof CuotaEditable, valor: string) {
    setCuotasEditadas(cuotas.map((c, j) => (j === i ? { ...c, [campo]: valor } : c)))
  }

  function verBorrador() {
    const comun = { deudor: cobranza.deudor?.nombre ?? '', empresa: usuario?.organizacion.nombre ?? '' }
    if (modoAcuerdo === 'calculado') {
      if (!planCalculado || !cuerpoCalculado) return
      setBorrador({ ...comun, pie: Number(planCalculado.abono_inicial), fechaPie: cuerpoCalculado.fecha_pie,
        cuotas: planCalculado.cuotas.map((c) => ({ fecha: c.fecha, monto: Number(c.total) })) })
    } else {
      setBorrador({ ...comun, pie: Number(pie) || 0, fechaPie, cuotas: cuotas.map((c) => ({ fecha: c.fecha, monto: Number(c.monto) })) })
    }
  }

  const textoBoton = {
    gestion: 'Registrar', promesa: 'Registrar promesa', acuerdo: 'Registrar acuerdo', pago: '',
    situacion: situacion === 'ninguna' ? 'Registrar que se resolvió' : 'Registrar situación',
  }[resultado]
  const abierta = ABIERTAS.includes(cobranza.estado)
  // Pagada: solo se puede marcar Pendiente GGCC (la reabre hasta que paguen los gastos de cobranza).
  const soloGgcc = cobranza.estado === 'pagada'
  const marcada = cobranza.situacion ? SITUACIONES[cobranza.situacion] : null

  return (
    <div id="registrar-gestion">
      {/* Una sola línea: qué resultado se registra (pestañas) y las gestiones de un clic */}
      <div className="titulo-gestion">
        {editandoId ? <h2>Corregir la gestión recién registrada</h2> : (
          <div className="resultados-pestanas" role="group" aria-label="Registrar">
            {RESULTADOS.filter((r) => r.valor !== 'situacion' || abierta || soloGgcc || resultado === 'situacion').map((r) => (
              <button key={r.valor} type="button" className={resultado === r.valor ? 'elegida' : ''}
                aria-pressed={resultado === r.valor} title={r.ayuda} onClick={() => {
                  setResultado(r.valor); setError('')
                  // El acuerdo necesita más alto: se sube el formulario para verlo completo.
                  if (r.valor === 'acuerdo') window.setTimeout(() => document.getElementById('registrar-gestion')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
                }}>
                {r.nombre}
              </button>
            ))}
          </div>
        )}
      </div>
      {listo && (
        <div className="alerta-exito aviso-registrada">
          <span>{listo}</span>
          {pagoRendir && (
            <button type="button" className="btn btn-chico btn-secundario" onClick={() => setRindiendo(pagoRendir)}>Rendición</button>
          )}
          {ultima && (
            <button type="button" className="btn btn-chico btn-secundario" onClick={editarUltima}>
              Editar ({segundos})
            </button>
          )}
        </div>
      )}
      {editandoId && (
        <div className="alerta-exito aviso-registrada">
          <span>Corrige y guarda: se reemplaza la gestión (la anterior queda en su historial).</span>
          <button type="button" className="btn btn-chico btn-secundario"
            onClick={() => { setEditandoId(null); setDescripcion(''); setProximo(''); setTipoId(null) }}>Cancelar</button>
        </div>
      )}
      {sacando && (
        <ConfirmarGestion
          titulo="Eliminada de cartera"
          detalle={(
            <label className="campo-ancho">
              ¿Por qué la retira el cliente? *
              <input value={motivoSacar} onChange={(e) => setMotivoSacar(e.target.value)} maxLength={500} autoFocus
                placeholder="Ej.: el cliente indica que la cuenta se regularizó" />
            </label>
          )}
          gestion={`ELIMINADA DE CARTERA por indicación del cliente. Motivo: ${motivoSacar.trim() || '…'}`}
          confirmar="Sí, eliminar de cartera"
          pendiente={sacar.isPending}
          error={sacar.error ? mensajeDeError(sacar.error) : faltaMotivo ? 'Escribe el motivo (al menos 3 letras).' : ''}
          alConfirmar={() => { if (motivoSacar.trim().length < 3) setFaltaMotivo(true); else sacar.mutate() }}
          alCancelar={() => setSacando(false)}
        />
      )}

      {resultado === 'pago' ? (
        <>
          {/* Qué paga, en un solo selector (la próxima cuota viene elegida) */}
          {pendientes.length > 0 && (
            <label className="elegir-cuota">
              <span className="suave">Paga</span>
              <select value={idCuota} onChange={(e) => setCuota(e.target.value)} aria-label="Qué paga">
                {pendientes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {nombreCuota(c.numero_cuota, vigente?.numero_cuotas, 'Cuota ')} · vence {fechaLegible(c.fecha_vencimiento)}
                    {c.fecha_vencimiento < fechaLocal() ? ' (vencida)' : ''} · {clp(Number(c.monto) - Number(c.monto_pagado))}
                  </option>
                ))}
                <option value="libre">Abono libre (sin imputar a una cuota)</option>
                {Number(cobranza.monto_actual) > 0 && (
                  <option value="total">Pagó el total: {clp(Number(cobranza.monto_actual))} + honorarios (cumple el acuerdo)</option>
                )}
              </select>
            </label>
          )}
          <FormPago key={idCuota} cobranzaId={cobranza.id} saldo={cobranza.monto_actual} modalidad={cobranza.tipo}
            cuota={cuotaPago} total={idCuota === 'total'} acuerdoVigente={Boolean(vigente)}
            alTerminar={(p) => {
              terminar(`Pago de ${clp(p.monto)} registrado${p.cuota != null ? ` (${nombreCuota(p.cuota, null, 'cuota ')})` : ''}.`)
              setPagoRendir(p.id)
            }}
            alCancelar={() => { setCuota(''); setResultado('gestion') }} />
        </>
      ) : (
        <form className={`form-gestion ${resultado === 'acuerdo' ? 'form-acuerdo' : ''}`} onSubmit={(e: FormEvent) => {
          e.preventDefault(); setError('')
          if (resultado === 'acuerdo') setConfirmando(true)
          else guardar.mutate()
        }}>
          {resultado !== 'acuerdo' && <div>
            <div className="chips chips-tipo" aria-label={resultado === 'gestion' ? 'Tipo de gestión' : 'Canal (opcional)'}>
              {tiposVisibles.map((t) => (
                <button key={t.id} type="button" className={`chip ${tipoId === t.id ? 'elegido' : ''}`}
                  aria-pressed={tipoId === t.id} onClick={() => setTipoId(tipoId === t.id ? null : t.id)}>
                  {t.nombre}
                </button>
              ))}
              {tiposOcultos > 0 && (
                <button type="button" className="chip chip-mas" onClick={() => setTodosLosTipos(true)}>
                  Más… ({tiposOcultos})
                </button>
              )}
              {todosLosTipos && opcionesTipo.length > TIPOS_VISIBLES && (
                <button type="button" className="chip chip-mas" onClick={() => setTodosLosTipos(false)}>Menos</button>
              )}
            </div>
          </div>}

          {resultado === 'situacion' && (
            <div>
              <span className="etiqueta-campo" title="Es la resolución que verá el cliente en el informe general, hasta que registres que se resolvió (o se pague o cierre).">¿En qué situación está? *</span>
              {marcada && (
                <p className="nota situacion-actual">
                  Hoy está en <strong>{marcada.nombre}</strong>
                  {cobranza.situacion_desde && ` desde el ${fechaLegible(cobranza.situacion_desde)}`}
                  {cobranza.situacion_nota ? `: ${cobranza.situacion_nota.replace(/[.\s]+$/, '')}.` : '.'}
                </p>
              )}
              <div className="chips chips-tipo" role="radiogroup" aria-label="Situación">
                {marcada && (
                  <button type="button" role="radio" aria-checked={situacion === 'ninguna'} title="Ya no está en esa situación: vuelve a calcularse sola"
                    className={`chip ${situacion === 'ninguna' ? 'elegido' : ''}`} onClick={() => setSituacion('ninguna')}>
                    Se resolvió
                  </button>
                )}
                {(Object.entries(SITUACIONES) as [SituacionCobranza, { nombre: string; ayuda: string }][])
                  .filter(([clave]) => !soloGgcc || clave === 'solo_gastos').map(([clave, s]) => (
                  <button key={clave} type="button" role="radio" aria-checked={situacion === clave} title={s.ayuda}
                    className={`chip ${situacion === clave ? 'elegido' : ''}`} onClick={() => setSituacion(clave)}>
                    {nombreSituacion(clave, etiqueta('cliente', 'Cliente'))}
                  </button>
                ))}
                {puedeSacar && abierta && (
                  <button type="button" className="chip chip-peligro" onClick={abrirSacar}
                    title="El cliente la retiró: sale de la cartera. Pide el motivo y confirmación.">
                    Eliminada de cartera…
                  </button>
                )}
              </div>
            </div>
          )}

          {resultado === 'promesa' && (
            <div className="fila">
              <label>
                Pagará el *
                <input type="date" value={promesaFecha} min={fechaLocal()} required
                  onChange={(e) => setPromesaFecha(e.target.value)} />
              </label>
              <label>
                Monto prometido
                <input type="number" min="1" value={promesaMonto} placeholder="opcional"
                  onChange={(e) => setPromesaMonto(e.target.value)} />
              </label>
              <div className="chips chips-tipo atajos">
                {ATAJOS_FECHA.map(([nombre, fecha]) => (
                  <button key={nombre} type="button" className="chip" onClick={() => setPromesaFecha(fecha())}>{nombre}</button>
                ))}
              </div>
            </div>
          )}

          {resultado === 'acuerdo' && (vigente && !renegocia ? (
            <div className="alerta-error">
              Esta cobranza ya tiene un acuerdo vigente. En la pestaña "Acuerdos" puedes corregirlo (si hay un
              error) o renegociarlo (si cambian los términos).
            </div>
          ) : (<>
            {renegocia && (
              <div className="aviso-renegocia">
                <div>
                  <strong>Renegociando el acuerdo del {fechaLegible(renegocia.fecha_acuerdo)}</strong>
                  <span className="suave">Al registrar el nuevo, el anterior queda sin efecto en acuerdos pasados.</span>
                </div>
                <button type="button" className="btn-texto" onClick={() => { alDejarRenegociacion?.(false); setResultado('gestion') }}>Cancelar</button>
                <label>¿Por qué se renegocia? *
                  <input value={motivoRenegocia} maxLength={500} onChange={(e) => setMotivoRenegocia(e.target.value)}
                    placeholder="Ej.: pidió menos cuotas y más largas" />
                </label>
              </div>
            )}
            <div className="acuerdo-barra">
              {conCalculadora && (
                <div className="segmentos" role="group" aria-label="Cómo armar el acuerdo">
                  <button type="button" className={modoAcuerdo === 'calculado' ? 'activo' : ''} onClick={() => setModoAcuerdo('calculado')}>Calculado (3-6-9)</button>
                  <button type="button" className={modoAcuerdo === 'manual' ? 'activo' : ''} onClick={() => setModoAcuerdo('manual')}>Montos a mano</button>
                </div>
              )}
              <label>Fecha del acuerdo
                <input type="date" value={fechaAcuerdo} max={fechaLocal()} required onChange={(e) => cambiarFechaAcuerdo(e.target.value)} />
              </label>
              <label>Canal
                <select value={tipoId ?? ''} onChange={(e) => setTipoId(e.target.value ? Number(e.target.value) : null)}>
                  <option value="">Sin indicar</option>
                  {opcionesTipo.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
                </select>
              </label>
              <button type="button" className="btn btn-chico btn-secundario" onClick={verBorrador}
                disabled={modoAcuerdo === 'calculado' ? !planCalculado : !cuadra}>Borrador para el deudor</button>
            </div>
            {antiguo && <p className="nota">Acuerdo antiguo: se registra con sus cuotas impagas y después, en "Acuerdos", marcas las que ya pagó.</p>}
            {modoAcuerdo === 'calculado' ? (
              <AcuerdoCalculado key={renegocia?.id ?? 'nuevo'} cobranza={cobranza} fechaAcuerdo={fechaAcuerdo} parteDe={renegocia}
                alCambiar={(c, p) => { setCuerpoCalculado(c); setPlanCalculado(p ?? null) }} />
            ) : (
            <div className="acuerdo-dos">
              <div className="campos-form">
                <label>Monto total *<input type="number" min="1" value={total} required
                  onChange={(e) => { setTotal(e.target.value); setCuotasEditadas(null) }} /></label>
                <label>Pie<input type="number" min="0" value={pie}
                  onChange={(e) => { setPie(e.target.value); setCuotasEditadas(null) }} /></label>
                {Number(pie) > 0 && (
                  <label>Fecha del pie *<input type="date" value={fechaPie} required
                    onChange={(e) => setFechaPie(e.target.value)} /></label>
                )}
                <label>N° de cuotas *<input type="number" min="1" max="120" value={nCuotas} required
                  onChange={(e) => { setNCuotas(e.target.value); setCuotasEditadas(null) }} /></label>
                <label>Primera cuota *<input type="date" value={primera} required
                  onChange={(e) => { setPrimera(e.target.value); setCuotasEditadas(null) }} /></label>
              </div>
              {cuotas.length > 0 && (
                <div className="plan-calculado">
                  <div className="plan-cuotas cuotas-editables">
                    <table className="tabla">
                      <thead><tr><th>Cuota</th><th>Vence</th><th className="der">Monto</th></tr></thead>
                      <tbody>
                        {cuotas.map((c, i) => (
                          <tr key={i}>
                            <td className="mono">{i + 1}/{cuotas.length}</td>
                            <td><input type="date" value={c.fecha} aria-label={`Vencimiento cuota ${i + 1}`}
                              onChange={(e) => editarCuota(i, 'fecha', e.target.value)} /></td>
                            <td><input type="number" min="1" value={c.monto} className="der" aria-label={`Monto cuota ${i + 1}`}
                              onChange={(e) => editarCuota(i, 'monto', e.target.value)} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="suma-cuotas">
                    <span className={cuadra ? 'suave' : 'texto-rojo negrita'}>
                      Las cuotas suman {clp(sumaCuotas)} de {clp(enCuotas)}
                      {Number(pie) > 0 && ` (más el pie de ${clp(Number(pie))})`}
                    </span>
                    {cuotasEditadas && (
                      <button type="button" className="btn btn-chico btn-secundario" onClick={() => setCuotasEditadas(null)}>
                        Repartir en partes iguales
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
            )}
          </>))}

          <label className="campo-gestion">
            {resultado === 'situacion' && <span className="etiqueta-campo">Detalle (sale en el informe){situacion === 'otra' ? ' *' : ''}</span>}
            <textarea ref={texto} className="texto-gestion"
              aria-label={resultado === 'gestion' ? '¿Qué pasó?' : resultado === 'situacion' ? undefined : 'Comentario (opcional)'}
              rows={resultado === 'gestion' || resultado === 'situacion' ? 3 : 1} value={descripcion}
              onChange={(e) => setDescripcion(e.target.value)}
              required={resultado === 'gestion' || (resultado === 'situacion' && situacion === 'otra')}
              onKeyDown={(e) => {
                // Ctrl+Enter (o Cmd+Enter) guarda sin usar el mouse.
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit() }
              }}
              placeholder={resultado === 'gestion' ? '¿Qué pasó? Escríbelo o elige una gestión predefinida'
                : resultado === 'situacion' ? 'Ej.: reclama que la cuenta la cubre su Isapre; se consulta al cliente'
                  : 'Comentario (opcional): queda en la misma gestión'} />
          </label>
          {resultado === 'gestion' && !editandoId && (
            <select className="gestion-predefinida" value="" aria-label="Gestión predefinida"
              onChange={(e) => { const r = TODAS_RAPIDAS[Number(e.target.value)]; if (r) usarRapida(r) }}>
              <option value="">Gestión predefinida…</option>
              {RAPIDAS.map(([grupo, lista]) => (
                <optgroup key={grupo} label={grupo}>
                  {lista.map((r) => (
                    <option key={r.texto} value={TODAS_RAPIDAS.indexOf(r)}>{r.texto}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}

          {error && <div className="alerta-error">{error}</div>}
          {/* Próximo contacto y el botón en la misma fila: se registra sin hacer scroll */}
          <div className="pie-gestion">
            {(resultado === 'gestion' || resultado === 'situacion') && (
              <>
                <label className="proximo-en-linea">
                  <span className="suave" title="Próximo contacto: aparece solo en tu agenda">{resultado === 'situacion' ? 'Revisar el' : 'Próximo'}</span>
                  <input type="date" value={proximo} min={fechaLocal()} onChange={(e) => setProximo(e.target.value)}
                    aria-label="Próximo contacto (opcional)" />
                </label>
                <div className="chips chips-tipo">
                  {ATAJOS_FECHA.slice(0, 2).map(([nombre, fecha]) => (
                    <button key={nombre} type="button" className="chip" onClick={() => setProximo(fecha())}>{nombre}</button>
                  ))}
                  {proximo && <button type="button" className="chip" onClick={() => setProximo('')}>Sin fecha</button>}
                </div>
              </>
            )}
            <button className="btn btn-primario boton-registrar"
              title="También con Ctrl+Enter desde el texto. Las gestiones se pueden editar después (queda la versión anterior); nunca se borran."
              disabled={guardar.isPending || (resultado === 'situacion' && !situacion)
                || (resultado === 'acuerdo' && ((Boolean(vigente) && !renegocia) || faltaMotivoRenegocia
                || !fechaAcuerdo || (modoAcuerdo === 'calculado' ? !cuerpoCalculado : !cuadra)))}>
              {guardar.isPending ? 'Guardando…' : editandoId ? 'Guardar corrección' : textoBoton}
            </button>
          </div>
          {confirmando && (
            <ConfirmarGestion
              titulo={modoAcuerdo === 'calculado' && planCalculado?.modalidad === 'judicial' ? 'Registrar avenimiento' : 'Registrar acuerdo de pago'}
              gestion={textoAcuerdo()}
              detalle={<p className="suave">{antiguo
                ? 'Acuerdo antiguo: todas sus cuotas quedan impagas. Después te llevo a "Acuerdos" para marcar las que ya pagó.'
                : 'El pie y cada cuota quedarán en tu agenda y en los avisos.'}</p>}
              confirmar="Sí, registrar acuerdo"
              pendiente={guardar.isPending}
              error={error}
              alConfirmar={() => { setError(''); guardar.mutate() }}
              alCancelar={() => { setConfirmando(false); setError('') }}
            />
          )}
        </form>
      )}
      {borrador && <BorradorAcuerdo datos={borrador} alCerrar={() => setBorrador(null)} />}
      {rindiendo && <PagoModal pagoId={rindiendo} accionInicial="rendicion" alCerrar={() => setRindiendo(null)} />}
    </div>
  )
}
