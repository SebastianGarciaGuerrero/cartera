import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { useAuth } from '../auth'
import type { Acuerdo } from '../api/tipos'
import EtapasAcuerdo, { ETAPAS, etapaPendiente } from '../componentes/EtapasAcuerdo'
import { BajaAcuerdo, CorregirAcuerdo } from '../componentes/AccionesAcuerdo'
import { fechaLegible, Plata, rutConPuntos } from '../componentes/utiles'
import { Paginacion, useFilasQueCaben, usePaginado } from '../componentes/Paginacion'

// Acuerdos de pago de toda la cartera:
//  - Activos: vigentes y al día.
//  - Atrasados: vigentes con alguna cuota vencida sin pagar (en riesgo de caerse).
//  - Renegociados: reemplazados por otro con otros términos, con su motivo.
//  - Dados de baja: con la razón que se escribió.
//  - Cumplidos: pagados completos.
// Cada acuerdo es una fila que cabe en la pantalla; al abrirla se avanzan sus
// etapas (enviado, aceptado, tarjeta, notaría…) sin salir de aquí.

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
  estado: Acuerdo['estado']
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
  ['en_proceso', 'Atrasados', 'Vigentes con cuotas atrasadas'],
  ['renegociados', 'Renegociados', 'Reemplazados por otro acuerdo'],
  ['baja', 'Dados de baja', 'Con la razón de la baja'],
  ['cumplidos', 'Cumplidos', 'Pagados completos'],
]

