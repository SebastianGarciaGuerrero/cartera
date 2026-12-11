# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Cartera: plataforma SaaS multi-organización de gestión de cobranza extrajudicial y judicial para estudios jurídicos y empresas de cobranza. Cada estudio es una `organizacion` (tenant) con su plan (`base` / `profesional` / `premium`, ver `backend/app/planes.py`). Backend FastAPI + SQLAlchemy + Alembic, frontend React 19 + TS + Vite + TanStack Query, PostgreSQL 16 (local en Docker o Supabase). Hoja de ruta en `docs/ROADMAP.md`.

## Commands

```bash
docker compose up -d                 # Postgres local en el puerto 5433 (o iniciar.bat)
cd backend && .venv\Scripts\activate
alembic upgrade head                 # aplica migraciones (backend/migraciones)
alembic revision -m "descripcion"    # migración nueva (se escribe a mano, sin autogenerate)
python -m app.cli crear-organizacion --nombre ... --slug ... --admin-nombre ... --admin-email ... [--plan premium]
python -m app.cli -h                 # listar-organizaciones, cambiar-plan, cambiar-estado, enlace-acceso
uvicorn app.main:app --reload        # API en :8000, /docs solo fuera de producción
pytest                               # tests contra Postgres real (TEST_DATABASE_URL o pgserver portátil)
python -m app.cli simular --anios 5 --password ...   # SOLO base de prueba: org "simulacion" con 5 años de cartera
python -m app.cli medir-rendimiento --password ...   # tiempos de las pantallas principales con esa cartera
npm run dev --prefix frontend        # :5173, proxy /api → :8000
npm run build --prefix frontend      # tsc -b + vite build
npm run lint --prefix frontend       # oxlint
npm run dev:demo --prefix frontend   # demo sin backend (src/api/demo.ts simula la API en el navegador)
```

Configuración en `backend/.env` (plantilla: `backend/.env.example`). En `production`/`demo` la app no arranca sin `SECRET_KEY` fuerte.

## Architecture

FastAPI con capas por dominio: `backend/app/{models,schemas,routers}/<entidad>.py`, routers registrados en `app/main.py`. Convención de schemas: `<Entidad>Base` → `Create` → `Update` (todo opcional, `exclude_unset=True`) → `Response` (`from_attributes=True`).

### Multi-organización (lo más importante)

- Todo modelo de negocio hereda `TenantMixin` (`app/tenancy.py`). Catálogos mixtos (filas de sistema con `organizacion_id NULL` + propias) usan `TenantGlobalMixin` (ej. `TipoGestion`).
- **Capa ORM**: un evento `do_orm_execute` agrega `organizacion_id = <org de la sesión>` a toda consulta y `before_flush` asigna la organización a todo objeto nuevo. Los routers NO filtran por organización a mano; usar `db.get(Modelo, id)` y dejar que un id ajeno dé 404.
- **Capa base de datos (RLS)**: `get_current_user` (`app/security.py`) llama a `activar_organizacion(db, org)`, que hace `SET LOCAL ROLE cartera_app` + `set_config('app.organizacion_id', ...)` en cada transacción. `cartera_app` no tiene DELETE en ninguna tabla ni UPDATE en `audit_log`; en `gestiones` y `pagos` solo UPDATE de las columnas corregibles (migraciones 0017 y 0020).
- Sesión sin organización ni modo sistema = ve tablas vacías y no puede insertar (falla cerrado). `modo_sistema(db)` / `sesion_sistema()` solo para login, validación de token, tablas internas (`sesiones`, `tokens_un_uso`) y CLI/tareas.
- SQL crudo (vistas en `exportar.py`): filtrar igual por `organizacion_id = :org` (doble capa).
- FKs compuestas `(organizacion_id, x_id)` en la base: una fila no puede apuntar a otra organización.

### Migraciones (Alembic, escritas a mano)

