"""
Schemas Pydantic para gestiones y tipos de gestión.

Las gestiones no se borran. Se editan con GestionEdicion (fecha, tipo, texto
y próximo contacto) y cada versión anterior queda en GestionVersionResponse.
"""

from uuid import UUID
from datetime import date, datetime
from decimal import Decimal
from typing import List, Literal, Optional
from pydantic import BaseModel, Field, ConfigDict, model_validator

from app.schemas.acuerdo import CuotaManual, validar_cuotas_manuales


class TipoGestionResponse(BaseModel):
    """Un tipo del catálogo (para poblar selects y mostrar el nombre)."""
    id: int
    nombre: str
    codigo: Optional[str] = None     # solo los tipos de sistema
    categoria: str = "otro"          # contacto / pago / negativo / judicial / otro
    activo: bool
    propio: bool = False             # creado por la organización (editable)
    usos: int = 0                    # cuántas veces lo usó quien consulta (últimos 90 días)
    ultimo_uso: Optional[datetime] = None   # cuándo lo usó por última vez (mismos 90 días)

    model_config = ConfigDict(from_attributes=True)


class PredefinidaEntrada(BaseModel):
    """Agregar o corregir una gestión predefinida de la propia cuenta."""
    grupo: str = Field("Mis gestiones", min_length=1, max_length=40)
    texto: str = Field(..., min_length=2, max_length=80)          # cómo se ve en el menú
    descripcion: str = Field(..., min_length=2, max_length=1000)  # lo que escribe en "¿Qué pasó?"
    tipo_id: Optional[int] = None
    dias: int = Field(0, ge=0, le=60)                             # ya no se usa: las predefinidas no dejan próximo contacto

    model_config = ConfigDict(str_strip_whitespace=True)


class PredefinidaResponse(BaseModel):
    id: UUID
    grupo: str
    texto: str
    descripcion: str
    tipo_id: Optional[int] = None
    dias: int
    orden: int

    model_config = ConfigDict(from_attributes=True)


class GestionBase(BaseModel):
    """
    Campos de una gestión al registrarla.
    OJO: usuario_id NO se envía — se deduce del token del usuario autenticado.
    """
    cobranza_id: UUID
    tipo_id: Optional[int] = None
    descripcion: str = Field(..., min_length=1)
    # Si no se envía, PostgreSQL pone NOW(). Permite registrar gestiones con
    # fecha pasada (ej. cargar una llamada de ayer).
    fecha_gestion: Optional[datetime] = None
    fecha_proximo_contacto: Optional[date] = None


class GestionCreate(GestionBase):
    """Datos para registrar una gestión nueva. POST /api/gestiones."""
    pass


class GestionResponse(GestionBase):
    """Gestión tal como se devuelve (datos planos)."""
    id: UUID
    usuario_id: UUID  # quién la registró (vino del token al crearla)
    usuario_nombre: Optional[str] = None  # nombre legible de quien la registró
    subido_por_nombre: Optional[str] = None  # carga masiva: quién subió la planilla
    es_masivo: bool = False  # True si vino de una carga masiva de gestiones
    fecha_gestion: datetime
    created_at: datetime
    # Ediciones ("editado", como en WhatsApp): cuántas y la última.
    ediciones: int = 0
    editada_at: Optional[datetime] = None
    editada_por_nombre: Optional[str] = None
    # La gestión de un abono: su pago y, si se anuló, cuándo y por qué.
    pago_id: Optional[UUID] = None
    pago_anulado_at: Optional[datetime] = None
    pago_motivo_anulacion: Optional[str] = None
    # La gestión de un acuerdo que después se renegoció (quedó sin efecto) y por qué.
    acuerdo_renegociado: bool = False
    acuerdo_corregido: bool = False
    acuerdo_motivo: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class GestionDetalle(GestionResponse):
    """Gestión con el tipo anidado (nombre legible del tipo)."""
    tipo: Optional[TipoGestionResponse] = None


