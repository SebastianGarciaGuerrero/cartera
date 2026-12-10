"""
Endpoints HTTP para acuerdos de pago.

Endpoints:
  GET  /api/acuerdos            → listar (filtrable por cobranza_id / estado)
  GET  /api/acuerdos/{id}       → detalle con el calendario de cuotas
  POST /api/acuerdos            → crear acuerdo + cuotas (automáticas o escritas a mano)
  PUT  /api/acuerdos/{id}       → cambiar SOLO estado / firma (montos inmutables)

Reglas de negocio implementadas aquí:
  - Solo puede haber UN acuerdo 'vigente' por cobranza a la vez.
  - Al crear un acuerdo, las cuotas se generan solas y la cobranza pasa a
    estado 'acuerdo_pago'.
  - Montos y cuotas son inmutables: una renegociación se hace marcando el
    acuerdo viejo como 'renegociado' (vía PUT) y creando uno nuevo.
"""

from uuid import UUID
from typing import List, Literal, Optional
from fastapi import APIRouter, Depends, HTTPException, status
from decimal import Decimal
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy.exc import IntegrityError

from app.database import get_db
from app.security import get_current_user, usuario_autorizado
from app.models.acuerdo import AcuerdoPago
from app.models.cobranza import Cobranza
from app.indicadores import hoy_chile
from app.operaciones import crear_acuerdo as crear_acuerdo_en
from app.operaciones import validar_sin_acuerdo_vigente  # noqa: F401 (lo importan otros módulos)
from app.models.usuario import Usuario
from app.operaciones import corregir_acuerdo, dar_de_baja_acuerdo, fue_error_de_tipeo, marcar_etapa, describir_cambios, registrar_cambio
from pydantic import BaseModel, Field
from app.schemas.acuerdo import (
    CorreccionAcuerdo,
    AcuerdoCreate,
    AcuerdoEstadoUpdate,
    AcuerdoResponse,
    AcuerdoDetalle,
)


# dependencies=[...] exige token válido en TODOS los endpoints del router
# y aplica la regla de roles (viewer = solo lectura).
router = APIRouter(
    prefix="/api/acuerdos",
    tags=["Acuerdos de pago"],
    dependencies=[Depends(usuario_autorizado)],
)


@router.get("/", response_model=List[AcuerdoResponse])
def listar_acuerdos(
    cobranza_id: Optional[UUID] = None,
    estado: Optional[str] = None,
    skip: int = 0,
    limit: int = 100,
    db: Session = Depends(get_db)
):
    """Lista acuerdos, filtrables por cobranza y/o estado."""
    query = db.query(AcuerdoPago)
    if cobranza_id is not None:
        query = query.filter(AcuerdoPago.cobranza_id == cobranza_id)
    if estado is not None:
        query = query.filter(AcuerdoPago.estado == estado)
    return (
        query.order_by(AcuerdoPago.fecha_acuerdo.desc())
        .offset(skip).limit(limit).all()
    )


GRUPOS = ("activos", "en_proceso", "renegociados", "baja", "cumplidos")


def _grupo(a: AcuerdoPago, hoy) -> Optional[str]:
    if a.estado == "cumplido":
        return "cumplidos"
    if a.estado == "renegociado":
        return "renegociados"
    if a.estado in ("corregido", "anulado"):
        return None  # error de tipeo: solo en el historial de la cobranza
    if a.estado == "incumplido":
        return "baja"
    return "en_proceso" if any(c.estado != "pagada" and c.fecha_vencimiento < hoy for c in a.cuotas) else "activos"


