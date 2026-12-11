"""
Operaciones de negocio que se usan desde más de un endpoint: crear un
acuerdo de pago y registrar un pago, cada una con su gestión automática.

Las usan las pantallas de siempre (POST /api/acuerdos, POST /api/pagos) y la
gestión en un paso (POST /api/gestiones/completa). No hacen commit: quien
llama confirma todo junto, así una gestión con acuerdo se guarda entera o
no se guarda.
"""

import calendar
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import List, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.indicadores import ZONA_CHILE, hoy_chile
from app.models.acuerdo import AcuerdoPago, AcuerdoVersion, Cuota
from app.models.cobranza import Cobranza
from app.models.gestion import Gestion, TipoGestion, tipo_de_sistema
from app.models.pago import Pago
from app.models.usuario import Usuario
from app.schemas.acuerdo import AcuerdoCreate, CorreccionAcuerdo
from app.schemas.pago import PagoCreate


def clp(valor) -> str:
    """$1.234.567"""
    return "$" + f"{int(valor):,}".replace(",", ".")


def con_nota(texto: str, nota: Optional[str] = None, canal: Optional[TipoGestion] = None) -> str:
    """Texto automático + por dónde fue el contacto + el comentario de la persona."""
    partes = [texto]
    if canal is not None:
        partes.append(f"Vía: {canal.nombre}.")
    if nota and nota.strip():
        partes.append(nota.strip())
    return "\n".join(partes)


def gestion_automatica(db: Session, cobranza_id, usuario_id, codigo_tipo: str, descripcion: str,
                       fecha_proximo_contacto: Optional[date] = None,
                       fecha_gestion: Optional[datetime] = None) -> Gestion:
    """Registra una gestión automática (acuerdo, abono, pagado...) en el historial."""
    tipo = tipo_de_sistema(db, codigo_tipo)
    gestion = Gestion(
        cobranza_id=cobranza_id,
        usuario_id=usuario_id,
        tipo_id=tipo.id if tipo else None,
        descripcion=descripcion,
        fecha_proximo_contacto=fecha_proximo_contacto,
    )
    if fecha_gestion is not None:
        gestion.fecha_gestion = fecha_gestion
    db.add(gestion)
    return gestion


def validar_fecha_acuerdo(fecha: Optional[date]) -> None:
    """Un acuerdo puede ser antiguo (se registra después), pero no del futuro."""
    if fecha is not None and fecha > hoy_chile():
        raise HTTPException(status_code=422, detail="La fecha del acuerdo no puede ser futura.")


def momento_del_acuerdo(fecha: Optional[date]) -> Optional[datetime]:
    """
    Acuerdo antiguo: su gestión va en el historial el día en que se hizo (a la
    hora de ahora, para no mover el orden del día). Hoy o sin fecha: None (ahora).
    """
    if fecha is None or fecha >= hoy_chile():
        return None
    return datetime.combine(fecha, datetime.now(ZONA_CHILE).time().replace(microsecond=0), ZONA_CHILE)


def nota_acuerdo_antiguo(fecha: Optional[date]) -> str:
    if momento_del_acuerdo(fecha) is None:
        return ""
    return (f" Acuerdo del {fecha.strftime('%d-%m-%Y')}, registrado el {hoy_chile().strftime('%d-%m-%Y')}"
            " (las cuotas ya pagadas se marcan en Acuerdos).")


# ------------------------------------------------------------ acuerdos

def validar_sin_acuerdo_vigente(db: Session, cobranza_id) -> None:
    """Regla: un solo acuerdo vigente por cobranza (400 si ya hay uno)."""
    existe_vigente = (
        db.query(AcuerdoPago)
        .filter(AcuerdoPago.cobranza_id == cobranza_id, AcuerdoPago.estado == "vigente")
        .first()
    )
    if existe_vigente:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "La cobranza ya tiene un acuerdo vigente. Para renegociar, "
                "marca el acuerdo actual como 'renegociado' y luego crea el nuevo."
            )
        )


def sumar_meses(base: date, meses: int) -> date:
    """
    Suma 'meses' a una fecha, ajustando el día si el mes destino es más corto
    (ej. 31-ene + 1 mes → 28/29-feb). Se usa para calcular vencimientos.
    """
    total = base.month - 1 + meses
    anio = base.year + total // 12
    mes = total % 12 + 1
    ultimo_dia = calendar.monthrange(anio, mes)[1]
    return date(anio, mes, min(base.day, ultimo_dia))


def generar_cuotas(acuerdo: AcuerdoPago) -> List[Cuota]:
    """
    Genera las N cuotas del acuerdo repartiendo (monto_total - pie) en partes
    iguales de 2 decimales; el resto de redondeo se absorbe en la última cuota
    para que la suma cuadre exactamente.
    """
    monto_en_cuotas = Decimal(acuerdo.monto_total_acordado) - Decimal(acuerdo.pie or 0)
    if monto_en_cuotas < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El pie no puede ser mayor que el monto total acordado."
        )

    n = acuerdo.numero_cuotas
    base_cuota = (monto_en_cuotas / n).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    cuotas: List[Cuota] = []
    acumulado = Decimal("0.00")
    for i in range(1, n + 1):
        if i < n:
            monto = base_cuota
            acumulado += base_cuota
        else:
            # última cuota: lo que falte para cuadrar el total exacto
            monto = monto_en_cuotas - acumulado
        cuotas.append(Cuota(
            numero_cuota=i,
            monto=monto,
            fecha_vencimiento=sumar_meses(acuerdo.fecha_primera_cuota, i - 1),
        ))
    return cuotas


