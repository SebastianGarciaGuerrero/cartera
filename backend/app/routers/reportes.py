"""
Reportes de productividad del equipo — SOLO ADMIN.

  GET /api/reportes/equipo?desde=&hasta= → por cada usuario: cuántas
      gestiones hizo (total y por tipo: llamadas, WhatsApp...), deudores
      gestionados y contactados, promesas, acuerdos, pagos ingresados y lo
      recuperado en su cartera, sus días y hora con más gestiones y las
      cuentas asignadas que quedaron sin gestión en el período.
"""

from datetime import date, datetime, time, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.security import require_admin
from app.models.usuario import Usuario
from app.models.gestion import TIPOS_DE_SISTEMA, Gestion, TipoGestion
from app.models.acuerdo import AcuerdoPago
from app.models.pago import Pago
from app.models.cobranza import Cobranza
from app.operaciones import ABIERTAS
from app.indicadores import ZONA_CHILE


router = APIRouter(
    prefix="/api/reportes",
    tags=["Reportes (admin)"],
    dependencies=[Depends(require_admin)],
)


class ReporteUsuario(BaseModel):
    usuario_id: str
    nombre: str
    activo: bool
    gestiones_total: int
    gestiones_por_tipo: dict
    acuerdos_creados: int
    pagos_ingresados: int
    monto_pagos: str
    deudores_gestionados: int = 0
    deudores_contactados: int = 0     # hubo contacto real (no "no contesta")
    tasa_contacto: Optional[int] = None  # % de gestiones con contacto
    promesas: int = 0
    recuperado_cartera: str = "0"     # pagos en las cobranzas que tiene asignadas
    cartera_asignada: int = 0         # cobranzas abiertas asignadas
    sin_gestion: int = 0              # de esas, sin ninguna gestión suya en el período
    dias_top: List[dict] = []         # [{fecha, gestiones}] los 3 días con más gestiones
    hora_pico: Optional[int] = None   # hora (Chile) con más gestiones


