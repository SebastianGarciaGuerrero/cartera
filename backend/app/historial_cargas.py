"""
Historial de cargas masivas (solo administrador): todas las cargas que se han
subido, ordenadas y con filtros, y "Deshacer carga" para una carga completa.

Deshacer no borra nada que la base proteja:
  - Gestiones: se borran las cargadas en bloque sin ediciones (migración 0019);
    las que alguien editó se conservan.
  - Cobranzas: quedan "eliminadas" con motivo `carga_deshecha` (siguen en la
    base y en su historial; su ID cliente se libera para volver a subir la
    planilla). Se conservan las que ya tienen pagos o un acuerdo vigente, las
    que pasaron a judicial y las que ya estaban cerradas.
  - Acuerdos: sus pagos se anulan (como "Anular pago": revierte saldo, cuota y
    estado) y el acuerdo queda `anulado`. Se conserva el que ya tiene pagos
    registrados a mano o fue renegociado.
  - Pagos: se anulan (como "Anular pago"; los de cobranzas ya cerradas no
    tocan el saldo). Se conservan los que alguien corrigió después.
Lo que la carga ACTUALIZÓ en cuentas que ya existían no se revierte (cada
cambio quedó como gestión en el caso).
"""

from datetime import date, datetime, time, timedelta, timezone
from typing import Optional
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app import trabajos
from app.indicadores import ZONA_CHILE, hoy_chile
from app.models.acuerdo import AcuerdoPago
from app.models.cliente import Cliente
from app.models.cobranza import Cobranza
from app.models.gestion import Gestion
from app.models.pago import Pago
from app.models.trabajo import Trabajo
from app.models.usuario import Usuario
from app.operaciones import ABIERTAS, anular_pago, registrar_cambio

TIPOS = {"carga_cobranzas": "Cobranzas", "carga_gestiones": "Gestiones", "carga_acuerdos": "Acuerdos y pagos",
         "carga_pagos": "Pagos"}
MOTIVO_CIERRE = "carga_deshecha"

# Lo que se muestra de cada carga (sin la lista de errores ni las filas para corregir).
CLAVES_RESUMEN = ("cobranzas_creadas", "cobranzas_actualizadas", "ya_existian", "gestiones_creadas",
                  "acuerdos_creados", "pagos_creados", "capital_cargado", "total_errores", "filas_procesadas", "error", "cancelada")


def _deshecha(t: Trabajo) -> bool:
    return (t.resultado or {}).get("deshecha") is not None


def _simulacion(t: Trabajo) -> bool:
    return bool((t.resultado or {}).get("simulacion"))


def _por_tabla(db: Session, *filtros_cliente):
    """(carga_id, cliente_id) de lo que dejaron las cargas: cobranzas, gestiones, acuerdos y pagos.
    Consultas ORM simples, una por tabla (el filtro por organización se aplica a cada una)."""
    filas = set()
    for modelo in (Cobranza, Gestion, AcuerdoPago, Pago):
        q = db.query(modelo.carga_id, Cobranza.cliente_id).filter(modelo.carga_id.isnot(None))
        if modelo is not Cobranza:
            q = q.join(Cobranza, Cobranza.id == modelo.cobranza_id)
        filas.update(q.filter(*(f(modelo) for f in filtros_cliente)).distinct().all())
    return filas


def _clientes_de(db: Session, ids: list) -> dict:
    """Clientes de lo que dejó cada carga: {trabajo_id: [nombres]}."""
    if not ids:
        return {}
    nombres = {c.id: c.nombre_fantasia or c.razon_social for c in db.query(Cliente).all()}
    salida: dict = {}
    for carga_id, cliente_id in _por_tabla(db, lambda m: m.carga_id.in_(ids)):
        salida.setdefault(carga_id, []).append(nombres.get(cliente_id, "?"))
    return {k: sorted(v) for k, v in salida.items()}


def _de_cliente(db: Session, cliente_id: UUID) -> list:
    """Ids de las cargas que dejaron algo en ese cliente."""
    return list({c for c, _ in _por_tabla(db, lambda m: Cobranza.cliente_id == cliente_id)})


def _inicio_dia(d: date) -> datetime:
    return datetime.combine(d, time.min, tzinfo=ZONA_CHILE)