class GestionEdicion(BaseModel):
    """
    Lo que se puede corregir de una gestión (PUT /api/gestiones/{id}); solo
    lo que se envía cambia. La versión anterior queda guardada.
    """
    fecha_gestion: Optional[datetime] = None
    tipo_id: Optional[int] = None
    descripcion: Optional[str] = Field(None, min_length=1, max_length=5000)
    fecha_proximo_contacto: Optional[date] = None


class GestionVersionResponse(BaseModel):
    """Una versión de la gestión: la original (0), las editadas y la actual."""
    version: int
    actual: bool = False
    fecha_gestion: datetime
    tipo_id: Optional[int] = None
    tipo_nombre: Optional[str] = None
    descripcion: str
    fecha_proximo_contacto: Optional[date] = None
    escrita_por: Optional[str] = None   # quién escribió esta versión
    escrita_at: Optional[datetime] = None


# ------------------------------------------------------------ gestión en un paso

class PromesaEntrada(BaseModel):
    fecha: date
    monto: Optional[Decimal] = Field(None, gt=0, max_digits=15, decimal_places=2)


class TerminosAcuerdo(BaseModel):
    """Los términos de un acuerdo, sin la cobranza (va en la gestión)."""
    # Renegociar: el acuerdo vigente que este reemplaza y por qué.
    renegocia_id: Optional[UUID] = None
    motivo_renegociacion: Optional[str] = Field(None, max_length=1000)
    # Acuerdo antiguo: el día en que se hizo (hoy si no se indica). Sus cuotas
    # quedan impagas y las ya pagadas se marcan después en Acuerdo y pagos.
    fecha_acuerdo: Optional[date] = None
    monto_total_acordado: Decimal = Field(..., gt=0, max_digits=15, decimal_places=2)
    pie: Decimal = Field(Decimal("0"), ge=0, max_digits=15, decimal_places=2)
    fecha_pie: Optional[date] = None  # el pie sale en la agenda ese día
    numero_cuotas: int = Field(1, ge=1, le=120)
    fecha_primera_cuota: date
    dia_pago: Optional[int] = Field(None, ge=1, le=31)
    cuotas: Optional[List[CuotaManual]] = Field(None, min_length=1, max_length=120)
    observaciones: Optional[str] = Field(None, max_length=2000)

    _cuotas = model_validator(mode="after")(validar_cuotas_manuales)


class GestionCompleta(BaseModel):
    """
    Lo que pasó y su resultado, en un solo envío:
      gestion → solo la gestión; promesa → con fecha (y monto) prometidos;
      acuerdo → crea el acuerdo con sus cuotas;
      situacion → marca la situación de la cobranza (reclamo, pendiente solo
        gastos de cobranza…; "ninguna" la quita). Ver app/resolucion.py.
    `tipo_id` es el tipo de gestión, o el canal (llamada, WhatsApp...) cuando
    el resultado es promesa, acuerdo o situación.
    """
    cobranza_id: UUID
    resultado: Literal["gestion", "promesa", "acuerdo", "situacion"] = "gestion"
    tipo_id: Optional[int] = None
    descripcion: Optional[str] = Field(None, max_length=5000)
    fecha_proximo_contacto: Optional[date] = None
    promesa: Optional[PromesaEntrada] = None
    acuerdo: Optional[TerminosAcuerdo] = None
    situacion: Optional[str] = Field(None, max_length=30)

    @model_validator(mode="after")
    def _segun_resultado(self):
        if self.resultado == "gestion" and not (self.descripcion or "").strip():
            raise ValueError("Escribe qué pasó en la gestión.")
        if self.resultado == "promesa" and self.promesa is None:
            raise ValueError("Indica la fecha de la promesa de pago.")
        if self.resultado == "acuerdo" and self.acuerdo is None:
            raise ValueError("Faltan los términos del acuerdo.")
        if self.resultado == "situacion" and not self.situacion:
            raise ValueError("Elige la situación de la cobranza.")
        return self