@router.get("/seguimiento")
def seguimiento_acuerdos(
    grupo: str = "activos",
    solo_mios: bool = False,
    q: Optional[str] = None,
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Sección Acuerdos: activos (al día), en proceso (con cuotas atrasadas),
    renegociados (reemplazados por otro), dados de baja (incumplidos) y cumplidos, con cuánto se
    pagó, lo atrasado y la próxima cuota. solo_mios: los de mi cartera.
    """
    if grupo not in GRUPOS:
        raise HTTPException(status_code=422, detail="Grupo desconocido")
    hoy = hoy_chile()
    consulta = (db.query(AcuerdoPago).join(Cobranza, AcuerdoPago.cobranza_id == Cobranza.id)
                .options(selectinload(AcuerdoPago.cuotas),
                         joinedload(AcuerdoPago.cobranza).joinedload(Cobranza.deudor),
                         joinedload(AcuerdoPago.cobranza).joinedload(Cobranza.cliente),
                         joinedload(AcuerdoPago.cobranza).joinedload(Cobranza.ejecutivo)))
    if solo_mios:
        consulta = consulta.filter(Cobranza.ejecutivo_id == usuario.id)
    texto = (q or "").strip().lower()
    conteos = dict.fromkeys(GRUPOS, 0)
    filas = []
    for a in consulta.order_by(AcuerdoPago.fecha_acuerdo.desc()).all():
        g = _grupo(a, hoy)
        if g is None:
            continue
        conteos[g] += 1
        if g != grupo:
            continue
        cob = a.cobranza
        if texto:
            donde = " ".join(str(x or "") for x in (cob.numero, cob.id_externo, cob.deudor.rut, cob.deudor.nombre)).lower()
            if texto not in donde:
                continue
        impagas = [c for c in a.cuotas if c.estado != "pagada"]
        atrasadas = [c for c in impagas if c.fecha_vencimiento < hoy]
        proxima = min(impagas, key=lambda c: c.fecha_vencimiento, default=None)
        pagado = sum((c.monto_pagado for c in a.cuotas), Decimal(0))
        filas.append({
            "id": str(a.id), "cobranza_id": str(cob.id), "numero": cob.numero, "id_externo": cob.id_externo,
            "deudor": cob.deudor.nombre, "rut": cob.deudor.rut,
            "cliente": cob.cliente.nombre_fantasia or cob.cliente.razon_social if cob.cliente else None,
            "ejecutivo": cob.ejecutivo.nombre if cob.ejecutivo else None,
            "estado": a.estado, "motivo_termino": a.motivo_termino, "etapas": a.etapas or {}, "fecha_acuerdo": a.fecha_acuerdo.isoformat() if a.fecha_acuerdo else None,
            "fecha_termino": a.fecha_termino.isoformat() if a.fecha_termino else None,
            "monto_total": str(a.monto_total_acordado), "pagado": str(pagado),
            "cuotas": len([c for c in a.cuotas if c.numero_cuota > 0]),
            "cuotas_pagadas": len([c for c in a.cuotas if c.numero_cuota > 0 and c.estado == "pagada"]),
            "atrasadas": len(atrasadas),
            "monto_atrasado": str(sum((c.monto - c.monto_pagado for c in atrasadas), Decimal(0))),
            "dias_atraso": (hoy - min(c.fecha_vencimiento for c in atrasadas)).days if atrasadas else 0,
            "proxima_fecha": proxima.fecha_vencimiento.isoformat() if proxima else None,
            "proxima_monto": str(proxima.monto - proxima.monto_pagado) if proxima else None,
        })
    if grupo == "en_proceso":
        filas.sort(key=lambda f: -f["dias_atraso"])
    return {"conteos": conteos, "filas": filas}


@router.get("/{acuerdo_id}", response_model=AcuerdoDetalle)
def obtener_acuerdo(acuerdo_id: UUID, db: Session = Depends(get_db)):
    """Detalle de un acuerdo con su calendario de cuotas."""
    acuerdo = db.query(AcuerdoPago).filter(AcuerdoPago.id == acuerdo_id).first()
    if not acuerdo:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Acuerdo con id {acuerdo_id} no encontrado"
        )
    return acuerdo


@router.post("/", response_model=AcuerdoDetalle, status_code=status.HTTP_201_CREATED)
def crear_acuerdo(
    acuerdo_data: AcuerdoCreate,
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Crea un acuerdo con sus cuotas (generadas en partes iguales o escritas a
    mano en `cuotas`) y deja la cobranza en estado 'acuerdo_pago'. Rechaza
    si la cobranza ya tiene un acuerdo vigente. Quién lo registró sale del token.
    """
    cobranza = db.query(Cobranza).filter(Cobranza.id == acuerdo_data.cobranza_id).first()
    if not cobranza:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Cobranza con id {acuerdo_data.cobranza_id} no encontrada"
        )
    nuevo_acuerdo, _ = crear_acuerdo_en(db, cobranza, acuerdo_data, usuario)

    try:
        db.commit()
        db.refresh(nuevo_acuerdo)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No se pudo crear el acuerdo. Verifica que el usuario (usuario_id) exista."
        )

    return nuevo_acuerdo


