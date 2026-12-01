"""
Pasar el trabajo de una cuenta a otra: las gestiones registradas una a una
(las masivas se quedan donde están), los acuerdos, los pagos y los
recordatorios. Para cuando alguien trabajó con una cuenta que no era la suya
(ej. con la del administrador antes de tener la propia).

Las gestiones y los pagos no se pueden cambiar de dueño desde la app (la
base lo impide): esto corre como dueño de las tablas, con sus triggers
apagados SOLO en esta transacción, igual que "Pasar a producción"
(app/produccion.py). No cambia nada más: fechas, textos y montos quedan igual
y la gestión no se marca como editada. Deja constancia en la auditoría.
"""

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.models.audit import AuditLog

ESPERA_BLOQUEO = "20s"

# (tabla, condición extra, nombre en pantalla)
TABLAS = [
    ("gestiones", "AND NOT es_masivo", "gestiones"),
    ("acuerdos_pago", "", "acuerdos"),
    ("pagos", "", "pagos"),
    ("recordatorios", "", "recordatorios"),
]


def conteos(db: Session, organizacion_id: UUID, origen_id: UUID) -> dict:
    """Lo que se pasaría (y las gestiones masivas, que se quedan)."""
    params = {"org": organizacion_id, "u": origen_id}
    resultado = {
        nombre: db.execute(text(f"SELECT count(*) FROM {tabla} WHERE organizacion_id = :org "
                                f"AND usuario_id = :u {extra}"), params).scalar()
        for tabla, extra, nombre in TABLAS
    }
    resultado["masivas_se_quedan"] = db.execute(text(
        "SELECT count(*) FROM gestiones WHERE organizacion_id = :org AND usuario_id = :u AND es_masivo"),
        params).scalar()
    return resultado


def transferir(db: Session, organizacion_id: UUID, origen_id: UUID, destino_id: UUID,
               hecho_por: UUID, ip: str | None = None) -> dict:
    """db: sesión en modo sistema (dueño de las tablas). No hace commit."""
    params = {"org": organizacion_id, "u": origen_id, "d": destino_id}
    db.execute(text(f"SET LOCAL lock_timeout = '{ESPERA_BLOQUEO}'"))
    con_triggers = {r[0] for r in db.execute(text(
        "SELECT DISTINCT tgrelid::regclass::text FROM pg_trigger WHERE NOT tgisinternal"))}
    apagar = [t for t, _, _ in TABLAS if t in con_triggers]
    for tabla in apagar:
        db.execute(text(f"ALTER TABLE public.{tabla} DISABLE TRIGGER USER"))
    pasados = {}
    for tabla, extra, nombre in TABLAS:
        pasados[nombre] = db.execute(text(
            f"UPDATE {tabla} SET usuario_id = :d WHERE organizacion_id = :org AND usuario_id = :u {extra}"),
            params).rowcount
    for tabla in apagar:
        db.execute(text(f"ALTER TABLE public.{tabla} ENABLE TRIGGER USER"))
    db.add(AuditLog(organizacion_id=organizacion_id, usuario_id=hecho_por, accion="UPDATE", tabla="usuarios",
                    registro_id=str(origen_id), datos_anteriores={"usuario_id": str(origen_id)},
                    datos_nuevos={"transferido_a": str(destino_id), "transferencia": pasados}, ip_origen=ip))
    return pasados
