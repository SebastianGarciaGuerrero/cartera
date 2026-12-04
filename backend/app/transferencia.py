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

Se puede limitar a un período: cuenta el día en que se REGISTRÓ (created_at, en
hora de Chile), no la fecha de la gestión: lo que importa es qué días se
trabajó con la cuenta equivocada.
"""

from datetime import date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.indicadores import ZONA_CHILE
from app.models.audit import AuditLog

ESPERA_BLOQUEO = "20s"

# (tabla, condición extra, nombre en pantalla)
TABLAS = [
    ("gestiones", "AND NOT es_masivo", "gestiones"),
    ("acuerdos_pago", "", "acuerdos"),
    ("pagos", "", "pagos"),
    ("recordatorios", "", "recordatorios"),
]


def _periodo(desde: date | None, hasta: date | None) -> tuple[str, dict]:
    """Condición SQL y parámetros del período (ambos días incluidos)."""
    sql, params = "", {}
    if desde:
        sql += " AND created_at >= :desde"
        params["desde"] = datetime.combine(desde, time.min, tzinfo=ZONA_CHILE)
    if hasta:
        sql += " AND created_at < :hasta"
        params["hasta"] = datetime.combine(hasta + timedelta(days=1), time.min, tzinfo=ZONA_CHILE)
    return sql, params


def conteos(db: Session, organizacion_id: UUID, origen_id: UUID,
            desde: date | None = None, hasta: date | None = None) -> dict:
    """Lo que se pasaría (y las gestiones masivas, que se quedan)."""
    periodo, fechas = _periodo(desde, hasta)
    params = {"org": organizacion_id, "u": origen_id, **fechas}
    resultado = {
        nombre: db.execute(text(f"SELECT count(*) FROM {tabla} WHERE organizacion_id = :org "
                                f"AND usuario_id = :u {extra}{periodo}"), params).scalar()
        for tabla, extra, nombre in TABLAS
    }
    resultado["masivas_se_quedan"] = db.execute(text(
        f"SELECT count(*) FROM gestiones WHERE organizacion_id = :org AND usuario_id = :u AND es_masivo{periodo}"),
        params).scalar()
    return resultado


def transferir(db: Session, organizacion_id: UUID, origen_id: UUID, destino_id: UUID,
               hecho_por: UUID, ip: str | None = None,
               desde: date | None = None, hasta: date | None = None) -> dict:
    """db: sesión en modo sistema (dueño de las tablas). No hace commit."""
    periodo, fechas = _periodo(desde, hasta)
    params = {"org": organizacion_id, "u": origen_id, "d": destino_id, **fechas}
    db.execute(text(f"SET LOCAL lock_timeout = '{ESPERA_BLOQUEO}'"))
    con_triggers = {r[0] for r in db.execute(text(
        "SELECT DISTINCT tgrelid::regclass::text FROM pg_trigger WHERE NOT tgisinternal"))}
    apagar = [t for t, _, _ in TABLAS if t in con_triggers]
    for tabla in apagar:
        db.execute(text(f"ALTER TABLE public.{tabla} DISABLE TRIGGER USER"))
    pasados = {}
    for tabla, extra, nombre in TABLAS:
        pasados[nombre] = db.execute(text(
            f"UPDATE {tabla} SET usuario_id = :d WHERE organizacion_id = :org AND usuario_id = :u {extra}{periodo}"),
            params).rowcount
    for tabla in apagar:
        db.execute(text(f"ALTER TABLE public.{tabla} ENABLE TRIGGER USER"))
    db.add(AuditLog(organizacion_id=organizacion_id, usuario_id=hecho_por, accion="UPDATE", tabla="usuarios",
                    registro_id=str(origen_id), datos_anteriores={"usuario_id": str(origen_id)},
                    datos_nuevos={"transferido_a": str(destino_id), "transferencia": pasados,
                                  "desde": desde.isoformat() if desde else None,
                                  "hasta": hasta.isoformat() if hasta else None}, ip_origen=ip))
    return pasados