@router.get("/equipo", response_model=List[ReporteUsuario])
def reporte_equipo(
    desde: Optional[date] = Query(None, description="Desde (inclusive)"),
    hasta: Optional[date] = Query(None, description="Hasta (inclusive)"),
    db: Session = Depends(get_db),
):
    """Productividad por persona del equipo, con rango de fechas opcional."""
    # Límites del rango como datetimes con zona (las gestiones usan TIMESTAMPTZ).
    dt_desde = datetime.combine(desde, time.min, tzinfo=timezone.utc) if desde else None
    dt_hasta = datetime.combine(hasta, time.max, tzinfo=timezone.utc) if hasta else None

    # Gestiones por usuario y tipo.
    # Las cargadas en bloque (historial de otro sistema) no son trabajo de quien las subió.
    q = (
        db.query(Gestion.usuario_id, TipoGestion.nombre, func.count(Gestion.id))
        .outerjoin(TipoGestion, Gestion.tipo_id == TipoGestion.id)
        .filter(Gestion.es_masivo.is_(False))
        .filter(or_(TipoGestion.codigo.is_(None), TipoGestion.codigo.notin_(TIPOS_DE_SISTEMA)))
    )
    if dt_desde is not None:
        q = q.filter(Gestion.fecha_gestion >= dt_desde)
    if dt_hasta is not None:
        q = q.filter(Gestion.fecha_gestion <= dt_hasta)
    gestiones = q.group_by(Gestion.usuario_id, TipoGestion.nombre).all()

    # Acuerdos por usuario.
    q = db.query(AcuerdoPago.usuario_id, func.count(AcuerdoPago.id))
    if desde is not None:
        q = q.filter(AcuerdoPago.fecha_acuerdo >= desde)
    if hasta is not None:
        q = q.filter(AcuerdoPago.fecha_acuerdo <= hasta)
    acuerdos = dict(q.group_by(AcuerdoPago.usuario_id).all())

    # Pagos por usuario (cantidad y monto).
    q = db.query(Pago.usuario_id, func.count(Pago.id), func.coalesce(func.sum(Pago.monto), 0)).filter(Pago.anulado_at.is_(None))
    if desde is not None:
        q = q.filter(Pago.fecha_pago >= desde)
    if hasta is not None:
        q = q.filter(Pago.fecha_pago <= hasta)
    pagos = {u: (n, m) for u, n, m in q.group_by(Pago.usuario_id).all()}

    # Gestiones con su deudor, tipo, día y hora (en Chile) para el resto de las cifras.
    q = (
        db.query(Gestion.usuario_id, Cobranza.deudor_id, Gestion.cobranza_id, TipoGestion.codigo,
                 TipoGestion.categoria, Gestion.fecha_gestion)
        .join(Cobranza, Gestion.cobranza_id == Cobranza.id)
        .outerjoin(TipoGestion, Gestion.tipo_id == TipoGestion.id)
        .filter(Gestion.es_masivo.is_(False))
        .filter(or_(TipoGestion.codigo.is_(None), TipoGestion.codigo.notin_(TIPOS_DE_SISTEMA)))
    )
    if dt_desde is not None:
        q = q.filter(Gestion.fecha_gestion >= dt_desde)
    if dt_hasta is not None:
        q = q.filter(Gestion.fecha_gestion <= dt_hasta)
    detalle: dict = {}
    for uid, deudor, cobranza, codigo, categoria, cuando in q.all():
        local = cuando.astimezone(ZONA_CHILE)
        dia, hora = local.date(), local.hour
        d = detalle.setdefault(uid, {"gestionados": set(), "contactados": set(), "cobranzas": set(),
                                     "con_contacto": 0, "de_contacto": 0, "promesas": 0, "dias": {}, "horas": {}})
        d["gestionados"].add(deudor)
        d["cobranzas"].add(cobranza)
        if categoria == "contacto" or codigo == "no_contesta":
            d["de_contacto"] += 1
            if codigo != "no_contesta":
                d["con_contacto"] += 1
                d["contactados"].add(deudor)
        if codigo == "promesa_pago":
            d["promesas"] += 1
        d["dias"][dia] = d["dias"].get(dia, 0) + 1
        if hora is not None:
            d["horas"][hora] = d["horas"].get(hora, 0) + 1

    # Lo recuperado en la cartera de cada ejecutivo (pagos vigentes de sus cobranzas).
    q = (db.query(Cobranza.ejecutivo_id, func.coalesce(func.sum(Pago.monto), 0))
         .join(Cobranza, Pago.cobranza_id == Cobranza.id)
         .filter(Pago.anulado_at.is_(None), Cobranza.ejecutivo_id.isnot(None)))
    if desde is not None:
        q = q.filter(Pago.fecha_pago >= desde)
    if hasta is not None:
        q = q.filter(Pago.fecha_pago <= hasta)
    recuperado = dict(q.group_by(Cobranza.ejecutivo_id).all())

    # Cartera asignada abierta (para ver cuántas quedaron sin gestión).
    asignadas: dict = {}
    for ejecutivo, cob in (db.query(Cobranza.ejecutivo_id, Cobranza.id)
                           .filter(Cobranza.ejecutivo_id.isnot(None), Cobranza.estado.in_(ABIERTAS)).all()):
        asignadas.setdefault(ejecutivo, set()).add(cob)

    # Armar el reporte por usuario.
    por_usuario: dict = {}
    for usuario_id, tipo, cantidad in gestiones:
        d = por_usuario.setdefault(usuario_id, {})
        d[tipo or "Sin tipo"] = cantidad

    usuarios = db.query(Usuario).order_by(Usuario.nombre).all()
    reporte = []
    for u in usuarios:
        tipos = por_usuario.get(u.id, {})
        n_pagos, monto = pagos.get(u.id, (0, 0))
        reporte.append(ReporteUsuario(
            usuario_id=str(u.id),
            nombre=u.nombre,
            activo=u.activo,
            gestiones_total=sum(tipos.values()),
            gestiones_por_tipo=tipos,
            acuerdos_creados=acuerdos.get(u.id, 0),
            pagos_ingresados=n_pagos,
            monto_pagos=str(monto),
            **_extras(detalle.get(u.id), recuperado.get(u.id, 0), asignadas.get(u.id, set())),
        ))
    return reporte