def cuota_pie(monto: Decimal, fecha: date, **desglose) -> Cuota:
    """
    El pie del acuerdo como "cuota 0": aparece en la agenda y en los avisos el
    día que se paga, se registra su pago como el de cualquier cuota y cuenta
    para dar el acuerdo por cumplido.
    """
    return Cuota(numero_cuota=0, monto=monto, fecha_vencimiento=fecha, **desglose)


# Camino de un acuerdo hasta quedar andando. (código, texto de la gestión, opcional)
ETAPAS_ACUERDO = {
    "enviado": ("enviado al cliente", False),
    "aceptado": ("aceptado por el cliente", False),
    "tarjeta": ("tarjeta enrolada por el deudor", True),
    "notaria": ("trámite realizado en notaría", True),
    "legalizado": ("entregado legalizado al cliente", True),
    "en_marcha": ("acuerdo en marcha", False),
}


def marcar_etapa(db: Session, acuerdo: AcuerdoPago, usuario: Usuario, etapa: str, estado: str) -> None:
    """estado: lista, no_aplica (solo las opcionales) o pendiente. Queda como gestión."""
    if acuerdo.estado != "vigente":
        raise HTTPException(status_code=400, detail="Solo se avanzan las etapas de un acuerdo vigente.")
    texto, opcional = ETAPAS_ACUERDO[etapa]
    if estado == "no_aplica" and not opcional:
        raise HTTPException(status_code=422, detail="Esa etapa es parte de todos los acuerdos.")
    etapas = dict(acuerdo.etapas or {})
    if (etapas.get(etapa) or {}).get("estado", "pendiente") == estado:
        return
    if estado == "pendiente":
        etapas.pop(etapa, None)
    else:
        etapas[etapa] = {"estado": estado, "fecha": hoy_chile().isoformat(), "por": usuario.nombre}
    acuerdo.etapas = etapas
    nombre = {"lista": "", "no_aplica": " (no aplica)", "pendiente": " (vuelve a pendiente)"}[estado]
    gestion_automatica(db, acuerdo.cobranza_id, usuario.id, "cambio_datos", f"ETAPA DEL ACUERDO: {texto}{nombre}.")


def dejar_sin_efecto(db: Session, cobranza: Cobranza, renegocia_id, motivo: Optional[str]) -> Optional[AcuerdoPago]:
    """
    Renegociar: el acuerdo vigente queda 'renegociado' con su motivo, en la
    misma transacción que crea el nuevo (si algo falla, sigue vigente).
    """
    if renegocia_id is None:
        return None
    anterior = db.get(AcuerdoPago, renegocia_id)
    if anterior is None or anterior.cobranza_id != cobranza.id or anterior.estado != "vigente":
        raise HTTPException(status_code=400, detail="El acuerdo a renegociar ya no está vigente en esta cobranza.")
    motivo = (motivo or "").strip()
    if len(motivo) < 3:
        raise HTTPException(status_code=422, detail="Indica por qué se renegocia el acuerdo.")
    anterior.estado = "renegociado"
    anterior.motivo_termino = motivo
    db.flush()
    return anterior


def texto_renegociacion(anterior: Optional[AcuerdoPago]) -> str:
    if anterior is None:
        return ""
    punto = "" if anterior.motivo_termino.endswith(".") else "."
    return (f"ACUERDO RENEGOCIADO: el del {anterior.fecha_acuerdo.strftime('%d-%m-%Y')} queda sin efecto. "
            f"Motivo: {anterior.motivo_termino}{punto}\n")


def crear_acuerdo(db: Session, cobranza: Cobranza, datos: AcuerdoCreate, usuario: Usuario, *,
                  nota: Optional[str] = None, canal: Optional[TipoGestion] = None,
                  fecha_proximo_contacto: Optional[date] = None) -> tuple[AcuerdoPago, Gestion]:
    """
    Crea el acuerdo con sus cuotas (generadas o escritas a mano), deja la
    cobranza en 'acuerdo_pago' y registra UNA gestión con los términos y el
    comentario de quien lo registró. Quien lo registra recibe los avisos de
    las cuotas en su agenda.
    """
    validar_fecha_acuerdo(datos.fecha_acuerdo)
    anterior = dejar_sin_efecto(db, cobranza, datos.renegocia_id, datos.motivo_renegociacion)
    validar_sin_acuerdo_vigente(db, cobranza.id)

    acuerdo = AcuerdoPago(**datos.model_dump(exclude={"cuotas", "fecha_pie", "renegocia_id", "motivo_renegociacion"},
                                             exclude_none=True),
                          usuario_id=usuario.id)
    if datos.cuotas:
        cuotas = [Cuota(numero_cuota=i, monto=c.monto, fecha_vencimiento=c.fecha_vencimiento)
                  for i, c in enumerate(datos.cuotas, start=1)]
    else:
        cuotas = generar_cuotas(acuerdo)
    pie = Decimal(acuerdo.pie or 0)
    fecha_pie = datos.fecha_pie or acuerdo.fecha_acuerdo or hoy_chile()
    acuerdo.cuotas = ([cuota_pie(pie, fecha_pie)] if pie > 0 else []) + cuotas
    acuerdo.fecha_termino = cuotas[-1].fecha_vencimiento
    cobranza.estado = "acuerdo_pago"

    montos = {c.monto for c in cuotas}
    texto = f"ACUERDO DE PAGO: {clp(acuerdo.monto_total_acordado)} en {acuerdo.numero_cuotas} cuota(s)"
    texto += f" de {clp(cuotas[0].monto)}" if len(montos) == 1 else " de montos distintos"
    if pie > 0:
        texto += f", pie de {clp(pie)} el {fecha_pie.strftime('%d-%m-%Y')}"
    texto += (
        f". Primera cuota vence el {cuotas[0].fecha_vencimiento.strftime('%d-%m-%Y')}"
        f", última el {acuerdo.fecha_termino.strftime('%d-%m-%Y')}."
    )
    texto += nota_acuerdo_antiguo(datos.fecha_acuerdo)
    db.add(acuerdo)
    db.flush()  # el acuerdo primero: su gestión nace vinculada
    if anterior is not None:
        anterior.reemplazado_por = acuerdo.id
    gestion = gestion_automatica(db, cobranza.id, usuario.id, "acuerdo",
                                 con_nota(texto_renegociacion(anterior) + texto, nota, canal),
                                 fecha_proximo_contacto, momento_del_acuerdo(datos.fecha_acuerdo))
    gestion.acuerdo_id = acuerdo.id
    return acuerdo, gestion


