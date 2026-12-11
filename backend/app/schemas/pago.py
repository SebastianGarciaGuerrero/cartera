"""
Schemas Pydantic para pagos.

Los pagos son INMUTABLES: no existe PagoUpdate ni endpoint PUT/DELETE.

Desglose (capital + honorarios + intereses): si se
informa (suma > 0), debe cuadrar exactamente con 'monto'. Se puede omitir
(quedan en 0) para pagos simples donde todavía no se separa el desglose.
"""

from uuid import UUID
from datetime import date, datetime
from decimal import Decimal
from typing import Optional, Literal
from pydantic import BaseModel, Field, ConfigDict, model_validator


FormaPago = Literal[
    "transferencia", "cheque", "efectivo", "deposito",
    "flow", "presencial", "bonificacion", "otro",
]
EstadoPago = Literal["pagado", "abono", "cuota", "bonificacion"]


class PagoBase(BaseModel):
    """
    Campos de un pago al registrarlo.
    usuario_id NO se envía: se deduce del token del usuario autenticado.
    """
    cobranza_id: UUID
    cuota_id: Optional[UUID] = None  # NULL = pago directo sin cuota

    fecha_pago: Optional[date] = None
    monto: Decimal = Field(..., gt=0, max_digits=15, decimal_places=2)

    capital: Decimal = Field(Decimal("0"), ge=0, max_digits=15, decimal_places=2)
    honorarios: Decimal = Field(Decimal("0"), ge=0, max_digits=15, decimal_places=2)
    intereses: Decimal = Field(Decimal("0"), ge=0, max_digits=15, decimal_places=2)
    gastos_judiciales: Decimal = Field(Decimal("0"), ge=0, max_digits=15, decimal_places=2)
    comision: Decimal = Field(Decimal("0"), ge=0, max_digits=15, decimal_places=2)  # pago en línea (Flow)

    forma_pago: Optional[FormaPago] = None
    numero_comprobante: Optional[str] = Field(None, max_length=100)
    estado_pago: EstadoPago = "pagado"
    descripcion_estado: Optional[str] = None
    observaciones: Optional[str] = None


class PagoCreate(PagoBase):
    """Datos para registrar un pago. POST /api/pagos."""

    # Si el pago deja el capital en 0 pero el deudor aún debe los gastos de
    # cobranza: la cobranza no se cierra, queda "Pendiente GGCC". No se guarda en el pago.
    quedan_ggcc: bool = False

    @model_validator(mode="after")
    def _validar_desglose(self):
        """Si se informó desglose, la suma debe igualar el monto total."""
        suma = (self.capital + self.honorarios
                + self.intereses + self.gastos_judiciales + self.comision)
        if suma > 0 and suma != self.monto:
            raise ValueError(
                f"El desglose (capital + honorarios + interés + gastos + comisión = {suma}) "
                f"debe sumar exactamente el monto del pago ({self.monto})."
            )
        return self


class PagoResponse(PagoBase):
    """Pago tal como se devuelve al frontend."""
    id: UUID
    usuario_id: UUID  # quién lo registró (vino del token al crearlo)
    fecha_pago: date
    created_at: datetime
    # Para el historial: a qué cobranza y cuota fue, y quién lo registró.
    numero_cobranza: Optional[int] = None
    numero_cuota: Optional[int] = None
    usuario_nombre: Optional[str] = None
    deudor_nombre: Optional[str] = None
    # Anulación (un pago mal ingresado se anula; no se borra ni se edita).
    anulado_at: Optional[datetime] = None
    anulado_por_nombre: Optional[str] = None
    motivo_anulacion: Optional[str] = None
    # Correcciones (la versión anterior queda guardada).
    ediciones: int = 0
    editado_at: Optional[datetime] = None
    editado_por_nombre: Optional[str] = None
    # False: pago de una cobranza que ya estaba cerrada como pagada (no movió el saldo).
    descuenta_saldo: bool = True

    model_config = ConfigDict(from_attributes=True)


class CorreccionPago(BaseModel):
    """Corregir un pago: solo lo que se envía cambia; la cobranza y la cuota, no."""
    fecha_pago: Optional[date] = None
    monto: Optional[Decimal] = Field(None, gt=0, max_digits=15, decimal_places=2)
    capital: Optional[Decimal] = Field(None, ge=0, max_digits=15, decimal_places=2)
    honorarios: Optional[Decimal] = Field(None, ge=0, max_digits=15, decimal_places=2)
    intereses: Optional[Decimal] = Field(None, ge=0, max_digits=15, decimal_places=2)
    gastos_judiciales: Optional[Decimal] = Field(None, ge=0, max_digits=15, decimal_places=2)
    comision: Optional[Decimal] = Field(None, ge=0, max_digits=15, decimal_places=2)
    forma_pago: Optional[FormaPago] = None
    numero_comprobante: Optional[str] = Field(None, max_length=100)
    observaciones: Optional[str] = Field(None, max_length=2000)
    motivo: str = Field(..., min_length=3, max_length=500)


class CambioFechaPago(BaseModel):
    fecha_pago: date
    motivo: Optional[str] = Field(None, max_length=500)


class AnulacionPago(BaseModel):
    motivo: str = Field(..., min_length=3, max_length=1000)