- `backend/migraciones/versions/000N_*.py`. 0001 crea el esquema base (o adopta una base vieja), 0002 multi-organización, 0003 generalización (terceros, campos personalizados), 0004 seguridad, 0005 RLS.
- **Tabla de negocio nueva** → columna `organizacion_id UUID NOT NULL REFERENCES organizaciones(id)`, FKs compuestas a sus padres, y `proteger_tabla_tenant("tabla")` de `migraciones/utilidades.py`. El test `test_todas_las_tablas_con_organizacion_tienen_rls` falla si falta.
- Vistas con `WITH (security_invoker = true)` y columna `organizacion_id`; dar `GRANT SELECT` a `cartera_app`.
- `alembic.ini` debe quedar en ASCII (Alembic lo lee con la codificación de Windows).

### Seguridad

- Login (`routers/auth.py`): JSON `{email, password}` → access token JWT (15 min, `sid` de la sesión) + refresh opaco en cookie `cartera_refresh` (httpOnly, SameSite=Strict, path `/api/auth`), rotado en cada `/auth/refresh` con detección de reutilización. Los endpoints con cookie exigen la cabecera `X-Requested-With: cartera`.
- `get_current_user` valida que la sesión siga viva en la base en cada petición (logout/cambio de clave cortan al instante).
- Contraseñas Argon2id (`validar_password`: mín. 12, no comunes); bcrypt heredado se re-hashea al entrar. 2FA TOTP (`app/mfa.py`), semilla cifrada con Fernet.
- Dependencias de autorización: `usuario_autorizado` (usuarios internos; `viewer` solo lectura; `mandante` excluido), `require_admin`, `requiere_roles(...)`, `requiere_funcion("judicial")` (plan).
- Frontend: el access token vive solo en memoria (`api/client.ts`); al cargar se pide con `/auth/refresh`. Nunca guardar tokens en localStorage. La cookie es una por navegador (la app instalada y las pestañas la comparten): `refrescarSesion` compara la cuenta que llega con la que está en pantalla (`fijarUsuario`) y, si cambió, recarga sin reenviar nada, para que nada se guarde a nombre de otra persona.

### Agenda y calculadora (Fase 2)

- `app/agenda.py` arma la agenda desde los datos: última gestión con `fecha_proximo_contacto` (promesa si el tipo es `promesa_pago`), cuotas abiertas de acuerdos vigentes y `recordatorios`. Fechas de negocio en hora de Chile (`app/indicadores.hoy_chile()`); en el frontend usar `fechaLocal()`/`fechaLegible()` de `componentes/utiles.tsx`, nunca `toISOString()` para fechas.
- `app/calculos.py`: honorarios 3-6-9 / judicial, abono → capital, plan de cuotas. Decimal y redondeo tipo `Math.round` (verificado contra la calculadora `cobra369`). El servidor es la única fuente de verdad; `frontend/src/api/demoCalculos.ts` es solo para la demo.
- UF: `app/indicadores.py` (tabla anual del SII → mindicador.cl → boostr.cl, esta solo hoy) con caché
  en la tabla `indicadores`. Los pagos usan la UF del día del pago; si no llega, la de hoy con aviso
  (`FormPago` en `Finanzas.tsx`), nunca honorarios en $0 sin decirlo.

### Portal de mandantes

- Rol `mandante` + `usuarios.cliente_id`: no entra a la API interna (`ROLES_INTERNOS` en `security.py`), solo a `routers/portal.py`, que filtra todo por su cliente. Función de plan `portal_mandantes`.
- Frontend: `componentes/PortalLayout.tsx` (menú propio, rutas `/portal/*`) y `paginas/Portal.tsx`. `Layout` redirige al mandante a `/portal` y `PortalLayout` devuelve a `/` a los usuarios internos.

### Portal del deudor

