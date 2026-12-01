"""Deshacer una carga masiva de gestiones (o borrar una gestión cargada en bloque).

Las gestiones siguen siendo inmutables: lo escrito a mano o por el sistema
no se borra nunca. La excepción son las cargadas en bloque (`es_masivo`),
que son historial importado de otro sistema: si la planilla venía mala, el
administrador las borra (toda la carga o una por una) y se sube de nuevo.

  - `gestiones.carga_id`: el trabajo de carga que la creó. Las cargas
    anteriores a esta migración se reconocen por quién y cuándo se subieron.
  - El trigger acepta DELETE solo de gestiones masivas sin ediciones.
  - `cartera_app` recibe DELETE en `gestiones` (el trigger decide).

Revisión: 0019
"""

from alembic import op

from migraciones.utilidades import ROL_APP

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None

EDITABLES = ("fecha_gestion", "tipo_id", "descripcion", "fecha_proximo_contacto")
CONTROL = ("editada_at", "editada_por", "ediciones")


def _funcion(con_borrado: bool) -> str:
    sin = "".join(f" - '{c}'" for c in EDITABLES + CONTROL)
    borrado = """
            IF TG_OP = 'DELETE' AND OLD.es_masivo AND OLD.ediciones = 0 THEN
                RETURN OLD;
            END IF;""" if con_borrado else ""
    return f"""
        CREATE OR REPLACE FUNCTION gestiones_solo_edicion() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            -- Se permite: editar fecha, tipo, texto o próximo contacto, diciendo
            -- quién edita y guardando la versión anterior{'; y borrar una gestión cargada en bloque sin ediciones' if con_borrado else ''}.{borrado}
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
    """


def upgrade() -> None:
    op.execute("ALTER TABLE gestiones ADD COLUMN carga_id UUID")
    op.execute("CREATE INDEX idx_gestiones_carga ON gestiones (organizacion_id, carga_id) WHERE carga_id IS NOT NULL")
    # Cargas anteriores: la gestión masiva se creó mientras corría el trabajo de quien la subió.
    op.execute("ALTER TABLE gestiones DISABLE TRIGGER trg_gestiones_inmutable")
    op.execute("""
        UPDATE gestiones g SET carga_id = t.id
        FROM trabajos t
        WHERE g.es_masivo AND g.carga_id IS NULL
          AND t.tipo = 'carga_gestiones' AND t.organizacion_id = g.organizacion_id
          AND g.created_at >= t.created_at
          AND g.created_at <= COALESCE(t.terminado_at, t.created_at + INTERVAL '2 hours') + INTERVAL '1 minute'
    """)
    op.execute("ALTER TABLE gestiones ENABLE TRIGGER trg_gestiones_inmutable")
    op.execute(_funcion(True))
    op.execute(f"GRANT DELETE ON gestiones TO {ROL_APP}")


def downgrade() -> None:
    op.execute(f"REVOKE DELETE ON gestiones FROM {ROL_APP}")
    op.execute(_funcion(False))
    op.execute("DROP INDEX IF EXISTS idx_gestiones_carga")
    op.execute("ALTER TABLE gestiones DROP COLUMN IF EXISTS carga_id")
