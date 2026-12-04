import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError } from '../api/client'
import { refrescarCaso } from '../api/refrescar'
import type { AcuerdoDetalle } from '../api/tipos'
import { BotonCerrar, Plata, cierreDeFondo, fechaLegible, fechaLocal, sumarMeses } from './utiles'

// Lo que se hace con un acuerdo, igual desde la ficha y desde la sección Acuerdos:
//  - Corregir: estaba mal digitado. Es el mismo acuerdo con los datos buenos; la
//    gestión anterior se ve como que ya no corre. (Renegociar es otra cosa: un
//    acuerdo nuevo con otros términos.)
//  - Dar de baja: con la razón, que queda en el historial de acuerdos del deudor.

const ESTADOS: Record<string, [string, string]> = {
  vigente: ['Vigente', 'etiqueta-activa'], cumplido: ['Cumplido', 'etiqueta-pagada'],
  incumplido: ['Dado de baja', 'etiqueta-castigo'], renegociado: ['Renegociado', 'etiqueta-archivada'],
  corregido: ['Error de tipeo', 'etiqueta-archivada'],
}
export function EstadoAcuerdoEtiqueta({ estado }: { estado: string }) {
  const [nombre, clase] = ESTADOS[estado] ?? [estado, 'etiqueta-archivada']
  return <span className={`etiqueta ${clase}`}>{nombre}</span>
}

function useRefrescarAcuerdo(cobranzaId: string) {
  const qc = useQueryClient()
  return () => {
    refrescarCaso(qc, cobranzaId)
    qc.invalidateQueries({ queryKey: ['acuerdos-seguimiento'] })
  }
}

export function BajaAcuerdo({ acuerdoId, cobranzaId, deudor, alCerrar }: {
  acuerdoId: string; cobranzaId: string; deudor?: string; alCerrar: () => void
}) {
  const refrescar = useRefrescarAcuerdo(cobranzaId)
  const [motivo, setMotivo] = useState('')
  const baja = useMutation({
    mutationFn: () => api.post(`/acuerdos/${acuerdoId}/baja`, { motivo: motivo.trim() }),
    onSuccess: () => { refrescar(); alCerrar() },
  })
  return (
    <div className="modal-fondo" {...cierreDeFondo(() => { if (!baja.isPending) alCerrar() })}>
      <form className="modal" role="dialog" aria-modal="true" aria-label="Dar de baja el acuerdo" onClick={(e) => e.stopPropagation()}
        onSubmit={(e: FormEvent) => { e.preventDefault(); baja.mutate() }}>
        <BotonCerrar alCerrar={alCerrar} />
        <h3>Dar de baja el acuerdo</h3>
        {deudor && <p className="suave">{deudor}</p>}
        <label>¿Por qué se da de baja? *
          <textarea rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)} required minLength={3} maxLength={1000} autoFocus
            placeholder="Ej.: no enroló la tarjeta y no contesta desde agosto" />
        </label>
        <p className="nota">Queda en su historial de acuerdos con esta razón, y la cobranza vuelve a gestión.</p>
        {baja.error && <div className="alerta-error">{mensajeDeError(baja.error)}</div>}
        <div className="acciones-fila">
          <button className="btn btn-peligro" disabled={baja.isPending || motivo.trim().length < 3}>
            {baja.isPending ? 'Guardando…' : 'Dar de baja'}
          </button>
          <button type="button" className="btn btn-secundario" onClick={alCerrar} disabled={baja.isPending}>Cancelar</button>
        </div>
      </form>
    </div>
  )
}

export function CorregirAcuerdo({ acuerdoId, alCerrar }: { acuerdoId: string; alCerrar: () => void }) {
  const { data: a, error } = useQuery({
    queryKey: ['acuerdo', acuerdoId],
    queryFn: async () => (await api.get<AcuerdoDetalle>(`/acuerdos/${acuerdoId}`)).data,
  })
  return (
    <div className="modal-fondo" {...cierreDeFondo(alCerrar)}>
      <div className="modal modal-corregir" role="dialog" aria-modal="true" aria-label="Corregir el acuerdo" onClick={(e) => e.stopPropagation()}>
        <BotonCerrar alCerrar={alCerrar} />
        <h3>Corregir el acuerdo</h3>
        {error ? <div className="alerta-error">{mensajeDeError(error)}</div>
          : a ? <FormCorregir key={a.version ?? 0} a={a} alCerrar={alCerrar} /> : <p className="suave">Cargando…</p>}
      </div>
    </div>
  )
}

interface Fila { fecha: string; monto: string; pagado: number }