- `routers/estado_deudor.py`: el equipo genera un enlace (`enlaces_deudor`, solo el hash del token) y el deudor lo abre en `/estado#t=TOKEN` (fragmento: no llega al servidor ni a los logs) escribiendo su RUT. `POST /api/publico/estado` busca el enlace en modo sistema y después lee todo con `activar_organizacion` (RLS). Nunca devolver gestiones, honorarios, usuarios ni estados internos (`archivada`, `castigo`).
- Frontend: `paginas/EstadoDeudor.tsx` (pública, fuera de los layouts, trato de "usted") y `componentes/EnlaceDeudor.tsx` (modal en la ficha de la cobranza).

### Ciclo de vida y módulo judicial (Fase 3)

- `cobranzas.etapa` (ingreso / extrajudicial / para_demanda / judicial) la mueven `app/ciclo.py` y dos triggers (migración 0010): la primera gestión pasa de ingreso a extrajudicial, y de judicial no se vuelve (la base lo rechaza). Cada cambio queda en `cambios_etapa`; quién y por qué llegan por `set_config('app.usuario_id' / 'app.motivo_etapa')` → usar `ciclo.fijar_contexto`. El término no es etapa: sale de `estado` + `motivo_cierre` / `fecha_cierre`.
- `app/judicial.py`: `crear_causa` (una causa = un rol; varias cobranzas del mismo deudor y cliente vía `causa_cobranzas`), `registrar_tramite` (plazo = el del tipo salvo uno a mano; la etapa procesal sigue al tipo), `terminar_causa`. El plazo pendiente de una causa es el del ÚLTIMO trámite con tipo por fecha (las observaciones no lo cumplen). `tramites` y `cambios_etapa` son inmutables (trigger), como `gestiones`.
- Catálogos mixtos `tipos_tramite` y `tribunales` (sistema + propios); los de sistema se siembran desde `migraciones/datos_judicial.py` y no se editan por API.
- Gastos: por_rendir → rendido (en una `rendiciones_gastos`) → reembolsado. Routers `judicial.py` y `gastos.py` exigen la función de plan `judicial`; el ciclo de vida (`/api/cobranzas/{id}/ciclo`) es para todos.
- Frontend: `componentes/CicloVida.tsx` (barra en la ficha), `paginas/Judicial.tsx` (bandeja), `paginas/Causa.tsx`, `paginas/Gastos.tsx`. En la demo solo existe la barra (lectura).

### Personalización por organización

- Campos personalizados (`campos_personalizados`, `app/campos.py`): valores en `datos_extra` JSONB de cobranzas/deudores, validados contra la definición. Pueden limitarse a un mandante (`cliente_id`).
- Etiquetas de la UI en `organizaciones.configuracion["etiquetas"]` (claves en `routers/configuracion.py: ETIQUETAS_DEFECTO`); el frontend usa `useAuth().etiqueta(clave, defecto)`.
- Tipos de gestión de sistema tienen `codigo` estable; el código usa `tipo_de_sistema(db, "abono")`, nunca el nombre.

### Operación con cartera real (migración 0015)