# ------------------------------------------------------------ corregir un acuerdo mal digitado

DESGLOSE_CUOTA = ("capital", "intereses", "honorarios", "gastos_judiciales", "comision")
CAMPOS_VERSION = ("fecha_acuerdo", "fecha_termino", "pie", "monto_total_acordado", "numero_cuotas", "dia_pago",
                  "fecha_primera_cuota", "capital", "honorarios", "intereses", "gastos_judiciales", "observaciones")


def _foto_acuerdo(a: AcuerdoPago) -> dict:
    def v(x):
        return None if x is None else x if isinstance(x, (int, str)) else str(x)
    return {
        **{c: v(getattr(a, c)) for c in CAMPOS_VERSION},
        "cuotas": [{c: v(getattr(q, c)) for c in ("numero_cuota", "monto", "fecha_vencimiento", "monto_pagado",
                                                  "estado", *DESGLOSE_CUOTA)} for q in a.cuotas],
    }


def corregir_acuerdo(db: Session, acuerdo: AcuerdoPago, usuario: Usuario, datos: CorreccionAcuerdo) -> Gestion:
    """
    Corrige un acuerdo vigente mal digitado. Es el MISMO acuerdo (conserva sus
    etapas y sus pagos), no una renegociación: cambian fechas, montos y
    cuotas, cómo estaba queda en acuerdos_versiones y la gestión anterior se
    ve como que ya no corre. Una cuota que cambia de monto pierde su desglose
    calculado (al pagarla se separa como cualquier pago).
    """
    if acuerdo.estado != "vigente":
        raise HTTPException(status_code=400, detail="Solo se corrige un acuerdo vigente.")
    validar_fecha_acuerdo(datos.fecha_acuerdo)
    db.add(AcuerdoVersion(acuerdo_id=acuerdo.id, version=acuerdo.version or 0, datos=_foto_acuerdo(acuerdo),
                          motivo=datos.motivo.strip(), corregido_por=usuario.id))

    quedan = {i: (c.monto, c.fecha_vencimiento) for i, c in enumerate(datos.cuotas, start=1)}
    if datos.pie > 0:
        quedan[0] = (datos.pie, datos.fecha_pie)
    actuales = {c.numero_cuota: c for c in acuerdo.cuotas}
    for numero, c in actuales.items():
        nombre = "El pie" if numero == 0 else f"La cuota {numero}"
        if numero not in quedan:
            if c.pagos:
                raise HTTPException(status_code=400, detail=f"{nombre} tiene pagos registrados: no se puede quitar.")
            acuerdo.cuotas.remove(c)
        elif Decimal(quedan[numero][0]) < Decimal(c.monto_pagado):
            raise HTTPException(status_code=400,
                                detail=f"{nombre} ya tiene {clp(c.monto_pagado)} pagados: no puede quedar en menos.")
    for numero, (monto, fecha) in quedan.items():
        c = actuales.get(numero)
        if c is None:
            acuerdo.cuotas.append(Cuota(numero_cuota=numero, monto=monto, fecha_vencimiento=fecha))
            continue
        c.fecha_vencimiento = fecha
        if Decimal(c.monto) != Decimal(monto):
            c.monto = monto
            for campo in DESGLOSE_CUOTA:
                setattr(c, campo, None)
            pagado = Decimal(c.monto_pagado)
            c.estado = "pagada" if pagado >= Decimal(monto) else "pagada_parcial" if pagado > 0 else "pendiente"
    if all(c.estado == "pagada" for c in acuerdo.cuotas):
        raise HTTPException(status_code=400, detail="Así no queda ninguna cuota por pagar: revisa los montos.")

    if datos.fecha_acuerdo:
        acuerdo.fecha_acuerdo = datos.fecha_acuerdo
    acuerdo.pie = datos.pie
    acuerdo.monto_total_acordado = datos.pie + sum((c.monto for c in datos.cuotas), Decimal(0))
    acuerdo.numero_cuotas = len(datos.cuotas)
    acuerdo.fecha_primera_cuota = datos.cuotas[0].fecha_vencimiento
    acuerdo.dia_pago = datos.cuotas[1].fecha_vencimiento.day if len(datos.cuotas) > 1 else acuerdo.fecha_primera_cuota.day
    acuerdo.fecha_termino = datos.cuotas[-1].fecha_vencimiento
    # El desglose del acuerdo es el de sus cuotas; si alguna no lo tiene, no hay.
    con_desglose = all(c.capital is not None for c in acuerdo.cuotas)
    for campo in ("capital", "honorarios", "intereses", "gastos_judiciales"):
        setattr(acuerdo, campo, sum((Decimal(getattr(c, campo) or 0) for c in acuerdo.cuotas), Decimal(0))
                if con_desglose else Decimal(0))
    if datos.reenviar:
        acuerdo.etapas = {k: v for k, v in (acuerdo.etapas or {}).items() if k not in ("enviado", "aceptado", "en_marcha")}
    acuerdo.version = (acuerdo.version or 0) + 1

    montos = {c.monto for c in datos.cuotas}
    terminos = f"{clp(acuerdo.monto_total_acordado)} en {acuerdo.numero_cuotas} cuota(s)"
    terminos += f" de {clp(datos.cuotas[0].monto)}" if len(montos) == 1 else " de montos distintos"
    if datos.pie > 0:
        terminos += f", pie de {clp(datos.pie)} el {datos.fecha_pie.strftime('%d-%m-%Y')}"
    terminos += (f". Primera cuota vence el {acuerdo.fecha_primera_cuota.strftime('%d-%m-%Y')}, "
                 f"última el {acuerdo.fecha_termino.strftime('%d-%m-%Y')}.")
    acuerdo.observaciones = terminos
    gestion = gestion_automatica(db, acuerdo.cobranza_id, usuario.id, "acuerdo",
                                 f"ACUERDO CORREGIDO ({datos.motivo.strip().rstrip('.')}). Queda así: {terminos} "
                                 "Lo registrado antes para este acuerdo ya no corre.")
    gestion.acuerdo_id, gestion.acuerdo_version = acuerdo.id, acuerdo.version
    return gestion


