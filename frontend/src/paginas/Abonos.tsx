import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { useAuth } from '../auth'
import { EtiquetaEstado, fechaLegible, fechaLocal, nombreCuota, NOMBRE_FORMA, Plata, rutConPuntos } from '../componentes/utiles'
import { FormPago } from '../componentes/Finanzas'
import { ListaPagos, usePagos } from '../componentes/HistorialPagos'
import { PagoModal, RendicionPago } from '../componentes/DetallePago'
import type { PagoRegistrado } from '../componentes/Finanzas'
import type { Acuerdo, AcuerdoDetalle, Cobranza, CobranzaDetalle, Cuota, Pago } from '../api/tipos'

// Ingreso de abonos:
//  1. Buscar la cobranza (N°, ID del cliente, RUT o nombre del deudor).
//  2. Si tiene acuerdo vigente, elegir la cuota que se paga (por defecto la
//     más antigua pendiente); si no, abono libre.
//  3. Ingresar lo recibido: el desglose se arma solo (ver FormPago).
//  4. Queda un comprobante en pantalla con el nuevo saldo.

export default function Abonos() {
  const qc = useQueryClient()
  const { etiqueta } = useAuth()
  // Desde la ficha del deudor: ?cobranza=<id> abre esa cobranza; ?q= deja la búsqueda hecha.
  const [params, setParams] = useSearchParams()
  const verTodos = params.get('ver') === 'todos'
  const [rendir, setRendir] = useState(false)
  const [busqueda, setBusqueda] = useState(params.get('q') ?? '')
  const [seleccionada, setSeleccionada] = useState<string | null>(params.get('cobranza'))
  const [cuotaElegida, setCuotaElegida] = useState<string | 'libre' | null>(null)
  const [comprobante, setComprobante] = useState<PagoRegistrado | null>(null)

  const { data: resultados, isFetching } = useQuery({
    queryKey: ['buscar-cobranza-abono', busqueda],
    enabled: busqueda.trim().length >= 2 && seleccionada === null,
    queryFn: async () =>
      (await api.get<Cobranza[]>('/cobranzas/buscar', { params: { q: busqueda.trim(), limit: 10 } })).data,
  })

  const { data: cob } = useQuery({
    queryKey: ['cobranza', seleccionada],
    enabled: seleccionada !== null,
    queryFn: async () => (await api.get<CobranzaDetalle>(`/cobranzas/${seleccionada}`)).data,
  })
  const { data: acuerdos } = useQuery({
    queryKey: ['acuerdos', seleccionada],
    enabled: seleccionada !== null,
    queryFn: async () => (await api.get<Acuerdo[]>('/acuerdos/', { params: { cobranza_id: seleccionada } })).data,
  })
  const vigente = acuerdos?.find((a) => a.estado === 'vigente')
  const { data: acuerdo } = useQuery({
    queryKey: ['acuerdo', vigente?.id],
    enabled: Boolean(vigente),
    queryFn: async () => (await api.get<AcuerdoDetalle>(`/acuerdos/${vigente!.id}`)).data,
  })
  const { data: pagos } = useQuery({
    queryKey: ['pagos', seleccionada],
    enabled: seleccionada !== null,
    queryFn: async () => (await api.get<Pago[]>('/pagos/', { params: { cobranza_id: seleccionada } })).data,
  })

  const pendientes = (acuerdo?.cuotas ?? []).filter((c) => c.estado !== 'pagada')
  // Por defecto: la cuota pendiente más antigua (si hay acuerdo).
  const idCuota = cuotaElegida ?? (pendientes[0]?.id ?? 'libre')
  const cuota: Cuota | null = idCuota === 'libre' ? null : pendientes.find((c) => c.id === idCuota) ?? null
  const totalAbonado = pagos?.filter((p) => !p.anulado_at).reduce((s, p) => s + Number(p.monto), 0) ?? 0
  const hoy = fechaLocal()

  function elegir(id: string) {
    setSeleccionada(id)
    setCuotaElegida(null)
    setComprobante(null)
  }
  function otraBusqueda() {
    setSeleccionada(null); setBusqueda(''); setComprobante(null); setCuotaElegida(null)
  }
  function alRegistrar(pago: PagoRegistrado) {
    setComprobante(pago)
    setRendir(false)
    setCuotaElegida(null)
    for (const k of [['cobranza', seleccionada], ['pagos', seleccionada], ['acuerdos', seleccionada],
      ['acuerdo'], ['cobranzas'], ['agenda'], ['agenda-hoy'], ['panel'], ['pagos-deudor'], ['avisos']]) {
      qc.invalidateQueries({ queryKey: k })
    }
  }

  return (
    <div className="pagina-ancha">
      <header className="pagina-cabecera">
        <h1>Pagos y abonos</h1>
      </header>
      <div className="pestanas">
        <button className={`pestana ${verTodos ? '' : 'activa'}`} onClick={() => setParams({}, { replace: true })}>Registrar</button>
        <button className={`pestana ${verTodos ? 'activa' : ''}`} onClick={() => setParams({ ver: 'todos' }, { replace: true })}>Todos los pagos</button>
      </div>
      {/* En pantalla ancha: registrar a la izquierda, lo ingresado a la derecha */}
      {verTodos ? <TodosLosPagos /> : (
      <div className="abonos-grilla">
      <div className="abonos-registro">
      <h2 className="abonos-titulo">Registrar un pago</h2>

      {!seleccionada && (
        <>
          <div className="filtros">
            <input
              className="buscador"
              placeholder={`Buscar por N° de cobranza, ${etiqueta('id_externo', 'ID cliente')}, RUT o nombre del deudor…`}
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              autoFocus
            />
          </div>
          {busqueda.trim().length < 2 ? (
            <div className="vacio-busqueda">Escribe al menos 2 letras o números para buscar.</div>
          ) : (
            <div className="lista-resultados">
              {resultados?.map((c) => (
                <button key={c.id} className="resultado" onClick={() => elegir(c.id)}>
                  <span className="resultado-principal">
                    <strong>{c.deudor_nombre}</strong>
                  </span>
                  <span className="resultado-secundario">
                    <span className="mono">{rutConPuntos(c.deudor_rut)}</span> · N° {c.numero}{c.id_externo ? ` · ${etiqueta('id_externo', 'ID cliente')} ${c.id_externo}` : ''}
                    {c.cliente_nombre ? ` · ${c.cliente_nombre}` : ''}
                  </span>
                  <EtiquetaEstado estado={c.estado} />
                  <span className="resultado-monto"><Plata valor={c.monto_actual} /></span>
                </button>
              ))}
              {resultados?.length === 0 && !isFetching && <div className="vacio">Sin resultados para "{busqueda}".</div>}
            </div>
          )}
        </>
      )}

      {cob && (
        <>
          <section className="tarjeta resumen-cobranza">
            <div>
              <div className="suave">Cobranza N° {cob.numero} · {cob.cliente?.nombre_fantasia ?? cob.cliente?.razon_social}</div>
              <h2 className="resumen-titulo">{cob.deudor?.nombre} <span className="mono suave">{rutConPuntos(cob.deudor?.rut)}</span></h2>
              <EtiquetaEstado estado={cob.estado} />
            </div>
            <div className="resumen-cifras">
              <div><span className="suave">Deuda original</span><Plata valor={cob.monto_original} /></div>
              <div><span className="suave">Abonado</span><Plata valor={totalAbonado} /></div>
              <div><span className="suave">Saldo capital</span><strong><Plata valor={cob.monto_actual} /></strong></div>
            </div>
            <div className="acciones">
              <Link className="btn btn-chico btn-secundario" to={`/cobranzas/${cob.id}`}>Ver ficha</Link>
              <button className="btn btn-chico btn-secundario" onClick={otraBusqueda}>Otra cobranza</button>
            </div>
          </section>

          {comprobante ? (
            <section className="tarjeta comprobante">
              <div className="alerta-exito">
                {comprobante.cuota ? `Pago de la cuota ${comprobante.cuota}` : 'Abono'} registrado:{' '}
                <strong><Plata valor={comprobante.monto} /></strong> el {fechaLegible(comprobante.fecha)}.
              </div>
              <dl className="datos">
                <dt>Capital</dt><dd><Plata valor={comprobante.capital} /></dd>
                {comprobante.honorarios > 0 && (<><dt>Honorarios</dt><dd><Plata valor={comprobante.honorarios} /></dd></>)}
                {comprobante.intereses > 0 && (<><dt>Interés</dt><dd><Plata valor={comprobante.intereses} /></dd></>)}
                {comprobante.gastos > 0 && (<><dt>Gastos</dt><dd><Plata valor={comprobante.gastos} /></dd></>)}
                {comprobante.comision > 0 && (<><dt>Comisión Flow</dt><dd><Plata valor={comprobante.comision} /></dd></>)}
                <dt>Nuevo saldo</dt><dd className="negrita"><Plata valor={cob.monto_actual} /></dd>
              </dl>
              <div className="acciones">
                <button className="btn btn-primario" onClick={() => setComprobante(null)}>Registrar otro pago</button>
                {comprobante.id && <button className="btn btn-secundario" onClick={() => setRendir(true)}>Rendición</button>}
                <button className="btn btn-secundario" onClick={otraBusqueda}>Buscar otra cobranza</button>
                <Link className="btn btn-secundario" to={`/cobranzas/${cob.id}`}>Ver cobranza</Link>
              </div>
              {rendir && comprobante.id && <RendicionPago pagoId={comprobante.id} cobranzaId={cob.id} alCerrar={() => setRendir(false)} />}
            </section>
          ) : (
            <section className="tarjeta">
              {pendientes.length > 0 && (
                <>
                  <h2>¿Qué se paga?</h2>
                  <div className="opciones-cuota">
                    {pendientes.map((c) => (
                      <label key={c.id} className={`opcion ${idCuota === c.id ? 'elegida' : ''}`}>
                        <input type="radio" name="cuota" checked={idCuota === c.id} onChange={() => setCuotaElegida(c.id)} />
                        <span>{nombreCuota(c.numero_cuota, acuerdo?.numero_cuotas, 'Cuota ')}</span>
                        <span className={c.fecha_vencimiento < hoy ? 'texto-rojo' : 'suave'}>
                          vence {fechaLegible(c.fecha_vencimiento)}
                        </span>
                        <strong><Plata valor={Number(c.monto) - Number(c.monto_pagado)} /></strong>
                      </label>
                    ))}
                    <label className={`opcion ${idCuota === 'libre' ? 'elegida' : ''}`}>
                      <input type="radio" name="cuota" checked={idCuota === 'libre'} onChange={() => setCuotaElegida('libre')} />
                      <span>Abono libre</span>
                      <span className="suave">sin imputar a una cuota</span>
                    </label>
                  </div>
                </>
              )}
              <FormPago
                key={idCuota}
                cobranzaId={cob.id}
                saldo={cob.monto_actual}
                modalidad={cob.tipo}
                cuota={cuota}
                alTerminar={alRegistrar}
                alCancelar={otraBusqueda}
              />
            </section>
          )}

          {pagos && pagos.length > 0 && (
            <section className="tarjeta">
              <h2>Últimos pagos</h2>
              <table className="tabla">
                <thead><tr><th>Fecha</th><th className="der">Monto</th><th className="der">Capital</th><th>Forma</th></tr></thead>
                <tbody>
                  {pagos.slice(0, 5).map((p) => (
                    <tr key={p.id}>
                      <td>{fechaLegible(p.fecha_pago)}</td>
                      <td className="der"><Plata valor={p.monto} /></td>
                      <td className="der"><Plata valor={p.capital} /></td>
                      <td>{p.forma_pago ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
      </div>
      <PagosIngresados />
      </div>
      )}
    </div>
  )
}

/** Los pagos ingresados, por fecha: al abrir uno se ve su desglose, y el propio se corrige (fecha) o se anula. */
function PagosIngresados() {
  const [desde, setDesde] = useState(() => fechaLocal(new Date(new Date().getFullYear(), new Date().getMonth(), 1)))
  const [hasta, setHasta] = useState(fechaLocal())
  const [soloMios, setSoloMios] = useState(false)
  return (
    <section className="tarjeta abonos-ingresados">
      <h2>Pagos ingresados</h2>
      <div className="filtros">
        <label>Desde <input type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
        <label>Hasta <input type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></label>
        <label className="check">
          <input type="checkbox" checked={soloMios} onChange={(e) => setSoloMios(e.target.checked)} />
          Solo los que ingresé yo
        </label>
      </div>
      <p className="suave">Toca un pago para ver su detalle, corregirlo o copiar la rendición.</p>
      {desde && hasta && <ListaPagos filtro={{ desde, hasta, solo_mios: soloMios }} />}
    </section>
  )
}

/** Todos los pagos en una tabla: filtrar, ver totales y abrir uno para corregirlo, anularlo o rendirlo. */
function TodosLosPagos() {
  const [desde, setDesde] = useState(() => fechaLocal(new Date(new Date().getFullYear(), new Date().getMonth(), 1)))
  const [hasta, setHasta] = useState(fechaLocal())
  const [texto, setTexto] = useState('')
  const [persona, setPersona] = useState('')
  const [estado, setEstado] = useState<'' | 'vigentes' | 'anulados'>('')
  const [abierto, setAbierto] = useState<string | null>(null)
  const { data: pagos, isLoading } = usePagos({ desde, hasta })
  const personas = [...new Set((pagos ?? []).map((p) => p.usuario_nombre).filter(Boolean))].sort() as string[]
  const q = texto.trim().toLowerCase()
  const lista = (pagos ?? []).filter((p) => (!persona || p.usuario_nombre === persona)
    && (!estado || (estado === 'anulados') === Boolean(p.anulado_at))
    && (!q || [p.deudor_nombre, String(p.numero_cobranza ?? ''), p.numero_comprobante].some((v) => v?.toLowerCase().includes(q))))
  const validos = lista.filter((p) => !p.anulado_at)
  const suma = (campo: 'monto' | 'capital' | 'honorarios') => validos.reduce((t, p) => t + Number(p[campo]), 0)
  return (
    <section className="tarjeta">
      <div className="filtros filtros-pagos">
        <input className="buscador" placeholder="Deudor, N° de cobranza o comprobante…" value={texto} onChange={(e) => setTexto(e.target.value)} />
        <label>Desde <input type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
        <label>Hasta <input type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></label>
        <select value={persona} onChange={(e) => setPersona(e.target.value)} aria-label="Quién lo registró">
          <option value="">Todas las personas</option>
          {personas.map((n) => <option key={n}>{n}</option>)}
        </select>
        <select value={estado} onChange={(e) => setEstado(e.target.value as typeof estado)} aria-label="Estado">
          <option value="">Vigentes y anulados</option><option value="vigentes">Solo vigentes</option><option value="anulados">Solo anulados</option>
        </select>
      </div>
      {isLoading ? <p className="suave">Cargando…</p> : (
        <div className="tabla-desplazable">
          <table className="tabla tabla-pagos">
            <thead><tr>
              <th>Fecha</th><th>Deudor</th><th>Concepto</th><th>Forma</th>
              <th className="der">Total</th><th className="der">Capital</th><th className="der">Honorarios</th><th>Registró</th>
            </tr></thead>
            <tbody>
              {lista.map((p) => (
                <tr key={p.id} className={`fila-abrible ${p.anulado_at ? 'fila-anulada' : ''}`} onClick={() => setAbierto(p.id)}>
                  <td><button className="enlace-boton" onClick={(e) => { e.stopPropagation(); setAbierto(p.id) }}>{fechaLegible(p.fecha_pago)}</button></td>
                  <td>{p.deudor_nombre}<div className="suave mono">N° {p.numero_cobranza}</div></td>
                  <td>{p.numero_cuota != null ? nombreCuota(p.numero_cuota, null, 'Cuota ') : 'Abono'}
                    {p.anulado_at && <div className="suave">Anulado: {p.motivo_anulacion}</div>}</td>
                  <td>{p.forma_pago ? NOMBRE_FORMA[p.forma_pago] ?? p.forma_pago : '—'}</td>
                  <td className="der negrita"><Plata valor={p.monto} /></td>
                  <td className="der"><Plata valor={p.capital} /></td>
                  <td className="der"><Plata valor={p.honorarios} /></td>
                  <td className="suave">{p.usuario_nombre}</td>
                </tr>
              ))}
              {lista.length === 0 && <tr><td colSpan={8} className="vacio">No hay pagos con esos filtros.</td></tr>}
            </tbody>
            {validos.length > 0 && (
              <tfoot><tr>
                <td colSpan={4}>{validos.length} pago{validos.length === 1 ? '' : 's'} vigente{validos.length === 1 ? '' : 's'}</td>
                <td className="der"><Plata valor={suma('monto')} /></td><td className="der"><Plata valor={suma('capital')} /></td>
                <td className="der"><Plata valor={suma('honorarios')} /></td><td></td>
              </tr></tfoot>
            )}
          </table>
        </div>
      )}
      {(pagos?.length ?? 0) >= 500 && <p className="nota">Se muestran los 500 más recientes de estas fechas: acota el rango para ver el resto y que los totales estén completos.</p>}
      {abierto && <PagoModal pagoId={abierto} conCobranza alCerrar={() => setAbierto(null)} />}
    </section>
  )
}