- **Carga masiva** (`app/carga_masiva.py`, endpoints en `routers/importar.py`): reconoce títulos con sinónimos (`COLUMNAS_COBRANZA`, `CAMPOS_PERSONA`; "Rut Paciente" → tercero con rol), detecta la fila de títulos y carga varias hojas; un teléfono con formato de fecha se lee como número (parche de `openpyxl.worksheet._reader.from_excel`). Corre en segundo plano (`app/trabajos.py`, tabla `trabajos`): el endpoint responde 202 con `trabajo_id` y se consulta `GET /api/importar/trabajos/{id}`. En los tests el `TestClient` ya la deja terminada. Modo `actualizar` solo admin; dentro de un archivo manda la primera fila de cada deudor.
- **Datos faltantes y Excel para corregir**: sin RUT de deudor, el deudor es el paciente (columnas con rol `paciente`); sin nombre, el que ya tiene ese RUT o el del paciente si es el mismo RUT (nunca a otra persona). Los errores de fila se lanzan como `ErrorFila(mensaje, *claves)` para marcar las casillas; `Resultado.para_corregir` guarda la fila tal cual en `resultado["correccion"]` (no viaja en el avance: `excel_errores: true`) y `GET /api/importar/trabajos/{id}/errores` devuelve el Excel con lo faltante en amarillo y la columna `Motivo del error`, que se ignora al volver a subirlo. Si una fila falla, `revertir()` deshace también los catálogos en memoria (filial nueva, terceros, existentes) y los contadores.
- **Cuentas que ya estaban** (`carga_masiva.Existentes`, migración 0024): misma cuenta = cliente + filial + ID comparado con `clave_id` (sin puntos, guiones ni ceros a la izquierda); fila sin filial → la única filial del cliente con ese ID; cuenta del sistema sin filial → calza con cualquier filial. Un ID repetido en el MISMO archivo y filial es error de fila. Sin cliente elegido ni columna Cliente, la Filial ubica el cliente (`_ubicar_filial`: filial existente en un solo cliente o cliente que se llama así); una filial de otro cliente no se crea en el elegido; "Vitacura" calza con "Clínica Vitacura" (`_filiales_de`). La revisión trae `nuevas_con_pista` y `GET /api/importar/trabajos/{id}/nuevas` (Excel con el porqué).
- **Fecha de ingreso de la carga**: "Fecha ingreso cobranza" de la planilla, si no "Fecha traspaso", si no la de pantalla (`fecha_asignacion`, solo se pide si faltan filas con fecha).
- **Historial de cargas** (admin, migración 0025, `app/historial_cargas.py`): `GET /api/importar/historial` (filtros, páginas) y `POST /api/importar/trabajos/{id}/deshacer` con motivo. Lo que crea una carga queda con `carga_id` (cobranzas, acuerdos_pago, pagos vía listener `before_flush` en `trabajos.py`; gestiones masivas a mano). Deshacer: cobranzas → `eliminada` con motivo `carga_deshecha` (su ID cliente se libera: índice único y `Existentes`/`_buscar_cobranza` las ignoran); acuerdos → pagos anulados + estado `anulado`; gestiones masivas sin ediciones → DELETE. Se conserva lo que ya tiene trabajo (pagos, acuerdo vigente, judicial). Frontend: pestaña "Historial de cargas" en `CargaMasiva` (`componentes/HistorialCargas.tsx`). Ojo: un `union(...)` de selects ORM devolvió vacío en los tests (el filtro por organización no se aplicó bien): usar consultas separadas.
- **Cada carga es UNA transacción** (cobranzas, gestiones, acuerdos): el avance va por otra sesión (`trabajos._ejecutar`) y `POST /api/importar/trabajos/{id}/cancelar` la deja `cancelando` → en el próximo lote `CargaCancelada` deshace todo (`cancelado`).
- **ID cliente único por (cliente, filial)**: índice parcial `NULLS NOT DISTINCT` (no `UniqueConstraint` en el modelo).
- **Estado `eliminada`** (eliminada de cartera, motivo `eliminada_cartera`): terminal, en `ciclo.ESTADOS_TERMINALES`; no cuenta como asignado en panel/portal. Masivo en `routers/cartera.py` (también asignar/repartir), permiso `cartera_gestionar`.
- **Pagos anulados**: `operaciones.anular_pago` revierte la cascada; la base solo permite poner `anulado_at/anulado_por/motivo_anulacion` una vez (trigger `pagos_solo_anulacion`). Todo total de pagos filtra `anulado_at IS NULL` (vistas `vista_recupero`/`vista_rendicion` incluidas). Permiso `pagos_anular`.
- **Agenda**: ítems con `seccion` (llamadas, whatsapp, correos, cuotas_vencidas, bajas…); tipo `baja` = acuerdo vigente sin pagos de cuota en `MESES_SIN_PAGO_BAJA` (3) meses → `POST /api/acuerdos/{id}/baja`. Recordatorios con `tipo`.
- **Pasar a producción** (`app/produccion.py`, `/api/organizacion/produccion`): única vez, borra la cartera de prueba de la organización con los triggers de inmutabilidad apagados SOLO en esa transacción y fija `numero_cobranza_siguiente`.

