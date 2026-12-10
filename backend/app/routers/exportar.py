"""
Endpoints de exportación a Excel (openpyxl).

  GET /api/exportar/gestiones → gestiones de los últimos N días (default 15),
      filtrable por cliente o por filial.
  GET /api/exportar/recupero  → detalle de pagos de un mes (reemplaza el
      Excel de recupero mensual). Usa la vista SQL vista_recupero.
  GET /api/exportar/rendicion → cuadro resumen por cliente/filial de un mes
      (lo que se envía al cliente). Usa la vista SQL vista_rendicion.
  GET /api/exportar/estado-cartera → en qué está cada cobranza (resolución
      extrajudicial y judicial), con hoja de resumen y una hoja por filial.
      Ver app/resolucion.py y app/informe_cartera.py.

Los archivos se generan en memoria (BytesIO): no se escribe nada a disco.
"""

import unicodedata
from io import BytesIO
from uuid import UUID
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import text
from sqlalchemy.orm import Session
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

# Montos con punto de miles (19.000) en cualquier computador.
from app.formato_excel import miles

from app.database import get_db
from app.security import get_current_user, usuario_autorizado
from app.permisos import tiene_permiso
from app.models.gestion import Gestion, TipoGestion
from app.models.cobranza import Cobranza
from app.models.deudor import Deudor
from app.models.cliente import Cliente
from app.models.filial import Filial
from app.models.usuario import Usuario
from app.operaciones import ABIERTAS


# dependencies=[...] exige usuario interno del estudio en TODOS los endpoints.
router = APIRouter(
    prefix="/api/exportar",
    tags=["Exportar"],
    dependencies=[Depends(usuario_autorizado)],
)

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

ENCABEZADOS = [
    "Fecha gestión", "N° Cobranza", "ID cliente", "RUT deudor", "Deudor",
    "Cliente", "Filial", "Tipo de gestión", "Descripción",
    "Próximo contacto", "Registrada por",
]


def _hoja_con_encabezados(titulo: str, encabezados: list, anchos: list):
    """Crea un workbook con una hoja, encabezado con estilo y panel congelado."""
    wb = Workbook()
    ws = wb.active
    ws.title = titulo[:31]  # Excel limita el nombre de hoja a 31 caracteres
    fill = PatternFill(start_color="1F4E78", end_color="1F4E78", fill_type="solid")
    for col, texto in enumerate(encabezados, start=1):
        celda = ws.cell(row=1, column=col, value=texto)
        celda.font = Font(bold=True, color="FFFFFF")
        celda.fill = fill
        celda.alignment = Alignment(horizontal="center")
    ws.freeze_panes = "A2"
    for col, ancho in enumerate(anchos, start=1):
        ws.column_dimensions[get_column_letter(col)].width = ancho
    return wb, ws


def _responder_xlsx(wb: Workbook, nombre_archivo: str) -> StreamingResponse:
    """Serializa el workbook en memoria y lo devuelve como descarga."""
    # Los headers HTTP no aceptan bien acentos/ñ: normalizamos a ASCII
    # ("Valparaíso" → "Valparaiso") para que el nombre no se corrompa.
    nombre_archivo = (
        unicodedata.normalize("NFKD", nombre_archivo.replace(" ", "_"))
        .encode("ascii", "ignore")
        .decode("ascii")
    )
    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return StreamingResponse(
        buffer,
        media_type=XLSX_MIME,
        headers={"Content-Disposition": f'attachment; filename="{nombre_archivo}"'},
    )


def clientes_del_ejecutivo(db: Session, usuario: Usuario) -> list:
    """Clientes donde el usuario tiene cobranzas asignadas."""
    ids = {c for (c,) in db.query(Cobranza.cliente_id).filter(Cobranza.ejecutivo_id == usuario.id).distinct()}
    return db.query(Cliente).filter(Cliente.id.in_(ids)).order_by(Cliente.razon_social).all() if ids else []


