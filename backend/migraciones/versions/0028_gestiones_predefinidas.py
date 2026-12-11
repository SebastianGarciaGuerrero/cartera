"""Gestiones predefinidas por cuenta.

El menú "Gestión predefinida…" bajo "¿Qué pasó?" deja de ser fijo: cada
persona agrega, corrige y quita las suyas. La primera vez que alguien abre
el menú se le copian las de siempre (app/predefinidas.py) y desde ahí son
suyas. Quitar una no la borra: queda con activo = FALSE (la app no tiene
DELETE en ninguna tabla).

Revisión: 0028 (después de 0027, situaciones nuevas)
"""

from alembic import op

from migraciones.utilidades import proteger_tabla_tenant

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE gestiones_predefinidas (
            id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
            organizacion_id UUID         NOT NULL REFERENCES organizaciones(id),
            usuario_id      UUID         NOT NULL,   -- de quién es (cada cuenta tiene las suyas)
            grupo           VARCHAR(40)  NOT NULL,   -- título en el menú: "Contacto", "Lo que dice el deudor"…
            texto           VARCHAR(80)  NOT NULL,   -- cómo se ve en el menú
            descripcion     TEXT         NOT NULL,   -- lo que escribe en "¿Qué pasó?"
            tipo_id         INTEGER      REFERENCES tipos_gestion(id),
            dias            SMALLINT     NOT NULL DEFAULT 1 CHECK (dias BETWEEN 0 AND 60),
            orden           INTEGER      NOT NULL DEFAULT 0,
            activo          BOOLEAN      NOT NULL DEFAULT TRUE,
            created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            CONSTRAINT fk_predefinidas_usuario FOREIGN KEY (organizacion_id, usuario_id)
                REFERENCES usuarios (organizacion_id, id)
        )
    """)
    op.execute("CREATE INDEX ix_predefinidas_usuario ON gestiones_predefinidas (organizacion_id, usuario_id, orden)")
    proteger_tabla_tenant("gestiones_predefinidas")


def downgrade() -> None:
    op.execute("DROP TABLE gestiones_predefinidas")
