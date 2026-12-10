"""Situaciones nuevas de la cobranza: deudor en quiebra, inubicable y antieconómico demandar.

Vienen de las resoluciones del sistema antiguo. Se marcan como resultado de la
gestión (pestaña "Situación"), igual que las de la migración 0023, y cada una
deja su tipo de gestión de sistema en el historial.

Revisión: 0027 (después de 0026, pendiente GGCC)
"""

from alembic import op
from sqlalchemy import text

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None

# Debe calzar con app/resolucion.py: SITUACIONES.
ANTES = ("reclamo", "solo_gastos", "suspendida_cliente", "pago_por_confirmar",
         "fallecido", "sin_contacto", "otra")
NUEVAS = ("quiebra", "inubicable", "antieconomico")

TIPOS_GESTION = [
    ("Deudor en quiebra", "situacion_quiebra", "negativo"),
    ("Inubicable", "situacion_inubicable", "negativo"),
    ("Antieconómico demandar", "situacion_antieconomico", "otro"),
]


def _check(situaciones) -> None:
    lista = ", ".join(f"'{s}'" for s in situaciones)
    op.execute("ALTER TABLE cobranzas DROP CONSTRAINT ck_cobranzas_situacion")
    op.execute(f"""
        ALTER TABLE cobranzas ADD CONSTRAINT ck_cobranzas_situacion
            CHECK (situacion IS NULL OR situacion IN ({lista}))
    """)


def upgrade() -> None:
    _check(ANTES + NUEVAS)
    bind = op.get_bind()
    for nombre, codigo, categoria in TIPOS_GESTION:
        bind.execute(text("""
            INSERT INTO tipos_gestion (nombre, codigo, categoria)
            SELECT :n, :c, :cat
            WHERE NOT EXISTS (SELECT 1 FROM tipos_gestion
                              WHERE organizacion_id IS NULL AND (codigo = :c OR nombre = :n))
        """), {"n": nombre, "c": codigo, "cat": categoria})


def downgrade() -> None:
    # Las cobranzas marcadas con una situación nueva quedan como "otra" (con su nota).
    op.execute(f"""
        UPDATE cobranzas SET situacion = 'otra'
        WHERE situacion IN ({", ".join(f"'{s}'" for s in NUEVAS)})
    """)
    _check(ANTES)
