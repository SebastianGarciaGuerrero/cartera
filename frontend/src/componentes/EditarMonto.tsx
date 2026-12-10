import { useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError } from '../api/client'
import { refrescarCaso } from '../api/refrescar'
import { BotonCerrar, Plata, cierreDeFondo } from './utiles'

/**
 * "Editar datos" de la ficha (solo admin): cambia el monto que se cobra.
 * No es un pago: no entra al recupero; queda una gestión con el antes, el
 * después y el motivo.
 */
export default function EditarMonto({ cobranzaId, actual, alCerrar }: {
  cobranzaId: string; actual: string | number; alCerrar: () => void
}) {
  const qc = useQueryClient()
  const [monto, setMonto] = useState(String(Math.round(Number(actual))))
  const [motivo, setMotivo] = useState('')
  const nuevo = Number(monto)
  const valido = monto !== '' && nuevo >= 0 && Math.round(nuevo) !== Math.round(Number(actual)) && motivo.trim().length >= 3
  const guardar = useMutation({
    mutationFn: () => api.post(`/cobranzas/${cobranzaId}/monto`, { monto_actual: String(Math.round(nuevo)), motivo: motivo.trim() }),
    onSuccess: () => { refrescarCaso(qc, cobranzaId); alCerrar() },
  })
  return (
    <div className="modal-fondo" {...cierreDeFondo(() => { if (!guardar.isPending) alCerrar() })}>
      <form className="modal" role="dialog" aria-modal="true" aria-label="Editar el monto" onClick={(e) => e.stopPropagation()}
        onSubmit={(e: FormEvent) => { e.preventDefault(); if (valido) guardar.mutate() }}>
        <BotonCerrar alCerrar={alCerrar} />
        <h3>Editar datos</h3>
        <p className="suave">Hoy debe <strong><Plata valor={actual} /></strong>.</p>
        <label>Monto que debe *
          <input type="number" min="0" step="1" value={monto} onChange={(e) => setMonto(e.target.value)} required autoFocus />
        </label>
        <label>¿Por qué cambia? *
          <textarea rows={2} value={motivo} onChange={(e) => setMotivo(e.target.value)} required minLength={3} maxLength={500}
            placeholder="Ej.: descuento por resolución de reclamo" />
        </label>
        <p className="nota">No es un pago: no aparece en el recupero ni en las rendiciones. Queda una gestión con el cambio.</p>
        {guardar.error && <div className="alerta-error">{mensajeDeError(guardar.error)}</div>}
        <div className="acciones-fila">
          <button className="btn btn-primario" disabled={guardar.isPending || !valido}>
            {guardar.isPending ? 'Guardando…' : 'Guardar'}
          </button>
          <button type="button" className="btn btn-secundario" onClick={alCerrar} disabled={guardar.isPending}>Cancelar</button>
        </div>
      </form>
    </div>
  )
}
