"""Carga masiva de pagos (POST /api/importar/pagos)."""

from app.indicadores import hoy_chile
from app.operaciones import sumar_meses
from tests.conftest import login
from tests.test_negocio import _excel, cargar
from tests.test_operacion_real import _cliente, _fila, _libro

TITULOS = ["N° cobranza", "Filial", "ID cliente", "RUT deudor", "Deudor", "Fecha pago", "Monto total", "Capital",
           "Interés", "Honorarios", "Comisión", "Forma de pago", "Estado pago", "Quedan GGCC", "Observaciones",
           "Hoja del recupero", "Cómo entra", "Saldo hoy en plataforma", "Saldo después", "Avisos"]


def _pago(numero=None, filial="Santiago", id_cuenta=None, fecha=None, total=None, capital=None, interes=0,
          honorarios=0, comision=0, forma="Transferencia", estado="Abono", ggcc="", obs="Recupero"):
    # Las columnas de control del final (saldo, avisos…) no se leen.
    return [numero, filial, id_cuenta, None, "Deudor", fecha, total, capital, interes, honorarios, comision, forma,
            estado, ggcc, obs, "Junio", "Cobranza abierta", 999999999, 0, "aviso"]


def _cartera(cliente_http, h, n):
    """Cliente con cuatro cuentas en Santiago: 1001-1 abierta, 1002-2 saldada (sin pagos), 1003-3 y 1004-K abiertas."""
    cliente = _cliente(cliente_http, h, n)
    cargar(cliente_http, h, "/api/importar/cobranzas", _libro({"Santiago": [
        _fila("SANTIAGO", "1001-1", n + 1, monto=300000),
        _fila("SANTIAGO", "1002-2", n + 2, monto=300000, estado="Deuda saldada"),
        _fila("SANTIAGO", "1003-3", n + 3, monto=200000),
        _fila("SANTIAGO", "1004-K", n + 4, monto=100000),
    ]}), {"cliente_id": cliente})
    cobs = cliente_http.get("/api/cobranzas/", params={"cliente_id": cliente}, headers=h).json()
    return cliente, {c["id_externo"]: c for c in cobs}


def _cob(cliente_http, h, cid):
    return cliente_http.get(f"/api/cobranzas/{cid}", headers=h).json()


def _pagos(cliente_http, h, cid):
    return cliente_http.get("/api/pagos/", params={"cobranza_id": cid}, headers=h).json()


