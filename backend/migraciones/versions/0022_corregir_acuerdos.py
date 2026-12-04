"""Corregir un acuerdo mal digitado (no es renegociar).

  - El acuerdo es el mismo: cambian sus fechas, montos y cuotas. La base
    guarda cómo estaba en `acuerdos_versiones` (acuerdo y cuotas).
  - `acuerdos_pago.version` y `gestiones.acuerdo_version`: la gestión de una
    versión anterior se ve como "ya no corre".
  - Al corregir puede haber menos cuotas: `cartera_app` puede borrar una cuota
    solo si no tiene pagos (trigger y FK de pagos).
  - Estado 'corregido': un acuerdo que se había marcado renegociado por un
    error de digitación (queda en el historial, no como renegociado).

Revisión: 0022
"""

from alembic import op

from migraciones.utilidades import ROL_APP, proteger_tabla_tenant

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE acuerdos_pago ADD COLUMN version INTEGER NOT NULL DEFAULT 0")
    op.execute("ALTER TABLE gestiones ADD COLUMN acuerdo_version INTEGER NOT NULL DEFAULT 0")
    # El CHECK de estado lo creó el esquema base sin nombre propio.
    op.execute("""
        DO $$
        DECLARE r RECORD;
        BEGIN
            FOR r IN SELECT conname FROM pg_constraint
                     WHERE conrelid = 'public.acuerdos_pago'::regclass AND contype = 'c'
                       AND pg_get_constraintdef(oid) LIKE '%incumplido%'
            LOOP
                EXECUTE format('ALTER TABLE acuerdos_pago DROP CONSTRAINT %I', r.conname);
            END LOOP;
        END $$
    """)
    op.execute("""
        ALTER TABLE acuerdos_pago
            ADD CONSTRAINT ck_acuerdos_estado CHECK (
                estado IN ('vigente', 'cumplido', 'incumplido', 'renegociado', 'corregido')),
            DROP CONSTRAINT ck_acuerdos_reemplazado,
            ADD CONSTRAINT ck_acuerdos_reemplazado CHECK (
                reemplazado_por IS NULL OR (estado IN ('renegociado', 'corregido') AND reemplazado_por <> id))
    """)
    op.execute("""
        CREATE TABLE acuerdos_versiones (
            id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
            organizacion_id UUID        NOT NULL REFERENCES organizaciones(id),
            acuerdo_id      UUID        NOT NULL,
            version         INTEGER     NOT NULL,   -- 0 = como se registró
            datos           JSONB       NOT NULL,   -- el acuerdo con sus cuotas
            motivo          TEXT        NOT NULL,   -- por qué se corrigió
            corregido_por   UUID        NOT NULL,
            corregido_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT fk_acuerdos_versiones_acuerdo FOREIGN KEY (organizacion_id, acuerdo_id)
                REFERENCES acuerdos_pago (organizacion_id, id),
            CONSTRAINT fk_acuerdos_versiones_usuario FOREIGN KEY (organizacion_id, corregido_por)
                REFERENCES usuarios (organizacion_id, id),
            CONSTRAINT uq_acuerdo_version UNIQUE (acuerdo_id, version)
        )
    """)
    proteger_tabla_tenant("acuerdos_versiones", permisos="SELECT, INSERT")
    op.execute("""
        CREATE TRIGGER trg_acuerdos_versiones_inmutable BEFORE UPDATE OR DELETE ON acuerdos_versiones
            FOR EACH ROW EXECUTE FUNCTION impedir_modificacion()
    """)
    op.execute("""
        CREATE FUNCTION cuotas_solo_sin_pagos() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF OLD.monto_pagado > 0 THEN
                RAISE EXCEPTION 'Una cuota con pagos no se borra'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
            RETURN OLD;
        END $$
    """)
    op.execute("""
        CREATE TRIGGER trg_cuotas_borrado BEFORE DELETE ON cuotas
            FOR EACH ROW EXECUTE FUNCTION cuotas_solo_sin_pagos()
    """)
    op.execute(f"GRANT DELETE ON cuotas TO {ROL_APP}")


def downgrade() -> None:
    op.execute(f"REVOKE DELETE ON cuotas FROM {ROL_APP}")
    op.execute("DROP TRIGGER trg_cuotas_borrado ON cuotas")
    op.execute("DROP FUNCTION cuotas_solo_sin_pagos()")
    op.execute("DROP TABLE acuerdos_versiones")
    op.execute("UPDATE acuerdos_pago SET estado = 'renegociado' WHERE estado = 'corregido'")
    op.execute("""
        ALTER TABLE acuerdos_pago
            DROP CONSTRAINT ck_acuerdos_reemplazado,
            ADD CONSTRAINT ck_acuerdos_reemplazado CHECK (
                reemplazado_por IS NULL OR (estado = 'renegociado' AND reemplazado_por <> id)),
            DROP CONSTRAINT ck_acuerdos_estado,
            ADD CONSTRAINT ck_acuerdos_estado CHECK (
                estado IN ('vigente', 'cumplido', 'incumplido', 'renegociado')),
            DROP COLUMN version
    """)
    op.execute("ALTER TABLE gestiones DROP COLUMN acuerdo_version")
