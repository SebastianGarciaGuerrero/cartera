"""Resolución de la cobranza para el informe de estado de cartera.

La resolución (en qué está cada cobranza: pagada, con acuerdo, abona sin
acuerdo, encargada a receptor...) la calcula app/resolucion.py desde los
datos. Lo que el sistema no puede saber lo marca el equipo a mano:

  - `cobranzas.situacion` (+ `situacion_nota`, `situacion_desde`): reclamo,
    pendiente solo gastos de cobranza, suspendida por el cliente, pago por
    confirmar, deudor fallecido, sin datos de contacto u otra. Se marca como
    resultado de la gestión (igual que un acuerdo o un abono): cada una deja
    su gestión de sistema ("Reclamo", "Pendiente solo gastos de cobranza"…)
    y "Situación resuelta" la deja sin efecto.
  - Trámites judiciales de sistema que faltaban: oficio a bancos para que
    informen cuentas y apercibimiento al banco.

Revisión: 0023
"""

from alembic import op
from sqlalchemy import text

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None

# Debe calzar con app/resolucion.py: SITUACIONES.
SITUACIONES = ("reclamo", "solo_gastos", "suspendida_cliente", "pago_por_confirmar",
               "fallecido", "sin_contacto", "otra")

# (nombre, codigo, categoria): codigo = "situacion_" + la situación.
TIPOS_GESTION = [
    ("Reclamo", "situacion_reclamo", "negativo"),
    ("Pendiente solo gastos de cobranza", "situacion_solo_gastos", "pago"),
    ("Pago por confirmar", "situacion_pago_por_confirmar", "pago"),
    ("Suspendida por el cliente", "situacion_suspendida_cliente", "otro"),
    ("Deudor fallecido", "situacion_fallecido", "negativo"),
    ("Sin datos de contacto", "situacion_sin_contacto", "negativo"),
    ("Otra situación", "situacion_otra", "otro"),
    ("Situación resuelta", "situacion_fin", "otro"),
]

# (codigo, nombre, etapa, plazo_dias, siguiente, nota) — van después de "retencion_fondos".
TRAMITES = [
    ("oficio_bancos", "Se oficia a bancos para que informen cuentas del deudor", "embargo", 30,
     "retencion_fondos", "Revisar las respuestas de los bancos."),
    ("apercibimiento_banco", "Apercibimiento al banco para que responda o retenga", "embargo", 15,
     "retencion_fondos", None),
]


def upgrade() -> None:
    bind = op.get_bind()
    lista = ", ".join(f"'{s}'" for s in SITUACIONES)
    op.execute(f"""
        ALTER TABLE cobranzas
            ADD COLUMN situacion       VARCHAR(30),
            ADD COLUMN situacion_nota  VARCHAR(300),
            ADD COLUMN situacion_desde DATE,
            ADD CONSTRAINT ck_cobranzas_situacion CHECK (situacion IS NULL OR situacion IN ({lista}))
    """)
    op.execute("""
        CREATE INDEX idx_cobranzas_situacion ON cobranzas (organizacion_id, situacion)
            WHERE situacion IS NOT NULL
    """)

    # Un tipo de gestión de sistema por situación (lo que se ve en el historial),
    # más el que la deja sin efecto. Se registran como resultado de la gestión.
    for nombre, codigo, categoria in TIPOS_GESTION:
        bind.execute(text("""
            INSERT INTO tipos_gestion (nombre, codigo, categoria)
            SELECT :n, :c, :cat
            WHERE NOT EXISTS (SELECT 1 FROM tipos_gestion
                              WHERE organizacion_id IS NULL AND (codigo = :c OR nombre = :n))
        """), {"n": nombre, "c": codigo, "cat": categoria})

    # Trámites que faltaban, justo después de la retención de fondos.
    orden = bind.execute(text(
        "SELECT orden FROM tipos_tramite WHERE codigo = 'retencion_fondos' AND organizacion_id IS NULL"
    )).scalar()
    if orden is not None:
        bind.execute(text("UPDATE tipos_tramite SET orden = orden + :n WHERE organizacion_id IS NULL AND orden > :o"),
                     {"n": len(TRAMITES), "o": orden})
    base = orden if orden is not None else 1000
    for i, (codigo, nombre, etapa, plazo, siguiente, nota) in enumerate(TRAMITES, start=1):
        bind.execute(text("""
            INSERT INTO tipos_tramite (codigo, nombre, etapa, plazo_dias, siguiente_id, genera_gasto,
                                       alerta, nota, orden)
            SELECT :codigo, :nombre, :etapa, :plazo,
                   (SELECT id FROM tipos_tramite WHERE codigo = :siguiente AND organizacion_id IS NULL),
                   false, false, :nota, :orden
            WHERE NOT EXISTS (SELECT 1 FROM tipos_tramite WHERE codigo = :codigo AND organizacion_id IS NULL)
        """), {"codigo": codigo, "nombre": nombre, "etapa": etapa, "plazo": plazo,
               "siguiente": siguiente, "nota": nota, "orden": base + i})


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_cobranzas_situacion")
    op.execute("""
        ALTER TABLE cobranzas
            DROP CONSTRAINT ck_cobranzas_situacion,
            DROP COLUMN situacion,
            DROP COLUMN situacion_nota,
            DROP COLUMN situacion_desde
    """)