### Interfaz por rol: menú y ficha de la cobranza

- **Menú** (`componentes/MenuLateral.tsx`): por áreas (Extrajudicial, Judicial, Ingresos y cargas, Reportes, Administración) y según el rol; abogado/procurador ven primero lo judicial. Grupos plegables recordados por persona en `localStorage` (`cartera.menu.<usuarioId>`). `useVeJudicial()` decide si alguien trabaja lo judicial.
- **Ficha de la cobranza** (`paginas/CobranzaDetalle.tsx`): cabecera fija (deudor, cliente, ejecutivo, contacto, `CicloVida` compacto y `ResumenDeuda`) y pestañas Gestiones · Acuerdos · Pagos · Datos del caso · Documentos · Judicial. La pestaña va en la URL (`?ver=acuerdos|pagos|judicial|…`); avisos, agenda y seguimiento enlazan directo a la que corresponde. Abogado/procurador abren en Judicial.
- **Un solo camino para pagar**: "Registrar pago" (cabecera) y "Pagar" en una cuota abren el mismo formulario de `RegistrarGestion` (modo pago, con la cuota elegida); `Finanzas` ya no registra pagos por su cuenta. La lista de pagos con anulación es `ListaPagos` (`HistorialPagos.tsx`).
- **Descargas** (`api/client.ts: descargarArchivo(ruta, params, titulo)`): toda descarga (Excel/Word) muestra una pantalla de espera con el `titulo`, los segundos que lleva y "Cancelar" (Esc); si el servidor falla, muestra ahí su `detail`. No lanza errores: devuelve `true` si se descargó.
- **Tipos de gestión**: `GET /api/gestiones/tipos` trae `usos` y `ultimo_uso` (gestiones de quien consulta en 90 días, sin las masivas); el formulario muestra como recomendados los 5 usados más recientemente y "Más…".
- **Gestiones predefinidas por cuenta** (migración 0028, `gestiones_predefinidas`, `app/predefinidas.py`): el menú bajo "¿Qué pasó?" es de cada persona. `GET /api/gestiones/predefinidas` le copia las de `DEFECTO` la primera vez; POST/PUT/DELETE solo sobre las propias (las de otro dan 404) y DELETE las deja `activo = false`. Una predefinida no usa tipos de `TIPOS_DE_SISTEMA`. Frontend: `componentes/GestionesPredefinidas.tsx` (menú + "Agregar o editar"; el cuadro va en un portal y su `onSubmit` corta la propagación, si no registraría la gestión). La demo repite `DEFECTO` en `api/demoPredefinidas.ts`.

### Gestiones editables, acuerdos antiguos, pago total, búsqueda y traspaso (migración 0017)

