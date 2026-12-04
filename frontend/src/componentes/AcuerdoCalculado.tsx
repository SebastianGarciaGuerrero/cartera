import { useEffect, useMemo, useRef, useState } from 'react'
import { api, mensajeDeError } from '../api/client'
import type { AcuerdoDetalle, CobranzaDetalle, PlanAcuerdo } from '../api/tipos'
import { Plata, fechaLegible, fechaLocal, sumarMeses } from './utiles'
import { formatoUF, useUF } from './UF'

// Acuerdo de pago calculado como en la calculadora 3-6-9, dentro de
// "Registrar gestión": saldo capital, UF del día (se trae sola), cuotas,
// interés y pie. El plan se recalcula mientras se escribe y se crea con
// el mismo cálculo del servidor (cada cuota con su desglose).

export interface CuerpoAcuerdo {
  capital: string
  numero_cuotas: number
  tasa_mensual: string
  uf: string | null
  modalidad: 'extrajudicial' | 'judicial'
  abono_inicial: string
  gastos_judiciales: string
  con_comision: boolean
  redondeo: 'arriba' | 'abajo' | null
  fecha_primera_cuota: string
  dia_siguientes: number | null
  fecha_pie: string | null
}

export default function AcuerdoCalculado({ cobranza, fechaAcuerdo, parteDe, alCambiar }: {
  cobranza: CobranzaDetalle
  /** Día del acuerdo (uno antiguo se calcula con la UF de ese día). Por defecto, hoy. */
  fechaAcuerdo?: string
  /** Al renegociar: se parte de estos términos. */
  parteDe?: AcuerdoDetalle | null
  /** Avisa el cuerpo listo para crear (o null si falta algo). */
  alCambiar: (cuerpo: CuerpoAcuerdo | null, plan?: PlanAcuerdo | null) => void
}) {
  const modalidad = cobranza.tipo === 'judicial' ? 'judicial' : 'extrajudicial'
  const hoy = fechaLocal()
  const dia = fechaAcuerdo && fechaAcuerdo < hoy ? fechaAcuerdo : undefined
  const { data: ufHoy, isError: sinUF } = useUF(dia)
  // Al renegociar se conserva la fecha que tenía, salvo que ya haya pasado.
  const vigenteAun = (f?: string | null) => (f && f >= hoy ? f : undefined)
  const [uf, setUf] = useState('')
  const [capital, setCapital] = useState(String(Math.round(Number(cobranza.monto_actual))))
  const [cuotas, setCuotas] = useState(String(parteDe?.numero_cuotas ?? 6))
  const [tasa, setTasa] = useState('0')
  const [pie, setPie] = useState(Number(parteDe?.pie) > 0 ? String(Math.round(Number(parteDe!.pie))) : '')
  const [fechaPie, setFechaPie] = useState(() => vigenteAun(parteDe?.cuotas.find((c) => c.numero_cuota === 0)?.fecha_vencimiento) ?? dia ?? hoy)
  const [primera, setPrimera] = useState(() => vigenteAun(parteDe?.fecha_primera_cuota) ?? sumarMeses(dia ?? hoy, 1))
  const [diaPago, setDiaPago] = useState('')
  const [redondeo, setRedondeo] = useState<'' | 'arriba' | 'abajo'>('')
  const [gastos, setGastos] = useState('')
  const [comision, setComision] = useState(false)
  const [verTodas, setVerTodas] = useState(false)
  const [plan, setPlan] = useState<PlanAcuerdo | null>(null)
  const [error, setError] = useState('')

  // La UF del día del acuerdo (hoy, o el de un acuerdo antiguo).
  useEffect(() => { if (ufHoy) setUf(ufHoy.valor) }, [ufHoy])
  // Al cambiar la fecha del acuerdo, el pie y la primera cuota la siguen.
  const diaAnterior = useRef(dia)
  useEffect(() => {
    if (diaAnterior.current === dia) return
    diaAnterior.current = dia
    setFechaPie(dia ?? hoy)
    setPrimera(sumarMeses(dia ?? hoy, 1))
  }, [dia, hoy])

  const cuerpo = useMemo<CuerpoAcuerdo | null>(() => {
    if (!(Number(capital) > 0) || !(Number(cuotas) >= 1) || !primera) return null
    if (modalidad === 'extrajudicial' && !(Number(uf) > 0)) return null
    return {
      capital, numero_cuotas: Number(cuotas), tasa_mensual: tasa || '0',
      uf: modalidad === 'extrajudicial' ? uf : null, modalidad,
      abono_inicial: pie || '0', gastos_judiciales: modalidad === 'judicial' ? (gastos || '0') : '0',
      con_comision: comision, redondeo: redondeo || null,
      fecha_primera_cuota: primera, dia_siguientes: diaPago ? Number(diaPago) : null, fecha_pie: Number(pie) > 0 ? fechaPie || hoy : null,
    }
  }, [capital, cuotas, tasa, uf, modalidad, pie, fechaPie, gastos, comision, redondeo, primera, diaPago, hoy])

  // Cálculo en el servidor un momento después de dejar de escribir.
  const clave = JSON.stringify(cuerpo)
  useEffect(() => {
    if (!cuerpo) { setPlan(null); setError(''); alCambiar(null); return }
    const t = window.setTimeout(() => {
      api.post<PlanAcuerdo>('/calculadora/acuerdo', cuerpo)
        .then((r) => { setPlan(r.data); setError(''); alCambiar(cuerpo, r.data) })
        .catch((e) => { setPlan(null); setError(mensajeDeError(e)); alCambiar(null) })
    }, 350)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave])

  const filas = plan ? (verTodas ? plan.cuotas : plan.cuotas.slice(0, 4)) : []

  return (
    <div className="acuerdo-calculado">
      <div className="fila">
        <label>Saldo capital *
          <input type="number" min="1" value={capital} onChange={(e) => setCapital(e.target.value)} />
        </label>
        {modalidad === 'extrajudicial' ? (
          <label>UF *
            <input type="number" step="0.01" min="1" value={uf} onChange={(e) => setUf(e.target.value)} />
            <span className="nota">
              {ufHoy ? `UF del ${fechaLegible(ufHoy.fecha)}${dia ? ' (día del acuerdo)' : ''}: ${formatoUF(ufHoy.valor)}`
                : sinUF ? 'No se pudo traer la UF: ingrésala a mano.' : 'Trayendo la UF del día…'}
            </span>
          </label>
        ) : (
          <label>Gastos judiciales
            <input type="number" min="0" value={gastos} onChange={(e) => setGastos(e.target.value)} />
          </label>
        )}
        <label>N° de cuotas *
          <input type="number" min="1" max="120" value={cuotas} onChange={(e) => setCuotas(e.target.value)} />
        </label>
        <label>Interés mensual (%)
          <input type="number" min="0" max="10" step="0.01" value={tasa} onChange={(e) => setTasa(e.target.value)} />
        </label>
      </div>
      <div className="fila">
        <label>Pie
          <input type="number" min="0" value={pie} placeholder="opcional" onChange={(e) => setPie(e.target.value)} />
        </label>
        {Number(pie) > 0 && (
          <label>Fecha del pie
            <input type="date" value={fechaPie} onChange={(e) => setFechaPie(e.target.value)} />
          </label>
        )}
        {!(Number(pie) > 0) && (
        <div className="chips atajos">
          {[20, 30, 50].map((p) => (
            <button key={p} type="button" className="chip" disabled={!(Number(capital) > 0)}
              onClick={() => setPie(String(Math.round(Number(capital) * p / 100)))}>Pie {p} %</button>
          ))}
        </div>
        )}
        <label>Primera cuota *
          <input type="date" value={primera} min={dia ?? hoy} onChange={(e) => setPrimera(e.target.value)} />
        </label>
        <label>Día de pago siguientes
          <input type="number" min="1" max="31" value={diaPago} placeholder="igual" onChange={(e) => setDiaPago(e.target.value)} />
        </label>
        <div className="campo-redondeo">
          <span className="etiqueta-campo">Redondear al mil</span>
          <div className="flechas" role="group" aria-label="Redondear la cuota al mil">
            {([['arriba', 'M8 13V3M3.5 7.5L8 3l4.5 4.5', 'Hacia arriba'], ['abajo', 'M8 3v10M3.5 8.5L8 13l4.5-4.5', 'Hacia abajo']] as const).map(([v, d, nombre]) => (
              <button key={v} type="button" aria-pressed={redondeo === v} aria-label={nombre} title={nombre}
                onClick={() => setRedondeo(redondeo === v ? '' : v)}>
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor"
                  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
              </button>
            ))}
          </div>
        </div>
      </div>
      <label className="check">
        <input type="checkbox" checked={comision} onChange={(e) => setComision(e.target.checked)} />
        Incluir comisión de pago en línea
      </label>

      {error && <div className="alerta-error">{error}</div>}
      {plan && (
        <div className="plan-calculado">
          <div className="plan-cifras">
            <div><span className="suave">Cuota</span><strong><Plata valor={plan.valor_cuota} /></strong>
              <span className="suave">× {plan.numero_cuotas}</span></div>
            {Number(plan.abono_inicial) > 0 && <div><span className="suave">Pie</span><strong><Plata valor={plan.abono_inicial} /></strong></div>}
            <div><span className="suave">Honorarios</span><strong><Plata valor={plan.total_honorarios} /></strong></div>
            <div><span className="suave">Intereses</span><strong><Plata valor={plan.total_intereses} /></strong></div>
            <div><span className="suave">Total a pagar</span><strong><Plata valor={plan.gran_total} /></strong></div>
          </div>
          <div className="tabla-desplazable"><table className="tabla tabla-cuotas">
            <thead><tr><th>N°</th><th>Vence</th><th className="der">Capital</th><th className="der">Honorarios</th><th className="der">Interés</th><th className="der">Cuota</th></tr></thead>
            <tbody>
              {Number(plan.abono_inicial) > 0 && (
                <tr className="fila-pie">
                  <td className="negrita">Pie</td>
                  <td>{fechaLegible(fechaPie)}</td>
                  <td className="der"><Plata valor={plan.capital_pie} /></td>
                  <td className="der"><Plata valor={plan.honorarios_pie} /></td>
                  <td className="der"><Plata valor={0} /></td>
                  <td className="der negrita"><Plata valor={plan.abono_inicial} /></td>
                </tr>
              )}
              {filas.map((f) => (
                <tr key={f.numero}>
                  <td className="mono">{f.numero}</td>
                  <td>{f.fecha ? fechaLegible(f.fecha) : '—'}</td>
                  <td className="der"><Plata valor={f.capital} /></td>
                  <td className="der"><Plata valor={f.honorarios} /></td>
                  <td className="der"><Plata valor={f.intereses} /></td>
                  <td className="der negrita"><Plata valor={f.total} /></td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {plan.cuotas.length > 4 && (
            <button type="button" className="btn-texto" onClick={() => setVerTodas(!verTodas)}>
              {verTodas ? 'Ver menos' : `Ver las ${plan.cuotas.length} cuotas`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