def fue_error_de_tipeo(db: Session, acuerdo: AcuerdoPago, usuario: Usuario) -> Gestion:
    """
    Un acuerdo se marcó renegociado, pero era un error de digitación: si no hay
    otro vigente, vuelve a estar vigente (y se corrige); si ya se registró el
    bueno, este queda como 'corregido' y sale de los renegociados.
    """
    if acuerdo.estado != "renegociado":
        raise HTTPException(status_code=400, detail="Solo aplica a un acuerdo que quedó como renegociado.")
    cobranza = acuerdo.cobranza
    fecha = acuerdo.fecha_acuerdo.strftime("%d-%m-%Y")
    if any(a.estado == "vigente" for a in cobranza.acuerdos):
        acuerdo.estado = "corregido"
        texto = f"El acuerdo del {fecha} no se renegoció: tenía un error de tipeo y lo reemplaza el vigente."
    else:
        if cobranza.estado not in ABIERTAS:
            raise HTTPException(status_code=400, detail="La cobranza está cerrada: no se puede reactivar el acuerdo.")
        acuerdo.estado, acuerdo.motivo_termino, acuerdo.reemplazado_por = "vigente", None, None
        cobranza.estado = "acuerdo_pago"
        texto = f"El acuerdo del {fecha} vuelve a estar vigente: no se renegoció, tenía un error de tipeo."
    return gestion_automatica(db, cobranza.id, usuario.id, "cambio_datos", texto)


# ------------------------------------------------------------ pagos