- **Editar gestiones** (`PUT /api/gestiones/{id}`, `GET /api/gestiones/{id}/versiones`): solo fecha, tipo, texto y próximo contacto. El trigger `gestiones_solo_edicion` acepta el UPDATE solo si trae `editada_por` y `ediciones = OLD + 1`, y guarda la versión anterior en `gestiones_versiones` (inmutable); quién la registró, la cobranza y `es_masivo` no cambian nunca. Cada uno edita las suyas salvo las de tipos de sistema (`TIPOS_DE_SISTEMA` en `models/gestion.py`); las de otros y las de sistema, con el permiso `gestiones_editar` (admin y supervisión por defecto). El tipo de sistema (y la promesa) no se cambia ni se elige al editar. Frontend: `LineaTiempo` ("Editar", "editado" en gris → historial de versiones).
- **Acuerdo antiguo**: `fecha_acuerdo` pasada en `TerminosAcuerdo` / `AcuerdoCrear` (calculadora). Sus cuotas quedan impagas; la gestión va fechada ese día con la nota "registrado el …" (`operaciones.momento_del_acuerdo` / `nota_acuerdo_antiguo`). Después la ficha lleva a "Acuerdos", donde "Ya pagada" (cuotas vencidas) abre `FormPago` con la fecha de vencimiento: es un pago normal (descuenta saldo, entra al recupero).
- **Pagó el total**: `FormPago` arma capital = saldo + honorarios de ese capital y abre la confirmación. En el backend, un pago SIN cuota que deja el saldo en 0 deja `cumplido` el acuerdo vigente; si se anula, `anular_pago` lo reabre (un acuerdo cumplido con cuotas impagas solo sale de ahí).
- **Búsqueda por cualquier dato** (`app/busqueda.py`): desde 3 caracteres, contactos (teléfono por dígitos), dirección, trabajo, contacto alternativo, terceros (paciente, aval) y campos personalizados; `coincide` en la respuesta dice dónde. Lo directo (N°, ID, RUT, nombre) va primero.
- **Pasar el trabajo de una cuenta a otra** (`app/transferencia.py`, `POST /api/usuarios/{id}/transferir`, solo admin): gestiones no masivas, acuerdos, pagos y recordatorios, todo o lo registrado (`created_at`, hora de Chile) entre `desde` y `hasta`; en pantalla, Usuarios → Editar → "Pasar su trabajo a otra cuenta"; como dueño de las tablas con triggers apagados SOLO en esa transacción (igual que pasar a producción), deja constancia en `audit_log`.

### Pagos corregibles, agenda con check, renegociar y etapas (migraciones 0020 y 0021)

- **Corregir un pago** (`PUT /api/pagos/{id}`, `operaciones.corregir_pago`): monto, desglose, fecha, forma, comprobante y comentario, con motivo; quien lo registró o quien tiene `pagos_anular`. Recalcula saldo, cuota, acuerdo y estado. La base exige `editado_por` y `ediciones + 1` y guarda la versión anterior. Frontend: `DetallePago.tsx` es el único lugar (ver, corregir, anular, rendición) y lo usan Pagos y abonos, la ficha y `LineaTiempo`.
- **Vínculos de la gestión**: `gestiones.pago_id` y `gestiones.acuerdo_id` se fijan al crearla (después el trigger no deja): primero `db.flush()` del pago o acuerdo. Con eso la gestión de un abono anulado o de un acuerdo renegociado se ve en gris con su motivo.
- **Corregir un acuerdo** (`POST /api/acuerdos/{id}/corregir`, `operaciones.corregir_acuerdo`, migración 0022): un dato mal digitado; es el MISMO acuerdo (mismo id, etapas y pagos). Cómo estaba queda en `acuerdos_versiones`, sube `version` y la gestión con `acuerdo_version` menor se ve como que ya no corre. Las cuotas que sobran se borran solo si no tienen pagos (única excepción de DELETE junto a las gestiones masivas). Una cuota que cambia de monto pierde su desglose calculado. `POST …/fue-error`: lo que se marcó renegociado por error se reactiva, o queda `corregido` si ya hay otro vigente.
- **Dar de baja**: la razón queda en `motivo_termino` y se ve en el historial de la cobranza y en la sección Acuerdos. `AccionesAcuerdo.tsx` tiene los cuadros de corregir y de baja que usan la ficha y la sección.
- **Renegociar** (cambian los términos con el deudor): el nuevo acuerdo se crea con `renegocia_id` + `motivo_renegociacion` (en `/gestiones/completa`, `/acuerdos` o la calculadora); en la misma transacción el anterior queda `renegociado` con `motivo_termino` y `reemplazado_por`. No cuenta como baja.
- **Etapas del acuerdo** (`acuerdos_pago.etapas`, `POST /api/acuerdos/{id}/etapa`, `ETAPAS_ACUERDO`): enviado, aceptado, tarjeta, notaría, legalizado (estas tres pueden "no aplicar") y en marcha.
- **Agenda con check** (`agenda_hechos`, `POST /api/agenda/hecho`): por `clave` del ítem; lo hecho sale de pendientes y avisos y queda tachado en el calendario. Los recordatorios usan su propio `estado`.
- **Carga masiva**: lo elegido y la revisión viven en `componentes/enMemoria.ts` (sobreviven al cambiar de pantalla, no al recargar).

