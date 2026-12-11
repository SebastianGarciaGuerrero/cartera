"""
Modelo SQLAlchemy para 'pagos'.

Cada pago real recibido. Es la fuente del recupero mensual y del cuadro de
rendición al cliente.

INMUTABLE (igual que gestiones): sin updated_at, sin PUT ni DELETE. Un error
se corrige registrando un pago correctivo, no editando el original.

La lógica de cascada (descontar saldo, actualizar cuota, cerrar acuerdo y
cobranza) vive en el router, dentro de una única transacción.
"""

from sqlalchemy import (
    Boolean, Column, Integer, String, Text, Numeric, Date, TIMESTAMP, ForeignKey, text
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import relationship
from app.database import Base
from app.tenancy import TenantMixin


class Pago(TenantMixin, Base):
    __tablename__ = "pagos"

    id = Column(
        UUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()")
    )
    cobranza_id = Column(UUID(as_uuid=True), ForeignKey("cobranzas.id"), nullable=False)
    # cuota_id es opcional: NULL si es un pago directo sin acuerdo formal.
    cuota_id = Column(UUID(as_uuid=True), ForeignKey("cuotas.id"))
    # Carga masiva que lo creó (historial de cargas: deshacer una carga completa).
    carga_id = Column(UUID(as_uuid=True))

    fecha_pago = Column(Date, nullable=False, server_default=text("fecha_chile()"))  # hora de Chile (0012)
    monto = Column(Numeric(15, 2), nullable=False)

    # Desglose para el cuadro de rendición. El CAPITAL es la guía: es lo
    # único que descuenta el saldo de la cobranza (honorarios/interés varían
    # según el abono y la UF del día, el capital siempre es fijo).
    capital = Column(Numeric(15, 2), server_default=text("0"))
    honorarios = Column(Numeric(15, 2), server_default=text("0"))
    intereses = Column(Numeric(15, 2), server_default=text("0"))
    gastos_judiciales = Column(Numeric(15, 2), server_default=text("0"))
    comision = Column(Numeric(15, 2), server_default=text("0"))  # pago en línea (Flow), 0016
    # FALSE = pago de una cobranza que ya estaba cerrada como pagada (carga masiva
    # de pagos): suma al recupero pero no movió el saldo, así que anularlo o
    # corregirlo tampoco lo toca (0029).
    descuenta_saldo = Column(Boolean, nullable=False, server_default=text("true"))

    forma_pago = Column(String(30))
    numero_comprobante = Column(String(100))
    estado_pago = Column(String(20), nullable=False, server_default=text("'pagado'"))
    descripcion_estado = Column(Text)

    usuario_id = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"), nullable=False)
    observaciones = Column(Text)
    created_at = Column(TIMESTAMP(timezone=True), server_default=text("NOW()"))
    # Sin updated_at → INMUTABLE. Lo único que se permite es ANULARLO (una
    # vez, con motivo): el pago y su gestión quedan; los totales lo ignoran.
    anulado_at = Column(TIMESTAMP(timezone=True))
    anulado_por = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"))
    motivo_anulacion = Column(Text)
    # Correcciones: la base guarda la versión anterior en pagos_versiones (0020).
    ediciones = Column(Integer, nullable=False, server_default=text("0"))
    editado_at = Column(TIMESTAMP(timezone=True))
    editado_por = Column(UUID(as_uuid=True), ForeignKey("usuarios.id"))

    # Navegación. backref crea cobranza.pagos y cuota.pagos.
    cobranza = relationship("Cobranza", backref="pagos")
    cuota = relationship("Cuota", backref="pagos")
    usuario = relationship("Usuario", foreign_keys=[usuario_id])
    anulador = relationship("Usuario", foreign_keys=[anulado_por])
    editor = relationship("Usuario", foreign_keys=[editado_por])

    @property
    def editado_por_nombre(self):
        return self.editor.nombre if self.editor else None

    @property
    def anulado(self) -> bool:
        return self.anulado_at is not None

    @property
    def anulado_por_nombre(self):
        return self.anulador.nombre if self.anulador else None

    # Para el historial de pagos (ficha del deudor y de la cobranza).
    @property
    def numero_cobranza(self):
        return self.cobranza.numero if self.cobranza else None

    @property
    def numero_cuota(self):
        return self.cuota.numero_cuota if self.cuota else None

    @property
    def usuario_nombre(self):
        return self.usuario.nombre if self.usuario else None

    @property
    def deudor_nombre(self):
        return self.cobranza.deudor.nombre if self.cobranza and self.cobranza.deudor else None

    def __repr__(self):
        return f"<Pago(cobranza_id={self.cobranza_id}, monto={self.monto})>"


# Filtro de los pagos que cuentan (todos menos los anulados).
PAGO_VIGENTE = Pago.anulado_at.is_(None)
