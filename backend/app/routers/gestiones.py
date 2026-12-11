"""
Endpoints HTTP para gestiones (el historial de acciones).

Endpoints:
  GET  /api/gestiones/tipos      → catálogo de tipos de gestión (para selects)
  GET  /api/gestiones            → listar (normalmente filtrado por cobranza_id)
  GET  /api/gestiones/{id}       → obtener una, con su tipo anidado
  POST /api/gestiones            → registrar una gestión nueva
  POST /api/gestiones/completa   → gestión en un paso: con promesa o acuerdo incluidos
  PUT  /api/gestiones/{id}       → editar fecha, tipo, texto o próximo contacto
  GET  /api/gestiones/{id}/versiones → la original y cada versión editada

*** NO hay DELETE. *** Editar no borra nada: la base guarda la versión
anterior (gestiones_versiones) y la gestión queda marcada como editada.
Cada uno edita las suyas; las de otros y las que deja el sistema (acuerdo,
pago...), quien tiene el permiso 'gestiones_editar' (el admin siempre).
"""

from datetime import datetime, timedelta, timezone
from uuid import UUID
from typing import List, Literal, Optional
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status, Query
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload
from sqlalchemy.exc import IntegrityError

from app import predefinidas, resolucion
from app.database import get_db
from app.security import get_current_user, require_admin, usuario_autorizado
from app.models.gestion import TIPOS_DE_SISTEMA, Gestion, GestionPredefinida, GestionVersion, TipoGestion
from app.models.cobranza import Cobranza
from app.models.usuario import Usuario
from app.indicadores import ZONA_CHILE, hoy_chile
from app.permisos import requiere_permiso, tiene_permiso
from app.operaciones import clp, con_nota, crear_acuerdo, gestion_automatica
from app.schemas.acuerdo import AcuerdoCreate
from app.schemas.gestion import (
    GestionCompleta,
    GestionCreate,
    GestionEdicion,
    GestionResponse,
    GestionDetalle,
    GestionVersionResponse,
    PredefinidaEntrada,
    PredefinidaResponse,
    TipoGestionResponse,
)


# dependencies=[...] exige token válido en TODOS los endpoints del router
# y aplica la regla de roles (viewer = solo lectura).
router = APIRouter(
    prefix="/api/gestiones",
    tags=["Gestiones"],
    dependencies=[Depends(usuario_autorizado)],
)


# Ventana para contar los tipos que usa cada persona (los primeros que ve al registrar).
DIAS_USOS = 90


