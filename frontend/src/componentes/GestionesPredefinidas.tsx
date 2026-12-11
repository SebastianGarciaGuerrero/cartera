import { useState } from 'react'
import type { FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, mensajeDeError } from '../api/client'
import type { GestionPredefinida, TipoGestion } from '../api/tipos'
import { BotonCerrar, cierreDeFondo } from './utiles'

// Gestiones predefinidas de cada cuenta: el menú bajo "¿Qué pasó?" y el cuadro
// para agregar, corregir y quitar las propias (nadie más las ve ni las cambia).
// La primera vez, el servidor le copia a cada uno las de siempre.

const CLAVE = ['predefinidas']

function usePredefinidas() {
  return useQuery({
    queryKey: CLAVE,
    staleTime: 5 * 60_000,
    queryFn: async () => (await api.get<GestionPredefinida[]>('/gestiones/predefinidas')).data,
  })
}

/** En el orden de la lista, agrupadas por su título ("Contacto", "Lo que dice el deudor"…). */
function porGrupo(lista: GestionPredefinida[]): [string, GestionPredefinida[]][] {
  const grupos = new Map<string, GestionPredefinida[]>()
  for (const p of lista) grupos.set(p.grupo, [...(grupos.get(p.grupo) ?? []), p])
  return [...grupos]
}

/** El menú "Gestión predefinida…" y, al lado, el botón para administrarlas. */
export function MenuPredefinidas({ tipos, textoActual, tipoActual, alElegir }: {
  /** Tipos que se pueden elegir a mano (sin los que deja el sistema solo). */
  tipos: TipoGestion[]
  /** Lo escrito en "¿Qué pasó?": al agregar una nueva, se parte de ahí. */
  textoActual: string
  tipoActual: number | null
  alElegir: (p: GestionPredefinida) => void
}) {
  const { data: lista } = usePredefinidas()
  const [abierto, setAbierto] = useState(false)
  return (
    <div className="predefinidas-fila">
      <select className="gestion-predefinida" value="" aria-label="Gestión predefinida"
        onChange={(e) => { const p = lista?.find((x) => x.id === e.target.value); if (p) alElegir(p) }}>
        <option value="">Gestión predefinida…</option>
        {porGrupo(lista ?? []).map(([grupo, items]) => (
          <optgroup key={grupo} label={grupo}>
            {items.map((p) => <option key={p.id} value={p.id}>{p.texto}</option>)}
          </optgroup>
        ))}
      </select>
      <button type="button" className="btn btn-chico btn-secundario" onClick={() => setAbierto(true)}
        title="Agregar, corregir o quitar tus gestiones predefinidas">
        Agregar o editar
      </button>
      {/* Fuera del formulario de la gestión (un form no va dentro de otro) */}
      {abierto && createPortal(
        <AdministrarPredefinidas lista={lista ?? []} tipos={tipos} textoActual={textoActual} tipoActual={tipoActual}
          alCerrar={() => setAbierto(false)} />,
        document.body,
      )}
    </div>
  )
}

interface Borrador { id: string | null; grupo: string; texto: string; descripcion: string; tipo_id: number | null; dias: string }

