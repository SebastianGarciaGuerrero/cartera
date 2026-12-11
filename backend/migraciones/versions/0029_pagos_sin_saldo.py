"""Pagos que no mueven el saldo (cobranzas ya cerradas como pagadas).

Una cobranza que entró por la carga masiva como "Deuda saldada" queda pagada
con saldo 0 y sin ningún pago: el recupero de la plataforma no la ve. Para
pasar después esos pagos (carga masiva de pagos, app/carga_pagos.py) el pago
se registra con `descuenta_saldo = FALSE`: entra al recupero en su fecha,
pero no cambia el saldo ni el estado de la cobranza. Por eso, si se anula o
se corrige, tampoco devuelve capital al saldo ni reabre la cobranza.

Todos los pagos que ya existen descuentan el saldo (DEFAULT TRUE). La columna
no se edita nunca: el trigger de pagos (0020) compara el resto de la fila, y
`cartera_app` no tiene UPDATE sobre ella.

Revisión: 0029 (después de 0028, gestiones predefinidas)
"""

from alembic import op

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE pagos ADD COLUMN descuenta_saldo BOOLEAN NOT NULL DEFAULT TRUE")


def downgrade() -> None:
    op.execute("ALTER TABLE pagos DROP COLUMN descuenta_saldo")