def acceso_informe(
    request: Request,
    cliente_id: Optional[UUID] = Query(None),
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
) -> None:
    """Con "ver totales", cualquier informe. Con "informes de sus clientes",
    solo de un cliente donde tiene cobranzas asignadas."""
    if tiene_permiso(request, usuario, "ver_totales"):
        return
    if not tiene_permiso(request, usuario, "informes_clientes"):
        raise HTTPException(status_code=403, detail="Tu rol no permite descargar informes. Pídeselo a la administración.")
    if cliente_id is None:
        raise HTTPException(status_code=422, detail="Elige el cliente del informe.")
    if cliente_id not in {c.id for c in clientes_del_ejecutivo(db, usuario)}:
        raise HTTPException(status_code=403, detail="Solo puedes descargar informes de los clientes de tu cartera.")


@router.get("/mis-clientes")
def mis_clientes(request: Request, db: Session = Depends(get_db), usuario: Usuario = Depends(get_current_user)):
    """Los clientes de los que este usuario puede descargar informes."""
    clientes = (db.query(Cliente).order_by(Cliente.razon_social).all()
                if tiene_permiso(request, usuario, "ver_totales") else clientes_del_ejecutivo(db, usuario))
    return [{"id": str(c.id), "nombre": c.nombre_fantasia or c.razon_social} for c in clientes]


def _validar_cliente(db: Session, cliente_id: UUID) -> Cliente:
    """Devuelve el cliente o lanza 404."""
    cliente = db.get(Cliente, cliente_id)
    if not cliente:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Cliente con id {cliente_id} no encontrado",
        )
    return cliente


@router.get("/gestiones", dependencies=[Depends(acceso_informe)])
def exportar_gestiones(
    dias: int = Query(15, ge=1, le=365, description="Cuántos días hacia atrás incluir"),
    cliente_id: Optional[UUID] = Query(None, description="Filtrar por cliente"),
    filial_id: Optional[int] = Query(None, description="Filtrar por filial (sucursal)"),
    db: Session = Depends(get_db),
):
    """
    Descarga un Excel con las gestiones de los últimos `dias` días.
    Filtros combinables: por cliente completo o por filial puntual.
    """
    desde = datetime.now(timezone.utc) - timedelta(days=dias)

    # Join: gestión → cobranza → deudor/cliente; filial y tipo pueden ser NULL
    # (outerjoin) para no perder gestiones de cobranzas sin filial asignada.
    query = (
        db.query(Gestion, Cobranza, Deudor, Cliente, Filial, TipoGestion, Usuario)
        .join(Cobranza, Gestion.cobranza_id == Cobranza.id)
        .join(Deudor, Cobranza.deudor_id == Deudor.id)
        .join(Cliente, Cobranza.cliente_id == Cliente.id)
        .outerjoin(Filial, Cobranza.filial_id == Filial.id)
        .outerjoin(TipoGestion, Gestion.tipo_id == TipoGestion.id)
        .join(Usuario, Gestion.usuario_id == Usuario.id)
        .filter(Gestion.fecha_gestion >= desde)
    )

    nombre_filtro = "todas"
    if cliente_id is not None:
        cliente = _validar_cliente(db, cliente_id)
        query = query.filter(Cobranza.cliente_id == cliente_id)
        nombre_filtro = (cliente.nombre_fantasia or cliente.razon_social)
    if filial_id is not None:
        filial = db.get(Filial, filial_id)
        if not filial:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Filial con id {filial_id} no encontrada",
            )
        query = query.filter(Cobranza.filial_id == filial_id)
        nombre_filtro = f"{nombre_filtro}-{filial.nombre}" if cliente_id else filial.nombre

    filas = query.order_by(Gestion.fecha_gestion.desc()).all()

    # Cuentas abiertas sin ninguna gestión en el período: el cliente también las ve.
    con_gestion = {cob.id for (_, cob, *_resto) in filas}
    sin_gestion = (
        db.query(Cobranza, Deudor, Cliente, Filial)
        .join(Deudor, Cobranza.deudor_id == Deudor.id)
        .join(Cliente, Cobranza.cliente_id == Cliente.id)
        .outerjoin(Filial, Cobranza.filial_id == Filial.id)
        .filter(Cobranza.estado.in_(ABIERTAS))
    )
    if cliente_id is not None:
        sin_gestion = sin_gestion.filter(Cobranza.cliente_id == cliente_id)
    if filial_id is not None:
        sin_gestion = sin_gestion.filter(Cobranza.filial_id == filial_id)
    sin_gestion = [f for f in sin_gestion.order_by(Cobranza.numero).all() if f[0].id not in con_gestion]

    # --- Armar el Excel ---
    anchos = [17, 10, 12, 13, 30, 16, 14, 22, 60, 16, 20]
    wb, ws = _hoja_con_encabezados(
        f"Gestiones últimos {dias} días", ENCABEZADOS, anchos
    )

    for i, (g, cob, deu, cli, fil, tipo, usu) in enumerate(filas, start=2):
        ws.cell(row=i, column=1, value=g.fecha_gestion.replace(tzinfo=None)
                ).number_format = "DD-MM-YYYY HH:MM"
        ws.cell(row=i, column=2, value=cob.numero)
        ws.cell(row=i, column=3, value=cob.id_externo)
        ws.cell(row=i, column=4, value=deu.rut)
        ws.cell(row=i, column=5, value=deu.nombre)
        ws.cell(row=i, column=6, value=cli.nombre_fantasia or cli.razon_social)
        ws.cell(row=i, column=7, value=fil.nombre if fil else "")
        ws.cell(row=i, column=8, value=tipo.nombre if tipo else "")
        ws.cell(row=i, column=9, value=g.descripcion)
        if g.fecha_proximo_contacto:
            ws.cell(row=i, column=10, value=g.fecha_proximo_contacto
                    ).number_format = "DD-MM-YYYY"
        ws.cell(row=i, column=11, value=usu.nombre)

    gris = Font(color="808080", italic=True)
    for i, (cob, deu, cli, fil) in enumerate(sin_gestion, start=len(filas) + 2):
        ws.cell(row=i, column=2, value=cob.numero)
        ws.cell(row=i, column=3, value=cob.id_externo)
        ws.cell(row=i, column=4, value=deu.rut)
        ws.cell(row=i, column=5, value=deu.nombre)
        ws.cell(row=i, column=6, value=cli.nombre_fantasia or cli.razon_social)
        ws.cell(row=i, column=7, value=fil.nombre if fil else "")
        ws.cell(row=i, column=9, value=f"Sin gestiones en los últimos {dias} días").font = gris

    hoy = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return _responder_xlsx(wb, f"gestiones_{nombre_filtro}_{dias}dias_{hoy}.xlsx")


