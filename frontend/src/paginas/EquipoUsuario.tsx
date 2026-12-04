import { useParams, useSearchParams } from 'react-router-dom'
import Volver from '../componentes/Volver'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, descargarArchivo, mensajeDeError } from '../api/client'
import { Plata, fechaLegible, fechaLocal } from '../componentes/utiles'

// Detalle de una persona del equipo (admin): cifras del período, comparación
// con el período anterior, gráficos simples y todas sus gestiones. Descarga
// el informe en Word (resumen con gráficos y luego las gestiones numeradas).

interface Detalle {
  usuario: { id: string; nombre: string; email: string; rol: string; activo: boolean }
  desde: string
  hasta: string
  gestiones: number
  por_tipo: Record<string, number>
  dias_trabajados: number
  promedio_diario: number
  dias_top: { fecha: string; gestiones: number }[]
  hora_pico: number | null
  deudores_gestionados: number
  deudores_contactados: number
  tasa_contacto: number | null
  promesas: number
  acuerdos: number
  pagos_ingresados: number
  monto_ingresado: number
  recuperado: number
  pagos_cartera?: number
  para_cliente: number
  para_estudio: number
  recuperado_por_semana: Record<string, number>
  cartera_asignada: number
  cargas_masivas: number
  gestiones_masivas: number
  sin_gestion: number
  lista: { fecha: string; numero: number; deudor: string; tipo: string; descripcion: string }[]
  comparacion: {
    desde: string; hasta: string; lectura: string[]
    filas: { clave: string; nombre: string; actual: number; anterior: number; variacion: number | null }[]
  }
}

const EN_PESOS = new Set(['recuperado', 'para_estudio'])

