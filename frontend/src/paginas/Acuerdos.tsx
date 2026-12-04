import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import { useAuth } from '../auth'
import type { Acuerdo } from '../api/tipos'
import { etapaActual } from '../componentes/EtapasAcuerdo'
import { fechaLegible, Plata, rutConPuntos } from '../componentes/utiles'

// Acuerdos de pago de toda la cartera, en cuatro grupos:
//  - Activos: vigentes y al día.
//  - En proceso: vigentes con alguna cuota vencida sin pagar (en riesgo de caerse).
//  - Renegociados: reemplazados por otro (no cuentan como incumplidos), con su motivo.
//  - Dados de baja: incumplidos.
//  - Cumplidos: pagados completos.

type Grupo = 'activos' | 'en_proceso' | 'renegociados' | 'baja' | 'cumplidos'

interface FilaAcuerdo {
  id: string
  cobranza_id: string
  numero: number
  id_externo: string | null
  deudor: string
  rut: string
  cliente: string | null
  ejecutivo: string | null
  estado: string
  motivo_termino?: string | null
  etapas?: Acuerdo['etapas']
  fecha_acuerdo: string | null
  fecha_termino: string | null
  monto_total: string
  pagado: string
  cuotas: number
  cuotas_pagadas: number
  atrasadas: number
  monto_atrasado: string
  dias_atraso: number
  proxima_fecha: string | null
  proxima_monto: string | null
}

const GRUPOS: [Grupo, string, string][] = [
  ['activos', 'Activos', 'Vigentes y al día'],
  ['en_proceso', 'En proceso', 'Vigentes con cuotas atrasadas'],
  ['renegociados', 'Renegociados', 'Reemplazados por otro acuerdo'],
  ['baja', 'Dados de baja', 'Incumplidos'],
  ['cumplidos', 'Cumplidos', 'Pagados completos'],
]

export default function Acuerdos() {
  const navegar = useNavigate()
  const { etiqueta } = useAuth()
  const [params, setParams] = useSearchParams()
  const grupo = (GRUPOS.some(([g]) => g === params.get('grupo')) ? params.get('grupo') : 'activos') as Grupo
  const [soloMios, setSoloMios] = useState(false)
  const [busqueda, setBusqueda] = useState('')

  const { data, isLoading, isError } = useQuery({
    queryKey: ['acuerdos-seguimiento', grupo, soloMios, busqueda.trim()],
    queryFn: async () => (await api.get<{ conteos: Record<Grupo, number>; filas: FilaAcuerdo[] }>(
      '/acuerdos/seguimiento', { params: { grupo, solo_mios: soloMios, q: busqueda.trim() || undefined } })).data,
    placeholderData: (previo) => previo,
  })

  return (
    <div className="pagina-ancha">
      <header className="pagina-cabecera">
        <h1>Acuerdos</h1>
      </header>

      <div className="pestanas">
        {GRUPOS.map(([g, nombre, ayuda]) => (
          <button key={g} className={grupo === g ? 'pestana activa' : 'pestana'} title={ayuda}
            onClick={() => setParams({ grupo: g }, { replace: true })}>
            {nombre}
            {data && <span className="pestana-cuenta"> · {(data.conteos[g] ?? 0).toLocaleString('es-CL')}</span>}
          </button>
        ))}
      </div>

      <div className="filtros">
        <label>
          Buscar
          <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="N°, ID, RUT o nombre" />
        </label>
        <label className="check">
          <input type="checkbox" checked={soloMios} onChange={(e) => setSoloMios(e.target.checked)} />
          Solo mi cartera
        </label>
      </div>

      {isError ? (
        <div className="alerta-error">No se pudieron cargar los acuerdos. Recarga la página.</div>
      ) : isLoading ? (
        <div className="pantalla-carga">Cargando acuerdos…</div>
      ) : (
        <div className="tabla-desplazable">
          <table className="tabla">
            <thead>
              <tr>
                <th>N°</th>
                <th>Deudor</th>
                <th>{etiqueta('cliente', 'Cliente')}</th>
                <th>Ejecutivo</th>
                <th>Acuerdo</th>
                <th className="der">Total</th>
                <th className="der">Pagado</th>
                <th>Cuotas</th>
                {grupo === 'en_proceso' && <th className="der">Atrasado</th>}
                {(grupo === 'activos' || grupo === 'en_proceso') && <th>Próxima cuota</th>}
                {(grupo === 'activos' || grupo === 'en_proceso') && <th>En qué va</th>}
                {grupo === 'renegociados' && <th>Motivo</th>}
                {grupo === 'cumplidos' && <th>Última cuota</th>}
              </tr>
            </thead>
            <tbody>
              {data?.filas.map((f) => (
                <tr key={f.id} className="fila-enlace" onClick={() => navegar(`/cobranzas/${f.cobranza_id}?ver=pagos`)}>
                  <td className="mono">{f.numero}{f.id_externo && <div className="suave">ID {f.id_externo}</div>}</td>
                  <td>{f.deudor}<div className="suave mono">{rutConPuntos(f.rut)}</div></td>
                  <td>{f.cliente ?? '—'}</td>
                  <td>{f.ejecutivo ?? <span className="suave">sin asignar</span>}</td>
                  <td>{fechaLegible(f.fecha_acuerdo)}</td>
                  <td className="der"><Plata valor={f.monto_total} /></td>
                  <td className="der texto-verde"><Plata valor={f.pagado} /></td>
                  <td>{f.cuotas_pagadas} de {f.cuotas}</td>
                  {grupo === 'en_proceso' && (
                    <td className="der texto-rojo">
                      <Plata valor={f.monto_atrasado} />
                      <div className="suave">{f.atrasadas} cuota{f.atrasadas === 1 ? '' : 's'} · {f.dias_atraso} días</div>
                    </td>
                  )}
                  {(grupo === 'activos' || grupo === 'en_proceso') && (
                    <td>{f.proxima_fecha ? <>{fechaLegible(f.proxima_fecha)} · <Plata valor={f.proxima_monto ?? 0} /></> : '—'}</td>
                  )}
                  {(grupo === 'activos' || grupo === 'en_proceso') && <td>{etapaActual(f.etapas, etiqueta('cliente', 'cliente').toLowerCase())}</td>}
                  {grupo === 'renegociados' && <td>{f.motivo_termino ?? '—'}</td>}
                  {grupo === 'cumplidos' && <td>{fechaLegible(f.fecha_termino)}</td>}
                </tr>
              ))}
              {data?.filas.length === 0 && (
                <tr><td colSpan={12} className="vacio">No hay acuerdos en este grupo.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
