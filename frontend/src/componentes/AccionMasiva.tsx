import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError } from '../api/client'
import type { ResultadoMasivo } from '../api/tipos'
import { BotonCerrar, cierreDeFondo } from './utiles'

// Asignar, repartir o eliminar de cartera muchas cobranzas a la vez (POST /cartera/asignar o /eliminar).
// Lo usan la lista de cobranzas (las marcadas o todas las del filtro) y la página de clientes
// (la cartera completa de un cliente, o de una de sus filiales).

export interface Ejecutivo { id: string; nombre: string; rol: string | null; abiertas: number }

export function AccionMasiva({ accion, cantidad, seleccion, ejecutivos, alCerrar, alTerminar, titulo, extra }: {
  accion: 'asignar' | 'eliminar'
  cantidad: number
  seleccion: Record<string, unknown>
  ejecutivos: Ejecutivo[]
  alCerrar: () => void
  alTerminar: () => void
  titulo?: string
  extra?: ReactNode       // va antes de elegir a quién (ej.: qué parte de la cartera)
}) {
  const qc = useQueryClient()
  const [elegidos, setElegidos] = useState<string[]>([])
  const [motivo, setMotivo] = useState('')
  const [error, setError] = useState('')
  const [resultado, setResultado] = useState<ResultadoMasivo | null>(null)

  const ejecutar = useMutation({
    mutationFn: async () => (await api.post<ResultadoMasivo>(`/cartera/${accion}`,
      accion === 'asignar' ? { ...seleccion, ejecutivo_ids: elegidos } : { ...seleccion, motivo: motivo.trim() })).data,
    onSuccess: (r) => {
      setResultado(r)
      for (const queryKey of [['cobranzas'], ['cobranza'], ['gestiones'], ['cartera-ejecutivos'], ['agenda'], ['avisos'], ['panel']]) {
        qc.invalidateQueries({ queryKey })
      }
    },
    onError: (e) => setError(mensajeDeError(e)),
  })

  function alternar(id: string) {
    setElegidos(elegidos.includes(id) ? elegidos.filter((x) => x !== id) : [...elegidos, id])
  }
  const porCabeza = elegidos.length > 1 ? Math.ceil(cantidad / elegidos.length) : null

  return (
    <div className="modal-fondo" {...cierreDeFondo(resultado ? alTerminar : alCerrar)}>
      <form className="modal modal-ancho" role="dialog" onClick={(e) => e.stopPropagation()}
        onSubmit={(e: FormEvent) => { e.preventDefault(); setError(''); ejecutar.mutate() }}><BotonCerrar alCerrar={resultado ? alTerminar : alCerrar} />
        <h3>{titulo ?? (accion === 'asignar' ? 'Asignar o repartir cartera' : 'Eliminar de cartera')}</h3>
        {resultado ? (
          <>
            <div className="alerta-exito">
              {accion === 'asignar'
                ? `Listo: ${resultado.cambiadas.toLocaleString('es-CL')} cobranza(s) asignada(s).`
                : `Listo: ${resultado.cambiadas.toLocaleString('es-CL')} cobranza(s) eliminada(s) de cartera.`}
              {resultado.omitidas > 0 && ` ${resultado.omitidas.toLocaleString('es-CL')} no cambiaron (cerradas o ya estaban así).`}
            </div>
            {Object.keys(resultado.por_ejecutivo).length > 0 && (
              <ul className="lista-simple">
                {Object.entries(resultado.por_ejecutivo).map(([nombre, n]) => (
                  <li key={nombre}><span>{nombre}</span><strong>{n.toLocaleString('es-CL')}</strong></li>
                ))}
              </ul>
            )}
            <div className="fila"><button type="button" className="btn btn-primario" onClick={alTerminar}>Cerrar</button></div>
          </>
        ) : accion === 'asignar' ? (
          <>
            {extra}
            <p className="suave">
              {cantidad.toLocaleString('es-CL')} cobranza(s). Elige una persona para asignárselas, o varias para
              repartirlas en partes iguales. Solo se asignan las abiertas; cada cambio queda en el historial del caso.
            </p>
            <div className="chips">
              {ejecutivos.map((u) => (
                <button key={u.id} type="button" className={`chip ${elegidos.includes(u.id) ? 'elegido' : ''}`}
                  aria-pressed={elegidos.includes(u.id)} onClick={() => alternar(u.id)}>
                  {u.nombre} <span className="suave">· {u.abiertas} hoy</span>
                </button>
              ))}
            </div>
            {porCabeza && <p className="nota">Quedan unas {porCabeza.toLocaleString('es-CL')} para cada una de las {elegidos.length} personas.</p>}
            {error && <div className="alerta-error">{error}</div>}
            <div className="fila">
              <button className="btn btn-primario" disabled={ejecutar.isPending || elegidos.length === 0}>
                {ejecutar.isPending ? 'Asignando…' : elegidos.length > 1 ? 'Repartir' : 'Asignar'}
              </button>
              <button type="button" className="btn btn-secundario" disabled={ejecutar.isPending} onClick={() => {
                if (confirm('¿Quitar la asignación de estas cobranzas?')) ejecutar.mutate()
              }}>Dejar sin asignar</button>
              <button type="button" className="btn btn-secundario" onClick={alCerrar}>Cancelar</button>
            </div>
          </>
        ) : (
          <>
            <p className="suave">
              El cliente indicó que {cantidad === 1 ? 'esta cobranza ya no corresponde' : `estas ${cantidad.toLocaleString('es-CL')} cobranzas ya no corresponden`}.
              Quedan en el sistema y en los informes como <strong>Eliminada de cartera</strong>; no se borran.
              Solo se eliminan las abiertas.
            </p>
            <label>
              Motivo *
              <textarea rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)} required minLength={3} maxLength={500}
                placeholder="Ej.: el cliente informa que la deuda fue regularizada en su caja" />
            </label>
            {error && <div className="alerta-error">{error}</div>}
            <div className="fila">
              <button className="btn btn-peligro" disabled={ejecutar.isPending || motivo.trim().length < 3}>
                {ejecutar.isPending ? 'Eliminando…' : `Eliminar ${cantidad.toLocaleString('es-CL')} de cartera`}
              </button>
              <button type="button" className="btn btn-secundario" onClick={alCerrar}>Cancelar</button>
            </div>
          </>
        )}
      </form>
    </div>
  )
}