def listar(db: Session, *, tipo: Optional[str] = None, estado: Optional[str] = None,
           usuario_id: Optional[UUID] = None, cliente_id: Optional[UUID] = None,
           desde: Optional[date] = None, hasta: Optional[date] = None, texto: Optional[str] = None,
           revisiones: bool = False, pagina: int = 1, por_pagina: int = 20) -> dict:
    q = db.query(Trabajo).filter(Trabajo.tipo.in_(TIPOS))
    if tipo:
        q = q.filter(Trabajo.tipo == tipo)
    if not revisiones:
        q = q.filter(or_(Trabajo.resultado.is_(None), Trabajo.resultado["simulacion"].astext.is_(None),
                         Trabajo.resultado["simulacion"].astext != "true"))
    if estado == "deshecha":
        q = q.filter(Trabajo.resultado["deshecha"].isnot(None))
    elif estado == "vigente":
        q = q.filter(Trabajo.estado == "terminado", Trabajo.resultado["deshecha"].is_(None))
    elif estado == "en_curso":
        q = q.filter(Trabajo.estado.in_(trabajos.EN_CURSO))
    elif estado:
        q = q.filter(Trabajo.estado == estado)
    if usuario_id:
        q = q.filter(Trabajo.creado_por == usuario_id)
    if cliente_id:
        q = q.filter(Trabajo.id.in_(_de_cliente(db, cliente_id)))
    if desde:
        q = q.filter(Trabajo.created_at >= _inicio_dia(desde))
    if hasta:
        q = q.filter(Trabajo.created_at < _inicio_dia(hasta + timedelta(days=1)))
    if texto and texto.strip():
        q = q.filter(Trabajo.archivo.ilike(f"%{texto.strip()}%"))

    total = q.count()
    lista = q.order_by(Trabajo.created_at.desc()).offset((pagina - 1) * por_pagina).limit(por_pagina).all()
    for t in lista:
        trabajos.revisar_cortado(db, t)
    nombres = {u.id: u.nombre for u in db.query(Usuario).all()}
    clientes = _clientes_de(db, [t.id for t in lista])
    items = []
    for t in lista:
        r = t.resultado or {}
        items.append({
            "id": t.id, "tipo": t.tipo, "tipo_nombre": TIPOS[t.tipo], "estado": t.estado,
            "archivo": t.archivo, "total": t.total, "procesadas": t.procesadas,
            "creado_at": t.created_at, "terminado_at": t.terminado_at,
            "creado_por": t.creado_por, "creado_por_nombre": nombres.get(t.creado_por),
            "clientes": clientes.get(t.id, []),
            "simulacion": _simulacion(t),
            "excel_errores": bool(r.get("correccion")),
            "resumen": {k: r[k] for k in CLAVES_RESUMEN if k in r},
            "deshecha": r.get("deshecha"),
            "deshacer": r.get("deshacer"),
            "puede_deshacer": t.estado == "terminado" and not _simulacion(t) and not _deshecha(t),
        })
    personas = (db.query(Trabajo.creado_por).filter(Trabajo.tipo.in_(TIPOS)).distinct().all())
    return {
        "total": total, "pagina": pagina, "por_pagina": por_pagina, "items": items,
        "personas": sorted(({"id": p, "nombre": nombres.get(p, "?")} for (p,) in personas),
                           key=lambda x: x["nombre"]),
    }


# ------------------------------------------------------------ deshacer

def _texto_carga(t: Trabajo) -> str:
    fecha = t.created_at.astimezone(ZONA_CHILE).strftime("%d-%m-%Y %H:%M") if t.created_at else ""
    return f"la carga «{t.archivo or 'sin nombre'}» del {fecha}".strip()


def _deshacer_gestiones(db: Session, t: Trabajo) -> dict:
    q = db.query(Gestion).filter(Gestion.carga_id == t.id, Gestion.es_masivo.is_(True))
    conservadas = q.filter(Gestion.ediciones > 0).count()
    borradas = q.filter(Gestion.ediciones == 0).delete(synchronize_session=False)
    return {"deshechas": borradas, "conservadas": conservadas,
            "detalle_conservadas": "editadas por alguien" if conservadas else None}


def _deshacer_cobranzas(db: Session, t: Trabajo, usuario: Usuario, motivo: str) -> dict:
    cobranzas = db.query(Cobranza).filter(Cobranza.carga_id == t.id).all()
    ids = [c.id for c in cobranzas]
    con_pagos = {i for (i,) in db.query(Pago.cobranza_id).filter(Pago.cobranza_id.in_(ids),
                                                                  Pago.anulado_at.is_(None)).distinct()} if ids else set()
    con_acuerdo = {i for (i,) in db.query(AcuerdoPago.cobranza_id).filter(AcuerdoPago.cobranza_id.in_(ids),
                                                                         AcuerdoPago.estado == "vigente").distinct()} if ids else set()
    hoy = hoy_chile()
    texto = f"CARGA DESHECHA: esta cuenta entró por {_texto_carga(t)}, que se deshizo. Motivo: {motivo}"
    deshechas, conservadas = 0, {"cerradas": 0, "con_pagos_o_acuerdo": 0, "judiciales": 0}
    for c in cobranzas:
        if c.estado not in ABIERTAS:
            conservadas["cerradas"] += 1
        elif c.id in con_pagos or c.id in con_acuerdo:
            conservadas["con_pagos_o_acuerdo"] += 1
        elif c.etapa == "judicial":
            conservadas["judiciales"] += 1
        else:
            c.estado, c.motivo_cierre, c.fecha_cierre = "eliminada", MOTIVO_CIERRE, hoy
            registrar_cambio(db, [c.id], usuario.id, "eliminada_cartera", texto)
            deshechas += 1
    partes = {"cerradas": "ya estaban cerradas", "con_pagos_o_acuerdo": "tienen pagos o un acuerdo vigente",
              "judiciales": "pasaron a judicial"}
    detalle = "; ".join(f"{n} {partes[k]}" for k, n in conservadas.items() if n)
    return {"deshechas": deshechas, "conservadas": sum(conservadas.values()), "detalle_conservadas": detalle or None,
            "actualizadas_sin_revertir": int((t.resultado or {}).get("cobranzas_actualizadas") or 0)}


