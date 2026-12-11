import { useState } from 'react'
import type { FormEvent } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, descargarArchivo, mensajeDeError } from '../api/client'
import type { CargaHistorial, Cliente, HistorialCargas as Historial, ResultadoDeshacer } from '../api/tipos'
import { BotonCerrar, cierreDeFondo, fechaHoraLegible } from './utiles'

// Historial de cargas masivas (solo administrador): todas las cargas que se
// han subido, la más nueva primero, con filtros y por páginas (sin scroll
// largo). "Deshacer" deja la carga completa sin efecto: cobranzas eliminadas
// (siguen en la base), acuerdos anulados con sus pagos y gestiones borradas.

const POR_PAGINA = 15

const ESTADOS: Record<string, { nombre: string; clase: string }> = {
  vigente: { nombre: 'Cargada', clase: 'etiqueta-activa' },
  deshecha: { nombre: 'Deshecha', clase: 'etiqueta-eliminada' },
  en_curso: { nombre: 'En curso', clase: 'etiqueta-acuerdo_pago' },
  error: { nombre: 'Con error', clase: 'etiqueta-castigo' },
  cancelado: { nombre: 'Cancelada', clase: 'etiqueta-archivada' },
  revision: { nombre: 'Solo revisión', clase: 'etiqueta-archivada' },
}

function estadoDe(c: CargaHistorial): keyof typeof ESTADOS {
  if (c.simulacion) return 'revision'
  if (c.deshecha != null) return 'deshecha'
  if (c.estado === 'terminado') return 'vigente'
  if (c.estado === 'error' || c.estado === 'cancelado') return c.estado
  return 'en_curso'
}

const n = (v: unknown) => Number(v ?? 0).toLocaleString('es-CL')

/** Lo que dejó la carga, en una línea. */
function resumen(c: CargaHistorial): string {
  const r = c.resumen
  if (r.error) return String(r.error)
  if (r.cancelada) return 'Se canceló: no guardó nada.'
  const partes: string[] = []
  if (c.tipo === 'carga_cobranzas') {
    partes.push(`${n(r.cobranzas_creadas)} nuevas`)
    if (Number(r.cobranzas_actualizadas)) partes.push(`${n(r.cobranzas_actualizadas)} actualizadas`)
  } else if (c.tipo === 'carga_gestiones') {
    partes.push(`${n(r.gestiones_creadas)} gestiones`)
  } else if (c.tipo === 'carga_pagos') {
    partes.push(`${n(r.pagos_creados)} pagos`)
  } else {
    partes.push(`${n(r.acuerdos_creados)} acuerdos`)
  }
  if (Number(r.ya_existian)) partes.push(`${n(r.ya_existian)} ya estaban`)
  if (Number(r.total_errores)) partes.push(`${n(r.total_errores)} con error`)
  return partes.join(' · ')
}

