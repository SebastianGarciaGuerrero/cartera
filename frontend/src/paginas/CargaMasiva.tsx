import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, descargarArchivo, mensajeDeError } from '../api/client'
import type { Cliente, HojaAnalizada, ResultadoCarga, Trabajo } from '../api/tipos'
import { useAuth } from '../auth'
import { BotonCerrar, Plata, cierreDeFondo, fechaHoraLegible, fechaLegible, fechaLocal, soloDigitos } from '../componentes/utiles'
import { useSearchParams } from 'react-router-dom'
import { useEnMemoria } from '../componentes/enMemoria'
import { PESTANA_TRABAJO, enCurso, useMisTrabajos, vigilarTrabajo } from '../componentes/TrabajosEnCurso'
import type { TrabajoReciente } from '../componentes/TrabajosEnCurso'
import HistorialCargas from '../componentes/HistorialCargas'

// Carga masiva desde Excel, en dos modos:
//  - Cobranzas: reconoce las columnas por su título (también los de la
//    planilla del cliente: "Rut Deudor", "Mail Deudor", "Saldo Capital"…),
//    varias hojas, terceros (paciente, aval) y, para el administrador,
//    actualizar las cobranzas que ya existen.
//  - Gestiones: con su tipo, fecha, persona y próximo contacto; cada fila
//    se ubica por N° de cobranza, ID cliente o RUT del deudor.
//  - Acuerdos: uno por fila, con el pie y las cuotas ya pagadas (misma
//    lógica que la ficha: descuentan el saldo y entran al recupero).
//  - Pagos: uno por fila, como "Registrar pago" en la ficha (ej. pasar el
//    recupero de meses anteriores). En una cobranza ya cerrada como pagada
//    sin pagos, el pago solo suma al recupero.
// Las cargas corren en segundo plano: se ve el avance y el resultado.

type Pestana = 'cobranzas' | 'gestiones' | 'acuerdos' | 'pagos' | 'historial'

export default function CargaMasiva() {
  const { puede, esAdmin } = useAuth()
  const [params] = useSearchParams()
  const { data: trabajos } = useMisTrabajos()
  // La carga que se retoma al volver: la del enlace del aviso o la que está corriendo.
  const pedida = params.get('trabajo')
  const retomar = (trabajos ?? []).find((t) => t.id === pedida)
    ?? (trabajos ?? []).find((t) => enCurso(t) && PESTANA_TRABAJO[t.tipo])
  const [elegida, setElegida] = useState<Pestana | null>((params.get('tipo') as Pestana | null) ?? null)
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
        {puede('carga_masiva') && (
          <button className={pestana === 'acuerdos' ? 'pestana activa' : 'pestana'} onClick={() => setPestana('acuerdos')}>
            Acuerdos y pagos
          </button>
        )}
        {puede('carga_masiva') && (
          <button className={pestana === 'pagos' ? 'pestana activa' : 'pestana'} onClick={() => setPestana('pagos')}>
            Pagos
          </button>
        )}
        {esAdmin && (
          <button className={pestana === 'historial' ? 'pestana activa' : 'pestana'} onClick={() => setPestana('historial')}>
            Historial de cargas
          </button>
        )}
      </div>

      {pestana === 'historial' && esAdmin
        ? <HistorialCargas />
        : pestana === 'cobranzas'
        ? <CargaCobranzas retomar={enEsta('carga_cobranzas')} />
        : pestana === 'acuerdos'
          ? <CargaPorFila key="acuerdos" tipo="acuerdos" retomar={enEsta('carga_acuerdos')} />
          : pestana === 'pagos'
            ? <CargaPorFila key="pagos" tipo="pagos" retomar={enEsta('carga_pagos')} />
            : <CargaPorFila key="gestiones" tipo="gestiones" retomar={enEsta('carga_gestiones')} />}
    </>
  )
}

// ------------------------------------------------------------ avance

export function useTrabajo(id: string | null) {
  return useQuery({
    queryKey: ['trabajo', id],
    enabled: Boolean(id),
    queryFn: async () => (await api.get<Trabajo>(`/importar/trabajos/${id}`)).data,
    refetchInterval: (q) => (q.state.data && !enCurso(q.state.data) ? false : 1500),
  })
}

