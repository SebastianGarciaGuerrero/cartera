import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import type { ReporteUsuario } from '../api/tipos'
import { Plata, fechaLegible } from '../componentes/utiles'

// Informe por usuario (admin): gestiones (y de qué tipo), deudores gestionados
// y contactados, promesas, acuerdos, pagos, lo recuperado en su cartera, sus
// días y hora con más gestiones y las cuentas asignadas sin gestión.

export default function Equipo() {
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')

  const { data: reporte, isLoading } = useQuery({
    queryKey: ['reporte-equipo', desde, hasta],
    queryFn: async () => {
      const params: Record<string, string> = {}
      if (desde) params.desde = desde
      if (hasta) params.hasta = hasta
      return (await api.get<ReporteUsuario[]>('/reportes/equipo', { params })).data
    },
  })

  return (
    <>
      <header className="pagina-cabecera">
        <h1>Equipo</h1>
      </header>

      <div className="filtros">
        <label>
          Desde
          <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} />
        </label>
        <label>
          Hasta
          <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} />
        </label>
      </div>

      {isLoading ? (
        <div className="pantalla-carga">Cargando reporte…</div>
      ) : (
        <div className="equipo-grilla">
          {reporte?.map((u) => (
            <section className="tarjeta" key={u.usuario_id}>
              <h2>
                {u.nombre}
                {!u.activo && <span className="etiqueta etiqueta-archivada">inactivo</span>}
              </h2>
              <dl className="datos">
                <dt>Gestiones</dt>
                <dd className="negrita">{u.gestiones_total}</dd>
                <dt>Deudores gestionados</dt>
                <dd>{u.deudores_gestionados ?? 0}</dd>
                <dt>Deudores contactados</dt>
                <dd>{u.deudores_contactados ?? 0}
                  {u.tasa_contacto != null && <span className="suave"> · contacto en el {u.tasa_contacto} % de los intentos</span>}</dd>
                <dt>Promesas de pago</dt>
                <dd>{u.promesas ?? 0}</dd>
                <dt>Acuerdos creados</dt>
                <dd>{u.acuerdos_creados}</dd>
                <dt>Pagos ingresados</dt>
                <dd>{u.pagos_ingresados} · <Plata valor={u.monto_pagos} /></dd>
                <dt>Recuperado en su cartera</dt>
                <dd className="negrita"><Plata valor={u.recuperado_cartera ?? '0'} /></dd>
                {(u.cartera_asignada ?? 0) > 0 && (
                  <>
                    <dt>Cartera asignada</dt>
                    <dd>{u.cartera_asignada} abiertas
                      {(u.sin_gestion ?? 0) > 0 && <span className="texto-rojo"> · {u.sin_gestion} sin gestión en el período</span>}</dd>
                  </>
                )}
                {u.dias_top && u.dias_top.length > 0 && (
                  <>
                    <dt>Días con más gestiones</dt>
                    <dd>{u.dias_top.map((d) => `${fechaLegible(d.fecha)} (${d.gestiones})`).join(' · ')}</dd>
                  </>
                )}
                {u.hora_pico != null && (
                  <>
                    <dt>Hora con más gestiones</dt>
                    <dd>{u.hora_pico}:00 a {u.hora_pico + 1}:00</dd>
                  </>
                )}
              </dl>
              {Object.keys(u.gestiones_por_tipo).length > 0 && (
                <>
                  <h2 className="separado">Por tipo de gestión</h2>
                  <ul className="lista-tipos">
                    {Object.entries(u.gestiones_por_tipo)
                      .sort(([, a], [, b]) => b - a)
                      .map(([tipo, n]) => (
                        <li key={tipo}>
                          <span>{tipo}</span>
                          <span className="mono negrita">{n}</span>
                        </li>
                      ))}
                  </ul>
                </>
              )}
            </section>
          ))}
        </div>
      )}
    </>
  )
}