def registrar_pago(db: Session, cobranza: Cobranza, datos: PagoCreate, usuario: Usuario, *,
                   momento: Optional[datetime] = None, nota: str = "") -> tuple[Pago, Gestion]:
    """
    Registra un pago y aplica la cascada (todo en la transacción de quien llama):
      1. SOLO el capital descuenta el saldo de la cobranza (sin bajar de 0).
      2. Pago de cuota → suma a monto_pagado y recalcula su estado.
      3. Todas las cuotas pagadas → acuerdo 'cumplido' y cobranza 'pagada'.
      4. Saldo en 0 (aunque sea abono libre) → cobranza 'pagada', salvo que
         queden los gastos de cobranza (`quedan_ggcc`): sigue abierta como
         "Pendiente GGCC" hasta el pago de los GGCC, que la cierra.
    Deja una gestión con el desglose y el comentario (observaciones).
    `momento`: la gestión va ese día (pago antiguo cargado después); `nota` se
    agrega al texto de la gestión (ej. de qué carga vino).
    """
    cuota = None
    if datos.cuota_id is not None:
        cuota = db.query(Cuota).filter(Cuota.id == datos.cuota_id).first()
        if not cuota:
            raise HTTPException(status_code=404, detail=f"Cuota con id {datos.cuota_id} no encontrada")
        if cuota.acuerdo.cobranza_id != cobranza.id:
            raise HTTPException(status_code=400, detail="La cuota indicada no pertenece a esta cobranza.")
    if Decimal(datos.capital) > Decimal(cobranza.monto_actual):
        raise HTTPException(
            status_code=400,
            detail=(f"El monto es mayor que la deuda: el capital del pago ({clp(datos.capital)}) "
                    f"supera el saldo capital de {clp(cobranza.monto_actual)}."),
        )

    pago = Pago(**datos.model_dump(exclude={"quedan_ggcc"}), usuario_id=usuario.id)
    if pago.fecha_pago is None:
        pago.fecha_pago = hoy_chile()  # no la de la base (UTC: de noche ya es mañana)
    db.add(pago)

    monto = Decimal(datos.monto)
    capital = Decimal(datos.capital)

    # REGLA: SOLO el capital descuenta el saldo (lo que muestra la app).
    # Honorarios/interés/gastos varían con la UF del día y NO descuentan.
    saldo = Decimal(cobranza.monto_actual) - capital
    cobranza.monto_actual = saldo if saldo > 0 else Decimal("0")

    # La cuota se mide contra el monto TOTAL pagado (lo comprometido).
    if cuota is not None:
        cuota.monto_pagado = Decimal(cuota.monto_pagado) + monto
        if cuota.monto_pagado >= Decimal(cuota.monto):
            cuota.estado = "pagada"
        elif cuota.monto_pagado > 0:
            cuota.estado = "pagada_parcial"
        acuerdo = cuota.acuerdo
        if all(c.estado == "pagada" for c in acuerdo.cuotas):
            acuerdo.estado = "cumplido"
            cobranza.estado = "pagada"

    acuerdo_liquidado = None
    if cobranza.monto_actual == 0:
        cobranza.estado = "pagada"
        if cuota is None:
            # Pagó el total (no una cuota): el acuerdo vigente queda cumplido por
            # adelantado. Si el pago se anula, el acuerdo vuelve a estar vigente.
            for a in cobranza.acuerdos:
                if a.estado == "vigente":
                    a.estado = "cumplido"
                    acuerdo_liquidado = a
    ggcc_pendientes = False
    if cobranza.estado == "pagada" and datos.quedan_ggcc:
        # Capital pagado, gastos de cobranza no: no es un cierre.
        cobranza.estado = "activa"
        ggcc_pendientes = cobranza.situacion != "solo_gastos"
        cobranza.situacion, cobranza.situacion_nota = "solo_gastos", None
        if ggcc_pendientes:
            cobranza.situacion_desde = datos.fecha_pago or hoy_chile()
    ggcc_pagados = cobranza.estado == "pagada" and cobranza.situacion == "solo_gastos"
    if ggcc_pagados:
        cobranza.situacion = cobranza.situacion_nota = cobranza.situacion_desde = None
    if cobranza.estado == "pagada" and not cobranza.motivo_cierre:
        # Ciclo de vida: la cobranza termina por pago.
        cobranza.motivo_cierre = "pagada"
        cobranza.fecha_cierre = datos.fecha_pago or hoy_chile()

    encabezado = (
        f"Pago de {'pie' if cuota.numero_cuota == 0 else f'cuota {cuota.numero_cuota}'} por un total de {clp(monto)}"
        if cuota is not None
        else f"Se realizó un abono por un total de {clp(monto)}"
    )
    db.flush()  # el pago primero: su gestión nace vinculada (después no se puede tocar)
    gestion = gestion_automatica(
        db, cobranza.id, usuario.id, "abono",
        con_nota(f"{encabezado}.{texto_desglose(datos)} Saldo capital restante: {clp(cobranza.monto_actual)}.{nota}",
                 datos.observaciones),
        fecha_gestion=momento,
    )
    gestion.pago_id = pago.id
    if cobranza.estado == "pagada":
        texto = "CUENTA SALDADA. La cobranza queda en estado pagada."
        if ggcc_pagados:
            texto = "GGCC PAGADOS. " + texto
        if acuerdo_liquidado is not None:
            texto += " El acuerdo de pago queda cumplido (pagó el total por adelantado)."
        gestion_automatica(db, cobranza.id, usuario.id, "pagado", texto, fecha_gestion=momento)
    elif ggcc_pendientes:
        gestion_automatica(db, cobranza.id, usuario.id, "situacion_solo_gastos",
                           "PENDIENTE GGCC. El capital está pagado; la cobranza sigue abierta "
                           "hasta que se paguen los gastos de cobranza.", fecha_gestion=momento)
    return pago, gestion


def texto_desglose(datos) -> str:
    """" Desglose: Saldo Capital: $X · Honorarios: $Y." (solo los conceptos con monto)."""
    partes = []
    if Decimal(datos.capital or 0) > 0:
        partes.append(f"Saldo Capital: {clp(datos.capital)}")
    if Decimal(datos.honorarios or 0) > 0:
        partes.append(f"Honorarios: {clp(datos.honorarios)}")
    if Decimal(datos.intereses or 0) > 0:
        partes.append(f"Interés: {clp(datos.intereses)}")
    if Decimal(datos.gastos_judiciales or 0) > 0:
        partes.append(f"Gastos judiciales: {clp(datos.gastos_judiciales)}")
    if Decimal(datos.comision or 0) > 0:
        partes.append(f"Comisión pago en línea: {clp(datos.comision)}")
    return f" Desglose: {' · '.join(partes)}." if partes else ""


def capital_sin_pagos(db: Session, cobranza: Cobranza, sin: Optional[Pago] = None) -> Decimal:
    """Monto asignado menos el capital de sus pagos vigentes (sin contar `sin`)."""
    q = db.query(Pago).filter(Pago.cobranza_id == cobranza.id, Pago.anulado_at.is_(None))
    if sin is not None and sin.id is not None:
        q = q.filter(Pago.id != sin.id)
    pagado = sum((Decimal(p.capital or 0) for p in q.all()), Decimal(0))
    return Decimal(cobranza.monto_original or 0) - pagado


def es_cerrada_sin_pagos(db: Session, cobranza: Cobranza) -> bool:
    """Pagada con saldo 0 pero con capital sin pagos que lo expliquen: la cerró una
    carga ("Deuda saldada") o se cerró a mano. Sus pagos se pasan sin mover el saldo."""
    return (cobranza.estado == "pagada" and Decimal(cobranza.monto_actual or 0) == 0
            and capital_sin_pagos(db, cobranza) > 0)


