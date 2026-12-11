"""
Carga masiva desde Excel (el motor está en app/carga_masiva.py).

  GET  /api/importar/plantilla            → plantilla de cobranzas (+ una columna
                                            por campo adicional de la organización)
  POST /api/importar/analizar             → vista previa: hojas, filas y qué se
                                            reconoció de cada columna
  POST /api/importar/cobranzas            → carga en segundo plano; responde el
                                            id del trabajo
  GET  /api/importar/plantilla-gestiones  → plantilla de gestiones
  POST /api/importar/gestiones            → carga de gestiones en segundo plano
  GET  /api/importar/plantilla-acuerdos   → plantilla de acuerdos de pago
  POST /api/importar/acuerdos             → carga de acuerdos (con sus pagos) en segundo plano
  GET  /api/importar/plantilla-pagos      → plantilla de pagos
  POST /api/importar/pagos                → carga de pagos sueltos (app/carga_pagos.py) en segundo plano
  GET  /api/importar/trabajos             → mis cargas de las últimas 24 h (retomar y avisar al terminar)
  GET  /api/importar/trabajos/{id}        → avance y resultado de una carga
  GET  /api/importar/trabajos/{id}/errores → Excel con las filas que no entraron (para corregir)
  GET  /api/importar/trabajos/{id}/nuevas  → Excel con las cuentas nuevas y por qué podrían no serlo
  POST /api/importar/trabajos/{id}/cancelar → detiene la carga (no guarda nada de ese archivo)
  GET  /api/importar/historial            → (admin) todas las cargas, con filtros y por páginas
  POST /api/importar/trabajos/{id}/deshacer → (admin) deshace una carga completa (app/historial_cargas.py)

Actualizar cobranzas que ya existen (modo "actualizar") es solo para el
administrador: cada cambio queda como gestión en el caso.
"""

import json
from io import BytesIO
from datetime import date, datetime, timedelta, timezone
from typing import List, Optional
from uuid import UUID

from fastapi import (APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query, Request,
                     UploadFile, status)
from fastapi.responses import StreamingResponse
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import carga_acuerdos, carga_masiva, carga_pagos, historial_cargas, trabajos
from app.config import settings
from app.database import get_db
from app.formato_excel import pesos
from app.models.campo_personalizado import CampoPersonalizado
from app.models.cliente import Cliente
from app.models.gestion import Gestion
from app.models.trabajo import Trabajo
from app.models.usuario import Usuario
from app.permisos import requiere_permiso
from app.security import require_admin, usuario_autorizado

router = APIRouter(
    prefix="/api/importar",
    tags=["Carga masiva"],
    dependencies=[Depends(usuario_autorizado)],
)

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

# (título, obligatorio, ejemplo, ancho)
PLANTILLA_COBRANZAS = [
    ("RUT deudor", True, "12.345.678-5", 14),
    ("Nombre deudor", True, "Juan Pérez Soto", 26),
    ("Teléfono 1", False, "+56 9 1234 5678", 17),
    ("Teléfono 2", False, "", 17),
    ("Email", False, "juan@correo.cl", 24),
    ("Dirección", False, "Av. Siempre Viva 123, depto 4", 28),
    ("Comuna", False, "Providencia", 14),
    ("Ciudad", False, "Santiago", 12),
    ("Cliente", True, "Mandante Ejemplo", 18),
    ("Filial", False, "Casa Matriz", 14),
    ("ID cliente", False, "155001", 12),
    ("Monto deuda", True, 450000, 12),
    ("Tipo documento", False, "pagare", 14),
    ("N° documento", False, "PG-4521", 14),
    ("Vencimiento documento", False, "31-03-2026", 20),
    ("Fecha origen", False, "12-01-2026", 14),
    ("Ejecutivo", False, "", 18),
    ("Estado", False, "", 16),
    ("Observaciones", False, "Ingresado por carga masiva", 30),
]
PLANTILLA_GESTIONES = [
    ("N° cobranza", False, "", 12),
    ("ID cliente", False, "155001", 12),
    ("Filial", False, "", 12),
    ("RUT deudor", False, "", 14),
    ("Fecha", False, "01-07-2026", 12),
    ("Tipo", False, "Llamada", 16),
    ("Gestión", True, "Llamada al deudor, se compromete a pagar el día 5.", 50),
    ("Persona", False, "ana@estudio.cl", 22),
    ("Próximo contacto", False, "05-07-2026", 16),
]