### Resolución de la cobranza e "Informe general" (migración 0023)

- **Resolución** = en qué está la cobranza hoy, como la ve el cliente. Se calcula sola en `app/resolucion.py` (`resolucion_extrajudicial`, por prioridad: pagado, castigo, cerrada/eliminada, motivo de archivo, situación marcada, acuerdo al día/atrasado, abona sin acuerdo, para demandar, judicial, promesa vigente, se niega, sin gestión, en gestión) y `resolucion_judicial` (por el código del último trámite con tipo: `JUDICIAL`, si no por etapa procesal). Los nombres, colores y significados viven ahí (`EXTRAJUDICIAL`, `SITUACIONES`) y el frontend repite el catálogo de situaciones en `componentes/utiles.tsx: SITUACIONES`.
- **Etapas de resolución** (`ETAPAS_RESOLUCION` / `ETAPA_DE` en `app/resolucion.py`): las resoluciones agrupadas en 7 (sin contactar, contactado sin compromiso, con compromiso, en riesgo, en espera, judicial, terminada). Sin contactar / contactado solo miran las gestiones del equipo (`es_masivo` no cuenta): sin ninguna → "Sin gestiones aún"; solo intentos (no contesta) → "Intentando contactar"; con alguna de categoría `contacto` (salvo `no_contesta`) o promesa/negativa/acuerdo → "Contactado, sin compromiso" (`en_gestion`); toda resolución extrajudicial nueva va en una (un `assert` lo exige). `GET /api/cobranzas/resoluciones?ids=…` las da con su detalle; el frontend las muestra con `EtiquetaResolucion` (`componentes/Resolucion.tsx`: etapa en color, detalle al pasar el mouse) en la cabecera de la ficha y en la columna Resolución de Cartera. El informe trae primero la tabla por etapa y después el detalle.
- **Situación marcada a mano** (`cobranzas.situacion`, `situacion_nota`, `situacion_desde`): reclamo, solo gastos de cobranza, pago por confirmar, suspendida por el cliente, fallecido, quiebra, inubicable, sin contacto, antieconómico demandar, otra (las tres nuevas en la migración 0027). En `RegistrarGestion` es la pestaña "Situación", que también tiene "Eliminada de cartera…" (abre la confirmación con motivo; no es una situación). Las gestiones predefinidas son un `<select>` bajo "¿Qué pasó?", por grupos, propias de cada cuenta (ver "Gestiones predefinidas por cuenta"). Se marca SOLO como resultado de una gestión (`/gestiones/completa` con `resultado: "situacion"` y `situacion`, o `"ninguna"` para decir que se resolvió) → `resolucion.marcar_situacion`, que deja la gestión con un tipo de sistema `situacion_*` / `situacion_fin` (no se eligen a mano). Manda sobre lo calculado hasta que se resuelve; no se marca en cobranzas cerradas. No va en `CobranzaUpdate`.
- **Informe general** (`GET /api/exportar/estado-cartera?cliente_id&filial_id&cerradas`, `app/informe_cartera.py`): Excel con hoja Resumen (cifras, tabla por resolución, resolución judicial, por filial y glosario) y una hoja de detalle por filial (o por cliente si son todos) con las 3 últimas gestiones y trámites. `resolucion.estado_cartera` arma todo en pocas consultas (LATERAL); con la cartera simulada de 5 años, un cliente tarda ~0,5 s. Las eliminadas no salen. Cada celda con su recuadro. Frontend: primera tarjeta de `paginas/Informes.tsx`; marca en `RegistrarGestion` ("Reclamo / situación") y etiqueta roja en la cabecera de la ficha.
- **Pendiente GGCC** (migración 0026, nombre corto de la situación `solo_gastos`): capital pagado y gastos de cobranza por pagar. No es un estado de la base: es una cobranza abierta con esa situación. Nace de un pago que salda el capital con `quedan_ggcc: true` (`FormPago`, casilla) o marcándola en una cobranza `pagada` (la reabre). El pago de los GGCC (capital 0) la deja `pagada` y quita la marca. En Cartera se filtra con `estado=pendiente_ggcc` y `EtiquetaEstado` la muestra como estado.
- **Suspendida por el cliente y Reclamo**: al marcarlas dejan un recordatorio a `DIAS_REVISAR_SITUACION` (20) días (`REVISAR_SITUACION` en `app/resolucion.py`) para revisar el estado de cuenta o la respuesta del reclamo; la suspendida se nombra en pantalla con la etiqueta de "cliente" de la organización (`nombreSituacion`). Las gestiones predefinidas no dejan próximo contacto.
- **Editar monto** (`POST /api/cobranzas/{id}/monto`, solo admin; botón "Editar datos" en la ficha): cambia `monto_actual` con motivo y deja una gestión `cambio_datos`. No es un pago (no entra al recupero). El PUT tampoco deja cambiar montos a quien no es admin.
- Trámites `oficio_bancos` y `apercibimiento_banco` (embargo) agregados al catálogo judicial de sistema.
- **Montos en Excel con punto de miles** (`app/formato_excel.py`: `pesos(valor)`, `miles(valor)`, `PORCENTAJE`): el punto va escrito en el formato, así sale 19.000 aunque el computador esté en inglés; nunca `#,##0`. Porcentajes sin decimales ("27%", "<1%").

