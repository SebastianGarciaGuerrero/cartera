"""Acuerdos: renegociar sin perder el hilo, y sus etapas hasta quedar en marcha.

  - `acuerdos_pago.reemplazado_por` / `motivo_termino`: al renegociar, el
    acuerdo anterior queda sin efecto, sabe cuál lo reemplazó y por qué. Se
    hace en la misma transacción que crea el nuevo.
  - `gestiones.acuerdo_id`: el acuerdo que dejó esa gestión (para verla sin
    efecto si se renegoció). Las anteriores se reconocen porque el acuerdo y
    su gestión se guardan en la misma transacción (mismo created_at).
  - `acuerdos_pago.etapas`: enviado y aceptado por el cliente, tarjeta
    enrolada, notaría, entregado legalizado, en marcha ({código: {estado,
    fecha, por}}; lo que no está, pendiente).

Revisión: 0021
"""

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE acuerdos_pago
            ADD COLUMN motivo_termino  TEXT,
            ADD COLUMN reemplazado_por UUID,
            ADD COLUMN etapas          JSONB NOT NULL DEFAULT '{}'::jsonb,
            ADD CONSTRAINT fk_acuerdos_reemplazado_por FOREIGN KEY (organizacion_id, reemplazado_por)
                REFERENCES acuerdos_pago (organizacion_id, id),
            ADD CONSTRAINT ck_acuerdos_reemplazado CHECK (
                reemplazado_por IS NULL OR (estado = 'renegociado' AND reemplazado_por <> id))
    """)
    op.execute("""
        ALTER TABLE gestiones ADD COLUMN acuerdo_id UUID,
            ADD CONSTRAINT fk_gestiones_acuerdo FOREIGN KEY (organizacion_id, acuerdo_id)
                REFERENCES acuerdos_pago (organizacion_id, id)
    """)
    op.execute("ALTER TABLE gestiones DISABLE TRIGGER trg_gestiones_inmutable")
    op.execute("""
        UPDATE gestiones g SET acuerdo_id = a.id
        FROM acuerdos_pago a, tipos_gestion t
        WHERE t.id = g.tipo_id AND t.codigo = 'acuerdo' AND t.organizacion_id IS NULL
          AND a.organizacion_id = g.organizacion_id AND a.cobranza_id = g.cobranza_id
          AND a.created_at = g.created_at
    """)
    op.execute("ALTER TABLE gestiones ENABLE TRIGGER trg_gestiones_inmutable")


def downgrade() -> None:
    op.execute("ALTER TABLE gestiones DROP COLUMN acuerdo_id")
    op.execute("ALTER TABLE acuerdos_pago DROP COLUMN etapas, DROP COLUMN reemplazado_por, DROP COLUMN motivo_termino")