@router.get("/recupero", dependencies=[Depends(acceso_informe)])
def exportar_recupero(
    anio: Optional[int] = Query(None, ge=2000, le=2100, description="Año (default: actual)"),
    mes: Optional[int] = Query(None, ge=1, le=12, description="Mes 1-12 (default: actual)"),
    cliente_id: Optional[UUID] = Query(None, description="Filtrar por cliente"),
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Descarga el RECUPERO del mes: el detalle de cada pago recibido, con su
    desglose capital/honorarios/interés. Reemplaza el Excel de recupero.
    Usa la vista SQL vista_recupero (siempre al día con los pagos).
    """
    ahora = datetime.now(timezone.utc)
    anio = anio or ahora.year
    mes = mes or ahora.month

    # Filtro explícito por organización además de la RLS (doble capa).
    sql = """
        SELECT * FROM vista_recupero
        WHERE organizacion_id = :org AND mes = make_date(:anio, :mes, 1)
    """
    params = {"anio": anio, "mes": mes, "org": usuario.organizacion_id}

    nombre_filtro = "todos"
    if cliente_id is not None:
        cliente = _validar_cliente(db, cliente_id)
        sql += " AND cliente_id = :cliente_id"
        params["cliente_id"] = cliente.id
        nombre_filtro = cliente.nombre_fantasia or cliente.razon_social

    sql += " ORDER BY fecha_pago, numero_cobranza"
    filas = db.execute(text(sql), params).mappings().all()

    encabezados = [
        "Fecha pago", "N° Cobranza", "ID cliente", "Cliente", "Filial",
        "Deudor", "RUT deudor", "Total recibido", "Capital cliente",
        "Honorarios empresa", "Intereses cliente", "Gastos judiciales",
        "Estado", "Forma de pago", "N° comprobante", "Cuota", "Registrado por",
    ]
    anchos = [12, 10, 12, 16, 14, 30, 13, 14, 14, 15, 13, 15, 12, 14, 16, 8, 20]
    wb, ws = _hoja_con_encabezados(f"Recupero {mes:02d}-{anio}", encabezados, anchos)

    for i, r in enumerate(filas, start=2):
        ws.cell(row=i, column=1, value=r["fecha_pago"]).number_format = "DD-MM-YYYY"
        ws.cell(row=i, column=2, value=r["numero_cobranza"])
        ws.cell(row=i, column=3, value=r["id_externo"])
        ws.cell(row=i, column=4, value=r["cliente"])
        ws.cell(row=i, column=5, value=r["filial"])
        ws.cell(row=i, column=6, value=r["deudor"])
        ws.cell(row=i, column=7, value=r["rut_deudor"])
        for col, campo in [(8, "total_recibido"), (9, "capital"),
                           (10, "honorarios"), (11, "intereses"),
                           (12, "gastos_judiciales")]:
            ws.cell(row=i, column=col, value=r[campo]).number_format = miles(r[campo])
        ws.cell(row=i, column=13, value=r["estado_pago"])
        ws.cell(row=i, column=14, value=r["forma_pago"])
        ws.cell(row=i, column=15, value=r["numero_comprobante"])
        if r["numero_cuota"] is not None:
            ws.cell(row=i, column=16,
                    value="Pie" if r["numero_cuota"] == 0
                    else f'{r["numero_cuota"]}/{r["total_cuotas_acuerdo"]}')
        ws.cell(row=i, column=17, value=r["registrado_por"])

    # Fila de totales al final (suma en Excel, se recalcula sola).
    if filas:
        tot = len(filas) + 2
        ws.cell(row=tot, column=7, value="TOTALES").font = Font(bold=True)
        for col, campo in ((8, "total_recibido"), (9, "capital"), (10, "honorarios"), (11, "intereses"),
                           (12, "gastos_judiciales")):
            letra = get_column_letter(col)
            celda = ws.cell(row=tot, column=col, value=f"=SUM({letra}2:{letra}{tot-1})")
            celda.font = Font(bold=True)
            celda.number_format = miles(sum((r[campo] or 0) for r in filas))

    return _responder_xlsx(wb, f"recupero_{nombre_filtro}_{anio}-{mes:02d}.xlsx")


@router.get("/rendicion", dependencies=[Depends(acceso_informe)])
def exportar_rendicion(
    anio: Optional[int] = Query(None, ge=2000, le=2100, description="Año (default: actual)"),
    mes: Optional[int] = Query(None, ge=1, le=12, description="Mes 1-12 (default: actual)"),
    cliente_id: Optional[UUID] = Query(None, description="Filtrar por cliente"),
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Descarga el CUADRO DE RENDICIÓN del mes: resumen por cliente/filial de
    cuánto se rinde al cliente (capital + interés) y cuánto queda para la empresa de cobranza
    (honorarios). Es lo que se envía al cliente cada mes.
    Usa la vista SQL vista_rendicion.
    """
    ahora = datetime.now(timezone.utc)
    anio = anio or ahora.year
    mes = mes or ahora.month

    sql = """
        SELECT * FROM vista_rendicion
        WHERE organizacion_id = :org AND mes = make_date(:anio, :mes, 1)
    """
    params = {"anio": anio, "mes": mes, "org": usuario.organizacion_id}

    nombre_filtro = "todos"
    if cliente_id is not None:
        cliente = _validar_cliente(db, cliente_id)
        sql += " AND cliente_id = :cliente_id"
        params["cliente_id"] = cliente.id
        nombre_filtro = cliente.nombre_fantasia or cliente.razon_social

    sql += " ORDER BY cliente, filial"
    filas = db.execute(text(sql), params).mappings().all()

    encabezados = [
        "Cliente", "Filial", "Cantidad de pagos", "Capital cliente",
        "Intereses cliente", "Total a rendir al cliente",
        "Honorarios empresa", "Total recibido",
    ]
    anchos = [20, 16, 16, 15, 14, 20, 16, 14]
    wb, ws = _hoja_con_encabezados(f"Rendición {mes:02d}-{anio}", encabezados, anchos)

    for i, r in enumerate(filas, start=2):
        ws.cell(row=i, column=1, value=r["cliente"])
        ws.cell(row=i, column=2, value=r["filial"])
        ws.cell(row=i, column=3, value=r["cantidad_pagos"])
        for col, campo in [(4, "total_capital"), (5, "total_intereses"),
                           (6, "total_a_rendir_cliente"), (7, "total_honorarios"),
                           (8, "total_recibido")]:
            ws.cell(row=i, column=col, value=r[campo]).number_format = miles(r[campo])

    if filas:
        tot = len(filas) + 2
        ws.cell(row=tot, column=2, value="TOTALES").font = Font(bold=True)
        celda = ws.cell(row=tot, column=3, value=f"=SUM(C2:C{tot-1})")
        celda.font = Font(bold=True)
        for col, campo in ((4, "total_capital"), (5, "total_intereses"), (6, "total_a_rendir_cliente"),
                           (7, "total_honorarios"), (8, "total_recibido")):
            letra = get_column_letter(col)
            celda = ws.cell(row=tot, column=col, value=f"=SUM({letra}2:{letra}{tot-1})")
            celda.font = Font(bold=True)
            celda.number_format = miles(sum((r[campo] or 0) for r in filas))

    return _responder_xlsx(wb, f"rendicion_{nombre_filtro}_{anio}-{mes:02d}.xlsx")


@router.get("/estado-cartera", dependencies=[Depends(acceso_informe)])
def exportar_estado_cartera(
    request: Request,
    cliente_id: Optional[UUID] = Query(None, description="Filtrar por cliente"),
    filial_id: Optional[int] = Query(None, description="Filtrar por filial (del cliente)"),
    cerradas: bool = Query(True, description="Incluir las pagadas y cerradas"),
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    INFORME GENERAL (estado de la cartera): cada cobranza con su resolución (pagada, acuerdo al
    día, abona sin acuerdo, reclamo, encargada a receptor…), sus últimas
    gestiones y trámites; con una hoja de resumen. Para el equipo y para
    enviarle al cliente.
    """
    from app import informe_cartera, resolucion
    from app.indicadores import hoy_chile
    from app.models.empresa import Empresa
    from app.routers.configuracion import ETIQUETAS_DEFECTO

    cliente = _validar_cliente(db, cliente_id) if cliente_id is not None else None
    filial = None
    if filial_id is not None:
        filial = db.get(Filial, filial_id)
        if filial is None or (cliente is not None and filial.cliente_id != cliente.id):
            raise HTTPException(status_code=404, detail="Filial no encontrada")

    corte = hoy_chile()
    filas = resolucion.estado_cartera(db, usuario.organizacion_id, cliente_id=cliente_id,
                                      filial_id=filial_id, incluir_cerradas=cerradas, hoy=corte)
    org = request.state.organizacion
    etiquetas = {**ETIQUETAS_DEFECTO, **((org.configuracion or {}).get("etiquetas") or {})}
    empresa = db.query(Empresa).first()
    emisor = (empresa.nombre_fantasia or empresa.razon_social) if empresa else org.nombre
    nombre_cliente = (cliente.nombre_fantasia or cliente.razon_social) if cliente else None
    wb = informe_cartera.libro(filas, cliente=nombre_cliente, filial=filial.nombre if filial else None,
                               emisor=emisor, corte=corte, etiquetas=etiquetas)
    partes = ["Informe general", nombre_cliente or "todos", filial.nombre if filial else None,
              corte.strftime("%d-%m-%Y")]
    return _responder_xlsx(wb, " - ".join(p for p in partes if p) + ".xlsx")
