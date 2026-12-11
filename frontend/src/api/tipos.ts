// Tipos TypeScript que reflejan los schemas Pydantic del backend.
// Si el backend cambia un schema, actualizar aquí.

// Usuario del equipo (pantalla de administración).
export interface Usuario {
  id: string
  nombre: string
  email: string
  rol_id: number
  rol_nombre: string | null
  cliente_id: string | null
  activo: boolean
  mfa_activo: boolean
  debe_cambiar_password: boolean
  bloqueado: boolean
  ultimo_acceso?: string | null
  created_at?: string
}

// El usuario con sesión iniciada, con su organización y plan.
export interface UsuarioActual {
  id: string
  nombre: string
  email: string
  rol_id: number
  rol: string
  cliente_id: string | null
  mfa_activo: boolean
  debe_cambiar_password: boolean
  organizacion: {
    id: string
    nombre: string
    plan: 'base' | 'profesional' | 'premium'
    estado: string
    funciones: string[]
    etiquetas: Record<string, string>
  }
  /** Lo que su rol puede hacer además de trabajar sus casos. */
  permisos?: string[]
}

export interface SesionActiva {
  id: string
  creada_at: string
  ultimo_uso_at: string
  ip: string | null
  user_agent: string | null
  actual: boolean
}

export type TipoCampo = 'texto' | 'numero' | 'monto' | 'fecha' | 'seleccion' | 'si_no'

// Campo que la organización agregó a sus cobranzas o deudores.
export interface CampoPersonalizado {
  id: string
  entidad: 'cobranza' | 'deudor'
  clave: string
  etiqueta: string
  tipo: TipoCampo
  opciones: string[]
  cliente_id: string | null
  obligatorio: boolean
  orden: number
  activo: boolean
}

export type DatosExtra = Record<string, string | boolean>

export interface Rol {
  id: number
  nombre: string
  descripcion: string | null
}

export interface Cliente {
  id: string
  rut: string
  razon_social: string
  nombre_fantasia: string | null
  instrucciones_pago?: string | null
  dias_para_demanda?: number | null
  pct_honorarios_judicial?: string | null
}

export interface Filial {
  id: number
  cliente_id: string
  nombre: string
  activo: boolean
}

export interface Deudor {
  id: string
  rut: string
  tipo: 'natural' | 'juridica'
  nombre: string
  comuna: string | null
  ciudad: string | null
  direccion?: string | null
  departamento?: string | null
  region?: string | null
  empleador?: string | null
  cargo?: string | null
  telefono_trabajo?: string | null
  contacto_alt_nombre?: string | null
  contacto_alt_relacion?: string | null
  contacto_alt_telefono?: string | null
  en_boletin_comercial: boolean
  observaciones: string | null
  datos_extra: DatosExtra
}

export interface Contacto {
  id: string
  deudor_id: string
  tipo: 'telefono' | 'celular' | 'email' | 'whatsapp' | 'otro'
  valor: string
  activo: boolean
}

export interface DeudorBusqueda extends Deudor {
  /** Dónde coincidió la búsqueda si no se ve a simple vista (ej. "Celular: +56 9 1234 5678"). */
  coincide?: string | null
  total_cobranzas: number
  cobranzas_abiertas: number
  saldo_abierto: number
  /** Volvió a deber después de cerrar una deuda (cada cobranza sigue siendo una cuenta aparte). */
  reincidente?: boolean
  cobranzas_cerradas?: number
}

export interface DeudorDetalle extends Deudor {
  contactos: Contacto[]
  reincidente?: boolean
  cobranzas_cerradas?: number
}

export type EstadoCobranza =
  | 'activa' | 'acuerdo_pago' | 'judicial' | 'pagada' | 'archivada' | 'castigo' | 'eliminada'

export type TipoDocumento =
  | 'pagare' | 'factura' | 'letra' | 'cheque' | 'contrato' | 'boleta' | 'credito' | 'otro'