def registrar_pago_cuenta_cerrada(db: Session, cobranza: Cobranza, datos: PagoCreate, usuario: Usuario, *,
                                  momento: Optional[datetime] = None, nota: str = "") -> tuple[Pago, Gestion]:
    """
    Pago de una cobranza que ya estaba cerrada como pagada sin pagos (entró como
    "Deuda saldada"): queda con `descuenta_saldo = False`. Entra al recupero en su
    fecha, pero el saldo, el estado, el acuerdo y las cuotas no cambian. El
    capital no puede pasar del monto asignado menos lo que ya tiene pagado.
    """
    if not es_cerrada_sin_pagos(db, cobranza):
        raise HTTPException(status_code=400, detail="La cobranza no está cerrada como pagada sin pagos.")
    if datos.cuota_id is not None:
        raise HTTPException(status_code=400, detail="Una cobranza cerrada no recibe pagos de cuota.")
    disponible = capital_sin_pagos(db, cobranza)
    if Decimal(datos.capital) > disponible:
        raise HTTPException(
            status_code=400,
            detail=(f"El capital del pago ({clp(datos.capital)}) supera lo que falta por explicar de la cobranza "
                    f"cerrada: {clp(disponible)} (monto asignado {clp(cobranza.monto_original)} menos sus pagos)."),
        )
    pago = Pago(**datos.model_dump(exclude={"quedan_ggcc"}), usuario_id=usuario.id, descuenta_saldo=False)
    if pago.fecha_pago is None:
        pago.fecha_pago = hoy_chile()
    db.add(pago)
    db.flush()
    gestion = gestion_automatica(
        db, cobranza.id, usuario.id, "abono",
        con_nota(f"Se registró un pago por un total de {clp(datos.monto)}.{texto_desglose(datos)} La cobranza ya "
                 f"estaba cerrada como pagada: el pago suma al recupero y no cambia el saldo.{nota}",
                 datos.observaciones),
        fecha_gestion=momento,
    )
    gestion.pago_id = pago.id
    return pago, gestion


# ------------------------------------------------------------ anular un pago

NOMBRE_ESTADO = {"activa": "activa", "acuerdo_pago": "acuerdo de pago", "judicial": "judicial",
                 "pagada": "pagada"}


def anular_pago(db: Session, pago: Pago, usuario: Usuario, motivo: str) -> Gestion:
    """
    Anula un pago mal ingresado sin borrar nada: el pago queda marcado (y
    fuera de todos los totales), su gestión original sigue en el historial y
    se agrega otra con la anulación. Revierte la cascada del pago: el saldo
    capital, la cuota, el acuerdo cumplido y la cobranza pagada vuelven atrás.
    """
    if pago.anulado_at is not None:
        raise HTTPException(status_code=400, detail="Este pago ya estaba anulado.")
    motivo = (motivo or "").strip()
    if len(motivo) < 3:
        raise HTTPException(status_code=422, detail="Indica el motivo de la anulación.")
    cobranza = pago.cobranza
    estado_antes = cobranza.estado
    monto = Decimal(pago.monto)
    if pago.descuenta_saldo is not False:
        # Un pago de una cobranza ya cerrada (descuenta_saldo = False) no movió el saldo: no lo devuelve.
        cobranza.monto_actual = Decimal(cobranza.monto_actual) + Decimal(pago.capital or 0)
        if cobranza.situacion == "solo_gastos" and Decimal(cobranza.monto_actual) > 0:
            # "Pendiente GGCC" era porque el capital estaba pagado: sin este pago, ya no.
            cobranza.situacion = cobranza.situacion_nota = cobranza.situacion_desde = None

    acuerdo_reabierto = False
    cuota = pago.cuota
    if cuota is None and cobranza.monto_actual > 0:
        # Un pago del total había dejado cumplido el acuerdo con cuotas sin pagar: se reabre.
        for a in cobranza.acuerdos:
            if a.estado == "cumplido" and any(c.estado != "pagada" for c in a.cuotas):
                a.estado = "vigente"
                acuerdo_reabierto = True
    if cuota is not None:
        cuota.monto_pagado = max(Decimal(0), Decimal(cuota.monto_pagado) - monto)
        if cuota.monto_pagado >= Decimal(cuota.monto):
            cuota.estado = "pagada"
        else:
            cuota.estado = "pagada_parcial" if cuota.monto_pagado > 0 else "pendiente"
            if cuota.acuerdo.estado == "cumplido":
                cuota.acuerdo.estado = "vigente"
                acuerdo_reabierto = True
    if cobranza.estado == "pagada" and (cobranza.monto_actual > 0 or acuerdo_reabierto):
        vigente = any(a.estado == "vigente" for a in cobranza.acuerdos)
        cobranza.estado = "acuerdo_pago" if vigente else ("judicial" if cobranza.etapa == "judicial" else "activa")
        cobranza.motivo_cierre = None
        cobranza.fecha_cierre = None

    pago.anulado_at = datetime.now(timezone.utc)
    pago.anulado_por = usuario.id
    pago.motivo_anulacion = motivo

    que = "abono" if cuota is None else ("pago del pie" if cuota.numero_cuota == 0
                                         else f"pago de la cuota {cuota.numero_cuota}")
    texto = (f"PAGO ANULADO: el {que} de {clp(monto)} del {pago.fecha_pago.strftime('%d-%m-%Y')} "
             f"(registrado por {pago.usuario.nombre}) se anula. Motivo: {motivo}. "
             f"Saldo capital: {clp(cobranza.monto_actual)}.")
    if cobranza.estado != estado_antes:
        texto += f" La cobranza vuelve a estado {NOMBRE_ESTADO.get(cobranza.estado, cobranza.estado)}."
    return gestion_automatica(db, cobranza.id, usuario.id, "pago_anulado", texto)


