"""
Modelos SQLAlchemy para 'tipos_gestion' (catálogo), 'gestiones' (historial)
y 'gestiones_versiones' (lo que tenía una gestión antes de cada edición).

*** Las gestiones son el CORAZÓN del sistema: NADA de ellas se pierde ***
  - No se borran nunca (la base lo impide).
  - Se pueden editar fecha, tipo, texto y próximo contacto (PUT
    /api/gestiones/{id}); la base guarda la versión anterior en
    'gestiones_versiones' antes de aceptar el cambio (migración 0017).
  - Quién la registró, su cobranza y si fue masiva no cambian nunca.
"""

from sqlalchemy import (
    Column, String, Boolean, Text, Integer, Date, TIMESTAMP,
    ForeignKey, text
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import relationship
from app.database import Base
from app.tenancy import TenantMixin, TenantGlobalMixin


class TipoGestion(TenantGlobalMixin, Base):
    """
    Catálogo de tipos para clasificar y filtrar gestiones.
    Ej: 'Llamada telefónica', 'Email enviado', 'Acuerdo de pago'.

    Mixto: los tipos de SISTEMA (organizacion_id NULL) los ven todas las
    organizaciones y tienen un `codigo` estable que usa el código (ej. las
    gestiones automáticas de abono buscan codigo='abono', no el nombre).
    Cada organización puede crear tipos propios (sin código).
    """

    __tablename__ = "tipos_gestion"

    id = Column(Integer, primary_key=True, autoincrement=True)
    nombre = Column(String(100), nullable=False)
    codigo = Column(String(40))
    # contacto / pago / negativo / judicial / otro (colores de la agenda)
    categoria = Column(String(20), nullable=False, server_default=text("'otro'"))
    activo = Column(Boolean, server_default=text("true"))

    @property
    def propio(self) -> bool:
        return self.organizacion_id is not None

    def __repr__(self):
        return f"<TipoGestion(id={self.id}, nombre='{self.nombre}')>"


class GestionPredefinida(TenantMixin, Base):
    """
    Una gestión predefinida de una persona (el menú bajo "¿Qué pasó?"):
    escribe su texto y deja listos el tipo y el próximo contacto. Cada cuenta
    tiene las suyas (migración 0028); quitar una la deja con activo = False.
    """

    __tablename__ = "gestiones_predefinidas"

    id = Column(UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()"))
    usuario_id = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    grupo = Column(String(40), nullable=False)
    texto = Column(String(80), nullable=False)
    descripcion = Column(Text, nullable=False)
    tipo_id = Column(Integer, ForeignKey("tipos_gestion.id"))
    dias = Column(Integer, nullable=False, server_default=text("1"))
    orden = Column(Integer, nullable=False, server_default=text("0"))
    activo = Column(Boolean, nullable=False, server_default=text("true"))
    created_at = Column(TIMESTAMP(timezone=True), server_default=text("NOW()"))
    updated_at = Column(TIMESTAMP(timezone=True), server_default=text("NOW()"))


class Gestion(TenantMixin, Base):
    """
    Cada acción realizada con el deudor sobre una cobranza concreta.
    Editable solo en fecha, tipo, texto y próximo contacto, siempre dejando
    la versión anterior en 'gestiones_versiones' (lo hace un trigger).
    """

    __tablename__ = "gestiones"

    id = Column(
        UUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()")
    )
    # ON DELETE RESTRICT: no se puede borrar una cobranza que tenga gestiones.
    cobranza_id = Column(
        UUID(as_uuid=True),
        ForeignKey("cobranzas.id", ondelete="RESTRICT"),
        nullable=False
    )
    # Quién la registró: sale del token, nunca del payload.
    usuario_id = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)

    fecha_gestion = Column(TIMESTAMP(timezone=True), nullable=False, server_default=text("NOW()"))
    tipo_id = Column(Integer, ForeignKey("tipos_gestion.id"))
    descripcion = Column(Text, nullable=False)
    fecha_proximo_contacto = Column(Date)
    # Marca las gestiones cargadas en bloque (carga masiva de gestiones), para
    # distinguirlas de las registradas una a una. Se muestra como "(masivo)".
    es_masivo = Column(Boolean, nullable=False, server_default=text("false"))
    # Trabajo de carga masiva que la creó (para deshacer la carga completa).
    carga_id = Column(UUID(as_uuid=True))
    created_at = Column(TIMESTAMP(timezone=True), server_default=text("NOW()"))
    # Ediciones: cuántas hubo y la última (quién y cuándo; editada_at lo pone la base).
    ediciones = Column(Integer, nullable=False, server_default=text("0"))
    editada_at = Column(TIMESTAMP(timezone=True))
    editada_por = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"))

    # El pago que dejó esta gestión (si se anula, la gestión se ve anulada).
    pago_id = Column(UUID(as_uuid=True), ForeignKey("pagos.id"))

    # El acuerdo que dejó esta gestión (si se renegoció, se ve sin efecto).
    acuerdo_id = Column(UUID(as_uuid=True), ForeignKey("acuerdos_pago.id"))
    acuerdo_version = Column(Integer, nullable=False, server_default=text("0"))

    # Relaciones de navegación.
    pago = relationship("Pago")
    acuerdo = relationship("AcuerdoPago")
    tipo = relationship("TipoGestion")
    usuario = relationship("Usuario", foreign_keys=[usuario_id])
    editor = relationship("Usuario", foreign_keys=[editada_por])
    # cobranza.gestiones devuelve el historial completo de esa cobranza.
    cobranza = relationship("Cobranza", backref="gestiones")

    @property
    def usuario_nombre(self):
        """Nombre de quien registró la gestión (para mostrar en el historial)."""
        return self.usuario.nombre if self.usuario else None

    # La carga masiva que la creó (para mostrar quién subió la planilla).
    carga = relationship("Trabajo", primaryjoin="foreign(Gestion.carga_id) == Trabajo.id", viewonly=True)

    @property
    def subido_por_nombre(self):
        """Quién subió la planilla, si la gestión vino de una carga masiva."""
        if not self.es_masivo or self.carga is None:
            return None
        from app.models.usuario import Usuario
        from sqlalchemy.orm import object_session
        u = object_session(self).get(Usuario, self.carga.creado_por)
        return u.nombre if u else None

    @property
    def acuerdo_renegociado(self) -> bool:
        return self.acuerdo is not None and self.acuerdo.estado == "renegociado"

    @property
    def acuerdo_corregido(self) -> bool:
        """El acuerdo se corrigió después: lo que dice esta gestión ya no corre."""
        return self.acuerdo is not None and (self.acuerdo.estado in ("corregido", "anulado")
                                             or self.acuerdo.version > (self.acuerdo_version or 0))

    @property
    def acuerdo_motivo(self):
        return self.acuerdo.motivo_termino if self.acuerdo else None

    @property
    def pago_anulado_at(self):
        return self.pago.anulado_at if self.pago else None

    @property
    def pago_motivo_anulacion(self):
        return self.pago.motivo_anulacion if self.pago else None

    @property
    def editada_por_nombre(self):
        return self.editor.nombre if self.editor else None

    def __repr__(self):
        return f"<Gestion(cobranza_id={self.cobranza_id}, fecha={self.fecha_gestion})>"


class GestionVersion(TenantMixin, Base):
    """
    Una versión reemplazada de una gestión (la 0 es la original). La escribe
    la base al editar la gestión; nadie la modifica ni la borra.
    """

    __tablename__ = "gestiones_versiones"

    id = Column(UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()"))
    gestion_id = Column(UUID(as_uuid=True), ForeignKey("gestiones.id"), nullable=False)
    version = Column(Integer, nullable=False)
    fecha_gestion = Column(TIMESTAMP(timezone=True), nullable=False)
    tipo_id = Column(Integer, ForeignKey("tipos_gestion.id"))
    descripcion = Column(Text, nullable=False)
    fecha_proximo_contacto = Column(Date)
    editada_por = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"))
    editada_at = Column(TIMESTAMP(timezone=True))
    reemplazada_por = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    reemplazada_at = Column(TIMESTAMP(timezone=True), nullable=False, server_default=text("NOW()"))

    tipo = relationship("TipoGestion")
    editor = relationship("Usuario", foreign_keys=[editada_por])


# Tipos que deja el sistema solo al hacer algo (acuerdo, pago, demanda, un
# cambio de datos...): no se eligen a mano ni se cambian al editar, y solo
# quien tiene el permiso 'gestiones_editar' corrige su texto o su fecha.
TIPOS_DE_SISTEMA = {
    "automatica", "ingreso", "acuerdo", "abono", "pagado", "demanda", "gasto", "tramite", "embargo",
    "etapa", "cambio_datos", "pago_anulado", "eliminada_cartera", "acuerdo_baja",
    # Situaciones de la cobranza (migración 0023): se marcan como resultado de la gestión.
    "situacion_reclamo", "situacion_solo_gastos", "situacion_pago_por_confirmar", "situacion_suspendida_cliente",
    "situacion_fallecido", "situacion_sin_contacto", "situacion_otra", "situacion_fin",
    "situacion_quiebra", "situacion_inubicable", "situacion_antieconomico",
}


def tipo_de_sistema(db, codigo: str):
    """Tipo de gestión de sistema por su código estable (ej. 'abono')."""
    return (
        db.query(TipoGestion)
        .filter(TipoGestion.codigo == codigo, TipoGestion.organizacion_id.is_(None))
        .first()
    )
