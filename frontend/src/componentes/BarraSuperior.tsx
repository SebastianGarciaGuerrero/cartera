import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import type { Avisos as DatosAvisos, Cobranza, ItemAgenda } from '../api/tipos'
import { useAuth } from '../auth'
import Avisos from './Avisos'
import { BotonCerrar, EtiquetaEstado, Plata, cierreDeFondo, enDias, fechaLocal, nombreRol } from './utiles'
import { useInstalacion } from '../instalar'
import { ESTILO_TIPO } from '../paginas/Agenda'

// Barra de arriba: buscador de casos, la semana de la persona (sus
// pendientes día por día, se actualiza sola al registrar gestiones), los
// avisos y su perfil. El menú de módulos sigue en la barra lateral.

const DIAS_CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']

/** Cierra un panel al hacer clic fuera o con Escape. */
function usePanel() {
  const [abierto, setAbierto] = useState(false)
  const caja = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!abierto) return
    const fuera = (e: MouseEvent) => { if (!caja.current?.contains(e.target as Node)) setAbierto(false) }
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') setAbierto(false) }
    document.addEventListener('mousedown', fuera)
    document.addEventListener('keydown', tecla)
    return () => { document.removeEventListener('mousedown', fuera); document.removeEventListener('keydown', tecla) }
  }, [abierto])
  return { abierto, setAbierto, caja }
}

export default function BarraSuperior({ avisos }: { avisos: DatosAvisos | undefined }) {
  return (
    <header className="barra-superior">
      <BuscadorGlobal />
      <div className="barra-superior-derecha">
        <MiSemana />
        <Avisos datos={avisos} />
        <MenuPerfil />
      </div>
    </header>
  )
}

/** Marca la parte del texto que coincide con lo buscado (sin distinguir mayúsculas). */
function Resaltado({ texto, q }: { texto: string; q: string }) {
  const i = q ? texto.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (i < 0) return <>{texto}</>
  return <>{texto.slice(0, i)}<mark>{texto.slice(i, i + q.length)}</mark>{texto.slice(i + q.length)}</>
}

