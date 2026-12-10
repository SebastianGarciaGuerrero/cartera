"""
Carga masiva de acuerdos de pago (con sus pagos) desde Excel.

Sirve para pasar a la plataforma los acuerdos que se llevaban en una
planilla o en el sistema anterior. Cada fila es un acuerdo y pasa por la
MISMA lógica que la ficha de la cobranza:

- `operaciones.crear_acuerdo` (acuerdo antiguo con su fecha, pie como cuota 0),
- `operaciones.registrar_pago` para el pie y las cuotas ya pagadas (como
  "Ya pagada": fecha = vencimiento, descuenta el saldo y entra al recupero),
- `operaciones.marcar_etapa` y `operaciones.dar_de_baja_acuerdo`.

Así saldo, cuotas, estado de la cobranza y gestiones quedan como si se
hubieran ingresado a mano. Una fila con error no deja nada a medias
(savepoint por fila) y va al Excel para corregir, como las otras cargas.
"""

from datetime import date
from decimal import Decimal
from typing import Optional
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app import ciclo
from app.carga_masiva import (LOTE, TITULO_ERROR, Avance, ErrorFila, Resultado, _buscar_cobranza, abrir_libro,
                              fecha, monto, normalizar, texto)
from app.indicadores import hoy_chile
from app.models.acuerdo import AcuerdoPago
from app.models.cliente import Cliente
from app.models.filial import Filial
from app.models.usuario import Usuario
from app.operaciones import (ETAPAS_ACUERDO, crear_acuerdo, dar_de_baja_acuerdo, marcar_etapa, registrar_pago,
                             sumar_meses)
from app.schemas.acuerdo import AcuerdoCreate, CuotaManual
from app.schemas.pago import PagoCreate

COLUMNAS_ACUERDO: dict[str, list[str]] = {
    "numero": ["n cobranza", "numero cobranza", "nro cobranza", "numero de cobranza", "n de cobranza", "cob"],
    "id_externo": ["id cliente", "id", "id cuenta", "n cuenta", "numero cuenta", "cuenta"],
    "rut": ["rut deudor", "rut", "rut del deudor"],
    "cliente": ["cliente", "mandante"],
    "filial": ["filial", "sucursal", "clinica"],
    "llave": ["llave", "llave formula", "formula", "llave cuenta", "id llave"],
    "fecha_acuerdo": ["fecha acuerdo", "fecha del acuerdo", "fecha de acuerdo"],
    "pie": ["pie", "monto pie", "abono inicial"],
    "fecha_pie": ["fecha pie", "fecha del pie", "fecha pago pie"],
    "pie_pagado": ["pie pagado", "pago pie", "pie pagado si no"],
    "cuota": ["monto cuota", "cuota mensual", "valor cuota", "cuota"],
    "n_cuotas": ["n cuotas", "numero cuotas", "numero de cuotas", "cantidad cuotas", "cuotas"],
    "total": ["monto total", "total acordado", "monto total acordado", "total"],
    "primera": ["primera cuota", "1a cuota", "fecha primera cuota", "vencimiento primera cuota"],
    "dia": ["dia vcto", "dia vencimiento", "dia pago", "dia de pago"],
    "pagadas": ["cuotas pagadas", "n cuotas pagadas", "pagadas"],
    "forma_pago": ["forma pago", "forma de pago", "medio de pago"],
    "estado": ["estado", "estado acuerdo", "estado del acuerdo"],
    "etapas": ["etapas", "etapas listas", "etapas del acuerdo"],
    "motivo": ["motivo baja", "motivo", "razon baja"],
    "observaciones": ["observaciones", "observacion", "comentario", "comentarios", "notas"],
}
# Desglose de cada cuota: se reconoce por la primera palabra del título
# ("Capital clínica", "Honorarios estudio", "Comisión Flow"…).
DESGLOSE = {"capital": "capital", "interes": "intereses", "intereses": "intereses", "honorarios": "honorarios",
            "honorario": "honorarios", "comision": "comision", "gastos": "gastos_judiciales"}