def _deshacer_acuerdos(db: Session, t: Trabajo, usuario: Usuario, motivo: str) -> dict:
    acuerdos = db.query(AcuerdoPago).filter(AcuerdoPago.carga_id == t.id).all()
    deshechos, conservados, pagos_anulados = 0, 0, 0
    nota = f"se deshizo {_texto_carga(t)}. Motivo: {motivo}"
    for a in acuerdos:
        pagos = [p for c in a.cuotas for p in c.pagos if p.anulado_at is None]
        a_mano = [p for p in pagos if p.carga_id != t.id]
        if a.estado not in ("vigente", "cumplido", "incumplido") or a_mano:
            conservados += 1
            continue
        for p in sorted(pagos, key=lambda p: (p.fecha_pago, p.created_at or datetime.min.replace(tzinfo=timezone.utc)),
                        reverse=True):
            anular_pago(db, p, usuario, f"Carga deshecha: {nota}"[:1000])
            pagos_anulados += 1
        db.flush()
        a.estado = "anulado"
        a.motivo_termino = f"Carga deshecha: {nota}"
        cobranza = a.cobranza
        if cobranza.estado == "acuerdo_pago" and not any(o.estado == "vigente" for o in cobranza.acuerdos if o.id != a.id):
            cobranza.estado = "judicial" if cobranza.etapa == "judicial" else "activa"
        registrar_cambio(db, [cobranza.id], usuario.id, "cambio_datos",
                         f"ACUERDO ANULADO: el acuerdo del {a.fecha_acuerdo.strftime('%d-%m-%Y')} entró por "
                         f"{_texto_carga(t)}, que se deshizo. Motivo: {motivo}")
        deshechos += 1
    return {"deshechos": deshechos, "deshechas": deshechos, "conservadas": conservados,
            "detalle_conservadas": "tienen pagos registrados a mano o se renegociaron" if conservados else None,
            "pagos_anulados": pagos_anulados}


def _deshacer_pagos(db: Session, t: Trabajo, usuario: Usuario, motivo: str) -> dict:
    pagos = db.query(Pago).filter(Pago.carga_id == t.id, Pago.anulado_at.is_(None)).all()
    nota = f"Carga deshecha: se deshizo {_texto_carga(t)}. Motivo: {motivo}"[:1000]
    anulados, conservados = 0, 0
    # Del más nuevo al más antiguo: cada anulación deja la cobranza como estaba antes de ese pago.
    for p in sorted(pagos, key=lambda p: (p.fecha_pago, p.created_at or datetime.min.replace(tzinfo=timezone.utc)),
                    reverse=True):
        if (p.ediciones or 0) > 0:
            conservados += 1
            continue
        anular_pago(db, p, usuario, nota)
        db.flush()
        anulados += 1
    return {"deshechas": anulados, "pagos_anulados": anulados, "conservadas": conservados,
            "detalle_conservadas": "alguien los corrigió después de la carga" if conservados else None}


def deshacer(db: Session, t: Trabajo, usuario: Usuario, motivo: str) -> dict:
    """Deshace una carga completa (ver el docstring del módulo). Una sola transacción."""
    motivo = (motivo or "").strip()
    if len(motivo) < 3:
        raise HTTPException(status_code=422, detail="Indica por qué se deshace la carga.")
    if t.tipo not in TIPOS:
        raise HTTPException(status_code=404, detail="Carga no encontrada")
    trabajos.revisar_cortado(db, t)
    if t.estado in trabajos.EN_CURSO:
        raise HTTPException(status_code=409, detail="La carga sigue en curso: espera a que termine o cancélala.")
    if t.estado != "terminado" or _simulacion(t):
        raise HTTPException(status_code=409, detail="Esa carga no guardó nada: no hay nada que deshacer.")
    if _deshecha(t):
        raise HTTPException(status_code=409, detail="Esa carga ya se deshizo.")
    if t.tipo == "carga_gestiones":
        res = _deshacer_gestiones(db, t)
    elif t.tipo == "carga_cobranzas":
        res = _deshacer_cobranzas(db, t, usuario, motivo)
    elif t.tipo == "carga_pagos":
        res = _deshacer_pagos(db, t, usuario, motivo)
    else:
        res = _deshacer_acuerdos(db, t, usuario, motivo)
    t.resultado = {**(t.resultado or {}), "deshecha": res["deshechas"], "conservadas_editadas": res["conservadas"],
                   "deshacer": {**res, "motivo": motivo, "por": usuario.nombre,
                                "at": datetime.now(timezone.utc).isoformat()}}
    db.commit()
    return res