function BuscadorGlobal() {
  const navegar = useNavigate()
  const { etiqueta } = useAuth()
  const [q, setQ] = useState('')
  const [buscado, setBuscado] = useState('')
  const [activo, setActivo] = useState(0)
  const { abierto, setAbierto, caja } = usePanel()

  useEffect(() => {
    const t = window.setTimeout(() => setBuscado(q.trim()), 200)
    return () => window.clearTimeout(t)
  }, [q])

  const { data, isFetching } = useQuery({
    queryKey: ['buscar-global', buscado],
    enabled: buscado.length >= 2,
    queryFn: async () => (await api.get<Cobranza[]>('/cobranzas/buscar', { params: { q: buscado, limit: 8 } })).data,
  })
  useEffect(() => setActivo(0), [data])

  function ir(id: string) {
    setAbierto(false); setQ('')
    navegar(`/cobranzas/${id}`)
  }

  function teclas(e: React.KeyboardEvent) {
    if (!data?.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActivo((a) => Math.min(a + 1, data.length - 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActivo((a) => Math.max(a - 1, 0)) }
    if (e.key === 'Enter') ir(data[activo].id)
  }

  // Lo buscado, como se guarda el RUT (sin puntos), para marcarlo.
  const qRut = buscado.replace(/\./g, '')
  return (
    <div className="buscador-global" ref={caja}>
      <input type="search" value={q}
        placeholder={`Buscar por N° de cobranza, ${etiqueta('id_externo', 'ID cliente')}, RUT, nombre, teléfono, correo…`}
        aria-label="Buscar casos" aria-expanded={abierto} aria-controls="buscador-resultados"
        onFocus={() => setAbierto(true)} onKeyDown={teclas}
        onChange={(e) => { setQ(e.target.value); setAbierto(true) }} />
      {abierto && buscado.length >= 2 && (
        <div className="buscador-resultados" id="buscador-resultados" role="listbox">
          {isFetching && !data ? <p className="suave">Buscando…</p> : data?.length === 0 ? (
            <p className="suave">Sin resultados para «{buscado}».</p>
          ) : data?.map((c, i) => (
            <button key={c.id} role="option" aria-selected={i === activo} className={i === activo ? 'activo' : ''}
              onMouseEnter={() => setActivo(i)} onClick={() => ir(c.id)}>
              <span className="buscador-linea">
                <strong className="mono">N° <Resaltado texto={String(c.numero)} q={buscado} /></strong>
                {c.id_externo && <span className="buscador-id mono"><span className="buscador-id-etiqueta">ID</span> <Resaltado texto={c.id_externo} q={buscado} /></span>}
                <span><Resaltado texto={c.deudor_nombre ?? ''} q={buscado} /></span>
              </span>
              <span className="suave">
                <span className="mono"><Resaltado texto={c.deudor_rut ?? ''} q={qRut} /></span> · {c.cliente_nombre}
                {c.coincide && <span className="coincide"><Resaltado texto={c.coincide} q={buscado} /></span>}
              </span>
              <span className="buscador-derecha"><Plata valor={c.monto_actual} /> <EtiquetaEstado estado={c.estado} /></span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function MiSemana() {
  const { abierto, setAbierto, caja } = usePanel()
  const hoy = fechaLocal()
  const hasta = enDias(6)
  const { data: items } = useQuery({
    queryKey: ['agenda', 'semana', hoy],
    queryFn: async () => (await api.get<ItemAgenda[]>('/agenda', { params: { desde: hoy, hasta } })).data,
    refetchInterval: 5 * 60 * 1000,
  })
  const dias = useMemo(() => Array.from({ length: 7 }, (_, i) => enDias(i)), [])
  const [elegido, setElegido] = useState(hoy)
  const porDia = useMemo(() => {
    const m = new Map<string, ItemAgenda[]>()
    for (const i of items ?? []) m.set(i.fecha, [...(m.get(i.fecha) ?? []), i])
    return m
  }, [items])
  const lista = porDia.get(elegido) ?? []

  return (
    <div className="mi-semana" ref={caja}>
      <button className="barra-boton" aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
        <span>Mi semana</span>
      </button>
      {abierto && (
        <div className="mi-semana-panel" role="dialog" aria-label="Mis pendientes de la semana">
          <div className="semana-dias">
            {dias.map((d) => {
              const [a, m, dd] = d.split('-').map(Number)
              const fecha = new Date(a, m - 1, dd)
              const n = porDia.get(d)?.length ?? 0
              return (
                <button key={d} className={`semana-dia${d === elegido ? ' elegido' : ''}${d === hoy ? ' hoy' : ''}`}
                  onClick={() => setElegido(d)}>
                  <span>{d === hoy ? 'Hoy' : DIAS_CORTOS[fecha.getDay()]}</span>
                  <strong>{dd}</strong>
                  <small>{n > 0 ? n : '·'}</small>
                </button>
              )
            })}
          </div>
          <ListaItems items={lista} vacio="Nada pendiente este día." alElegir={() => setAbierto(false)} />
          <div className="mi-semana-pie">
            <Link to="/agenda" onClick={() => setAbierto(false)}>Abrir la agenda completa</Link>
          </div>
        </div>
      )}
    </div>
  )
}

export function ListaItems({ items, vacio, alElegir }: { items: ItemAgenda[]; vacio: string; alElegir?: () => void }) {
  if (items.length === 0) return <p className="suave">{vacio}</p>
  return (
    <ul className="lista-pendientes">
      {items.map((i, n) => {
        const destino = i.causa_id ? `/judicial/causas/${i.causa_id}` : i.cobranza_id ? `/cobranzas/${i.cobranza_id}` : '/agenda'
        const contenido: ReactNode = (
          <>
            <span className="agenda-punto" style={{ background: ESTILO_TIPO[i.tipo].color }} aria-hidden="true" />
            <span className="lista-pendientes-texto">
              <span className={i.atrasado ? 'texto-rojo negrita' : 'negrita'}>{i.titulo}</span>
              <span className="suave">
                {ESTILO_TIPO[i.tipo].nombre}{i.hora && ` · ${i.hora.slice(0, 5)}`}
                {i.numero_cobranza && ` · N° ${i.numero_cobranza}`}
                {i.detalle && i.tipo !== 'contacto' && ` · ${i.detalle}`}
              </span>
            </span>
          </>
        )
        return <li key={n}><Link to={destino} onClick={alElegir}>{contenido}</Link></li>
      })}
    </ul>
  )
}

function MenuPerfil() {
  const { usuario, logout } = useAuth()
  const { abierto, setAbierto, caja } = usePanel()
  const { disponible, instalada, instalar } = useInstalacion()
  const [ayudaInstalar, setAyudaInstalar] = useState(false)
  if (!usuario) return null
  const iniciales = usuario.nombre.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('')
  return (
    <div className="menu-perfil" ref={caja}>
      <button className="barra-boton perfil-boton" aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
        <span className="avatar" aria-hidden="true">{iniciales}</span>
        <span className="perfil-texto">
          <strong>{usuario.nombre}</strong>
          <small>{nombreRol(usuario.rol)}</small>
        </span>
      </button>
      {abierto && (
        <div className="perfil-panel" role="menu">
          <div className="perfil-cabecera">
            <strong>{usuario.nombre}</strong>
            <span className="suave">{usuario.email}</span>
            <span className="suave">{usuario.organizacion.nombre}</span>
          </div>
          <NavLink to="/mi-cuenta" role="menuitem" onClick={() => setAbierto(false)}>Mi cuenta y seguridad</NavLink>
          <NavLink to="/seguimiento" role="menuitem" onClick={() => setAbierto(false)}>Mi seguimiento</NavLink>
          <NavLink to="/agenda" role="menuitem" onClick={() => setAbierto(false)}>Mi agenda</NavLink>
          {!instalada && (
            <button role="menuitem" className="perfil-instalar" onClick={async () => {
              setAbierto(false)
              if ((await instalar()) === 'manual') setAyudaInstalar(true)
            }}>
              <img src="/icono-192.png" alt="" width={18} height={18} />
              Descargar la app{disponible ? '' : '…'}
            </button>
          )}
          <button role="menuitem" onClick={() => logout()}>Cerrar sesión</button>
        </div>
      )}
      {ayudaInstalar && (
        <div className="modal-fondo" {...cierreDeFondo(() => setAyudaInstalar(false))}>
          <div className="modal" role="dialog" aria-label="Instalar la app"><BotonCerrar alCerrar={() => setAyudaInstalar(false)} />
            <h2>Instalar la Plataforma en tu computador</h2>
            <p>La app se instala desde el navegador y queda con su ícono en el escritorio y la barra de tareas, en su propia ventana.</p>
            <ul className="lista-ayuda">
              <li><strong>Chrome o Edge:</strong> en la barra de direcciones aparece un ícono de instalar (un monitor con una flecha). Haz clic y elige <em>Instalar</em>. También: menú ⋮ → <em>Transmitir, guardar y compartir</em> → <em>Instalar página como app</em>.</li>
              <li><strong>Safari (Mac):</strong> menú <em>Archivo</em> → <em>Agregar al Dock</em>.</li>
              <li><strong>Firefox:</strong> no permite instalar apps; usa Chrome o Edge.</li>
            </ul>
            <p className="nota">Si ya la instalaste, ábrela desde el ícono de la Plataforma en tu escritorio o menú inicio.</p>
            <div className="acciones-fila">
              <button className="btn btn-primario" onClick={() => setAyudaInstalar(false)}>Entendido</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