PLANTILLA_ACUERDOS = [
    ("N° cobranza", False, "", 12),
    ("Filial", False, "", 12),
    ("ID cliente", False, "155001", 12),
    ("RUT deudor", False, "", 14),
    ("Fecha acuerdo", False, "20-06-2026", 14),
    ("Pie", False, 100000, 12),
    ("Fecha pie", False, "20-06-2026", 12),
    ("Pie pagado", False, "Sí", 11),
    ("Monto cuota", True, 50000, 12),
    ("N° cuotas", True, 6, 10),
    ("Primera cuota", True, "05-07-2026", 13),
    ("Cuotas pagadas", False, 2, 13),
    ("Forma de pago", False, "Transferencia", 15),
    ("Capital", False, "", 11),
    ("Interés", False, "", 11),
    ("Honorarios", False, "", 11),
    ("Comisión", False, "", 11),
    ("Estado", False, "Vigente", 12),
    ("Etapas", False, "Aceptado, tarjeta", 20),
    ("Observaciones", False, "", 40),
]
PLANTILLA_PAGOS = [
    ("N° cobranza", False, "", 12),
    ("Filial", False, "", 12),
    ("ID cliente", False, "155001", 12),
    ("RUT deudor", False, "", 14),
    ("Fecha pago", True, "19-06-2026", 12),
    ("Monto total", True, 217664, 13),
    ("Capital", False, 199279, 12),
    ("Interés", False, 450, 10),
    ("Honorarios", False, 17935, 12),
    ("Comisión", False, 0, 10),
    ("Forma de pago", False, "Transferencia", 15),
    ("Estado pago", False, "Pagado", 12),
    ("Quedan GGCC", False, "", 11),
    ("N° cuota", False, "", 9),
    ("Comprobante", False, "", 14),
    ("Observaciones", False, "", 40),
]


def _plantilla(columnas: list, extras: list, hoja: str, archivo: str):
    wb = Workbook()
    ws = wb.active
    ws.title = hoja
    relleno = PatternFill(start_color="3F3F46", end_color="3F3F46", fill_type="solid")
    for col, (titulo, obligatorio, ejemplo, ancho) in enumerate([*columnas, *extras], start=1):
        celda = ws.cell(row=1, column=col, value=titulo + ("*" if obligatorio else ""))
        celda.font = Font(bold=True, color="FFFFFF")
        celda.fill = relleno
        ws.column_dimensions[celda.column_letter].width = ancho
        ws.cell(row=2, column=col, value=ejemplo)
    ws.freeze_panes = "A2"
    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type=XLSX_MIME,
                             headers={"Content-Disposition": f'attachment; filename="{archivo}"'})


async def _contenido(archivo: UploadFile) -> bytes:
    if not (archivo.filename or "").lower().endswith((".xlsx", ".xlsm")):
        raise HTTPException(status_code=400, detail="El archivo debe ser un Excel .xlsx.")
    maximo = settings.max_archivo_mb * 1024 * 1024
    contenido = await archivo.read(maximo + 1)
    if len(contenido) > maximo:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                            detail=f"El archivo supera {settings.max_archivo_mb} MB. Divídelo en partes.")
    return contenido


def _lista(valor: Optional[str]) -> Optional[list[str]]:
    if not valor:
        return None
    try:
        datos = json.loads(valor)
    except json.JSONDecodeError:
        raise HTTPException(status_code=422, detail="Lista inválida")
    if not isinstance(datos, list) or not all(isinstance(x, str) for x in datos):
        raise HTTPException(status_code=422, detail="Lista inválida")
    return datos


