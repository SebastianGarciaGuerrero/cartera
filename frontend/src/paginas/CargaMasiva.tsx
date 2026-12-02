import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, descargarArchivo, mensajeDeError } from '../api/client'
import type { Cliente, HojaAnalizada, ResultadoCarga, Trabajo } from '../api/tipos'
import { useAuth } from '../auth'
import { fechaHoraLegible } from '../componentes/utiles'
import { useSearchParams } from 'react-router-dom'
import { PESTANA_TRABAJO, enCurso, useMisTrabajos, vigilarTrabajo } from '../componentes/TrabajosEnCurso'
import type { TrabajoReciente } from '../componentes/TrabajosEnCurso'

// Carga masiva desde Excel, en dos modos:
//  - Cobranzas: reconoce las columnas por su título (también los de la
//    planilla del cliente: "Rut Deudor", "Mail Deudor", "Saldo Capital"…),
//    varias hojas, terceros (paciente, aval) y, para el administrador,
//    actualizar las cobranzas que ya existen.
//  - Gestiones: con su tipo, fecha, persona y próximo contacto; cada fila
//    se ubica por N° de cobranza, ID cliente o RUT del deudor.
// Las cargas corren en segundo plano: se ve el avance y el resultado.

export default function CargaMasiva() {
  const { puede } = useAuth()
  const [params] = useSearchParams()
  const { data: trabajos } = useMisTrabajos()
  // La carga que se retoma al volver: la del enlace del aviso o la que está corriendo.
  const pedida = params.get('trabajo')
  const retomar = (trabajos ?? []).find((t) => t.id === pedida)
    ?? (trabajos ?? []).find((t) => enCurso(t) && PESTANA_TRABAJO[t.tipo])
  const [elegida, setElegida] = useState<'cobranzas' | 'gestiones' | null>(
    (params.get('tipo') as 'cobranzas' | 'gestiones' | null) ?? null)
  const pestana = elegida ?? (retomar ? PESTANA_TRABAJO[retomar.tipo] : null)
    ?? (puede('carga_masiva') ? 'cobranzas' : 'gestiones')
  const setPestana = setElegida
  const enEsta = (tipo: string) => (retomar && retomar.tipo === tipo ? retomar : null)

  return (
    <>
      <header className="pagina-cabecera">
        <h1>Cargas masivas</h1>
      </header>

      <div className="pestanas">
        {puede('carga_masiva') && (
          <button className={pestana === 'cobranzas' ? 'pestana activa' : 'pestana'} onClick={() => setPestana('cobranzas')}>
            Cobranzas
          </button>
        )}
        {puede('gestiones_masivas') && (
          <button className={pestana === 'gestiones' ? 'pestana activa' : 'pestana'} onClick={() => setPestana('gestiones')}>
            Gestiones
          </button>
        )}
      </div>

      {pestana === 'cobranzas'
        ? <CargaCobranzas retomar={enEsta('carga_cobranzas')} />
        : <CargaGestiones retomar={enEsta('carga_gestiones')} />}
    </>
  )
}

// ------------------------------------------------------------ avance

export function useTrabajo(id: string | null) {
  return useQuery({
    queryKey: ['trabajo', id],
    enabled: Boolean(id),
    queryFn: async () => (await api.get<Trabajo>(`/importar/trabajos/${id}`)).data,
    refetchInterval: (q) => (q.state.data && ['terminado', 'error'].includes(q.state.data.estado) ? false : 1500),
  })
}