@router.get("/tipos", response_model=List[TipoGestionResponse])
def listar_tipos_gestion(
    solo_activos: bool = True,
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Tipos de gestión: los de sistema más los propios de la organización
    (el filtro lo pone app/tenancy.py). De quien consulta, en los últimos 90
    días y sin las cargas masivas: `usos` (cuántas gestiones de ese tipo
    registró) y `ultimo_uso` (cuándo registró la última), para mostrarle
    primero los que usó más recientemente.
    """
    query = db.query(TipoGestion)
    if solo_activos:
        query = query.filter(TipoGestion.activo.is_(True))
    tipos = query.order_by(TipoGestion.nombre).all()
    desde = datetime.now(timezone.utc) - timedelta(days=DIAS_USOS)
    uso = {
        tipo_id: (cuantas, ultima)
        for tipo_id, cuantas, ultima in (
            db.query(Gestion.tipo_id, func.count(),
                     func.max(func.coalesce(Gestion.created_at, Gestion.fecha_gestion)))
            .filter(Gestion.usuario_id == usuario.id, Gestion.fecha_gestion >= desde,
                    Gestion.es_masivo.is_(False), Gestion.tipo_id.isnot(None))
            .group_by(Gestion.tipo_id)
            .all()
        )
    }
    return [
        TipoGestionResponse.model_validate(t).model_copy(update={
            "usos": uso.get(t.id, (0, None))[0], "ultimo_uso": uso.get(t.id, (0, None))[1],
        })
        for t in tipos
    ]


# ---------------------------------------------------------------- predefinidas
# Van antes de "/{gestion_id}": si no, "predefinidas" se leería como un id.

def _tipo_para_predefinida(db: Session, tipo_id: Optional[int]) -> None:
    if tipo_id is None:
        return
    tipo = db.get(TipoGestion, tipo_id)
    if tipo is None or not tipo.activo or tipo.codigo in TIPOS_DE_SISTEMA:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Ese tipo de gestión no se puede usar en una predefinida.")


def _predefinida_propia(db: Session, predefinida_id: UUID, usuario: Usuario) -> GestionPredefinida:
    p = db.get(GestionPredefinida, predefinida_id)
    if p is None or p.usuario_id != usuario.id or not p.activo:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Gestión predefinida no encontrada.")
    return p


@router.get("/predefinidas", response_model=List[PredefinidaResponse])
def listar_predefinidas(db: Session = Depends(get_db), usuario: Usuario = Depends(get_current_user)):
    """Las gestiones predefinidas de quien consulta (la primera vez, las de siempre)."""
    return predefinidas.de_la_cuenta(db, usuario.id)


@router.post("/predefinidas", response_model=PredefinidaResponse, status_code=status.HTTP_201_CREATED)
def crear_predefinida(datos: PredefinidaEntrada, db: Session = Depends(get_db),
                      usuario: Usuario = Depends(get_current_user)):
    """Suma una gestión predefinida a la propia cuenta (al final de la lista)."""
    _tipo_para_predefinida(db, datos.tipo_id)
    predefinidas.de_la_cuenta(db, usuario.id)  # la primera vez: antes, las de siempre
    ultimo = (db.query(func.max(GestionPredefinida.orden))
              .filter(GestionPredefinida.usuario_id == usuario.id).scalar())
    p = GestionPredefinida(usuario_id=usuario.id, orden=(ultimo or 0) + 1, **datos.model_dump())
    db.add(p)
    db.commit()
    db.refresh(p)
    return p


@router.put("/predefinidas/{predefinida_id}", response_model=PredefinidaResponse)
def editar_predefinida(predefinida_id: UUID, datos: PredefinidaEntrada, db: Session = Depends(get_db),
                       usuario: Usuario = Depends(get_current_user)):
    """Corrige una predefinida propia (las de otras cuentas no se ven: 404)."""
    p = _predefinida_propia(db, predefinida_id, usuario)
    _tipo_para_predefinida(db, datos.tipo_id)
    for campo, valor in datos.model_dump().items():
        setattr(p, campo, valor)
    p.updated_at = func.now()
    db.commit()
    db.refresh(p)
    return p


@router.delete("/predefinidas/{predefinida_id}", status_code=status.HTTP_204_NO_CONTENT)
def quitar_predefinida(predefinida_id: UUID, db: Session = Depends(get_db),
                       usuario: Usuario = Depends(get_current_user)):
    """La quita del menú: queda con activo = False (no se borra)."""
    p = _predefinida_propia(db, predefinida_id, usuario)
    p.activo = False
    p.updated_at = func.now()
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class TipoGestionEntrada(BaseModel):
    nombre: str = Field(..., min_length=2, max_length=100)
    categoria: Literal["contacto", "pago", "negativo", "judicial", "otro"] = "otro"
    activo: bool = True


@router.post("/tipos", response_model=TipoGestionResponse, status_code=status.HTTP_201_CREATED,
             dependencies=[Depends(require_admin)])
def crear_tipo_gestion(datos: TipoGestionEntrada, db: Session = Depends(get_db)):
    """Tipo de gestión propio del estudio (ej. 'Visita notario')."""
    tipo = TipoGestion(**datos.model_dump())
    try:
        db.add(tipo)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="Ya existe un tipo con ese nombre.")
    db.refresh(tipo)
    return tipo


@router.put("/tipos/{tipo_id}", response_model=TipoGestionResponse,
            dependencies=[Depends(require_admin)])
def editar_tipo_gestion(tipo_id: int, datos: TipoGestionEntrada, db: Session = Depends(get_db)):
    """Solo los tipos propios se editan; los de sistema son fijos."""
    tipo = db.get(TipoGestion, tipo_id)
    if tipo is None or not tipo.propio:
        raise HTTPException(status_code=404, detail="Tipo no encontrado o es de sistema.")
    for k, v in datos.model_dump().items():
        setattr(tipo, k, v)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="Ya existe un tipo con ese nombre.")
    db.refresh(tipo)
    return tipo


@router.get("/", response_model=List[GestionResponse])
def listar_gestiones(
    cobranza_id: Optional[UUID] = None,
    deudor_id: Optional[UUID] = None,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db)
):
    """
    Lista gestiones, normalmente filtradas por cobranza (su historial) o por
    deudor (las de todas sus cobranzas, para su ficha).
    Ordena de la más reciente a la más antigua.
    """
    query = db.query(Gestion).options(joinedload(Gestion.pago), joinedload(Gestion.acuerdo))
    if cobranza_id is not None:
        query = query.filter(Gestion.cobranza_id == cobranza_id)
    if deudor_id is not None:
        query = query.join(Cobranza, Cobranza.id == Gestion.cobranza_id).filter(Cobranza.deudor_id == deudor_id)
    return (
        query.order_by(Gestion.fecha_gestion.desc())
        .offset(skip)
        .limit(limit)
        .all()
    )


@router.get("/{gestion_id}", response_model=GestionDetalle)
def obtener_gestion(gestion_id: UUID, db: Session = Depends(get_db)):
    """Obtiene una gestión por su UUID, con el tipo anidado."""
    gestion = db.get(Gestion, gestion_id)

    if not gestion:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Gestión con id {gestion_id} no encontrada"
        )

    return gestion


@router.post("/", response_model=GestionResponse, status_code=status.HTTP_201_CREATED)
def crear_gestion(
    gestion_data: GestionCreate,
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Registra una gestión nueva (única operación de escritura permitida).
    Quién la registró (usuario_id) sale del TOKEN, no del payload: nadie
    puede atribuirle una gestión a otra persona.
    """
    # Validar que la cobranza referenciada exista (404 explícito).
    cobranza = db.get(Cobranza, gestion_data.cobranza_id)
    if not cobranza:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Cobranza con id {gestion_data.cobranza_id} no encontrada"
        )
    if gestion_data.tipo_id is not None and db.get(TipoGestion, gestion_data.tipo_id) is None:
        raise HTTPException(status_code=404, detail="El tipo de gestión no existe")

    # exclude_unset para que, si no envían fecha_gestion, PostgreSQL ponga NOW().
    nueva_gestion = Gestion(
        **gestion_data.model_dump(exclude_unset=True),
        usuario_id=usuario.id,  # ← del token, firmado; no falsificable
    )

    try:
        db.add(nueva_gestion)
        db.commit()
        db.refresh(nueva_gestion)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "No se pudo registrar la gestión. Verifica que el usuario "
                "(usuario_id) y el tipo (tipo_id) existan."
            )
        )

    return nueva_gestion