TITULOS_PLANTILLA = ["N° cobranza", "Filial", "ID cliente", "RUT deudor", "Fecha acuerdo", "Pie", "Fecha pie",
                     "Pie pagado", "Monto cuota", "N° cuotas", "Primera cuota", "Cuotas pagadas", "Forma de pago",
                     "Capital", "Interés", "Honorarios", "Comisión", "Estado", "Etapas", "Observaciones"]
FORMAS_PAGO = {"transferencia": "transferencia", "cheque": "cheque", "efectivo": "efectivo", "deposito": "deposito",
               "flow": "flow", "tarjeta": "flow", "webpay": "flow", "presencial": "presencial", "caja": "presencial",
               "bonificacion": "bonificacion"}
SINONIMOS_ETAPA = {
    "enviado": ("enviado", "enviada", "propuesta"),
    "aceptado": ("aceptado", "aceptada", "autorizado", "autorizada"),
    "tarjeta": ("tarjeta", "enrolada", "enrolado", "enrolamiento"),
    "notaria": ("notaria",),
    "legalizado": ("legalizado", "legalizada"),
    "en_marcha": ("en marcha", "pagando cuotas", "pagando"),
}


def _clave(titulo) -> Optional[str]:
    t = normalizar(titulo)
    if not t:
        return None
    for clave, sinonimos in COLUMNAS_ACUERDO.items():
        if t in sinonimos:
            return clave
    primera = t.split()[0]
    return f"d_{DESGLOSE[primera]}" if primera in DESGLOSE else None


def _si(valor) -> bool:
    return normalizar(valor) in ("si", "s", "x", "1", "true", "pagado", "pagada", "ok")


def _entero(valor, clave: str, nombre: str) -> Optional[int]:
    if valor in (None, ""):
        return None
    try:
        n = Decimal(str(valor).strip())
    except Exception:  # noqa: BLE001
        raise ErrorFila(f"{nombre} inválido: {valor!r}", clave)
    if n != n.to_integral_value() or n < 0:
        raise ErrorFila(f"{nombre} inválido: {valor!r}", clave)
    return int(n)


def _monto(valor, clave: str, nombre: str) -> Optional[Decimal]:
    try:
        m = monto(valor)
    except ValueError:
        raise ErrorFila(f"{nombre} inválido: {valor!r}", clave)
    if m is not None and m < 0:
        raise ErrorFila(f"{nombre} no puede ser negativo", clave)
    return m or None


def _fecha(valor, clave: str, nombre: str) -> Optional[date]:
    if valor in (None, ""):
        return None
    f = fecha(valor)
    if f is None:
        raise ErrorFila(f"{nombre} inválida: {valor!r}", clave)
    return f


def estado_desde_texto(valor) -> str:
    """'Suspendido', 'De baja'… → baja; 'Pagado', 'Cumplido', 'Finalizado' → cumplido; lo demás, vigente."""
    t = normalizar(valor)
    if any(p in t for p in ("suspend", "baja", "incumpl", "anulad", "caido")):
        return "baja"
    if any(p in t for p in ("pagad", "cumplid", "finaliz", "terminad")):
        return "cumplido"
    return "vigente"


def etapas_desde_texto(valor) -> list[str]:
    t = normalizar(valor)
    return [codigo for codigo, palabras in SINONIMOS_ETAPA.items() if any(p in t for p in palabras)]


def _http(e: HTTPException, *claves) -> ErrorFila:
    return ErrorFila(str(e.detail), *claves)