function descargarErrores(r: ResultadoCarga) {
  const lineas = ['Hoja;Fila;Error', ...r.errores.map((e) => `${e.hoja};${e.fila};"${e.error.replace(/"/g, "'")}"`)]
  const url = URL.createObjectURL(new Blob(['﻿' + lineas.join('\n')], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'errores_carga.csv'
  a.click()
  URL.revokeObjectURL(url)
}

/** Pantalla de espera de una carga: etapa, porcentaje, filas por segundo y tiempo restante. */
function AvanceCarga({ archivo, estado, procesadas, total, pct }: {
  archivo: string | null; estado: string; procesadas: number; total: number; pct: number
}) {
  // Velocidad medida desde que empezó a avanzar (el servidor informa cada 200 filas).
  const inicio = useRef<{ ms: number; filas: number } | null>(null)
  const [ahora, setAhora] = useState(() => Date.now())
  useEffect(() => {
    const reloj = window.setInterval(() => setAhora(Date.now()), 1000)
    return () => window.clearInterval(reloj)
  }, [])
  useEffect(() => {
    if (procesadas > 0 && inicio.current === null) inicio.current = { ms: Date.now(), filas: procesadas }
  }, [procesadas])
  const base = inicio.current
  const segundos = base ? (ahora - base.ms) / 1000 : 0
  const porSegundo = base && segundos > 2 ? (procesadas - base.filas) / segundos : 0
  const restante = porSegundo > 0 && total > procesadas ? Math.round((total - procesadas) / porSegundo) : null
  const etapa = estado === 'en_cola' ? 'En cola: empieza en un momento'
    : total === 0 ? 'Leyendo el archivo' : procesadas === 0 ? 'Revisando las columnas' : 'Guardando las filas'
  return (
    <div className="avance-carga" aria-live="polite">
      <div className="avance-carga-cabecera">
        <span className="avance-carga-nombre"><span className="girador" aria-hidden="true" /><strong>{archivo ?? 'Archivo'}</strong></span>
        <span className="avance-carga-pct">{total > 0 ? `${pct} %` : ''}</span>
      </div>
      <div className={`barra-avance${total === 0 ? ' indeterminada' : ''}`} role="progressbar"
        aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: total > 0 ? `${Math.max(pct, 2)}%` : undefined }} />
      </div>
      <div className="avance-carga-datos">
        <span>{etapa}</span>
        {total > 0 && <span>{procesadas.toLocaleString('es-CL')} de {total.toLocaleString('es-CL')} filas</span>}
        {porSegundo > 0 && <span>{Math.round(porSegundo).toLocaleString('es-CL')} filas/s</span>}
        {restante != null && <span>Queda{restante >= 60 ? 'n' : ''} ~{restante >= 60 ? `${Math.ceil(restante / 60)} min` : `${restante} s`}</span>}
      </div>
      <p className="nota">Puedes seguir trabajando en otras pantallas: la carga sigue y te aviso cuando termine.</p>
    </div>
  )
}