def test_pagos_en_cuenta_abierta_cerrada_y_ggcc(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cliente, cobs = _cartera(cliente_http, h, 700)
    abierta, saldada, ggcc = cobs["1001-1"], cobs["1002-2"], cobs["1003-3"]
    assert saldada["estado"] == "pagada" and float(saldada["monto_actual"]) == 0
    hoy = hoy_chile()
    hace4, hace3, hace2 = sumar_meses(hoy, -4), sumar_meses(hoy, -3), sumar_meses(hoy, -2)
    contenido = _excel([
        TITULOS,
        # Desordenadas: se procesan por fecha.
        _pago(id_cuenta="1001-1", fecha=hace2, total=218000, capital=200000, honorarios=18000,
              forma="PAGO DIRECTO", estado="PAGADO"),
        _pago(id_cuenta="1001-1", fecha=hace3, total=110000, capital=100000, interes=1000, honorarios=9000),
        _pago(numero=saldada["numero"], id_cuenta="1002-2", fecha=hace4, total=None, capital=300000,
              honorarios=27000, forma="FLOW", estado="PAGADO"),
        _pago(id_cuenta="1003-3", fecha=None, capital=200000, ggcc="Sí", estado="ABONO*"),
        _pago(id_cuenta="1003-3", fecha=hace3, capital=200000, ggcc="Sí", estado="ABONO*", forma="NO INFORMA"),
        _pago(id_cuenta="1001-1", fecha=hoy, total=50000, capital=50000),   # ya quedó pagada
        _pago(numero=abierta["numero"], id_cuenta="1003-3", fecha=hoy, total=1000, capital=1000),  # N° de otra
        _pago(id_cuenta="1003-3", fecha=hoy, total=5000, capital=4000),     # desglose no suma
        _pago(id_cuenta="1004-k", fecha=hace3, total=10000, capital=10000),  # k minúscula: es 1004-K
    ])

    # Revisión: hace todo en orden (con los saldos que van quedando) y no guarda nada.
    rev = cargar(cliente_http, h, "/api/importar/pagos", contenido, {"cliente_id": cliente, "simular": "true"})
    assert rev["simulacion"] and rev["pagos_creados"] == 5 and rev["total_errores"] == 4, rev
    assert rev["capital_cargado"] == 810000
    assert _pagos(cliente_http, h, abierta["id"]) == []
    assert float(_cob(cliente_http, h, abierta["id"])["monto_actual"]) == 300000

    res = cargar(cliente_http, h, "/api/importar/pagos", contenido, {"cliente_id": cliente})
    assert res["pagos_creados"] == 5 and res["total_errores"] == 4, res
    assert float(_cob(cliente_http, h, cobs["1004-K"]["id"])["monto_actual"]) == 90000
    errores = {e["fila"]: e["error"] for e in res["errores"]}
    assert set(errores) == {5, 7, 8, 9}
    assert "Falta la fecha" in errores[5] and "ya está pagada" in errores[7]
    assert "es del ID cliente 1001-1" in errores[8] and "no suma" in errores[9]
    assert any("solo suma al recupero" in a for a in res["avisos"])
    assert res["excel_errores"] if "excel_errores" in res else "correccion" in res

    # Abierta: los dos pagos descuentan y el segundo la salda.
    cob = _cob(cliente_http, h, abierta["id"])
    assert float(cob["monto_actual"]) == 0 and cob["estado"] == "pagada"
    pagos = sorted(_pagos(cliente_http, h, abierta["id"]), key=lambda p: p["fecha_pago"])
    assert [p["fecha_pago"] for p in pagos] == [hace3.isoformat(), hace2.isoformat()]
    assert [p["estado_pago"] for p in pagos] == ["abono", "pagado"]
    assert pagos[1]["forma_pago"] == "presencial" and pagos[1]["descripcion_estado"] == "PAGADO"
    assert all(p["descuenta_saldo"] for p in pagos)
    # La gestión del pago queda en su fecha, diciendo de qué planilla vino.
    gestiones = cliente_http.get("/api/gestiones/", params={"cobranza_id": abierta["id"]}, headers=h).json()
    abono = next(g for g in gestiones if g["descripcion"].startswith("Se realizó un abono por un total de $110.000"))
    assert abono["fecha_gestion"][:10] == hace3.isoformat() and "desde la planilla «carga.xlsx»" in abono["descripcion"]

    # Saldada sin pagos: el pago entra al recupero y no cambia nada de la cobranza.
    cob = _cob(cliente_http, h, saldada["id"])
    assert float(cob["monto_actual"]) == 0 and cob["estado"] == "pagada"
    [historico] = _pagos(cliente_http, h, saldada["id"])
    assert not historico["descuenta_saldo"] and float(historico["monto"]) == 327000
    assert float(historico["capital"]) == 300000 and historico["forma_pago"] == "flow"

    # Pendiente GGCC: capital pagado, la cobranza sigue abierta.
    cob = _cob(cliente_http, h, ggcc["id"])
    assert float(cob["monto_actual"]) == 0 and cob["estado"] == "activa" and cob["situacion"] == "solo_gastos"
    [p] = _pagos(cliente_http, h, ggcc["id"])
    assert p["forma_pago"] is None and float(p["honorarios"]) == 0

    # Volver a subir la misma planilla no duplica.
    otra_vez = cargar(cliente_http, h, "/api/importar/pagos", contenido, {"cliente_id": cliente})
    assert otra_vez["pagos_creados"] == 0 and otra_vez["ya_existian"] == 5

    # Anular el pago de la cuenta ya cerrada no la reabre ni le devuelve saldo.
    r = cliente_http.post(f"/api/pagos/{historico['id']}/anular", headers=h, json={"motivo": "Prueba"})
    assert r.status_code == 200, r.text
    cob = _cob(cliente_http, h, saldada["id"])
    assert float(cob["monto_actual"]) == 0 and cob["estado"] == "pagada"

    # Deshacer la carga: anula sus pagos y las cuentas vuelven a como estaban.
    carga = next(t for t in cliente_http.get("/api/importar/historial", headers=h).json()["items"]
                 if t["tipo"] == "carga_pagos" and t["resumen"].get("pagos_creados") == 5)
    assert carga["tipo_nombre"] == "Pagos" and carga["puede_deshacer"]
    r = cliente_http.post(f"/api/importar/trabajos/{carga['id']}/deshacer", headers=h, json={"motivo": "Planilla mala"})
    assert r.status_code == 200, r.text
    assert r.json()["pagos_anulados"] == 4  # el quinto ya estaba anulado
    cob = _cob(cliente_http, h, abierta["id"])
    assert float(cob["monto_actual"]) == 300000 and cob["estado"] == "activa"
    cob = _cob(cliente_http, h, ggcc["id"])
    assert float(cob["monto_actual"]) == 200000 and cob["estado"] == "activa" and cob["situacion"] is None
    cob = _cob(cliente_http, h, saldada["id"])
    assert float(cob["monto_actual"]) == 0 and cob["estado"] == "pagada"


def test_pagos_a_las_cuotas_del_acuerdo_y_tope_de_cuenta_cerrada(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cliente, cobs = _cartera(cliente_http, h, 720)
    con_acuerdo, saldada = cobs["1001-1"], cobs["1002-2"]
    hoy = hoy_chile()
    inicio = sumar_meses(hoy, -4)
    primera = sumar_meses(inicio, 1)
    res = cargar(cliente_http, h, "/api/importar/acuerdos", _excel([
        ["N° cobranza", "Fecha acuerdo", "Monto cuota", "N° cuotas", "Primera cuota"],
        [con_acuerdo["numero"], inicio, 50000, 6, primera],
    ]))
    assert res["acuerdos_creados"] == 1, res

    res = cargar(cliente_http, h, "/api/importar/pagos", _excel([
        ["N° cobranza", "Fecha pago", "Monto total", "Capital", "N° cuota", "Estado pago"],
        [con_acuerdo["numero"], sumar_meses(inicio, -1), 20000, 20000, None, "Abono"],  # antes del acuerdo
        [con_acuerdo["numero"], primera, 50000, 50000, None, "CUOTA 1/6"],              # a la primera sin pagar
        [con_acuerdo["numero"], sumar_meses(primera, 1), 50000, 50000, 3, "CUOTA 3/6"],  # la que dice la fila
        [con_acuerdo["numero"], sumar_meses(primera, 1), 50000, 50000, 3, "CUOTA 3/6"],  # repetida: se salta
        [con_acuerdo["numero"], hoy, 10000, 10000, 9, ""],                               # no existe
        [saldada["numero"], hace := sumar_meses(hoy, -2), 200000, 200000, None, "Pagado"],
        [saldada["numero"], hace, 150000, 150000, None, "Pagado"],                       # pasa del asignado
    ]), {"cliente_id": cliente})
    assert res["pagos_creados"] == 4 and res["ya_existian"] == 1 and res["total_errores"] == 2, res
    errores = {e["fila"]: e["error"] for e in res["errores"]}
    assert "no tiene la cuota 9" in errores[6] and "supera lo que falta" in errores[8]

    acuerdo = cliente_http.get("/api/acuerdos/", params={"cobranza_id": con_acuerdo["id"]}, headers=h).json()[0]
    detalle = cliente_http.get(f"/api/acuerdos/{acuerdo['id']}", headers=h).json()
    estados = {q["numero_cuota"]: q["estado"] for q in detalle["cuotas"]}
    assert estados[1] == "pagada" and estados[2] == "pendiente" and estados[3] == "pagada"
    pagos = _pagos(cliente_http, h, con_acuerdo["id"])
    assert sorted(p["numero_cuota"] or 0 for p in pagos) == [0, 1, 3]
    assert float(_cob(cliente_http, h, con_acuerdo["id"])["monto_actual"]) == 300000 - 120000