# ------------------------------------------------------------ cobranzas

@router.get("/plantilla")
def descargar_plantilla(db: Session = Depends(get_db)):
    """Plantilla Excel: columnas base + una por cada campo adicional."""
    nombres = {c.id: (c.nombre_fantasia or c.razon_social) for c in db.query(Cliente).all()}
    extras = []
    for campo in (db.query(CampoPersonalizado)
                  .filter(CampoPersonalizado.entidad == "cobranza", CampoPersonalizado.activo.is_(True))
                  .order_by(CampoPersonalizado.orden, CampoPersonalizado.etiqueta)):
        titulo = campo.etiqueta
        if campo.cliente_id is not None:
            titulo += f" (solo {nombres.get(campo.cliente_id, 'un cliente')})"
        extras.append((titulo, campo.obligatorio, "", max(14, len(campo.etiqueta) + 2)))
    return _plantilla(PLANTILLA_COBRANZAS, extras, "Cobranzas", "plantilla_carga_cobranzas.xlsx")


@router.post("/analizar", dependencies=[Depends(requiere_permiso("carga_masiva"))])
async def analizar_archivo(archivo: UploadFile = File(...), db: Session = Depends(get_db)):
    """Qué hojas trae el archivo y qué se reconoce de cada columna (no guarda nada)."""
    contenido = await _contenido(archivo)
    try:
        hojas = carga_masiva.analizar(db, contenido)
    except Exception:
        raise HTTPException(status_code=400, detail="No se pudo leer el archivo. ¿Es un Excel .xlsx válido?")
    return {"hojas": hojas}


class TrabajoCreado(BaseModel):
    trabajo_id: UUID


@router.post("/cobranzas", response_model=TrabajoCreado, status_code=202,
             dependencies=[Depends(requiere_permiso("carga_masiva"))])
async def importar_cobranzas(
    request: Request,
    tareas: BackgroundTasks,
    archivo: UploadFile = File(...),
    cliente_id: Optional[UUID] = Form(None),
    hojas: Optional[str] = Form(None, description='Lista JSON de hojas, ej. ["Santiago"]; vacío = todas las que sirven'),
    actualizar: bool = Form(False),
    crear_filiales: bool = Form(True),
    columnas_extra: Optional[str] = Form(None, description="Lista JSON de títulos a guardar como campos adicionales"),
    ejecutivos: Optional[str] = Form(None, description="Lista JSON de ids de usuario: la cartera nueva se reparte entre ellos"),
    simular: bool = Form(False, description="Revisar sin guardar: cuentas nuevas por filial y errores"),
    fecha_asignacion: Optional[date] = Form(None, description="Fecha de traspaso del cliente (ingreso de las nuevas)"),
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(usuario_autorizado),
):
    ejecutivo_ids = []
    for x in _lista(ejecutivos) or []:
        try:
            u = db.get(Usuario, UUID(str(x)))
        except ValueError:
            u = None
        if u is None or not u.activo or u.rol_nombre in ("mandante", "viewer"):
            raise HTTPException(status_code=422, detail="Uno de los ejecutivos elegidos no existe o no está activo.")
        ejecutivo_ids.append(u.id)
    if actualizar and usuario.rol_nombre != "admin":
        raise HTTPException(status_code=403, detail="Actualizar cobranzas existentes es solo para el administrador.")
    if cliente_id is not None and db.get(Cliente, cliente_id) is None:
        raise HTTPException(status_code=404, detail="El cliente indicado no existe.")
    contenido = await _contenido(archivo)
    opciones = carga_masiva.OpcionesCarga(
        cliente_id=cliente_id, hojas=_lista(hojas), actualizar=actualizar, crear_filiales=crear_filiales,
        columnas_extra=_lista(columnas_extra) or [], archivo=archivo.filename or "",
        ejecutivo_ids=ejecutivo_ids, simular=simular, fecha_asignacion=fecha_asignacion,
    )
    try:
        carga_masiva.preparar_hojas(db, contenido, opciones)  # los problemas del archivo, al tiro
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    trabajo = trabajos.lanzar(
        tareas, db, usuario, request, "carga_cobranzas", opciones.archivo,
        lambda sesion, u, avance: carga_masiva.cargar_cobranzas(sesion, u, contenido, opciones, avance),
    )
    return TrabajoCreado(trabajo_id=trabajo.id)