// Situación que marca el equipo como resultado de la gestión (lo que el sistema no puede saber):
// es la resolución que sale en el informe general. Ver backend app/resolucion.py.
export type SituacionCobranza =
  | 'reclamo' | 'solo_gastos' | 'pago_por_confirmar' | 'suspendida_cliente' | 'fallecido' | 'quiebra'
  | 'inubicable' | 'sin_contacto' | 'antieconomico' | 'otra'

// Ciclo de vida: la etapa abierta (el término sale del estado).
export type EtapaCobranza = 'ingreso' | 'extrajudicial' | 'para_demanda' | 'judicial'

export interface Cobranza {
  id: string
  /** En las búsquedas: dónde coincidió, si no se ve a simple vista (teléfono, dirección, paciente…). */
  coincide?: string | null
  /** Etapa que informa el cliente en su planilla (ej. "Judicial", "Pre-judicial"). */
  etapa_cobranza?: string | null
  numero: number
  cliente_id: string
  deudor_id: string
  filial_id: number | null
  id_externo: string | null
  monto_original: string
  monto_actual: string
  tipo_documento: TipoDocumento
  numero_documento: string | null
  fecha_vencimiento_documento: string | null
  fecha_origen: string | null
  numero_operacion: string | null
  estado: EstadoCobranza
  tipo: 'extrajudicial' | 'judicial'
  etapa?: EtapaCobranza
  etapa_desde?: string | null
  motivo_cierre?: string | null
  fecha_cierre?: string | null
  situacion?: SituacionCobranza | null
  situacion_nota?: string | null
  situacion_desde?: string | null
  fecha_ingreso: string | null
  observaciones: string | null
  datos_extra: DatosExtra
  // Para listados
  deudor_nombre?: string | null
  deudor_rut?: string | null
  cliente_nombre?: string | null
  ejecutivo_id?: string | null
  ejecutivo_nombre?: string | null
  filial_nombre?: string | null
}

export interface TerceroEnCobranza {
  tercero_id: string
  rol: string
  nombre: string
  rut: string | null
  contactos?: { tipo: string; valor: string }[]
  direccion?: string | null
}

export interface CobranzaDetalle extends Cobranza {
  cliente: Cliente | null
  filial: Filial | null
  deudor: Deudor | null
  terceros: TerceroEnCobranza[]
}

export interface TipoGestion {
  id: number
  nombre: string
  codigo: string | null
  categoria: 'contacto' | 'pago' | 'negativo' | 'judicial' | 'otro'
  activo: boolean
  propio: boolean
  /** Cuántas veces lo usó quien consulta en los últimos 90 días. */
  usos?: number
  /** Cuándo lo usó por última vez quien consulta (90 días): los más recientes se ven primero. */
  ultimo_uso?: string | null
}

/** Gestión predefinida de una persona: el menú bajo "¿Qué pasó?" (cada cuenta tiene las suyas). */
export interface GestionPredefinida {
  id: string
  grupo: string
  texto: string
  descripcion: string
  tipo_id: number | null
  /** Próximo contacto en estos días hábiles (0 = sin próximo contacto). */
  dias: number
  orden: number
}

export interface Gestion {
  id: string
  cobranza_id: string
  usuario_id: string
  usuario_nombre: string | null
  es_masivo: boolean
  /** Carga masiva: quién subió la planilla. */
  subido_por_nombre?: string | null
  tipo_id: number | null
  descripcion: string
  fecha_gestion: string
  fecha_proximo_contacto: string | null
  /** Veces que se editó ("editado", como en WhatsApp) y la última edición. */
  ediciones?: number
  editada_at?: string | null
  editada_por_nombre?: string | null
  /** La gestión de un abono: su pago y, si se anuló, cuándo y por qué. */
  pago_id?: string | null
  pago_anulado_at?: string | null
  pago_motivo_anulacion?: string | null
  /** La gestión de un acuerdo que después se renegoció (quedó sin efecto). */
  acuerdo_renegociado?: boolean
  /** El acuerdo se corrigió después (error de tipeo): lo que dice esta gestión ya no corre. */
  acuerdo_corregido?: boolean
  acuerdo_motivo?: string | null
}

