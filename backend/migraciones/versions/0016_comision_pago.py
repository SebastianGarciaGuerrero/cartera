"""Comisión del pago en línea (Flow) como un monto más del desglose del pago.

La clínica informa cinco montos por pago: total recibido, capital,
honorarios, interés y comisión Flow (cuando se paga con link de pago).
Hasta ahora la comisión iba sumada a "gastos"; queda en su propia columna.
"""

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE pagos ADD COLUMN comision NUMERIC(15, 2) NOT NULL DEFAULT 0")


def downgrade() -> None:
    op.execute("ALTER TABLE pagos DROP COLUMN comision")