@router.get("/ejecutivos", dependencies=[Depends(requiere_permiso("carga_masiva"))])
def ejecutivos_para_asignar(db: Session = Depends(get_db)):
    """A quién se puede asignar la cartera que se carga (quien carga elige, sin otro permiso)."""
    return [{"id": str(u.id), "nombre": u.nombre}
            for u in db.query(Usuario).filter(Usuario.activo.is_(True)).order_by(Usuario.nombre)
            if u.rol_nombre not in ("mandante", "viewer")]


# ------------------------------------------------------------ gestiones

@router.get("/plantilla-gestiones")
def descargar_plantilla_gestiones():
    return _plantilla(PLANTILLA_GESTIONES, [], "Gestiones", "plantilla_carga_gestiones.xlsx")


@router.get("/plantilla-acuerdos")
def descargar_plantilla_acuerdos():
    return _plantilla(PLANTILLA_ACUERDOS, [], "Acuerdos", "plantilla_carga_acuerdos.xlsx")


@router.get("/plantilla-pagos")
def descargar_plantilla_pagos():
    return _plantilla(PLANTILLA_PAGOS, [], "Pagos", "plantilla_carga_pagos.xlsx")


@router.post("/pagos", response_model=TrabajoCreado, status_code=202,
             dependencies=[Depends(requiere_permiso("carga_masiva"))])
async def importar_pagos(
    request: Request,
    tareas: BackgroundTasks,
    archivo: UploadFile = File(...),
    cliente_id: Optional[UUID] = Form(None, description="Cliente de los ID de la planilla (si no trae columna Cliente)"),
    simular: bool = Form(False, description="Solo revisar la planilla, sin guardar nada"),
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(usuario_autorizado),
):
    """Un pago por fila: misma lógica que "Registrar pago" en la ficha (ver app/carga_pagos.py)."""
    if cliente_id is not None and db.get(Cliente, cliente_id) is None:
        raise HTTPException(status_code=404, detail="El cliente indicado no existe.")
    contenido = await _contenido(archivo)
    nombre = archivo.filename or ""
    trabajo = trabajos.lanzar(
        tareas, db, usuario, request, "carga_pagos", nombre,
        lambda sesion, u, avance: carga_pagos.cargar_pagos(sesion, u, contenido, cliente_id, nombre, avance,
                                                           simular=simular),
    )
    return TrabajoCreado(trabajo_id=trabajo.id)


@router.post("/acuerdos", response_model=TrabajoCreado, status_code=202,
             dependencies=[Depends(requiere_permiso("carga_masiva"))])
async def importar_acuerdos(
    request: Request,
    tareas: BackgroundTasks,
    archivo: UploadFile = File(...),
    cliente_id: Optional[UUID] = Form(None, description="Cliente de los ID de la planilla (si no trae columna Cliente)"),
    simular: bool = Form(False, description="Solo revisar la planilla, sin guardar nada"),
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(usuario_autorizado),
):
    """Un acuerdo por fila, con el pie y las cuotas ya pagadas: misma lógica que la ficha de la cobranza."""
    if cliente_id is not None and db.get(Cliente, cliente_id) is None:
        raise HTTPException(status_code=404, detail="El cliente indicado no existe.")
    contenido = await _contenido(archivo)
    nombre = archivo.filename or ""
    trabajo = trabajos.lanzar(
        tareas, db, usuario, request, "carga_acuerdos", nombre,
        lambda sesion, u, avance: carga_acuerdos.cargar_acuerdos(sesion, u, contenido, cliente_id, nombre, avance,
                                                                 simular=simular),
    )
    return TrabajoCreado(trabajo_id=trabajo.id)