# Tipos que deja el sistema al registrar un cambio: no se eligen a mano.
TIPOS_DE_CAMBIOS = {"gasto", "tramite", "embargo", "etapa", "cambio_datos"}


@router.post("/completa", response_model=GestionResponse, status_code=status.HTTP_201_CREATED)
def registrar_gestion_completa(
    datos: GestionCompleta,
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Gestión en un paso: lo que pasó y su resultado, todo junto o nada.
      - gestion: la gestión con su tipo, comentario y próximo contacto.
      - promesa: gestión "Promesa de pago" con la fecha prometida (sale en la
        agenda ese día, para quien la registró).
      - acuerdo: crea el acuerdo con sus cuotas y UNA gestión con los términos
        y el comentario; las cuotas avisan a quien lo registró.
      - situacion: reclamo, pendiente solo gastos de cobranza… (o "ninguna"
        para quitarla). Es la resolución que ve el cliente en el informe.
    El pago tiene su propio formulario (POST /api/pagos, con comentario).
    """
    cobranza = db.get(Cobranza, datos.cobranza_id)
    if not cobranza:
        raise HTTPException(status_code=404, detail="Cobranza no encontrada")
    canal = None
    if datos.tipo_id is not None:
        canal = db.get(TipoGestion, datos.tipo_id)
        if canal is None:
            raise HTTPException(status_code=404, detail="El tipo de gestión no existe")
        if canal.codigo in TIPOS_DE_CAMBIOS:
            raise HTTPException(status_code=422,
                                detail="Ese tipo lo registra el sistema solo al hacer el cambio (gasto, trámite, etapa…).")
    nota = (datos.descripcion or "").strip() or None

    if datos.resultado == "gestion":
        gestion = Gestion(cobranza_id=cobranza.id, usuario_id=usuario.id, tipo_id=datos.tipo_id,
                          descripcion=nota, fecha_proximo_contacto=datos.fecha_proximo_contacto)
        db.add(gestion)
    elif datos.resultado == "promesa":
        promesa = datos.promesa
        if promesa.fecha < hoy_chile():
            raise HTTPException(status_code=422, detail="La fecha de la promesa no puede ser anterior a hoy.")
        texto = "PROMESA DE PAGO"
        if promesa.monto:
            texto += f" de {clp(promesa.monto)}"
        texto += f" para el {promesa.fecha.strftime('%d-%m-%Y')}."
        gestion = gestion_automatica(db, cobranza.id, usuario.id, "promesa_pago",
                                     con_nota(texto, nota, canal), promesa.fecha)
    elif datos.resultado == "situacion":
        try:
            gestion = resolucion.marcar_situacion(
                db, cobranza, usuario.id, None if datos.situacion == "ninguna" else datos.situacion,
                nota, canal, datos.fecha_proximo_contacto)
        except resolucion.ErrorSituacion as e:
            raise HTTPException(status_code=422, detail=str(e))
    else:
        terminos = AcuerdoCreate(cobranza_id=cobranza.id, **datos.acuerdo.model_dump())
        _, gestion = crear_acuerdo(db, cobranza, terminos, usuario, nota=nota, canal=canal,
                                   fecha_proximo_contacto=datos.fecha_proximo_contacto)

    db.commit()
    db.refresh(gestion)
    return gestion


# ------------------------------------------------------------ editar

# Un margen por la diferencia de reloj entre el navegador y el servidor.
TOLERANCIA_FUTURO = timedelta(minutes=5)


def _de_sistema(tipo: Optional[TipoGestion]) -> bool:
    return tipo is not None and tipo.codigo in TIPOS_DE_SISTEMA


def _fijo(tipo: Optional[TipoGestion]) -> bool:
    """Tipos que pone el sistema (incluida la promesa): no se cambian ni se eligen al editar."""
    return _de_sistema(tipo) or (tipo is not None and tipo.codigo == "promesa_pago")


def puede_editar(request: Request, usuario: Usuario, gestion: Gestion) -> bool:
    """Las propias (salvo las que deja el sistema), o todas con el permiso."""
    if tiene_permiso(request, usuario, "gestiones_editar"):
        return True
    return gestion.usuario_id == usuario.id and not _de_sistema(gestion.tipo)


@router.put("/{gestion_id}", response_model=GestionResponse)
def editar_gestion(
    gestion_id: UUID,
    datos: GestionEdicion,
    request: Request,
    db: Session = Depends(get_db),
    usuario: Usuario = Depends(get_current_user),
):
    """
    Corrige la fecha, el tipo, el texto o el próximo contacto de una gestión.
    La versión anterior queda guardada (la guarda la base, no se puede
    saltar) y la gestión se ve como "editada". Quién la registró no cambia.
    """
    gestion = db.get(Gestion, gestion_id)
    if gestion is None:
        raise HTTPException(status_code=404, detail="Gestión no encontrada")
    if not puede_editar(request, usuario, gestion):
        detalle = ("Las gestiones que deja el sistema (acuerdo, pago, cambios…) solo las corrige la administración."
                   if gestion.usuario_id == usuario.id
                   else "Solo puedes editar tus propias gestiones. Pídeselo a la administración.")
        raise HTTPException(status_code=403, detail=detalle)

    cambios = datos.model_dump(exclude_unset=True)
    if any(cambios.get(c, "") is None for c in ("descripcion", "fecha_gestion")):
        raise HTTPException(status_code=422, detail="La fecha y el texto de la gestión no pueden quedar vacíos.")
    if "descripcion" in cambios:
        cambios["descripcion"] = cambios["descripcion"].strip()
        if not cambios["descripcion"]:
            raise HTTPException(status_code=422, detail="Escribe qué pasó en la gestión.")
    if "fecha_gestion" in cambios:
        fecha = cambios["fecha_gestion"]
        if fecha.tzinfo is None:  # la hora que se ve en pantalla es la de Chile
            fecha = fecha.replace(tzinfo=ZONA_CHILE)
        if fecha > datetime.now(timezone.utc) + TOLERANCIA_FUTURO:
            raise HTTPException(status_code=422, detail="La fecha de la gestión no puede ser futura.")
        cambios["fecha_gestion"] = fecha
    if "tipo_id" in cambios and cambios["tipo_id"] != gestion.tipo_id:
        nuevo = None
        if cambios["tipo_id"] is not None:
            nuevo = db.get(TipoGestion, cambios["tipo_id"])
            if nuevo is None:
                raise HTTPException(status_code=404, detail="El tipo de gestión no existe")
        if _fijo(gestion.tipo):
            raise HTTPException(status_code=422, detail="El tipo de esta gestión lo puso el sistema y no se cambia.")
        if _fijo(nuevo):
            raise HTTPException(status_code=422, detail="Ese tipo lo pone el sistema solo; elige otro.")

    # Solo lo que de verdad cambia (sin cambios, no hay versión nueva).
    cambios = {k: v for k, v in cambios.items() if getattr(gestion, k) != v}
    if not cambios:
        return gestion

    for campo, valor in cambios.items():
        setattr(gestion, campo, valor)
    gestion.editada_por = usuario.id
    gestion.ediciones = (gestion.ediciones or 0) + 1
    db.commit()
    db.refresh(gestion)
    return gestion


@router.get("/{gestion_id}/versiones", response_model=List[GestionVersionResponse])
def versiones_gestion(gestion_id: UUID, db: Session = Depends(get_db)):
    """La original y cada versión editada, de la más antigua a la actual."""
    gestion = db.get(Gestion, gestion_id)
    if gestion is None:
        raise HTTPException(status_code=404, detail="Gestión no encontrada")
    anteriores = (db.query(GestionVersion).filter(GestionVersion.gestion_id == gestion.id)
                  .order_by(GestionVersion.version).all())
    resultado = [
        GestionVersionResponse(
            version=v.version, fecha_gestion=v.fecha_gestion, tipo_id=v.tipo_id,
            tipo_nombre=v.tipo.nombre if v.tipo else None, descripcion=v.descripcion,
            fecha_proximo_contacto=v.fecha_proximo_contacto,
            escrita_por=(v.editor.nombre if v.editor else None) if v.version else gestion.usuario_nombre,
            escrita_at=v.editada_at if v.version else gestion.created_at,
        )
        for v in anteriores
    ]
    resultado.append(GestionVersionResponse(
        version=gestion.ediciones, actual=True, fecha_gestion=gestion.fecha_gestion, tipo_id=gestion.tipo_id,
        tipo_nombre=gestion.tipo.nombre if gestion.tipo else None, descripcion=gestion.descripcion,
        fecha_proximo_contacto=gestion.fecha_proximo_contacto,
        escrita_por=gestion.editada_por_nombre if gestion.ediciones else gestion.usuario_nombre,
        escrita_at=gestion.editada_at if gestion.ediciones else gestion.created_at,
    ))
    return resultado


@router.delete("/{gestion_id}", status_code=204, dependencies=[Depends(requiere_permiso("gestiones_eliminar"))])
def borrar_gestion_masiva(gestion_id: UUID, db: Session = Depends(get_db)):
    """Borra una gestión cargada en bloque (las demás no se borran nunca: se editan)."""
    gestion = db.get(Gestion, gestion_id)
    if gestion is None:
        raise HTTPException(status_code=404, detail="Gestión no encontrada")
    if not gestion.es_masivo:
        raise HTTPException(status_code=400, detail="Solo se borran gestiones cargadas en bloque; esta se puede editar.")
    if gestion.ediciones:
        raise HTTPException(status_code=400, detail="Esta gestión ya fue editada: se conserva con su historial.")
    db.delete(gestion)
    db.commit()
    return Response(status_code=204)
