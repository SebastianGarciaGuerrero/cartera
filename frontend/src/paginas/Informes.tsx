import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, descargarArchivo as descargar } from '../api/client'
import { useAuth } from '../auth'
import { MESES } from '../componentes/utiles'
import type { Filial } from '../api/tipos'

export default function Informes() {
  const hoy = new Date()
  const [dias, setDias] = useState('15')
  const [clienteId, setClienteId] = useState('')
  const [mes, setMes] = useState(String(hoy.getMonth() + 1))
  const [anio, setAnio] = useState(String(hoy.getFullYear()))
  const [filialId, setFilialId] = useState('')
  const [cerradas, setCerradas] = useState(true)

  // Con "ver totales" salen todos los clientes; un ejecutivo, solo los de su cartera.
  const { puede, etiqueta } = useAuth()
  const todos = puede('ver_totales')
  const { data: clientes } = useQuery({
    queryKey: ['informes-clientes'],
    queryFn: async () => (await api.get<{ id: string; nombre: string }[]>('/exportar/mis-clientes')).data,
  })
  useEffect(() => {
    if (!todos && !clienteId && clientes?.length) setClienteId(clientes[0].id)
  }, [todos, clienteId, clientes])

  // Filiales del cliente elegido (el estado de cartera puede pedirse de una sola).
  const { data: filiales } = useQuery({
    queryKey: ['filiales', clienteId],
    enabled: Boolean(clienteId),
    queryFn: async () => (await api.get<Filial[]>('/filiales/', { params: { cliente_id: clienteId } })).data,
  })

  const filtroCliente: Record<string, string> = clienteId
    ? { cliente_id: clienteId }
    : {}

  return (
    <>
      <header className="pagina-cabecera">
        <h1>Informes</h1>
      </header>

      <div className="filtros">
        <select value={clienteId} onChange={(e) => { setClienteId(e.target.value); setFilialId('') }}>
          {todos && <option value="">Todos los clientes</option>}
          {clientes?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nombre}
            </option>
          ))}
        </select>
      </div>
      {!todos && clientes?.length === 0 && (
        <div className="alerta-error">Aún no tienes cobranzas asignadas: los informes salen de los clientes de tu cartera.</div>
      )}

      <div className="informes-grilla">
        <section className="tarjeta informe-destacado">
          <div>
            <h2>Estado de cartera</h2>
            <p className="suave">
              En qué está cada cobranza, para el equipo y para enviarle al {etiqueta('cliente', 'cliente').toLowerCase()}:
              su <strong>resolución</strong> (pagado, acuerdo al día o atrasado, abona sin acuerdo, promesa de pago,
              reclamo, pendiente solo gastos de cobranza…) y, si está demandada, su resolución judicial (encargada a
              receptor, notificado, embargo…), con sus 3 últimas gestiones y trámites.
            </p>
            <p className="suave">
              Trae una hoja de resumen (cifras, cuántas hay en cada resolución, por {etiqueta('filial', 'filial').toLowerCase()} y
              qué significa cada una) y una hoja por {etiqueta('filial', 'filial').toLowerCase()}. El reclamo y las demás situaciones
              se marcan en la cobranza, en "Registrar gestión" → "Reclamo / situación".
            </p>
          </div>
          <div className="fila">
            {clienteId && (filiales?.length ?? 0) > 0 && (
              <label>
                {etiqueta('filial', 'Filial')}
                <select value={filialId} onChange={(e) => setFilialId(e.target.value)}>
                  <option value="">Todas</option>
                  {filiales?.map((f) => <option key={f.id} value={f.id}>{f.nombre}</option>)}
                </select>
              </label>
            )}
            <label className="check">
              <input type="checkbox" checked={cerradas} onChange={(e) => setCerradas(e.target.checked)} />
              Incluir las pagadas y cerradas
            </label>
          </div>
          <button
            className="btn btn-primario"
            onClick={() => descargar('/exportar/estado-cartera', {
              ...filtroCliente, ...(filialId ? { filial_id: filialId } : {}), cerradas: String(cerradas),
            }, 'Generando el informe de estado de cartera…')}
          >
            Descargar Excel
          </button>
        </section>

        <section className="tarjeta">
          <h2>Gestiones recientes</h2>
          <p className="suave">
            Todas las gestiones realizadas en los últimos días, con deudor,
            tipo y quién la registró.
          </p>
          <div className="fila">
            <label>
              Últimos
              <select value={dias} onChange={(e) => setDias(e.target.value)}>
                <option value="7">7 días</option>
                <option value="15">15 días</option>
                <option value="30">30 días</option>
                <option value="45">45 días</option>
              </select>
            </label>
          </div>
          <button
            className="btn btn-primario"
            onClick={() => descargar('/exportar/gestiones', { dias, ...filtroCliente }, 'Generando el informe de gestiones…')}
          >
            Descargar Excel
          </button>
        </section>

        <section className="tarjeta">
          <h2>Recupero mensual</h2>
          <p className="suave">
            Detalle de cada pago del mes con su desglose capital /
            honorarios / interés.
          </p>
          <div className="fila">
            <select value={mes} onChange={(e) => setMes(e.target.value)}>
              {MESES.map((m, i) => (
                <option key={m} value={i + 1}>{m}</option>
              ))}
            </select>
            <input
              type="number"
              className="anio"
              value={anio}
              onChange={(e) => setAnio(e.target.value)}
            />
          </div>
          <button
            className="btn btn-primario"
            onClick={() => descargar('/exportar/recupero', { mes, anio, ...filtroCliente }, 'Generando el informe de recupero…')}
          >
            Descargar Excel
          </button>
        </section>

        <section className="tarjeta">
          <h2>Cuadro de rendición</h2>
          <p className="suave">
            Resumen por cliente y filial: cuánto se rinde al cliente en el
            mes. Usa el mismo mes y año del recupero.
          </p>
          <button
            className="btn btn-primario"
            onClick={() => descargar('/exportar/rendicion', { mes, anio, ...filtroCliente }, 'Generando el cuadro de rendición…')}
          >
            Descargar Excel
          </button>
        </section>

      </div>
    </>
  )
}