@router.post("/gestiones", response_model=TrabajoCreado, status_code=202,
             dependencies=[Depends(requiere_permiso("gestiones_masivas"))])
async def importar_gestiones(
    request: Request,
    tareas: BackgroundTasks,
    archivo: UploadFile = File(...),
    cliente_id: Optional[UUID] = Form(None, description="Cliente de los ID de la planilla (si no trae columna Cliente)"),
    simular: bool = Form(False, description="Solo revisar la planilla, sin guardar nada"),
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(usuario_autorizado),
):
    if cliente_id is not None and db.get(Cliente, cliente_id) is None:
        raise HTTPException(status_code=404, detail="El cliente indicado no existe.")
    contenido = await _contenido(archivo)
    nombre = archivo.filename or ""
    trabajo = trabajos.lanzar(
        tareas, db, usuario, request, "carga_gestiones", nombre,
        lambda sesion, u, avance: carga_masiva.cargar_gestiones(sesion, u, contenido, cliente_id, nombre, avance,
                                                                simular=simular),
    )
    return TrabajoCreado(trabajo_id=trabajo.id)


@router.delete("/trabajos/{trabajo_id}/gestiones",
               dependencies=[Depends(requiere_permiso("gestiones_eliminar"))])
def deshacer_carga_gestiones(trabajo_id: UUID, db: Session = Depends(get_db),
                             usuario: Usuario = Depends(usuario_autorizado)):
    """Borra las gestiones que dejó una carga masiva (las que alguien editó se conservan)."""
    trabajo = db.get(Trabajo, trabajo_id)
    if trabajo is None or trabajo.tipo != "carga_gestiones":
        raise HTTPException(status_code=404, detail="Carga de gestiones no encontrada")
    if trabajo.estado in trabajos.EN_CURSO:
        raise HTTPException(status_code=409, detail="La carga sigue en curso: espera a que termine.")
    q = db.query(Gestion).filter(Gestion.carga_id == trabajo.id, Gestion.es_masivo.is_(True))
    editadas = q.filter(Gestion.ediciones > 0).count()
    borradas = q.filter(Gestion.ediciones == 0).delete(synchronize_session=False)
    trabajo.resultado = {**(trabajo.resultado or {}), "deshecha": borradas, "conservadas_editadas": editadas}
    db.commit()
    return {"borradas": borradas, "conservadas_editadas": editadas}


# ------------------------------------------------------------ avance

class EstadoTrabajo(BaseModel):
    id: UUID
    tipo: str
    estado: str
    archivo: Optional[str] = None
    total: int
    procesadas: int
    resultado: Optional[dict] = None


class TrabajoReciente(BaseModel):
    id: UUID
    tipo: str
    estado: str
    archivo: Optional[str] = None
    total: int
    procesadas: int
    creado_at: Optional[datetime] = None
    terminado_at: Optional[datetime] = None
    resumen: dict = {}


# Lo que se muestra en el aviso de "terminó" (sin la lista de errores ni las filas para corregir).
CLAVES_RESUMEN = ("cobranzas_creadas", "cobranzas_actualizadas", "ya_existian", "gestiones_creadas", "acuerdos_creados",
                  "pagos_creados", "capital_cargado", "total_errores", "error", "simulacion", "deshecha", "filas_procesadas", "cancelada")