function AdministrarPredefinidas({ lista, tipos, textoActual, tipoActual, alCerrar }: {
  lista: GestionPredefinida[]
  tipos: TipoGestion[]
  textoActual: string
  tipoActual: number | null
  alCerrar: () => void
}) {
  const qc = useQueryClient()
  const [editando, setEditando] = useState<Borrador | null>(null)
  const [error, setError] = useState('')
  const grupos = [...new Set(lista.map((p) => p.grupo))]
  const nombreTipo = (id: number | null) => tipos.find((t) => t.id === id)?.nombre

  const guardar = useMutation({
    mutationFn: async (b: Borrador) => {
      const datos = { grupo: b.grupo.trim() || 'Mis gestiones', texto: b.texto.trim(), descripcion: b.descripcion.trim(),
        tipo_id: b.tipo_id, dias: Number(b.dias) || 0 }
      return b.id ? api.put(`/gestiones/predefinidas/${b.id}`, datos) : api.post('/gestiones/predefinidas', datos)
    },
    onSuccess: () => { setEditando(null); setError(''); qc.invalidateQueries({ queryKey: CLAVE }) },
    onError: (e) => setError(mensajeDeError(e)),
  })
  const quitar = useMutation({
    mutationFn: (id: string) => api.delete(`/gestiones/predefinidas/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: CLAVE }),
    onError: (e) => setError(mensajeDeError(e)),
  })

  function nueva() {
    setError('')
    const escrito = textoActual.trim()
    setEditando({ id: null, grupo: 'Mis gestiones',
      texto: escrito.length <= 80 ? escrito.replace(/[.;:]+$/, '') : '', descripcion: escrito,
      tipo_id: tipoActual, dias: '1' })
  }

  return (
    <div className="modal-fondo" {...cierreDeFondo(alCerrar)}>
      <div className="modal modal-ancho predefinidas-modal" role="dialog" aria-modal="true" aria-labelledby="predefinidas-titulo"
        onClick={(e) => e.stopPropagation()}><BotonCerrar alCerrar={alCerrar} />
        <h3 id="predefinidas-titulo">Mis gestiones predefinidas</h3>
        <p className="suave">Son solo tuyas: al elegir una se escribe su texto y quedan listos el tipo y el próximo contacto.</p>

        {editando ? (
          // stopPropagation: en React el envío sube por el portal hasta el formulario de la gestión y la registraría.
          <form className="predefinida-form" onSubmit={(e: FormEvent) => { e.preventDefault(); e.stopPropagation(); guardar.mutate(editando) }}>
            <label className="ancho">
              Nombre en el menú *
              <input value={editando.texto} onChange={(e) => setEditando({ ...editando, texto: e.target.value })}
                required minLength={2} maxLength={80} autoFocus placeholder="Ej.: Consulta por el detalle de su cuenta" />
            </label>
            <label className="ancho">
              Texto de la gestión *
              <textarea rows={3} value={editando.descripcion} required minLength={2} maxLength={1000}
                onChange={(e) => setEditando({ ...editando, descripcion: e.target.value })}
                placeholder="Lo que se escribe en «¿Qué pasó?»" />
            </label>
            <label>
              Tipo de gestión
              <select value={editando.tipo_id ?? ''}
                onChange={(e) => setEditando({ ...editando, tipo_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">El que esté elegido</option>
                {tipos.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
              </select>
            </label>
            <label>
              Próximo contacto
              <select value={editando.dias} onChange={(e) => setEditando({ ...editando, dias: e.target.value })}>
                <option value="0">Sin próximo contacto</option>
                {[1, 2, 3, 5, 7, 10, 15, 20, 30].map((n) => (
                  <option key={n} value={n}>En {n} día{n > 1 ? 's' : ''} hábil{n > 1 ? 'es' : ''}</option>
                ))}
                {!['0', '1', '2', '3', '5', '7', '10', '15', '20', '30'].includes(editando.dias) && (
                  <option value={editando.dias}>En {editando.dias} días hábiles</option>
                )}
              </select>
            </label>
            <label>
              Grupo en el menú
              <input value={editando.grupo} list="predefinidas-grupos" maxLength={40}
                onChange={(e) => setEditando({ ...editando, grupo: e.target.value })} placeholder="Mis gestiones" />
              <datalist id="predefinidas-grupos">{grupos.map((g) => <option key={g} value={g} />)}</datalist>
            </label>
            {error && <div className="alerta-error ancho">{error}</div>}
            <div className="acciones-fila ancho">
              <button className="btn btn-primario" disabled={guardar.isPending}>
                {guardar.isPending ? 'Guardando…' : editando.id ? 'Guardar cambios' : 'Agregar'}
              </button>
              <button type="button" className="btn btn-secundario" onClick={() => { setEditando(null); setError('') }}>Volver</button>
            </div>
          </form>
        ) : (
          <>
            <div className="acciones-fila">
              <button type="button" className="btn btn-primario" onClick={nueva}>+ Agregar predefinida</button>
            </div>
            {error && <div className="alerta-error">{error}</div>}
            {lista.length === 0 && <p className="suave">No tienes gestiones predefinidas. Agrega la primera.</p>}
            {porGrupo(lista).map(([grupo, items]) => (
              <section key={grupo} className="predefinidas-grupo">
                <h4>{grupo}</h4>
                <ul>
                  {items.map((p) => (
                    <li key={p.id}>
                      <div className="predefinida-texto">
                        <strong>{p.texto}</strong>
                        <span className="suave">{p.descripcion}</span>
                        <span className="predefinida-meta">
                          {[nombreTipo(p.tipo_id), p.dias > 0 ? `próximo en ${p.dias} día${p.dias > 1 ? 's' : ''} hábil${p.dias > 1 ? 'es' : ''}` : 'sin próximo contacto']
                            .filter(Boolean).join(' · ')}
                        </span>
                      </div>
                      <div className="predefinida-acciones">
                        <button type="button" className="btn btn-chico btn-secundario" onClick={() => {
                          setError('')
                          setEditando({ id: p.id, grupo: p.grupo, texto: p.texto, descripcion: p.descripcion,
                            tipo_id: p.tipo_id, dias: String(p.dias) })
                        }}>Editar</button>
                        <button type="button" className="btn btn-chico btn-secundario texto-rojo" disabled={quitar.isPending}
                          onClick={() => { if (confirm(`¿Quitar «${p.texto}» de tus gestiones predefinidas?`)) quitar.mutate(p.id) }}>
                          Quitar
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
