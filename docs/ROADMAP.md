# Hoja de ruta: Cartera como producto SaaS

## Operación con cartera real ✅ (noviembre 2026)

- Carga de la planilla del cliente tal como viene (varias hojas, títulos con
  sus nombres, paciente como tercero, teléfonos y correos múltiples, estado
  desde "Etapas de cobranza"), en segundo plano con avance y errores
  descargables; actualización de cobranzas existentes (admin). Probada con
  4.479 filas reales: 4.448 cobranzas y 31 errores de RUT.
- Gestiones masivas con tipo, persona y próximo contacto (por N°, ID o RUT).
- Asignar / repartir cartera entre ejecutivos; eliminar de cartera (estado
  propio, en informes); anular pagos sin borrar; acuerdos sin pago 3 meses →
  "para dar de baja"; agenda y avisos por secciones; paso a producción con
  numeración desde 40.000.
- Pendiente: servidor MCP propio (consultas de Claude por organización,
  solo lectura).

## Interfaz más simple ✅ (noviembre 2026)

- Fase A: menú por áreas y según el rol, con íconos y grupos plegables;
  los pendientes en un solo lugar (campana, inicio y recordatorio del día).
- Fase B: la ficha de la cobranza en pestañas con una cabecera fija
  (deudor, contacto, etapa y saldo); un solo camino para registrar pagos;
  ciclo de vida en una línea (el detalle, en la pestaña Judicial); los 5
  tipos de gestión que más usa cada persona y "Más…"; renegociar y dar de
  baja un acuerdo con confirmación.
- Pendiente (Fase C): barra inferior en el celular, pantallas vacías con
  ayuda y "primeros pasos" para el administrador.

## Informe general (estado de cartera) ✅ (diciembre 2026)

- Resolución de cada cobranza (en qué está hoy) calculada desde los datos:
  pagado, acuerdo al día o atrasado, abona sin acuerdo, promesa, en gestión,
  para demandar…; y la resolución judicial según el último trámite
  (encargada a receptor, búsqueda negativa, notificado, embargo…).
