import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import type { ReporteUsuario } from '../api/tipos'
import { Plata, fechaLocal } from '../componentes/utiles'

// Equipo (admin): una tarjeta por persona, todas del mismo alto, con lo
// importante primero. "Ver más" abre su página con el detalle y el informe en Word.

export default function Equipo() {
  const hoy = new Date()
  const [desde, setDesde] = useState(fechaLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 1)))
  const [hasta, setHasta] = useState(fechaLocal())

  const { data: reporte, isLoading } = useQuery({
    queryKey: ['reporte-equipo', desde, hasta],
    queryFn: async () => (await api.get<ReporteUsuario[]>('/reportes/equipo', {
      params: { desde: desde || undefined, hasta: hasta || undefined },
    })).data,
  })
  const ordenados = [...(reporte ?? [])].sort((a, b) =>
    Number(b.activo) - Number(a.activo) || b.gestiones_total - a.gestiones_total)

  return (
    <div className="pagina-ancha">
      <header className="pagina-cabecera">
        <h1>Equipo</h1>
      </header>

      <div className="filtros">
        <label>Desde <input type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
        <label>Hasta <input type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></label>
      </div>

      {isLoading ? (
        <div className="pantalla-carga">Cargando reporte…</div>
      ) : (
        <div className="equipo-tarjetas">
          {ordenados.map((u) => (
            <section className={`tarjeta equipo-tarjeta${u.activo ? '' : ' inactiva'}`} key={u.usuario_id}>
              <header>
                <h2>{u.nombre}</h2>
                {!u.activo && <span className="etiqueta etiqueta-archivada">inactivo</span>}
              </header>
              <div className="equipo-cifras">
                <div><span>Gestiones</span><strong>{u.gestiones_total.toLocaleString('es-CL')}</strong></div>
                <div><span>Recuperado</span><strong><Plata valor={u.recuperado_cartera ?? 0} /></strong></div>
                <div>
                  <span>Contactados</span>
                  <strong>{u.deudores_contactados ?? 0}</strong>
                  {u.tasa_contacto != null && <small>{u.tasa_contacto} % de contacto</small>}
                </div>
                <div>
                  <span>Sin gestión</span>
                  <strong className={(u.sin_gestion ?? 0) > 0 ? 'texto-rojo' : ''}>{u.sin_gestion ?? 0}</strong>
                  <small>de {u.cartera_asignada ?? 0} asignadas</small>
                </div>
              </div>
              <p className="suave equipo-resumen">
                {u.promesas ?? 0} promesas · {u.acuerdos_creados} acuerdos · {u.pagos_ingresados} pagos ingresados
              </p>
              <Link className="btn btn-secundario equipo-ver-mas"
                to={`/equipo/${u.usuario_id}?desde=${desde}&hasta=${hasta}`}>
                Ver más
              </Link>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
