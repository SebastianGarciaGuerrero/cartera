import { useMutation } from '@tanstack/react-query'
import { api, mensajeDeError } from '../api/client'
import { useAuth } from '../auth'
import type { Acuerdo, EtapaAcuerdo } from '../api/tipos'
import { fechaLegible } from './utiles'

// El camino de un acuerdo hasta quedar andando: enviado y aceptado por el
// cliente, tarjeta enrolada, notaría, entregado legalizado y en marcha. Las
// que no siempre van se pueden marcar "no aplica". Cada cambio deja su gestión.

export const ETAPAS: { codigo: EtapaAcuerdo; nombre: (cliente: string) => string; opcional?: boolean }[] = [
  { codigo: 'enviado', nombre: (c) => `Enviado a ${c}` },
  { codigo: 'aceptado', nombre: (c) => `Aceptado por ${c}` },
  { codigo: 'tarjeta', nombre: () => 'Tarjeta enrolada', opcional: true },
  { codigo: 'notaria', nombre: () => 'Trámite en notaría', opcional: true },
  { codigo: 'legalizado', nombre: (c) => `Entregado legalizado a ${c}`, opcional: true },
  { codigo: 'en_marcha', nombre: () => 'En marcha' },
]

/** En qué va: la primera etapa pendiente (para la lista de acuerdos). */
export function etapaActual(etapas: Acuerdo['etapas'], cliente: string): string {
  if (etapas?.en_marcha?.estado === 'lista') return 'En marcha'
  const falta = ETAPAS.find((e) => !etapas?.[e.codigo])
  return falta ? `Falta: ${falta.nombre(cliente).toLowerCase()}` : 'En marcha'
}

export default function EtapasAcuerdo({ acuerdo, alCambiar }: { acuerdo: Acuerdo; alCambiar: () => void }) {
  const { etiqueta } = useAuth()
  const cliente = etiqueta('cliente', 'cliente').toLowerCase()
  const cambiar = useMutation({
    mutationFn: (d: { etapa: EtapaAcuerdo; estado: 'lista' | 'no_aplica' | 'pendiente' }) => api.post(`/acuerdos/${acuerdo.id}/etapa`, d),
    onSuccess: alCambiar,
  })
  const editable = acuerdo.estado === 'vigente' && !cambiar.isPending
  const siguiente = ETAPAS.find((e) => !acuerdo.etapas?.[e.codigo])?.codigo
  return (
    <div className="etapas-acuerdo">
      <ol>
        {ETAPAS.map((e) => {
          const marca = acuerdo.etapas?.[e.codigo]
          const estado = marca?.estado ?? 'pendiente'
          return (
            <li key={e.codigo} className={`${estado} ${siguiente === e.codigo ? 'siguiente' : ''}`}>
              <button type="button" className="etapa-marca" disabled={!editable} aria-pressed={estado === 'lista'}
                title={estado === 'pendiente' ? 'Marcar como lista' : 'Volver a pendiente'}
                onClick={() => cambiar.mutate({ etapa: e.codigo, estado: estado === 'pendiente' ? 'lista' : 'pendiente' })}>
                <span className="etapa-circulo" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4"
                    strokeLinecap="round" strokeLinejoin="round">
                    {estado === 'no_aplica' ? <path d="M4 8h8" /> : <path d="M3 8.5l3.2 3.2L13 5" />}
                  </svg>
                </span>
                <span className="etapa-nombre">{e.nombre(cliente)}</span>
              </button>
              {marca ? (
                <span className="suave" title={marca.por}>{estado === 'no_aplica' ? 'No aplica' : fechaLegible(marca.fecha)}</span>
              ) : e.opcional && acuerdo.estado === 'vigente' && (
                <button type="button" className="etapa-no-aplica" disabled={!editable}
                  onClick={() => cambiar.mutate({ etapa: e.codigo, estado: 'no_aplica' })}>No aplica</button>
              )}
            </li>
          )
        })}
      </ol>
      {cambiar.error && <div className="alerta-error">{mensajeDeError(cambiar.error)}</div>}
    </div>
  )
}