def _cuotas(pie, cuota, n_cuotas, total, primera, fecha_pie):
    """(monto_total, cuotas manuales). Con monto de cuota, todas iguales; sin él, el total se reparte."""
    if not n_cuotas:
        if cuota:
            raise ErrorFila("Falta el N° de cuotas", "n_cuotas")
        if not pie:
            raise ErrorFila("Falta el monto de la cuota y el N° de cuotas (o al menos el pie)", "cuota", "n_cuotas")
        # Solo pie: queda como un acuerdo de una cuota, en la fecha del pie.
        if not (fecha_pie or primera):
            raise ErrorFila("Falta la fecha del pie", "fecha_pie")
        return pie, [CuotaManual(fecha_vencimiento=fecha_pie or primera, monto=pie)], Decimal(0)
    if not primera:
        raise ErrorFila("Falta la fecha de la primera cuota", "primera")
    pie = pie or Decimal(0)
    if cuota:
        calculado = pie + cuota * n_cuotas
        if total and abs(total - calculado) >= 1:
            raise ErrorFila(f"El total ({total:,.0f}) no cuadra con pie + {n_cuotas} cuotas de {cuota:,.0f} "
                            f"({calculado:,.0f})".replace(",", "."), "total", "cuota")
        return calculado, [CuotaManual(fecha_vencimiento=sumar_meses(primera, i), monto=cuota)
                           for i in range(n_cuotas)], pie
    if not total:
        raise ErrorFila("Falta el monto de la cuota (o el monto total)", "cuota")
    if total <= pie:
        raise ErrorFila("El total no puede ser menor o igual que el pie", "total", "pie")
    resto = total - pie
    base = (resto / n_cuotas).quantize(Decimal("1"))
    montos = [base] * (n_cuotas - 1) + [resto - base * (n_cuotas - 1)]
    return total, [CuotaManual(fecha_vencimiento=sumar_meses(primera, i), monto=m)
                   for i, m in enumerate(montos)], pie


