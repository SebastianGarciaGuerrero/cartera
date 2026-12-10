"""Cancelar una carga masiva en curso.

`trabajos.estado` admite dos estados nuevos: `cancelando` (la persona pidió
cancelar; la carga se detiene en el próximo lote) y `cancelado` (se detuvo y
no guardó nada: cada carga es una sola transacción).

Revisión: 0024
"""

from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def _cambiar_check(estados: tuple) -> None:
    # El CHECK de 0015 no tiene nombre propio: se busca y se reemplaza.
    op.execute("""
        DO $$
        DECLARE r record;
        BEGIN
            FOR r IN SELECT conname FROM pg_constraint
                     WHERE conrelid = 'public.trabajos'::regclass AND contype = 'c'
                       AND pg_get_constraintdef(oid) LIKE '%estado%'
            LOOP
                EXECUTE format('ALTER TABLE public.trabajos DROP CONSTRAINT %I', r.conname);
            END LOOP;
        END $$;
    """)
    lista = ", ".join(f"'{e}'" for e in estados)
    op.execute(f"ALTER TABLE trabajos ADD CONSTRAINT ck_trabajos_estado CHECK (estado IN ({lista}))")


def upgrade() -> None:
    _cambiar_check(("en_cola", "procesando", "cancelando", "terminado", "cancelado", "error"))


def downgrade() -> None:
    op.execute("UPDATE trabajos SET estado = 'error' WHERE estado IN ('cancelando', 'cancelado')")
    _cambiar_check(("en_cola", "procesando", "terminado", "error"))
