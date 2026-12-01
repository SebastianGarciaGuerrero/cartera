"""Gestiones editables con historial de versiones (como "editado" en WhatsApp).

Hasta ahora una gestión no se podía tocar. Desde aquí se puede corregir su
fecha, tipo, texto y próximo contacto, pero NADA se pierde: la base guarda
la versión anterior en `gestiones_versiones` antes de aceptar el cambio.

  - `gestiones`: `ediciones` (cuántas veces se editó), `editada_at` y
    `editada_por` (la última edición).
  - `gestiones_versiones`: cada versión reemplazada, con quién la escribió
    y quién la reemplazó. Inmutable (solo se agregan filas).
  - El trigger de inmutabilidad de `gestiones` pasa a `gestiones_solo_edicion`:
    un UPDATE se acepta solo si cambia esos cuatro campos, trae quién edita
    y suma una edición; la versión anterior se guarda ahí mismo, en la base
    (no depende de que la app se acuerde). Borrar sigue prohibido, y quién la
    registró, su cobranza y si fue masiva no cambian nunca.
  - `cartera_app` recibe UPDATE solo en esas columnas.

Revisión: 0017
"""

from alembic import op

from migraciones.utilidades import ROL_APP, proteger_tabla_tenant

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

EDITABLES = ("fecha_gestion", "tipo_id", "descripcion", "fecha_proximo_contacto")
CONTROL = ("editada_at", "editada_por", "ediciones")


def upgrade() -> None:
    op.execute("""
        ALTER TABLE gestiones
            ADD COLUMN ediciones   INTEGER     NOT NULL DEFAULT 0,
            ADD COLUMN editada_at  TIMESTAMPTZ,
            ADD COLUMN editada_por UUID,
            ADD CONSTRAINT fk_gestiones_editada_por FOREIGN KEY (organizacion_id, editada_por)
                REFERENCES usuarios (organizacion_id, id)
    """)
    # Destino de la FK compuesta de las versiones.
    op.execute("ALTER TABLE gestiones ADD CONSTRAINT uq_gestiones_org_id UNIQUE (organizacion_id, id)")

    op.execute("""
        CREATE TABLE gestiones_versiones (
            id                     UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
            organizacion_id        UUID         NOT NULL REFERENCES organizaciones(id),
            gestion_id             UUID         NOT NULL,
            version                INTEGER      NOT NULL,   -- 0 = la original
            fecha_gestion          TIMESTAMPTZ  NOT NULL,
            tipo_id                INTEGER      REFERENCES tipos_gestion(id),
            descripcion            TEXT         NOT NULL,
            fecha_proximo_contacto DATE,
            editada_por            UUID,                    -- quién escribió esta versión (NULL = la original)
            editada_at             TIMESTAMPTZ,
            reemplazada_por        UUID         NOT NULL,   -- quién la cambió por la siguiente
            reemplazada_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            CONSTRAINT fk_versiones_gestion FOREIGN KEY (organizacion_id, gestion_id)
                REFERENCES gestiones (organizacion_id, id),
            CONSTRAINT fk_versiones_editada_por FOREIGN KEY (organizacion_id, editada_por)
                REFERENCES usuarios (organizacion_id, id),
            CONSTRAINT fk_versiones_reemplazada_por FOREIGN KEY (organizacion_id, reemplazada_por)
                REFERENCES usuarios (organizacion_id, id),
            CONSTRAINT uq_gestion_version UNIQUE (gestion_id, version)
        )
    """)
    op.execute("CREATE INDEX idx_gestiones_versiones ON gestiones_versiones (organizacion_id, gestion_id, version)")
    proteger_tabla_tenant("gestiones_versiones", permisos="SELECT, INSERT")
    op.execute("""
        CREATE TRIGGER trg_gestiones_versiones_inmutable
            BEFORE UPDATE OR DELETE ON gestiones_versiones
            FOR EACH ROW EXECUTE FUNCTION impedir_modificacion()
    """)

    sin = "".join(f" - '{c}'" for c in EDITABLES + CONTROL)
    op.execute(f"""
        CREATE FUNCTION gestiones_solo_edicion() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            -- Lo único que se permite: editar fecha, tipo, texto o próximo
            -- contacto, diciendo quién edita y guardando la versión anterior.
            IF TG_OP = 'UPDATE'
               AND NEW.editada_por IS NOT NULL
               AND NEW.ediciones = OLD.ediciones + 1
               AND (to_jsonb(NEW){sin}) = (to_jsonb(OLD){sin}) THEN
                INSERT INTO gestiones_versiones
                    (organizacion_id, gestion_id, version, fecha_gestion, tipo_id, descripcion,
                     fecha_proximo_contacto, editada_por, editada_at, reemplazada_por)
                VALUES
                    (OLD.organizacion_id, OLD.id, OLD.ediciones, OLD.fecha_gestion, OLD.tipo_id, OLD.descripcion,
                     OLD.fecha_proximo_contacto, OLD.editada_por, OLD.editada_at, NEW.editada_por);
                NEW.editada_at := NOW();
                RETURN NEW;
            END IF;
            RAISE EXCEPTION 'Las gestiones son inmutables: solo se editan guardando la versión anterior, y no se borran'
                USING ERRCODE = 'insufficient_privilege';
        END $$
    """)
    op.execute("DROP TRIGGER IF EXISTS trg_gestiones_inmutable ON gestiones")
    op.execute("""
        CREATE TRIGGER trg_gestiones_inmutable BEFORE UPDATE OR DELETE ON gestiones
            FOR EACH ROW EXECUTE FUNCTION gestiones_solo_edicion()
    """)
    op.execute(f"GRANT UPDATE ({', '.join(EDITABLES + CONTROL)}) ON gestiones TO {ROL_APP}")


def downgrade() -> None:
    op.execute(f"REVOKE UPDATE ({', '.join(EDITABLES + CONTROL)}) ON gestiones FROM {ROL_APP}")
    op.execute("DROP TRIGGER IF EXISTS trg_gestiones_inmutable ON gestiones")
    op.execute("""
        CREATE TRIGGER trg_gestiones_inmutable BEFORE UPDATE OR DELETE ON gestiones
            FOR EACH ROW EXECUTE FUNCTION impedir_modificacion()
    """)
    op.execute("DROP FUNCTION IF EXISTS gestiones_solo_edicion()")
    op.execute("DROP TABLE IF EXISTS gestiones_versiones")
    op.execute("ALTER TABLE gestiones DROP CONSTRAINT IF EXISTS uq_gestiones_org_id")
    op.execute("""
        ALTER TABLE gestiones
            DROP CONSTRAINT IF EXISTS fk_gestiones_editada_por,
            DROP COLUMN IF EXISTS editada_por,
            DROP COLUMN IF EXISTS editada_at,
            DROP COLUMN IF EXISTS ediciones
    """)