@router.get("/trabajos", response_model=List[TrabajoReciente])
def mis_trabajos(db: Session = Depends(get_db), usuario: Usuario = Depends(usuario_autorizado)):
    """
    Las cargas de la persona en las últimas 24 horas (la más nueva primero):
    para retomar el avance al volver a la pantalla y avisar cuando terminan,
    aunque esté en otra pantalla.
    """
    desde = datetime.now(timezone.utc) - timedelta(hours=24)
    lista = (db.query(Trabajo).filter(Trabajo.creado_por == usuario.id, Trabajo.created_at >= desde)
             .order_by(Trabajo.created_at.desc()).limit(10).all())
    respuesta = []
    for t in lista:
        trabajos.revisar_cortado(db, t)
        r = t.resultado or {}
        respuesta.append(TrabajoReciente(
            id=t.id, tipo=t.tipo, estado=t.estado, archivo=t.archivo, total=t.total, procesadas=t.procesadas,
            creado_at=t.created_at, terminado_at=t.terminado_at,
            resumen={k: r[k] for k in CLAVES_RESUMEN if k in r}))
    return respuesta


@router.get("/trabajos/{trabajo_id}", response_model=EstadoTrabajo)
def ver_trabajo(trabajo_id: UUID, db: Session = Depends(get_db)):
    trabajo = db.get(Trabajo, trabajo_id)
    if trabajo is None:
        raise HTTPException(status_code=404, detail="Carga no encontrada")
    trabajos.revisar_cortado(db, trabajo)
    # Las filas para corregir no viajan en cada consulta del avance: se descargan aparte.
    resultado = dict(trabajo.resultado) if trabajo.resultado else None
    if resultado is not None:
        resultado["excel_errores"] = bool(resultado.pop("correccion", None))
        resultado["excel_nuevas"] = bool(resultado.pop("nuevas_detalle", None))
    return EstadoTrabajo(id=trabajo.id, tipo=trabajo.tipo, estado=trabajo.estado, archivo=trabajo.archivo,
                         total=trabajo.total, procesadas=trabajo.procesadas, resultado=resultado)


@router.get("/trabajos/{trabajo_id}/errores")
def excel_para_corregir(trabajo_id: UUID, db: Session = Depends(get_db)):
    """Las filas que no entraron, con las casillas a completar en amarillo, para corregir y volver a subir."""
    trabajo = db.get(Trabajo, trabajo_id)
    correccion = (trabajo.resultado or {}).get("correccion") if trabajo is not None else None
    if not correccion:
        raise HTTPException(status_code=404, detail="Esa carga no tiene filas con error.")
    base = (trabajo.archivo or "carga").rsplit(".", 1)[0][:60] or "carga"
    nombre = "".join(ch if ch.isalnum() or ch in "-_ " else "_" for ch in base).strip() or "carga"
    return StreamingResponse(
        BytesIO(carga_masiva.excel_para_corregir(correccion)),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="corregir_{nombre}.xlsx"'},
    )


@router.post("/trabajos/{trabajo_id}/cancelar", response_model=EstadoTrabajo)
def cancelar_trabajo(trabajo_id: UUID, db: Session = Depends(get_db),
                     usuario: Usuario = Depends(usuario_autorizado)):
    """Detiene una carga (o revisión) en curso: se deshace entera, no queda nada a medias."""
    trabajo = db.get(Trabajo, trabajo_id)
    if trabajo is None or not trabajo.tipo.startswith("carga_"):
        raise HTTPException(status_code=404, detail="Carga no encontrada")
    if trabajo.creado_por != usuario.id and usuario.rol_nombre != "admin":
        raise HTTPException(status_code=403, detail="Solo quien la lanzó (o un administrador) puede cancelarla.")
    if trabajo.estado not in trabajos.EN_CURSO:
        raise HTTPException(status_code=409, detail="Esa carga ya terminó: no hay nada que cancelar.")
    trabajos.cancelar(db, trabajo)
    return EstadoTrabajo(id=trabajo.id, tipo=trabajo.tipo, estado=trabajo.estado, archivo=trabajo.archivo,
                         total=trabajo.total, procesadas=trabajo.procesadas, resultado=None)


