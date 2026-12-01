"""La fecha de un pago se puede corregir (ingresado en diciembre, pagado en noviembre).

Los pagos siguen siendo inmutables en todo lo demás: el trigger acepta,
además de la anulación, un UPDATE de un pago vigente que cambie SOLO
`fecha_pago`. El cambio queda como gestión ("FECHA DE PAGO CORREGIDA").

Revisión: 0018
"""

from alembic import op

from migraciones.utilidades import ROL_APP

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def _funcion(con_fecha: bool) -> str:
    fecha = """
            IF TG_OP = 'UPDATE' AND OLD.anulado_at IS NULL AND NEW.anulado_at IS NULL
               AND NEW.fecha_pago IS NOT NULL
               AND (to_jsonb(NEW) - 'fecha_pago') = (to_jsonb(OLD) - 'fecha_pago') THEN
                RETURN NEW;
            END IF;""" if con_fecha else ""
    return f"""
        CREATE OR REPLACE FUNCTION pagos_solo_anulacion() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            -- Se permite: anular un pago vigente, una vez{', o corregir su fecha' if con_fecha else ''}.
            IF TG_OP = 'UPDATE' AND OLD.anulado_at IS NULL AND NEW.anulado_at IS NOT NULL
               AND (to_jsonb(NEW) - 'anulado_at' - 'anulado_por' - 'motivo_anulacion')
                 = (to_jsonb(OLD) - 'anulado_at' - 'anulado_por' - 'motivo_anulacion') THEN
                RETURN NEW;
            END IF;{fecha}
            RAISE EXCEPTION 'Los pagos son inmutables: un pago mal ingresado se anula, no se edita ni se borra'
                USING ERRCODE = 'insufficient_privilege';
        END $$
    """


def upgrade() -> None:
    op.execute(_funcion(True))
    op.execute(f"GRANT UPDATE (fecha_pago) ON pagos TO {ROL_APP}")


def downgrade() -> None:
    op.execute(f"REVOKE UPDATE (fecha_pago) ON pagos FROM {ROL_APP}")
    op.execute(_funcion(False))