/** Mientras el archivo viaja al servidor, cerrar o recargar lo cortaría: el navegador pregunta antes. */
function useAvisoAlSalir(enviando: boolean) {
  useEffect(() => {
    if (!enviando) return
    const avisar = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', avisar)
    return () => window.removeEventListener('beforeunload', avisar)
  }, [enviando])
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

function Progreso({ trabajoId, alTerminar, revision }: {
  trabajoId: string
  alTerminar?: () => void
  /** Revisión antes de subir: se muestra el resumen con "Subir" en vez del resultado. */
  revision?: { tipo: Pestana; informado?: Informado; alSubir?: () => void; subiendo?: boolean; alDescartar?: () => void }
}) {
  const qc = useQueryClient()
  const { data: t } = useTrabajo(trabajoId)
  const termino = Boolean(t) && !enCurso(t!)
  const [errorCancelar, setErrorCancelar] = useState('')
  const cancelar = useMutation({
    mutationFn: async () => (await api.post<Trabajo>(`/importar/trabajos/${trabajoId}/cancelar`)).data,
    onSuccess: (nuevo) => {
      setErrorCancelar('')
      qc.setQueryData<Trabajo>(['trabajo', trabajoId], (antes) => (antes ? { ...antes, estado: nuevo.estado } : antes))
      qc.invalidateQueries({ queryKey: ['mis-trabajos'] })
    },
    onError: (e) => setErrorCancelar(mensajeDeError(e)),
  })
  // Al terminar, lo cargado aparece en el resto de las pantallas.
  useEffect(() => {
    if (!termino) return
    for (const queryKey of [['cobranzas'], ['deudores'], ['gestiones'], ['agenda'], ['avisos'], ['panel'], ['clientes'], ['campos']]) {
      qc.invalidateQueries({ queryKey })
    }
    alTerminar?.()
  }, [termino, qc, alTerminar])
  if (!t) return <div className="pantalla-carga">Subiendo el archivo…</div>
  const corriendo = !termino
  const pct = t.total > 0 ? Math.round((t.procesadas / t.total) * 100) : 0
  const r = t.resultado
  return (
    <div className="resultado-carga">
      {corriendo && <AvanceCarga archivo={t.archivo} estado={t.estado} procesadas={t.procesadas} total={t.total} pct={pct} />}
      {corriendo && (
        <div className="acciones-fila">
          <button className="btn btn-secundario" disabled={t.estado === 'cancelando' || cancelar.isPending}
            onClick={() => cancelar.mutate()}>
            {t.estado === 'cancelando' ? 'Cancelando…' : revision ? 'Cancelar la revisión' : 'Cancelar la carga'}
          </button>
          {!revision && <span className="suave">Si cancelas, no se guarda nada de este archivo.</span>}
        </div>
      )}
      {errorCancelar && <div className="alerta-error">{errorCancelar}</div>}
      {t.estado === 'cancelado' && (
        <div className="observaciones">Carga cancelada: no se guardó nada de este archivo.</div>
      )}
      {t.estado === 'error' && <div className="alerta-error">{r?.error ?? 'La carga falló.'}</div>}
      {t.estado === 'terminado' && r && r.simulacion && revision && (
        <ResumenRevision r={r} trabajoId={t.id} {...revision} />
      )}
      {t.estado === 'terminado' && r && !(r.simulacion && revision) && (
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
            {(r.acuerdos_creados ?? 0) > 0 && <li><span>{r.simulacion ? 'Acuerdos que se registrarían' : 'Acuerdos registrados'}</span><strong>{(r.acuerdos_creados ?? 0).toLocaleString('es-CL')}</strong></li>}
            {(r.pagos_creados ?? 0) > 0 && <li><span>{r.simulacion ? 'Pagos que se registrarían' : 'Pagos registrados'}</span><strong>{(r.pagos_creados ?? 0).toLocaleString('es-CL')}</strong></li>}
            {(r.capital_cargado ?? 0) > 0 && <li><span>Capital que entra al recupero</span><strong><Plata valor={r.capital_cargado ?? 0} /></strong></li>}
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

/** Lo que el cliente informó al traspasar (para comparar con lo que trae el archivo). */
interface Informado { cuentas: string; monto: string }

/** Resultado de la revisión (nada guardado): resumen, comparación, errores y "Subir". */
function ResumenRevision({ r, trabajoId, tipo, informado, alSubir, subiendo, alDescartar }: {
  r: ResultadoCarga
  trabajoId: string
  tipo: Pestana
  informado?: Informado
  alSubir?: () => void
  subiendo?: boolean
  /** Cancelar: descarta esta revisión sin subir nada. */
  alDescartar?: () => void
}) {
  const errores = r.total_errores
  const validas = tipo === 'cobranzas' ? r.cobranzas_creadas + r.cobranzas_actualizadas
    : tipo === 'acuerdos' ? (r.acuerdos_creados ?? 0) : tipo === 'pagos' ? (r.pagos_creados ?? 0) : r.gestiones_creadas
  const filiales = Object.entries(r.nuevas_por_filial ?? {})
  const capital = filiales.reduce((s, [, f]) => s + f.capital, 0)
  const cuentasInf = informado?.cuentas ? Number(informado.cuentas) : null
  const montoInf = informado?.monto ? Number(soloDigitos(informado.monto)) : null
  const cuadraCuentas = cuentasInf == null ? null : cuentasInf === r.cobranzas_creadas
  const cuadraMonto = montoInf == null ? null : montoInf === capital
  const que = tipo === 'cobranzas' ? (validas === 1 ? 'cuenta nueva' : 'cuentas nuevas')
    : tipo === 'acuerdos' ? (validas === 1 ? 'acuerdo' : 'acuerdos')
    : tipo === 'pagos' ? (validas === 1 ? 'pago' : 'pagos') : (validas === 1 ? 'gestión' : 'gestiones')

  return (
    <div className="revision">
      <div className={`revision-estado ${errores ? 'con-errores' : 'ok'}`}>
        <span className="revision-icono" aria-hidden="true">{errores ? '!' : '✓'}</span>
        <div>
          <strong>{errores ? `${errores.toLocaleString('es-CL')} fila${errores === 1 ? '' : 's'} con problemas` : 'Todo listo para subir'}</strong>
          <span>
            {r.filas_procesadas.toLocaleString('es-CL')} filas revisadas · {validas.toLocaleString('es-CL')} {que} listas
            {tipo !== 'gestiones' && r.ya_existian > 0 && ` · ${r.ya_existian.toLocaleString('es-CL')} ya estaban (se saltan)`}
          </span>
        </div>
      </div>

      {tipo === 'cobranzas' && filiales.length > 0 && (
        <table className="tabla revision-tabla">
          <thead><tr><th>Filial</th><th className="der">Cuentas nuevas</th><th className="der">Capital</th></tr></thead>
          <tbody>
            {filiales.map(([nombre, f]) => (
              <tr key={nombre}><td>{nombre}</td><td className="der">{f.cuentas.toLocaleString('es-CL')}</td><td className="der"><Plata valor={f.capital} /></td></tr>
            ))}
          </tbody>
          {filiales.length > 1 && (
            <tfoot><tr><td>Total</td><td className="der">{r.cobranzas_creadas.toLocaleString('es-CL')}</td><td className="der"><Plata valor={capital} /></td></tr></tfoot>
          )}
        </table>
      )}

      {tipo === 'cobranzas' && (cuadraCuentas != null || cuadraMonto != null) && (
        <div className={`revision-comparacion ${cuadraCuentas === false || cuadraMonto === false ? 'no-cuadra' : 'cuadra'}`}>
          <strong>{cuadraCuentas === false || cuadraMonto === false ? 'No coincide con lo informado' : 'Coincide con lo informado'}</strong>
          <span>
            {cuentasInf != null && <>Cuentas: {cuentasInf} informadas · {r.cobranzas_creadas} en el archivo {cuadraCuentas ? '✓' : '✗'}</>}
            {cuentasInf != null && montoInf != null && <br />}
            {montoInf != null && <>Capital: <Plata valor={montoInf} /> informado · <Plata valor={capital} /> en el archivo {cuadraMonto ? '✓' : '✗'}</>}
          </span>
        </div>
      )}

      {tipo === 'cobranzas' && r.cobranzas_creadas > 0 && (
        <div className={`revision-comparacion ${r.nuevas_con_pista ? 'no-cuadra' : 'cuadra'}`}>
          <strong>
            {r.nuevas_con_pista
              ? `${r.nuevas_con_pista.toLocaleString('es-CL')} de las cuentas nuevas podrían ya estar en el sistema`
              : 'Ninguna cuenta nueva coincide con otra del sistema'}
          </strong>
          <span>
            {r.nuevas_con_pista
              ? 'Tienen el mismo ID en otra filial o cliente, o el deudor ya tiene otras cuentas de este cliente. Revísalas en el Excel (salen primero, en amarillo) antes de subir.'
              : 'Se compararon cliente, filial e ID (sin importar puntos, guiones ni ceros a la izquierda) y el RUT del deudor.'}
          </span>
          {r.excel_nuevas && (
            <button className="btn btn-chico btn-secundario" onClick={() => descargarArchivo(`/importar/trabajos/${trabajoId}/nuevas`, undefined, 'Preparando las cuentas nuevas…')}>
              Descargar las cuentas nuevas (Excel)
            </button>
          )}
        </div>
      )}

      {tipo === 'pagos' && validas > 0 && (
        <p className="nota">Capital que entra al recupero: <strong><Plata valor={r.capital_cargado ?? 0} /></strong>, cada pago en el mes de su fecha.</p>
      )}

      {r.avisos.length > 0 && <p className="nota">Avisos: {r.avisos.join(' · ')}</p>}

      {errores > 0 && (
        <ul className="revision-errores">
          {r.errores.slice(0, 5).map((e, i) => <li key={i}><span className="mono">{e.hoja} · fila {e.fila}</span> {e.error}</li>)}
          {errores > 5 && <li className="suave">… y {(errores - 5).toLocaleString('es-CL')} más (están en la planilla con errores).</li>}
        </ul>
      )}

      <div className="revision-acciones">
        {errores > 0 && r.excel_errores && (
          <button className="btn btn-secundario" onClick={() => descargarArchivo(`/importar/trabajos/${trabajoId}/errores`)}>
            Descargar planilla con errores marcados
          </button>
        )}
        {validas === 0 ? <span className="suave">No hay nada nuevo para subir.</span>
          : alSubir ? (
            <button className="btn btn-primario" disabled={subiendo} onClick={alSubir}>
              {errores ? `Subir igual las ${validas.toLocaleString('es-CL')} válidas` : `Subir ${validas.toLocaleString('es-CL')} ${que}`}
            </button>
          ) : <span className="suave">Vuelve a elegir el archivo para subirlo.</span>}
        {alDescartar && <button className="btn btn-secundario" disabled={subiendo} onClick={alDescartar}>Cancelar</button>}
      </div>
    </div>
  )
}

/** Confirmación antes de guardar de verdad. */
function ConfirmarSubida({ titulo, detalle, alConfirmar, alCancelar, pendiente, error }: {
  titulo: string; detalle: ReactNode; alConfirmar: () => void; alCancelar: () => void; pendiente: boolean; error: string
}) {
  return (
    <div className="modal-fondo" {...cierreDeFondo(() => { if (!pendiente) alCancelar() })}>
      <div className="modal" role="dialog" aria-label={titulo}><BotonCerrar alCerrar={() => { if (!pendiente) alCancelar() }} />
        <h2>{titulo}</h2>
        {detalle}
        {error && <div className="alerta-error">{error}</div>}
        <div className="acciones-fila">
          <button className="btn btn-primario" disabled={pendiente} onClick={alConfirmar}>{pendiente ? 'Subiendo…' : 'Sí, subir'}</button>
          <button className="btn btn-secundario" disabled={pendiente} onClick={alCancelar}>Volver</button>
        </div>
      </div>
    </div>
  )
}

function CargaCobranzas({ retomar }: { retomar: TrabajoReciente | null }) {
  const yo = useAuth().usuario?.id
  const { esAdmin } = useAuth()
  const qc = useQueryClient()
  const [archivo, setArchivo] = useEnMemoria<File | null>(`${yo}.cobranzas.archivo`, null)
  const [hojas, setHojas] = useEnMemoria<HojaAnalizada[] | null>(`${yo}.cobranzas.hojas`, null)
  const [elegidas, setElegidas] = useEnMemoria<string[]>(`${yo}.cobranzas.elegidas`, [])
  const [extras, setExtras] = useEnMemoria<string[]>(`${yo}.cobranzas.extras`, [])
  const [clienteId, setClienteId] = useEnMemoria(`${yo}.cobranzas.clienteId`, '')
  const [crearFiliales, setCrearFiliales] = useEnMemoria(`${yo}.cobranzas.crearFiliales`, true)
  const [actualizar, setActualizar] = useEnMemoria(`${yo}.cobranzas.actualizar`, false)
  const [fechaAsignacion, setFechaAsignacion] = useEnMemoria(`${yo}.cobranzas.fechaAsignacion`, fechaLocal())
  const [informado, setInformado] = useEnMemoria<Informado>(`${yo}.cobranzas.informado`, { cuentas: '', monto: '' })
  // A quién se asigna la cartera nueva (se reparte por turnos entre los elegidos).
  const [asignarA, setAsignarA] = useEnMemoria<string[]>(`${yo}.cobranzas.asignarA`, [])
  const [revision, setRevision] = useEnMemoria<{ id: string; firma: string } | null>(`${yo}.cobranzas.revision`, null)
  const [subidaId, setSubidaId] = useEnMemoria<string | null>(`${yo}.cobranzas.subidaId`, null)
  const [descartado, setDescartado] = useEnMemoria<string | null>(`${yo}.cobranzas.descartado`, null)
  const [confirmando, setConfirmando] = useState(false)
  const [error, setError] = useState('')

  const { data: ejecutivos } = useQuery({
    queryKey: ['carga-ejecutivos'],
    queryFn: async () => (await api.get<{ id: string; nombre: string }[]>('/importar/ejecutivos')).data,
  })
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

  // Si cambia una opción después de revisar, hay que revisar de nuevo.
  const firma = JSON.stringify([archivo?.name, archivo?.size, clienteId, elegidas, extras, crearFiliales, actualizar, fechaAsignacion, asignarA])

  function formulario(simular: boolean) {
    const form = new FormData()
    form.append('archivo', archivo!)
    if (clienteId) form.append('cliente_id', clienteId)
    form.append('hojas', JSON.stringify(elegidas))
    form.append('columnas_extra', JSON.stringify(extras))
    form.append('crear_filiales', String(crearFiliales))
    form.append('actualizar', String(actualizar))
    if (fechaAsignacion && pideFecha) form.append('fecha_asignacion', fechaAsignacion)
    if (asignarA.length) form.append('ejecutivos', JSON.stringify(asignarA))
    if (simular) form.append('simular', 'true')
    return form
  }
  const revisar = useMutation({
    mutationFn: async () => (await api.post<{ trabajo_id: string }>('/importar/cobranzas', formulario(true))).data.trabajo_id,
    onSuccess: (id) => {
      setRevision({ id, firma }); setError('')
      vigilarTrabajo(qc, { id, tipo: 'carga_cobranzas', archivo: archivo?.name ?? null })
    },
    onError: (e) => setError(mensajeDeError(e)),
  })
  const subir = useMutation({
    mutationFn: async () => (await api.post<{ trabajo_id: string }>('/importar/cobranzas', formulario(false))).data.trabajo_id,
    onSuccess: (id) => {
      setConfirmando(false); setSubidaId(id); setError('')
      vigilarTrabajo(qc, { id, tipo: 'carga_cobranzas', archivo: archivo?.name ?? null })
    },
    onError: (e) => setError(mensajeDeError(e)),
  })
  useAvisoAlSalir(analizar.isPending || revisar.isPending || subir.isPending)
  const { data: revisado } = useTrabajo(revision?.firma === firma ? revision.id : null)

  function alElegir(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setArchivo(f)
    setRevision(null)
    analizar.mutate(f)
  }

  const seleccion = (hojas ?? []).filter((h) => elegidas.includes(h.nombre))
  const filas = seleccion.reduce((s, h) => s + h.filas, 0)
  // Sin columna Cliente, la Filial dice de qué cliente es cada fila (Santiago, Providencia…).
  const faltaCliente = seleccion.some((h) => !h.columnas.some((c) => c.clave === 'cliente' || c.clave === 'filial'))
  const porFilial = !faltaCliente && seleccion.some((h) => !h.columnas.some((c) => c.clave === 'cliente'))
  // Fecha de traspaso: la de la planilla ("Fecha ingreso cobranza" o "Fecha traspaso"); la de pantalla
  // solo hace falta para las filas que no la traen.
  const columnaFecha = (h: HojaAnalizada) => h.columnas
    .filter((c) => c.clave === 'fecha_ingreso' || c.clave === 'fecha_traspaso')
    .sort((a, b) => b.llenas - a.llenas)[0]
  const fechasPlanilla = seleccion.map(columnaFecha)
  const fechaEnPlanilla = seleccion.length > 0 && fechasPlanilla.every((c) => c && c.llenas > 0)
  const sinFecha = seleccion.reduce((s, h, i) => s + Math.max(0, h.filas - (fechasPlanilla[i]?.llenas ?? 0)), 0)
  const pideFecha = !fechaEnPlanilla || sinFecha > 0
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

  // Al volver a la pantalla se retoma la subida que sigue corriendo (o la del aviso).
  const retomada = retomar && retomar.id !== descartado && retomar.id !== revision?.id && !retomar.resumen.simulacion ? retomar.id : null
  const activo = subidaId ?? retomada
  if (activo) {
    return (
      <section className="tarjeta carga-tarjeta">
        <h2>Subiendo {archivo?.name ?? retomar?.archivo ?? 'cartera'}</h2>
        <Progreso trabajoId={activo} />
        <button className="btn btn-secundario separado" onClick={() => {
          setSubidaId(null); setDescartado(activo); setHojas(null); setArchivo(null); setRevision(null)
        }}>
          Cargar otro archivo
        </button>
      </section>
    )
  }

  const nuevas = revisado?.resultado?.cobranzas_creadas ?? 0
  const capitalNuevo = Object.values(revisado?.resultado?.nuevas_por_filial ?? {}).reduce((s, f) => s + f.capital, 0)
  const listo = hojas && hojas.some((h) => h.sirve)

  return (
    <div className="carga-pasos">
      <section className="tarjeta carga-tarjeta">
        <h2><span className="paso-numero">1</span> Archivo</h2>
        <p className="carga-descripcion">
          Sube la planilla tal como la manda el cliente. La app reconoce las columnas, detecta qué cuentas
          son nuevas y te muestra el resumen <strong>antes</strong> de guardar nada.
        </p>
        <div className="carga-botones">
          <label className="btn btn-primario subir-archivo">
            {analizar.isPending ? 'Leyendo…' : archivo ? 'Elegir otro archivo' : 'Elegir el Excel'}
            <input type="file" accept=".xlsx,.xlsm" onChange={alElegir} disabled={analizar.isPending} hidden />
          </label>
          <button className="btn btn-secundario" onClick={() => descargarArchivo('/importar/plantilla')}>
            Descargar formato
          </button>
        </div>
        {archivo && <p className="carga-archivo">{archivo.name}</p>}
        {error && <div className="alerta-error">{error}</div>}
      </section>

      {listo && (
        <section className="tarjeta carga-tarjeta">
          <h2><span className="paso-numero">2</span> Detalles</h2>
          {hojas!.filter((h) => h.sirve).length > 1 && (
            <>
              <span className="etiqueta-campo">Hojas a cargar</span>
              <div className="hojas-carga">
                {hojas!.map((h) => (
                  <label key={h.nombre} className={`opcion ${elegidas.includes(h.nombre) ? 'elegida' : ''} ${h.sirve ? '' : 'deshabilitada'}`}>
                    <input type="checkbox" disabled={!h.sirve} checked={elegidas.includes(h.nombre)}
                      onChange={() => setElegidas(elegidas.includes(h.nombre)
                        ? elegidas.filter((x) => x !== h.nombre) : [...elegidas, h.nombre])} />
                    <span><strong>{h.nombre}</strong></span>
                    <span className="suave">{h.sirve ? `${h.filas.toLocaleString('es-CL')} filas` : 'no tiene RUT y nombre del deudor'}</span>
                  </label>
                ))}
              </div>
            </>
          )}
          <div className="carga-campos">
            <label>
              Cliente {faltaCliente ? '*' : ''}
              <select value={clienteId} onChange={(e) => setClienteId(e.target.value)} required={faltaCliente}>
                <option value="">{faltaCliente ? 'Elige el cliente' : porFilial ? 'Según la filial de cada fila' : 'Según la columna Cliente'}</option>
                {clientes?.map((c) => <option key={c.id} value={c.id}>{c.nombre_fantasia ?? c.razon_social}</option>)}
              </select>
            </label>
            {pideFecha ? (
              <label>
                Fecha de traspaso al estudio{fechaEnPlanilla && <span className="suave"> (para {sinFecha.toLocaleString('es-CL')} filas sin fecha)</span>}
                <input type="date" value={fechaAsignacion} max={fechaLocal()} onChange={(e) => setFechaAsignacion(e.target.value)} />
              </label>
            ) : (
              <div className="carga-dato-fijo">
                <span className="etiqueta-campo">Fecha de traspaso</span>
                <span>Se toma de la columna «{fechasPlanilla[0]?.titulo}» de la planilla</span>
              </div>
            )}
            <label>
              Cuentas informadas <span className="suave">(opcional)</span>
              <input inputMode="numeric" value={informado.cuentas} placeholder="Ej. 5"
                onChange={(e) => setInformado({ ...informado, cuentas: soloDigitos(e.target.value) })} />
            </label>
            <label>
              Capital informado <span className="suave">(opcional)</span>
              <input inputMode="numeric" value={informado.monto ? Number(informado.monto).toLocaleString('es-CL') : ''} placeholder="Ej. 42.000.000"
                onChange={(e) => setInformado({ ...informado, monto: soloDigitos(e.target.value) })} />
            </label>
          </div>
          <p className="nota">Lo informado por el cliente sirve para comprobar que el archivo trae exactamente esas cuentas.</p>

          <span className="etiqueta-campo separado">Asignar la cartera a</span>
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
          <p className="nota">
            {asignarA.length === 0 ? 'Sin elegir: quedan sin asignar (o según la columna Ejecutivo).'
              : asignarA.length === 1 ? 'Todas las cuentas nuevas a esta persona.' : `Se reparten por turnos entre ${asignarA.length} personas.`}
          </p>

          <details className="carga-mas">
            <summary>Más opciones</summary>
            {seleccion[0] && (
              <div className="columnas-reconocidas">
                <span className="etiqueta-campo">Columnas reconocidas</span>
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
                <span className="etiqueta-campo">Otras columnas para guardar como datos adicionales</span>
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
            <label className="check">
              <input type="checkbox" checked={crearFiliales} onChange={(e) => setCrearFiliales(e.target.checked)} />
              Crear las filiales que no existan
            </label>
            {esAdmin && (
              <label className="check">
                <input type="checkbox" checked={actualizar} onChange={(e) => setActualizar(e.target.checked)} />
                Actualizar también las cuentas que ya existen (datos, teléfonos y correos nuevos)
              </label>
            )}
          </details>

          <div className="carga-botones separado">
            <button className="btn btn-primario" disabled={revisar.isPending || elegidas.length === 0 || (faltaCliente && !clienteId)}
              onClick={() => revisar.mutate()}>
              {revisar.isPending ? 'Enviando…' : `Revisar ${filas.toLocaleString('es-CL')} filas`}
            </button>
            <span className="suave">No se guarda nada hasta que confirmes.</span>
          </div>
        </section>
      )}

      {revision?.firma === firma && (
        <section className="tarjeta carga-tarjeta carga-ancha">
          <h2><span className="paso-numero">3</span> Revisión</h2>
          <Progreso trabajoId={revision.id}
            revision={{ tipo: 'cobranzas', informado, alSubir: () => setConfirmando(true), subiendo: subir.isPending,
              alDescartar: () => { setRevision(null); setHojas(null); setArchivo(null); setError('') } }} />
        </section>
      )}

      {confirmando && (
        <ConfirmarSubida
          titulo="¿Subir estas cuentas?"
          detalle={<p>Se van a crear <strong>{nuevas.toLocaleString('es-CL')} cuentas nuevas</strong> por <strong><Plata valor={capitalNuevo} /></strong> de capital
            {fechaEnPlanilla ? <>, con la fecha de traspaso de la planilla{sinFecha > 0 && fechaAsignacion && <> ({fechaLegible(fechaAsignacion)} para las que no la traen)</>}</>
              : fechaAsignacion && <>, con fecha de traspaso {fechaLegible(fechaAsignacion)}</>}. Las que tienen errores y las que ya estaban no se suben.</p>}
          pendiente={subir.isPending} error={error}
          alConfirmar={() => subir.mutate()} alCancelar={() => setConfirmando(false)} />
      )}
    </div>
  )
}

// ------------------------------------------------------------ gestiones, acuerdos y pagos

/** Lo que cambia entre la carga de gestiones, la de acuerdos y la de pagos (todas: una fila = un registro). */
const POR_FILA = {
  gestiones: {
    ruta: '/importar/gestiones', plantilla: '/importar/plantilla-gestiones', trabajo: 'carga_gestiones',
    descripcion: 'Un Excel con una gestión por fila.',
    columnas: (
      <>
        <li><strong>Para ubicar la cuenta</strong> (una basta): N° cobranza, llave (filial + ID, ej. VITACURA123456), ID cliente o RUT del deudor.</li>
        <li><strong>Gestión</strong>: el texto. <strong>Tipo</strong>: Llamada, WhatsApp, Correo… (opcional).</li>
        <li><strong>Fecha</strong>, <strong>Persona</strong> y <strong>Próximo contacto</strong> (opcionales).</li>
      </>
    ),
    titulo: '¿Subir estas gestiones?',
    detalle: (n: number) => <p>Se van a registrar <strong>{n.toLocaleString('es-CL')} gestiones</strong> como masivas.
      Las filas con errores no se suben. Si algo sale mal, el administrador puede deshacer la carga completa.</p>,
    cuenta: (r?: ResultadoCarga | null) => r?.gestiones_creadas ?? 0,
  },
  acuerdos: {
    ruta: '/importar/acuerdos', plantilla: '/importar/plantilla-acuerdos', trabajo: 'carga_acuerdos',
    descripcion: 'Un Excel con un acuerdo de pago por fila: se registra igual que en la ficha, con el pie y las cuotas que ya se pagaron.',
    columnas: (
      <>
        <li><strong>Para ubicar la cuenta</strong> (una basta): N° cobranza, llave, ID cliente (con Filial) o RUT del deudor.</li>
        <li><strong>Monto cuota</strong>, <strong>N° cuotas</strong> y <strong>Primera cuota</strong> (fecha). Opcionales: Pie, Fecha pie, Fecha acuerdo, Monto total.</li>
        <li><strong>Cuotas pagadas</strong> y <strong>Pie pagado</strong> (Sí/No): se registran como pagos en su fecha de vencimiento y descuentan el saldo.</li>
        <li>Desglose de la cuota (opcional): <strong>Capital</strong>, <strong>Interés</strong>, <strong>Honorarios</strong>, <strong>Comisión</strong>.</li>
        <li><strong>Estado</strong>: Vigente, Pagado (paga todas las cuotas) o Suspendido (lo da de baja). <strong>Etapas</strong>: aceptado, tarjeta, notaría, legalizado, en marcha.</li>
      </>
    ),
    titulo: '¿Subir estos acuerdos?',
    detalle: (n: number) => <p>Se van a registrar <strong>{n.toLocaleString('es-CL')} acuerdos</strong> con sus pagos.
      Cada uno queda en la ficha de su cobranza como si se hubiera ingresado a mano. Las filas con errores no se suben,
      y si vuelves a subir la misma planilla, los acuerdos que ya están se saltan.</p>,
    cuenta: (r?: ResultadoCarga | null) => r?.acuerdos_creados ?? 0,
  },
  pagos: {
    ruta: '/importar/pagos', plantilla: '/importar/plantilla-pagos', trabajo: 'carga_pagos',
    descripcion: 'Un Excel con un pago por fila (por ejemplo, el recupero de meses anteriores): se registra igual que "Registrar pago" en la ficha y entra al recupero del mes de su fecha.',
    columnas: (
      <>
        <li><strong>Para ubicar la cuenta</strong> (una basta): N° cobranza, llave, ID cliente (con Filial) o RUT del deudor. Si trae N° e ID, tienen que ser de la misma cuenta.</li>
        <li><strong>Fecha pago</strong> y <strong>Monto total</strong>. Desglose (opcional): <strong>Capital</strong>, <strong>Interés</strong>, <strong>Honorarios</strong>, <strong>Comisión</strong>; si viene, tiene que sumar el total. Sin desglose, todo va a capital hasta la deuda.</li>
        <li><strong>Forma de pago</strong>, <strong>Estado pago</strong> (Pagado, Abono, Cuota), <strong>Comprobante</strong> y <strong>Observaciones</strong> (opcionales).</li>
        <li><strong>Quedan GGCC</strong> (Sí): el capital quedó pagado pero faltan los gastos de cobranza; la cobranza queda "Pendiente GGCC".</li>
        <li>Si la cobranza tiene acuerdo, el pago va a la primera cuota sin pagar (o a la de <strong>N° cuota</strong>; 0 = pie).</li>
        <li>Si la cobranza ya estaba cerrada como pagada sin pagos (entró como "Deuda saldada"), el pago solo suma al recupero: no cambia el saldo.</li>
      </>
    ),
    titulo: '¿Subir estos pagos?',
    detalle: (n: number) => <p>Se van a registrar <strong>{n.toLocaleString('es-CL')} pagos</strong>. Cada uno queda en la ficha
      de su cobranza (con su gestión, en la fecha del pago) y entra al recupero de su mes. Las filas con errores no se suben,
      y si vuelves a subir la misma planilla, los pagos que ya están (misma cobranza, fecha y monto) se saltan.</p>,
    cuenta: (r?: ResultadoCarga | null) => r?.pagos_creados ?? 0,
  },
} as const

function CargaPorFila({ tipo, retomar }: { tipo: 'gestiones' | 'acuerdos' | 'pagos'; retomar: TrabajoReciente | null }) {
  const cfg = POR_FILA[tipo]
  const yo = useAuth().usuario?.id
  const qc = useQueryClient()
  const [clienteId, setClienteId] = useEnMemoria(`${yo}.${tipo}.clienteId`, '')
  const [archivo, setArchivo] = useEnMemoria<File | null>(`${yo}.${tipo}.archivo`, null)
  const [revisionId, setRevisionId] = useEnMemoria<string | null>(`${yo}.${tipo}.revisionId`, null)
  const [subidaId, setSubidaId] = useEnMemoria<string | null>(`${yo}.${tipo}.subidaId`, null)
  const [descartado, setDescartado] = useEnMemoria<string | null>(`${yo}.${tipo}.descartado`, null)
  const [confirmando, setConfirmando] = useState(false)
  const [error, setError] = useState('')
  const { data: clientes } = useQuery({
    queryKey: ['clientes'],
    queryFn: async () => (await api.get<Cliente[]>('/clientes/')).data,
  })
  const enviar = useMutation({
    mutationFn: async ({ f, simular }: { f: File; simular: boolean }) => {
      const form = new FormData()
      form.append('archivo', f)
      if (clienteId) form.append('cliente_id', clienteId)
      if (simular) form.append('simular', 'true')
      return (await api.post<{ trabajo_id: string }>(cfg.ruta, form)).data.trabajo_id
    },
    onSuccess: (id, { f, simular }) => {
      setError('')
      vigilarTrabajo(qc, { id, tipo: cfg.trabajo, archivo: f.name })
      if (simular) { setRevisionId(id); return }
      setConfirmando(false); setSubidaId(id)
    },
    onError: (e) => setError(mensajeDeError(e)),
  })
  useAvisoAlSalir(enviar.isPending)
  const { data: revisado } = useTrabajo(revisionId)
  const retomada = retomar && retomar.id !== descartado && retomar.id !== revisionId && !retomar.resumen.simulacion ? retomar.id : null
  const activo = subidaId ?? retomada

  return (
    <>
      {activo ? (
        <section className="tarjeta carga-tarjeta">
          <h2>Subiendo {archivo?.name ?? retomar?.archivo ?? tipo}</h2>
          <Progreso trabajoId={activo} />
          <button className="btn btn-secundario separado"
            onClick={() => { setSubidaId(null); setDescartado(activo); setArchivo(null); setRevisionId(null) }}>
            Cargar otro archivo
          </button>
        </section>
      ) : (
        <div className="carga-pasos">
          <section className="tarjeta carga-tarjeta">
            <h2><span className="paso-numero">1</span> Archivo</h2>
            <p className="carga-descripcion">
              {cfg.descripcion} Primero se revisa completo y te muestra el resultado;
              recién al confirmar se guarda.
            </p>
            <details className="carga-mas">
              <summary>Qué columnas lleva</summary>
              <ul className="lista-ayuda">{cfg.columnas}</ul>
            </details>
            <label className="carga-campo">
              Cliente <span className="suave">(si el archivo usa ID y no trae la columna Cliente)</span>
              <select value={clienteId} onChange={(e) => { setClienteId(e.target.value); setRevisionId(null) }}>
                <option value="">Cualquiera</option>
                {clientes?.map((c) => <option key={c.id} value={c.id}>{c.nombre_fantasia ?? c.razon_social}</option>)}
              </select>
            </label>
            <div className="carga-botones">
              <label className="btn btn-primario subir-archivo">
                {enviar.isPending && !confirmando ? 'Enviando…' : archivo ? 'Elegir otro archivo' : 'Elegir el Excel'}
                <input type="file" accept=".xlsx,.xlsm" hidden disabled={enviar.isPending} onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) { setArchivo(f); setRevisionId(null); enviar.mutate({ f, simular: true }) }
                }} />
              </label>
              <button className="btn btn-secundario" onClick={() => descargarArchivo(cfg.plantilla)}>
                Descargar formato
              </button>
            </div>
            {archivo && <p className="carga-archivo">{archivo.name}</p>}
            {error && <div className="alerta-error">{error}</div>}
          </section>

          {revisionId && (
            <section className="tarjeta carga-tarjeta">
              <h2><span className="paso-numero">2</span> Revisión</h2>
              <Progreso trabajoId={revisionId}
                revision={{ tipo, alSubir: archivo ? () => setConfirmando(true) : undefined, subiendo: enviar.isPending,
                  alDescartar: () => { setRevisionId(null); setArchivo(null) } }} />
            </section>
          )}
        </div>
      )}

      {confirmando && archivo && (
        <ConfirmarSubida
          titulo={cfg.titulo}
          detalle={cfg.detalle(cfg.cuenta(revisado?.resultado))}
          pendiente={enviar.isPending} error={error}
          alConfirmar={() => enviar.mutate({ f: archivo, simular: false })} alCancelar={() => setConfirmando(false)} />
      )}
      {tipo === 'gestiones' && <CargasAnteriores />}
    </>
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
