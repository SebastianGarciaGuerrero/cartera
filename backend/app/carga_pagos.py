"""
Carga masiva de pagos desde Excel (POST /api/importar/pagos).

Sirve para pasar a la plataforma los pagos que se llevaban en una planilla
(ej. el recupero mensual del cliente). Una fila = un pago, y pasa por la MISMA
lógica que "Registrar pago" en la ficha (`operaciones.registrar_pago`): el
capital descuenta el saldo, si lo deja en 0 la cobranza queda pagada (o
"Pendiente GGCC" si se marca), queda la gestión con el desglose y el pago
entra al recupero del mes de su fecha.

Dos casos especiales:
  - Cobranza que ya estaba cerrada como pagada sin pagos (entró como "Deuda
    saldada"): el pago se registra sin mover el saldo
    (`operaciones.registrar_pago_cuenta_cerrada`, `descuenta_saldo = False`);
    solo suma al recupero. El capital no puede pasar del monto asignado.
  - Cobranza con acuerdo vigente: el pago va a la cuota que diga la columna
    "N° cuota" o, si no viene, a la primera cuota sin pagar (salvo que el pago
    salde la deuda o sea anterior al acuerdo: entonces es un abono).

Los pagos se procesan por fecha (así las cuotas y el saldo avanzan en orden).
Un pago igual (misma cobranza, fecha y monto) ya registrado se salta: la
planilla se puede volver a subir. Una fila con error no deja nada a medias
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
                              clave_id, fecha, monto, normalizar, si_no, texto)
from app.indicadores import hoy_chile
from app.models.cliente import Cliente
from app.models.filial import Filial
from app.models.pago import Pago
from app.models.usuario import Usuario
from app.operaciones import (clp, es_cerrada_sin_pagos, momento_del_acuerdo, registrar_pago,
                             registrar_pago_cuenta_cerrada)
from app.schemas.pago import PagoCreate

COLUMNAS_PAGO: dict[str, list[str]] = {
    "numero": ["n cobranza", "numero cobranza", "nro cobranza", "numero de cobranza", "n de cobranza"],
    "id_externo": ["id cliente", "id", "id cuenta", "n cuenta", "numero cuenta", "cuenta"],
    "rut": ["rut deudor", "rut", "rut del deudor"],
    "cliente": ["cliente", "mandante"],
    "filial": ["filial", "sucursal", "clinica"],
    "llave": ["llave", "llave formula", "formula", "llave cuenta", "id llave"],
    "fecha": ["fecha pago", "fecha de pago", "fecha del pago", "fecha"],
    "monto": ["monto total", "monto", "total", "total recibido", "monto pagado", "monto del pago"],
    "capital": ["capital", "capital clinica", "saldo capital pagado"],
    "intereses": ["interes", "intereses", "interes clinica"],
    "honorarios": ["honorarios", "honorarios hadad", "honorarios estudio", "gastos de cobranza", "ggcc"],
    "comision": ["comision", "comision flow", "flow", "c flow"],
    "gastos_judiciales": ["gastos judiciales"],
    "forma_pago": ["forma de pago", "forma pago", "medio de pago"],
    "estado_pago": ["estado pago", "estado del pago", "estado", "tipo de pago"],
    "ggcc": ["quedan ggcc", "pendiente ggcc", "quedan gastos de cobranza"],
    "cuota": ["n cuota", "numero cuota", "numero de cuota", "cuota"],
    "comprobante": ["comprobante", "n comprobante", "numero comprobante", "numero de comprobante", "n operacion"],
    "observaciones": ["observaciones", "observacion", "comentario", "comentarios", "notas"],
}
FORMAS_PAGO = {
    "transferencia": "transferencia", "transferencia bancaria": "transferencia", "cheque": "cheque",
    "efectivo": "efectivo", "deposito": "deposito", "flow": "flow", "webpay": "flow", "pago en linea": "flow",
    "link de pago": "flow", "presencial": "presencial", "caja": "presencial", "pago directo": "presencial",
    "pago directo clinica": "presencial", "bonificacion": "bonificacion", "bonos": "bonificacion",
    "bono": "bonificacion", "otro": "otro",
}
SIN_FORMA = ("", "no informa", "sin informacion", "no sabe")


def _clave(titulo) -> Optional[str]:
    t = normalizar(titulo)
    if not t:
        return None
    return next((clave for clave, sinonimos in COLUMNAS_PAGO.items() if t in sinonimos), None)


def _monto(valor, clave: str, nombre: str) -> Decimal:
    try:
        m = monto(valor)
    except ValueError:
        raise ErrorFila(f"{nombre} inválido: {valor!r}", clave)
    if m is not None and m < 0:
        raise ErrorFila(f"{nombre} no puede ser negativo", clave)
    return m or Decimal(0)


def forma_desde_texto(valor, avisos: list) -> Optional[str]:
    t = normalizar(valor)
    if t in SIN_FORMA:
        return None
    if t in FORMAS_PAGO:
        return FORMAS_PAGO[t]
    primera = t.split()[0]
    if primera in FORMAS_PAGO:
        return FORMAS_PAGO[primera]
    avisos.append(f"forma de pago «{texto(valor)}» no reconocida: quedó como «otro»")
    return "otro"


def estado_desde_texto(valor) -> Optional[str]:
    """'PAGADO' → pagado; 'ABONO*' → abono; 'PIE', 'CUOTA 2/6' → cuota; 'Bonificación' → bonificacion."""
    t = normalizar(valor)
    if t.startswith("pagad"):
        return "pagado"
    if t.startswith("abon"):
        return "abono"
    if t.startswith("pie") or t.startswith("cuota"):
        return "cuota"
    if t.startswith("bonific"):
        return "bonificacion"
    return None


def _cobranza(db: Session, v, cliente_id, filiales):
    cid = cliente_id
    if texto(v("cliente")):
        n = texto(v("cliente")).lower()
        cid = next((c.id for c in db.query(Cliente).all()
                    if n in {(c.nombre_fantasia or "").lower(), c.razon_social.lower(), c.rut.lower()}), None)
        if cid is None:
            raise ErrorFila(f"El cliente '{texto(v('cliente'))}' no existe", "cliente")
    cobranza = _buscar_cobranza(db, v, cid, filiales)
    # Con N° y también ID cliente, los dos tienen que ser de la misma cuenta.
    id_fila = texto(v("id_externo"))
    if texto(v("numero")) and id_fila and clave_id(id_fila) != clave_id(cobranza.id_externo):
        raise ErrorFila(f"La cobranza N° {cobranza.numero} es del ID cliente {cobranza.id_externo or '(sin ID)'}, "
                        f"no del {id_fila}", "numero", "id_externo")
    return cobranza


def _cuota(cobranza, v, fecha_pago: date, capital: Decimal):
    """La cuota a la que va el pago (o None = abono libre)."""
    vigente = next((a for a in cobranza.acuerdos if a.estado == "vigente"), None)
    pedida = texto(v("cuota"))
    if pedida:
        try:
            numero = int(Decimal(pedida.lower().replace("pie", "0").split("/")[0].strip()))
        except Exception:  # noqa: BLE001
            raise ErrorFila(f"N° de cuota inválido: {pedida!r} (0 = pie)", "cuota")
        if vigente is None:
            raise ErrorFila("La fila indica una cuota, pero la cobranza no tiene un acuerdo vigente", "cuota")
        cuota = next((c for c in vigente.cuotas if c.numero_cuota == numero), None)
        if cuota is None:
            raise ErrorFila(f"El acuerdo vigente no tiene la cuota {numero}", "cuota")
        if cuota.estado == "pagada":
            raise ErrorFila(f"La cuota {numero} del acuerdo ya está pagada", "cuota")
        return cuota
    if vigente is None or fecha_pago < vigente.fecha_acuerdo or capital >= Decimal(cobranza.monto_actual):
        return None
    return next((c for c in sorted(vigente.cuotas, key=lambda c: c.numero_cuota) if c.estado != "pagada"), None)


def _fila(db: Session, usuario: Usuario, v, cliente_id, filiales, archivo: str, avisos_fila: list) -> tuple:
    """Procesa un pago. Devuelve ('creado', capital, como) o ('ya_existia', 0, None)."""
    cobranza = _cobranza(db, v, cliente_id, filiales)

    if v("fecha") in (None, ""):
        raise ErrorFila("Falta la fecha del pago", "fecha")
    fecha_pago = fecha(v("fecha"))
    if fecha_pago is None:
        raise ErrorFila(f"Fecha del pago inválida: {v('fecha')!r}", "fecha")
    hoy = hoy_chile()
    if fecha_pago > hoy:
        raise ErrorFila("La fecha del pago no puede ser futura", "fecha")

    total = _monto(v("monto"), "monto", "Monto total")
    partes = {k: _monto(v(k), k, nombre) for k, nombre in (
        ("capital", "Capital"), ("intereses", "Interés"), ("honorarios", "Honorarios"), ("comision", "Comisión"),
        ("gastos_judiciales", "Gastos judiciales"))}
    suma = sum(partes.values(), Decimal(0))
    if not total and not suma:
        raise ErrorFila("Falta el monto del pago (Monto total o el desglose)", "monto")
    total = total or suma
    cerrada = es_cerrada_sin_pagos(db, cobranza)
    if not suma:
        # Sin desglose: todo a capital, hasta lo que se debe (como "Ya pagada" en la ficha).
        tope = Decimal(cobranza.monto_actual) if not cerrada else Decimal(cobranza.monto_original or 0)
        partes["capital"] = min(total, tope)
        partes["honorarios"] = total - partes["capital"]
        avisos_fila.append("sin desglose: el monto se cargó como capital (hasta la deuda) y el resto como honorarios")
    elif abs(suma - total) >= Decimal("0.5"):
        raise ErrorFila(f"El desglose ({clp(suma)}) no suma el monto total ({clp(total)})", "monto", "capital")
    else:
        total = suma

    # Ya cargado (misma cobranza, fecha y monto): se salta, así la planilla se puede volver a subir.
    if db.query(Pago.id).filter(Pago.cobranza_id == cobranza.id, Pago.anulado_at.is_(None),
                                Pago.fecha_pago == fecha_pago, Pago.monto == total).first():
        return "ya_existia", Decimal(0), None

    estado_texto = texto(v("estado_pago"))
    estado = estado_desde_texto(estado_texto)
    quedan_ggcc = bool(si_no(v("ggcc")))
    forma = forma_desde_texto(v("forma_pago"), avisos_fila)
    comprobante = texto(v("comprobante"))[:100] or None
    observaciones = texto(v("observaciones"))[:2000] or None
    momento = momento_del_acuerdo(fecha_pago)
    nota = (f" Pago del {fecha_pago.strftime('%d-%m-%Y')} cargado el {hoy.strftime('%d-%m-%Y')}"
            f" desde la planilla «{archivo or 'sin nombre'}».")

    if cerrada:
        if texto(v("cuota")):
            raise ErrorFila("La cobranza ya está cerrada como pagada: el pago no va a una cuota", "cuota")
        if quedan_ggcc:
            avisos_fila.append("cobranza ya cerrada: no se marcó Pendiente GGCC (marcarla a mano si corresponde)")
        cuota, como = None, "cerrada"
    elif cobranza.estado in ciclo.ESTADOS_TERMINALES:
        if cobranza.estado == "pagada":
            raise ErrorFila(f"La cobranza N° {cobranza.numero} ya está pagada y sus pagos suman el monto asignado: "
                            "revisa si este pago ya está registrado", "?numero", "?id_externo")
        raise ErrorFila(f"La cobranza N° {cobranza.numero} está cerrada ({cobranza.estado}): no recibe pagos",
                        "?numero", "?id_externo")
    else:
        cuota = _cuota(cobranza, v, fecha_pago, partes["capital"])
        como = "cuota" if cuota is not None else "abierta"
    if cuota is not None:
        estado = "cuota"
    elif estado is None or (estado == "cuota" and not cerrada):
        estado = "pagado" if cerrada or partes["capital"] >= Decimal(cobranza.monto_actual) else "abono"
    try:
        datos = PagoCreate(cobranza_id=cobranza.id, cuota_id=cuota.id if cuota is not None else None,
                           fecha_pago=fecha_pago, monto=total, forma_pago=forma, numero_comprobante=comprobante,
                           estado_pago=estado, descripcion_estado=estado_texto[:200] or None,
                           observaciones=observaciones, quedan_ggcc=quedan_ggcc and not cerrada, **partes)
    except ValidationError as e:
        raise ErrorFila("; ".join(x["msg"].removeprefix("Value error, ") for x in e.errors()), "monto")
    try:
        if cerrada:
            registrar_pago_cuenta_cerrada(db, cobranza, datos, usuario, momento=momento, nota=nota)
        else:
            estado_antes = cobranza.estado
            registrar_pago(db, cobranza, datos, usuario, momento=momento, nota=nota)
            if cobranza.estado == "pagada" and estado_antes != "pagada":
                avisos_fila.append("el pago saldó la cuenta: la cobranza quedó pagada")
            elif quedan_ggcc and cobranza.situacion == "solo_gastos":
                avisos_fila.append("capital pagado: la cobranza quedó Pendiente GGCC")
    except HTTPException as e:
        raise ErrorFila(str(e.detail), "capital")
    db.flush()
    return "creado", partes["capital"], como


AVISO_COMO = {
    "cerrada": "cobranza ya cerrada como pagada: el pago solo suma al recupero (no cambia el saldo)",
    "cuota": "pago aplicado a una cuota del acuerdo vigente",
}


def cargar_pagos(db: Session, usuario: Usuario, contenido: bytes, cliente_id: Optional[UUID],
                 archivo: str = "", avance: Avance = lambda n, total=None: None, simular: bool = False) -> dict:
    """simular=True: hace todo (en orden, con los saldos que van quedando) y al final lo deshace."""
    res = Resultado()
    creados = ya_existian = 0
    capital_total = Decimal(0)
    try:
        libro = abrir_libro(contenido)
    except Exception:
        raise ValueError("No se pudo leer el archivo. ¿Es un Excel .xlsx válido?")
    # La hoja abierta o, si esa no trae pagos (ej. un resumen), la primera que sí.
    activa = libro.active.title if libro.active is not None else None
    for ws in sorted(libro.worksheets, key=lambda h: h.title != activa):
        filas = list(ws.iter_rows(values_only=True))
        reconocidas = [sum(1 for x in f if _clave(x)) for f in filas[:10]]
        if reconocidas and max(reconocidas) >= 3:
            break
    else:
        raise ValueError("No se reconocen las columnas: usa el formato de pagos.")
    if len(libro.worksheets) > 1:
        res.avisos[f"el archivo trae varias hojas: se cargó solo «{ws.title}»"] += 1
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
    if "fecha" not in m:
        raise ValueError("Falta la columna Fecha pago.")
    if not ({"monto", "capital"} & set(m)):
        raise ValueError("Falta la columna Monto total (o Capital).")

    filiales = [(f.cliente_id, normalizar(f.nombre).replace(" ", ""), f.id) for f in db.query(Filial).all()]
    datos = [(i_titulos + 2 + n, f) for n, f in enumerate(filas[i_titulos + 1:])
             if f and any(x not in (None, "") and str(x).strip() for x in f)]
    i_fecha = m["fecha"]
    # Por fecha: las cuotas y el saldo de una misma cobranza avanzan en orden.
    datos.sort(key=lambda d: (fecha(d[1][i_fecha]) if i_fecha < len(d[1]) and fecha(d[1][i_fecha]) else date.min,
                              d[0]))
    externo = db.begin_nested() if simular else None
    avance(0, len(datos))
    for hechas, (numero_fila, fila) in enumerate(datos, start=1):
        res.filas += 1

        def v(clave):
            i = m.get(clave)
            return fila[i] if i is not None and i < len(fila) else None

        punto = db.begin_nested()
        avisos_fila: list = []
        try:
            resultado, capital, como = _fila(db, usuario, v, cliente_id, filiales, archivo, avisos_fila)
            punto.commit()
            if resultado == "creado":
                creados += 1
                capital_total += capital
                if como in AVISO_COMO:
                    res.avisos[AVISO_COMO[como]] += 1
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
    if externo is not None:
        externo.rollback()
    db.commit()
    res.errores.sort(key=lambda e: e["fila"])
    return {**res.dict(), "pagos_creados": creados, "ya_existian": ya_existian,
            "capital_cargado": float(capital_total), "simulacion": simular}