def _fila(db: Session, usuario: Usuario, v, cliente_id, filiales, res: Resultado, avisos_fila: list) -> str:
    """Procesa un acuerdo. Devuelve 'creado' o 'ya_existia'."""
    cid = cliente_id
    if texto(v("cliente")):
        n = texto(v("cliente")).lower()
        cid = next((c.id for c in db.query(Cliente).all()
                    if n in {(c.nombre_fantasia or "").lower(), c.razon_social.lower(), c.rut.lower()}), None)
        if cid is None:
            raise ErrorFila(f"El cliente '{texto(v('cliente'))}' no existe", "cliente")
    cobranza = _buscar_cobranza(db, v, cid, filiales)

    pie = _monto(v("pie"), "pie", "Pie")
    cuota = _monto(v("cuota"), "cuota", "Monto de cuota")
    total = _monto(v("total"), "total", "Monto total")
    n_cuotas = _entero(v("n_cuotas"), "n_cuotas", "N° de cuotas")
    if n_cuotas is not None and not 0 <= n_cuotas <= 120:
        raise ErrorFila("El N° de cuotas va de 1 a 120", "n_cuotas")
    primera = _fecha(v("primera"), "primera", "Fecha de primera cuota")
    fecha_pie = _fecha(v("fecha_pie"), "fecha_pie", "Fecha del pie")
    dia = _entero(v("dia"), "dia", "Día de vencimiento")
    if dia is not None and not 1 <= dia <= 31:
        raise ErrorFila("El día de vencimiento va de 1 a 31", "dia")
    monto_total, cuotas, pie = _cuotas(pie, cuota, n_cuotas, total, primera, fecha_pie)
    hoy = hoy_chile()
    fecha_acuerdo = _fecha(v("fecha_acuerdo"), "fecha_acuerdo", "Fecha del acuerdo")
    if fecha_acuerdo is None:
        # Sin fecha: el día del pie, o un mes antes de la primera cuota (nunca en el futuro).
        fecha_acuerdo = min(hoy, fecha_pie or sumar_meses(cuotas[0].fecha_vencimiento, -1))
    elif fecha_acuerdo > hoy:
        raise ErrorFila("La fecha del acuerdo no puede ser futura", "fecha_acuerdo")
    fecha_pie = fecha_pie or fecha_acuerdo

    # Ya cargado (misma fecha y mismo total): se salta, así la planilla se puede volver a subir.
    if db.query(AcuerdoPago.id).filter(AcuerdoPago.cobranza_id == cobranza.id,
                                       AcuerdoPago.fecha_acuerdo == fecha_acuerdo,
                                       AcuerdoPago.monto_total_acordado == monto_total,
                                       AcuerdoPago.estado != "anulado").first():
        return "ya_existia"
    if cobranza.estado in ciclo.ESTADOS_TERMINALES:
        raise ErrorFila(f"La cobranza N° {cobranza.numero} está cerrada ({cobranza.estado}): "
                        "no se le carga un acuerdo", "?numero", "?id_externo")

    # Desglose de cada cuota (solo si cuadra con el monto de la cuota).
    desglose = {k[2:]: _monto(v(k), k, k[2:].capitalize()) or Decimal(0)
                for k in ("d_capital", "d_intereses", "d_honorarios", "d_comision", "d_gastos_judiciales")}
    suma = sum(desglose.values(), Decimal(0))
    usar_desglose = suma > 0 and cuota and abs(suma - cuota) < 1
    if suma > 0 and not usar_desglose:
        avisos_fila.append("el desglose no suma el monto de la cuota: se cargó sin desglose")

    observaciones = texto(v("observaciones")) or None
    try:
        datos = AcuerdoCreate(cobranza_id=cobranza.id, fecha_acuerdo=fecha_acuerdo, pie=pie or 0,
                              fecha_pie=fecha_pie, monto_total_acordado=monto_total, numero_cuotas=len(cuotas),
                              dia_pago=dia, fecha_primera_cuota=cuotas[0].fecha_vencimiento, cuotas=cuotas,
                              observaciones=observaciones,
                              **({k: desglose[k] * len(cuotas) for k in ("capital", "honorarios", "intereses",
                                                                         "gastos_judiciales")}
                                 if usar_desglose else {}))
    except ValidationError as e:
        raise ErrorFila("; ".join(x["msg"].removeprefix("Value error, ") for x in e.errors()), "cuota")
    try:
        acuerdo, _ = crear_acuerdo(db, cobranza, datos, usuario, nota=observaciones)
    except HTTPException as e:
        raise _http(e, "?numero", "?id_externo")
    if usar_desglose:
        for c in acuerdo.cuotas:
            if c.numero_cuota > 0 and c.monto == cuota:
                for k, val in desglose.items():
                    setattr(c, k, val)
    db.flush()

    # Pagos ya hechos: el pie y las primeras N cuotas (o todas si el acuerdo está pagado).
    estado = estado_desde_texto(v("estado")) if texto(v("estado")) else "vigente"
    pagadas = _entero(v("pagadas"), "pagadas", "Cuotas pagadas") or 0
    normales = sorted((c for c in acuerdo.cuotas if c.numero_cuota > 0), key=lambda c: c.numero_cuota)
    if pagadas > len(normales):
        raise ErrorFila(f"Cuotas pagadas ({pagadas}) es más que las cuotas del acuerdo ({len(normales)})", "pagadas")
    pie_cuota = next((c for c in acuerdo.cuotas if c.numero_cuota == 0), None)
    a_pagar = []
    if estado == "cumplido":
        a_pagar = ([pie_cuota] if pie_cuota else []) + normales
    else:
        if pie_cuota and (_si(v("pie_pagado")) or pagadas > 0):
            a_pagar.append(pie_cuota)
        a_pagar += normales[:pagadas]
    forma = FORMAS_PAGO.get(normalizar(v("forma_pago")).split(" ")[0]) if texto(v("forma_pago")) else None
    for c in a_pagar:
        cuando = min(c.fecha_vencimiento, hoy)
        partes = {k: Decimal(getattr(c, k) or 0) for k in ("capital", "intereses", "honorarios",
                                                            "gastos_judiciales", "comision")}
        if sum(partes.values(), Decimal(0)) != Decimal(c.monto):
            # Sin desglose: todo el pago va a capital, hasta el saldo (como "Ya pagada" en la ficha).
            capital = min(Decimal(c.monto), Decimal(cobranza.monto_actual))
            partes = {"capital": capital, "honorarios": Decimal(c.monto) - capital}
        try:
            pago = PagoCreate(cobranza_id=cobranza.id, cuota_id=c.id, fecha_pago=cuando, monto=c.monto,
                              forma_pago=forma, **partes)
            registrar_pago(db, cobranza, pago, usuario)
        except ValidationError as e:
            raise ErrorFila(f"Pago de la cuota {c.numero_cuota}: {e.errors()[0]['msg']}", "pagadas")
        except HTTPException as e:
            raise _http(e, "pagadas")
        db.flush()

    if acuerdo.estado == "vigente":
        for codigo in etapas_desde_texto(v("etapas")) if texto(v("etapas")) else []:
            try:
                marcar_etapa(db, acuerdo, usuario, codigo, "lista")
            except HTTPException as e:
                raise _http(e, "etapas")
        if estado == "baja":
            motivo = texto(v("motivo")) or observaciones or "Dado de baja según la planilla cargada"
            try:
                dar_de_baja_acuerdo(db, acuerdo, usuario, motivo[:1000])
            except HTTPException as e:
                raise _http(e, "estado")
    db.flush()
    return "creado"