/** Una versión de una gestión: la original (0), cada edición y la actual. */
export interface GestionVersion {
  version: number
  actual: boolean
  fecha_gestion: string
  tipo_id: number | null
  tipo_nombre: string | null
  descripcion: string
  fecha_proximo_contacto: string | null
  escrita_por: string | null
  escrita_at: string | null
}

export type EstadoAcuerdo = 'vigente' | 'cumplido' | 'incumplido' | 'renegociado' | 'corregido' | 'anulado'
export type EstadoCuota = 'pendiente' | 'pagada' | 'vencida' | 'pagada_parcial'

export interface Cuota {
  id: string
  acuerdo_id: string
  numero_cuota: number
  monto: string
  fecha_vencimiento: string
  monto_pagado: string
  estado: EstadoCuota
  // Desglose (acuerdos creados con la calculadora)
  capital?: string | null
  intereses?: string | null
  honorarios?: string | null
  gastos_judiciales?: string | null
  comision?: string | null
}

export interface Acuerdo {
  id: string
  cobranza_id: string
  estado: EstadoAcuerdo
  fecha_acuerdo: string | null
  fecha_termino: string | null
  pie: string
  monto_total_acordado: string
  numero_cuotas: number
  dia_pago: number | null
  fecha_primera_cuota: string
  /** Renegociado: por qué quedó sin efecto y cuál lo reemplazó. */
  motivo_termino?: string | null
  reemplazado_por?: string | null
  /** Sube cada vez que se corrige. */
  version?: number
  etapas?: Partial<Record<EtapaAcuerdo, { estado: 'lista' | 'no_aplica'; fecha: string; por: string }>>
}

export type EtapaAcuerdo = 'enviado' | 'aceptado' | 'tarjeta' | 'notaria' | 'legalizado' | 'en_marcha'

export interface AcuerdoDetalle extends Acuerdo {
  cuotas: Cuota[]
}

export type FormaPago =
  | 'transferencia' | 'cheque' | 'efectivo' | 'deposito'
  | 'flow' | 'presencial' | 'bonificacion' | 'otro'

export interface Pago {
  id: string
  cobranza_id: string
  cuota_id: string | null
  fecha_pago: string
  monto: string
  capital: string
  honorarios: string
  intereses: string
  gastos_judiciales: string
  /** Comisión del pago en línea (Flow). */
  comision?: string
  forma_pago: FormaPago | null
  numero_comprobante: string | null
  estado_pago: 'pagado' | 'abono' | 'cuota' | 'bonificacion'
  observaciones?: string | null
  created_at?: string
  // Para el historial
  numero_cobranza?: number | null
  numero_cuota?: number | null
  usuario_nombre?: string | null
  usuario_id?: string
  deudor_nombre?: string | null
  // Anulación (un pago mal ingresado se anula: no se borra ni se edita)
  anulado_at?: string | null
  anulado_por_nombre?: string | null
  motivo_anulacion?: string | null
  ediciones?: number
  editado_at?: string | null
  editado_por_nombre?: string | null
  /** false: pago de una cobranza que ya estaba cerrada como pagada (carga de pagos): no movió el saldo. */
  descuenta_saldo?: boolean
}

export interface ReporteUsuario {
  usuario_id: string
  nombre: string
  activo: boolean
  gestiones_total: number
  gestiones_por_tipo: Record<string, number>
  acuerdos_creados: number
  pagos_ingresados: number
  monto_pagos: string
  deudores_gestionados?: number
  deudores_contactados?: number
  /** % de las llamadas/mensajes en que hubo contacto (no "no contesta"). */
  tasa_contacto?: number | null
  promesas?: number
  /** Pagos en las cobranzas que tiene asignadas. */
  recuperado_cartera?: string
  cartera_asignada?: number
  sin_gestion?: number
  dias_top?: { fecha: string; gestiones: number }[]
  hora_pico?: number | null
}

// Datos institucionales de la organización (tabla `empresa`).
// De acá salen el membrete y el pie de los documentos Word.
export interface Empresa {
  razon_social: string
  nombre_fantasia: string | null
  rut: string | null
  wordmark: string
  bajada: string | null
  firma_documentos: string | null
  direccion: string | null
  ciudad: string | null
  horario_atencion: string | null
  telefonos: string | null
  emails: string | null
  sitio_web: string | null
  instrucciones_pago: string | null
  tiene_logo?: boolean
  logo_actualizado_at?: string | null
  updated_at?: string | null
}