function FormCorregir({ a, alCerrar }: { a: AcuerdoDetalle; alCerrar: () => void }) {
  const refrescar = useRefrescarAcuerdo(a.cobranza_id)
  const cuotaPie = a.cuotas.find((c) => c.numero_cuota === 0)
  const entero = (v: string | number) => String(Math.round(Number(v)))
  const [fechaAcuerdo, setFechaAcuerdo] = useState(a.fecha_acuerdo ?? fechaLocal())
  const [pie, setPie] = useState(Number(a.pie) > 0 ? entero(a.pie) : '')
  const [fechaPie, setFechaPie] = useState(cuotaPie?.fecha_vencimiento ?? a.fecha_acuerdo ?? fechaLocal())
  const [filas, setFilas] = useState<Fila[]>(() => a.cuotas.filter((c) => c.numero_cuota > 0)
    .sort((x, y) => x.numero_cuota - y.numero_cuota)
    .map((c) => ({ fecha: c.fecha_vencimiento, monto: entero(c.monto), pagado: Number(c.monto_pagado) })))
  const [cantidad, setCantidad] = useState(String(filas.length))
  const [motivo, setMotivo] = useState('Error de tipeo')
  const [reenviar, setReenviar] = useState(false)
  const antes = Number(a.monto_total_acordado)
  const total = (Number(pie) || 0) + filas.reduce((s, f) => s + (Number(f.monto) || 0), 0)
  const yaEnviado = a.etapas?.enviado?.estado === 'lista'

  // La primera fecha mueve a las demás, mes a mes; después cada una se puede ajustar.
  function moverPrimera(fecha: string) {
    if (fecha) setFilas(filas.map((f, i) => ({ ...f, fecha: sumarMeses(fecha, i) })))
  }
  function cambiarCantidad(v: string) {
    setCantidad(v)
    const n = Number(v)
    if (!(n >= 1 && n <= 120)) return
    setFilas(Array.from({ length: n }, (_, i) => filas[i]
      ?? { fecha: sumarMeses(filas[0].fecha, i), monto: filas[filas.length - 1].monto, pagado: 0 }))
  }
  const editar = (i: number, cambio: Partial<Fila>) => setFilas(filas.map((f, j) => (j === i ? { ...f, ...cambio } : f)))

  const guardar = useMutation({
    mutationFn: () => api.post(`/acuerdos/${a.id}/corregir`, {
      motivo: motivo.trim(), fecha_acuerdo: fechaAcuerdo, pie: Number(pie) || 0, fecha_pie: Number(pie) > 0 ? fechaPie : null, reenviar,
      // Sin tocar el monto se manda el original (con sus decimales): conserva su desglose.
      cuotas: filas.map((f, i) => {
        const original = a.cuotas.find((c) => c.numero_cuota === i + 1)
        return { fecha_vencimiento: f.fecha, monto: original && entero(original.monto) === f.monto ? original.monto : f.monto }
      }),
    }),
    onSuccess: () => { refrescar(); alCerrar() },
  })
  return (
    <form className="form-corregir-acuerdo" onSubmit={(e: FormEvent) => { e.preventDefault(); guardar.mutate() }}>
      <p className="suave">Para un dato mal escrito. Sigue siendo el mismo acuerdo; si cambiaron los términos con el deudor, usa Renegociar.</p>
      <div className="corregir-dos">
        <div className="campos-form dos">
          <label>Pie<input type="number" min="0" value={pie} placeholder="sin pie" onChange={(e) => setPie(e.target.value)} /></label>
          <label>Fecha del pie<input type="date" value={fechaPie} disabled={!(Number(pie) > 0)} required={Number(pie) > 0} onChange={(e) => setFechaPie(e.target.value)} /></label>
          <label>N° de cuotas<input type="number" min="1" max="120" value={cantidad} required onChange={(e) => cambiarCantidad(e.target.value)} /></label>
          <label>Primera cuota<input type="date" value={filas[0].fecha} required onChange={(e) => moverPrimera(e.target.value)} /></label>
          <label>Fecha del acuerdo<input type="date" value={fechaAcuerdo} max={fechaLocal()} required onChange={(e) => setFechaAcuerdo(e.target.value)} /></label>
          <label>Motivo<input value={motivo} required minLength={3} maxLength={500} onChange={(e) => setMotivo(e.target.value)} /></label>
          {yaEnviado && (
            <label className="check ancho">
              <input type="checkbox" checked={reenviar} onChange={(e) => setReenviar(e.target.checked)} />
              Hay que enviarlo de nuevo (vuelve a “por enviar”)
            </label>
          )}
        </div>
        <div className="cuotas-corregir">
          <table className="tabla">
            <thead><tr><th>N°</th><th>Vence</th><th className="der">Monto</th></tr></thead>
            <tbody>
              {filas.map((f, i) => (
                <tr key={i}>
                  <td className="mono">{i + 1}</td>
                  <td><input type="date" value={f.fecha} required aria-label={`Vencimiento cuota ${i + 1}`} onChange={(e) => editar(i, { fecha: e.target.value })} /></td>
                  <td><input type="number" min="1" className="der" value={f.monto} required aria-label={`Monto cuota ${i + 1}`} onChange={(e) => editar(i, { monto: e.target.value })} />
                    {f.pagado > 0 && <span className="suave">pagado <Plata valor={f.pagado} /></span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {guardar.error && <div className="alerta-error">{mensajeDeError(guardar.error)}</div>}
      <div className="corregir-pie">
        <span>Total <strong><Plata valor={total} /></strong>
          {Math.round(total) !== Math.round(antes) && <span className="nota-alerta"> · antes <Plata valor={antes} /></span>}</span>
        <span className="acciones-fila">
          <button type="button" className="btn btn-secundario" onClick={alCerrar} disabled={guardar.isPending}>Cancelar</button>
          <button className="btn btn-primario" disabled={guardar.isPending}>{guardar.isPending ? 'Guardando…' : 'Guardar corrección'}</button>
        </span>
      </div>
      <p className="nota">Acuerdo del {fechaLegible(a.fecha_acuerdo)}. Queda una gestión con los datos buenos y la anterior se marca como que ya no corre.</p>
    </form>
  )
}
