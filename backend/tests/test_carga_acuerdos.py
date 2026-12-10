"""Carga masiva de acuerdos de pago con sus pagos (POST /api/importar/acuerdos)."""

from app.indicadores import hoy_chile  # noqa: F401
from app.operaciones import sumar_meses
from tests.conftest import crear_cartera, login
from tests.test_negocio import XLSX, _excel, cargar

TITULOS = ["ID", "Fecha acuerdo", "Pie", "Pie pagado", "Monto cuota", "N cuotas", "1a cuota", "Cuotas pagadas",
           "Capital clínica", "Interés clínica", "Honorarios estudio", "Comisión Flow", "Forma de pago",
           "Estado", "Etapas", "Observaciones"]


def _fechas():
    hoy = hoy_chile()
    inicio = sumar_meses(hoy, -4)
    return inicio, sumar_meses(inicio, 1)


def _acuerdos(cliente_http, h, cobranza_id):
    return cliente_http.get("/api/acuerdos/", params={"cobranza_id": cobranza_id}, headers=h).json()


def _cobranza(cliente_http, h, cobranza_id):
    return cliente_http.get(f"/api/cobranzas/{cobranza_id}", headers=h).json()


def test_acuerdo_con_pie_cuotas_pagadas_desglose_y_etapas(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    c = crear_cartera(cliente_http, h, monto=500000, n=61)
    inicio, primera = _fechas()
    contenido = _excel([
        TITULOS,
        ["EXT-61", inicio, 100000, "Sí", 110000, 3, primera, 2, 100000, 2000, 6000, 2000, "Transferencia",
         "Vigente", "Autorizado, tarjeta enrolada", "Plan por Flow"],
    ])
    res = cargar(cliente_http, h, "/api/importar/acuerdos", contenido, {"cliente_id": c["cliente_id"]})
    assert res["acuerdos_creados"] == 1 and res["total_errores"] == 0, res

    [a] = _acuerdos(cliente_http, h, c["cobranza_id"])
    assert a["estado"] == "vigente" and float(a["monto_total_acordado"]) == 430000
    assert a["fecha_acuerdo"] == inicio.isoformat() and float(a["capital"]) == 300000
    assert set(a["etapas"]) == {"aceptado", "tarjeta"}
    detalle = cliente_http.get(f"/api/acuerdos/{a['id']}", headers=h).json()
    estados = {q["numero_cuota"]: q["estado"] for q in detalle["cuotas"]}
    assert estados == {0: "pagada", 1: "pagada", 2: "pagada", 3: "pendiente"}
    cuota1 = next(q for q in detalle["cuotas"] if q["numero_cuota"] == 1)
    assert float(cuota1["honorarios"]) == 6000 and float(cuota1["comision"]) == 2000

    # Solo el capital descuenta: pie (todo capital, sin desglose) + 2 × 100.000.
    cob = _cobranza(cliente_http, h, c["cobranza_id"])
    assert float(cob["monto_actual"]) == 500000 - 100000 - 200000 and cob["estado"] == "acuerdo_pago"
    pagos = cliente_http.get("/api/pagos/", params={"cobranza_id": c["cobranza_id"]}, headers=h).json()
    assert len(pagos) == 3 and {p["forma_pago"] for p in pagos} == {"transferencia"}
    assert sorted(p["fecha_pago"] for p in pagos)[-1] == sumar_meses(primera, 1).isoformat()

    # Volver a subir la misma planilla no duplica.
    res = cargar(cliente_http, h, "/api/importar/acuerdos", contenido, {"cliente_id": c["cliente_id"]})
    assert res["acuerdos_creados"] == 0 and res["ya_existian"] == 1
    assert len(_acuerdos(cliente_http, h, c["cobranza_id"])) == 1


def test_acuerdo_pagado_suspendido_y_errores(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    pagado = crear_cartera(cliente_http, h, monto=90000, n=62)
    suspendido = crear_cartera(cliente_http, h, monto=300000, n=63)
    inicio, primera = _fechas()
    contenido = _excel([
        ["N° cobranza", "Monto cuota", "N° cuotas", "Primera cuota", "Cuotas pagadas", "Estado", "Observaciones",
         "Monto total"],
        [pagado["numero"], 30000, 3, primera, 0, "PAGADO", "Deuda saldada", None],
        [suspendido["numero"], 50000, 4, primera, 1, "SUSPENDIDO", "Problemas económicos", None],
        [999999, 10000, 2, primera, 0, "", "", None],
        [suspendido["numero"], 10000, 2, primera, 0, "", "", 50000],
        [suspendido["numero"], 10000, 2, primera, 5, "", "", None],
    ])
    res = cargar(cliente_http, h, "/api/importar/acuerdos", contenido)
    assert res["acuerdos_creados"] == 2, res
    errores = {e["fila"]: e["error"] for e in res["errores"]}
    assert set(errores) == {4, 5, 6}
    assert "No existe la cobranza" in errores[4] and "no cuadra" in errores[5]
    assert "más que las cuotas" in errores[6]
    assert res["excel_errores"] is True

    [a] = _acuerdos(cliente_http, h, pagado["cobranza_id"])
    assert a["estado"] == "cumplido"
    assert _cobranza(cliente_http, h, pagado["cobranza_id"])["estado"] == "pagada"

    [b] = _acuerdos(cliente_http, h, suspendido["cobranza_id"])
    assert b["estado"] == "incumplido" and b["motivo_termino"] == "Problemas económicos"
    cob = _cobranza(cliente_http, h, suspendido["cobranza_id"])
    assert cob["estado"] == "activa" and float(cob["monto_actual"]) == 250000


def test_revisar_sin_guardar_y_cobranza_cerrada(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    c = crear_cartera(cliente_http, h, monto=200000, n=64)
    inicio, primera = _fechas()
    contenido = _excel([["ID", "Monto cuota", "N cuotas", "1a cuota", "Cuotas pagadas"],
                        ["EXT-64", 100000, 2, primera, 2]])
    res = cargar(cliente_http, h, "/api/importar/acuerdos", contenido,
                 {"cliente_id": c["cliente_id"], "simular": "true"})
    assert res["simulacion"] is True and res["acuerdos_creados"] == 1
    assert _acuerdos(cliente_http, h, c["cobranza_id"]) == []
    assert float(_cobranza(cliente_http, h, c["cobranza_id"])["monto_actual"]) == 200000

    # De verdad: las dos cuotas pagan todo y la cobranza queda pagada; otro acuerdo ya no entra.
    res = cargar(cliente_http, h, "/api/importar/acuerdos", contenido, {"cliente_id": c["cliente_id"]})
    assert res["acuerdos_creados"] == 1
    assert _cobranza(cliente_http, h, c["cobranza_id"])["estado"] == "pagada"
    otro = _excel([["ID", "Monto cuota", "N cuotas", "1a cuota"], ["EXT-64", 5000, 2, primera]])
    res = cargar(cliente_http, h, "/api/importar/acuerdos", otro, {"cliente_id": c["cliente_id"]})
    assert res["acuerdos_creados"] == 0 and "cerrada" in res["errores"][0]["error"]


def test_plantilla_y_permiso(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    r = cliente_http.get("/api/importar/plantilla-acuerdos", headers=h)
    assert r.status_code == 200 and r.headers["content-type"].startswith(XLSX)