def _extras(d: Optional[dict], recuperado, asignadas: set) -> dict:
    if d is None:
        return {"recuperado_cartera": str(recuperado), "cartera_asignada": len(asignadas), "sin_gestion": len(asignadas)}
    dias = sorted(d["dias"].items(), key=lambda x: (-x[1], x[0]))[:3]
    return {
        "deudores_gestionados": len(d["gestionados"]),
        "deudores_contactados": len(d["contactados"]),
        "tasa_contacto": round(100 * d["con_contacto"] / d["de_contacto"]) if d["de_contacto"] else None,
        "promesas": d["promesas"],
        "recuperado_cartera": str(recuperado),
        "cartera_asignada": len(asignadas),
        "sin_gestion": len(asignadas - d["cobranzas"]),
        "dias_top": [{"fecha": f.isoformat(), "gestiones": n} for f, n in dias],
        "hora_pico": max(d["horas"].items(), key=lambda x: x[1])[0] if d["horas"] else None,
    }


# ------------------------------------------------------------ informe por ejecutivo

def _periodo(desde: Optional[date], hasta: Optional[date]) -> tuple[date, date]:
    from app.indicadores import hoy_chile
    hasta = hasta or hoy_chile()
    desde = desde or hasta.replace(day=1)
    if desde > hasta:
        raise HTTPException(status_code=422, detail="La fecha de inicio es posterior a la de término.")
    return desde, hasta


def _usuario(db: Session, usuario_id: str) -> Usuario:
    from uuid import UUID
    try:
        u = db.get(Usuario, UUID(usuario_id))
    except ValueError:
        u = None
    if u is None:
        raise HTTPException(status_code=404, detail="Usuario no encontrado")
    return u


@router.get("/usuario/{usuario_id}")
def detalle_usuario(usuario_id: str, desde: Optional[date] = None, hasta: Optional[date] = None,
                    db: Session = Depends(get_db)):
    """Todo lo del ejecutivo en el período, con la comparación contra el período anterior."""
    from app import informe_ejecutivo as ie
    u = _usuario(db, usuario_id)
    desde, hasta = _periodo(desde, hasta)
    actual = ie.metricas(db, u, desde, hasta, con_detalle=True)
    anterior = ie.metricas(db, u, *ie.periodo_anterior(desde, hasta))
    return {**actual, "comparacion": ie.comparacion(actual, anterior)}


@router.get("/usuario/{usuario_id}/informe")
def informe_usuario(usuario_id: str, desde: Optional[date] = None, hasta: Optional[date] = None,
                    db: Session = Depends(get_db)):
    """Word del ejecutivo: resumen con gráficos y comparación; luego todas sus gestiones numeradas."""
    from app import estilo_documentos as ed
    from app import informe_ejecutivo as ie
    from app.indicadores import hoy_chile
    from app.routers.documentos import _empresa
    u = _usuario(db, usuario_id)
    desde, hasta = _periodo(desde, hasta)
    actual = ie.metricas(db, u, desde, hasta, con_detalle=True)
    anterior = ie.metricas(db, u, *ie.periodo_anterior(desde, hasta))
    doc = ie.documento(_empresa(db), actual, ie.comparacion(actual, anterior), hoy_chile())
    nombre = f"Informe de gestión - {u.nombre} - {desde.strftime('%d-%m-%Y')} al {hasta.strftime('%d-%m-%Y')}.docx"
    return ed.responder(doc, nombre)
