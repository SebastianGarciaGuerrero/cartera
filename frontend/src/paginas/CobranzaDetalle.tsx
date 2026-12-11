import { Fragment, useState } from 'react'
import Volver from '../componentes/Volver'
import { useParams, Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, descargarArchivo, mensajeDeError } from '../api/client'
import { refrescarCaso } from '../api/refrescar'
import type { Acuerdo, AcuerdoDetalle, CobranzaDetalle as Ficha, DeudorDetalle, Gestion } from '../api/tipos'
import {
  EtiquetaEstado, EtiquetaReincidente, copiar, NOMBRE_CONTACTO, NOMBRE_ESTADO, NOMBRE_DOCUMENTO, Plata, fechaLegible, fechaLocal, rutConPuntos,
  soloDigitos,
} from '../componentes/utiles'
import Finanzas from '../componentes/Finanzas'
import { useCampos, VistaCamposExtra } from '../componentes/CamposExtra'
import { useAuth } from '../auth'
import MensajePago from '../componentes/MensajePago'
import EnlaceDeudor from '../componentes/EnlaceDeudor'
import RegistrarGestion from '../componentes/RegistrarGestion'
import type { ResultadoGestion } from '../componentes/RegistrarGestion'
import { NuevoRecordatorio } from './Agenda'
import CicloVida, { DetalleCiclo, useCiclo } from '../componentes/CicloVida'
import { EtiquetaResolucion, useResoluciones } from '../componentes/Resolucion'
import { usePagos } from '../componentes/HistorialPagos'
import MenuDesplegable from '../componentes/MenuDesplegable'
import Documentos from '../componentes/Documentos'
import PagosCobranza from '../componentes/TablaPagos'
import LineaTiempo from '../componentes/LineaTiempo'
import EditarMonto from '../componentes/EditarMonto'

// La pantalla más usada del sistema: la ficha de una cobranza.
//  - Arriba, siempre a la vista: quién debe, a quién, cuánto, en qué etapa
//    está y cómo contactarlo (llamar, WhatsApp, correo, mensaje de pago).
//  - Debajo, en pestañas: Gestiones (registrar la siguiente y el historial),
//    Acuerdos, Pagos, Datos del caso, Documentos y Judicial.
// Los pagos se registran por un solo camino: "Registrar pago" (arriba) o
// "Pagar" en una cuota abren el mismo formulario, que deja su gestión.
// La pestaña va en la dirección (?ver=pagos), así un aviso o la agenda
// pueden abrir la ficha directo donde corresponde.

export type PestanaCobranza = 'gestiones' | 'acuerdos' | 'pagos' | 'datos' | 'documentos' | 'judicial'
const PESTANAS: PestanaCobranza[] = ['gestiones', 'acuerdos', 'pagos', 'datos', 'documentos', 'judicial']