// ---------- Fase 2: agenda, calculadora, mensaje de pago ----------

export type TipoItemAgenda = 'contacto' | 'promesa' | 'cuota' | 'recordatorio' | 'plazo' | 'baja'

export type SeccionAgenda =
  | 'bajas' | 'cuotas_vencidas' | 'cuotas' | 'promesas' | 'llamadas' | 'whatsapp' | 'correos'
  | 'visitas' | 'plazos' | 'tareas'

export type TipoRecordatorio = 'llamada' | 'whatsapp' | 'correo' | 'visita' | 'tarea'

export interface ItemAgenda {
  tipo: TipoItemAgenda
  fecha: string
  hora: string | null
  titulo: string
  detalle: string | null
  atrasado: boolean
  cobranza_id: string | null
  numero_cobranza: number | null
  deudor: string | null
  monto: number | null
  responsable_id: string | null
  recordatorio_id: string | null
  cuota_id: string | null
  causa_id?: string | null
  acuerdo_id?: string | null
  /** Para marcarlo como hecho (los recordatorios usan su propio estado). */
  clave?: string | null
  hecho?: boolean
  seccion?: SeccionAgenda
}

export interface Recordatorio {
  id: string
  tipo?: TipoRecordatorio
  usuario_id: string
  cobranza_id: string | null
  fecha: string
  hora: string | null
  titulo: string
  nota: string | null
  estado: 'pendiente' | 'hecho' | 'descartado'
}

export interface ValorUF {
  fecha: string
  valor: string
  fuente: string | null
}

export type Modalidad = 'extrajudicial' | 'judicial'

export interface TramoHonorarios {
  desde_uf: string
  hasta_uf: string | null
  porcentaje: string
  monto_base: string
  honorarios: string
}

export interface ResultadoHonorarios {
  modalidad: Modalidad
  capital: string
  uf: string | null
  capital_uf: string | null
  tramos: TramoHonorarios[]
  total_honorarios: string
  total_deuda: string
  /** % de honorarios judiciales aplicado */
  pct_judicial?: string | null
}

export interface FilaPlan {
  numero: number
  fecha: string | null
  capital: string
  intereses: string
  honorarios: string
  gastos_judiciales: string
  comision: string
  total: string
}

export interface PlanAcuerdo {
  modalidad: Modalidad
  capital: string
  abono_inicial: string
  capital_pie: string
  honorarios_pie: string
  capital_en_cuotas: string
  numero_cuotas: number
  tasa_mensual: string
  uf: string | null
  cuota_capital: string
  interes_mensual: string
  honorarios_cuota: string
  gastos_judiciales: string
  comision_pct: string
  comision_total: string
  ajuste: string
  valor_cuota: string
  total_intereses: string
  total_honorarios: string
  total_en_cuotas: string
  gran_total: string
  cuotas: FilaPlan[]
  texto: string
  /** % de honorarios judiciales aplicado */
  pct_judicial?: string | null
}

export interface MensajePago {
  texto: string
  asunto: string
  telefono: string | null
  email: string | null
  whatsapp_url: string | null
  mailto_url: string | null
  falta_datos_pago: boolean
}

// ---------- Portal de mandantes ----------

export interface ResumenPortal {
  cliente: string
  estudio: string
  asignado: string
  saldo_abierto: string
  casos_abiertos: number
  casos_totales: number
  recuperado_total: string
  recuperado_mes: string
  acuerdos_vigentes: number
  acuerdos_por_aprobar: number
  meses: { mes: string; capital: string }[]
}

export interface CobranzaPortal {
  id: string
  numero: number
  id_externo: string | null
  deudor: string
  rut: string
  monto_original: string
  monto_actual: string
  estado: EstadoCobranza
  fecha_ingreso: string | null
  ultima_gestion: string | null
}