export default function Acuerdos() {
  const qc = useQueryClient()
  const { etiqueta } = useAuth()
  const [params, setParams] = useSearchParams()
  const grupo = (GRUPOS.some(([g]) => g === params.get('grupo')) ? params.get('grupo') : 'activos') as Grupo
  const etapa = params.get('etapa') ?? ''
  const [soloMios, setSoloMios] = useState(false)
  const [busqueda, setBusqueda] = useState('')
  const [abierto, setAbierto] = useState<string | null>(null)
  const [baja, setBaja] = useState<FilaAcuerdo | null>(null)
  const [corrigiendo, setCorrigiendo] = useState<string | null>(null)
  const cliente = etiqueta('cliente', 'cliente').toLowerCase()
  const vigentes = grupo === 'activos' || grupo === 'en_proceso'

  const { data, isLoading, isError } = useQuery({
    queryKey: ['acuerdos-seguimiento', grupo, soloMios, busqueda.trim()],
    queryFn: async () => (await api.get<{ conteos: Record<Grupo, number>; filas: FilaAcuerdo[] }>(
      '/acuerdos/seguimiento', { params: { grupo, solo_mios: soloMios, q: busqueda.trim() || undefined } })).data,
    placeholderData: (previo) => previo,
  })
  const filas = (data?.filas ?? []).filter((f) => !vigentes || !etapa || etapaPendiente(f.etapas) === etapa)
  // Solo los que caben en la pantalla; el resto, en más páginas.
  const [refLista, porPagina] = useFilasQueCaben(Boolean(data))
  const { visibles, ...paginas } = usePaginado(filas, porPagina, `${grupo}|${etapa}|${soloMios}|${busqueda.trim()}`)

  function refrescar(cobranzaId: string) {
    for (const queryKey of [['acuerdos-seguimiento'], ['acuerdo'], ['acuerdos', cobranzaId], ['gestiones']]) qc.invalidateQueries({ queryKey })
  }

  return (
    <div className="pagina-ancha">
      <header className="pagina-cabecera">
        <h1>Acuerdos</h1>
      </header>

      <div className="pestanas">
        {GRUPOS.map(([g, nombre, ayuda]) => (
          <button key={g} className={grupo === g ? 'pestana activa' : 'pestana'} title={ayuda}
            onClick={() => { setAbierto(null); setParams({ grupo: g }, { replace: true }) }}>
            {nombre}
            {data && <span className="pestana-cuenta"> · {(data.conteos[g] ?? 0).toLocaleString('es-CL')}</span>}
          </button>
        ))}
      </div>

      <div className="filtros filtros-acuerdos">
        <input className="buscador" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="N°, ID, RUT o nombre" aria-label="Buscar" />
        {vigentes && (
          <select value={etapa} aria-label="Qué le falta" onChange={(e) => setParams({ grupo, ...(e.target.value ? { etapa: e.target.value } : {}) }, { replace: true })}>
            <option value="">Todas las etapas</option>
            {ETAPAS.map((e) => <option key={e.codigo} value={e.codigo}>Falta: {e.nombre(cliente).toLowerCase()}</option>)}
            <option value="listo">En marcha</option>
          </select>
        )}
        <label className="check">
          <input type="checkbox" checked={soloMios} onChange={(e) => setSoloMios(e.target.checked)} />
          Solo mi cartera
        </label>
      </div>

      {isError ? (
        <div className="alerta-error">No se pudieron cargar los acuerdos. Recarga la página.</div>
      ) : isLoading ? (
        <div className="pantalla-carga">Cargando acuerdos…</div>
      ) : filas.length === 0 ? (
        <div className="vacio-busqueda">No hay acuerdos en este grupo.</div>
      ) : (
        <>
        <ul className="lista-acuerdos" ref={refLista}>
          {visibles.map((f) => {
            const falta = etapaPendiente(f.etapas)
            const hechas = ETAPAS.filter((e) => f.etapas?.[e.codigo]).length
            const avance = f.etapas?.en_marcha ? ETAPAS.length : hechas
            return (
              <li key={f.id} className={abierto === f.id ? 'abierto' : ''}>
                <div className="acuerdo-fila">
                  <div className="acuerdo-quien">
                    <Link to={`/cobranzas/${f.cobranza_id}?ver=acuerdos`}>{f.deudor}</Link>
                    <span className="suave">N° {f.numero}{f.id_externo && ` · ID ${f.id_externo}`} · <span className="mono">{rutConPuntos(f.rut)}</span></span>
                    <span className="suave">{[f.cliente, f.ejecutivo ?? 'sin asignar'].filter(Boolean).join(' · ')}</span>
                  </div>
                  <div>
                    <span><strong><Plata valor={f.monto_total} /></strong> en {f.cuotas} cuota{f.cuotas === 1 ? '' : 's'}</span>
                    <span className="suave">Pagadas {f.cuotas_pagadas} de {f.cuotas} · <Plata valor={f.pagado} /></span>
                    <span className="suave">Del {fechaLegible(f.fecha_acuerdo)}</span>
                  </div>
                  {vigentes ? (
                    <div>
                      {f.atrasadas > 0 ? (
                        <>
                          <span className="texto-rojo negrita">Debe <Plata valor={f.monto_atrasado} /></span>
                          <span className="suave">{f.atrasadas} cuota{f.atrasadas === 1 ? '' : 's'} · {f.dias_atraso} días de atraso</span>
                        </>
                      ) : f.proxima_fecha && (
                        <>
                          <span>Próxima: <strong>{fechaLegible(f.proxima_fecha)}</strong></span>
                          <span className="suave"><Plata valor={f.proxima_monto ?? 0} /></span>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="acuerdo-razon">
                      {grupo === 'cumplidos' ? <span>Terminó el {fechaLegible(f.fecha_termino)}</span>
                        : <><span className="suave">{grupo === 'baja' ? 'Razón de la baja' : 'Motivo'}</span><span>{f.motivo_termino ?? 'No se anotó'}</span></>}
                    </div>
                  )}
                  {vigentes && (
                    <button type="button" className="acuerdo-avance" aria-expanded={abierto === f.id} title="Ver y avanzar las etapas"
                      onClick={() => setAbierto(abierto === f.id ? null : f.id)}>
                      <span className="avance-tramos" aria-hidden="true">
                        {ETAPAS.map((e, i) => <i key={e.codigo} className={i < avance ? 'listo' : ''} />)}
                      </span>
                      <span>{falta === 'listo' ? 'En marcha' : `Falta: ${ETAPAS.find((e) => e.codigo === falta)!.nombre(cliente).toLowerCase()}`}</span>
                    </button>
                  )}
                  {vigentes && (
                    <div className="acuerdo-botones">
                      <button className="btn btn-chico btn-secundario" onClick={() => setCorrigiendo(f.id)}>Corregir</button>
                      <button className="btn btn-chico btn-peligro" onClick={() => setBaja(f)}>Dar de baja</button>
                    </div>
                  )}
                </div>
                {abierto === f.id && vigentes && <EtapasAcuerdo acuerdo={f} alCambiar={() => refrescar(f.cobranza_id)} />}
              </li>
            )
          })}
        </ul>
        <Paginacion {...paginas} nombre="acuerdos" />
        </>
      )}
      {baja && <BajaAcuerdo acuerdoId={baja.id} cobranzaId={baja.cobranza_id} deudor={baja.deudor} alCerrar={() => setBaja(null)} />}
      {corrigiendo && <CorregirAcuerdo acuerdoId={corrigiendo} alCerrar={() => setCorrigiendo(null)} />}
    </div>
  )
}