export default function EquipoUsuario() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const hoy = new Date()
  const [desde, setDesde] = useState(params.get('desde') || fechaLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 1)))
  const [hasta, setHasta] = useState(params.get('hasta') || fechaLocal())
  const [bajando, setBajando] = useState(false)
  const [error, setError] = useState('')

  const { data: d, isLoading, isError } = useQuery({
    queryKey: ['reporte-usuario', id, desde, hasta],
    queryFn: async () => (await api.get<Detalle>(`/reportes/usuario/${id}`, { params: { desde, hasta } })).data,
    placeholderData: (previo) => previo,
  })

  async function descargar() {
    setBajando(true); setError('')
    try {
      await descargarArchivo(`/reportes/usuario/${id}/informe`, { desde, hasta })
    } catch (e) {
      setError(mensajeDeError(e))
    } finally {
      setBajando(false)
    }
  }

  if (isError) return <div className="alerta-error">No se pudo cargar el detalle.</div>
  if (isLoading || !d) return <div className="pantalla-carga">Cargando…</div>

  const tipos = Object.entries(d.por_tipo)
  const maxTipo = Math.max(1, ...tipos.map(([, n]) => n))
  const semanas = Object.entries(d.recuperado_por_semana)
  const maxSemana = Math.max(1, ...semanas.map(([, n]) => n))
  const valor = (clave: string, v: number) => EN_PESOS.has(clave) ? <Plata valor={v} />
    : clave === 'tasa_contacto' ? `${v} %` : v.toLocaleString('es-CL')

  return (
    <div className="pagina-ancha">
      <Volver a="/equipo" nombre="Equipo" />
      <header className="pagina-cabecera equipo-usuario-cabecera">
        <div>
          <h1>{d.usuario.nombre}</h1>
          <p className="suave">{d.usuario.email}{!d.usuario.activo && ' · inactivo'}</p>
        </div>
        <button className="btn btn-primario" disabled={bajando} onClick={descargar}>
          {bajando ? 'Preparando…' : 'Descargar informe'}
        </button>
      </header>
      {error && <div className="alerta-error">{error}</div>}

      <div className="filtros">
        <label>Desde <input type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
        <label>Hasta <input type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></label>
        <span className="suave">Se compara con el {fechaLegible(d.comparacion.desde)} al {fechaLegible(d.comparacion.hasta)}</span>
      </div>

      <div className="equipo-kpis">
        {d.comparacion.filas.map((f) => (
          <div className="tarjeta kpi" key={f.clave}>
            <span>{f.nombre}</span>
            <strong>{valor(f.clave, f.actual)}</strong>
            <small className={f.variacion == null ? 'suave' : f.variacion >= 0 ? 'texto-verde' : 'texto-rojo'}>
              {f.variacion == null ? `antes ${f.anterior.toLocaleString('es-CL')}` : `${f.variacion >= 0 ? '▲' : '▼'} ${Math.abs(f.variacion)} % vs. período anterior`}
            </small>
          </div>
        ))}
      </div>

      <div className="ficha-grilla">
        <section className="tarjeta">
          <h2>Lectura del período</h2>
          <ul className="lista-lectura">{d.comparacion.lectura.map((l) => <li key={l}>{l}</li>)}</ul>
          <dl className="datos separado">
            <dt>Recuperado en su cartera</dt><dd className="negrita"><Plata valor={d.recuperado} /> <span className="suave">({d.pagos_cartera ?? 0} pagos)</span></dd>
            <dt>Para el cliente</dt><dd><Plata valor={d.para_cliente} /> <span className="suave">capital + intereses</span></dd>
            <dt>Para el estudio</dt><dd><Plata valor={d.para_estudio} /> <span className="suave">honorarios</span></dd>
            <dt>Pagos que ingresó</dt><dd>{d.pagos_ingresados} · <Plata valor={d.monto_ingresado} /></dd>
            <dt>Deudores gestionados</dt><dd>{d.deudores_gestionados}</dd>
            <dt>Días trabajados</dt><dd>{d.dias_trabajados} · {d.promedio_diario} gestiones por día</dd>
            <dt>Cargas masivas</dt><dd>{d.cargas_masivas} {d.cargas_masivas === 1 ? 'carga' : 'cargas'} · {d.gestiones_masivas.toLocaleString('es-CL')} gestiones masivas <span className="suave">(no suman a sus gestiones)</span></dd>
            <dt>Cartera asignada</dt><dd>{d.cartera_asignada} abiertas{d.sin_gestion > 0 && <span className="texto-rojo"> · {d.sin_gestion} sin gestión</span>}</dd>
            {d.dias_top.length > 0 && <><dt>Días con más gestiones</dt><dd>{d.dias_top.map((x) => `${fechaLegible(x.fecha)} (${x.gestiones})`).join(' · ')}</dd></>}
            {d.hora_pico != null && <><dt>Hora con más gestiones</dt><dd>{d.hora_pico}:00 a {d.hora_pico + 1}:00</dd></>}
          </dl>
        </section>
        <section className="tarjeta">
          <h2>Gestiones por tipo</h2>
          {tipos.length === 0 ? <p className="suave">Sin gestiones en el período.</p> : (
            <ul className="barras">
              {tipos.map(([nombre, n]) => (
                <li key={nombre}><span>{nombre}</span><span className="barra"><span style={{ width: `${(100 * n) / maxTipo}%` }} /></span><strong>{n}</strong></li>
              ))}
            </ul>
          )}
          <h2 className="separado">Recuperado por semana</h2>
          {semanas.length === 0 ? <p className="suave">Sin pagos en su cartera en el período.</p> : (
            <ul className="barras">
              {semanas.map(([semana, n]) => (
                <li key={semana}><span>Semana del {fechaLegible(semana)}</span><span className="barra"><span style={{ width: `${(100 * n) / maxSemana}%` }} /></span><strong><Plata valor={n} /></strong></li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="tarjeta separado">
        <h2>Gestiones del período ({d.lista.length})</h2>
        {d.lista.length === 0 ? <p className="suave">No registró gestiones en el período.</p> : (
          <div className="tabla-desplazable">
            <table className="tabla">
              <thead><tr><th>N°</th><th>Fecha</th><th>Cobranza</th><th>Deudor</th><th>Tipo</th><th>Gestión</th></tr></thead>
              <tbody>
                {d.lista.map((g, i) => (
                  <tr key={i}>
                    <td className="mono suave">{i + 1}</td>
                    <td className="mono">{g.fecha}</td>
                    <td className="mono">{g.numero}</td>
                    <td>{g.deudor}</td>
                    <td>{g.tipo}</td>
                    <td>{g.descripcion}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
