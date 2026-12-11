/*
 * MODO DEMO: backend simulado dentro del navegador.
 *
 * Cuando la app se compila con `npm run build:demo`, este adaptador
 * reemplaza las llamadas HTTP de axios: los datos viven en localStorage
 * del navegador de quien mira la demo. Sirve para publicar SOLO el
 * frontend (ej. Vercel) y que se pueda "jugar" con datos de práctica
 * sin servidor ni base de datos.
 *
 * Replica las reglas de negocio clave del backend real:
 *  - solo el CAPITAL descuenta el saldo de la cobranza
 *  - cuotas → pagada / pagada_parcial; todas pagadas → acuerdo cumplido
 *  - gestiones automáticas (ACUERDO DE PAGO, ABONO, Pagado)
 *  - un solo acuerdo vigente por cobranza
 */

import type { AxiosAdapter, InternalAxiosRequestConfig, AxiosResponse } from 'axios'
import * as calc from './demoCalculos'
import { etapaDe as etapaJudicial, manejarJudicial, plazosDemo, semillaJudicial } from './demoJudicial'
import type { BaseDemo, JudicialDemo } from './demoJudicial'
import { apiPredefinidas } from './demoPredefinidas'

const CLAVE_DB = 'cartera_demo_db'
const VERSION_SEMILLA = 13
const UF_DEMO = '39841.72'
const CLAVE_SESION = 'cartera_demo_sesion'
const PLANTILLA_DEMO = 'Estimado(a) {deudor}:\n\nLe escribimos de {empresa} por la deuda N° {numero} con {cliente}, cuyo saldo a la fecha es de {saldo}.\n\nPuede pagar por transferencia a:\n{datos_pago}\n\nUna vez realizado el pago, envíenos el comprobante por este medio para registrarlo y dar por cerrada su cobranza.\n\nAtentamente,\n{empresa}'

// ---------- utilidades ----------

// Sección de la agenda según el canal (código del tipo de gestión o tipo de recordatorio).
const SECCION_CANAL: Record<string, string> = {
  llamada: 'llamadas', no_contesta: 'llamadas', negativa_pago: 'llamadas', whatsapp: 'whatsapp', sms: 'whatsapp',
  email: 'correos', correo: 'correos', carta: 'correos', visita: 'visitas', tarea: 'tareas',
}

let secuencia = 1000
const uid = () => `demo-${++secuencia}-${Math.random().toString(36).slice(2, 8)}`
const ahora = () => new Date().toISOString()
// Fecha local (no UTC: en Chile de noche UTC ya es mañana).
const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

function clp(v: number): string {
  return '$' + Math.round(v).toLocaleString('es-CL')
}

// Catálogo fijo de roles (no cambia; no se guarda en localStorage).
const ROLES = [
  { id: 1, nombre: 'admin', descripcion: 'Acceso total y gestión de usuarios' },
  { id: 2, nombre: 'supervisor', descripcion: 'Ve todo, genera informes' },
  { id: 3, nombre: 'operador', descripcion: 'Gestiona sus cobranzas' },
  { id: 4, nombre: 'viewer', descripcion: 'Solo lectura' },
  { id: 5, nombre: 'abogado', descripcion: 'Causas judiciales, escritos y plazos' },
  { id: 6, nombre: 'procurador', descripcion: 'Actuaciones, notificaciones y plazos' },
  { id: 7, nombre: 'mandante', descripcion: 'Portal de clientes: ve solo su cartera' },
]

// En la demo la organización tiene el plan más completo.
const FUNCIONES_DEMO = [
  'cobranzas', 'deudores', 'gestiones', 'acuerdos', 'pagos', 'informes', 'carga_masiva',
  'documentos', 'campos_personalizados', 'agenda', 'mensaje_pago', 'judicial',
  'portal_mandantes', 'portal_deudor', 'recordatorios', 'comunicaciones', 'calculadora_369',
  'envio_automatico', 'pagos_en_linea', 'api',
]

// Tipos de gestión de sistema, con el mismo código estable que el backend.
const TIPOS_SISTEMA: [string, string, string][] = [
  ['Llamada telefónica', 'llamada', 'contacto'], ['Email enviado', 'email', 'contacto'],
  ['WhatsApp', 'whatsapp', 'contacto'], ['Carta de cobranza', 'carta', 'contacto'],
  ['Acuerdo de pago', 'acuerdo', 'pago'], ['Visita en terreno', 'visita', 'contacto'],
  ['Nota interna', 'nota', 'otro'], ['Gestión automática', 'automatica', 'otro'],
  ['Cobranza ingresada al sistema', 'ingreso', 'otro'], ['Demanda presentada', 'demanda', 'judicial'],
  ['Pagaré ejecutado', 'documento_ejecutado', 'judicial'], ['Acuerdo incumplido', 'acuerdo_incumplido', 'negativo'],
  ['Abono', 'abono', 'pago'], ['Pagado', 'pagado', 'pago'], ['No contesta', 'no_contesta', 'contacto'],
  ['Promesa de pago', 'promesa_pago', 'pago'], ['Negativa de pago', 'negativa_pago', 'negativo'],
  ['SMS enviado', 'sms', 'contacto'],
  ['Gasto judicial', 'gasto', 'judicial'], ['Trámite judicial', 'tramite', 'judicial'],
  ['Embargo', 'embargo', 'judicial'], ['Cambio de etapa', 'etapa', 'otro'], ['Cambio de datos', 'cambio_datos', 'otro'],
  ['Pago anulado', 'pago_anulado', 'pago'], ['Eliminada de cartera', 'eliminada_cartera', 'otro'],
  ['Acuerdo dado de baja', 'acuerdo_baja', 'negativo'],
  // Situaciones que se marcan como resultado de la gestión (migración 0023).
  ['Reclamo', 'situacion_reclamo', 'negativo'], ['Pendiente GGCC', 'situacion_solo_gastos', 'pago'],
  ['Pago por confirmar', 'situacion_pago_por_confirmar', 'pago'], ['Suspendida por el cliente', 'situacion_suspendida_cliente', 'otro'],
  ['Deudor fallecido', 'situacion_fallecido', 'negativo'], ['Sin datos de contacto', 'situacion_sin_contacto', 'negativo'],
  ['Otra situación', 'situacion_otra', 'otro'], ['Situación resuelta', 'situacion_fin', 'otro'],
  // Migración 0027.
  ['Deudor en quiebra', 'situacion_quiebra', 'negativo'], ['Inubicable', 'situacion_inubicable', 'negativo'],
  ['Antieconómico demandar', 'situacion_antieconomico', 'otro'],
]
const NOMBRE_SITUACION: Record<string, string> = {
  reclamo: 'Reclamo', solo_gastos: 'Pendiente GGCC', pago_por_confirmar: 'Pago por confirmar',
  suspendida_cliente: 'Suspendida por el cliente', fallecido: 'Deudor fallecido', sin_contacto: 'Sin datos de contacto',
  quiebra: 'Deudor en quiebra', inubicable: 'Inubicable', antieconomico: 'Antieconómico demandar', otra: 'Otra situación',
}

// Quita la contraseña antes de devolver un usuario (nunca se expone) y
// agrega los campos que entrega el backend real.
function sinPassword<T extends { password?: string; rol_id: number; cliente_id: string | null }>(u: T) {
  const { password: _p, ...seguro } = u
  return {
    ...seguro,
    rol_nombre: ROLES.find((r) => r.id === u.rol_id)?.nombre ?? null,
    mfa_activo: false, debe_cambiar_password: false, bloqueado: false,
  }
}

function sumarMeses(fechaISO: string, meses: number): string {
  const [a, m, d] = fechaISO.split('-').map(Number)
  const totalMeses = (m - 1) + meses
  const anio = a + Math.floor(totalMeses / 12)
  const mes = (totalMeses % 12) + 1
  const ultimoDia = new Date(anio, mes, 0).getDate()
  const dia = Math.min(d, ultimoDia)
  const dd = String(dia).padStart(2, '0')
  const mm = String(mes).padStart(2, '0')
  return `${anio}-${mm}-${dd}`
}

// Dígito verificador de un RUT chileno (módulo 11) para que los datos de
// práctica tengan RUTs con formato válido.
function digitoVerificadorRut(cuerpo: number): string {
  let suma = 0
  let mult = 2
  for (let n = cuerpo; n > 0; n = Math.floor(n / 10)) {
    suma += (n % 10) * mult
    mult = mult === 7 ? 2 : mult + 1
  }
  const resto = 11 - (suma % 11)
  if (resto === 11) return '0'
  if (resto === 10) return 'K'
  return String(resto)
}