@router.get("/trabajos/{trabajo_id}/nuevas")
def excel_cuentas_nuevas(trabajo_id: UUID, db: Session = Depends(get_db)):
    """Las cuentas que la carga trata como nuevas, con una columna que avisa si podrían ya estar
    (el mismo ID en otra filial o cliente, o el deudor ya tiene otras cuentas del cliente)."""
    trabajo = db.get(Trabajo, trabajo_id)
    nuevas = (trabajo.resultado or {}).get("nuevas_detalle") if trabajo is not None else None
    if not nuevas:
        raise HTTPException(status_code=404, detail="Esa carga no tiene cuentas nuevas.")
    wb = Workbook()
    ws = wb.active
    ws.title = "Cuentas nuevas"
    titulos = [("Hoja", 14), ("Fila", 7), ("Cliente", 20), ("Filial", 16), ("ID cliente", 14), ("RUT deudor", 13),
               ("Nombre deudor", 32), ("Monto", 13), ("¿Podría ya estar?", 70)]
    relleno = PatternFill(start_color="3F3F46", end_color="3F3F46", fill_type="solid")
    amarillo = PatternFill("solid", fgColor="FFEB3B")
    for col, (titulo, ancho) in enumerate(titulos, start=1):
        celda = ws.cell(row=1, column=col, value=titulo)
        celda.font = Font(bold=True, color="FFFFFF")
        celda.fill = relleno
        ws.column_dimensions[celda.column_letter].width = ancho
    # Primero las que tienen señales de que podrían estar repetidas.
    for n in sorted(nuevas, key=lambda x: (not x.get("pista"), x.get("hoja", ""), x.get("fila", 0))):
        ws.append([n.get("hoja"), n.get("fila"), n.get("cliente"), n.get("filial"), n.get("id"), n.get("rut"),
                   n.get("nombre"), n.get("monto"), n.get("pista") or ""])
        ws.cell(row=ws.max_row, column=8).number_format = pesos(n.get("monto"))
        if n.get("pista"):
            ws.cell(row=ws.max_row, column=9).fill = amarillo
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    base = (trabajo.archivo or "carga").rsplit(".", 1)[0][:60] or "carga"
    nombre = "".join(ch if ch.isalnum() or ch in "-_ " else "_" for ch in base).strip() or "carga"
    return StreamingResponse(buffer, media_type=XLSX_MIME,
                             headers={"Content-Disposition": f'attachment; filename="nuevas_{nombre}.xlsx"'})


# ------------------------------------------------------------ historial (admin)

@router.get("/historial", dependencies=[Depends(require_admin)])
def listar_historial(
    tipo: Optional[str] = Query(None, pattern="^carga_(cobranzas|gestiones|acuerdos)$"),
    estado: Optional[str] = Query(None, pattern="^(vigente|deshecha|en_curso|error|cancelado)$"),
    usuario_id: Optional[UUID] = None,
    cliente_id: Optional[UUID] = None,
    desde: Optional[date] = None,
    hasta: Optional[date] = None,
    q: Optional[str] = Query(None, max_length=100),
    revisiones: bool = False,
    pagina: int = Query(1, ge=1),
    por_pagina: int = Query(20, ge=5, le=100),
    db: Session = Depends(get_db),
):
    """Todas las cargas masivas de la organización, la más nueva primero (fechas en hora de Chile)."""
    return historial_cargas.listar(db, tipo=tipo, estado=estado, usuario_id=usuario_id, cliente_id=cliente_id,
                                   desde=desde, hasta=hasta, texto=q, revisiones=revisiones,
                                   pagina=pagina, por_pagina=por_pagina)


class Deshacer(BaseModel):
    motivo: str = Field(..., min_length=3, max_length=500)


@router.post("/trabajos/{trabajo_id}/deshacer")
def deshacer_carga(trabajo_id: UUID, datos: Deshacer, db: Session = Depends(get_db),
                   usuario: Usuario = Depends(require_admin)):
    """Deshace una carga completa: cobranzas eliminadas, acuerdos anulados (con sus pagos), gestiones borradas."""
    trabajo = db.get(Trabajo, trabajo_id)
    if trabajo is None:
        raise HTTPException(status_code=404, detail="Carga no encontrada")
    return historial_cargas.deshacer(db, trabajo, usuario, datos.motivo)