## Reglas de negocio (no negociables)

- **Nunca DELETE físico.** Soft delete con `activo`. La base lo impone (`cartera_app` solo puede borrar gestiones masivas sin ediciones y cuotas sin pagos al corregir un acuerdo).
- **audit_log y eventos_acceso son inmutables** (trigger en la base). **Los pagos no se borran**: se corrigen guardando la versión anterior (`pagos_versiones`) o se anulan con motivo; uno anulado no se toca. **Las gestiones no se borran y nada de ellas se pierde**: solo se editan fecha, tipo, texto y próximo contacto, y la base guarda cada versión anterior (`gestiones_versiones`). Acuerdos: solo cambia estado/firma; renegociar = acuerdo nuevo.
- **RUT**: se valida (módulo 11) y se guarda normalizado `12345678-5` (`app/rut.py`, tipo `Rut` en schemas de entrada). Único por organización.
- **Montos `NUMERIC(15,2)`**, nunca FLOAT. Solo el **capital** descuenta el saldo de la cobranza.
- **`cobranzas.numero`**: correlativo por organización asignado por trigger (`organizaciones.numero_cobranza_siguiente`); no cambia nunca.
- **CSS**: no juntar en una regla selectores con `:has()` y otros; al comprimir se vuelven `:is(...)` y suben de prioridad (en desarrollo no se nota). Revisar los cambios de diseño con `npm run build:demo` + `npx vite preview`.
- **Nada de marca ni de rubro en el código**: nombre del producto en `frontend/src/marca.ts`; datos del estudio en `empresa` (una fila por organización); lo propio de un rubro va en campos personalizados.
- **Auditoría automática** (`app/auditoria.py`, listener `after_flush`) con `organizacion_id`; no auditar a mano. No copia el alta de `gestiones` ni `pagos` (inmutables): medido, la copia pesaba más que el dato.
- El modo demo (`frontend/src/api/demo.ts`) replica la API: al cambiar un endpoint usado por el frontend, actualizarlo también.