export interface FichaPortal extends CobranzaPortal {
  gestiones: { fecha: string; tipo: string | null; descripcion: string }[]
  pagos: { fecha_pago: string; monto: string; capital: string; forma_pago: FormaPago | null }[]
  acuerdo: (AcuerdoDetalle & { firma_cliente: FirmaCliente; observaciones: string | null }) | null
}

export type FirmaCliente = 'sin_firmar' | 'pendiente' | 'firmado_confirmado'

export interface AcuerdoPendiente {
  id: string
  cobranza_id: string
  numero_cobranza: number
  deudor: string
  fecha_acuerdo: string
  pie: string
  monto_total_acordado: string
  numero_cuotas: number
  firma_cliente: FirmaCliente
  observaciones: string | null
}

// ---------- Portal del deudor ----------

export interface EnlaceDeudor {
  created_at: string
  expira_at: string
  creado_por: string | null
  accesos: number
  ultimo_acceso_at: string | null
  bloqueado: boolean
}

export interface EnlaceDeudorNuevo extends EnlaceDeudor {
  url: string
  mensaje: string
  whatsapp_url: string
  mailto_url: string | null
}

export type EstadoCuotaDeudor = 'pagada' | 'pendiente' | 'parcial' | 'atrasada'

export interface CuotaDeudor {
  numero: number
  vence: string
  monto: string
  pagado: string
  estado: EstadoCuotaDeudor
}

export interface DeudaDeudor {
  numero: number
  acreedor: string
  estado: EstadoCobranza
  capital_pendiente: string
  convenio: {
    estado: 'vigente' | 'cumplido'
    fecha: string | null
    total: string
    pie: string
    numero_cuotas: number
    cuotas_pagadas: number
    pagado: string
    por_pagar: string
    cuotas_atrasadas: number
    monto_atrasado: string
    proxima: CuotaDeudor | null
    cuotas: CuotaDeudor[]
  } | null
  pagos: { fecha: string; monto: string }[]
  como_pagar: string | null
}

export interface EstadoDeudorPublico {
  nombre: string
  estudio: {
    nombre: string
    telefonos: string | null
    emails: string | null
    horario: string | null
    sitio_web: string | null
    direccion: string | null
    logo: string | null
  }
  deudas: DeudaDeudor[]
  al: string
  enlace_vence: string
}

// ---------- Avisos y Mi seguimiento ----------

export interface Avisos {
  atrasados: ItemAgenda[]
  hoy: ItemAgenda[]
  manana: ItemAgenda[]
}

export interface Seguimiento {
  usuario_id: string
  usuario: string
  desde: string
  hasta: string
  hoy: { gestiones: number; contactos: number; promesas: number; acuerdos: number }
  periodo: {
    gestiones: number
    contactos: number
    promesas: number
    acuerdos: number
    promesas_cumplidas: number
    promesas_vencidas: number
    monto_acordado: string
    pagos_registrados: number
    monto_pagos: string
    cuotas_vencidas: number
    cuotas_pagadas: number
  }
  por_dia: { fecha: string; gestiones: number }[]
  por_tipo: { tipo: string; cantidad: number }[]
  acuerdos_vigentes: number
  acuerdos_al_dia: number
  por_cobrar: string
  atrasados: { cobranza_id: string; numero: number; deudor: string; cuotas_atrasadas: number; monto_atrasado: string; desde: string }[]
  proximas_cuotas: { cobranza_id: string; numero: number; deudor: string; cuota: number; de: number; fecha: string; monto: string }[]
  ultimas: { cobranza_id: string; numero: number; deudor: string; tipo: string | null; descripcion: string; fecha: string }[]
}

// ---------- Carga masiva en segundo plano ----------

export interface ColumnaAnalizada {
  titulo: string
  clave: string | null      // lo que reconoció el sistema (rut, monto, t_telefono…)
  rol: string | null        // rol del tercero (paciente, aval…)
  campo: string | null      // campo adicional existente con ese título
  llenas: number
}

export interface HojaAnalizada {
  nombre: string
  fila_titulos: number
  filas: number
  sirve: boolean
  columnas: ColumnaAnalizada[]
}

