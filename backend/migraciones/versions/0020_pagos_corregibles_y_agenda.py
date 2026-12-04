"""Pagos corregibles con historial, vínculo pago-gestión y agenda con check.

  - `gestiones.pago_id`: el pago que dejó esa gestión. Permite mostrarla como
    anulada y corregir el pago desde ahí. Las anteriores se reconocen porque
    el pago y su gestión se guardan en la misma transacción (mismo created_at).
  - Un pago vigente se puede corregir (monto, desglose, fecha, forma,
    comprobante, comentario) diciendo quién: la base guarda la versión
    anterior en `pagos_versiones`. Su cobranza, su cuota y quién lo registró
    no cambian; no se borra, y uno anulado no se toca.
  - `agenda_hechos`: lo que se marcó como hecho en la agenda (los
    recordatorios ya tienen su propio estado).

Revisión: 0020
"""

from alembic import op

from migraciones.utilidades import ROL_APP, proteger_tabla_tenant

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

EDITABLES = ("fecha_pago", "monto", "capital", "honorarios", "intereses", "gastos_judiciales", "comision",
             "forma_pago", "numero_comprobante", "observaciones")
CONTROL = ("ediciones", "editado_at", "editado_por")


def _funcion(con_edicion: bool) -> str:
    sin = "".join(f" - '{c}'" for c in EDITABLES + CONTROL)
    edicion = f"""
            IF TG_OP = 'UPDATE' AND OLD.anulado_at IS NULL AND NEW.anulado_at IS NULL
               AND NEW.editado_por IS NOT NULL AND NEW.ediciones = OLD.ediciones + 1
               AND (to_jsonb(NEW){sin}) = (to_jsonb(OLD){sin}) THEN
                INSERT INTO pagos_versiones (organizacion_id, pago_id, version, datos, reemplazada_por)
                VALUES (OLD.organizacion_id, OLD.id, OLD.ediciones, to_jsonb(OLD), NEW.editado_por);
                NEW.editado_at := NOW();
                RETURN NEW;
            END IF;""" if con_edicion else ""
    return f"""
        CREATE OR REPLACE FUNCTION pagos_solo_anulacion() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            -- Se permite: anular un pago vigente, una vez; corregir su fecha;
            -- o corregirlo diciendo quién, guardando la versión anterior.
            IF TG_OP = 'UPDATE' AND OLD.anulado_at IS NULL AND NEW.anulado_at IS NOT NULL
               AND (to_jsonb(NEW) - 'anulado_at' - 'anulado_por' - 'motivo_anulacion')
                 = (to_jsonb(OLD) - 'anulado_at' - 'anulado_por' - 'motivo_anulacion') THEN
                RETURN NEW;
            END IF;
            IF TG_OP = 'UPDATE' AND OLD.anulado_at IS NULL AND NEW.anulado_at IS NULL
               AND NEW.fecha_pago IS NOT NULL
               AND (to_jsonb(NEW) - 'fecha_pago') = (to_jsonb(OLD) - 'fecha_pago') THEN
                RETURN NEW;
            END IF;{edicion}
            RAISE EXCEPTION 'Los pagos son inmutables: se corrigen guardando la versión anterior o se anulan, no se borran'
                USING ERRCODE = 'insufficient_privilege';
        END $$
    """