def cambiar_fecha_pago(db: Session, pago: Pago, usuario: Usuario, fecha: date,
                       motivo: Optional[str] = None) -> Optional[Gestion]:
    """
    Corrige la fecha de un pago (ej. se ingresó en diciembre un pago de
    noviembre): los informes y metas lo cuentan en el mes de su fecha. El
    monto y el desglose no cambian; queda una gestión con la fecha anterior.
    """
    if pago.anulado_at is not None:
        raise HTTPException(status_code=400, detail="El pago está anulado.")
    if fecha > date.today():
        raise HTTPException(status_code=422, detail="La fecha del pago no puede ser futura.")
    anterior = pago.fecha_pago
    if fecha == anterior:
        return None
    pago.fecha_pago = fecha
    motivo = (motivo or "").strip()
    texto = (f"FECHA DE PAGO CORREGIDA: el pago de {clp(pago.monto)} pasa del "
             f"{anterior.strftime('%d-%m-%Y')} al {fecha.strftime('%d-%m-%Y')}."
             + (f" Motivo: {motivo}." if motivo else ""))
    return gestion_automatica(db, pago.cobranza_id, usuario.id, "nota", texto)


# ------------------------------------------------------------ corregir un pago

NOMBRES_PAGO = {
    "fecha_pago": "Fecha", "monto": "Monto", "capital": "Capital", "honorarios": "Honorarios",
    "intereses": "Interés", "gastos_judiciales": "Gastos judiciales", "comision": "Comisión",
    "forma_pago": "Forma de pago", "numero_comprobante": "Comprobante", "observaciones": "Comentario",
}
MONTOS_PAGO = ("capital", "honorarios", "intereses", "gastos_judiciales", "comision")


def corregir_pago(db: Session, pago: Pago, usuario: Usuario, cambios: dict, motivo: str) -> Optional[Gestion]:
    """
    Corrige un pago vigente y deja todo como si se hubiera ingresado bien: el
    saldo, la cuota, el acuerdo y el estado de la cobranza se recalculan. La
    base guarda la versión anterior (pagos_versiones).
    """
    if pago.anulado_at is not None:
        raise HTTPException(status_code=400, detail="El pago está anulado: no se puede corregir.")
    motivo = (motivo or "").strip()
    if len(motivo) < 3:
        raise HTTPException(status_code=422, detail="Indica el motivo de la corrección.")
    for campo in ("fecha_pago", "monto", *MONTOS_PAGO):
        if campo in cambios and cambios[campo] is None:
            raise HTTPException(status_code=422, detail=f"{NOMBRES_PAGO[campo]} no puede quedar vacío.")
    cambios = {k: v for k, v in cambios.items() if getattr(pago, k) != v}
    if not cambios:
        return None
    if cambios.get("fecha_pago") and cambios["fecha_pago"] > hoy_chile():
        raise HTTPException(status_code=422, detail="La fecha del pago no puede ser futura.")

    antes = {k: getattr(pago, k) for k in cambios}
    monto_antes, capital_antes = Decimal(pago.monto), Decimal(pago.capital or 0)
    nuevo = {k: Decimal(cambios.get(k, getattr(pago, k)) or 0) for k in ("monto", *MONTOS_PAGO)}
    suma = sum((nuevo[k] for k in MONTOS_PAGO), Decimal(0))
    if any(k in cambios for k in nuevo) and suma != nuevo["monto"]:
        raise HTTPException(status_code=422,
                            detail=f"El desglose suma {clp(suma)} y el monto del pago es {clp(nuevo['monto'])}.")
    cobranza = pago.cobranza
    descuenta = pago.descuenta_saldo is not False
    if descuenta:
        saldo = Decimal(cobranza.monto_actual) + capital_antes - nuevo["capital"]
        if saldo < 0:
            raise HTTPException(status_code=400, detail=f"El capital supera la deuda por {clp(-saldo)}.")
    else:
        # Pago de una cobranza ya cerrada: el saldo no se toca, pero el capital tiene tope.
        disponible = capital_sin_pagos(db, cobranza, sin=pago)
        if nuevo["capital"] > disponible:
            raise HTTPException(status_code=400,
                                detail=f"El capital supera lo que falta por explicar de la cobranza ({clp(disponible)}).")

    for campo, valor in cambios.items():
        setattr(pago, campo, valor)
    pago.editado_por = usuario.id
    pago.ediciones = (pago.ediciones or 0) + 1

    if descuenta and (nuevo["capital"] != capital_antes or nuevo["monto"] != monto_antes):
        _recalcular_tras_correccion(cobranza, pago, saldo, nuevo["monto"] - monto_antes)

    texto = (f"PAGO CORREGIDO: {describir_cambios(antes, cambios, NOMBRES_PAGO)}. Motivo: {motivo}. "
             f"Saldo capital: {clp(cobranza.monto_actual)}.")
    return gestion_automatica(db, pago.cobranza_id, usuario.id, "cambio_datos", texto)