export interface ResultadoCarga {
  filas_procesadas: number
  cobranzas_creadas: number
  cobranzas_actualizadas: number
  ya_existian: number
  deudores_nuevos: number
  contactos_agregados: number
  gestiones_creadas: number
  /** Carga de acuerdos: cuántos acuerdos entraron (con sus pagos). */
  acuerdos_creados?: number
  /** Carga de pagos: cuántos pagos entraron y el capital que suman al recupero. */
  pagos_creados?: number
  capital_cargado?: number
  campos_creados: string[]
  filiales_creadas: string[]
  errores: { hoja: string; fila: number; error: string }[]
  total_errores: number
  avisos: string[]
  error?: string
  /** Hay un Excel con las filas que no entraron (lo faltante en amarillo): GET /importar/trabajos/{id}/errores. */
  excel_errores?: boolean
  /** Fue una prueba: se revisó todo y no se guardó nada. */
  simulacion?: boolean
  /** Se deshizo la carga: cuántas gestiones se borraron. */
  deshecha?: number
  /** Cuentas nuevas por filial (carga de cobranzas): para comparar con lo que informó el cliente. */
  nuevas_por_filial?: Record<string, { cuentas: number; capital: number }>
  /** Hay un Excel con las cuentas nuevas y por qué podrían ya estar: GET /importar/trabajos/{id}/nuevas. */
  excel_nuevas?: boolean
  /** Cuentas nuevas con señales de que podrían estar repetidas (mismo ID en otra filial, deudor con otras cuentas). */
  nuevas_con_pista?: number
  /** La persona canceló la carga: no se guardó nada. */
  cancelada?: boolean
}

export interface Trabajo {
  id: string
  tipo: string
  /** cancelando: se pidió cancelar y se detiene en el próximo lote; cancelado: no guardó nada. */
  estado: 'en_cola' | 'procesando' | 'cancelando' | 'terminado' | 'cancelado' | 'error'
  archivo: string | null
  total: number
  procesadas: number
  resultado: ResultadoCarga | null
}

export interface ResultadoMasivo {
  seleccionadas: number
  cambiadas: number
  omitidas: number
  por_ejecutivo: Record<string, number>
}

/** Etapa de resolución: las resoluciones agrupadas en 7 (app/resolucion.py: ETAPAS_RESOLUCION). */
export type EtapaResolucion = 'sin_contactar' | 'contactado' | 'compromiso' | 'en_riesgo' | 'en_espera' | 'judicial' | 'terminada'

/** En qué está la cobranza hoy (GET /cobranzas/resoluciones). */
export interface Resolucion {
  clave: string
  nombre: string
  tono: string
  detalle: string
  significado?: string
  etapa?: { clave: EtapaResolucion; nombre: string; tono: string; significado: string }
  judicial?: { clave: string; nombre: string; tono: string; detalle: string } | null
}

// ------------------------------------------------------------ historial de cargas (admin)

/** Una carga masiva en el historial: GET /importar/historial. */
export interface CargaHistorial {
  id: string
  tipo: 'carga_cobranzas' | 'carga_gestiones' | 'carga_acuerdos' | 'carga_pagos'
  tipo_nombre: string
  estado: Trabajo['estado']
  archivo: string | null
  total: number
  procesadas: number
  creado_at: string | null
  terminado_at: string | null
  creado_por: string
  creado_por_nombre: string | null
  /** Clientes de lo que dejó la carga (vacío si no guardó nada). */
  clientes: string[]
  /** Solo revisión: no guardó nada. */
  simulacion: boolean
  excel_errores: boolean
  resumen: Record<string, number | string>
  /** Cuántas se deshicieron (null si la carga sigue vigente). */
  deshecha: number | null
  deshacer: { motivo: string; por: string; at: string } | null
  puede_deshacer: boolean
}

export interface HistorialCargas {
  total: number
  pagina: number
  por_pagina: number
  items: CargaHistorial[]
  /** Quienes han subido cargas (para el filtro). */
  personas: { id: string; nombre: string }[]
}

/** POST /importar/trabajos/{id}/deshacer */
export interface ResultadoDeshacer {
  deshechas: number
  conservadas: number
  detalle_conservadas: string | null
  pagos_anulados?: number
  actualizadas_sin_revertir?: number
}