export default function HistorialCargas() {
  const [filtros, setFiltros] = useState({ tipo: '', estado: '', usuario_id: '', cliente_id: '', desde: '', hasta: '', q: '' })
  const [revisiones, setRevisiones] = useState(false)
  const [pagina, setPagina] = useState(1)
  const [deshaciendo, setDeshaciendo] = useState<CargaHistorial | null>(null)

  const cambiar = (clave: keyof typeof filtros, valor: string) => { setFiltros((f) => ({ ...f, [clave]: valor })); setPagina(1) }
  const params = Object.fromEntries(Object.entries({ ...filtros, revisiones: revisiones ? 'true' : '', pagina: String(pagina), por_pagina: String(POR_PAGINA) })
    .filter(([, v]) => v !== ''))

  const { data, isLoading, error } = useQuery({
    queryKey: ['historial-cargas', params],
    queryFn: async () => (await api.get<Historial>('/importar/historial', { params })).data,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.items.some((c) => estadoDe(c) === 'en_curso') ? 4000 : false),
  })
  const { data: clientes } = useQuery({
    queryKey: ['clientes'],
    queryFn: async () => (await api.get<Cliente[]>('/clientes/')).data,
  })
  const total = data?.total ?? 0
  const totalPaginas = Math.max(1, Math.ceil(total / POR_PAGINA))
  const hayFiltros = Object.values(filtros).some(Boolean) || revisiones

  return (
    <section className="historial-cargas">
      <p className="suave">
        Todas las cargas masivas, la más reciente primero. Si una planilla venía mala, <strong>deshaz</strong> la carga
        completa y súbela corregida.
      </p>
      <div className="filtros">
        <input className="buscador" placeholder="Buscar por nombre del archivo…" value={filtros.q}
          onChange={(e) => cambiar('q', e.target.value)} />
        <select value={filtros.tipo} onChange={(e) => cambiar('tipo', e.target.value)} aria-label="Tipo de carga">
          <option value="">Todos los tipos</option>
          <option value="carga_cobranzas">Cobranzas</option>
          <option value="carga_gestiones">Gestiones</option>
          <option value="carga_acuerdos">Acuerdos y pagos</option>
          <option value="carga_pagos">Pagos</option>
        </select>
        <select value={filtros.estado} onChange={(e) => cambiar('estado', e.target.value)} aria-label="Estado">
          <option value="">Todos los estados</option>
          <option value="vigente">Cargadas</option>
          <option value="deshecha">Deshechas</option>
          <option value="en_curso">En curso</option>
          <option value="error">Con error</option>
          <option value="cancelado">Canceladas</option>
        </select>
        <select value={filtros.cliente_id} onChange={(e) => cambiar('cliente_id', e.target.value)} aria-label="Cliente">
          <option value="">Todos los clientes</option>
          {(clientes ?? []).map((c) => <option key={c.id} value={c.id}>{c.nombre_fantasia || c.razon_social}</option>)}
        </select>
        <select value={filtros.usuario_id} onChange={(e) => cambiar('usuario_id', e.target.value)} aria-label="Subida por">
          <option value="">Cualquier persona</option>
          {(data?.personas ?? []).map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
        </select>
        <label className="filtro-fecha">Desde <input type="date" value={filtros.desde} onChange={(e) => cambiar('desde', e.target.value)} /></label>
        <label className="filtro-fecha">Hasta <input type="date" value={filtros.hasta} onChange={(e) => cambiar('hasta', e.target.value)} /></label>
        <label className="check">
          <input type="checkbox" checked={revisiones} onChange={(e) => { setRevisiones(e.target.checked); setPagina(1) }} />
          Incluir revisiones
        </label>
        {hayFiltros && (
          <button className="btn btn-chico btn-secundario" onClick={() => {
            setFiltros({ tipo: '', estado: '', usuario_id: '', cliente_id: '', desde: '', hasta: '', q: '' }); setRevisiones(false); setPagina(1)
          }}>Limpiar</button>
        )}
      </div>

      {error && <div className="alerta-error">{mensajeDeError(error)}</div>}
      {isLoading ? <div className="pantalla-carga">Cargando cargas…</div> : (
        <div className="tabla-desplazable">
          <table className="tabla tabla-cargas">
            <colgroup>
              <col style={{ width: 150 }} /><col style={{ width: '26%' }} /><col style={{ width: '15%' }} />
              <col /><col style={{ width: 130 }} /><col style={{ width: 180 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Archivo</th>
                <th>Cliente</th>
                <th>Resultado</th>
                <th>Estado</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((c) => {
                const estado = ESTADOS[estadoDe(c)]
                return (
                  <tr key={c.id}>
                    <td className="nowrap">
                      {c.creado_at ? fechaHoraLegible(c.creado_at) : '—'}
                      <div className="suave">{c.creado_por_nombre ?? ''}</div>
                    </td>
                    <td className="celda-archivo" title={c.archivo ?? ''}>
                      {c.archivo || 'Sin nombre'}
                      <div className="suave">{c.tipo_nombre}</div>
                    </td>
                    <td>{c.clientes.length ? c.clientes.join(', ') : <span className="suave">—</span>}</td>
                    <td>
                      {resumen(c)}
                      {c.deshacer && (
                        <div className="suave">
                          Deshecha por {c.deshacer.por} el {fechaHoraLegible(c.deshacer.at)}: {c.deshacer.motivo}
                        </div>
                      )}
                    </td>
                    <td><span className={`etiqueta ${estado.clase}`}>{estado.nombre}</span></td>
                    <td className="acciones-celda">
                      {c.excel_errores && (
                        <button className="btn btn-chico btn-secundario" title="Excel con las filas que no entraron"
                          onClick={() => descargarArchivo(`/importar/trabajos/${c.id}/errores`, undefined, 'Preparando las filas con error…')}>
                          Errores
                        </button>
                      )}
                      {c.puede_deshacer && (
                        <button className="btn btn-chico btn-peligro" onClick={() => setDeshaciendo(c)}>Deshacer</button>
                      )}
                    </td>
                  </tr>
                )
              })}
              {data?.items.length === 0 && (
                <tr><td colSpan={6} className="vacio">{hayFiltros ? 'No hay cargas con estos filtros.' : 'Todavía no se ha subido ninguna carga.'}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {total > POR_PAGINA && (
        <div className="paginacion">
          <button className="btn btn-chico btn-secundario" disabled={pagina <= 1} onClick={() => setPagina((p) => Math.max(1, p - 1))}>← Anterior</button>
          <span className="suave">Página {pagina} de {totalPaginas} · {n(total)} cargas</span>
          <button className="btn btn-chico btn-secundario" disabled={pagina >= totalPaginas} onClick={() => setPagina((p) => p + 1)}>Siguiente →</button>
        </div>
      )}

      {deshaciendo && <DeshacerCarga carga={deshaciendo} alCerrar={() => setDeshaciendo(null)} />}
    </section>
  )
}

const QUE_PASA: Record<string, string> = {
  carga_cobranzas: 'Las cobranzas que entraron con esta carga quedan eliminadas (siguen en la base, con su historial) y sus ID quedan libres para volver a subir la planilla. Se conservan las que ya tienen pagos o un acuerdo vigente, las que pasaron a judicial y las que ya estaban cerradas. Lo que la carga actualizó en cuentas que ya existían no se revierte.',
  carga_gestiones: 'Se borran las gestiones que dejó esta carga. Las que alguien ya editó se conservan.',
  carga_acuerdos: 'Los acuerdos de esta carga quedan anulados y sus pagos se anulan (el saldo vuelve atrás y salen del recupero). Se conservan los que ya tienen pagos registrados a mano o que se renegociaron.',
  carga_pagos: 'Los pagos de esta carga se anulan: salen del recupero y el saldo, las cuotas y el estado de cada cobranza vuelven atrás. Los de cobranzas que ya estaban cerradas como pagadas no tocan el saldo. Se conservan los que alguien corrigió después.',
}

function DeshacerCarga({ carga, alCerrar }: { carga: CargaHistorial; alCerrar: () => void }) {
  const qc = useQueryClient()
  const [motivo, setMotivo] = useState('')
  const deshacer = useMutation({
    mutationFn: async () => (await api.post<ResultadoDeshacer>(`/importar/trabajos/${carga.id}/deshacer`, { motivo: motivo.trim() })).data,
    onSuccess: () => {
      for (const queryKey of [['historial-cargas'], ['mis-trabajos'], ['cobranzas'], ['gestiones'], ['acuerdos'], ['pagos'], ['agenda'], ['panel']]) {
        qc.invalidateQueries({ queryKey })
      }
    },
  })
  const r = deshacer.data
  return (
    <div className="modal-fondo" {...cierreDeFondo(alCerrar)}>
      <form className="modal" role="dialog" onClick={(e) => e.stopPropagation()}
        onSubmit={(e: FormEvent) => { e.preventDefault(); deshacer.mutate() }}>
        <BotonCerrar alCerrar={alCerrar} />
        <h3>Deshacer carga</h3>
        <p><strong>{carga.archivo || 'Sin nombre'}</strong> <span className="suave">· {carga.tipo_nombre} · {carga.creado_at ? fechaHoraLegible(carga.creado_at) : ''}</span></p>
        {r ? (
          <>
            <div className="alerta-exito">
              Listo: {n(r.deshechas)} {carga.tipo === 'carga_cobranzas' ? 'cobranza(s) eliminada(s)' : carga.tipo === 'carga_gestiones' ? 'gestión(es) borrada(s)'
                : carga.tipo === 'carga_pagos' ? 'pago(s) anulado(s)' : 'acuerdo(s) anulado(s)'}
              {r.pagos_anulados && carga.tipo !== 'carga_pagos' ? ` y ${n(r.pagos_anulados)} pago(s) anulado(s)` : ''}.
              {r.conservadas > 0 && ` Se conservaron ${n(r.conservadas)}${r.detalle_conservadas ? ` (${r.detalle_conservadas})` : ''}.`}
              {r.actualizadas_sin_revertir ? ` Las ${n(r.actualizadas_sin_revertir)} cuentas que la carga actualizó no se revierten.` : ''}
            </div>
            <div className="fila"><button type="button" className="btn btn-primario" onClick={alCerrar}>Cerrar</button></div>
          </>
        ) : (
          <>
            <p className="suave">{QUE_PASA[carga.tipo]}</p>
            <label>
              ¿Por qué se deshace? *
              <textarea rows={2} required minLength={3} maxLength={500} value={motivo} autoFocus
                placeholder="Ej.: la planilla traía los montos de otro mes" onChange={(e) => setMotivo(e.target.value)} />
            </label>
            {deshacer.error && <div className="alerta-error">{mensajeDeError(deshacer.error)}</div>}
            <div className="fila">
              <button className="btn btn-peligro" disabled={deshacer.isPending || motivo.trim().length < 3}>
                {deshacer.isPending ? 'Deshaciendo…' : 'Sí, deshacer la carga'}
              </button>
              <button type="button" className="btn btn-secundario" onClick={alCerrar}>Cancelar</button>
            </div>
          </>
        )}
      </form>
    </div>
  )
}