def _recalcular_tras_correccion(cobranza: Cobranza, pago: Pago, saldo: Decimal, diferencia: Decimal) -> None:
    """Saldo, cuota, acuerdo y estado de la cobranza con el pago ya corregido."""
    cobranza.monto_actual = saldo
    cuota = pago.cuota
    completo = False
    if cuota is not None:
        cuota.monto_pagado = max(Decimal(0), Decimal(cuota.monto_pagado) + diferencia)
        cuota.estado = ("pagada" if cuota.monto_pagado >= Decimal(cuota.monto)
                        else "pagada_parcial" if cuota.monto_pagado > 0 else "pendiente")
        completo = all(c.estado == "pagada" for c in cuota.acuerdo.cuotas)
        if completo and cuota.acuerdo.estado == "vigente":
            cuota.acuerdo.estado = "cumplido"
    if saldo == 0 or completo:
        if cuota is None:
            for a in cobranza.acuerdos:
                if a.estado == "vigente":
                    a.estado = "cumplido"
        if cobranza.estado in ABIERTAS:
            cobranza.estado = "pagada"
            cobranza.motivo_cierre = cobranza.motivo_cierre or "pagada"
            cobranza.fecha_cierre = cobranza.fecha_cierre or pago.fecha_pago
    elif cobranza.estado == "pagada":
        # Ya no alcanza a saldarla: vuelve a gestión, con el acuerdo que este pago había cerrado.
        if not any(a.estado == "vigente" for a in cobranza.acuerdos):
            for a in cobranza.acuerdos:
                if a.estado == "cumplido" and any(c.estado != "pagada" for c in a.cuotas):
                    a.estado = "vigente"
                    break
        vigente = any(a.estado == "vigente" for a in cobranza.acuerdos)
        cobranza.estado = "acuerdo_pago" if vigente else ("judicial" if cobranza.etapa == "judicial" else "activa")
        cobranza.motivo_cierre = None
        cobranza.fecha_cierre = None


# ------------------------------------------------------------ acuerdo sin pagos: baja

MESES_SIN_PAGO_BAJA = 3


def dar_de_baja_acuerdo(db: Session, acuerdo: AcuerdoPago, usuario: Usuario,
                        motivo: Optional[str] = None) -> Gestion:
    """El acuerdo pasa a incumplido y la cobranza vuelve a gestión; queda la gestión con el porqué."""
    if acuerdo.estado != "vigente":
        raise HTTPException(status_code=400, detail="Solo se da de baja un acuerdo vigente.")
    hoy = hoy_chile()
    atrasadas = [c for c in acuerdo.cuotas if c.estado != "pagada" and c.fecha_vencimiento < hoy]
    monto = sum((Decimal(c.monto) - Decimal(c.monto_pagado) for c in atrasadas), Decimal(0))
    pagos = [p.fecha_pago for c in acuerdo.cuotas for p in c.pagos if p.anulado_at is None]
    acuerdo.estado = "incumplido"
    acuerdo.motivo_termino = (motivo or "").strip() or None
    cobranza = acuerdo.cobranza
    if cobranza.estado == "acuerdo_pago":
        cobranza.estado = "judicial" if cobranza.etapa == "judicial" else "activa"
    causa = f" por no pago: {len(atrasadas)} cuota(s) atrasada(s) por {clp(monto)}" if atrasadas else ""
    texto = (f"ACUERDO DADO DE BAJA{causa}; "
             f"último pago de cuota: {max(pagos).strftime('%d-%m-%Y') if pagos else 'ninguno'}.")
    return gestion_automatica(db, cobranza.id, usuario.id, "acuerdo_baja", con_nota(texto, f"Razón: {motivo.strip()}" if (motivo or "").strip() else None))


# ------------------------------------------------------------ cambios

ABIERTAS = ("activa", "acuerdo_pago", "judicial")


def registrar_cambio(db: Session, cobranza_ids, usuario_id, codigo_tipo: str, texto: str) -> None:
    """
    Todo cambio sobre un caso queda en el historial como gestión de quien lo
    hizo, en cada cobranza afectada (una causa puede juntar varias).
    """
    for cobranza_id in dict.fromkeys(i for i in cobranza_ids if i is not None):
        gestion_automatica(db, cobranza_id, usuario_id, codigo_tipo, texto)


def cobranza_del_deudor(db: Session, deudor_id, elegida=None) -> list:
    """
    Dónde anotar un cambio del deudor (contacto, dirección…): en UNA sola
    cobranza, para no duplicar gestiones entre cuentas que son separadas. La
    elegida por quien hace el cambio si es de este deudor; si no, su cobranza
    abierta más reciente (o la última, si no tiene abiertas).
    """
    if elegida is not None:
        cob = db.get(Cobranza, elegida)
        if cob is not None and cob.deudor_id == deudor_id:
            return [cob.id]
    for filtro in ((Cobranza.estado.in_(ABIERTAS),), ()):
        ultima = (db.query(Cobranza.id).filter(Cobranza.deudor_id == deudor_id, *filtro)
                  .order_by(Cobranza.numero.desc()).first())
        if ultima:
            return [ultima[0]]
    return []


def _valor(v) -> str:
    if v is None or v == "":
        return "—"
    if isinstance(v, bool):
        return "sí" if v else "no"
    if isinstance(v, (Decimal, int, float)):
        d = Decimal(str(v))
        return f"{int(d):,}".replace(",", ".") if d == int(d) else str(d)
    if isinstance(v, date):
        return v.strftime("%d-%m-%Y")
    return str(v)


def describir_cambios(antes: dict, despues: dict, nombres: Optional[dict] = None) -> str:
    """'Monto: 1.000 → 2.000; Comuna: — → Viña del Mar' (solo lo que cambió)."""
    nombres = nombres or {}
    partes = []
    for campo, nuevo in despues.items():
        viejo = antes.get(campo)
        if isinstance(nuevo, dict) or isinstance(viejo, dict):
            if (viejo or {}) != (nuevo or {}):
                partes.append(f"{nombres.get(campo, 'Campos adicionales')} actualizados")
            continue
        try:
            igual = Decimal(str(viejo)) == Decimal(str(nuevo))
        except Exception:
            igual = _valor(viejo) == _valor(nuevo)
        if igual:
            continue
        nombre = nombres.get(campo, campo.replace("_", " ").capitalize())
        partes.append(f"{nombre}: {_valor(viejo)} → {_valor(nuevo)}")
    return "; ".join(partes)