def cargar_acuerdos(db: Session, usuario: Usuario, contenido: bytes, cliente_id: Optional[UUID],
                    archivo: str = "", avance: Avance = lambda n, total=None: None, simular: bool = False) -> dict:
    """simular=True: hace todo fila por fila y lo deshace (revisión sin guardar)."""
    res = Resultado()
    creados = ya_existian = 0
    try:
        ws = abrir_libro(contenido).active
    except Exception:
        raise ValueError("No se pudo leer el archivo. ¿Es un Excel .xlsx válido?")
    filas = list(ws.iter_rows(values_only=True))
    reconocidas = [sum(1 for x in f if _clave(x)) for f in filas[:10]]
    if not reconocidas or max(reconocidas) < 3:
        raise ValueError("No se reconocen las columnas: usa el formato de acuerdos.")
    i_titulos = reconocidas.index(max(reconocidas))
    titulos = ["" if normalizar(x) == normalizar(TITULO_ERROR) else x for x in filas[i_titulos]]
    m: dict = {}
    for i, titulo in enumerate(titulos):
        clave = _clave(titulo)
        if clave and clave not in m:
            m[clave] = i
    if not ({"numero", "id_externo", "llave", "rut"} & set(m)):
        raise ValueError("Falta una columna para identificar la cobranza: N° cobranza, llave (filial + ID), "
                         "ID cliente o RUT deudor.")
    if not ({"cuota", "total", "pie"} & set(m)):
        raise ValueError("Falta la columna Monto cuota (o Monto total).")

    filiales = [(f.cliente_id, normalizar(f.nombre).replace(" ", ""), f.id) for f in db.query(Filial).all()]
    datos = [(i_titulos + 2 + n, f) for n, f in enumerate(filas[i_titulos + 1:])
             if f and any(x not in (None, "") and str(x).strip() for x in f)]
    avance(0, len(datos))
    for hechas, (numero_fila, fila) in enumerate(datos, start=1):
        res.filas += 1

        def v(clave):
            i = m.get(clave)
            return fila[i] if i is not None and i < len(fila) else None

        punto = db.begin_nested()
        avisos_fila: list = []
        try:
            resultado = _fila(db, usuario, v, cliente_id, filiales, res, avisos_fila)
            if simular:
                punto.rollback()
            else:
                punto.commit()
            if resultado == "creado":
                creados += 1
                for aviso in avisos_fila:
                    res.avisos[aviso] += 1
            else:
                ya_existian += 1
        except ValueError as e:
            punto.rollback()
            res._total_errores += 1
            res.error(ws.title, numero_fila, str(e))
            res.para_corregir(ws.title, titulos, m, numero_fila, fila, str(e), e)
        except Exception:  # noqa: BLE001
            punto.rollback()
            res._total_errores += 1
            res.error(ws.title, numero_fila, "No se pudo guardar la fila.")
            res.para_corregir(ws.title, titulos, m, numero_fila, fila, "No se pudo guardar la fila.")
        if hechas % LOTE == 0:
            avance(hechas)  # todo el archivo es una transacción: se confirma al final
    avance(len(datos))
    db.commit()
    return {**res.dict(), "acuerdos_creados": creados, "ya_existian": ya_existian, "simulacion": simular}
