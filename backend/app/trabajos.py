"""
Trabajos en segundo plano: una carga masiva grande no deja a la persona
esperando con la pantalla congelada (ni corta la conexión). Se crea el
trabajo, se responde de inmediato con su id y la carga corre aparte con su
propia sesión de base de datos (misma organización, mismo usuario para la
auditoría). La pantalla consulta el avance cada pocos segundos.
"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Callable
from uuid import UUID

from fastapi import BackgroundTasks, Request
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.auditoria import CLAVE_CONTEXTO
from app.database import SessionLocal
from app.models.acuerdo import AcuerdoPago
from app.models.cobranza import Cobranza
from app.models.pago import Pago
from app.models.trabajo import Trabajo
from app.models.usuario import Usuario
from app.security import ip_cliente
from app.tenancy import activar_organizacion

log = logging.getLogger("cartera.trabajos")

# Un trabajo "procesando" por más de esto se dio por cortado (el servidor se reinició).
LIMITE = timedelta(hours=2)


def lanzar(tareas: BackgroundTasks, db: Session, usuario: Usuario, request: Request,
           tipo: str, archivo: str, funcion: Callable) -> Trabajo:
    """funcion(db, usuario, avance) -> dict con el resultado; corre en segundo plano."""
    trabajo = Trabajo(tipo=tipo, archivo=archivo[:255], creado_por=usuario.id)
    db.add(trabajo)
    db.commit()
    db.refresh(trabajo)
    tareas.add_task(_ejecutar, trabajo.id, usuario.organizacion_id, usuario.id, ip_cliente(request), funcion)
    return trabajo


# Lo que una carga crea queda marcado con su trabajo: así el historial de cargas
# sabe qué entró en cada archivo y puede deshacerlo completo.
MARCADAS = (Cobranza, AcuerdoPago, Pago)


@event.listens_for(Session, "before_flush")
def _marcar_carga(session, flush_context, instancias):
    carga_id = session.info.get("trabajo_id")
    if carga_id is None:
        return
    for obj in session.new:
        if isinstance(obj, MARCADAS) and obj.carga_id is None:
            obj.carga_id = carga_id


class CargaCancelada(Exception):
    """La persona canceló la carga: se deshace todo lo de esta transacción."""


# Estados de un trabajo que sigue corriendo (cancelando = pidió cancelar y aún no llega al próximo lote).
EN_CURSO = ("en_cola", "procesando", "cancelando")


def _ejecutar(trabajo_id: UUID, organizacion_id: UUID, usuario_id: UUID, ip, funcion: Callable) -> None:
    db = SessionLocal()
    db.expire_on_commit = False
    # El avance va por una sesión aparte: así la carga es una sola transacción (se confirma
    # al final, o se deshace entera si se cancela) y la pantalla igual ve cómo avanza.
    aparte = SessionLocal()
    try:
        activar_organizacion(db, organizacion_id)
        activar_organizacion(aparte, organizacion_id)
        db.info[CLAVE_CONTEXTO] = {"usuario_id": usuario_id, "ip": ip}
        db.info["trabajo_id"] = trabajo_id
        trabajo = db.get(Trabajo, trabajo_id)
        usuario = db.get(Usuario, usuario_id)
        if trabajo.estado == "cancelando":
            raise CargaCancelada()
        trabajo.estado = "procesando"
        db.commit()

        def avance(hechas: int, total: int | None = None) -> None:
            t = aparte.get(Trabajo, trabajo_id, populate_existing=True)
            if t.estado == "cancelando":
                aparte.rollback()
                raise CargaCancelada()
            t.procesadas = hechas
            if total is not None:
                t.total = total
            aparte.commit()

        resultado = funcion(db, usuario, avance)
        trabajo = db.get(Trabajo, trabajo_id, populate_existing=True)
        trabajo.estado = "terminado"
        trabajo.procesadas = trabajo.total
        trabajo.resultado = resultado
        trabajo.terminado_at = datetime.now(timezone.utc)
        db.commit()
    except CargaCancelada:
        db.rollback()
        trabajo = db.get(Trabajo, trabajo_id, populate_existing=True)
        if trabajo is not None:
            trabajo.estado = "cancelado"
            trabajo.resultado = {"cancelada": True}
            trabajo.terminado_at = datetime.now(timezone.utc)
            db.commit()
    except Exception as e:  # noqa: BLE001 — el error queda en el trabajo, no se pierde
        db.rollback()
        if not isinstance(e, ValueError):
            log.exception("Falló el trabajo %s", trabajo_id)
        trabajo = db.get(Trabajo, trabajo_id, populate_existing=True)
        if trabajo is not None:
            trabajo.estado = "error"
            trabajo.resultado = {"error": str(e) if isinstance(e, ValueError)
                                 else "Error inesperado durante la carga. No se guardó nada de este archivo: "
                                      "revisa y vuelve a subirlo."}
            trabajo.terminado_at = datetime.now(timezone.utc)
            db.commit()
    finally:
        aparte.close()
        db.close()


def cancelar(db: Session, trabajo: Trabajo) -> Trabajo:
    """Pide cancelar: la carga se detiene en el próximo lote y no guarda nada."""
    if trabajo.estado in ("en_cola", "procesando"):
        trabajo.estado = "cancelando"
        db.commit()
    return trabajo


# El paso a producción es corto: si sigue "procesando" después de esto, el servidor se reinició.
LIMITE_PRODUCCION = timedelta(minutes=15)


def revisar_cortado(db: Session, trabajo: Trabajo) -> Trabajo:
    """Si el servidor se reinició a mitad de camino, el trabajo queda marcado como cortado."""
    limite = LIMITE_PRODUCCION if trabajo.tipo == "produccion" else LIMITE
    if trabajo.estado in EN_CURSO and trabajo.created_at \
            and datetime.now(timezone.utc) - trabajo.created_at > limite:
        trabajo.estado = "error"
        trabajo.resultado = {"error": "El borrado se interrumpió (el servidor se reinició). No se borró nada: "
                                      "vuelve a intentarlo." if trabajo.tipo == "produccion" else
                                      "La carga se interrumpió (el servidor se reinició). "
                                      "No se guardó nada de este archivo: vuelve a subirlo."}
        db.commit()
    return trabajo
