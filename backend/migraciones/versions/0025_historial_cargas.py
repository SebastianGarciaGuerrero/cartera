"""Historial de cargas masivas: el administrador ve todas y deshace una completa.

  - `cobranzas.carga_id`, `acuerdos_pago.carga_id`, `pagos.carga_id`: el
    trabajo de carga que creó la fila (como `gestiones.carga_id`, 0019). Las
    cargas anteriores se reconocen por quién y cuándo se subieron (cada carga
    es una sola transacción).
  - Acuerdo `anulado`: el que entró por una carga que se deshizo (sus pagos
    quedan anulados, nada se borra).
  - Cobranza eliminada con motivo `carga_deshecha`: queda en la base, pero su
    ID cliente se libera para volver a subir la planilla corregida.

Revisión: 0025
"""

from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None

ESTADOS = ("vigente", "cumplido", "incumplido", "renegociado", "corregido")

# Filas creadas mientras corría la carga (la transacción de la carga empieza
# después de crear el trabajo y termina antes de marcarlo terminado).
VENTANA = """
    t.organizacion_id = x.organizacion_id
    AND t.estado = 'terminado'
    AND x.carga_id IS NULL
    AND x.created_at >= t.created_at
    AND x.created_at <= COALESCE(t.terminado_at, t.created_at + INTERVAL '2 hours') + INTERVAL '1 minute'
"""


def _estados_acuerdo(estados: tuple) -> None:
    lista = ", ".join(f"'{e}'" for e in estados)
    op.execute(f"""
        ALTER TABLE acuerdos_pago
            DROP CONSTRAINT ck_acuerdos_estado,
            ADD CONSTRAINT ck_acuerdos_estado CHECK (estado IN ({lista}))
    """)


def _indice_id_externo(liberar_deshechas: bool) -> None:
    op.execute("DROP INDEX IF EXISTS uq_cobranza_id_externo")
    extra = " AND motivo_cierre IS DISTINCT FROM 'carga_deshecha'" if liberar_deshechas else ""
    op.execute(f"""
        CREATE UNIQUE INDEX uq_cobranza_id_externo
            ON cobranzas (cliente_id, filial_id, id_externo) NULLS NOT DISTINCT
            WHERE id_externo IS NOT NULL{extra}
    """)


def upgrade() -> None:
    for tabla, indice in (("cobranzas", "idx_cobranzas_carga"), ("acuerdos_pago", "idx_acuerdos_carga"),
                          ("pagos", "idx_pagos_carga")):
        op.execute(f"ALTER TABLE {tabla} ADD COLUMN carga_id UUID")
        op.execute(f"CREATE INDEX {indice} ON {tabla} (organizacion_id, carga_id) WHERE carga_id IS NOT NULL")

    # Cobranzas de cargas anteriores: su alta quedó en la auditoría a nombre de quien subió la planilla.
    op.execute(f"""
        UPDATE cobranzas x SET carga_id = t.id
        FROM trabajos t
        WHERE t.tipo = 'carga_cobranzas' AND {VENTANA}
          AND EXISTS (SELECT 1 FROM audit_log a
                      WHERE a.tabla = 'cobranzas' AND a.accion = 'INSERT'
                        AND a.registro_id = x.id::text AND a.usuario_id = t.creado_por)
    """)
    # Acuerdos y pagos guardan quién los registró.
    op.execute(f"""
        UPDATE acuerdos_pago x SET carga_id = t.id
        FROM trabajos t
        WHERE t.tipo = 'carga_acuerdos' AND {VENTANA} AND x.usuario_id = t.creado_por
    """)
    op.execute("ALTER TABLE pagos DISABLE TRIGGER trg_pagos_inmutable")
    op.execute(f"""
        UPDATE pagos x SET carga_id = t.id
        FROM trabajos t
        WHERE t.tipo = 'carga_acuerdos' AND {VENTANA} AND x.usuario_id = t.creado_por
    """)
    op.execute("ALTER TABLE pagos ENABLE TRIGGER trg_pagos_inmutable")

    _estados_acuerdo(ESTADOS + ("anulado",))
    _indice_id_externo(True)


def downgrade() -> None:
    _indice_id_externo(False)
    op.execute("UPDATE acuerdos_pago SET estado = 'incumplido' WHERE estado = 'anulado'")
    _estados_acuerdo(ESTADOS)
    for tabla in ("cobranzas", "acuerdos_pago", "pagos"):
        op.execute(f"ALTER TABLE {tabla} DROP COLUMN IF EXISTS carga_id")