export default function CobranzaDetalle() {
  const { id } = useParams()
  const { usuario, etiqueta, tiene, puede, esAdmin } = useAuth()
  const [params, setParams] = useSearchParams()
  const [mensaje, setMensaje] = useState(false)
  const [enlace, setEnlace] = useState(false)
  const [editarMonto, setEditarMonto] = useState(false)

  const { data: cob, isLoading } = useQuery({
    queryKey: ['cobranza', id],
    queryFn: async () => (await api.get<Ficha>(`/cobranzas/${id}`)).data,
  })

  // Contactos y si es reincidente (esta cobranza es una cuenta aparte de las anteriores).
  const { data: deudor } = useQuery({
    queryKey: ['deudor', cob?.deudor?.id],
    enabled: Boolean(cob?.deudor?.id),
    queryFn: async () => (await api.get<DeudorDetalle>(`/deudores/${cob!.deudor!.id}`)).data,
  })

  const { data: gestiones } = useQuery({
    queryKey: ['gestiones', id],
    queryFn: async () =>
      (await api.get<Gestion[]>('/gestiones/', { params: { cobranza_id: id } })).data,
  })
  const { data: pagos } = usePagos({ cobranza_id: id })
  // Misma consulta que "Registrar gestión": la pestaña "Acuerdos" muestra cuántos hay (es la lista; crear es "Nuevo acuerdo").
  const { data: acuerdos } = useQuery({
    queryKey: ['acuerdos', id],
    enabled: Boolean(id),
    queryFn: async () => (await api.get<Acuerdo[]>('/acuerdos/', { params: { cobranza_id: id } })).data,
  })
  const { data: ciclo } = useCiclo(id ?? '')
  const { data: resoluciones } = useResoluciones(id ? [id] : [])
  const { data: campos } = useCampos('cobranza', cob?.cliente_id)

  // Resultado y cuota elegidos en "Registrar gestión" (la pestaña de pagos puede abrirlo).
  const [resultado, setResultado] = useState<ResultadoGestion>('gestion')
  const [cuota, setCuota] = useState('')
  const [renegocia, setRenegocia] = useState<AcuerdoDetalle | null>(null)

  const conJudicial = tiene('judicial')
  const judicialista = usuario?.rol === 'abogado' || usuario?.rol === 'procurador'
  const pedida = params.get('ver') as PestanaCobranza | null
  const pestana: PestanaCobranza = pedida && PESTANAS.includes(pedida) && (pedida !== 'judicial' || conJudicial)
    ? pedida : judicialista && conJudicial ? 'judicial' : 'gestiones'

  function irA(p: PestanaCobranza) {
    setParams((actual) => {
      const nuevos = new URLSearchParams(actual)
      nuevos.set('ver', p)
      return nuevos
    }, { replace: true })
  }
  function abrirFormulario(r: ResultadoGestion, cuotaId = '') {
    setResultado(r)
    setCuota(cuotaId)
    irA('gestiones')
    window.setTimeout(() => {
      document.getElementById('registrar-gestion')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 0)
  }

  if (isLoading || !cob) return <div className="pantalla-carga">Cargando ficha…</div>

  const contactos = (deudor?.contactos ?? []).filter((c) => c.activo)
  const celular = contactos.find((c) => ['celular', 'whatsapp'].includes(c.tipo))
    ?? contactos.find((c) => c.tipo === 'telefono')
  const correo = contactos.find((c) => c.tipo === 'email')
  const vigentes = (pagos ?? []).filter((p) => !p.anulado_at)
  const pagosVigentes = vigentes.length
  const pagado = vigentes.reduce((s, p) => s + Number(p.monto), 0)
  const original = Number(cob.monto_original)
  const avance = original > 0 ? Math.min(100, Math.round(((original - Number(cob.monto_actual)) / original) * 100)) : 0
  const hayCamposExtra = (campos ?? []).some((c) => cob.datos_extra?.[c.clave] !== undefined && cob.datos_extra?.[c.clave] !== '')

  const pestanas: [PestanaCobranza, string, number | null][] = [
    ['gestiones', 'Gestiones', gestiones?.length ?? null],
    ['acuerdos', 'Acuerdos', acuerdos?.length || null],
    ['pagos', 'Pagos', pagosVigentes || null],
    ['datos', 'Datos del caso', null],
    ['documentos', 'Documentos', null],
    ...(conJudicial ? [['judicial', 'Judicial', ciclo?.causas.length || null] as [PestanaCobranza, string, number | null]] : []),
  ]

  return (
    <div className="pagina-ancha">
      <header className="ficha-caso">
        <Volver a="/cobranzas" nombre="Cartera" />
        {/* Cabecera en una línea: quién, en qué etapa está, sus datos y las acciones (agrupadas en menús).
            La etapa tiene ancho tope, así lo que viene después no se corre según lo larga que sea. */}
        <div className="ficha-tarjeta">
          <div className="ficha-l1">
            <div className="ficha-l1-fila">
              <button type="button" className="ficha-caso-numero copiable" title="Copiar el N° de cobranza"
                onClick={() => copiar(String(cob.numero), 'N° copiado')}>N° {cob.numero}</button>
              <h1>{cob.deudor?.nombre ?? 'Sin deudor'}</h1>
              {/* En qué está hoy: la etapa de resolución con su detalle (el informe general dice lo mismo) */}
              {resoluciones?.[cob.id] ? (
                <EtiquetaResolucion r={resoluciones[cob.id]} conDetalle
                  extra={`Estado: ${NOMBRE_ESTADO[cob.estado]}${cob.situacion && ['activa', 'acuerdo_pago', 'judicial'].includes(cob.estado)
                    ? '\nClic para registrar que la situación se resolvió.' : ''}`}
                  alClic={cob.situacion && ['activa', 'acuerdo_pago', 'judicial'].includes(cob.estado)
                    ? () => abrirFormulario('situacion') : undefined} />
              ) : <EtiquetaEstado estado={cob.estado} situacion={cob.situacion} />}
              {cob.deudor?.en_boletin_comercial && <span className="etiqueta etiqueta-dicom">DICOM</span>}
              {deudor?.reincidente && <EtiquetaReincidente cerradas={deudor.cobranzas_cerradas ?? 0} />}
              <span className="ficha-caso-meta">
                {cob.deudor && (
                  <Link to={`/deudores?id=${cob.deudor.id}`} title="Ver todas sus cobranzas y contactos" className="mono">
                    {rutConPuntos(cob.deudor.rut)}
                  </Link>
                )}
                <span className="ficha-cliente" title={`${cob.cliente?.nombre_fantasia ?? cob.cliente?.razon_social ?? '—'}${cob.filial ? ` · ${cob.filial.nombre}` : ''}`}>
                  {cob.cliente?.nombre_fantasia ?? cob.cliente?.razon_social ?? '—'}{cob.filial && ` · ${cob.filial.nombre}`}
                </span>
                {cob.id_externo && (
                  <button type="button" className="ficha-id mono copiable" title={`Copiar ${etiqueta('id_externo', 'ID cliente')}`}
                    onClick={() => copiar(cob.id_externo!, 'ID copiado')}>ID {cob.id_externo}</button>
                )}
                <span>Ejecutivo: <strong>{cob.ejecutivo_nombre ?? 'sin asignar'}</strong></span>
              </span>
              <div className="ficha-der">
                {esAdmin && (
                  <button type="button" className="btn btn-chico btn-secundario" onClick={() => setEditarMonto(true)}
                    title="Solo administración: cambiar el monto que debe (no es un pago)">Editar datos</button>
                )}
                <MenuDesplegable etiqueta="Contactar" primario items={[
                  ...(celular ? [
                    { texto: 'Llamar', detalle: celular.valor, href: `tel:${celular.valor.replace(/[^\d+]/g, '')}` },
                    { texto: 'WhatsApp', detalle: celular.valor, href: `https://wa.me/${soloDigitos(celular.valor)}`, externo: true },
                  ] : []),
                  ...(correo ? [{ texto: 'Correo', detalle: correo.valor, href: `mailto:${correo.valor}` }] : []),
                  ...(!celular && !correo ? [{ texto: 'Sin teléfono ni correo', deshabilitado: true }] : []),
                  'separador' as const,
                  ...(tiene('mensaje_pago') ? [{ texto: 'Mensaje de pago', detalle: 'texto listo para enviar', al: () => setMensaje(true) }] : []),
                  ...(tiene('portal_deudor') && cob.deudor ? [{ texto: 'Enlace para el deudor', al: () => setEnlace(true) }] : []),
                ]} />
              </div>
            </div>
          </div>
          <CicloVida cobranza={cob}
            deuda={(
              <span className="ficha-deuda">
                <span className="cifra"><span className="suave">Llegó con</span> <strong><Plata valor={cob.monto_original} /></strong></span>
                <span className="cifra"><span className="suave">Pagó</span> <strong className="texto-verde"><Plata valor={pagado} /></strong></span>
                <span className="cifra">
                  <span className="suave">Debe</span>{' '}
                  <strong className={Number(cob.monto_actual) > 0 ? 'texto-rojo-fuerte' : 'texto-verde'}><Plata valor={cob.monto_actual} /></strong>
                  <span className="medidor" title={`${avance} % del capital recuperado`}><span style={{ width: `${avance}%` }} /></span>
                </span>
              </span>
            )}
            extras={[
              ...(Number(cob.monto_actual) > 0
                ? [{ texto: 'Pagó el total', detalle: 'saldo + honorarios, solo confirmas', al: () => abrirFormulario('pago', 'total') }]
                : []),
              { texto: 'Historial de pagos', al: () => irA('pagos') },
              { texto: 'Informe de gestiones', al: () => descargarArchivo(`/documentos/informe-gestiones/${cob.id}`, undefined, 'Generando el informe de gestiones…') },
              { texto: 'Estado de cuenta', al: () => descargarArchivo(`/documentos/estado-cuenta/${cob.id}`, undefined, 'Preparando el estado de cuenta…') },
            ]} />
        </div>
      </header>

      <nav className="pestanas pestanas-ficha" aria-label="Secciones de la cobranza">
        {pestanas.map(([clave, nombre, cantidad]) => (
          <button key={clave} className={`pestana ${pestana === clave ? 'activa' : ''}`}
            aria-current={pestana === clave ? 'page' : undefined} onClick={() => irA(clave)}>
            {nombre}{cantidad != null && <span className="pestana-cantidad">{cantidad}</span>}
          </button>
        ))}
      </nav>

      {pestana === 'gestiones' && (
        <div className="ficha-gestiones">
          <section className="tarjeta">
            <RegistrarGestion cobranza={cob} resultado={resultado} setResultado={setResultado}
              cuota={cuota} setCuota={setCuota} alAcuerdoAntiguo={() => irA('acuerdos')}
              renegocia={renegocia} alDejarRenegociacion={(listo) => { setRenegocia(null); if (listo) irA('acuerdos') }} />
            <div className="separado">
              <NuevoRecordatorio cobranzaId={cob.id} fecha={fechaLocal()} />
            </div>
          </section>
          <section className="tarjeta">
            <h2>Historial ({gestiones?.length ?? 0})</h2>
            <LineaTiempo gestiones={gestiones} />
          </section>
        </div>
      )}

      {pestana === 'pagos' && <PagosCobranza cobranzaId={cob.id} alPagar={() => abrirFormulario('pago')} />}

      {pestana === 'acuerdos' && (
        <Finanzas cobranza={cob} alPedirAcuerdo={(a) => { setRenegocia(a ?? null); abrirFormulario('acuerdo') }}
          alPagar={(cuotaId) => abrirFormulario('pago', cuotaId)} />
      )}

      {pestana === 'datos' && (
        <div className="ficha-grilla">
          <section className="tarjeta">
            <h2>Datos del caso</h2>
            {/* En grupos, una fila por dato: etiqueta a la izquierda, valor a la derecha */}
            <div className="datos-caso-grupo">
              <h3>Deudor y cliente</h3>
              <dl className="datos-caso">
                <dt>Deudor</dt>
                <dd>
                  {cob.deudor?.nombre ?? '—'}
                  {cob.deudor?.rut && <span className="dato-sub">RUT {rutConPuntos(cob.deudor.rut)}</span>}
                </dd>
                {cob.terceros.map((t) => (
                  <Fragment key={`${t.tercero_id}-${t.rol}`}>
                    <dt className="capitalizar">{t.rol.replace('_', ' ')}</dt>
                    <dd>{t.nombre}{t.rut && <span className="dato-sub">RUT {rutConPuntos(t.rut)}</span>}</dd>
                  </Fragment>
                ))}
                <dt>{etiqueta('cliente', 'Cliente')}</dt>
                <dd>
                  {cob.cliente?.nombre_fantasia ?? cob.cliente?.razon_social ?? '—'}
                  {cob.filial && <span className="dato-sub">Filial {cob.filial.nombre}</span>}
                </dd>
                <dt>Ejecutivo</dt>
                <dd>
                  {puede('cartera_gestionar')
                    ? <SelectorEjecutivo cobranzaId={cob.id} actual={cob.ejecutivo_id ?? null} />
                    : (cob.ejecutivo_nombre ?? <span className="suave">Sin asignar</span>)}
                </dd>
              </dl>
            </div>

            <div className="datos-caso-grupo">
              <h3>Cobranza</h3>
              <dl className="datos-caso">
                <dt>N° cobranza</dt>
                <dd>{cob.numero}</dd>
                <dt>{etiqueta('id_externo', 'ID cliente')}</dt>
                <dd>{cob.id_externo ?? '—'}</dd>
                <dt>Documento</dt>
                <dd>
                  {NOMBRE_DOCUMENTO[cob.tipo_documento] ?? cob.tipo_documento}
                  {cob.numero_documento && <span className="dato-sub">N° {cob.numero_documento}</span>}
                </dd>
                {cob.fecha_vencimiento_documento && (
                  <>
                    <dt>Vencimiento</dt>
                    <dd>{fechaLegible(cob.fecha_vencimiento_documento)}</dd>
                  </>
                )}
                <dt>Deuda original</dt>
                <dd><Plata valor={cob.monto_original} /></dd>
                <dt>Saldo actual</dt>
                <dd className="dato-fuerte"><Plata valor={cob.monto_actual} /></dd>
                <dt>Tipo</dt>
                <dd className="capitalizar">{cob.tipo}</dd>
                <dt>Asignada el</dt>
                <dd>{fechaLegible(cob.fecha_ingreso)}<span className="dato-sub">Fecha en que llegó a cartera</span></dd>
              </dl>
            </div>

            {hayCamposExtra && (
              <div className="datos-caso-grupo">
                <h3>Información adicional</h3>
                <dl className="datos-caso">
                  <VistaCamposExtra campos={campos} valores={cob.datos_extra} />
                </dl>
              </div>
            )}
            {cob.observaciones && <p className="observaciones">{cob.observaciones}</p>}
          </section>

          <section className="tarjeta">
            <h2>Contactos</h2>
            <BloqueContactos titulo={`Deudor · ${cob.deudor?.nombre ?? ''}`} contactos={contactos}
              direccion={[deudor?.direccion, deudor?.comuna, deudor?.ciudad].filter(Boolean).join(', ') || null} />
            {cob.terceros.map((t) => (
              <BloqueContactos key={`${t.tercero_id}-${t.rol}`}
                titulo={`${t.rol.charAt(0).toUpperCase()}${t.rol.slice(1).replace('_', ' ')} · ${t.nombre}`}
                contactos={t.contactos ?? []} direccion={t.direccion ?? null} />
            ))}
            {cob.deudor && (
              <p className="nota">
                Para agregar o quitar contactos, abre la <Link to={`/deudores?id=${cob.deudor.id}`}>ficha del deudor</Link>.
              </p>
            )}
            {tiene('portal_deudor') && cob.deudor && (
              <div className="separado">
                <h2>Portal del deudor</h2>
                <p className="suave">Un enlace para que el deudor vea su deuda, su acuerdo y sus cuotas.</p>
                <button className="btn btn-secundario" onClick={() => setEnlace(true)}>Enlace para el deudor</button>
              </div>
            )}
          </section>
        </div>
      )}

      {pestana === 'documentos' && (
        <>
          <section className="tarjeta documentos-generar">
            <h2>Generar documento</h2>
            <div className="acciones">
              <button className="btn btn-secundario" onClick={() => descargarArchivo(`/documentos/informe-gestiones/${cob.id}`, undefined, 'Generando el informe de gestiones…')}>
                Informe de gestiones
              </button>
              <button className="btn btn-secundario" onClick={() => descargarArchivo(`/documentos/estado-cuenta/${cob.id}`, undefined, 'Preparando el estado de cuenta…')}>
                Estado de cuenta
              </button>
            </div>
            <p className="nota">El acuerdo o avenimiento en Word está en la pestaña "Acuerdos".</p>
          </section>
          <Documentos cobranzaId={cob.id} />
        </>
      )}

      {pestana === 'judicial' && conJudicial && <DetalleCiclo cobranzaId={cob.id} />}

      {editarMonto && <EditarMonto cobranzaId={cob.id} actual={cob.monto_actual} alCerrar={() => setEditarMonto(false)} />}
      {mensaje && <MensajePago cobranzaId={cob.id} alCerrar={() => setMensaje(false)} />}
      {enlace && cob.deudor && (
        <EnlaceDeudor deudorId={cob.deudor.id} deudorNombre={cob.deudor.nombre} cobranzaId={cob.id}
          alCerrar={() => setEnlace(false)} />
      )}
    </div>
  )
}

function SelectorEjecutivo({ cobranzaId, actual }: { cobranzaId: string; actual: string | null }) {
  const qc = useQueryClient()
  const { data: ejecutivos } = useQuery({
    queryKey: ['cartera-ejecutivos'],
    queryFn: async () => (await api.get<{ id: string; nombre: string; abiertas: number }[]>('/cartera/ejecutivos')).data,
  })
  const cambiar = useMutation({
    mutationFn: (id: string) => api.put(`/cobranzas/${cobranzaId}`, { ejecutivo_id: id || null }),
    onSuccess: () => refrescarCaso(qc, cobranzaId),
    onError: (e) => alert(mensajeDeError(e)),
  })
  return (
    <select value={actual ?? ''} disabled={cambiar.isPending} aria-label="Ejecutivo asignado"
      onChange={(e) => cambiar.mutate(e.target.value)}>
      <option value="">Sin asignar</option>
      {ejecutivos?.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
    </select>
  )
}

/** Teléfonos numerados (Teléfono 1, 2…), correos y dirección de una persona del caso. */
function BloqueContactos({ titulo, contactos, direccion }: {
  titulo: string; contactos: { tipo: string; valor: string }[]; direccion: string | null
}) {
  const telefonos = contactos.filter((c) => c.tipo !== 'email')
  const correos = contactos.filter((c) => c.tipo === 'email')
  return (
    <div className="bloque-contactos">
      <h3>{titulo}</h3>
      {telefonos.length + correos.length === 0 && !direccion ? <p className="suave">Sin contactos registrados.</p> : (
        <ul className="lista-contactos">
          {telefonos.map((c, i) => (
            <li key={`t-${c.valor}`}><span className="suave">{NOMBRE_CONTACTO[c.tipo] ?? 'Teléfono'} {telefonos.length > 1 ? i + 1 : ''}</span><span className="mono">{c.valor}</span></li>
          ))}
          {correos.map((c, i) => (
            <li key={`e-${c.valor}`}><span className="suave">Correo {correos.length > 1 ? i + 1 : ''}</span><span className="mono">{c.valor}</span></li>
          ))}
          {direccion && <li><span className="suave">Dirección</span><span>{direccion}</span></li>}
        </ul>
      )}
    </div>
  )
}