@router.put("/{acuerdo_id}", response_model=AcuerdoResponse)
def actualizar_estado_acuerdo(
    acuerdo_id: UUID,
    datos: AcuerdoEstadoUpdate,
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Actualiza SOLO el estado, la firma del cliente y observaciones de un
    acuerdo. Los montos y las cuotas no se pueden editar (son inmutables).
    """
    acuerdo = db.query(AcuerdoPago).filter(AcuerdoPago.id == acuerdo_id).first()
    if not acuerdo:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Acuerdo con id {acuerdo_id} no encontrado"
        )

    cambios = datos.model_dump(exclude_unset=True)
    antes = {campo: getattr(acuerdo, campo) for campo in cambios}
    for campo, valor in cambios.items():
        setattr(acuerdo, campo, valor)
    detalle = describir_cambios(antes, cambios, {"firma_cliente": "Firma del cliente",
                                                 "fecha_firma": "Fecha de firma"})
    if detalle:
        registrar_cambio(db, [acuerdo.cobranza_id], usuario.id, "cambio_datos",
                         f"ACUERDO DE PAGO MODIFICADO: {detalle}.")

    db.commit()
    db.refresh(acuerdo)
    return acuerdo


@router.post("/{acuerdo_id}/corregir", response_model=AcuerdoDetalle)
def corregir(acuerdo_id: UUID, datos: CorreccionAcuerdo, db: Session = Depends(get_db),
             usuario: Usuario = Depends(get_current_user)):
    """Corrige un acuerdo vigente mal digitado (fechas, pie, cuotas). No es renegociar: sigue siendo el mismo."""
    acuerdo = db.get(AcuerdoPago, acuerdo_id)
    if acuerdo is None:
        raise HTTPException(status_code=404, detail="Acuerdo no encontrado")
    corregir_acuerdo(db, acuerdo, usuario, datos)
    db.commit()
    db.refresh(acuerdo)
    return acuerdo


@router.post("/{acuerdo_id}/fue-error", response_model=AcuerdoResponse)
def fue_error(acuerdo_id: UUID, db: Session = Depends(get_db), usuario: Usuario = Depends(get_current_user)):
    """Quedó como renegociado, pero era un error de tipeo: se reactiva, o queda 'corregido' si ya hay otro vigente."""
    acuerdo = db.get(AcuerdoPago, acuerdo_id)
    if acuerdo is None:
        raise HTTPException(status_code=404, detail="Acuerdo no encontrado")
    fue_error_de_tipeo(db, acuerdo, usuario)
    db.commit()
    db.refresh(acuerdo)
    return acuerdo


class EtapaAcuerdo(BaseModel):
    etapa: Literal["enviado", "aceptado", "tarjeta", "notaria", "legalizado", "en_marcha"]
    estado: Literal["lista", "no_aplica", "pendiente"] = "lista"


@router.post("/{acuerdo_id}/etapa", response_model=AcuerdoResponse)
def cambiar_etapa(acuerdo_id: UUID, datos: EtapaAcuerdo, db: Session = Depends(get_db),
                  usuario: Usuario = Depends(get_current_user)):
    """Avanza (o devuelve) una etapa del acuerdo: enviado, aceptado, tarjeta, notaría, legalizado, en marcha."""
    acuerdo = db.get(AcuerdoPago, acuerdo_id)
    if acuerdo is None:
        raise HTTPException(status_code=404, detail="Acuerdo no encontrado")
    marcar_etapa(db, acuerdo, usuario, datos.etapa, datos.estado)
    db.commit()
    db.refresh(acuerdo)
    return acuerdo


class Baja(BaseModel):
    motivo: Optional[str] = Field(None, max_length=1000)


@router.post("/{acuerdo_id}/baja", response_model=AcuerdoResponse)
def dar_de_baja(acuerdo_id: UUID, datos: Baja, db: Session = Depends(get_db),
                usuario: Usuario = Depends(get_current_user)):
    """
    Da de baja un acuerdo que dejó de pagarse (la agenda lo sugiere tras
    3 meses sin pagos de cuota): pasa a incumplido, la cobranza vuelve a
    gestión y queda la gestión con las cuotas atrasadas y el último pago.
    """
    acuerdo = db.get(AcuerdoPago, acuerdo_id)
    if acuerdo is None:
        raise HTTPException(status_code=404, detail="Acuerdo no encontrado")
    dar_de_baja_acuerdo(db, acuerdo, usuario, datos.motivo)
    db.commit()
    db.refresh(acuerdo)
    return acuerdo
