"""Pendiente GGCC: nombre corto de la situación "solo gastos de cobranza".

La situación `solo_gastos` pasa a llamarse "Pendiente GGCC" (gastos de
cobranza) en el tipo de gestión de sistema que deja en el historial. Las
gestiones ya registradas no cambian: apuntan al tipo por su id.

Revisión: 0026 (después de 0025, historial de cargas)
"""

from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        UPDATE tipos_gestion SET nombre = 'Pendiente GGCC'
        WHERE organizacion_id IS NULL AND codigo = 'situacion_solo_gastos'
    """)


def downgrade() -> None:
    op.execute("""
        UPDATE tipos_gestion SET nombre = 'Pendiente solo gastos de cobranza'
        WHERE organizacion_id IS NULL AND codigo = 'situacion_solo_gastos'
    """)
