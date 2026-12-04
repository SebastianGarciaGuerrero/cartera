import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError } from '../api/client'
import type { Gestion, GestionVersion, TipoGestion } from '../api/tipos'
import { useAuth } from '../auth'
import { BotonCerrar, cierreDeFondo, fechaHoraLegible, fechaLegible, fechaLocal } from './utiles'
import { TIPOS_AUTOMATICOS } from './RegistrarGestion'
import { useConfirmacion } from './ConfirmarGestion'
import { PagoModal } from './DetallePago'

// Historial de gestiones (de la más reciente a la más antigua) en una caja
// de alto fijo con su propio scroll, para que no estire la pantalla.
// Cada uno puede editar sus gestiones (fecha, tipo, texto, próximo
// contacto); quien tiene el permiso "gestiones_editar", también las de
// otros y las que deja el sistema. Una gestión editada muestra "editado" en
// gris, como en WhatsApp: al pulsarlo se ven la original y cada versión.

/** Las que deja el sistema (acuerdo, pago, cambios…): solo las corrige quien tiene el permiso. */
const deSistema = (codigo: string | null | undefined) => TIPOS_AUTOMATICOS.has(codigo ?? '') && codigo !== 'promesa_pago'

export default function LineaTiempo({ gestiones, cobranzas }: {
  gestiones: Gestion[] | undefined
  /** En la ficha del deudor: N° de cada cobranza, para enlazar cada gestión a la suya. */
  cobranzas?: Map<string, number>
}) {
  const { usuario, puede } = useAuth()
  const [editando, setEditando] = useState<string | null>(null)
  const [versiones, setVersiones] = useState<Gestion | null>(null)
  const [pago, setPago] = useState<string | null>(null)
  const { data: tipos } = useQuery({
    queryKey: ['tipos-gestion'],
    queryFn: async () => (await api.get<TipoGestion[]>('/gestiones/tipos')).data,
  })
  const tipo = (id: number | null) => tipos?.find((t) => t.id === id)
  // Las que deben saltar a la vista al recorrer el historial.
  const destacada = (id: number | null) => ['acuerdo', 'pagado', 'abono'].includes(tipo(id)?.codigo ?? '')
  const qc = useQueryClient()
  const { pedir, modal } = useConfirmacion()
  const borrar = (g: Gestion) => pedir({
    titulo: 'Borrar gestión cargada en bloque',
    detalle: 'Se borra del historial. Solo se pueden borrar las gestiones de una carga masiva que nadie haya editado.',
    gestion: g.descripcion,
    confirmar: 'Sí, borrar',
    accion: async () => {
      await api.delete(`/gestiones/${g.id}`)
      qc.invalidateQueries({ queryKey: ['gestiones'] })
    },
  })
  const puedeEditar = (g: Gestion) => puede('gestiones_editar')
    || (g.usuario_id === usuario?.id && !deSistema(tipo(g.tipo_id)?.codigo))

  return (
    <>
      <ul className="linea-tiempo linea-tiempo-scroll">
        {gestiones?.map((g) => (
          <li key={g.id} className={g.pago_anulado_at || g.acuerdo_renegociado || g.acuerdo_corregido ? 'gestion-anulada' : destacada(g.tipo_id) ? 'gestion-destacada' : ''}>
            {editando === g.id ? (
              <EditarGestion gestion={g} tipos={tipos ?? []} alTerminar={() => setEditando(null)} />
            ) : (
              <>
                <div className="gestion-cabecera">
                  <span className="gestion-tipo">
                    {g.pago_anulado_at ? 'Abono anulado' : g.acuerdo_renegociado ? 'Acuerdo renegociado' : g.acuerdo_corregido ? 'Acuerdo corregido' : tipo(g.tipo_id)?.nombre ?? 'Gestión'}
                    {cobranzas?.has(g.cobranza_id) && (
                      <Link className="gestion-cobranza" to={`/cobranzas/${g.cobranza_id}`}>N° {cobranzas.get(g.cobranza_id)}</Link>
                    )}
                  </span>
                  <span className="suave gestion-meta">
                    {g.es_masivo ? (
                      <span className="gestion-usuario gestion-masiva"
                        title={`Gestión cargada en bloque${g.subido_por_nombre ? ` por ${g.subido_por_nombre}` : ''}`}>
                        <span className="tag-masivo">Masivo</span>
                        <small>{g.subido_por_nombre ?? g.usuario_nombre}
                          {g.subido_por_nombre && g.usuario_nombre && g.usuario_nombre !== g.subido_por_nombre && ` · hecha por ${g.usuario_nombre}`}</small>
                      </span>
                    ) : g.usuario_nombre && (
                      <span className="gestion-usuario">{g.usuario_nombre}</span>
                    )}
                    {fechaHoraLegible(g.fecha_gestion)}
                    {(g.ediciones ?? 0) > 0 && (
                      <button type="button" className="gestion-editada" onClick={() => setVersiones(g)}
                        title={`Editada${g.editada_por_nombre ? ` por ${g.editada_por_nombre}` : ''}${g.editada_at ? ` el ${fechaHoraLegible(g.editada_at)}` : ''}. Ver la anterior.`}>
                        editado
                      </button>
                    )}
                    {g.pago_id && (
                      <button type="button" className="gestion-editar siempre" onClick={() => setPago(g.pago_id!)}>
                        {g.pago_anulado_at ? 'Ver pago' : 'Ver o corregir pago'}
                      </button>
                    )}
                    {puedeEditar(g) && !g.pago_id && (
                      <button type="button" className="gestion-editar" onClick={() => setEditando(g.id)}
                        aria-label="Editar esta gestión">
                        Editar
                      </button>
                    )}
                    {g.es_masivo && !(g.ediciones ?? 0) && puede('gestiones_eliminar') && (
                      <button type="button" className="gestion-editar" onClick={() => borrar(g)}
                        aria-label="Borrar esta gestión cargada en bloque">
                        Borrar
                      </button>
                    )}
                  </span>
                </div>
                {g.pago_anulado_at && (
                  <div className="motivo-anulacion">Motivo: {g.pago_motivo_anulacion ?? 'sin indicar'}</div>
                )}
                {g.acuerdo_corregido && !g.acuerdo_renegociado && (
                  <div className="motivo-anulacion">Ya no corre: tenía un error y se corrigió.</div>
                )}
                {g.acuerdo_renegociado && (
                  <div className="motivo-anulacion">Quedó sin efecto{g.acuerdo_motivo ? `: ${g.acuerdo_motivo}` : ''}</div>
                )}
                <p>{g.descripcion}</p>
                {g.fecha_proximo_contacto && (
                  <div className="proximo-aviso">Próximo contacto: {fechaLegible(g.fecha_proximo_contacto)}</div>
                )}
              </>
            )}
          </li>
        ))}
        {gestiones?.length === 0 && <li className="vacio">Aún no hay gestiones registradas.</li>}
      </ul>
      {modal}
      {pago && <PagoModal pagoId={pago} alCerrar={() => setPago(null)} />}
      {versiones && <VersionesGestion gestion={versiones} alCerrar={() => setVersiones(null)} />}
    </>
  )
}