- Situaciones que se marcan al registrar una gestión ("Reclamo /
  situación"): reclamo, pendiente solo gastos de cobranza, pago por
  confirmar, suspendida por el cliente, fallecido, sin datos de contacto u
  otra, hasta que se registra que se resolvió.
- Excel para el equipo y el cliente: resumen con cifras, resolución por
  filial y glosario; una hoja por filial con las 3 últimas gestiones y
  trámites, siguiendo el formato del informe que ya se enviaba.

## Gestiones predefinidas propias de cada usuario

- Hecho (migración 0028): cada cuenta agrega, corrige y quita las suyas
  (nombre en el menú, texto, tipo de gestión, próximo contacto en días
  hábiles y grupo), partiendo de las de siempre.
- Pendiente: ordenarlas a mano y que el administrador deje un juego por
  defecto para toda la organización (hoy el de partida está en
  `app/predefinidas.py`).

## Pendientes en pausa

Acordados, pero en espera hasta que se pidan:

- **SQLAlchemy 2.1**: usa por defecto el conector psycopg 3 en vez de
  psycopg2, así que con la URL actual (`postgresql://`) la app no arranca.
  Para actualizar: instalar `psycopg[binary]` (o escribir
  `postgresql+psycopg2://` en `DATABASE_URL`), correr los tests y probar
  la conexión a Supabase. Dependabot no lo propone (`.github/dependabot.yml`).
- **Optimizar tiempos de espera (marzo 2027, tercer mes de operación)**: a
  ~15.000 gestiones por semana, en marzo habrá ~200 mil. Antes de que se
  note: totales de Panel, Equipo, informe por ejecutivo y agenda del equipo
  calculados en la base (GROUP BY, no fila por fila en Python) y resúmenes
  precalculados por mes; revisar "Query Performance" de Supabase con los
  datos reales; limpiar registros viejos que no aportan (sesiones vencidas,
  trabajos de carga de más de 90 días, eventos de acceso antiguos). Meta: que
  ninguna pantalla pase de 1 segundo, sin subir de plan.
- **Capacidad y costos a largo plazo (sin subir de plan)**. Medidas de
  referencia: una gestión ocupa ~0,8 KB con sus índices (no se copia a la
  auditoría); con pagos, acuerdos y demás, la base crece ~1 GB al año a
  15.000 gestiones por semana. Supabase Pro incluye 8 GB de base y 100 GB de
  archivos (Storage). En orden, cuando corresponda:
  1. Optimizar consultas (ver "Optimizar tiempos de espera", marzo 2027): lo
     que más posterga subir de plan.
  2. Limpieza automática mensual: sesiones vencidas, trabajos de carga de más
     de 90 días, eventos de acceso de más de 1 año.
  3. Respaldo externo semanal (exportación a Google Drive), además de los
     respaldos diarios de Supabase (7 días). Seguridad, no ahorro.
  4. Archivo histórico (en 2–3 años): cobranzas terminadas hace más de 2–3
     años y sus gestiones pasan a un archivo comprimido en Storage, fuera de
     la base activa, consultable y restaurable. Mantiene la base chica.
  5. PDF adjuntos (si se agregan): siempre en Supabase Storage, nunca en la
     base; comprimir los escaneos al subir (~300 KB por hoja).
  6. Subir de plan solo con métricas: memoria de Supabase sobre 80 % por días
     (Micro → Small, +US$ 15/mes) o muchas personas a la vez (Render
     Starter → Standard, +US$ 18/mes).
- **Colores editables**: que cada organización elija los colores de la app
  (acento, barra lateral, botones) desde Configuración, con vista previa y
  contraste revisado. Los colores ya están en variables CSS: se guardan en
  la organización y se aplican al iniciar sesión.
- **App de escritorio (instalable)**: "Descargar la app" en el menú del
  perfil. Primero como PWA (manifiesto + service worker + botón que usa el
  aviso de instalación del navegador): se instala en Windows/Mac desde
  Chrome o Edge, abre en su propia ventana con ícono en el escritorio y la
  barra de tareas, y se actualiza sola con cada deploy. Si algún día se
  necesita algo que el navegador no permite (impresoras, archivos locales),
  empaquetarla con Tauri o Electron.
- **Revisión exhaustiva del diseño**: alinear los bloques de todas las
  pantallas (márgenes, anchos, alturas de tarjetas y formularios que hoy se
  ven descuadrados) y completar la tarjeta del login (logo, textos de ayuda,
  detalles visuales). Pantalla por pantalla, con capturas antes/después.

- **Abono a una causa con varias cobranzas**: registrar el pago una vez y que se
  reparta entre las cobranzas de la causa (proporcional al saldo o la más
  antigua primero). Hoy se registra cobranza por cobranza.
- **Avenimiento de una causa con varias cobranzas**: un solo plan de cuotas
  para la causa, repartido entre sus cobranzas. Hoy el acuerdo es por cobranza.

## Fase 1: cimientos ✅ (rama `saas/fase-1`)

- Migraciones versionadas con Alembic; la base existente se adopta sin pérdida.
- Multi-organización con aislamiento en dos capas (ORM + RLS de PostgreSQL),
  FKs compuestas, N° de cobranza correlativo por organización.
- Seguridad: Argon2id, tokens cortos + refresh rotativo en cookie httpOnly,
  sesiones revocables, bloqueo por intentos, 2FA, recuperación e invitaciones
  por correo, bitácora de accesos, cabeceras de seguridad, inmutabilidad en BD.
- Generalización: nombres neutros, terceros (aval/codeudor/paciente), campos
  personalizados por organización y por mandante, etiquetas propias, tipos de
  gestión propios, validación de RUT.
- Planes base / profesional / premium con funciones habilitables.
- CLI de plataforma, 30 tests contra Postgres real, CI con auditoría de dependencias.

## Fase 2: trabajo diario del estudio ✅

Hecho: agenda con calendario y atrasados, recordatorios, correo diario con la agenda
(`python -m app.cli enviar-agenda`), calculadora 3-6-9 con acuerdos/avenimientos asistidos
(cuotas con desglose que se usa al pagar), UF del día con caché, mensaje de pago listo para
WhatsApp/correo, pantalla de clientes con datos de transferencia propios.
Incluye el Word del acuerdo / avenimiento con el formato para aprobación del mandante.

| Módulo | Plan | Origen |
|---|---|---|
| **Agenda**: calendario de próximos contactos, promesas y cuotas por vencer; vista del día por ejecutivo | base | repo `agenda-cobranza` (calendario + gestiones por día) |
| **Recordatorios**: alertas internas (cuota vence mañana, promesa incumplida, próximo contacto) y aviso por correo al ejecutivo | profesional | — |
| **Calculadora 3-6-9 y acuerdos asistidos**: honorarios por tramos de UF, abono → capital/honorarios, plan de cuotas con interés y comisión Flow; crea el acuerdo directo en la cobranza y genera el Word | premium | repo `cobra369` (`calculos.js` ya portado como lógica de referencia) |
| **Avenimientos**: acuerdo judicial con su escrito para presentar | premium | depende del módulo judicial |
| **Mensaje de pago listo**: texto con monto, datos de transferencia y enlace; botón copiar / WhatsApp / correo | base | — |
| **UF del día** automática (para 3-6-9 y reajustes) | base | `cobra369/fetchUF.js` |

## Fase 3: judicial

- ✅ **Ciclo de vida de la cobranza**: ingreso → extrajudicial → para demanda
  → judicial (demanda, notificación, embargo, excepciones y sentencia, remate
  y pago) → término con motivo. Barra en la ficha de cada cobranza, historial
  de etapas, sin vuelta atrás desde judicial. Cada cliente fija a los cuántos
  días se sugiere demandar.
- ✅ **Causas** con varias cobranzas del mismo deudor (un rol), tribunales,
  abogado y procurador; **catálogo de trámites** con plazo de seguimiento,
  trámite siguiente, gasto y alerta (sacado del flujo procesal del sistema
  anterior del estudio); bandeja con plazos vencidos, de la semana y riesgo de
  abandono; plazos en la agenda; **embargos**; término de causa que cierra
  las cobranzas.
- ✅ **Gastos** por rendir al mandante, rendiciones por cliente, reembolso
  masivo y resumen de lo adeudado por cliente.
- ✅ Aviso de prescripción por tipo de documento antes de demandar
  (referencial, a confirmar por el abogado).
- Pendiente: litigantes y cuadernos, escritos desde plantillas (demanda
  ejecutiva, avenimiento, etc.), estudio corresponsal en pantalla
  (`cobranzas.estudio_a_cargo` ya existe), módulo judicial en la demo.
- **PJUD / Oficina Judicial Virtual**: el PJUD no ofrece una API pública. El
  camino es (1) importar lo que el abogado descarga o copia desde la OJV
  ("Mis causas", estado diario) y (2) si hace falta automatizar, contratar un
  proveedor con acceso autorizado. No se automatiza la Clave Única ni se
  saltan captchas. Se necesita un ejemplo real de lo que se exporta hoy.

## Fase 4: clientes y comunicaciones

- ✅ **Portal de mandantes** (plan profesional): el usuario con rol `mandante`
  entra a `/portal` y ve solo la cartera de su empresa: resumen con recupero
  mensual, ficha de cada caso (gestiones sin notas internas, acuerdo, pagos),
  aprobación u observación de acuerdos (queda como gestión en el caso) y
  descarga de recupero y rendición del mes. Se crea desde Usuarios con el
  rol "mandante" y su cliente.
- ✅ **Portal del deudor** (plan profesional): el ejecutivo genera desde la
  ficha un enlace personal (vence en 90 días, uno vigente por deudor) y lo
  manda por WhatsApp o correo. El deudor escribe su RUT y ve sus deudas, el
  avance de su convenio, cuotas atrasadas, próxima cuota, sus pagos y cómo
  pagar; nunca gestiones, notas, honorarios ni nombres del equipo. Cinco RUT
  equivocados bloquean el enlace. Cada día que lo abre queda una gestión
  automática en el caso. Pendiente: enviarlo solo junto con los recordatorios
  de cuota (envío automático, premium) y botón de pago en línea.
- **Comunicaciones masivas**: envío de correos con la cuenta Workspace del
  estudio (Gmail API) y SMS (exportación en el formato de carga del portal
  Entel, o su API si el contrato la incluye); cada envío queda como gestión.
  Integrar los proyectos existentes de envío masivo.
- **Envío automático** de recordatorios de cuota y **pagos en línea**
  (Flow / Khipu / Webpay) con conciliación automática: premium.

## Rendimiento (simulador)

`python -m app.cli simular --anios 5` llena una base de prueba con 5 años de
cartera con las proporciones de un estudio real (4.750 cobranzas, 60 mil
gestiones, 2.200 causas, 60 mil trámites, 4.200 pagos, 5.100 gastos) y
`medir-rendimiento` toma los tiempos. Medido en un PC de escritorio
(octubre 2026), sin red: listas, fichas y búsquedas entre 7 y 30 ms; bandeja
judicial 15–35 ms; avisos 32 ms; agenda del mes de todo el equipo ~115 ms;
panel ~70 ms.

Con `--anios 20` (el volumen de una migración histórica: 19 mil cobranzas,
250 mil gestiones, 9 mil causas, 280 mil trámites): listas, fichas,
búsquedas y bandeja judicial entre 10 y 50 ms; avisos 22 ms; agenda del mes
de todo el equipo ~190 ms; **panel ~240 ms** (lo siguiente a optimizar:
agregados precalculados por mes).

## Fase 5: operación del SaaS

- Panel de plataforma (organizaciones, planes, uso) y facturación.
- Alta de organizaciones en autoservicio con período de prueba.
- Ley 21.719: aviso de privacidad, derechos ARCO, retención y borrado
  programado de datos de casos cerrados, registro de tratamientos.
- Monitoreo de errores (Sentry), logs centralizados, respaldos probados.
- Tareas en segundo plano (envíos, recordatorios, cargas grandes).

## Proyectos futuros

- **Base de datos como fuente de verdad (evaluar).** Ver si corresponde, si es
  viable y si es necesario llevar a la base las reglas que hoy solo revisa la
  app tras la migración 0017:
  - quién edita una gestión: pasar el usuario de cada petición a la base
    (`app.usuario_id`) y que el trigger exija `editada_por` = ese usuario y
    la regla "las propias, o todas con el permiso";
  - fechas no futuras (gestión editada y fecha del acuerdo) como `CHECK` o
    en el trigger;
  - el vínculo entre un pago del total y el acuerdo que liquidó (hoy se
    deduce: acuerdo cumplido con cuotas impagas).
  El traspaso de trabajo entre cuentas seguiría como excepción deliberada
  (como pasar a producción).
- **Inicio personalizable con widgets.** Que cada usuario arme su pantalla de
  inicio a su gusto: elegir, ordenar y quitar widgets (agenda del día, avisos,
  mis números, cuotas por vencer, promesas, accesos rápidos…), guardado por
  persona en la base (no en el navegador) y con un inicio por defecto según
  el rol.

## Pedidos del 3 y 4 de diciembre de 2026

Marcar con [x] lo que se va terminando.

Pagos
- [x] Lugar central para pagos: ver todos (admin), corregir desglose y fecha, anular.
- [x] Editar el desglose o anular el abono también desde su gestión.
- [x] Abono anulado: su gestión en gris, con "Abono anulado" y el motivo.
- [x] Registro de pago: más contraste, limpio y alineado.
- [x] Rendición de un pago: correo listo para copiar, al ingresarlo y en el historial.

Acuerdos
- [x] Etapas: enviado a la clínica, aceptado, tarjeta enrolada (si aplica), notaría
      (si aplica), entregado legalizado (si aplica), en marcha.
- [x] Renegociar: el anterior queda en acuerdos pasados con su motivo (no como dado de
      baja) y el nuevo queda activo; coherente en la base y en la gestión.
- [x] Formulario: más contraste, alineado; redondeo con flechas arriba / abajo.
- [x] Vista previa con el pie y "copiar imagen" para el deudor (fecha, cantidad y monto
      de cuotas, sin desglose), marcada como borrador no oficial. Centrada: resumen (pie si
      hay, y cuotas) y calendario de pagos con el total al final; lleva el ID de la
      cuenta, no el nombre, y la fecha en que se generó.

- [x] Corregir un acuerdo mal digitado (distinto de renegociar); la gestión anterior ya no corre.
- [x] Sección Acuerdos sin scroll lateral, con etapas, corregir y dar de baja con su razón.
- [x] Pestañas Acuerdos y Pagos separadas en la ficha; formulario de acuerdo sin bajar.

Agenda y navegación
- [x] Marcar como hecho lo que se realizó en la agenda.
- [x] Recordatorios con la cobranza del caso, que lleven a su ficha.
- [x] Botón para volver al lugar anterior (ej. agenda → ficha → agenda).
- [x] Historial de gestiones con su propio scroll.
- [x] Equis para cerrar en todos los cuadros.
- [x] Links con un diseño sobrio (sin azul ni morado del navegador).

Sistema
- [x] Carga masiva: que siga al cambiar de pantalla y avise al terminar.
- [x] App instalada y navegador con cuentas distintas: lo hecho en una quedó a nombre
      de la otra.

Por deliberar
- [ ] Cómo no perder deudores entre el acuerdo y el enrolamiento de la tarjeta.
- [ ] IA especializada en UX/UI para revisar las pantallas.

Ideas para el enrolamiento de la tarjeta (elegir cuáles probar)
- Enrolar en la misma llamada: pedir el link a la clínica antes y quedarse en línea hasta
  que el deudor termine.
- Pie pequeño al cerrar el acuerdo: quien ya pagó algo, sigue.
- Link el mismo día y con plazo corto (24 a 48 horas), avisado por quien negoció.
- Recordatorios automáticos desde la etapa "tarjeta enrolada" pendiente: 1 hora, 1 día y
  3 días, y al cuarto, llamada en la agenda.
- Alternativa si no quiere tarjeta: transferencia mensual con recordatorio o cupón de pago.
- Medir: cuántos acuerdos se caen en esa etapa y cuánto demora la clínica en enviar el link.