function sinAcentos(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

// Genera N deudores + sus cobranzas ficticias en la filial Costa (id 7)
// del cliente cl-1. Todo inventado y determinístico (mismo resultado en
// cada reseed): sirve para poblar la demo sin usar datos reales.
function generarCasosDemo(cantidad: number, numeroInicial: number) {
  const nombres = ['José', 'María', 'Juan', 'Ana', 'Luis', 'Carmen', 'Pedro', 'Rosa', 'Carlos', 'Javiera', 'Diego', 'Fernanda', 'Matías', 'Camila', 'Sebastián', 'Valentina', 'Francisco', 'Antonia', 'Cristóbal', 'Catalina', 'Felipe', 'Isidora', 'Benjamín', 'Martina', 'Vicente']
  const apellidos = ['González', 'Muñoz', 'Rojas', 'Díaz', 'Pérez', 'Soto', 'Contreras', 'Silva', 'Martínez', 'Sepúlveda', 'Morales', 'Rodríguez', 'López', 'Fuentes', 'Hernández', 'Torres', 'Araya', 'Flores', 'Espinoza', 'Castillo', 'Tapia', 'Reyes', 'Gutiérrez', 'Vergara', 'Cortés']
  const comunas = ['Santiago', 'Maipú', 'Puente Alto', 'La Florida', 'Las Condes', 'Ñuñoa', 'Providencia', 'San Bernardo', 'Conchalí', 'Recoleta', 'Peñalolén', 'La Pintana', 'Quilicura', 'Renca', 'Estación Central', 'Lo Espejo']
  const tiposDoc = ['pagare', 'pagare', 'pagare', 'factura', 'letra']

  const deudores = []
  const cobranzas = []

  for (let i = 0; i < cantidad; i++) {
    const nombrePila = nombres[i % nombres.length]
    const ap1 = apellidos[(i * 3) % apellidos.length]
    const ap2 = apellidos[(i * 7 + 4) % apellidos.length]
    const cuerpoRut = 9000000 + i * 53171
    const rut = `${cuerpoRut}-${digitoVerificadorRut(cuerpoRut)}`
    const comuna = comunas[i % comunas.length]
    const idDeudor = `d-s${i + 1}`
    const usuario = sinAcentos(`${nombrePila}.${ap1}${i + 1}`).toLowerCase()
    const cel = `+56 9 ${String(6000 + i).padStart(4, '0')} ${String(1000 + (i * 37) % 8999).padStart(4, '0')}`

    deudores.push({
      id: idDeudor, rut, tipo: 'natural', nombre: `${nombrePila} ${ap1} ${ap2}`,
      comuna, ciudad: 'Santiago', en_boletin_comercial: i % 3 === 0, datos_extra: {},
      observaciones: null as string | null,
      contactos: [
        { id: `ct-s${i + 1}a`, deudor_id: idDeudor, tipo: 'celular', valor: cel, activo: true },
        { id: `ct-s${i + 1}b`, deudor_id: idDeudor, tipo: 'email', valor: `${usuario}@correo.cl`, activo: true },
      ],
    })

    const monto = 150000 + ((i * 17) % 60) * 25000
    const pagada = i % 6 === 5
    const tipoDoc = tiposDoc[i % tiposDoc.length]
    const mm = String((i % 6) + 1).padStart(2, '0')
    const dd = String((i % 27) + 1).padStart(2, '0')

    cobranzas.push({
      id: `cob-s${i + 1}`, numero: numeroInicial + i,
      cliente_id: 'cl-1', filial_id: 7 as number | null, deudor_id: idDeudor,
      id_externo: String(360000 + i * 7),
      monto_original: String(monto), monto_actual: pagada ? '0' : String(monto),
      tipo_documento: tipoDoc,
      numero_documento: tipoDoc === 'pagare' ? `PG-2026-${String(1000 + i)}` : null,
      fecha_vencimiento_documento: null as string | null,
      datos_extra: (i % 2 === 0 ? { prevision: 'FONASA' } : {}) as Record<string, string>,
      terceros: [] as { tercero_id: string; rol: string; nombre: string; rut: string | null }[],
      estado: pagada ? 'pagada' : 'activa', tipo: 'extrajudicial',
      fecha_ingreso: `2026-${mm}-${dd}`,
      observaciones: null as string | null,
    })
  }

  return { deudores, cobranzas }
}

// Enlace del portal del deudor. En la demo el token se guarda tal cual
// (en el servidor real solo se guarda su hash).
interface EnlaceDemo {
  deudor_id: string; token: string; created_at: string; expira_at: string; creado_por: string
  accesos: number; ultimo_acceso_at: string | null; intentos: number; bloqueado: boolean; revocado: boolean
}

// ---------- datos de práctica (semilla) ----------

function semilla() {
  const usuarios = [
    { id: 'u-admin', nombre: 'Administrador', email: 'admin@demo.cl', password: 'demo1234', rol_id: 1, activo: true, cliente_id: null as string | null },
    { id: 'u-supervisor', nombre: 'Ana Torres', email: 'ana@demo.cl', password: 'demo1234', rol_id: 2, activo: true, cliente_id: null },
    { id: 'u-operador', nombre: 'María Soto', email: 'maria@demo.cl', password: 'demo1234', rol_id: 3, activo: true, cliente_id: null },
    // Usuario del portal de clientes: ve solo la cartera de Clínica Los Andes.
    { id: 'u-mandante', nombre: 'Paula Rivas', email: 'cliente@demo.cl', password: 'demo1234', rol_id: 7, activo: true, cliente_id: 'cl-1' },
  ]
  const clientes = [
    { id: 'cl-1', rut: '96570220-7', razon_social: 'CLÍNICA LOS ANDES S.A.', nombre_fantasia: 'Clínica Los Andes' },
    { id: 'cl-2', rut: '99520000-1', razon_social: 'COMERCIAL DEL SUR SPA', nombre_fantasia: 'Comercial Sur' },
  ]
  const filiales = [
    ...['Casa Matriz', 'Norte', 'Centro', 'Sur', 'Oriente', 'Poniente', 'Costa', 'Cordillera', 'Valle']
      .map((nombre, i) => ({ id: i + 1, cliente_id: 'cl-1', nombre, activo: true })),
    { id: 10, cliente_id: 'cl-2', nombre: 'Principal', activo: true },
  ]
  const deudores = [
    {
      id: 'd-1', rut: '12345678-5', tipo: 'natural', nombre: 'Pedro Antonio González Rojas',
      comuna: 'Valparaíso', ciudad: 'Valparaíso', en_boletin_comercial: true, datos_extra: {},
      observaciones: 'Deudor del caso de práctica. Padre de la paciente.',
      contactos: [
        { id: 'ct-1', deudor_id: 'd-1', tipo: 'celular', valor: '+56 9 5678 1234', activo: true },
        { id: 'ct-2', deudor_id: 'd-1', tipo: 'email', valor: 'pedro.gonzalez@gmail.com', activo: true },
      ],
    },
    {
      id: 'd-2', rut: '15987654-3', tipo: 'natural', nombre: 'María Pérez Soto',
      comuna: 'Viña del Mar', ciudad: 'Viña del Mar', en_boletin_comercial: false, datos_extra: {}, observaciones: null,
      contactos: [
        { id: 'ct-3', deudor_id: 'd-2', tipo: 'celular', valor: '+56 9 4433 2211', activo: true },
      ],
    },
  ]
  const cobranzas = [
    {
      id: 'cob-1', numero: 20001, cliente_id: 'cl-1', filial_id: 3 as number | null, deudor_id: 'd-1',
      id_externo: '145678', monto_original: '850000', monto_actual: '705000',
      tipo_documento: 'pagare', numero_documento: 'PG-2025-0145',
      fecha_vencimiento_documento: '2026-05-31' as string | null,
      datos_extra: { prevision: 'ISAPRE' } as Record<string, string>,
      terceros: [{ tercero_id: 't-1', rol: 'paciente', nombre: 'Josefa González Pérez', rut: '25123456-K' as string | null }],
      estado: 'acuerdo_pago', tipo: 'extrajudicial',
      fecha_ingreso: '2026-06-02',
      observaciones: 'Caso ingresado vía planilla mensual del cliente. Paciente menor de edad atendida por urgencia.',
    },
    {
      id: 'cob-2', numero: 20002, cliente_id: 'cl-1', filial_id: 3, deudor_id: 'd-2',
      id_externo: '198765', monto_original: '420000', monto_actual: '420000',
      tipo_documento: 'pagare', numero_documento: null,
      fecha_vencimiento_documento: null, datos_extra: {}, terceros: [],
      estado: 'activa', tipo: 'extrajudicial',
      fecha_ingreso: '2026-06-08', observaciones: null,
    },
    {
      id: 'cob-3', numero: 20003, cliente_id: 'cl-2', filial_id: 10, deudor_id: 'd-2',
      id_externo: 'SAP-77120', monto_original: '1250000', monto_actual: '1250000',
      tipo_documento: 'factura', numero_documento: 'F-00981',
      fecha_vencimiento_documento: '2026-04-30', datos_extra: {}, terceros: [],
      estado: 'activa', tipo: 'extrajudicial',
      fecha_ingreso: '2026-06-08', observaciones: null,
    },
  ]
  const tiposGestion = TIPOS_SISTEMA.map(([nombre, codigo, categoria], i) => ({
    id: i + 1, nombre, codigo: codigo as string | null, categoria, activo: true, propio: false,
  }))

  // Campo personalizado de ejemplo: la previsión solo aplica a la clínica.
  const campos = [
    {
      id: 'campo-1', entidad: 'cobranza', clave: 'prevision', etiqueta: 'Previsión',
      tipo: 'seleccion', opciones: ['FONASA', 'ISAPRE', 'Particular'], cliente_id: 'cl-1' as string | null,
      obligatorio: false, orden: 10, activo: true,
    },
  ]
  const etiquetas: Record<string, string> = {}

  const gestiones = [
    {
      id: 'g-1', cobranza_id: 'cob-1', usuario_id: 'u-operador', tipo_id: 1 as number | null,
      descripcion: 'Primera llamada a don Pedro. Contesta. Reconoce la deuda y pide unos días para revisar su situación.',
      fecha_gestion: '2026-06-02T10:30:00', fecha_proximo_contacto: null as string | null,
    },
    {
      id: 'g-2', cobranza_id: 'cob-1', usuario_id: 'u-operador', tipo_id: 4,
      descripcion: 'Se envía carta de cobranza formal por correo certificado. Comprobante Correos Chile N° 458921.',
      fecha_gestion: '2026-06-05T15:00:00', fecha_proximo_contacto: null,
    },
    {
      id: 'g-3', cobranza_id: 'cob-1', usuario_id: 'u-operador', tipo_id: 5,
      descripcion: 'ACUERDO DE PAGO: $870.000 en 6 cuota(s) de $145.000. Primera cuota vence el 11-07-2026, última el 11-12-2026.',
      fecha_gestion: '2026-06-11T11:45:00', fecha_proximo_contacto: null,
    },
  ]
  const cuotas = Array.from({ length: 6 }, (_, i) => ({
    id: `cu-${i + 1}`, acuerdo_id: 'ac-1', numero_cuota: i + 1, monto: '145000',
    fecha_vencimiento: sumarMeses('2026-07-11', i),
    monto_pagado: i === 0 ? '145000' : '0',
    estado: i === 0 ? 'pagada' : 'pendiente',
  }))
  const acuerdos = [
    {
      id: 'ac-1', cobranza_id: 'cob-1', estado: 'vigente', fecha_acuerdo: '2026-06-11',
      fecha_termino: '2026-12-11', pie: '0', monto_total_acordado: '870000',
      numero_cuotas: 6, dia_pago: 11, fecha_primera_cuota: '2026-07-11',
      usuario_id: 'u-operador', cuotas, firma_cliente: 'sin_firmar', observaciones: null as string | null,
    },
  ]
  const historicos = Array.from({ length: 9 }, (_, i) => {
    const d = new Date(); d.setDate(10); d.setMonth(d.getMonth() - (i + 1))
    const capital = 180000 + ((i * 37) % 7) * 45000
    return {
      id: `p-h${i}`, cobranza_id: `cob-s${i * 3 + 1}`, cuota_id: null as string | null,
      fecha_pago: d.toISOString().slice(0, 10), monto: String(Math.round(capital * 1.08)),
      capital: String(capital), honorarios: String(Math.round(capital * 0.08)), intereses: '0',
      gastos_judiciales: '0', forma_pago: 'transferencia', numero_comprobante: null as string | null,
      estado_pago: 'abono', usuario_id: 'u-operador',
    }
  })
  const pagos = [
    ...historicos,
    {
      id: 'p-1', cobranza_id: 'cob-1', cuota_id: 'cu-1' as string | null, fecha_pago: '2026-07-12',
      monto: '145000', capital: '123750', honorarios: '21250',
      intereses: '0', gastos_judiciales: '0',
      forma_pago: 'transferencia', numero_comprobante: 'BCI-20260712-458912' as string | null,
      estado_pago: 'cuota', usuario_id: 'u-operador',
    },
  ]

  // 100 casos ficticios extra en la filial Costa del cliente 1, para que la
  // demo tenga volumen realista. Se anexan a los 3 casos guiados de arriba.
  const casosDemo = generarCasosDemo(100, 20004)
  deudores.push(...(casosDemo.deudores as never[]))
  cobranzas.push(...(casosDemo.cobranzas as never[]))

  // Datos de la empresa que "usa" el sistema en la demo. En la versión
  // completa se editan desde Configuración → Mi empresa.
  const empresa = {
    razon_social: 'Mi Empresa de Cobranza SpA',
    nombre_fantasia: 'Mi Empresa',
    rut: '76123456-7',
    wordmark: 'MI EMPRESA DE COBRANZA',
    bajada: 'GESTIÓN Y RECUPERO DE CARTERA',
    firma_documentos: 'Mi Empresa de Cobranza SpA',
    direccion: 'Av. Siempre Viva 1234, oficina 56',
    ciudad: 'Santiago, Chile',
    horario_atencion: 'Atención de 9 a 18 hrs.',
    telefonos: '(2) 2345 6789',
    emails: 'contacto@miempresa.cl',
    sitio_web: 'www.miempresa.cl',
    instrucciones_pago: [
      'Transferencia electrónica a la cuenta del cliente.',
      'Pago presencial en nuestras oficinas.',
    ].join('\n'),
    updated_at: ahora(),
  }

  // Agenda de ejemplo: un recordatorio para hoy y compromisos en las gestiones.
  const recordatorios = [
    { id: 'rec-1', usuario_id: 'u-admin', cobranza_id: 'cob-2' as string | null, fecha: hoy(), hora: '10:30' as string | null,
      titulo: 'Llamar a María Pérez para confirmar la transferencia', nota: null as string | null,
      estado: 'pendiente', creado_por: 'u-admin', created_at: ahora() },
  ]
  gestiones.push({
    id: 'g-4', cobranza_id: 'cob-3', usuario_id: 'u-admin', tipo_id: 16,
    descripcion: 'Se compromete a pagar la mitad esta semana.',
    fecha_gestion: ahora(), fecha_proximo_contacto: sumarMeses(hoy(), 0) as never,
  })
  const plantilla = ''
  const cobro = { pct_judicial: '10', comision_pct: '2.2491' }

  Object.assign(gestiones.find((g) => g.id === 'g-3')!, { acuerdo_id: 'ac-1' })  // la gestión que dejó ese acuerdo
  const base = { version: VERSION_SEMILLA, empresa, usuarios, clientes, filiales, deudores, cobranzas, tiposGestion, campos, etiquetas, recordatorios, plantilla, cobro, gestiones, acuerdos, pagos, enlaces: [] as EnlaceDemo[], proximoNumero: 20004 + casosDemo.cobranzas.length, judicial: undefined as JudicialDemo | undefined }
  // Causas de ejemplo, plazos, embargos y gastos (módulo judicial).
  semillaJudicial(base as unknown as BaseDemo, hoy())
  return base
}

// ---------- base de datos en localStorage ----------

type DB = ReturnType<typeof semilla>

function cargarDB(): DB {
  try {
    const crudo = localStorage.getItem(CLAVE_DB)
    if (crudo) {
      const db = JSON.parse(crudo)
      if (db.version === VERSION_SEMILLA) {
        // Tipos de gestión de sistema que se agregaron después (sin perder los datos).
        for (const [nombre, codigo, categoria] of TIPOS_SISTEMA) {
          if (!db.tiposGestion.some((t: { codigo: string | null }) => t.codigo === codigo)) {
            const id = Math.max(0, ...db.tiposGestion.map((t: { id: number }) => t.id)) + 1
            db.tiposGestion.push({ id, nombre, codigo, categoria, activo: true, propio: false })
          }
        }
        return db
      }
    }
  } catch { /* semilla nueva */ }
  const db = semilla()
  guardarDB(db)
  return db
}

function guardarDB(db: DB) {
  localStorage.setItem(CLAVE_DB, JSON.stringify(db))
}

// ---------- helpers de respuesta ----------

function ok(config: InternalAxiosRequestConfig, data: unknown, status = 200, headers: Record<string, string> = {}): AxiosResponse {
  return { data, status, statusText: 'OK', headers, config }
}

function error(status: number, detail: string) {
  return Promise.reject({
    isAxiosError: true,
    response: { status, data: { detail } },
    message: detail,
  })
}

function cuerpo(config: InternalAxiosRequestConfig): Record<string, unknown> {
  const d = config.data
  if (!d) return {}
  if (typeof d === 'string') {
    try { return JSON.parse(d) } catch { /* form-urlencoded */ }
    return Object.fromEntries(new URLSearchParams(d))
  }
  return d as Record<string, unknown>
}

// Permisos por rol, como app/permisos.py del backend (lo que no es para todos).
const PERMISOS: Record<string, string> = {
  cobranzas_crear: 'Ingresar cobranzas',
  carga_masiva: 'Carga masiva de cobranzas',
  gestiones_masivas: 'Carga masiva de gestiones',
  clientes_editar: 'Crear y editar clientes',
  judicial_causas: 'Presentar demandas y cerrar causas',
  judicial_tramites: 'Registrar trámites y embargos',
  ver_totales: 'Ver los totales de toda la cartera',
  gastos_rendir: 'Rendir y reembolsar gastos',
  cartera_gestionar: 'Asignar cartera y eliminar de cartera',
  pagos_anular: 'Anular pagos mal ingresados',
  gestiones_editar: 'Editar gestiones de otros',
  gestiones_eliminar: 'Borrar gestiones cargadas en bloque',
  informes_clientes: 'Descargar los informes de los clientes de su cartera',
}
const ROLES_AJUSTABLES = ['supervisor', 'abogado', 'procurador', 'operador', 'viewer']
const PERMISOS_DEFECTO: Record<string, string[]> = {
  supervisor: Object.keys(PERMISOS).filter((p) => p !== 'gestiones_eliminar'),
  abogado: ['judicial_causas', 'judicial_tramites'],
  procurador: ['judicial_tramites'],
  operador: ['informes_clientes'], // gestionan sus casos y bajan los informes de sus clientes
  viewer: [],
}
function permisosDe(db: DB, rol: string): string[] {
  if (rol === 'admin') return Object.keys(PERMISOS).sort()
  const ajustes = (db as { permisos?: Record<string, string[]> }).permisos ?? {}
  return [...(ajustes[rol] ?? PERMISOS_DEFECTO[rol] ?? [])].sort()
}
const RUTAS_CON_PERMISO: [string, RegExp, string][] = [
  ['POST', /^\/cobranzas\/$/, 'cobranzas_crear'],
  ['GET', /^\/cobranzas\/resumen-etapas$/, 'ver_totales'],
  ['POST', /^\/importar\/cobranzas$/, 'carga_masiva'],
  ['POST', /^\/importar\/gestiones$/, 'gestiones_masivas'],
  ['POST', /^\/importar\/acuerdos$/, 'carga_masiva'],
  ['POST', /^\/importar\/pagos$/, 'carga_masiva'],
  ['POST', /^\/(clientes|filiales)\/$/, 'clientes_editar'],
  ['PUT', /^\/(clientes|filiales)\/[^/]+$/, 'clientes_editar'],
  ['DELETE', /^\/(clientes|filiales)\/[^/]+$/, 'clientes_editar'],
  ['POST', /^\/judicial\/causas$/, 'judicial_causas'],
  ['PUT', /^\/judicial\/causas\/[^/]+$/, 'judicial_causas'],
  ['POST', /^\/judicial\/causas\/[^/]+\/(cobranzas|terminar)$/, 'judicial_causas'],
  ['POST', /^\/judicial\/causas\/[^/]+\/(tramites|embargos)$/, 'judicial_tramites'],
  ['PUT', /^\/judicial\/embargos\/[^/]+$/, 'judicial_tramites'],
  ['GET', /^\/gastos\/resumen$/, 'ver_totales'],
  ['*', /^\/gastos\/(reembolsar|rendiciones)/, 'gastos_rendir'],
  ['GET', /^\/exportar\//, 'ver_totales'],
  ['*', /^\/cartera\//, 'cartera_gestionar'],
  ['POST', /^\/pagos\/[^/]+\/anular$/, 'pagos_anular'],
]

function usuarioDelToken(config: InternalAxiosRequestConfig, db: DB) {
  const auth = String(config.headers?.Authorization ?? '')
  const id = auth.replace('Bearer demo-token-', '')
  return db.usuarios.find((u) => u.id === id) ?? db.usuarios[0]
}

function gestionAutomatica(db: DB, cobranza_id: string, usuario_id: string, codigoTipo: string, descripcion: string,
                           fecha_proximo_contacto: string | null = null, fecha_gestion: string = ahora()) {
  const tipo = db.tiposGestion.find((t) => t.codigo === codigoTipo)
  const gestion = {
    id: uid(), cobranza_id, usuario_id, tipo_id: tipo?.id ?? null,
    descripcion, fecha_gestion, fecha_proximo_contacto,
  }
  db.gestiones.push(gestion)
  return gestion
}

// Gestiones editables (como el backend): cada edición guarda la versión anterior.
interface VersionDemo {
  version: number; fecha_gestion: string; tipo_id: number | null; descripcion: string
  fecha_proximo_contacto: string | null; editada_por: string | null; editada_at: string | null
}
type GestionDemo = DB['gestiones'][number] & {
  es_masivo?: boolean; ediciones?: number; editada_at?: string | null; editada_por?: string | null
  versiones?: VersionDemo[]
}
// Los tipos que pone el sistema (no se eligen ni se cambian al editar).
const TIPOS_SISTEMA_DEMO = new Set(['automatica', 'ingreso', 'acuerdo', 'abono', 'pagado', 'demanda', 'gasto', 'tramite',
  'embargo', 'etapa', 'cambio_datos', 'pago_anulado', 'eliminada_cartera', 'acuerdo_baja',
  ...Object.keys(NOMBRE_SITUACION).map((s) => `situacion_${s}`), 'situacion_fin'])

/** Acuerdo antiguo: su gestión va el día del acuerdo, a la hora de ahora. */
function momentoAcuerdo(fecha?: string | null): string {
  if (!fecha || fecha >= hoy()) return ahora()
  const ahoraLocal = new Date()
  const [a, m, d] = fecha.split('-').map(Number)
  return new Date(a, m - 1, d, ahoraLocal.getHours(), ahoraLocal.getMinutes()).toISOString()
}
const notaAntiguo = (fecha?: string | null) => (fecha && fecha < hoy()
  ? ` Acuerdo del ${ddmmaaaa(fecha)}, registrado el ${ddmmaaaa(hoy())} (las cuotas ya pagadas se marcan en Acuerdos).`
  : '')

/** Dónde coincidió una búsqueda por otros datos del deudor (como app/busqueda.py). */
function coincideDemo(q: string, d: DB['deudores'][number] | undefined): string | null {
  if (!d || q.length < 3) return null
  const digitos = q.replace(/\D/g, '')
  for (const c of d.contactos.filter((x) => x.activo)) {
    if (c.valor.toLowerCase().includes(q) || (digitos.length >= 6 && c.valor.replace(/\D/g, '').includes(digitos))) {
      return `${({ telefono: 'Teléfono', celular: 'Celular', email: 'Correo', whatsapp: 'WhatsApp' } as Record<string, string>)[c.tipo] ?? c.tipo}: ${c.valor}`
    }
  }
  const campos = d as unknown as Record<string, string | null | undefined>
  for (const [campo, nombre] of [['direccion', 'Dirección'], ['comuna', 'Comuna'], ['ciudad', 'Ciudad'],
    ['empleador', 'Empleador'], ['contacto_alt_nombre', 'Contacto alternativo']]) {
    if (campos[campo] && String(campos[campo]).toLowerCase().includes(q)) return `${nombre}: ${campos[campo]}`
  }
  return null
}

const CONTACTO_GESTION: Record<string, string> = {
  telefono: 'teléfono', celular: 'celular', email: 'correo', whatsapp: 'WhatsApp', otro: 'contacto',
}

/**
 * Dónde anotar un cambio del deudor: en UNA cobranza (la elegida, o la
 * abierta más reciente, o la última), para no duplicar gestiones entre cuentas.
 */
function cobranzaDelDeudor(db: DB, deudorId: string, elegida?: string): string[] {
  const suyas = db.cobranzas.filter((c) => c.deudor_id === deudorId).sort((a, b) => b.numero - a.numero)
  const destino = suyas.find((c) => c.id === elegida)
    ?? suyas.find((c) => ['activa', 'acuerdo_pago', 'judicial'].includes(c.estado)) ?? suyas[0]
  return destino ? [destino.id] : []
}

/** Volvió a deber después de cerrar una cobranza (como el backend). */
function reincidencia(db: DB, deudorId: string) {
  const suyas = db.cobranzas.filter((c) => c.deudor_id === deudorId)
  const cerradas = suyas.filter((c) => ['pagada', 'archivada', 'castigo'].includes(c.estado))
  const reincidente = cerradas.some((a) => suyas.some((b) => b.id !== a.id
    && b.fecha_ingreso > ((a as { fecha_cierre?: string | null }).fecha_cierre ?? a.fecha_ingreso)))
  return { reincidente, cobranzas_cerradas: cerradas.length }
}

/** Texto automático + por dónde fue el contacto + el comentario (como el backend). */
function conNota(texto: string, nota?: string | null, canal?: string | null): string {
  return [texto, canal ? `Vía: ${canal}.` : '', (nota ?? '').trim()].filter(Boolean).join('\n')
}

const ddmmaaaa = (iso: string) => iso.split('-').reverse().join('-')

interface TerminosDemo {
  renegocia_id?: string | null
  motivo_renegociacion?: string | null
  fecha_acuerdo?: string | null
  monto_total_acordado: number | string
  pie?: number | string
  fecha_pie?: string | null
  numero_cuotas: number | string
  fecha_primera_cuota: string
  dia_pago?: number | null
  cuotas?: { fecha_vencimiento: string; monto: number | string }[] | null
}

/**
 * Crea el acuerdo como el backend: cuotas iguales (o las escritas a mano) y
 * el pie como "cuota 0" en su fecha, para que salga en la agenda ese día.
 * Devuelve el texto del error si no se puede.
 */
/** Renegociar: el vigente queda sin efecto con su motivo. Devuelve el comienzo de la gestión, o null si falta algo. */
function renegociarDemo(db: DB, cobranzaId: string, id?: string | null, motivo?: string | null): string | null {
  if (!id) return ''
  const a = db.acuerdos.find((x) => x.id === id && x.cobranza_id === cobranzaId && x.estado === 'vigente')
  if (!a || (motivo ?? '').trim().length < 3) return null
  a.estado = 'renegociado'
  Object.assign(a, { motivo_termino: motivo!.trim() })
  return `ACUERDO RENEGOCIADO: el del ${ddmmaaaa(String(a.fecha_acuerdo))} queda sin efecto. Motivo: ${motivo!.trim()}.\n`
}

function crearAcuerdoDemo(db: DB, cob: DB['cobranzas'][number], datos: TerminosDemo, usuarioId: string,
                          nota?: string | null, canal?: string | null, proximo: string | null = null) {
  const sinEfecto = renegociarDemo(db, cob.id, datos.renegocia_id, datos.motivo_renegociacion)
  if (sinEfecto === null) return 'Indica por qué se renegocia el acuerdo vigente.'
  if (db.acuerdos.some((a) => a.cobranza_id === cob.id && a.estado === 'vigente')) {
    return 'La cobranza ya tiene un acuerdo vigente.'
  }
  const total = Number(datos.monto_total_acordado)
  const pie = Number(datos.pie ?? 0)
  if (pie > total) return 'El pie no puede ser mayor que el monto total acordado.'
  if (datos.fecha_acuerdo && datos.fecha_acuerdo > hoy()) return 'La fecha del acuerdo no puede ser futura.'
  const fechaAcuerdo = datos.fecha_acuerdo || hoy()
  const acuerdoId = uid()
  const cuota = (numero: number, monto: number, fecha: string) => ({
    id: uid(), acuerdo_id: acuerdoId, numero_cuota: numero, monto: String(monto),
    fecha_vencimiento: fecha, monto_pagado: '0', estado: 'pendiente' as const,
  })
  let cuotas
  if (datos.cuotas?.length) {
    const suma = datos.cuotas.reduce((s, c) => s + Number(c.monto), 0)
    if (Math.round(suma) !== Math.round(total - pie)) {
      return `Las cuotas suman ${clp(suma)} y deben sumar ${clp(total - pie)} (monto total menos el pie).`
    }
    cuotas = datos.cuotas.map((c, i) => cuota(i + 1, Number(c.monto), c.fecha_vencimiento))
  } else {
    const n = Number(datos.numero_cuotas)
    const base = Math.round((total - pie) / n)
    cuotas = Array.from({ length: n }, (_, i) =>
      cuota(i + 1, i === n - 1 ? total - pie - base * (n - 1) : base, sumarMeses(datos.fecha_primera_cuota, i)))
  }
  const fechaPie = datos.fecha_pie || fechaAcuerdo
  const nuevo = {
    id: acuerdoId, cobranza_id: cob.id, estado: 'vigente', fecha_acuerdo: fechaAcuerdo,
    fecha_termino: cuotas[cuotas.length - 1].fecha_vencimiento,
    pie: String(pie), monto_total_acordado: String(total), numero_cuotas: cuotas.length,
    dia_pago: datos.dia_pago ?? null, fecha_primera_cuota: cuotas[0].fecha_vencimiento,
    usuario_id: usuarioId, firma_cliente: 'sin_firmar', observaciones: null,
    cuotas: [...(pie > 0 ? [cuota(0, pie, fechaPie)] : []), ...cuotas],
  }
  db.acuerdos.push(nuevo as never)
  cob.estado = 'acuerdo_pago'
  const iguales = new Set(cuotas.map((c) => c.monto)).size === 1
  let texto = `${sinEfecto}ACUERDO DE PAGO: ${clp(total)} en ${cuotas.length} cuota(s)` +
    (iguales ? ` de ${clp(Number(cuotas[0].monto))}` : ' de montos distintos')
  if (pie > 0) texto += `, pie de ${clp(pie)} el ${ddmmaaaa(fechaPie)}`
  texto += `. Primera cuota vence el ${ddmmaaaa(cuotas[0].fecha_vencimiento)}, última el ${ddmmaaaa(nuevo.fecha_termino)}.`
  texto += notaAntiguo(datos.fecha_acuerdo)
  const gestion = gestionAutomatica(db, cob.id, usuarioId, 'acuerdo', conNota(texto, nota, canal), proximo,
    momentoAcuerdo(datos.fecha_acuerdo))
  Object.assign(gestion, { acuerdo_id: acuerdoId })
  return { acuerdo: nuevo, gestion }
}

// ---------- el adaptador ----------

export const adaptadorDemo: AxiosAdapter = async (config) => {
  const metodo = (config.method ?? 'get').toUpperCase()
  const url = (config.url ?? '').split('?')[0]
  const params = (config.params ?? {}) as Record<string, string>
  const db = cargarDB()

  // pequeña pausa para que se sienta real
  await new Promise((r) => setTimeout(r, 120))

  // ---- auth ----
  // La "cookie de sesión" de la demo es una marca en sessionStorage.
  const usuarioActual = (u: DB['usuarios'][number]) => ({
    id: u.id, nombre: u.nombre, email: u.email, rol_id: u.rol_id,
    rol: ROLES.find((r) => r.id === u.rol_id)?.nombre ?? 'operador',
    cliente_id: u.cliente_id, mfa_activo: false, debe_cambiar_password: false,
    organizacion: {
      id: 'org-demo', nombre: db.empresa.nombre_fantasia ?? 'Organización demo', plan: 'premium',
      estado: 'activa', funciones: FUNCIONES_DEMO, etiquetas: db.etiquetas,
    },
    permisos: permisosDe(db, ROLES.find((r) => r.id === u.rol_id)?.nombre ?? 'operador'),
  })
  const respuestaToken = (u: DB['usuarios'][number]) => ({
    access_token: `demo-token-${u.id}`, token_type: 'bearer', expira_en: 900, usuario: usuarioActual(u),
  })
  if (metodo === 'POST' && url === '/auth/login') {
    const { email, password } = cuerpo(config) as { email: string; password: string }
    const u = db.usuarios.find((x) => x.email === email && x.password === password)
    if (!u || !u.activo) return error(401, 'Email o contraseña incorrectos')
    try { sessionStorage.setItem(CLAVE_SESION, u.id) } catch { /* modo privado */ }
    return ok(config, respuestaToken(u))
  }
  if (metodo === 'POST' && url === '/auth/refresh') {
    let id: string | null = null
    try { id = sessionStorage.getItem(CLAVE_SESION) } catch { /* modo privado */ }
    const u = db.usuarios.find((x) => x.id === id)
    return u ? ok(config, respuestaToken(u)) : error(401, 'Sin sesión.')
  }
  if (metodo === 'POST' && url === '/auth/logout') {
    try { sessionStorage.removeItem(CLAVE_SESION) } catch { /* modo privado */ }
    return ok(config, null, 204)
  }
  if (metodo === 'GET' && url === '/auth/me') return ok(config, usuarioActual(usuarioDelToken(config, db)))
  if (metodo === 'PUT' && url === '/auth/cambiar-password') {
    const u = usuarioDelToken(config, db)
    const datos = cuerpo(config) as { password_actual: string; password_nueva: string }
    if (datos.password_actual !== u.password) return error(401, 'La contraseña actual no es correcta')
    if (datos.password_nueva.length < 12) return error(422, 'La contraseña debe tener al menos 12 caracteres.')
    u.password = datos.password_nueva
    guardarDB(db)
    return ok(config, null, 204)
  }

  // ---- configuración de la organización ----
  const vistaOrg = () => ({ id: 'org-demo', nombre: db.empresa.nombre_fantasia, slug: 'demo', plan: 'premium',
    estado: 'activa', funciones: FUNCIONES_DEMO, etiquetas: db.etiquetas,
    plantilla_mensaje_pago: db.plantilla || PLANTILLA_DEMO, cobro: db.cobro })
  if (metodo === 'GET' && url === '/organizacion') return ok(config, vistaOrg())
  if (metodo === 'PUT' && url === '/organizacion') {
    const datos = cuerpo(config) as { nombre?: string; etiquetas?: Record<string, string>;
      plantilla_mensaje_pago?: string; cobro?: { pct_judicial: string; comision_pct: string } }
    if (datos.etiquetas) db.etiquetas = Object.fromEntries(Object.entries(datos.etiquetas).filter(([, v]) => v))
    if (datos.nombre) db.empresa.nombre_fantasia = datos.nombre
    if (datos.plantilla_mensaje_pago !== undefined) db.plantilla = datos.plantilla_mensaje_pago
    if (datos.cobro) db.cobro = datos.cobro
    guardarDB(db)
    return ok(config, vistaOrg())
  }

  // ---- roles y permisos ----
  const rolActual = ROLES.find((r) => r.id === usuarioDelToken(config, db).rol_id)?.nombre ?? 'operador'
  const misPermisos = permisosDe(db, rolActual)
  const regla = RUTAS_CON_PERMISO.find(([m, r]) => (m === '*' || m === metodo) && r.test(url))
  if (regla && !misPermisos.includes(regla[2])) {
    return error(403, `Tu rol no permite: ${PERMISOS[regla[2]].toLowerCase()}. Pídeselo a la administración.`)
  }
  if (metodo === 'GET' && url === '/gastos/' && !params.cobranza_id && !params.causa_id && !misPermisos.includes('ver_totales')) {
    return error(403, 'Los gastos de toda la cartera los ve la administración. Ábrelos desde la cobranza o la causa.')
  }
  const vistaPermisos = () => ({
    permisos: PERMISOS,
    roles: Object.fromEntries(['admin', ...ROLES_AJUSTABLES].map((r) => [r, permisosDe(db, r)])),
    por_defecto: PERMISOS_DEFECTO,
  })
  if (metodo === 'GET' && url === '/permisos') return ok(config, vistaPermisos())
  if (metodo === 'PUT' && url === '/permisos') {
    if (rolActual !== 'admin') return error(403, 'Se requiere rol de administrador para esta operación')
    const { roles } = cuerpo(config) as { roles: Record<string, string[]> }
    if (Object.keys(roles).some((r) => !ROLES_AJUSTABLES.includes(r))) return error(422, 'Rol que no se puede ajustar')
    const base = db as { permisos?: Record<string, string[]> }
    base.permisos = { ...(base.permisos ?? {}), ...roles }
    guardarDB(db)
    return ok(config, vistaPermisos())
  }

  // ---- módulo judicial y ciclo de vida (demoJudicial.ts) ----
  const respuestaJudicial = manejarJudicial(db as unknown as BaseDemo, metodo, url, params, {
    ok: (data, status, headers) => ok(config, data, status, headers),
    error: (status, detalle) => error(status, detalle),
    cuerpo: () => cuerpo(config),
    usuarioId: usuarioDelToken(config, db).id,
    uid, hoy, ahora,
    gestion: (cobranzaId, codigo, texto) => gestionAutomatica(db, cobranzaId, usuarioDelToken(config, db).id, codigo, texto),
  })
  if (respuestaJudicial !== undefined) {
    guardarDB(db)
    return respuestaJudicial as AxiosResponse
  }

  // ---- agenda, recordatorios, UF, calculadora, mensaje de pago ----
  if (metodo === 'GET' && (url === '/agenda' || url === '/agenda/hoy' || url === '/agenda/avisos')) {
    const hoyIso = hoy()
    const d1 = new Date()
    d1.setDate(d1.getDate() + 1)
    const manana = `${d1.getFullYear()}-${String(d1.getMonth() + 1).padStart(2, '0')}-${String(d1.getDate()).padStart(2, '0')}`
    const reciente = url !== '/agenda'
    const desde = reciente ? new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10) : (params.desde ?? hoyIso.slice(0, 8) + '01')
    const hasta = url === '/agenda/avisos' ? manana : url === '/agenda/hoy' ? hoyIso : (params.hasta ?? sumarMeses(hoyIso, 1))
    const items: Record<string, unknown>[] = []
    const enRango = (f: string) => f >= desde && f <= hasta
    for (const c of db.cobranzas) {
      if (!['activa', 'acuerdo_pago', 'judicial'].includes(c.estado)) continue
      const ultima = db.gestiones.filter((g) => g.cobranza_id === c.id)
        .sort((a, b) => b.fecha_gestion.localeCompare(a.fecha_gestion))[0]
      const f = ultima?.fecha_proximo_contacto as string | null | undefined
      if (!f || !enRango(f)) continue
      const d = db.deudores.find((x) => x.id === c.deudor_id)
      const promesa = db.tiposGestion.find((t) => t.id === ultima.tipo_id)?.codigo === 'promesa_pago'
      const canal = db.tiposGestion.find((t) => t.id === ultima.tipo_id)?.codigo ?? ''
      items.push({ tipo: promesa ? 'promesa' : 'contacto', fecha: f, hora: null,
        seccion: promesa ? 'promesas' : (SECCION_CANAL[canal] ?? 'llamadas'),
        titulo: promesa ? `Promesa de pago: ${d?.nombre}` : `Contactar a ${d?.nombre}`,
        detalle: ultima.descripcion, atrasado: f < hoyIso, cobranza_id: c.id, numero_cobranza: c.numero,
        deudor: d?.nombre, monto: Number(c.monto_actual), responsable_id: ultima.usuario_id,
        recordatorio_id: null, cuota_id: null })
    }
    const limiteBaja = sumarMeses(hoyIso, -3)
    for (const a of db.acuerdos.filter((x) => x.estado === 'vigente')) {
      const c = db.cobranzas.find((x) => x.id === a.cobranza_id)
      if (!c || !['activa', 'acuerdo_pago', 'judicial'].includes(c.estado)) continue
      const d = db.deudores.find((x) => x.id === c?.deudor_id)
      // Acuerdo para dar de baja: cuotas atrasadas y 3 meses sin pagos de cuota.
      const impagas = a.cuotas.filter((q) => q.estado !== 'pagada')
      const atrasadas = impagas.filter((q) => q.fecha_vencimiento < hoyIso)
      const ultimoPago = db.pagos.filter((x) => !(x as { anulado_at?: string }).anulado_at
        && a.cuotas.some((q) => q.id === x.cuota_id)).map((x) => x.fecha_pago).sort().pop()
      const desdeCuando = ultimoPago ?? impagas.map((q) => q.fecha_vencimiento).sort()[0]
      if (atrasadas.length && desdeCuando && desdeCuando <= limiteBaja && enRango(hoyIso)) {
        const monto = atrasadas.reduce((s, q) => s + Number(q.monto) - Number(q.monto_pagado), 0)
        items.push({ tipo: 'baja', seccion: 'bajas', fecha: hoyIso, hora: null, atrasado: false,
          titulo: `Acuerdo para dar de baja: ${d?.nombre}`,
          detalle: `${atrasadas.length} cuota(s) atrasada(s) por ${clp(monto)}; ${ultimoPago ? `sin pagos de cuota desde el ${ultimoPago}` : 'nunca pagó'}.`,
          cobranza_id: c.id, numero_cobranza: c.numero, deudor: d?.nombre, monto, responsable_id: a.usuario_id,
          recordatorio_id: null, cuota_id: null, acuerdo_id: a.id })
      }
      for (const cu of a.cuotas) {
        if (cu.estado === 'pagada' || !enRango(cu.fecha_vencimiento)) continue
        const saldo = Number(cu.monto) - Number(cu.monto_pagado)
        items.push({ tipo: 'cuota', fecha: cu.fecha_vencimiento, hora: null,
          titulo: cu.numero_cuota === 0 ? `Pie del acuerdo: ${d?.nombre}` : `Cuota ${cu.numero_cuota}/${a.numero_cuotas}: ${d?.nombre}`,
          detalle: `Por pagar ${clp(saldo)}`,
          atrasado: cu.fecha_vencimiento < hoyIso, cobranza_id: c?.id, numero_cobranza: c?.numero, deudor: d?.nombre,
          monto: saldo, responsable_id: a.usuario_id, recordatorio_id: null, cuota_id: cu.id,
          seccion: cu.fecha_vencimiento < hoyIso ? 'cuotas_vencidas' : 'cuotas' })
      }
    }
    for (const r of db.recordatorios.filter((x) => ['pendiente', 'hecho'].includes(x.estado) && enRango(x.fecha))) {
      const c = db.cobranzas.find((x) => x.id === r.cobranza_id)
      items.push({ tipo: 'recordatorio', fecha: r.fecha, hora: r.hora, titulo: r.titulo, detalle: r.nota,
        seccion: SECCION_CANAL[(r as { tipo?: string }).tipo ?? 'tarea'] ?? 'tareas',
        atrasado: r.fecha < hoyIso, cobranza_id: r.cobranza_id, numero_cobranza: c?.numero ?? null,
        deudor: db.deudores.find((x) => x.id === c?.deudor_id)?.nombre ?? null, monto: null, responsable_id: r.usuario_id,
        recordatorio_id: r.id, cuota_id: null, hecho: r.estado === 'hecho' })
    }
    items.push(...plazosDemo(db as unknown as BaseDemo, desde, hasta, hoyIso).map((i) => ({ ...i, seccion: 'plazos' })))
    const hechas = new Set((db as unknown as { hechos?: string[] }).hechos ?? [])
    for (const i of items) {
      if (!i.recordatorio_id) i.clave = `${i.tipo}:${i.cuota_id ?? i.acuerdo_id ?? i.causa_id ?? i.cobranza_id}:${i.fecha}`
      i.hecho = i.hecho === true || hechas.has(String(i.clave))
      if (i.hecho) i.atrasado = false
    }
    if (reciente) items.splice(0, items.length, ...items.filter((i) => !i.hecho))
    items.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)))
    if (url === '/agenda/avisos') {
      return ok(config, { atrasados: items.filter((i) => String(i.fecha) < hoyIso), hoy: items.filter((i) => i.fecha === hoyIso),
        manana: items.filter((i) => i.fecha === manana) })
    }
    return ok(config, items)
  }
  if (metodo === 'POST' && url === '/agenda/hecho') {
    const { clave, hecho } = cuerpo(config) as { clave: string; hecho: boolean }
    const base = db as unknown as { hechos?: string[] }
    base.hechos = [...(base.hechos ?? []).filter((x) => x !== clave), ...(hecho ? [clave] : [])]
    guardarDB(db)
    return ok(config, null, 204)
  }
  if (metodo === 'GET' && url === '/recordatorios') {
    return ok(config, db.recordatorios.filter((r) =>
      (!params.cobranza_id || r.cobranza_id === params.cobranza_id) && r.estado === 'pendiente'))
  }
  if (metodo === 'POST' && url === '/recordatorios') {
    const datos = cuerpo(config) as Record<string, string | null>
    const u = usuarioDelToken(config, db)
    const nuevo = { id: uid(), usuario_id: u.id, cobranza_id: datos.cobranza_id ?? null, fecha: String(datos.fecha),
      hora: datos.hora ?? null, titulo: String(datos.titulo), nota: datos.nota ?? null, estado: 'pendiente',
      tipo: datos.tipo ?? 'tarea',
      creado_por: u.id, created_at: ahora() }
    db.recordatorios.push(nuevo)
    guardarDB(db)
    return ok(config, nuevo, 201)
  }
  if (metodo === 'PUT' && /^\/recordatorios\/[^/]+$/.test(url)) {
    const r = db.recordatorios.find((x) => x.id === url.split('/')[2])
    if (!r) return error(404, 'Recordatorio no encontrado')
    Object.assign(r, cuerpo(config))
    guardarDB(db)
    return ok(config, r)
  }
  if (metodo === 'GET' && url === '/indicadores/uf') {
    return ok(config, { fecha: hoy(), valor: UF_DEMO, fuente: 'demo' })
  }
  if (metodo === 'POST' && url.startsWith('/calculadora/')) {
    const d = cuerpo(config) as Record<string, unknown>
    // % judicial: el elegido, el del cliente de la cobranza o el general (como el backend).
    const clienteDe = db.clientes.find((c) => c.id === db.cobranzas.find((x) => x.id === d.cobranza_id)?.cliente_id) as { pct_honorarios_judicial?: string | null } | undefined
    const pct = Number(d.pct_judicial ?? clienteDe?.pct_honorarios_judicial ?? db.cobro.pct_judicial)
    try {
      if (url === '/calculadora/honorarios') {
        return ok(config, { ...calc.aTexto(calc.honorarios(Number(d.capital), d.uf ? Number(d.uf) : null, String(d.modalidad), pct)), pct_judicial: String(pct) })
      }
      if (url === '/calculadora/abono') {
        const h = calc.aTexto(calc.capitalDesdeAbono(Number(d.abono), d.uf ? Number(d.uf) : null, String(d.modalidad), pct))
        const abono = Math.round(Number(d.abono))
        return ok(config, { ...h, total_honorarios: String(abono - Number(h.capital)), total_deuda: String(abono), pct_judicial: String(pct) })
      }
      const plan = calc.acuerdo({ ...d, pct_judicial: pct })
      if (url === '/calculadora/acuerdo') {
        return ok(config, { ...plan, pct_judicial: d.modalidad === 'judicial' ? String(pct) : null })
      }
      if (url === '/calculadora/acuerdo/crear') {
        const cob = db.cobranzas.find((c) => c.id === d.cobranza_id)
        if (!cob) return error(404, 'Cobranza no encontrada')
        const sinEfecto = renegociarDemo(db, cob.id, d.renegocia_id as string | undefined, d.motivo_renegociacion as string | undefined)
        if (sinEfecto === null) return error(422, 'Indica por qué se renegocia el acuerdo vigente.')
        if (db.acuerdos.some((a) => a.cobranza_id === cob.id && a.estado === 'vigente')) {
          return error(400, 'La cobranza ya tiene un acuerdo vigente.')
        }
        const u = usuarioDelToken(config, db)
        const fechaAcuerdo = d.fecha_acuerdo ? String(d.fecha_acuerdo) : hoy()
        if (fechaAcuerdo > hoy()) return error(422, 'La fecha del acuerdo no puede ser futura.')
        const acuerdoId = uid()
        const nuevo = {
          id: acuerdoId, cobranza_id: cob.id, estado: 'vigente', fecha_acuerdo: fechaAcuerdo,
          fecha_termino: plan.cuotas[plan.cuotas.length - 1].fecha, pie: plan.abono_inicial,
          monto_total_acordado: plan.gran_total, numero_cuotas: plan.numero_cuotas, dia_pago: null,
          fecha_primera_cuota: String(d.fecha_primera_cuota), usuario_id: u.id, firma_cliente: 'sin_firmar', observaciones: null,
          cuotas: [
            // El pie como cuota 0 (sale en la agenda el día que se paga).
            ...(Number(plan.abono_inicial) > 0 ? [{ id: uid(), acuerdo_id: acuerdoId, numero_cuota: 0,
              monto: plan.abono_inicial, fecha_vencimiento: String(d.fecha_pie || fechaAcuerdo), monto_pagado: '0',
              estado: 'pendiente', capital: plan.capital_pie, intereses: '0', honorarios: plan.honorarios_pie,
              gastos_judiciales: '0', comision: '0' }] : []),
            ...plan.cuotas.map((f) => ({ id: uid(), acuerdo_id: acuerdoId, numero_cuota: f.numero, monto: f.total,
              fecha_vencimiento: String(f.fecha), monto_pagado: '0', estado: 'pendiente', capital: f.capital,
              intereses: f.intereses, honorarios: f.honorarios, gastos_judiciales: f.gastos_judiciales, comision: f.comision })),
          ],
        }
        db.acuerdos.push(nuevo as never)
        cob.estado = 'acuerdo_pago'
        const gestionAcuerdo = gestionAutomatica(db, cob.id, u.id, 'acuerdo', `${sinEfecto}ACUERDO DE PAGO: ${plan.texto}${notaAntiguo(d.fecha_acuerdo ? String(d.fecha_acuerdo) : null)}`,
          null, momentoAcuerdo(d.fecha_acuerdo ? String(d.fecha_acuerdo) : null))
        Object.assign(gestionAcuerdo, { acuerdo_id: acuerdoId })
        guardarDB(db)
        return ok(config, nuevo, 201)
      }
    } catch (e) {
      return error(422, (e as Error).message)
    }
  }
  if (metodo === 'GET' && /^\/cobranzas\/[^/]+\/mensaje-pago$/.test(url)) {
    const c = db.cobranzas.find((x) => x.id === url.split('/')[2])
    if (!c) return error(404, 'Cobranza no encontrada')
    const d = db.deudores.find((x) => x.id === c.deudor_id)
    const cl = db.clientes.find((x) => x.id === c.cliente_id) as { instrucciones_pago?: string | null; nombre_fantasia: string; razon_social: string } | undefined
    const datosPago = (cl?.instrucciones_pago || db.empresa.instrucciones_pago || '').trim()
    const valores: Record<string, string> = {
      deudor: d?.nombre ?? '', nombre: (d?.nombre ?? '').split(' ')[0], saldo: clp(Number(c.monto_actual)),
      numero: String(c.numero), id_externo: c.id_externo ?? '', cliente: cl?.nombre_fantasia ?? cl?.razon_social ?? '',
      empresa: db.empresa.nombre_fantasia ?? db.empresa.razon_social, datos_pago: datosPago,
      telefono_empresa: db.empresa.telefonos ?? '', email_empresa: db.empresa.emails ?? '',
    }
    const texto = (db.plantilla || PLANTILLA_DEMO).replace(/\{(\w+)\}/g, (m, k) => valores[k] ?? m)
    const tel = d?.contactos.find((x) => x.activo && ['whatsapp', 'celular', 'telefono'].includes(x.tipo))?.valor ?? null
    const email = d?.contactos.find((x) => x.activo && x.tipo === 'email')?.valor ?? null
    const digitos = (tel ?? '').replace(/\D/g, '')
    const numero = digitos.length === 9 ? '56' + digitos : digitos
    const asunto = `Cobranza N° ${c.numero} - ${valores.cliente}`
    return ok(config, {
      texto, asunto, telefono: tel, email,
      whatsapp_url: `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`,
      mailto_url: `mailto:${email ?? ''}?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(texto)}`,
      falta_datos_pago: !datosPago,
    })
  }

  // ---- clientes y filiales (edición) ----
  if (metodo === 'POST' && url === '/clientes/') {
    const datos = cuerpo(config) as Record<string, string | null>
    const nuevo = { id: uid(), activo: true, ...datos }
    db.clientes.push(nuevo as never)
    guardarDB(db)
    return ok(config, nuevo, 201)
  }
  if (metodo === 'PUT' && /^\/clientes\/[^/]+$/.test(url)) {
    const c = db.clientes.find((x) => x.id === url.split('/')[2])
    if (!c) return error(404, 'Cliente no encontrado')
    Object.assign(c, cuerpo(config))
    guardarDB(db)
    return ok(config, c)
  }
  if (metodo === 'POST' && url === '/filiales/') {
    const datos = cuerpo(config) as { cliente_id: string; nombre: string }
    const nueva = { id: Math.max(...db.filiales.map((f) => f.id)) + 1, cliente_id: datos.cliente_id, nombre: datos.nombre, activo: true }
    db.filiales.push(nueva)
    guardarDB(db)
    return ok(config, nueva, 201)
  }
  if (metodo === 'PUT' && /^\/filiales\/\d+$/.test(url)) {
    const f = db.filiales.find((x) => x.id === Number(url.split('/')[2]))
    if (!f) return error(404, 'Filial no encontrada')
    Object.assign(f, cuerpo(config))
    guardarDB(db)
    return ok(config, f)
  }
  if (metodo === 'GET' && url === '/campos') {
    let lista = db.campos
    if (params.entidad) lista = lista.filter((c) => c.entidad === params.entidad)
    if (params.cliente_id) lista = lista.filter((c) => !c.cliente_id || c.cliente_id === params.cliente_id)
    if (!params.incluir_inactivos) lista = lista.filter((c) => c.activo)
    return ok(config, lista)
  }
  if (metodo === 'POST' && url === '/campos') {
    const datos = cuerpo(config) as Record<string, unknown> & { etiqueta: string }
    const clave = sinAcentos(datos.etiqueta).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
    if (db.campos.some((c) => c.clave === clave && c.entidad === datos.entidad)) {
      return error(400, `Ya existe un campo con la clave '${clave}'.`)
    }
    const nuevo = { id: uid(), clave, activo: true, opciones: [], cliente_id: null, obligatorio: false, orden: 0, tipo: 'texto', entidad: 'cobranza', ...datos }
    db.campos.push(nuevo as never)
    guardarDB(db)
    return ok(config, nuevo, 201)
  }
  if (metodo === 'PUT' && /^\/campos\/[^/]+$/.test(url)) {
    const c = db.campos.find((x) => x.id === url.split('/')[2])
    if (!c) return error(404, 'Campo no encontrado')
    Object.assign(c, cuerpo(config))
    guardarDB(db)
    return ok(config, c)
  }

  // ---- mi empresa ----
  if (metodo === 'GET' && url === '/empresa') return ok(config, db.empresa)
  if (metodo === 'PUT' && url === '/empresa') {
    const u = usuarioDelToken(config, db)
    if (u.rol_id !== 1) return error(403, 'Se requiere rol de administrador para esta operación')
    db.empresa = { ...db.empresa, ...(cuerpo(config) as Record<string, unknown>), updated_at: ahora() } as typeof db.empresa
    guardarDB(db)
    return ok(config, db.empresa)
  }

  // ---- catálogos ----
  if (metodo === 'GET' && url === '/clientes/') {
    return ok(config, db.clientes.filter((c) => params.solo_activos === 'false' || (c as { activo?: boolean }).activo !== false))
  }
  if (metodo === 'GET' && url === '/filiales/') {
    const lista = db.filiales.filter((f) => (!params.cliente_id || f.cliente_id === params.cliente_id)
      && (params.solo_activas === 'false' || f.activo))
    return ok(config, lista)
  }
  if (url === '/gestiones/predefinidas' || url.startsWith('/gestiones/predefinidas/')) {
    const r = apiPredefinidas(db, metodo, url, cuerpo(config), usuarioDelToken(config, db).id, uid)
    if ('error' in r) return error(r.error[0], r.error[1])
    guardarDB(db)
    return ok(config, r.datos, r.status)
  }
  if (metodo === 'GET' && url === '/gestiones/tipos') {
    // De quien consulta, últimos 90 días: cuántas gestiones de ese tipo (usos) y cuándo la última (ultimo_uso).
    const yo = usuarioDelToken(config, db).id
    const desde = Date.now() - 90 * 86_400_000
    const usos = new Map<number, number>()
    const ultimo = new Map<number, string>()
    for (const g of db.gestiones) {
      if (g.usuario_id !== yo || g.tipo_id == null || (g as { es_masivo?: boolean }).es_masivo) continue
      if (new Date(g.fecha_gestion).getTime() < desde) continue
      usos.set(g.tipo_id, (usos.get(g.tipo_id) ?? 0) + 1)
      const cuando = (g as { created_at?: string }).created_at ?? g.fecha_gestion
      if (cuando > (ultimo.get(g.tipo_id) ?? '')) ultimo.set(g.tipo_id, cuando)
    }
    const lista = params.solo_activos === 'false' ? db.tiposGestion : db.tiposGestion.filter((t) => t.activo)
    return ok(config, lista.map((t) => ({ ...t, usos: usos.get(t.id) ?? 0, ultimo_uso: ultimo.get(t.id) ?? null })))
  }
  if (metodo === 'POST' && url === '/gestiones/tipos') {
    const datos = cuerpo(config) as { nombre: string; categoria: string }
    const nuevo = { id: db.tiposGestion.length + 100, nombre: datos.nombre, codigo: null, categoria: datos.categoria, activo: true, propio: true }
    db.tiposGestion.push(nuevo)
    guardarDB(db)
    return ok(config, nuevo, 201)
  }
  if (metodo === 'PUT' && /^\/gestiones\/tipos\/\d+$/.test(url)) {
    const tipo = db.tiposGestion.find((x) => x.id === Number(url.split('/')[3]))
    if (!tipo || !tipo.propio) return error(404, 'Tipo no encontrado o es de sistema.')
    Object.assign(tipo, cuerpo(config))
    guardarDB(db)
    return ok(config, tipo)
  }

  // ---- usuarios (solo admin) ----
  if (metodo === 'GET' && url === '/usuarios/roles') return ok(config, ROLES)
  if (metodo === 'GET' && url === '/usuarios/') {
    return ok(config, db.usuarios.map(sinPassword).sort((a, b) => a.nombre.localeCompare(b.nombre)))
  }
  if (metodo === 'POST' && url === '/usuarios/') {
    const datos = cuerpo(config) as { nombre: string; email: string; password: string | null; rol_id: number;
      cliente_id?: string | null }
    if (db.usuarios.some((u) => u.email === datos.email)) {
      return error(400, 'Ese email ya está registrado.')
    }
    const nuevo = {
      id: uid(), nombre: datos.nombre, email: datos.email,
      password: datos.password ?? 'demo1234', rol_id: Number(datos.rol_id), activo: true,
      cliente_id: datos.cliente_id ?? null,
    }
    db.usuarios.push(nuevo)
    guardarDB(db)
    // En la demo no se envían correos: el usuario nuevo entra con demo1234.
    return ok(config, sinPassword(nuevo), 201, { 'x-invitacion-enviada': '0' })
  }
  if (metodo === 'POST' && /^\/usuarios\/[^/]+\/(invitar|desbloquear|reiniciar-2fa)$/.test(url)) {
    if (url.endsWith('/invitar')) return error(503, 'La demo no envía correos. Los usuarios creados acá entran con la clave demo1234.')
    return ok(config, null, 204)
  }
  const traspaso = /^\/usuarios\/([^/]+)\/(transferencia|transferir)$/.exec(url)
  if (traspaso) {
    const origen = traspaso[1]
    const pedido = (metodo === 'GET' ? params : cuerpo(config)) as { destino_id?: string; desde?: string; hasta?: string }
    const destino = pedido.destino_id
    // La demo no guarda cuándo se registró cada cosa: usa su propia fecha.
    const enPeriodo = (cuando?: string | null) => {
      const dia = !cuando ? '' : cuando.length > 10 ? new Date(cuando).toLocaleDateString('sv-SE') : cuando
      return (!pedido.desde || dia >= pedido.desde) && (!pedido.hasta || dia <= pedido.hasta)
    }
    if (pedido.desde && pedido.hasta && pedido.desde > pedido.hasta) return error(422, 'La fecha de inicio es posterior a la de término.')
    if (!db.usuarios.some((x) => x.id === origen) || !db.usuarios.some((x) => x.id === destino)) return error(404, 'Usuario no encontrado')
    if (origen === destino) return error(422, 'Elige otra cuenta: es la misma.')
    const gestionesDe = db.gestiones.filter((g) => g.usuario_id === origen && !(g as GestionDemo).es_masivo && enPeriodo(g.fecha_gestion))
    const acuerdosDe = db.acuerdos.filter((a) => a.usuario_id === origen && enPeriodo(a.fecha_acuerdo))
    const pagosDe = db.pagos.filter((x) => x.usuario_id === origen && enPeriodo(x.fecha_pago))
    const recordatoriosDe = db.recordatorios.filter((r) => (r as { usuario_id?: string }).usuario_id === origen
      && enPeriodo((r as { created_at?: string }).created_at))
    const conteo = { gestiones: gestionesDe.length, acuerdos: acuerdosDe.length, pagos: pagosDe.length,
      recordatorios: recordatoriosDe.length }
    if (metodo === 'GET') {
      return ok(config, { ...conteo, masivas_se_quedan: db.gestiones.filter((g) => g.usuario_id === origen
        && (g as GestionDemo).es_masivo && enPeriodo(g.fecha_gestion)).length })
    }
    for (const x of [...gestionesDe, ...acuerdosDe, ...pagosDe]) x.usuario_id = destino!
    for (const r of recordatoriosDe) (r as { usuario_id?: string }).usuario_id = destino
    guardarDB(db)
    return ok(config, { origen: db.usuarios.find((x) => x.id === origen)?.nombre, destino: db.usuarios.find((x) => x.id === destino)?.nombre,
      transferido: conteo })
  }
  if (metodo === 'PUT' && /^\/usuarios\/[^/]+\/password$/.test(url)) {
    const id = url.split('/')[2]
    const u = db.usuarios.find((x) => x.id === id)
    if (!u) return error(404, 'Usuario no encontrado')
    u.password = (cuerpo(config) as { password_nueva: string }).password_nueva
    guardarDB(db)
    return ok(config, null, 204)
  }
  if (metodo === 'PUT' && /^\/usuarios\/[^/]+$/.test(url)) {
    const id = url.split('/')[2]
    const u = db.usuarios.find((x) => x.id === id)
    if (!u) return error(404, 'Usuario no encontrado')
    const datos = cuerpo(config) as Partial<{ nombre: string; email: string; rol_id: number; activo: boolean;
      cliente_id: string | null }>
    const yo = usuarioDelToken(config, db)
    if (u.id === yo.id && datos.activo === false) {
      return error(400, 'No puedes desactivar tu propia cuenta.')
    }
    if (datos.email && db.usuarios.some((x) => x.email === datos.email && x.id !== id)) {
      return error(400, 'Email ya registrado')
    }
    Object.assign(u, {
      nombre: datos.nombre ?? u.nombre,
      email: datos.email ?? u.email,
      rol_id: datos.rol_id != null ? Number(datos.rol_id) : u.rol_id,
      activo: datos.activo ?? u.activo,
      cliente_id: datos.cliente_id !== undefined ? datos.cliente_id : u.cliente_id,
    })
    guardarDB(db)
    return ok(config, sinPassword(u))
  }

  // ---- deudores ----
  if (metodo === 'GET' && url === '/deudores/buscar') {
    const q = (params.q ?? '').toLowerCase()
    const abiertos = ['activa', 'acuerdo_pago', 'judicial']
    return ok(config, db.deudores
      // RUT (con o sin puntos y guion), nombre, o N°/ID de alguna de sus cobranzas.
      .filter((d) => d.rut.includes(q.replace(/\./g, '')) || d.rut.replace('-', '').includes(q.replace(/[.-]/g, ''))
        || d.nombre.toLowerCase().includes(q)
        || db.cobranzas.some((c) => c.deudor_id === d.id && (String(c.numero).includes(q) || (c.id_externo ?? '').toLowerCase().includes(q)))
        || coincideDemo(q, d) != null)
      .slice(0, 30)
      .map((d) => {
        const suyas = db.cobranzas.filter((c) => c.deudor_id === d.id)
        const abiertas = suyas.filter((c) => abiertos.includes(c.estado))
        const directa = d.nombre.toLowerCase().includes(q) || d.rut.replace('-', '').includes(q.replace(/[.-]/g, ''))
          || suyas.some((c) => String(c.numero).includes(q) || (c.id_externo ?? '').toLowerCase().includes(q))
        return { ...d, total_cobranzas: suyas.length, cobranzas_abiertas: abiertas.length,
          saldo_abierto: abiertas.reduce((s, c) => s + Number(c.monto_actual), 0), ...reincidencia(db, d.id),
          coincide: directa ? null : coincideDemo(q, d) }
      }))
  }
  if (metodo === 'GET' && url === '/deudores/') return ok(config, db.deudores)
  if (metodo === 'GET' && /^\/deudores\/[^/]+$/.test(url)) {
    const d = db.deudores.find((x) => x.id === url.split('/')[2])
    return d ? ok(config, { ...d, ...reincidencia(db, d.id) }) : error(404, 'Deudor no encontrado')
  }
  // ---- portal del deudor: enlace personal (equipo) ----
  const rutaEnlace = /^\/deudores\/([^/]+)\/enlace$/.exec(url)
  if (rutaEnlace) {
    const d = db.deudores.find((x) => x.id === rutaEnlace[1])
    if (!d) return error(404, 'Deudor no encontrado')
    const vigentes = db.enlaces.filter((x) => x.deudor_id === d.id && !x.revocado)
    const vista = (x: EnlaceDemo) => ({
      created_at: x.created_at, expira_at: x.expira_at, accesos: x.accesos, ultimo_acceso_at: x.ultimo_acceso_at,
      creado_por: db.usuarios.find((u) => u.id === x.creado_por)?.nombre ?? null, bloqueado: x.bloqueado,
    })
    if (metodo === 'GET') {
      const x = vigentes.filter((e) => e.expira_at > ahora()).pop()
      return ok(config, x ? vista(x) : null)
    }
    for (const x of vigentes) x.revocado = true
    if (metodo === 'DELETE') {
      guardarDB(db)
      return ok(config, null, 204)
    }
    const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('')
    const vence = new Date(); vence.setDate(vence.getDate() + 90)
    const nuevo: EnlaceDemo = {
      deudor_id: d.id, token, created_at: ahora(), expira_at: vence.toISOString(),
      creado_por: usuarioDelToken(config, db).id, accesos: 0, ultimo_acceso_at: null, intentos: 0,
      bloqueado: false, revocado: false,
    }
    db.enlaces.push(nuevo)
    guardarDB(db)
    const enlace = `${window.location.origin}/estado#t=${token}`
    const mensaje = `Hola ${d.nombre.split(' ')[0]}, le escribimos de ${db.empresa.nombre_fantasia}. En este enlace puede `
      + `revisar el estado de su deuda y de su convenio de pago:\n\n${enlace}\n\n`
      + 'Para abrirlo se le pedirá su RUT. El enlace es personal: no lo comparta.'
    const activos = d.contactos.filter((c) => c.activo)
    const cel = activos.find((c) => ['whatsapp', 'celular', 'telefono'].includes(c.tipo))?.valor ?? ''
    const correo = activos.find((c) => c.tipo === 'email')?.valor
    return ok(config, {
      ...vista(nuevo), url: enlace, mensaje,
      whatsapp_url: `https://wa.me/${cel.replace(/\D/g, '')}?text=${encodeURIComponent(mensaje)}`,
      mailto_url: correo ? `mailto:${correo}?subject=${encodeURIComponent('Estado de su deuda')}&body=${encodeURIComponent(mensaje)}` : null,
    }, 201)
  }

  if (metodo === 'POST' && /^\/deudores\/[^/]+\/contactos$/.test(url)) {
    const d = db.deudores.find((x) => x.id === url.split('/')[2])
    if (!d) return error(404, 'Deudor no encontrado')
    const datos = cuerpo(config) as { tipo: string; valor: string }
    const nuevo = { id: uid(), deudor_id: d.id, tipo: datos.tipo, valor: datos.valor, activo: true }
    d.contactos.push(nuevo as never)
    for (const c of cobranzaDelDeudor(db, d.id, params.cobranza_id)) {
      gestionAutomatica(db, c, usuarioDelToken(config, db).id, 'cambio_datos',
        `CONTACTO AGREGADO: ${CONTACTO_GESTION[datos.tipo] ?? datos.tipo} ${datos.valor}.`)
    }
    guardarDB(db)
    return ok(config, nuevo, 201)
  }
  if (metodo === 'DELETE' && /^\/deudores\/contactos\/[^/]+$/.test(url)) {
    const id = url.split('/')[3]
    for (const d of db.deudores) {
      for (const c of d.contactos) {
        if (c.id !== id || !c.activo) continue
        c.activo = false
        for (const cob of cobranzaDelDeudor(db, d.id, params.cobranza_id)) {
          gestionAutomatica(db, cob, usuarioDelToken(config, db).id, 'cambio_datos',
            `CONTACTO QUITADO: ${CONTACTO_GESTION[c.tipo] ?? c.tipo} ${c.valor}.`)
        }
      }
    }
    guardarDB(db)
    return ok(config, null, 204)
  }
  if (metodo === 'POST' && url === '/deudores/') {
    const datos = cuerpo(config) as Record<string, unknown> & { rut: string; contactos?: { tipo: string; valor: string }[] }
    if (db.deudores.some((d) => d.rut === datos.rut)) {
      return error(400, `Ya existe un deudor con RUT ${datos.rut}`)
    }
    const id = uid()
    const nuevo = {
      id, rut: datos.rut, tipo: (datos.tipo as string) ?? 'natural',
      nombre: datos.nombre as string, comuna: (datos.comuna as string) ?? null,
      ciudad: (datos.ciudad as string) ?? null, en_boletin_comercial: false, datos_extra: {},
      observaciones: (datos.observaciones as string) ?? null,
      contactos: (datos.contactos ?? []).map((c) => ({ id: uid(), deudor_id: id, tipo: c.tipo, valor: c.valor, activo: true })),
    }
    db.deudores.push(nuevo as never)
    guardarDB(db)
    return ok(config, nuevo, 201)
  }

  // ---- cobranzas ----
  // Etapa del ciclo de vida (en la demo se deduce del estado y las gestiones).
  const TERMINALES = ['pagada', 'archivada', 'castigo', 'eliminada']
  const ejecutivoDe = (c: DB['cobranzas'][number]) => (c as { ejecutivo_id?: string | null }).ejecutivo_id ?? null
  const etapaDe = (c: DB['cobranzas'][number]) => etapaJudicial(db as unknown as BaseDemo, c as never)
  const conNombres = (c: DB['cobranzas'][number]) => {
    const d = db.deudores.find((x) => x.id === c.deudor_id)
    const cl = db.clientes.find((x) => x.id === c.cliente_id)
    return { ...c, etapa: etapaDe(c), deudor_nombre: d?.nombre ?? null, deudor_rut: d?.rut ?? null,
      cliente_nombre: cl ? (cl.nombre_fantasia ?? cl.razon_social) : null,
      ejecutivo_id: ejecutivoDe(c), ejecutivo_nombre: db.usuarios.find((u) => u.id === ejecutivoDe(c))?.nombre ?? null,
      filial_nombre: db.filiales.find((f) => f.id === c.filial_id)?.nombre ?? null }
  }
  // Resolución de la cobranza con su etapa (versión simple de app/resolucion.py, solo para la demo).
  if (metodo === 'GET' && url === '/cobranzas/resoluciones') {
    const ETAPAS: Record<string, [string, string]> = {
      sin_contactar: ['Sin contactar', 'Aún no se habla con el deudor: sin gestiones del equipo o solo intentos sin contacto.'],
      contactado: ['Contactado sin compromiso', 'Ya hubo contacto con el deudor, pero todavía no se compromete a pagar.'],
      compromiso: ['Con compromiso', 'El deudor se comprometió: promesa de pago, acuerdo al día o abonos.'],
      en_riesgo: ['En riesgo', 'Acuerdo con cuotas atrasadas, se niega a pagar, inubicable o sin datos de contacto.'],
      en_espera: ['En espera', 'Depende de otro: reclamo, pago por confirmar, gastos de cobranza, suspendida, fallecido, quiebra, antieconómico demandar u otra.'],
      judicial: ['Judicial', 'Para demandar o con demanda: ver la resolución judicial.'],
      terminada: ['Terminada', 'Pagada, devuelta al cliente, cerrada o castigo.'],
    }
    const res = (clave: string, nombre: string, etapa: string, detalle = '') => ({
      clave, nombre, tono: 'neutro', detalle, significado: '',
      etapa: { clave: etapa, nombre: ETAPAS[etapa][0], tono: 'neutro', significado: ETAPAS[etapa][1] }, judicial: null,
    })
    const diaHoy = hoy()
    // Sin contactar / contactado: solo cuentan las gestiones del equipo (no las masivas).
    const contactoDe = (id: string) => {
      const propias = db.gestiones.filter((g) => g.cobranza_id === id && !(g as { es_masivo?: boolean }).es_masivo)
        .map((g) => db.tiposGestion.find((t) => t.id === g.tipo_id))
      if (propias.some((t) => t && ((t.categoria === 'contacto' && t.codigo !== 'no_contesta')
        || ['promesa_pago', 'negativa_pago', 'acuerdo'].includes(t.codigo ?? '')))) {
        return res('en_gestion', 'Contactado, sin compromiso', 'contactado')
      }
      const manuales = propias.filter((t) => !t || !['automatica', 'ingreso', 'cambio_datos', 'etapa'].includes(t.codigo ?? ''))
      return manuales.length ? res('intentando', 'Intentando contactar', 'sin_contactar') : res('sin_gestion', 'Sin gestiones aún', 'sin_contactar')
    }
    const ids = ([] as string[]).concat((config.params?.ids as string[] | string | undefined) ?? [])
    const salida: Record<string, unknown> = {}
    for (const id of ids) {
      const c = db.cobranzas.find((x) => x.id === id)
      if (!c) continue
      const sit = (c as { situacion?: string | null }).situacion
      const acuerdo = db.acuerdos.find((a) => a.cobranza_id === c.id && a.estado === 'vigente')
      const vencidas = acuerdo ? acuerdo.cuotas.filter((q) => q.estado !== 'pagada' && q.fecha_vencimiento < diaHoy).length : 0
      const ultima = db.gestiones.filter((g) => g.cobranza_id === c.id).sort((a, b) => b.fecha_gestion.localeCompare(a.fecha_gestion))[0]
      const codigo = ultima ? db.tiposGestion.find((t) => t.id === ultima.tipo_id)?.codigo : null
      const etapa = etapaDe(c)
      salida[id] = c.estado === 'pagada' ? res('pagado', 'Pagado', 'terminada')
        : c.estado === 'castigo' ? res('castigo', 'Castigo', 'terminada')
          : !['activa', 'acuerdo_pago', 'judicial'].includes(c.estado) ? res('cerrada', 'Cerrada', 'terminada')
            : sit ? res(sit, NOMBRE_SITUACION[sit] ?? 'Otra situación', ['inubicable', 'sin_contacto'].includes(sit) ? 'en_riesgo' : 'en_espera', (c as { situacion_nota?: string | null }).situacion_nota ?? '')
              : acuerdo && vencidas ? res('acuerdo_atrasado', 'Acuerdo con cuotas atrasadas', 'en_riesgo', `${vencidas} cuota(s) vencida(s)`)
                : acuerdo ? res('acuerdo_al_dia', 'Acuerdo de pago al día', 'compromiso')
                  : db.pagos.some((x) => x.cobranza_id === c.id && !(x as { anulado_at?: string }).anulado_at) ? res('abona_sin_acuerdo', 'Abona sin acuerdo', 'compromiso')
                    : etapa === 'para_demanda' ? res('para_demanda', 'Para demanda', 'judicial')
                      : etapa === 'judicial' ? res('judicial', 'En cobranza judicial', 'judicial')
                        : codigo === 'promesa_pago' ? res('promesa', 'Promesa de pago', 'compromiso')
                          : codigo === 'negativa_pago' ? res('negativa', 'Se niega a pagar', 'en_riesgo')
                            : contactoDe(c.id)
    }
    return ok(config, salida)
  }
  if (metodo === 'GET' && url === '/cobranzas/buscar') {
    const q = (params.q ?? '').toLowerCase()
    const lista = db.cobranzas.filter((c) => {
      const d = db.deudores.find((x) => x.id === c.deudor_id)
      return String(c.numero).includes(q) || (c.id_externo ?? '').toLowerCase().includes(q)
        || d?.rut.includes(q.replace(/\./g, '')) || d?.rut.replace('-', '').includes(q.replace(/[.-]/g, ''))
        || d?.nombre.toLowerCase().includes(q) || coincideDemo(q, d) != null
    })
    // Primero lo exacto y lo que termina en lo escrito (como el backend).
    const peso = (c: (typeof lista)[number]) => String(c.numero) === q || (c.id_externo ?? '').toLowerCase() === q ? 0
      : (c.id_externo ?? '').toLowerCase().endsWith(q) ? 1 : 2
    lista.sort((a, b) => peso(a) - peso(b) || a.numero - b.numero)
    return ok(config, lista.slice(0, Number(params.limit) || 50).map((c) => {
      const d = db.deudores.find((x) => x.id === c.deudor_id)
      const directa = String(c.numero).includes(q) || (c.id_externo ?? '').toLowerCase().includes(q)
        || d?.nombre.toLowerCase().includes(q) || d?.rut.replace('-', '').includes(q.replace(/[.-]/g, ''))
      return { ...conNombres(c), coincide: directa ? null : coincideDemo(q, d) }
    }))
  }
  if (metodo === 'GET' && url === '/cobranzas/') {
    let lista = db.cobranzas
    if (params.estado === 'pendiente_ggcc') {
      lista = lista.filter((c) => (c as { situacion?: string | null }).situacion === 'solo_gastos'
        && ['activa', 'acuerdo_pago', 'judicial'].includes(c.estado))
    } else if (params.estado) lista = lista.filter((c) => c.estado === params.estado)
    if (params.cliente_id) lista = lista.filter((c) => c.cliente_id === params.cliente_id)
    if (params.filial_id) lista = lista.filter((c) => String(c.filial_id) === String(params.filial_id))
    if (params.deudor_id) lista = lista.filter((c) => c.deudor_id === params.deudor_id)
    if (String(params.sin_ejecutivo) === 'true') lista = lista.filter((c) => !ejecutivoDe(c))
    else if (params.ejecutivo_id) lista = lista.filter((c) => ejecutivoDe(c) === params.ejecutivo_id)
    if (params.etapa === 'termino') lista = lista.filter((c) => TERMINALES.includes(c.estado))
    else if (params.etapa) lista = lista.filter((c) => !TERMINALES.includes(c.estado) && etapaDe(c) === params.etapa)
    if (params.saldo_min) lista = lista.filter((c) => Number(c.monto_actual) >= Number(params.saldo_min))
    if (params.saldo_max) lista = lista.filter((c) => Number(c.monto_actual) <= Number(params.saldo_max))
    const skip = Number(params.skip) || 0
    const limit = Number(params.limit) || 100
    const pagina = lista.slice(skip, skip + limit).map(conNombres)
    return ok(config, pagina, 200, { 'x-total-count': String(lista.length) })
  }
  if (metodo === 'GET' && url === '/cobranzas/resumen-etapas') {
    const lista = db.cobranzas.filter((c) => !params.cliente_id || c.cliente_id === params.cliente_id)
    return ok(config, ['ingreso', 'extrajudicial', 'para_demanda', 'judicial', 'termino'].map((etapa) => {
      const de = lista.filter((c) => etapa === 'termino' ? TERMINALES.includes(c.estado)
        : !TERMINALES.includes(c.estado) && etapaDe(c) === etapa)
      return { etapa, cantidad: de.length, saldo: String(de.reduce((s, c) => s + Number(c.monto_actual), 0)) }
    }))
  }
  if (metodo === 'GET' && /^\/cobranzas\/[^/]+$/.test(url)) {
    const c = db.cobranzas.find((x) => x.id === url.split('/')[2])
    if (!c) return error(404, 'Cobranza no encontrada')
    return ok(config, {
      ...conNombres(c),
      cliente: db.clientes.find((x) => x.id === c.cliente_id) ?? null,
      filial: db.filiales.find((x) => x.id === c.filial_id) ?? null,
      deudor: db.deudores.find((x) => x.id === c.deudor_id) ?? null,
    })
  }
  if (metodo === 'POST' && url === '/cobranzas/') {
    const datos = cuerpo(config) as Record<string, string | number | null>
    if (datos.id_externo && db.cobranzas.some((c) => c.cliente_id === datos.cliente_id && c.id_externo === datos.id_externo)) {
      return error(400, 'El ID cliente ya existe para ese cliente')
    }
    const nueva = {
      id: uid(), numero: db.proximoNumero++,
      cliente_id: datos.cliente_id as string, filial_id: (datos.filial_id as number) ?? null,
      deudor_id: datos.deudor_id as string, id_externo: (datos.id_externo as string) ?? null,
      monto_original: String(datos.monto_original), monto_actual: String(datos.monto_original),
      tipo_documento: (datos.tipo_documento as string) ?? 'pagare',
      numero_documento: (datos.numero_documento as string) ?? null,
      fecha_vencimiento_documento: (datos.fecha_vencimiento_documento as string) ?? null,
      datos_extra: (datos.datos_extra as unknown as Record<string, string>) ?? {},
      terceros: [],
      estado: 'activa', tipo: 'extrajudicial',
      fecha_ingreso: hoy(), observaciones: (datos.observaciones as string) ?? null,
    }
    db.cobranzas.push(nueva as never)
    guardarDB(db)
    return ok(config, nueva, 201)
  }

  // ---- gestiones ----
  if (metodo === 'GET' && url === '/gestiones/') {
    const delDeudor = params.deudor_id
      ? new Set(db.cobranzas.filter((c) => c.deudor_id === params.deudor_id).map((c) => c.id)) : null
    const lista = db.gestiones
      .filter((g) => (!params.cobranza_id || g.cobranza_id === params.cobranza_id) && (!delDeudor || delDeudor.has(g.cobranza_id)))
      .sort((a, b) => b.fecha_gestion.localeCompare(a.fecha_gestion))
      .map((g) => {
        const { versiones: _v, ...resto } = g as GestionDemo
        return {
          ...resto,
          es_masivo: resto.es_masivo ?? false,
          ediciones: resto.ediciones ?? 0,
          usuario_nombre: db.usuarios.find((u) => u.id === g.usuario_id)?.nombre ?? null,
          editada_por_nombre: db.usuarios.find((u) => u.id === resto.editada_por)?.nombre ?? null,
          ...(() => {
            const p = db.pagos.find((x) => x.id === (g as { pago_id?: string }).pago_id) as { anulado_at?: string; motivo_anulacion?: string } | undefined
            const a = db.acuerdos.find((x) => x.id === (g as { acuerdo_id?: string }).acuerdo_id) as { estado: string; motivo_termino?: string } | undefined
            const va = a as { estado: string; version?: number } | undefined
            return { acuerdo_corregido: va?.estado === 'corregido' || (va?.version ?? 0) > ((g as { acuerdo_version?: number }).acuerdo_version ?? 0),
              acuerdo_renegociado: a?.estado === 'renegociado', acuerdo_motivo: a?.motivo_termino ?? null, pago_anulado_at: p?.anulado_at ?? null, pago_motivo_anulacion: p?.motivo_anulacion ?? null }
          })(),
        }
      })
    return ok(config, lista)
  }
  const gestionVersiones = /^\/gestiones\/([^/]+)\/versiones$/.exec(url)
  if (metodo === 'GET' && gestionVersiones) {
    const g = db.gestiones.find((x) => x.id === gestionVersiones[1]) as GestionDemo | undefined
    if (!g) return error(404, 'Gestión no encontrada')
    const nombre = (id: string | null | undefined) => db.usuarios.find((u) => u.id === id)?.nombre ?? null
    const tipoNombre = (id: number | null) => db.tiposGestion.find((t) => t.id === id)?.nombre ?? null
    const lista = (g.versiones ?? []).map((v) => ({
      version: v.version, actual: false, fecha_gestion: v.fecha_gestion, tipo_id: v.tipo_id, tipo_nombre: tipoNombre(v.tipo_id),
      descripcion: v.descripcion, fecha_proximo_contacto: v.fecha_proximo_contacto,
      escrita_por: v.version ? nombre(v.editada_por) : nombre(g.usuario_id), escrita_at: v.version ? v.editada_at : g.fecha_gestion,
    }))
    lista.push({
      version: g.ediciones ?? 0, actual: true, fecha_gestion: g.fecha_gestion, tipo_id: g.tipo_id, tipo_nombre: tipoNombre(g.tipo_id),
      descripcion: g.descripcion, fecha_proximo_contacto: g.fecha_proximo_contacto,
      escrita_por: g.ediciones ? nombre(g.editada_por) : nombre(g.usuario_id), escrita_at: g.ediciones ? g.editada_at ?? null : g.fecha_gestion,
    })
    return ok(config, lista)
  }
  const gestionPut = /^\/gestiones\/([^/]+)$/.exec(url)
  if (metodo === 'PUT' && gestionPut && gestionPut[1] !== 'tipos') {
    const g = db.gestiones.find((x) => x.id === gestionPut[1]) as GestionDemo | undefined
    if (!g) return error(404, 'Gestión no encontrada')
    const u = usuarioDelToken(config, db)
    const codigo = db.tiposGestion.find((t) => t.id === g.tipo_id)?.codigo ?? ''
    const conPermiso = misPermisos.includes('gestiones_editar')
    if (!conPermiso && (g.usuario_id !== u.id || TIPOS_SISTEMA_DEMO.has(codigo))) {
      return error(403, g.usuario_id === u.id
        ? 'Las gestiones que deja el sistema (acuerdo, pago, cambios…) solo las corrige la administración.'
        : 'Solo puedes editar tus propias gestiones. Pídeselo a la administración.')
    }
    const datos = cuerpo(config) as { fecha_gestion?: string; tipo_id?: number | null; descripcion?: string; fecha_proximo_contacto?: string | null }
    const cambios: Partial<GestionDemo> = {}
    if (datos.descripcion !== undefined) {
      if (!datos.descripcion.trim()) return error(422, 'Escribe qué pasó en la gestión.')
      if (datos.descripcion.trim() !== g.descripcion) cambios.descripcion = datos.descripcion.trim()
    }
    if (datos.fecha_gestion !== undefined) {
      if (new Date(datos.fecha_gestion).getTime() > Date.now() + 5 * 60 * 1000) return error(422, 'La fecha de la gestión no puede ser futura.')
      if (new Date(datos.fecha_gestion).getTime() !== new Date(g.fecha_gestion).getTime()) cambios.fecha_gestion = datos.fecha_gestion
    }
    if (datos.tipo_id !== undefined && datos.tipo_id !== g.tipo_id) {
      const nuevo = db.tiposGestion.find((t) => t.id === datos.tipo_id)?.codigo ?? ''
      if (TIPOS_SISTEMA_DEMO.has(codigo) || codigo === 'promesa_pago') return error(422, 'El tipo de esta gestión lo puso el sistema y no se cambia.')
      if (TIPOS_SISTEMA_DEMO.has(nuevo) || nuevo === 'promesa_pago') return error(422, 'Ese tipo lo pone el sistema solo; elige otro.')
      cambios.tipo_id = datos.tipo_id
    }
    if (datos.fecha_proximo_contacto !== undefined && datos.fecha_proximo_contacto !== g.fecha_proximo_contacto) {
      cambios.fecha_proximo_contacto = datos.fecha_proximo_contacto
    }
    if (Object.keys(cambios).length > 0) {
      g.versiones = [...(g.versiones ?? []), {
        version: g.ediciones ?? 0, fecha_gestion: g.fecha_gestion, tipo_id: g.tipo_id, descripcion: g.descripcion,
        fecha_proximo_contacto: g.fecha_proximo_contacto, editada_por: g.editada_por ?? null, editada_at: g.editada_at ?? null,
      }]
      Object.assign(g, cambios, { ediciones: (g.ediciones ?? 0) + 1, editada_por: u.id, editada_at: ahora() })
      guardarDB(db)
    }
    const { versiones: _v, ...resto } = g
    return ok(config, { ...resto, ediciones: resto.ediciones ?? 0, usuario_nombre: db.usuarios.find((x) => x.id === g.usuario_id)?.nombre ?? null,
      editada_por_nombre: db.usuarios.find((x) => x.id === resto.editada_por)?.nombre ?? null })
  }
  if (metodo === 'POST' && url === '/gestiones/') {
    const datos = cuerpo(config) as { cobranza_id: string; tipo_id?: number; descripcion: string }
    const u = usuarioDelToken(config, db)
    const nueva = {
      id: uid(), cobranza_id: datos.cobranza_id, usuario_id: u.id,
      tipo_id: datos.tipo_id ?? null, descripcion: datos.descripcion,
      fecha_gestion: ahora(), fecha_proximo_contacto: null,
    }
    db.gestiones.push(nueva)
    guardarDB(db)
    return ok(config, nueva, 201)
  }
  if (metodo === 'POST' && url === '/gestiones/completa') {
    // Gestión en un paso: solo gestión, promesa de pago o acuerdo (como el backend).
    const datos = cuerpo(config) as {
      cobranza_id: string; resultado?: 'gestion' | 'promesa' | 'acuerdo' | 'situacion'; tipo_id?: number | null
      descripcion?: string | null; fecha_proximo_contacto?: string | null
      promesa?: { fecha: string; monto?: number | null } | null; acuerdo?: TerminosDemo | null
      situacion?: string | null
    }
    const cob = db.cobranzas.find((c) => c.id === datos.cobranza_id)
    if (!cob) return error(404, 'Cobranza no encontrada')
    const u = usuarioDelToken(config, db)
    const canal = datos.tipo_id != null ? db.tiposGestion.find((t) => t.id === datos.tipo_id)?.nombre ?? null : null
    const nota = (datos.descripcion ?? '').trim() || null
    const resultado = datos.resultado ?? 'gestion'
    let gestion
    if (resultado === 'gestion') {
      if (!nota) return error(422, 'Escribe qué pasó en la gestión.')
      gestion = {
        id: uid(), cobranza_id: cob.id, usuario_id: u.id, tipo_id: datos.tipo_id ?? null,
        descripcion: nota, fecha_gestion: ahora(), fecha_proximo_contacto: datos.fecha_proximo_contacto ?? null,
      }
      db.gestiones.push(gestion)
    } else if (resultado === 'promesa') {
      const p = datos.promesa
      if (!p?.fecha) return error(422, 'Indica la fecha de la promesa de pago.')
      if (p.fecha < hoy()) return error(422, 'La fecha de la promesa no puede ser anterior a hoy.')
      const texto = `PROMESA DE PAGO${p.monto ? ` de ${clp(Number(p.monto))}` : ''} para el ${ddmmaaaa(p.fecha)}.`
      gestion = gestionAutomatica(db, cob.id, u.id, 'promesa_pago', conNota(texto, nota, canal), p.fecha)
    } else if (resultado === 'situacion') {
      // Reclamo, solo gastos…: la resolución del informe general (como app/resolucion.py).
      const marca = cob as { situacion?: string | null; situacion_nota?: string | null; situacion_desde?: string | null }
      const elegida = datos.situacion
      if (!elegida) return error(422, 'Elige la situación de la cobranza.')
      const reabre = cob.estado === 'pagada' && elegida === 'solo_gastos'
      if (!['activa', 'acuerdo_pago', 'judicial'].includes(cob.estado) && !reabre) {
        return error(422, 'La cobranza está cerrada: su resolución sale del cierre (pagada, castigo…).')
      }
      if (reabre) {
        // Pagó el capital, no los gastos de cobranza: vuelve a estar abierta.
        cob.estado = 'activa'
        Object.assign(cob, { motivo_cierre: null, fecha_cierre: null })
      }
      let texto: string
      let codigo: string
      if (elegida === 'ninguna') {
        if (!marca.situacion) return error(422, 'La cobranza no tiene una situación marcada.')
        texto = `SITUACIÓN RESUELTA: deja de estar en «${NOMBRE_SITUACION[marca.situacion]}». La resolución vuelve a calcularse sola.`
        Object.assign(marca, { situacion: null, situacion_nota: null, situacion_desde: null })
        codigo = 'situacion_fin'
      } else {
        if (!NOMBRE_SITUACION[elegida]) return error(422, 'Situación desconocida.')
        if (elegida === 'otra' && !nota) return error(422, 'Escribe cuál es la situación.')
        texto = `${NOMBRE_SITUACION[elegida].toUpperCase()}.`
        if (marca.situacion && marca.situacion !== elegida) texto += ` Antes: ${NOMBRE_SITUACION[marca.situacion]}.`
        if (marca.situacion !== elegida) marca.situacion_desde = hoy()
        marca.situacion = elegida
        marca.situacion_nota = nota ? nota.slice(0, 300) : null
        codigo = `situacion_${elegida}`
        if (reabre) texto += ' La cobranza sigue abierta hasta que se paguen los gastos de cobranza.'
        // Como app/resolucion.py (REVISAR_SITUACION): suspendida o reclamo, en 20 días a la agenda.
        const revision = ({
          suspendida_cliente: ['Revisar estado de cuenta: suspendida por el cliente', 'revisar el estado de cuenta'],
          reclamo: ['Revisar respuesta del reclamo', 'revisar la respuesta del reclamo'],
        } as Record<string, [string, string]>)[elegida]
        if (revision && marca.situacion_desde === hoy() && !db.recordatorios.some((r) =>
          r.cobranza_id === cob.id && r.estado === 'pendiente' && r.titulo === revision[0])) {
          const revisar = new Date(); revisar.setDate(revisar.getDate() + 20)
          const fecha = `${revisar.getFullYear()}-${String(revisar.getMonth() + 1).padStart(2, '0')}-${String(revisar.getDate()).padStart(2, '0')}`
          db.recordatorios.push({ id: uid(), usuario_id: u.id, cobranza_id: cob.id, fecha, hora: null,
            titulo: revision[0], nota: nota ?? null, estado: 'pendiente',
            tipo: 'tarea', creado_por: u.id, created_at: ahora() } as never)
          texto += ` Recordatorio para ${revision[1]} el ${ddmmaaaa(fecha)}.`
        }
      }
      gestion = gestionAutomatica(db, cob.id, u.id, codigo, conNota(texto, nota, canal), datos.fecha_proximo_contacto ?? null)
    } else {
      if (!datos.acuerdo) return error(422, 'Faltan los términos del acuerdo.')
      const creado = crearAcuerdoDemo(db, cob, datos.acuerdo, u.id, nota, canal, datos.fecha_proximo_contacto ?? null)
      if (typeof creado === 'string') return error(400, creado)
      gestion = creado.gestion
    }
    guardarDB(db)
    return ok(config, gestion, 201)
  }

  // ---- acuerdos ----
  if (metodo === 'GET' && url === '/acuerdos/') {
    return ok(config, db.acuerdos.filter((a) => !params.cobranza_id || a.cobranza_id === params.cobranza_id))
  }
  if (metodo === 'GET' && url !== '/acuerdos/seguimiento' && /^\/acuerdos\/[^/]+$/.test(url)) {
    const a = db.acuerdos.find((x) => x.id === url.split('/')[2])
    return a ? ok(config, a) : error(404, 'Acuerdo no encontrado')
  }
  if (metodo === 'POST' && url === '/acuerdos/') {
    const datos = cuerpo(config) as unknown as TerminosDemo & { cobranza_id: string; observaciones?: string | null }
    const cob = db.cobranzas.find((c) => c.id === datos.cobranza_id)
    if (!cob) return error(404, 'Cobranza no encontrada')
    const creado = crearAcuerdoDemo(db, cob, datos, usuarioDelToken(config, db).id, datos.observaciones)
    if (typeof creado === 'string') return error(400, creado)
    guardarDB(db)
    return ok(config, creado.acuerdo, 201)
  }

  // ---- pagos (con la cascada del backend real) ----
  if (metodo === 'GET' && url === '/pagos/') {
    // Con N° de cobranza, cuota y quién lo registró (historial de pagos del deudor).
    const delDeudor = params.deudor_id ? new Set(db.cobranzas.filter((c) => c.deudor_id === params.deudor_id).map((c) => c.id)) : null
    const cuotas = new Map(db.acuerdos.flatMap((a) => a.cuotas.map((q) => [q.id, q.numero_cuota] as const)))
    return ok(config, db.pagos
      .filter((p) => (!params.cobranza_id || p.cobranza_id === params.cobranza_id) && (!delDeudor || delDeudor.has(p.cobranza_id))
        && (!params.desde || p.fecha_pago >= String(params.desde)) && (!params.hasta || p.fecha_pago <= String(params.hasta))
        && (!params.solo_mios || p.usuario_id === usuarioDelToken(config, db).id))
      .sort((a, b) => b.fecha_pago.localeCompare(a.fecha_pago))
      .map((p) => ({ ...p, numero_cobranza: db.cobranzas.find((c) => c.id === p.cobranza_id)?.numero ?? null,
        deudor_nombre: db.deudores.find((d) => d.id === db.cobranzas.find((c) => c.id === p.cobranza_id)?.deudor_id)?.nombre ?? null,
        numero_cuota: p.cuota_id ? cuotas.get(p.cuota_id) ?? null : null,
        usuario_nombre: db.usuarios.find((x) => x.id === p.usuario_id)?.nombre ?? null,
        anulado_por_nombre: db.usuarios.find((x) => x.id === (p as { anulado_por?: string }).anulado_por)?.nombre ?? null })))
  }
  if (metodo === 'POST' && url === '/pagos/') {
    const datos = cuerpo(config) as Record<string, string | null>
    const cob = db.cobranzas.find((c) => c.id === datos.cobranza_id)
    if (!cob) return error(404, 'Cobranza no encontrada')
    const u = usuarioDelToken(config, db)
    const monto = Number(datos.monto)
    const capital = Number(datos.capital ?? 0)
    if (capital > Number(cob.monto_actual)) {
      return error(400, `El monto es mayor que la deuda: el capital del pago (${clp(capital)}) ` +
        `supera el saldo capital de ${clp(Number(cob.monto_actual))}.`)
    }

    const nuevo = {
      id: uid(), cobranza_id: cob.id, cuota_id: datos.cuota_id ?? null,
      fecha_pago: datos.fecha_pago || hoy(), monto: String(monto),
      capital: String(capital),
      honorarios: String(datos.honorarios ?? 0),
      intereses: String(datos.intereses ?? 0),
      gastos_judiciales: String(datos.gastos_judiciales ?? 0),
      comision: String(datos.comision ?? 0),
      forma_pago: (datos.forma_pago as string) ?? null,
      numero_comprobante: (datos.numero_comprobante as string) ?? null,
      estado_pago: (datos.estado_pago as string) ?? 'abono', usuario_id: u.id,
    }
    db.pagos.push(nuevo as never)

    // SOLO el capital descuenta el saldo. Honorarios, interés y gastos varían
    // con la UF del día y NO bajan el saldo capital del cliente (que es lo que
    // muestra la app). Si no se ingresa capital, el saldo no se mueve.
    cob.monto_actual = String(Math.max(0, Number(cob.monto_actual) - capital))

    let numeroCuota: number | null = null
    if (nuevo.cuota_id) {
      const acuerdo = db.acuerdos.find((a) => a.cuotas.some((c) => c.id === nuevo.cuota_id))
      const cuota = acuerdo?.cuotas.find((c) => c.id === nuevo.cuota_id)
      if (acuerdo && cuota) {
        cuota.monto_pagado = String(Number(cuota.monto_pagado) + monto)
        cuota.estado = Number(cuota.monto_pagado) >= Number(cuota.monto) ? 'pagada' : 'pagada_parcial'
        numeroCuota = cuota.numero_cuota
        if (acuerdo.cuotas.every((c) => c.estado === 'pagada')) {
          acuerdo.estado = 'cumplido'
          cob.estado = 'pagada'
        }
      }
    }
    let liquidado = false
    if (Number(cob.monto_actual) === 0) {
      cob.estado = 'pagada'
      if (!nuevo.cuota_id) {
        // Pagó el total (no una cuota): el acuerdo vigente queda cumplido por adelantado.
        for (const a of db.acuerdos.filter((x) => x.cobranza_id === cob.id && x.estado === 'vigente')) {
          a.estado = 'cumplido'
          liquidado = true
        }
      }
    }
    const marca = cob as { situacion?: string | null; situacion_nota?: string | null; situacion_desde?: string | null }
    let ggccPendientes = false
    if (cob.estado === 'pagada' && (datos as { quedan_ggcc?: unknown }).quedan_ggcc) {
      // Capital pagado, gastos de cobranza no: no es un cierre.
      cob.estado = 'activa'
      ggccPendientes = marca.situacion !== 'solo_gastos'
      if (ggccPendientes) marca.situacion_desde = nuevo.fecha_pago
      Object.assign(marca, { situacion: 'solo_gastos', situacion_nota: null })
    }
    const ggccPagados = cob.estado === 'pagada' && marca.situacion === 'solo_gastos'
    if (ggccPagados) Object.assign(marca, { situacion: null, situacion_nota: null, situacion_desde: null })
    if (cob.estado === 'pagada') {
      // Ciclo de vida: la cobranza termina por pago (sirve para saber si el deudor reincide).
      const cerrada = cob as { fecha_cierre?: string | null; motivo_cierre?: string | null }
      cerrada.fecha_cierre ??= nuevo.fecha_pago
      cerrada.motivo_cierre ??= 'pagada'
    }

    // Desglose: solo se listan los conceptos con monto; los vacíos se omiten.
    const desglose: string[] = []
    if (capital > 0) desglose.push(`Saldo Capital: ${clp(capital)}`)
    if (Number(nuevo.honorarios) > 0) desglose.push(`Honorarios: ${clp(Number(nuevo.honorarios))}`)
    if (Number(nuevo.intereses) > 0) desglose.push(`Interés: ${clp(Number(nuevo.intereses))}`)
    if (Number(nuevo.gastos_judiciales) > 0) desglose.push(`Gastos judiciales: ${clp(Number(nuevo.gastos_judiciales))}`)
    if (Number(nuevo.comision) > 0) desglose.push(`Comisión pago en línea: ${clp(Number(nuevo.comision))}`)
    const encabezado = numeroCuota != null
      ? `Pago de ${numeroCuota === 0 ? 'pie' : `cuota ${numeroCuota}`} por un total de ${clp(monto)}`
      : `Se realizó un abono por un total de ${clp(monto)}`
    const detalle = desglose.length ? ` Desglose: ${desglose.join(' · ')}.` : ''
    const gestionAbono = gestionAutomatica(db, cob.id, u.id, 'abono',
      conNota(`${encabezado}.${detalle} Saldo capital restante: ${clp(Number(cob.monto_actual))}.`, datos.observaciones))
    Object.assign(gestionAbono, { pago_id: nuevo.id })
    if (cob.estado === 'pagada') {
      gestionAutomatica(db, cob.id, u.id, 'pagado', (ggccPagados ? 'GGCC PAGADOS. ' : '')
        + 'CUENTA SALDADA. La cobranza queda en estado pagada.'
        + (liquidado ? ' El acuerdo de pago queda cumplido (pagó el total por adelantado).' : ''))
    } else if (ggccPendientes) {
      gestionAutomatica(db, cob.id, u.id, 'situacion_solo_gastos', 'PENDIENTE GGCC. El capital está pagado; '
        + 'la cobranza sigue abierta hasta que se paguen los gastos de cobranza.')
    }
    guardarDB(db)
    return ok(config, nuevo, 201)
  }

  // ---- panel de indicadores ----
  if (metodo === 'GET' && url === '/panel') {
    const hoyIso = hoy()
    const desde = params.desde ?? hoyIso.slice(0, 8) + '01'
    const hasta = params.hasta ?? hoyIso
    const delCliente = (cobranzaId: string) => {
      const c = db.cobranzas.find((x) => x.id === cobranzaId)
      return !params.cliente_id || c?.cliente_id === params.cliente_id
    }
    const sumar = (lista: typeof db.pagos) => ({
      total: String(lista.reduce((s, x) => s + Number(x.monto), 0)),
      capital: String(lista.reduce((s, x) => s + Number(x.capital), 0)),
      honorarios: String(lista.reduce((s, x) => s + Number(x.honorarios), 0)),
      intereses: String(lista.reduce((s, x) => s + Number(x.intereses), 0)),
      pagos: lista.length,
    })
    const pagos = db.pagos.filter((x) => delCliente(x.cobranza_id) && !(x as { anulado_at?: string }).anulado_at)
    const dias = (Date.parse(hasta) - Date.parse(desde)) / 86400000 + 1
    const desdeAnt = new Date(Date.parse(desde) - dias * 86400000).toISOString().slice(0, 10)
    const cobs = db.cobranzas.filter((c) => !params.cliente_id || c.cliente_id === params.cliente_id)
    const estados = new Map<string, { cantidad: number; saldo: number; original: number }>()
    for (const c of cobs) {
      const e = estados.get(c.estado) ?? { cantidad: 0, saldo: 0, original: 0 }
      e.cantidad++; e.saldo += Number(c.monto_actual); e.original += Number(c.monto_original)
      estados.set(c.estado, e)
    }
    const cuotasAbiertas = db.acuerdos.filter((a) => a.estado === 'vigente' && delCliente(a.cobranza_id))
      .flatMap((a) => a.cuotas).filter((cu) => cu.estado !== 'pagada' && cu.fecha_vencimiento < hoyIso)
    const vencidasPeriodo = db.acuerdos.filter((a) => delCliente(a.cobranza_id)).flatMap((a) => a.cuotas)
      .filter((cu) => cu.fecha_vencimiento >= desde && cu.fecha_vencimiento <= (hasta < hoyIso ? hasta : hoyIso))
    const meses = Array.from({ length: 12 }, (_, i) => {
      const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - (11 - i))
      const mes = d.toISOString().slice(0, 7)
      const delMes = pagos.filter((x) => x.fecha_pago.startsWith(mes))
      const s = sumar(delMes)
      return { mes: mes + '-01', capital: s.capital, honorarios: s.honorarios,
        otros: String(Number(s.total) - Number(s.capital) - Number(s.honorarios)), total: s.total }
    })
    const porCliente = db.clientes.map((cl) => {
      const suyas = db.cobranzas.filter((c) => c.cliente_id === cl.id)
      const abiertas = suyas.filter((c) => ['activa', 'acuerdo_pago', 'judicial'].includes(c.estado))
      const pagosCl = db.pagos.filter((x) => suyas.some((c) => c.id === x.cobranza_id))
      return { cliente_id: cl.id, cliente: cl.nombre_fantasia ?? cl.razon_social, abiertas: abiertas.length,
        saldo: String(abiertas.reduce((s, c) => s + Number(c.monto_actual), 0)),
        asignado: String(suyas.reduce((s, c) => s + Number(c.monto_original), 0)),
        recuperado_periodo: String(pagosCl.filter((x) => x.fecha_pago >= desde && x.fecha_pago <= hasta)
          .reduce((s, x) => s + Number(x.capital), 0)),
        recuperado_total: String(pagosCl.reduce((s, x) => s + Number(x.capital), 0)) }
    }).filter((c) => !params.cliente_id || c.cliente_id === params.cliente_id)
    return ok(config, {
      desde, hasta,
      recupero: sumar(pagos.filter((x) => x.fecha_pago >= desde && x.fecha_pago <= hasta)),
      recupero_anterior: sumar(pagos.filter((x) => x.fecha_pago >= desdeAnt && x.fecha_pago < desde)),
      cartera: [...estados.entries()].map(([estado, e]) => ({ estado, cantidad: e.cantidad,
        saldo: String(e.saldo), original: String(e.original) })).sort((a, b) => b.cantidad - a.cantidad),
      cuotas_atrasadas: cuotasAbiertas.length,
      monto_atrasado: String(cuotasAbiertas.reduce((s, cu) => s + Number(cu.monto) - Number(cu.monto_pagado), 0)),
      cuotas_vencidas_periodo: vencidasPeriodo.length,
      cuotas_pagadas_periodo: vencidasPeriodo.filter((cu) => cu.estado === 'pagada').length,
      gestiones_periodo: db.gestiones.filter((g) => g.fecha_gestion.slice(0, 10) >= desde && delCliente(g.cobranza_id)).length,
      sin_gestion_30_dias: cobs.filter((c) => ['activa', 'acuerdo_pago', 'judicial'].includes(c.estado)
        && !db.gestiones.some((g) => g.cobranza_id === c.id
          && Date.parse(g.fecha_gestion) > Date.now() - 30 * 86400000)).length,
      meses, por_cliente: porCliente,
    })
  }

  // ---- reportes (admin) ----
  if (metodo === 'GET' && url === '/reportes/equipo') {
    const reporte = db.usuarios.map((u) => {
      const gestionesU = db.gestiones.filter((g) => g.usuario_id === u.id)
      const porTipo: Record<string, number> = {}
      for (const g of gestionesU) {
        const nombre = db.tiposGestion.find((t) => t.id === g.tipo_id)?.nombre ?? 'Sin tipo'
        porTipo[nombre] = (porTipo[nombre] ?? 0) + 1
      }
      const pagosU = db.pagos.filter((p) => p.usuario_id === u.id)
      return {
        usuario_id: u.id, nombre: u.nombre, activo: u.activo,
        gestiones_total: gestionesU.length, gestiones_por_tipo: porTipo,
        acuerdos_creados: db.acuerdos.filter((a) => a.usuario_id === u.id).length,
        pagos_ingresados: pagosU.length,
        monto_pagos: String(pagosU.reduce((s, p) => s + Number(p.monto), 0)),
      }
    })
    return ok(config, reporte)
  }

  // ---- portal del deudor: página pública ----
  if (metodo === 'POST' && url === '/publico/estado') {
    const datos = cuerpo(config) as { token: string; rut: string }
    const enlace = db.enlaces.find((x) => x.token === datos.token && !x.revocado && x.expira_at > ahora())
    if (!enlace) return error(404, 'Este enlace no es válido o ya venció. Solicite uno nuevo a quien se lo envió.')
    const bloqueado = () => error(423, 'Por seguridad este enlace se bloqueó. Solicite uno nuevo a quien se lo envió.')
    if (enlace.bloqueado) return bloqueado()
    const d = db.deudores.find((x) => x.id === enlace.deudor_id)!
    const limpio = (r: string) => r.replace(/[.\s-]/g, '').toUpperCase().replace(/^0+/, '')
    if (limpio(datos.rut ?? '') !== limpio(d.rut)) {
      enlace.intentos++
      enlace.bloqueado = enlace.intentos >= 5
      guardarDB(db)
      return enlace.bloqueado ? bloqueado() : error(400, 'El RUT no coincide con el de este enlace.')
    }
    const hoyIso = hoy()
    const cobs = db.cobranzas.filter((c) => c.deudor_id === d.id && ['activa', 'acuerdo_pago', 'judicial', 'pagada'].includes(c.estado))
      .sort((a, b) => a.numero - b.numero)
    if (!enlace.ultimo_acceso_at || enlace.ultimo_acceso_at.slice(0, 10) < hoyIso) {
      for (const c of cobs.filter((x) => x.estado !== 'pagada')) {
        gestionAutomatica(db, c.id, enlace.creado_por, 'automatica', 'El deudor abrió su estado de cuenta en línea (portal del deudor).')
      }
    }
    enlace.intentos = 0
    enlace.accesos++
    enlace.ultimo_acceso_at = ahora()
    guardarDB(db)

    type CuotaDemo = DB['acuerdos'][number]['cuotas'][number]
    const cuotaDeudor = (q: CuotaDemo) => ({
      numero: q.numero_cuota, vence: q.fecha_vencimiento, monto: q.monto, pagado: q.monto_pagado,
      estado: q.estado === 'pagada' ? 'pagada' : q.fecha_vencimiento < hoyIso ? 'atrasada'
        : q.estado === 'pagada_parcial' ? 'parcial' : 'pendiente',
    })
    const resta = (q: { monto: string; pagado: string }) => Number(q.monto) - Number(q.pagado)
    const deudas = cobs.map((c) => {
      const cl = db.clientes.find((x) => x.id === c.cliente_id) as (DB['clientes'][number] & { instrucciones_pago?: string | null }) | undefined
      const a = db.acuerdos.find((x) => x.cobranza_id === c.id && x.estado === 'vigente')
        ?? db.acuerdos.filter((x) => x.cobranza_id === c.id && x.estado === 'cumplido').pop()
      let convenio = null
      if (a) {
        const cuotas = [...a.cuotas].sort((x, y) => x.numero_cuota - y.numero_cuota).map(cuotaDeudor)
        const impagas = cuotas.filter((q) => q.estado !== 'pagada')
        const atrasadas = impagas.filter((q) => q.estado === 'atrasada')
        convenio = {
          estado: a.estado, fecha: a.fecha_acuerdo, total: a.monto_total_acordado, pie: a.pie,
          // El pie (cuota 0) no cuenta como una de las N cuotas.
          numero_cuotas: a.numero_cuotas, cuotas_pagadas: cuotas.filter((q) => q.numero > 0 && q.estado === 'pagada').length,
          pagado: String(cuotas.reduce((s, q) => s + Number(q.pagado), 0)),
          por_pagar: String(impagas.reduce((s, q) => s + resta(q), 0)),
          cuotas_atrasadas: atrasadas.length, monto_atrasado: String(atrasadas.reduce((s, q) => s + resta(q), 0)),
          proxima: impagas.find((q) => q.estado !== 'atrasada') ?? null, cuotas,
        }
      }
      return {
        numero: c.numero, acreedor: cl ? cl.nombre_fantasia ?? cl.razon_social : '', estado: c.estado,
        capital_pendiente: c.monto_actual, convenio,
        pagos: db.pagos.filter((x) => x.cobranza_id === c.id).sort((x, y) => y.fecha_pago.localeCompare(x.fecha_pago))
          .map((x) => ({ fecha: x.fecha_pago, monto: x.monto })),
        como_pagar: cl?.instrucciones_pago || db.empresa.instrucciones_pago || null,
      }
    })
    const e = db.empresa
    return ok(config, {
      nombre: d.nombre,
      estudio: { nombre: e.nombre_fantasia, telefonos: e.telefonos, emails: e.emails, horario: e.horario_atencion,
        sitio_web: e.sitio_web, direccion: [e.direccion, e.ciudad].filter(Boolean).join(', '), logo: null },
      deudas, al: hoyIso, enlace_vence: enlace.expira_at.slice(0, 10),
    })
  }

  // ---- portal de mandantes ----
  if (url.startsWith('/portal/')) {
    const u = usuarioDelToken(config, db)
    if (u.rol_id !== 7 || !u.cliente_id) return error(403, 'Esta sección es para los usuarios del portal de clientes.')
    const propias = db.cobranzas.filter((c) => c.cliente_id === u.cliente_id)
    const ids = new Set(propias.map((c) => c.id))
    const abiertos = ['activa', 'acuerdo_pago', 'judicial']
    const internos = new Set(db.tiposGestion.filter((t) => t.codigo === 'nota' || t.codigo === 'automatica').map((t) => t.id))
    const visibles = (cobranzaId: string) => db.gestiones
      .filter((g) => g.cobranza_id === cobranzaId && !(g.tipo_id !== null && internos.has(g.tipo_id)))
      .sort((a, b) => b.fecha_gestion.localeCompare(a.fecha_gestion))
    const vista = (c: DB['cobranzas'][number]) => {
      const d = db.deudores.find((x) => x.id === c.deudor_id)
      return { id: c.id, numero: c.numero, id_externo: c.id_externo, deudor: d?.nombre ?? '', rut: d?.rut ?? '',
        monto_original: c.monto_original, monto_actual: c.monto_actual, estado: c.estado,
        fecha_ingreso: c.fecha_ingreso, ultima_gestion: visibles(c.id)[0]?.fecha_gestion.slice(0, 10) ?? null }
    }
    const pendientes = db.acuerdos.filter((a) => ids.has(a.cobranza_id) && a.estado === 'vigente'
      && a.firma_cliente !== 'firmado_confirmado')

    if (metodo === 'GET' && url === '/portal/resumen') {
      const pagos = db.pagos.filter((x) => ids.has(x.cobranza_id))
      const capital = (lista: typeof pagos) => String(lista.reduce((s, x) => s + Number(x.capital), 0))
      const abiertas = propias.filter((c) => abiertos.includes(c.estado))
      const cli = db.clientes.find((c) => c.id === u.cliente_id)
      const meses = Array.from({ length: 12 }, (_, i) => {
        const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - (11 - i))
        const mes = d.toISOString().slice(0, 7)
        return { mes: mes + '-01', capital: capital(pagos.filter((x) => x.fecha_pago.startsWith(mes))) }
      })
      return ok(config, {
        cliente: cli ? cli.nombre_fantasia ?? cli.razon_social : '', estudio: db.empresa.nombre_fantasia,
        asignado: String(propias.reduce((s, c) => s + Number(c.monto_original), 0)),
        saldo_abierto: String(abiertas.reduce((s, c) => s + Number(c.monto_actual), 0)),
        casos_abiertos: abiertas.length, casos_totales: propias.length,
        recuperado_total: capital(pagos), recuperado_mes: capital(pagos.filter((x) => x.fecha_pago.startsWith(hoy().slice(0, 7)))),
        acuerdos_vigentes: db.acuerdos.filter((a) => ids.has(a.cobranza_id) && a.estado === 'vigente').length,
        acuerdos_por_aprobar: pendientes.length, meses,
      })
    }
    if (metodo === 'GET' && url === '/portal/cobranzas') {
      const q = (params.q ?? '').trim().toLowerCase()
      const lista = propias
        .filter((c) => !params.estado || c.estado === params.estado)
        .map(vista)
        .filter((c) => !q || c.deudor.toLowerCase().includes(q) || c.rut.includes(q.replace(/\./g, ''))
          || (c.id_externo ?? '').toLowerCase().includes(q))
        .sort((a, b) => b.numero - a.numero)
      const skip = Number(params.skip) || 0
      const limit = Number(params.limit) || 50
      return ok(config, lista.slice(skip, skip + limit), 200, { 'x-total-count': String(lista.length) })
    }
    if (metodo === 'GET' && /^\/portal\/cobranzas\/[^/]+$/.test(url)) {
      const c = propias.find((x) => x.id === url.split('/')[3])
      if (!c) return error(404, 'Cobranza no encontrada')
      const tipo = (id: number | null) => db.tiposGestion.find((t) => t.id === id)?.nombre ?? null
      const acuerdo = db.acuerdos.filter((a) => a.cobranza_id === c.id).pop() ?? null
      return ok(config, {
        ...vista(c),
        gestiones: visibles(c.id).map((g) => ({ fecha: g.fecha_gestion.slice(0, 10), tipo: tipo(g.tipo_id), descripcion: g.descripcion })),
        pagos: db.pagos.filter((x) => x.cobranza_id === c.id)
          .map((x) => ({ fecha_pago: x.fecha_pago, monto: x.monto, capital: x.capital, forma_pago: x.forma_pago })),
        acuerdo,
      })
    }
    if (metodo === 'GET' && url === '/portal/acuerdos/pendientes') {
      return ok(config, pendientes.map((a) => {
        const c = propias.find((x) => x.id === a.cobranza_id)!
        return { id: a.id, cobranza_id: c.id, numero_cobranza: c.numero, deudor: vista(c).deudor,
          fecha_acuerdo: a.fecha_acuerdo, pie: a.pie, monto_total_acordado: a.monto_total_acordado,
          numero_cuotas: a.numero_cuotas, firma_cliente: a.firma_cliente, observaciones: a.observaciones }
      }))
    }
    const accion = /^\/portal\/acuerdos\/([^/]+)\/(aprobar|observar)$/.exec(url)
    if (metodo === 'POST' && accion) {
      const a = db.acuerdos.find((x) => x.id === accion[1] && ids.has(x.cobranza_id))
      if (!a) return error(404, 'Acuerdo no encontrado')
      if (accion[2] === 'aprobar') {
        a.firma_cliente = 'firmado_confirmado'
        gestionAutomatica(db, a.cobranza_id, u.id, 'acuerdo', `Acuerdo APROBADO por el mandante (${u.nombre}) desde el portal.`)
      } else {
        const { motivo } = cuerpo(config) as { motivo: string }
        if (!motivo || motivo.trim().length < 3) return error(422, 'Indica el motivo.')
        a.firma_cliente = 'pendiente'
        gestionAutomatica(db, a.cobranza_id, u.id, 'acuerdo', `El mandante (${u.nombre}) NO aprueba el acuerdo: ${motivo.trim()}`)
      }
      guardarDB(db)
      return ok(config, null, 204)
    }
  }

  // ---- cartera: asignar, repartir, eliminar; ficha: ejecutivo ----
  if (metodo === 'GET' && url === '/cartera/ejecutivos') {
    return ok(config, db.usuarios.filter((u) => u.activo && ![7].includes(u.rol_id)).map((u) => ({
      id: u.id, nombre: u.nombre, rol: ROLES.find((r) => r.id === u.rol_id)?.nombre ?? null,
      abiertas: db.cobranzas.filter((c) => (c as { ejecutivo_id?: string }).ejecutivo_id === u.id
        && ['activa', 'acuerdo_pago', 'judicial'].includes(c.estado)).length,
    })))
  }
  if (metodo === 'POST' && (url === '/cartera/asignar' || url === '/cartera/eliminar')) {
    const datos = cuerpo(config) as { cobranza_ids?: string[]; filtro?: Record<string, string | boolean>;
      ejecutivo_ids?: string[]; motivo?: string }
    const u = usuarioDelToken(config, db)
    const f = datos.filtro ?? {}
    const elegidas = db.cobranzas.filter((c) => datos.cobranza_ids ? datos.cobranza_ids.includes(c.id)
      : (!f.cliente_id || c.cliente_id === f.cliente_id) && (!f.filial_id || String(c.filial_id) === String(f.filial_id)) && (!f.estado || c.estado === f.estado)
        && (!f.sin_ejecutivo || !(c as { ejecutivo_id?: string }).ejecutivo_id)
        && (!f.ejecutivo_id || (c as { ejecutivo_id?: string }).ejecutivo_id === f.ejecutivo_id))
    const abiertas = elegidas.filter((c) => ['activa', 'acuerdo_pago', 'judicial'].includes(c.estado))
    let cambiadas = 0
    const reparto: Record<string, number> = {}
    abiertas.forEach((c, i) => {
      const cob = c as { ejecutivo_id?: string | null; estado: string; motivo_cierre?: string | null; fecha_cierre?: string | null }
      if (url === '/cartera/eliminar') {
        Object.assign(cob, { estado: 'eliminada', motivo_cierre: 'eliminada_cartera', fecha_cierre: hoy() })
        gestionAutomatica(db, c.id, u.id, 'eliminada_cartera',
          `ELIMINADA DE CARTERA por indicación del cliente. Motivo: ${(datos.motivo ?? '').trim()}`)
        cambiadas++
        return
      }
      const ids = datos.ejecutivo_ids ?? []
      const nuevo = ids.length ? ids[i % ids.length] : null
      const nombre = db.usuarios.find((x) => x.id === nuevo)?.nombre ?? null
      if (nombre) reparto[nombre] = (reparto[nombre] ?? 0) + 1
      if ((cob.ejecutivo_id ?? null) === nuevo) return
      cob.ejecutivo_id = nuevo
      gestionAutomatica(db, c.id, u.id, 'cambio_datos', nombre ? `ASIGNADA A ${nombre}.` : 'SE QUITA LA ASIGNACIÓN.')
      cambiadas++
    })
    guardarDB(db)
    return ok(config, { seleccionadas: elegidas.length, cambiadas, omitidas: elegidas.length - cambiadas, por_ejecutivo: reparto })
  }
  const ajusteMonto = /^\/cobranzas\/([^/]+)\/monto$/.exec(url)
  if (metodo === 'POST' && ajusteMonto) {
    // Solo admin: cambia lo que se cobra. No es un pago (no entra al recupero).
    const c = db.cobranzas.find((x) => x.id === ajusteMonto[1])
    if (!c) return error(404, 'Cobranza no encontrada')
    const u = usuarioDelToken(config, db)
    if (ROLES.find((r) => r.id === u.rol_id)?.nombre !== 'admin') return error(403, 'Se requiere rol de administrador para esta operación')
    const datos = cuerpo(config) as { monto_actual: string; motivo: string }
    const anterior = Math.round(Number(c.monto_actual))
    const nuevoMonto = Math.round(Number(datos.monto_actual))
    if (!(nuevoMonto >= 0)) return error(422, 'Monto inválido.')
    if (nuevoMonto === anterior) return error(422, 'El monto nuevo es igual al actual.')
    const motivo = (datos.motivo ?? '').trim().split(/\s+/).join(' ')
    if (motivo.length < 3) return error(422, 'Escribe el motivo del cambio.')
    c.monto_actual = String(nuevoMonto)
    const dif = nuevoMonto - anterior
    gestionAutomatica(db, c.id, u.id, 'cambio_datos', `MONTO MODIFICADO: de ${clp(anterior)} a ${clp(nuevoMonto)} `
      + `(${dif > 0 ? 'sube' : 'baja'} ${clp(Math.abs(dif))}). No es un pago. Motivo: ${motivo}`)
    guardarDB(db)
    return ok(config, conNombres(c))
  }
  if (metodo === 'PUT' && /^\/cobranzas\/[^/]+$/.test(url)) {
    const c = db.cobranzas.find((x) => x.id === url.split('/')[2])
    if (!c) return error(404, 'Cobranza no encontrada')
    const datos = cuerpo(config) as { ejecutivo_id?: string | null }
    if ('ejecutivo_id' in datos) {
      const nombre = db.usuarios.find((x) => x.id === datos.ejecutivo_id)?.nombre ?? 'sin ejecutivo'
      ;(c as { ejecutivo_id?: string | null }).ejecutivo_id = datos.ejecutivo_id ?? null
      gestionAutomatica(db, c.id, usuarioDelToken(config, db).id, 'cambio_datos', `DATOS DE LA COBRANZA MODIFICADOS: Ejecutivo → ${nombre}.`)
    }
    guardarDB(db)
    return ok(config, conNombres(c))
  }

  if (metodo === 'GET' && url === '/exportar/mis-clientes') {
    return ok(config, db.clientes.map((c) => ({ id: c.id, nombre: c.nombre_fantasia ?? c.razon_social })))
  }

  // ---- detalle de una persona del equipo (versión simple para la demo) ----
  const detalleUsuario = /^\/reportes\/usuario\/([^/]+)$/.exec(url)
  if (metodo === 'GET' && detalleUsuario) {
    const u = db.usuarios.find((x) => x.id === detalleUsuario[1])
    if (!u) return error(404, 'Usuario no encontrado')
    const p = (config.params ?? {}) as { desde?: string; hasta?: string }
    const desde = p.desde ?? hoy().slice(0, 8) + '01'
    const hasta = p.hasta ?? hoy()
    const suyas = db.gestiones.filter((g) => g.usuario_id === u.id && g.fecha_gestion.slice(0, 10) >= desde && g.fecha_gestion.slice(0, 10) <= hasta)
    const nombreTipo = (id: number | null) => db.tiposGestion.find((x) => x.id === id)?.nombre ?? 'Gestión'
    const por_tipo: Record<string, number> = {}
    for (const g of suyas) por_tipo[nombreTipo(g.tipo_id)] = (por_tipo[nombreTipo(g.tipo_id)] ?? 0) + 1
    const cero = { gestiones: suyas.length, deudores_contactados: 0, tasa_contacto: 0, promesas: 0, acuerdos: 0, recuperado: 0, para_estudio: 0 }
    return ok(config, {
      usuario: { id: u.id, nombre: u.nombre, email: u.email, rol: 'operador', activo: u.activo },
      desde, hasta, ...cero, por_tipo, dias_trabajados: new Set(suyas.map((g) => g.fecha_gestion.slice(0, 10))).size,
      promedio_diario: suyas.length, dias_top: [], hora_pico: null, deudores_gestionados: new Set(suyas.map((g) => g.cobranza_id)).size,
      pagos_ingresados: 0, monto_ingresado: 0, para_cliente: 0, pagos_cartera: 0, recuperado_por_semana: {},
      cartera_asignada: 0, sin_gestion: 0, cargas_masivas: 0, gestiones_masivas: 0,
      lista: suyas.map((g) => ({ fecha: g.fecha_gestion.slice(0, 16).replace('T', ' '), numero: db.cobranzas.find((c) => c.id === g.cobranza_id)?.numero ?? 0,
        deudor: '', tipo: nombreTipo(g.tipo_id), descripcion: g.descripcion })),
      comparacion: { desde, hasta, lectura: ['Versión demo: la comparación real se calcula en el servidor.'],
        filas: Object.entries(cero).map(([clave, actual]) => ({ clave, nombre: clave, actual, anterior: 0, variacion: null })) },
    })
  }

  // ---- sección Acuerdos: activos, en proceso (atrasados), dados de baja y cumplidos ----
  if (metodo === 'GET' && url === '/acuerdos/seguimiento') {
    const p = (config.params ?? {}) as { grupo?: string; solo_mios?: boolean; q?: string }
    const u = usuarioDelToken(config, db)
    const conteos: Record<string, number> = { activos: 0, en_proceso: 0, renegociados: 0, baja: 0, cumplidos: 0 }
    const filas = []
    for (const a of db.acuerdos) {
      const cob = db.cobranzas.find((c) => c.id === a.cobranza_id)
      if (!cob || (p.solo_mios && (cob as { ejecutivo_id?: string | null }).ejecutivo_id !== u.id)) continue
      const impagas = a.cuotas.filter((q) => q.estado !== 'pagada')
      const atrasadas = impagas.filter((q) => q.fecha_vencimiento < hoy())
      if ((a.estado as string) === 'corregido') continue
      const g = a.estado === 'cumplido' ? 'cumplidos' : a.estado === 'renegociado' ? 'renegociados' : a.estado === 'incumplido' ? 'baja'
        : atrasadas.length ? 'en_proceso' : 'activos'
      conteos[g]++
      if (g !== (p.grupo ?? 'activos')) continue
      const deudor = db.deudores.find((d) => d.id === cob.deudor_id)
      const texto = `${cob.numero} ${cob.id_externo ?? ''} ${deudor?.rut ?? ''} ${deudor?.nombre ?? ''}`.toLowerCase()
      if (p.q && !texto.includes(p.q.toLowerCase())) continue
      const cliente = db.clientes.find((c) => c.id === cob.cliente_id)
      const proxima = [...impagas].sort((x, y) => x.fecha_vencimiento.localeCompare(y.fecha_vencimiento))[0]
      const primeraAtrasada = atrasadas.map((q) => q.fecha_vencimiento).sort()[0]
      filas.push({
        id: a.id, cobranza_id: cob.id, numero: cob.numero, id_externo: cob.id_externo ?? null,
        deudor: deudor?.nombre ?? '', rut: deudor?.rut ?? '',
        cliente: cliente ? (cliente.nombre_fantasia ?? cliente.razon_social) : null,
        ejecutivo: db.usuarios.find((x) => x.id === (cob as { ejecutivo_id?: string | null }).ejecutivo_id)?.nombre ?? null,
        estado: a.estado, motivo_termino: (a as { motivo_termino?: string }).motivo_termino ?? null,
        etapas: (a as { etapas?: object }).etapas ?? {}, fecha_acuerdo: a.fecha_acuerdo ?? null, fecha_termino: a.fecha_termino ?? null,
        monto_total: a.monto_total_acordado, pagado: String(a.cuotas.reduce((s, q) => s + Number(q.monto_pagado), 0)),
        cuotas: a.cuotas.filter((q) => q.numero_cuota > 0).length,
        cuotas_pagadas: a.cuotas.filter((q) => q.numero_cuota > 0 && q.estado === 'pagada').length,
        atrasadas: atrasadas.length,
        monto_atrasado: String(atrasadas.reduce((s, q) => s + Number(q.monto) - Number(q.monto_pagado), 0)),
        dias_atraso: primeraAtrasada ? Math.round((Date.parse(hoy()) - Date.parse(primeraAtrasada)) / 86400000) : 0,
        proxima_fecha: proxima?.fecha_vencimiento ?? null,
        proxima_monto: proxima ? String(Number(proxima.monto) - Number(proxima.monto_pagado)) : null,
      })
    }
    return ok(config, { conteos, filas })
  }

  // ---- corregir un acuerdo mal digitado, o uno que se renegoció por error ----
  const correccion = /^\/acuerdos\/([^/]+)\/(corregir|fue-error)$/.exec(url)
  if (metodo === 'POST' && correccion) {
    const a = db.acuerdos.find((x) => x.id === correccion[1]) as (DB['acuerdos'][number] & { version?: number; etapas?: Record<string, object> }) | undefined
    if (!a) return error(404, 'Acuerdo no encontrado')
    const u = usuarioDelToken(config, db)
    if (correccion[2] === 'fue-error') {
      const otro = db.acuerdos.some((x) => x.cobranza_id === a.cobranza_id && x.estado === 'vigente')
      a.estado = otro ? 'corregido' : 'vigente'
      gestionAutomatica(db, a.cobranza_id, u.id, 'cambio_datos', `El acuerdo del ${ddmmaaaa(String(a.fecha_acuerdo))} no se renegoció: tenía un error de tipeo.`)
      guardarDB(db)
      return ok(config, a)
    }
    const d = cuerpo(config) as { motivo: string; fecha_acuerdo: string; pie: number; fecha_pie: string | null; reenviar?: boolean; cuotas: { fecha_vencimiento: string; monto: string | number }[] }
    const quedan = [...(d.pie > 0 ? [{ n: 0, monto: d.pie, fecha: d.fecha_pie! }] : []), ...d.cuotas.map((c, i) => ({ n: i + 1, monto: Number(c.monto), fecha: c.fecha_vencimiento }))]
    a.cuotas = quedan.map((q) => {
      const c = a.cuotas.find((x) => x.numero_cuota === q.n)
      const pagado = Number(c?.monto_pagado ?? 0)
      return { ...(c ?? { id: uid(), acuerdo_id: a.id, numero_cuota: q.n, monto_pagado: '0' }), monto: String(q.monto), fecha_vencimiento: q.fecha,
        estado: pagado >= q.monto ? 'pagada' : pagado > 0 ? 'pagada_parcial' : 'pendiente' }
    }) as typeof a.cuotas
    const total = quedan.reduce((t, q) => t + q.monto, 0)
    const { enviado: _e, aceptado: _a, en_marcha: _m, ...sinEnvio } = a.etapas ?? {}
    Object.assign(a, { fecha_acuerdo: d.fecha_acuerdo, pie: String(d.pie), monto_total_acordado: String(total), numero_cuotas: d.cuotas.length,
      fecha_primera_cuota: d.cuotas[0].fecha_vencimiento, fecha_termino: d.cuotas[d.cuotas.length - 1].fecha_vencimiento,
      version: (a.version ?? 0) + 1, ...(d.reenviar ? { etapas: sinEnvio } : {}) })
    const g = gestionAutomatica(db, a.cobranza_id, u.id, 'acuerdo', `ACUERDO CORREGIDO (${d.motivo}). Queda así: ${clp(total)} en ${d.cuotas.length} cuota(s)`
      + `${d.pie > 0 ? `, pie de ${clp(d.pie)} el ${ddmmaaaa(d.fecha_pie!)}` : ''}. Primera cuota vence el ${ddmmaaaa(d.cuotas[0].fecha_vencimiento)}. Lo registrado antes para este acuerdo ya no corre.`)
    Object.assign(g, { acuerdo_id: a.id, acuerdo_version: a.version })
    guardarDB(db)
    return ok(config, a)
  }

  // ---- etapas de un acuerdo ----
  const etapaAcuerdo = /^\/acuerdos\/([^/]+)\/etapa$/.exec(url)
  if (metodo === 'POST' && etapaAcuerdo) {
    const a = db.acuerdos.find((x) => x.id === etapaAcuerdo[1]) as (DB['acuerdos'][number] & { etapas?: Record<string, object> }) | undefined
    if (!a) return error(404, 'Acuerdo no encontrado')
    const { etapa, estado = 'lista' } = cuerpo(config) as { etapa: string; estado?: string }
    const u = usuarioDelToken(config, db)
    const etapas = { ...(a.etapas ?? {}) }
    if (estado === 'pendiente') delete etapas[etapa]
    else etapas[etapa] = { estado, fecha: hoy(), por: u.nombre }
    a.etapas = etapas
    gestionAutomatica(db, a.cobranza_id, u.id, 'cambio_datos', `ETAPA DEL ACUERDO: ${etapa.replace('_', ' ')}${estado === 'lista' ? '' : ` (${estado.replace('_', ' ')})`}.`)
    guardarDB(db)
    return ok(config, a)
  }

  // ---- ver y corregir un pago ----
  const unPago = /^\/pagos\/([^/]+)$/.exec(url)
  if (unPago && (metodo === 'GET' || metodo === 'PUT')) {
    const pago = db.pagos.find((x) => x.id === unPago[1]) as (DB['pagos'][number] & { anulado_at?: string; ediciones?: number; editado_por?: string; anulado_por?: string }) | undefined
    if (!pago) return error(404, 'Pago no encontrado')
    const cob = db.cobranzas.find((c) => c.id === pago.cobranza_id)!
    const acuerdo = db.acuerdos.find((a) => a.cuotas.some((q) => q.id === pago.cuota_id))
    const cuota = acuerdo?.cuotas.find((q) => q.id === pago.cuota_id)
    if (metodo === 'PUT') {
      if (pago.anulado_at) return error(400, 'El pago está anulado: no se puede corregir.')
      const { motivo, ...cambios } = cuerpo(config) as Record<string, string>
      const monto = Number(cambios.monto ?? pago.monto)
      const capital = Number(cambios.capital ?? pago.capital)
      const saldo = Number(cob.monto_actual) + Number(pago.capital) - capital
      if (saldo < 0) return error(400, `El capital supera la deuda por ${clp(-saldo)}.`)
      cob.monto_actual = String(saldo)
      if (acuerdo && cuota) {
        cuota.monto_pagado = String(Math.max(0, Number(cuota.monto_pagado) - Number(pago.monto) + monto))
        cuota.estado = Number(cuota.monto_pagado) >= Number(cuota.monto) ? 'pagada' : Number(cuota.monto_pagado) > 0 ? 'pagada_parcial' : 'pendiente'
        if (acuerdo.estado === 'cumplido' && cuota.estado !== 'pagada') acuerdo.estado = 'vigente'
      }
      if (saldo === 0) cob.estado = 'pagada'
      else if (cob.estado === 'pagada') cob.estado = db.acuerdos.some((a) => a.cobranza_id === cob.id && a.estado === 'vigente') ? 'acuerdo_pago' : 'activa'
      const u = usuarioDelToken(config, db)
      Object.assign(pago, cambios, { ediciones: (pago.ediciones ?? 0) + 1, editado_at: ahora(), editado_por: u.id })
      gestionAutomatica(db, cob.id, u.id, 'cambio_datos', `PAGO CORREGIDO: total ${clp(monto)}. Motivo: ${motivo}. Saldo capital: ${clp(saldo)}.`)
      guardarDB(db)
    }
    const nombre = (id?: string) => db.usuarios.find((x) => x.id === id)?.nombre ?? null
    return ok(config, { ...pago, numero_cobranza: cob.numero, numero_cuota: cuota?.numero_cuota ?? null,
      deudor_nombre: db.deudores.find((d) => d.id === cob.deudor_id)?.nombre ?? null, usuario_nombre: nombre(pago.usuario_id),
      editado_por_nombre: nombre(pago.editado_por), anulado_por_nombre: nombre(pago.anulado_por) })
  }

  // ---- corregir la fecha de un pago ----
  const cambioFecha = /^\/pagos\/([^/]+)\/fecha$/.exec(url)
  if (metodo === 'POST' && cambioFecha) {
    const pago = db.pagos.find((x) => x.id === cambioFecha[1])
    if (!pago) return error(404, 'Pago no encontrado')
    const { fecha_pago, motivo } = cuerpo(config) as { fecha_pago: string; motivo?: string }
    if (fecha_pago > hoy()) return error(422, 'La fecha del pago no puede ser futura.')
    const u = usuarioDelToken(config, db)
    if (fecha_pago !== pago.fecha_pago) {
      gestionAutomatica(db, pago.cobranza_id, u.id, 'nota',
        `FECHA DE PAGO CORREGIDA: el pago de ${clp(Number(pago.monto))} pasa del ${pago.fecha_pago} al ${fecha_pago}.`
        + (motivo?.trim() ? ` Motivo: ${motivo.trim()}.` : ''))
      pago.fecha_pago = fecha_pago
      guardarDB(db)
    }
    return ok(config, pago)
  }

  // ---- anular un pago (no se borra: se revierte su efecto y queda la gestión) ----
  const anulacion = /^\/pagos\/([^/]+)\/anular$/.exec(url)
  if (metodo === 'POST' && anulacion) {
    const pago = db.pagos.find((x) => x.id === anulacion[1]) as (DB['pagos'][number] & {
      anulado_at?: string; anulado_por?: string; motivo_anulacion?: string }) | undefined
    if (!pago) return error(404, 'Pago no encontrado')
    if (pago.anulado_at) return error(400, 'Este pago ya estaba anulado.')
    const motivo = String((cuerpo(config) as { motivo?: string }).motivo ?? '').trim()
    if (motivo.length < 3) return error(422, 'Indica el motivo de la anulación.')
    const u = usuarioDelToken(config, db)
    const cob = db.cobranzas.find((c) => c.id === pago.cobranza_id)!
    cob.monto_actual = String(Number(cob.monto_actual) + Number(pago.capital))
    const acuerdo = db.acuerdos.find((a) => a.cuotas.some((q) => q.id === pago.cuota_id))
    const cuota = acuerdo?.cuotas.find((q) => q.id === pago.cuota_id)
    if (!pago.cuota_id && Number(cob.monto_actual) > 0) {
      // Un pago del total había dejado cumplido el acuerdo con cuotas sin pagar: se reabre.
      for (const a of db.acuerdos.filter((x) => x.cobranza_id === cob.id && x.estado === 'cumplido'
        && x.cuotas.some((q) => q.estado !== 'pagada'))) a.estado = 'vigente'
    }
    if (acuerdo && cuota) {
      cuota.monto_pagado = String(Math.max(0, Number(cuota.monto_pagado) - Number(pago.monto)))
      cuota.estado = Number(cuota.monto_pagado) >= Number(cuota.monto) ? 'pagada' : Number(cuota.monto_pagado) > 0 ? 'pagada_parcial' : 'pendiente'
      if (acuerdo.estado === 'cumplido' && cuota.estado !== 'pagada') acuerdo.estado = 'vigente'
    }
    if (cob.estado === 'pagada') {
      cob.estado = db.acuerdos.some((a) => a.cobranza_id === cob.id && a.estado === 'vigente') ? 'acuerdo_pago' : 'activa'
      Object.assign(cob, { motivo_cierre: null, fecha_cierre: null })
    }
    Object.assign(pago, { anulado_at: ahora(), anulado_por: u.id, motivo_anulacion: motivo })
    gestionAutomatica(db, cob.id, u.id, 'pago_anulado',
      `PAGO ANULADO: el pago de ${clp(Number(pago.monto))} del ${pago.fecha_pago} se anula. Motivo: ${motivo}. Saldo capital: ${clp(Number(cob.monto_actual))}.`)
    guardarDB(db)
    return ok(config, { ...pago, anulado_por_nombre: u.nombre })
  }

  // ---- cambiar el estado de un acuerdo (renegociar): queda su gestión ----
  const acuerdoPut = /^\/acuerdos\/([^/]+)$/.exec(url)
  if (metodo === 'PUT' && acuerdoPut) {
    const a = db.acuerdos.find((x) => x.id === acuerdoPut[1])
    if (!a) return error(404, 'Acuerdo no encontrado')
    const datos = cuerpo(config) as { estado?: string }
    if (datos.estado && datos.estado !== a.estado) {
      gestionAutomatica(db, a.cobranza_id, usuarioDelToken(config, db).id, 'cambio_datos',
        `ACUERDO DE PAGO MODIFICADO: Estado: ${a.estado} → ${datos.estado}.`)
      a.estado = datos.estado as typeof a.estado
      guardarDB(db)
    }
    return ok(config, a)
  }

  // ---- dar de baja un acuerdo que dejó de pagarse ----
  const baja = /^\/acuerdos\/([^/]+)\/baja$/.exec(url)
  if (metodo === 'POST' && baja) {
    const a = db.acuerdos.find((x) => x.id === baja[1])
    if (!a) return error(404, 'Acuerdo no encontrado')
    if (a.estado !== 'vigente') return error(400, 'Solo se da de baja un acuerdo vigente.')
    a.estado = 'incumplido'
    Object.assign(a, { motivo_termino: (cuerpo(config) as { motivo?: string }).motivo || null })
    const cob = db.cobranzas.find((c) => c.id === a.cobranza_id)
    if (cob && cob.estado === 'acuerdo_pago') cob.estado = 'activa'
    const atrasadas = a.cuotas.filter((q) => q.estado !== 'pagada' && q.fecha_vencimiento < hoy())
    const motivo = String((cuerpo(config) as { motivo?: string | null }).motivo ?? '').trim()
    gestionAutomatica(db, a.cobranza_id, usuarioDelToken(config, db).id, 'acuerdo_baja',
      `ACUERDO DADO DE BAJA por no pago: ${atrasadas.length} cuota(s) atrasada(s).${motivo ? '\n' + motivo : ''}`)
    guardarDB(db)
    return ok(config, a)
  }

  // ---- paso a producción: en la demo no se borran los datos de práctica ----
  if (url === '/organizacion/produccion') {
    if (metodo === 'GET') {
      return ok(config, { en_produccion: null, numero_siguiente: db.proximoNumero, datos_de_prueba: {
        cobranzas: db.cobranzas.length, deudores: db.deudores.length, gestiones: db.gestiones.length,
        pagos: db.pagos.length, acuerdos_pago: db.acuerdos.length, causas: 0, clientes: db.clientes.length } })
    }
    return error(400, 'En la demo no se borran los datos de práctica: esto se hace en la versión con servidor.')
  }

  if (metodo === 'GET' && url === '/cobranzas/etapas-cliente') return ok(config, [])
  if (metodo === 'GET' && url === '/importar/trabajos') return ok(config, [])
  // Historial de cargas (admin): en la demo no se suben cargas al servidor.
  if (metodo === 'GET' && url === '/importar/historial') {
    return ok(config, { total: 0, pagina: 1, por_pagina: Number(params.por_pagina) || 15, items: [], personas: [] })
  }
  if (metodo === 'POST' && /^\/importar\/trabajos\/[^/]+\/deshacer$/.test(url)) {
    return error(404, 'Carga no encontrada')
  }

  // ---- Mi seguimiento (mismo cálculo que backend/app/routers/seguimiento.py) ----
  if (metodo === 'GET' && url === '/seguimiento') {
    const yo = usuarioDelToken(config, db)
    const persona = params.usuario_id ? db.usuarios.find((u) => u.id === params.usuario_id) : yo
    if (!persona) return error(404, 'Usuario no encontrado')
    const dias = Math.min(90, Math.max(7, Number(params.dias) || 30))
    const hoyIso = hoy()
    const dia = (iso: string) => {
      const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }
    const masDias = (iso: string, n: number) => dia(new Date(new Date(`${iso}T12:00:00`).getTime() + n * 86_400_000).toISOString())
    const desde = masDias(hoyIso, -(dias - 1))
    const NO_PROPIAS = ['automatica', 'ingreso', 'cambio_datos', 'etapa', 'eliminada_cartera', 'pago_anulado', 'acuerdo_baja']
    const tipo = (id: number | null) => db.tiposGestion.find((t) => t.id === id)
    const propias = db.gestiones
      .filter((g) => g.usuario_id === persona.id && !NO_PROPIAS.includes(tipo(g.tipo_id)?.codigo ?? ''))
      .map((g) => ({ ...g, dia: dia(g.fecha_gestion), t: tipo(g.tipo_id) }))
    const gestiones = propias.filter((g) => g.dia >= desde && g.dia <= hoyIso)
    const contar = (lista: typeof gestiones) => ({
      gestiones: lista.length,
      contactos: lista.filter((g) => g.t?.categoria === 'contacto').length,
      promesas: lista.filter((g) => g.t?.codigo === 'promesa_pago').length,
    })
    const acuerdosPeriodo = db.acuerdos.filter((a) => a.usuario_id === persona.id
      && a.fecha_acuerdo >= desde && a.fecha_acuerdo <= hoyIso)
    const vigentePago = (p: DB['pagos'][number]) => !(p as { anulado_at?: string }).anulado_at
    let cumplidas = 0
    let vencidas = 0
    for (const g of gestiones.filter((x) => x.t?.codigo === 'promesa_pago' && x.fecha_proximo_contacto)) {
      const limite = masDias(g.fecha_proximo_contacto!, 3)
      if (db.pagos.some((p) => vigentePago(p) && p.cobranza_id === g.cobranza_id && p.fecha_pago >= g.dia && p.fecha_pago <= limite)) cumplidas++
      else if (g.fecha_proximo_contacto! < hoyIso) vencidas++
    }
    const pagosPeriodo = db.pagos.filter((p) => vigentePago(p) && p.usuario_id === persona.id
      && p.fecha_pago >= desde && p.fecha_pago <= hoyIso)
    const cobranza = (id: string) => db.cobranzas.find((c) => c.id === id)
    const deudor = (id: string) => db.deudores.find((d) => d.id === cobranza(id)?.deudor_id)?.nombre ?? '—'
    const mios = db.acuerdos.filter((a) => a.usuario_id === persona.id
      || (cobranza(a.cobranza_id) as { ejecutivo_id?: string | null } | undefined)?.ejecutivo_id === persona.id)
    const cuotasPeriodo = mios.filter((a) => ['vigente', 'cumplido', 'incumplido'].includes(a.estado))
      .flatMap((a) => a.cuotas).filter((q) => q.fecha_vencimiento >= desde && q.fecha_vencimiento <= hoyIso)
    const vigentes = mios.filter((a) => a.estado === 'vigente')
    const saldo = (q: { monto: string; monto_pagado: string }) => Number(q.monto) - Number(q.monto_pagado)
    const atrasados = vigentes.map((a) => {
      const malas = a.cuotas.filter((q) => q.estado !== 'pagada' && q.fecha_vencimiento < hoyIso)
      return malas.length === 0 ? null : {
        cobranza_id: a.cobranza_id, numero: cobranza(a.cobranza_id)?.numero ?? 0, deudor: deudor(a.cobranza_id),
        cuotas_atrasadas: malas.length, monto_atrasado: String(malas.reduce((s, q) => s + saldo(q), 0)),
        desde: malas.map((q) => q.fecha_vencimiento).sort()[0],
      }
    }).filter((x) => x !== null).sort((a, b) => a!.desde.localeCompare(b!.desde))
    const enUnaSemana = masDias(hoyIso, 7)
    const proximas = vigentes.flatMap((a) => a.cuotas
      .filter((q) => q.estado !== 'pagada' && q.fecha_vencimiento >= hoyIso && q.fecha_vencimiento <= enUnaSemana)
      .map((q) => ({ cobranza_id: a.cobranza_id, numero: cobranza(a.cobranza_id)?.numero ?? 0, deudor: deudor(a.cobranza_id),
        cuota: q.numero_cuota, de: a.numero_cuotas, fecha: q.fecha_vencimiento, monto: String(saldo(q)) })))
      .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.numero - b.numero).slice(0, 30)
    const porTipo = new Map<string, number>()
    for (const g of gestiones) porTipo.set(g.t?.nombre ?? 'Sin tipo', (porTipo.get(g.t?.nombre ?? 'Sin tipo') ?? 0) + 1)
    return ok(config, {
      usuario_id: persona.id, usuario: persona.nombre, desde, hasta: hoyIso,
      hoy: { ...contar(gestiones.filter((g) => g.dia === hoyIso)), acuerdos: acuerdosPeriodo.filter((a) => a.fecha_acuerdo === hoyIso).length },
      periodo: {
        ...contar(gestiones), acuerdos: acuerdosPeriodo.length,
        monto_acordado: String(acuerdosPeriodo.reduce((s, a) => s + Number(a.monto_total_acordado), 0)),
        promesas_cumplidas: cumplidas, promesas_vencidas: vencidas,
        pagos_registrados: pagosPeriodo.length, monto_pagos: String(pagosPeriodo.reduce((s, p) => s + Number(p.monto), 0)),
        cuotas_vencidas: cuotasPeriodo.length, cuotas_pagadas: cuotasPeriodo.filter((q) => q.estado === 'pagada').length,
      },
      por_dia: Array.from({ length: dias }, (_, i) => {
        const fecha = masDias(desde, i)
        return { fecha, gestiones: gestiones.filter((g) => g.dia === fecha).length }
      }),
      por_tipo: [...porTipo].map(([t, cantidad]) => ({ tipo: t, cantidad }))
        .sort((a, b) => b.cantidad - a.cantidad || a.tipo.localeCompare(b.tipo)),
      acuerdos_vigentes: vigentes.length,
      acuerdos_al_dia: vigentes.length - atrasados.length,
      por_cobrar: String(vigentes.flatMap((a) => a.cuotas).filter((q) => q.estado !== 'pagada').reduce((s, q) => s + saldo(q), 0)),
      atrasados, proximas_cuotas: proximas,
      ultimas: [...propias].sort((a, b) => b.fecha_gestion.localeCompare(a.fecha_gestion)).slice(0, 10).map((g) => ({
        cobranza_id: g.cobranza_id, numero: cobranza(g.cobranza_id)?.numero ?? 0, deudor: deudor(g.cobranza_id),
        tipo: g.t?.nombre ?? null, descripcion: g.descripcion.slice(0, 180), fecha: g.fecha_gestion,
      })),
    })
  }

  // ---- lo que necesita servidor de verdad ----
  return error(501, 'Esta función (descargas Excel/Word, carga masiva) está disponible en la versión completa con servidor.')
}