function Progreso({ trabajoId, alTerminar }: { trabajoId: string; alTerminar?: () => void }) {
  const qc = useQueryClient()
  const { data: t } = useTrabajo(trabajoId)
  const termino = Boolean(t) && !['en_cola', 'procesando'].includes(t!.estado)
  // Al terminar, lo cargado aparece en el resto de las pantallas.
  useEffect(() => {
    if (!termino) return
    for (const queryKey of [['cobranzas'], ['deudores'], ['gestiones'], ['agenda'], ['avisos'], ['panel'], ['clientes'], ['campos']]) {
      qc.invalidateQueries({ queryKey })
    }
    alTerminar?.()
  }, [termino, qc, alTerminar])
  if (!t) return <div className="pantalla-carga">Subiendo el archivo…</div>
  const enCurso = !termino
  const pct = t.total > 0 ? Math.round((t.procesadas / t.total) * 100) : 0
  const r = t.resultado
  return (
    <div className="resultado-carga">
      {enCurso && <AvanceCarga archivo={t.archivo} estado={t.estado} procesadas={t.procesadas} total={t.total} pct={pct} />}
      {t.estado === 'error' && <div className="alerta-error">{r?.error ?? 'La carga falló.'}</div>}
      {t.estado === 'terminado' && r && (
        <>
          {r.simulacion ? (
            <div className="alerta-exito">
              <strong>Prueba terminada: no se guardó nada.</strong> {r.filas_procesadas.toLocaleString('es-CL')} filas revisadas.
              Si el resultado te parece bien, súbelo de verdad.
            </div>
          ) : <div className="alerta-exito">Carga terminada: {r.filas_procesadas.toLocaleString('es-CL')} filas revisadas.</div>}
          <ul className="lista-simple">
            {r.cobranzas_creadas > 0 && <li><span>Cobranzas creadas</span><strong>{r.cobranzas_creadas.toLocaleString('es-CL')}</strong></li>}
            {r.cobranzas_actualizadas > 0 && <li><span>Cobranzas actualizadas</span><strong>{r.cobranzas_actualizadas.toLocaleString('es-CL')}</strong></li>}
            {r.ya_existian > 0 && <li><span>Ya existían (no se tocaron)</span><strong>{r.ya_existian.toLocaleString('es-CL')}</strong></li>}
            {r.deudores_nuevos > 0 && <li><span>Deudores nuevos</span><strong>{r.deudores_nuevos.toLocaleString('es-CL')}</strong></li>}
            {r.contactos_agregados > 0 && <li><span>Teléfonos y correos agregados a deudores existentes</span><strong>{r.contactos_agregados.toLocaleString('es-CL')}</strong></li>}
            {r.gestiones_creadas > 0 && <li><span>{r.simulacion ? 'Gestiones que se registrarían' : 'Gestiones registradas'}</span><strong>{r.gestiones_creadas.toLocaleString('es-CL')}</strong></li>}
            {r.filiales_creadas.length > 0 && <li><span>Filiales creadas</span><strong>{r.filiales_creadas.join(', ')}</strong></li>}
            {r.campos_creados.length > 0 && <li><span>Datos adicionales creados</span><strong>{r.campos_creados.join(', ')}</strong></li>}
            <li><span>Filas con error</span><strong className={r.total_errores ? 'texto-rojo' : ''}>{r.total_errores.toLocaleString('es-CL')}</strong></li>
          </ul>
          {r.avisos.length > 0 && (
            <div className="observaciones"><strong>Avisos:</strong> {r.avisos.join(' · ')}</div>
          )}
          {r.errores.length > 0 && (
            <>
              {r.excel_errores && (
                <div className="aviso-corregir separado">
                  <div>
                    <strong>Excel para corregir</strong>
                    <p className="suave">
                      Trae solo las filas que no entraron, con las casillas que faltan o están malas en
                      <span className="marca-amarilla"> amarillo</span> y el motivo en la última columna. Complétalo
                      (o mándaselo a la filial) y súbelo aquí mismo: entran esas filas y el motivo se ignora.
                    </p>
                  </div>
                  <button className="btn btn-primario" onClick={() => descargarArchivo(`/importar/trabajos/${t.id}/errores`)}>
                    Descargar Excel para corregir
                  </button>
                </div>
              )}
              <div className="acciones-fila separado">
                <button className="btn btn-chico btn-secundario" onClick={() => descargarErrores(r)}>Lista de errores (CSV)</button>
              </div>
              <div className="tabla-desplazable errores-carga">
                <table className="tabla">
                  <thead><tr><th>Hoja</th><th>Fila</th><th>Error</th></tr></thead>
                  <tbody>
                    {r.errores.slice(0, 200).map((e, i) => (
                      <tr key={i}><td>{e.hoja}</td><td className="mono">{e.fila}</td><td>{e.error}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="nota">Corrige esas filas en el Excel y vuelve a subirlo: lo que ya entró se salta solo.</p>
            </>
          )}
        </>
      )}
    </div>
  )
}

// ------------------------------------------------------------ cobranzas

const NOMBRE_CLAVE: Record<string, string> = {
  rut: 'RUT deudor', nombre: 'Nombre deudor', telefono: 'Teléfono', email: 'Correo', direccion: 'Dirección',
  comuna: 'Comuna', ciudad: 'Ciudad', region: 'Región', cliente: 'Cliente', filial: 'Filial', id_externo: 'ID cliente',
  monto: 'Monto', tipo_documento: 'Tipo documento', numero_documento: 'N° documento', n_pagare: 'N° pagaré',
  n_factura: 'N° factura', n_cheque: 'N° cheque', n_letra: 'N° letra', fecha_vencimiento_documento: 'Vencimiento',
  fecha_origen: 'Fecha origen', fecha_ingreso: 'Fecha de ingreso', fecha_traspaso: 'Fecha traspaso', dicom: 'DICOM',
  estado: 'Estado / etapa', ejecutivo: 'Ejecutivo', observaciones: 'Observaciones',
  autorizacion_firma: 'Autorización de firma', comprobante_envio: 'Comprobante de envío',
  fecha_envio_documentos: 'Envío de documentos',
  t_rut: 'RUT', t_nombre: 'Nombre', t_telefono: 'Teléfono', t_email: 'Correo', t_direccion: 'Dirección',
  t_comuna: 'Comuna', t_ciudad: 'Ciudad', t_region: 'Región',
}

function nombreColumna(clave: string, rol: string | null) {
  const base = NOMBRE_CLAVE[clave] ?? clave
  return clave.startsWith('t_') ? `${base} ${rol ?? 'tercero'}` : base
}

function CargaCobranzas({ retomar }: { retomar: TrabajoReciente | null }) {
  const { esAdmin } = useAuth()
  const qc = useQueryClient()
  const [archivo, setArchivo] = useState<File | null>(null)
  const [hojas, setHojas] = useState<HojaAnalizada[] | null>(null)
  const [elegidas, setElegidas] = useState<string[]>([])
  const [extras, setExtras] = useState<string[]>([])
  const [clienteId, setClienteId] = useState('')
  const [crearFiliales, setCrearFiliales] = useState(true)
  const [actualizar, setActualizar] = useState(false)
  // A quién se asigna la cartera nueva (se reparte por turnos entre los elegidos).
  const [asignarA, setAsignarA] = useState<string[]>([])
  const { data: ejecutivos } = useQuery({
    queryKey: ['carga-ejecutivos'],
    queryFn: async () => (await api.get<{ id: string; nombre: string }[]>('/importar/ejecutivos')).data,
  })
  const [trabajoId, setTrabajoId] = useState<string | null>(null)
  const [descartado, setDescartado] = useState<string | null>(null)
  const [error, setError] = useState('')

  const { data: clientes } = useQuery({
    queryKey: ['clientes'],
    queryFn: async () => (await api.get<Cliente[]>('/clientes/')).data,
  })

  const analizar = useMutation({
    mutationFn: async (f: File) => {
      const form = new FormData()
      form.append('archivo', f)
      return (await api.post<{ hojas: HojaAnalizada[] }>('/importar/analizar', form)).data.hojas
    },
    onSuccess: (h) => {
      setHojas(h)
      // Con varias hojas (p. ej. una por filial) se eligen a mano: así no se carga de más sin querer.
      const sirven = h.filter((x) => x.sirve)
      setElegidas(sirven.length === 1 ? [sirven[0].nombre] : [])
      setExtras([])
      setError(h.some((x) => x.sirve) ? '' : 'Ninguna hoja tiene al menos las columnas RUT y nombre del deudor.')
    },
    onError: (e) => { setHojas(null); setError(mensajeDeError(e)) },
  })

  const cargar = useMutation({
    mutationFn: async () => {
      const form = new FormData()
      form.append('archivo', archivo!)
      if (clienteId) form.append('cliente_id', clienteId)
      form.append('hojas', JSON.stringify(elegidas))
      form.append('columnas_extra', JSON.stringify(extras))
      form.append('crear_filiales', String(crearFiliales))
      form.append('actualizar', String(actualizar))
      if (asignarA.length) form.append('ejecutivos', JSON.stringify(asignarA))
      return (await api.post<{ trabajo_id: string }>('/importar/cobranzas', form)).data.trabajo_id
    },
    onSuccess: (id) => {
      setTrabajoId(id); setError('')
      vigilarTrabajo(qc, { id, tipo: 'carga_cobranzas', archivo: archivo?.name ?? null })
    },
    onError: (e) => setError(mensajeDeError(e)),
  })

  function alElegir(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setArchivo(f)
    setTrabajoId(null)
    analizar.mutate(f)
  }

  const seleccion = (hojas ?? []).filter((h) => elegidas.includes(h.nombre))
  const filas = seleccion.reduce((s, h) => s + h.filas, 0)
  const faltaCliente = seleccion.some((h) => !h.columnas.some((c) => c.clave === 'cliente'))
  // Columnas sin reconocer (con datos) de las hojas elegidas: se pueden guardar como datos adicionales.
  const sinReconocer = useMemo(() => {
    const vistas = new Map<string, number>()
    for (const h of seleccion) {
      for (const c of h.columnas) {
        if (!c.clave && !c.campo && c.llenas > 0) vistas.set(c.titulo, (vistas.get(c.titulo) ?? 0) + c.llenas)
      }
    }
    return [...vistas.entries()]
  }, [seleccion])

  // Al volver a la pantalla se retoma la carga que sigue corriendo (o la del aviso).
  const activo = trabajoId ?? (retomar && retomar.id !== descartado ? retomar.id : null)
  if (activo) {
    return (
      <section className="tarjeta">
        <h2>Carga de {archivo?.name ?? retomar?.archivo ?? 'cartera'}</h2>
        <Progreso trabajoId={activo} />
        <button className="btn btn-secundario separado" onClick={() => {
          setTrabajoId(null); setDescartado(activo); setHojas(null); setArchivo(null)
        }}>
          Cargar otro archivo
        </button>
      </section>
    )
  }

  return (
    <div className="ficha-grilla">
      <section className="tarjeta">
        <h2>Paso 1 · El archivo</h2>
        <p className="suave">
          Sirve la planilla del cliente tal como viene (varias hojas, títulos en cualquier fila) o el formato
          de Cartera. Se reconocen títulos como <em>Rut Deudor, Nombre Deudor, Mail Deudor, Teléfono 1, Saldo Capital,
          ID, Filial, N° Pagaré, Dicom, Etapas de cobranza, Rut Paciente…</em>
        </p>
        <p className="nota">
          Si a una fila le falta el RUT o el nombre del deudor, se usa el del paciente. Las filas que igual no
          puedan entrar vuelven en un Excel para corregir, con lo que falta marcado en amarillo.
        </p>
        <div className="acciones-fila envoltura">
          <label className="btn btn-primario subir-archivo">
            {analizar.isPending ? 'Leyendo…' : archivo ? 'Elegir otro archivo' : 'Elegir el Excel'}
            <input type="file" accept=".xlsx,.xlsm" onChange={alElegir} disabled={analizar.isPending} hidden />
          </label>
          <button className="btn btn-secundario" onClick={() => descargarArchivo('/importar/plantilla')}>
            Descargar formato de Cartera
          </button>
        </div>
        {archivo && <p className="nota">Archivo: {archivo.name}</p>}
        {error && <div className="alerta-error">{error}</div>}

        {hojas && hojas.some((h) => h.sirve) && (
          <>
            <h2 className="paso-titulo">Paso 2 · Qué cargar</h2>
            {hojas.filter((h) => h.sirve).length > 1 && (
              <p className="suave">El archivo trae varias hojas: marca las que quieres cargar.</p>
            )}
            <div className="hojas-carga">
              {hojas.map((h) => (
                <label key={h.nombre} className={`opcion ${elegidas.includes(h.nombre) ? 'elegida' : ''} ${h.sirve ? '' : 'deshabilitada'}`}>
                  <input type="checkbox" disabled={!h.sirve} checked={elegidas.includes(h.nombre)}
                    onChange={() => setElegidas(elegidas.includes(h.nombre)
                      ? elegidas.filter((x) => x !== h.nombre) : [...elegidas, h.nombre])} />
                  <span><strong>{h.nombre}</strong></span>
                  <span className="suave">{h.sirve ? `${h.filas.toLocaleString('es-CL')} filas · títulos en la fila ${h.fila_titulos}` : 'no tiene RUT y nombre del deudor'}</span>
                </label>
              ))}
            </div>

            {seleccion[0] && (
              <div className="columnas-reconocidas">
                <span className="etiqueta-campo">Columnas que se cargan</span>
                <div className="chips">
                  {[...new Set(seleccion[0].columnas.filter((c) => c.clave || c.campo)
                    .map((c) => (c.clave ? nombreColumna(c.clave, c.rol) : c.campo!)))].map((nombre) => (
                    <span key={nombre} className="chip chip-fijo">{nombre}</span>
                  ))}
                </div>
              </div>
            )}

            {sinReconocer.length > 0 && (
              <div className="columnas-reconocidas">
                <span className="etiqueta-campo">Otras columnas: marca las que quieras guardar como datos adicionales</span>
                <div className="chips">
                  {sinReconocer.map(([titulo, llenas]) => (
                    <button key={titulo} type="button" className={`chip ${extras.includes(titulo) ? 'elegido' : ''}`}
                      aria-pressed={extras.includes(titulo)}
                      onClick={() => setExtras(extras.includes(titulo) ? extras.filter((x) => x !== titulo) : [...extras, titulo])}>
                      {titulo} <span className="suave">· {llenas.toLocaleString('es-CL')}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {hojas && hojas.some((h) => h.sirve) && (
        <section className="tarjeta">
          <h2>Paso 3 · Cargar</h2>
          <label>
            Cliente {faltaCliente ? '*' : '(el archivo trae la columna)'}
            <select value={clienteId} onChange={(e) => setClienteId(e.target.value)} required={faltaCliente}>
              <option value="">{faltaCliente ? 'Elige el cliente' : 'Según la columna Cliente'}</option>
              {clientes?.map((c) => (
                <option key={c.id} value={c.id}>{c.nombre_fantasia ?? c.razon_social}</option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={crearFiliales} onChange={(e) => setCrearFiliales(e.target.checked)} />
            Crear las filiales que no existan (ej. Santiago, Vitacura)
          </label>
          <fieldset className="asignar-carga">
            <legend>¿A quién se asigna esta cartera?</legend>
            <p className="suave">
              {asignarA.length === 0 ? 'Nadie: queda sin asignar (o según la columna Ejecutivo, si viene).'
                : asignarA.length === 1 ? 'Todas las cobranzas nuevas a esta persona.'
                  : `Se reparten por turnos entre ${asignarA.length} personas.`}
            </p>
            <div className="chips">
              {ejecutivos?.map((u) => {
                const elegido = asignarA.includes(u.id)
                return (
                  <button key={u.id} type="button" className={`chip ${elegido ? 'elegido' : ''}`} aria-pressed={elegido}
                    onClick={() => setAsignarA(elegido ? asignarA.filter((x) => x !== u.id) : [...asignarA, u.id])}>
                    {u.nombre}
                  </button>
                )
              })}
            </div>
          </fieldset>
          {esAdmin && (
            <div className="opciones-cuota">
              <label className={`opcion ${!actualizar ? 'elegida' : ''}`}>
                <input type="radio" name="modo" checked={!actualizar} onChange={() => setActualizar(false)} />
                <span><strong>Solo agregar las nuevas</strong></span>
                <span className="suave">las que ya existen (mismo cliente, filial e ID) se saltan</span>
              </label>
              <label className={`opcion ${actualizar ? 'elegida' : ''}`}>
                <input type="radio" name="modo" checked={actualizar} onChange={() => setActualizar(true)} />
                <span><strong>Agregar y actualizar las existentes</strong></span>
                <span className="suave">datos, teléfonos y correos nuevos; cada cambio queda en el historial</span>
              </label>
            </div>
          )}
          <p className="nota">
            Puedes subir varias filiales juntas (una hoja por filial o una columna Filial). Una fila mala no frena las demás. Una cobranza que el cliente marcó como eliminada de cartera queda
            con ese estado; las saldadas, como pagadas.
          </p>
          <button className="btn btn-primario" disabled={cargar.isPending || elegidas.length === 0 || (faltaCliente && !clienteId)}
            onClick={() => cargar.mutate()}>
            {cargar.isPending ? 'Iniciando…' : `Cargar ${filas.toLocaleString('es-CL')} filas`}
          </button>
        </section>
      )}
    </div>
  )
}

// ------------------------------------------------------------ gestiones

function CargaGestiones({ retomar }: { retomar: TrabajoReciente | null }) {
  const qc = useQueryClient()
  const [clienteId, setClienteId] = useState('')
  const [trabajoId, setTrabajoId] = useState<string | null>(null)
  const [descartado, setDescartado] = useState<string | null>(null)
  const [nombre, setNombre] = useState('')
  const [error, setError] = useState('')
  const [probar, setProbar] = useState(true)
  const [archivo, setArchivo] = useState<File | null>(null)
  const { data: clientes } = useQuery({
    queryKey: ['clientes'],
    queryFn: async () => (await api.get<Cliente[]>('/clientes/')).data,
  })
  const subir = useMutation({
    mutationFn: async ({ f, simular }: { f: File; simular: boolean }) => {
      const form = new FormData()
      form.append('archivo', f)
      if (clienteId) form.append('cliente_id', clienteId)
      if (simular) form.append('simular', 'true')
      return (await api.post<{ trabajo_id: string }>('/importar/gestiones', form)).data.trabajo_id
    },
    onSuccess: (id, { f }) => {
      setTrabajoId(id); setError('')
      vigilarTrabajo(qc, { id, tipo: 'carga_gestiones', archivo: f.name })
    },
    onError: (e) => setError(mensajeDeError(e)),
  })
  // Al volver a la pantalla se retoma la carga que sigue corriendo (o la del aviso).
  const activo = trabajoId ?? (retomar && retomar.id !== descartado ? retomar.id : null)
  const { data: actual } = useTrabajo(activo)
  const pruebaLista = actual?.estado === 'terminado' && actual.resultado?.simulacion && archivo

  return (
    <div className="ficha-grilla">
      <section className="tarjeta">
        <h2>Gestiones en bloque</h2>
        <p className="suave">Cada fila es una gestión distinta, con su tipo, fecha, texto y quién la hizo:</p>
        <ul className="lista-ayuda">
          <li><strong>Para ubicar el caso</strong> (una basta): <em>N° cobranza</em>, <em>ID cliente</em> (con <em>Filial</em> si el ID se repite entre filiales) o <em>RUT deudor</em> (si tiene una sola cobranza abierta).</li>
          <li><strong>Tipo</strong>: Llamada, WhatsApp, Correo, SMS, Visita, No contesta, Carta, Promesa… (opcional).</li>
          <li><strong>Gestión</strong>: el texto. Si viene solo el tipo, se usa como texto.</li>
          <li><strong>Persona</strong>: nombre o correo del usuario (si falta, quedas tú).</li>
          <li><strong>Fecha</strong> y <strong>Próximo contacto</strong> (opcionales; el próximo contacto sale en la agenda).</li>
        </ul>
        <button className="btn btn-secundario" onClick={() => descargarArchivo('/importar/plantilla-gestiones')}>
          Descargar formato de gestiones
        </button>
      </section>
      <section className="tarjeta">
        {activo ? (
          <>
            <h2>Carga de {nombre || retomar?.archivo || 'gestiones'}</h2>
            <Progreso trabajoId={activo} />
            <div className="acciones-fila separado">
              {pruebaLista && (
                <button className="btn btn-primario" disabled={subir.isPending}
                  onClick={() => subir.mutate({ f: archivo, simular: false })}>
                  {subir.isPending ? 'Subiendo…' : 'Ahora sí, cargar este archivo'}
                </button>
              )}
              <button className="btn btn-secundario" onClick={() => { setTrabajoId(null); setDescartado(activo); setArchivo(null) }}>
                Cargar otro archivo
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>Subir</h2>
            <label>
              Cliente (si el archivo usa ID cliente y no trae columna Cliente)
              <select value={clienteId} onChange={(e) => setClienteId(e.target.value)}>
                <option value="">Cualquiera</option>
                {clientes?.map((c) => <option key={c.id} value={c.id}>{c.nombre_fantasia ?? c.razon_social}</option>)}
              </select>
            </label>
            <label className="btn btn-primario subir-archivo separado">
              {subir.isPending ? 'Subiendo…' : probar ? 'Probar el Excel de gestiones' : 'Subir el Excel de gestiones'}
              <input type="file" accept=".xlsx,.xlsm" hidden disabled={subir.isPending} onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) { setNombre(f.name); setArchivo(f); subir.mutate({ f, simular: probar }) }
              }} />
            </label>
            <label className="check separado">
              <input type="checkbox" checked={probar} onChange={(e) => setProbar(e.target.checked)} />
              Primero probar: revisa la planilla (cuentas, tipos, personas) sin guardar nada
            </label>
            {error && <div className="alerta-error">{error}</div>}
          </>
        )}
      </section>
      <CargasAnteriores />
    </div>
  )
}

/** Cargas de gestiones ya hechas, con "Deshacer carga" para quien puede borrar gestiones masivas. */
function CargasAnteriores() {
  const { puede } = useAuth()
  const qc = useQueryClient()
  const { data: trabajos } = useMisTrabajos()
  const [pidiendo, setPidiendo] = useState<TrabajoReciente | null>(null)
  const deshacer = useMutation({
    mutationFn: async (id: string) =>
      (await api.delete<{ borradas: number; conservadas_editadas: number }>(`/importar/trabajos/${id}/gestiones`)).data,
    onSuccess: () => {
      setPidiendo(null)
      for (const queryKey of [['mis-trabajos'], ['gestiones'], ['agenda'], ['cobranzas']]) qc.invalidateQueries({ queryKey })
    },
  })
  const cargas = (trabajos ?? []).filter((t) => t.tipo === 'carga_gestiones' && t.estado === 'terminado'
    && !t.resumen.simulacion && Number(t.resumen.gestiones_creadas) > 0)
  if (!puede('gestiones_eliminar') || cargas.length === 0) return null
  return (
    <section className="tarjeta ancho-completo">
      <h2>Cargas de gestiones anteriores</h2>
      <p className="suave">Si una planilla venía mala, deshaz la carga y súbela corregida. Las gestiones que alguien ya editó se conservan.</p>
      <ul className="lista-simple">
        {cargas.map((t) => (
          <li key={t.id}>
            <span>{t.archivo ?? 'Sin nombre'} <span className="suave">· {t.terminado_at ? fechaHoraLegible(t.terminado_at) : ""}</span></span>
            {t.resumen.deshecha != null ? (
              <span className="suave">Deshecha ({Number(t.resumen.deshecha).toLocaleString('es-CL')} borradas)</span>
            ) : (
              <span>
                <strong>{Number(t.resumen.gestiones_creadas).toLocaleString('es-CL')} gestiones</strong>{' '}
                <button className="btn btn-chico btn-peligro" onClick={() => setPidiendo(t)}>Deshacer carga</button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {pidiendo && (
        <div className="alerta-error">
          <p>¿Borrar las {Number(pidiendo.resumen.gestiones_creadas).toLocaleString('es-CL')} gestiones de <strong>{pidiendo.archivo}</strong>? No se puede volver atrás.</p>
          {deshacer.error && <p>{mensajeDeError(deshacer.error)}</p>}
          <div className="acciones-fila">
            <button className="btn btn-chico btn-peligro" disabled={deshacer.isPending} onClick={() => deshacer.mutate(pidiendo.id)}>
              {deshacer.isPending ? 'Borrando…' : 'Sí, borrar la carga'}
            </button>
            <button className="btn btn-chico btn-secundario" onClick={() => setPidiendo(null)}>Cancelar</button>
          </div>
        </div>
      )}
    </section>
  )
}