/** ISO con zona → "2026-11-30T15:20" (hora local, para <input type="datetime-local">). */
function aHoraLocal(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${fechaLocal(d)}T${p(d.getHours())}:${p(d.getMinutes())}`
}

function EditarGestion({ gestion, tipos, alTerminar }: {
  gestion: Gestion
  tipos: TipoGestion[]
  alTerminar: () => void
}) {
  const qc = useQueryClient()
  const original = {
    fecha: aHoraLocal(gestion.fecha_gestion),
    tipo: gestion.tipo_id,
    texto: gestion.descripcion,
    proximo: gestion.fecha_proximo_contacto ?? '',
  }
  const [fecha, setFecha] = useState(original.fecha)
  const [tipoId, setTipoId] = useState<number | null>(original.tipo)
  const [texto, setTexto] = useState(original.texto)
  const [proximo, setProximo] = useState(original.proximo)
  const [error, setError] = useState('')
  const actual = tipos.find((t) => t.id === gestion.tipo_id)
  // El tipo que puso el sistema (acuerdo, pago, promesa…) no se cambia.
  const tipoFijo = TIPOS_AUTOMATICOS.has(actual?.codigo ?? '')
  const opciones = tipos.filter((t) => (t.activo && !TIPOS_AUTOMATICOS.has(t.codigo ?? '')) || t.id === gestion.tipo_id)
  const ahora = aHoraLocal(new Date().toISOString())

  const guardar = useMutation({
    mutationFn: async () => {
      const cambios: Record<string, unknown> = {}
      if (fecha !== original.fecha) cambios.fecha_gestion = new Date(fecha).toISOString()
      if (tipoId !== original.tipo) cambios.tipo_id = tipoId
      if (texto.trim() !== original.texto) cambios.descripcion = texto.trim()
      if (proximo !== original.proximo) cambios.fecha_proximo_contacto = proximo || null
      if (Object.keys(cambios).length === 0) return false
      await api.put(`/gestiones/${gestion.id}`, cambios)
      return true
    },
    onSuccess: (cambio) => {
      if (cambio) {
        qc.invalidateQueries({ queryKey: ['gestiones'] })
        qc.invalidateQueries({ queryKey: ['versiones-gestion', gestion.id] })
        for (const queryKey of [['agenda'], ['agenda-hoy'], ['avisos'], ['seguimiento']]) qc.invalidateQueries({ queryKey })
      }
      alTerminar()
    },
    onError: (e) => setError(mensajeDeError(e)),
  })

  function enviar(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (!texto.trim()) { setError('Escribe qué pasó en la gestión.'); return }
    if (!fecha) { setError('Indica la fecha y hora de la gestión.'); return }
    guardar.mutate()
  }

  return (
    <form className="editar-gestion" onSubmit={enviar}>
      <div className="fila">
        <label>
          Fecha y hora
          <input type="datetime-local" value={fecha} max={ahora} required onChange={(e) => setFecha(e.target.value)} />
        </label>
        <label>
          Tipo
          {tipoFijo ? (
            <input value={actual?.nombre ?? ''} disabled title="Lo puso el sistema: no se cambia" />
          ) : (
            <select value={tipoId ?? ''} onChange={(e) => setTipoId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Gestión</option>
              {opciones.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
            </select>
          )}
        </label>
        <label>
          Próximo contacto
          <span className="con-boton">
            <input type="date" value={proximo} onChange={(e) => setProximo(e.target.value)} />
            {proximo && <button type="button" className="btn-texto" onClick={() => setProximo('')}>Quitar</button>}
          </span>
        </label>
      </div>
      <textarea className="texto-gestion" rows={4} value={texto} onChange={(e) => setTexto(e.target.value)} required
        aria-label="Qué pasó" onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit() }
          if (e.key === 'Escape') alTerminar()
        }} />
      {error && <div className="alerta-error">{error}</div>}
      <div className="acciones-fila">
        <button className="btn btn-chico btn-primario" disabled={guardar.isPending}>
          {guardar.isPending ? 'Guardando…' : 'Guardar cambios'}
        </button>
        <button type="button" className="btn btn-chico btn-secundario" onClick={alTerminar} disabled={guardar.isPending}>
          Cancelar
        </button>
      </div>
      <p className="nota">La versión anterior queda guardada y la gestión se verá como "editado".</p>
    </form>
  )
}

function VersionesGestion({ gestion, alCerrar }: { gestion: Gestion; alCerrar: () => void }) {
  const { data: versiones, isLoading, isError } = useQuery({
    queryKey: ['versiones-gestion', gestion.id],
    queryFn: async () => (await api.get<GestionVersion[]>(`/gestiones/${gestion.id}/versiones`)).data,
  })

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') alCerrar() }
    document.addEventListener('keydown', tecla)
    return () => document.removeEventListener('keydown', tecla)
  }, [alCerrar])

  return (
    <div className="modal-fondo" {...cierreDeFondo(alCerrar)}>
      <div className="modal modal-versiones" role="dialog" aria-modal="true" aria-labelledby="versiones-titulo"
        onClick={(e) => e.stopPropagation()}><BotonCerrar alCerrar={alCerrar} />
        <h3 id="versiones-titulo">Historial de la gestión</h3>
        <p className="suave">Registrada por {gestion.usuario_nombre ?? '—'}. Se editó {gestion.ediciones} {gestion.ediciones === 1 ? 'vez' : 'veces'}; de la más nueva a la original.</p>
        {isLoading && <p className="suave">Cargando…</p>}
        {isError && <div className="alerta-error">No se pudo cargar el historial.</div>}
        <ol className="versiones">
          {[...(versiones ?? [])].reverse().map((v) => (
            <li key={v.version} className={v.actual ? 'version-actual' : ''}>
              <div className="version-cabecera">
                <strong>{v.actual ? 'Actual' : v.version === 0 ? 'Original' : `Edición ${v.version}`}</strong>
                <span className="suave">
                  {v.version === 0 ? 'escrita' : 'editada'} por {v.escrita_por ?? '—'}
                  {v.escrita_at && ` el ${fechaHoraLegible(v.escrita_at)}`}
                </span>
              </div>
              <div className="suave">
                {v.tipo_nombre ?? 'Gestión'} · {fechaHoraLegible(v.fecha_gestion)}
                {v.fecha_proximo_contacto && ` · próximo contacto ${fechaLegible(v.fecha_proximo_contacto)}`}
              </div>
              <p>{v.descripcion}</p>
            </li>
          ))}
        </ol>
        <div className="acciones-fila">
          <button type="button" className="btn btn-secundario" onClick={alCerrar}>Cerrar</button>
        </div>
      </div>
    </div>
  )
}