def upgrade() -> None:
    op.execute("ALTER TABLE pagos ADD CONSTRAINT uq_pagos_org_id UNIQUE (organizacion_id, id)")
    op.execute("""
        ALTER TABLE pagos
            ADD COLUMN ediciones   INTEGER NOT NULL DEFAULT 0,
            ADD COLUMN editado_at  TIMESTAMPTZ,
            ADD COLUMN editado_por UUID,
            ADD CONSTRAINT fk_pagos_editado_por FOREIGN KEY (organizacion_id, editado_por)
                REFERENCES usuarios (organizacion_id, id)
    """)
    op.execute("""
        CREATE TABLE pagos_versiones (
            id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
            organizacion_id UUID        NOT NULL REFERENCES organizaciones(id),
            pago_id         UUID        NOT NULL,
            version         INTEGER     NOT NULL,   -- 0 = como se registró
            datos           JSONB       NOT NULL,
            reemplazada_por UUID        NOT NULL,
            reemplazada_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT fk_pagos_versiones_pago FOREIGN KEY (organizacion_id, pago_id)
                REFERENCES pagos (organizacion_id, id),
            CONSTRAINT fk_pagos_versiones_usuario FOREIGN KEY (organizacion_id, reemplazada_por)
                REFERENCES usuarios (organizacion_id, id),
            CONSTRAINT uq_pago_version UNIQUE (pago_id, version)
        )
    """)
    proteger_tabla_tenant("pagos_versiones", permisos="SELECT, INSERT")
    op.execute("""
        CREATE TRIGGER trg_pagos_versiones_inmutable BEFORE UPDATE OR DELETE ON pagos_versiones
            FOR EACH ROW EXECUTE FUNCTION impedir_modificacion()
    """)
    op.execute(_funcion(True))
    op.execute(f"GRANT UPDATE ({', '.join(EDITABLES + CONTROL)}) ON pagos TO {ROL_APP}")

    # ------------------------------------------------ la gestión sabe de qué pago es
    op.execute("""
        ALTER TABLE gestiones ADD COLUMN pago_id UUID,
            ADD CONSTRAINT fk_gestiones_pago FOREIGN KEY (organizacion_id, pago_id)
                REFERENCES pagos (organizacion_id, id)
    """)
    op.execute("CREATE INDEX idx_gestiones_pago ON gestiones (organizacion_id, pago_id) WHERE pago_id IS NOT NULL")
    op.execute("ALTER TABLE gestiones DISABLE TRIGGER trg_gestiones_inmutable")
    op.execute("""
        UPDATE gestiones g SET pago_id = p.id
        FROM pagos p, tipos_gestion t
        WHERE t.id = g.tipo_id AND t.codigo = 'abono' AND t.organizacion_id IS NULL
          AND p.organizacion_id = g.organizacion_id AND p.cobranza_id = g.cobranza_id
          AND p.created_at = g.created_at
    """)
    op.execute("ALTER TABLE gestiones ENABLE TRIGGER trg_gestiones_inmutable")

    # ------------------------------------------------ agenda: hecho
    op.execute("""
        CREATE TABLE agenda_hechos (
            id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
            organizacion_id UUID         NOT NULL REFERENCES organizaciones(id),
            clave           VARCHAR(120) NOT NULL,   -- qué ítem: 'cuota:<id>', 'contacto:<gestión>'…
            hecho           BOOLEAN      NOT NULL DEFAULT TRUE,
            usuario_id      UUID         NOT NULL,   -- quién lo marcó
            updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            CONSTRAINT fk_agenda_hechos_usuario FOREIGN KEY (organizacion_id, usuario_id)
                REFERENCES usuarios (organizacion_id, id),
            CONSTRAINT uq_agenda_hechos UNIQUE (organizacion_id, clave)
        )
    """)
    proteger_tabla_tenant("agenda_hechos")


def downgrade() -> None:
    op.execute("DROP TABLE agenda_hechos")
    op.execute("ALTER TABLE gestiones DROP COLUMN pago_id")
    op.execute(f"REVOKE UPDATE ({', '.join(EDITABLES + CONTROL)}) ON pagos FROM {ROL_APP}")
    op.execute(f"GRANT UPDATE (fecha_pago) ON pagos TO {ROL_APP}")
    op.execute(_funcion(False))
    op.execute("DROP TABLE pagos_versiones")
    op.execute("ALTER TABLE pagos DROP COLUMN ediciones, DROP COLUMN editado_at, DROP COLUMN editado_por")
    op.execute("ALTER TABLE pagos DROP CONSTRAINT uq_pagos_org_id")
