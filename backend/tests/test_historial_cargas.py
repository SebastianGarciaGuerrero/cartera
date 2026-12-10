"""Historial de cargas masivas (admin): listado con filtros y deshacer una carga completa."""

from io import BytesIO

from openpyxl import Workbook

from app.operaciones import sumar_meses
from app.indicadores import hoy_chile
from tests.conftest import agregar_usuario, crear_cartera, crear_organizacion, login, rut_valido
from tests.test_carga_acuerdos import TITULOS as TITULOS_ACUERDOS
from tests.test_negocio import _excel, cargar


def _planilla_cobranzas(filas) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(["RUT deudor", "Nombre deudor", "ID cliente", "Monto deuda"])
    for f in filas:
        ws.append(f)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _cliente(cliente_http, h, n):
    return cliente_http.post("/api/clientes/", headers=h,
                             json={"rut": rut_valido(n), "razon_social": f"Clínica {n} SpA"}).json()["id"]


def _historial(cliente_http, h, **params):
    r = cliente_http.get("/api/importar/historial", headers=h, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_historial_lista_cargas_con_filtros_y_solo_admin(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cliente = _cliente(cliente_http, h, 900)
    otro = _cliente(cliente_http, h, 901)
    cargar(cliente_http, h, "/api/importar/cobranzas",
           _planilla_cobranzas([[rut_valido(902), "Ana Uno", "H-1", 100000], [rut_valido(903), "Bea Dos", "H-2", 200000]]),
           {"cliente_id": cliente})
    cargar(cliente_http, h, "/api/importar/cobranzas",
           _planilla_cobranzas([[rut_valido(904), "Carla Tres", "H-3", 300000]]), {"cliente_id": otro})
    # Una revisión (no guarda nada) no aparece salvo que se pida.
    cargar(cliente_http, h, "/api/importar/cobranzas",
           _planilla_cobranzas([[rut_valido(905), "Dani Cuatro", "H-4", 300000]]),
           {"cliente_id": otro, "simular": "true"})

    datos = _historial(cliente_http, h)
    assert datos["total"] == 2
    primera, segunda = datos["items"]
    assert primera["clientes"] == ["Clínica 901 SpA"] and segunda["clientes"] == ["Clínica 900 SpA"]
    assert segunda["resumen"]["cobranzas_creadas"] == 2 and segunda["puede_deshacer"]
    assert segunda["creado_por_nombre"] and segunda["tipo_nombre"] == "Cobranzas"
    assert [p["id"] for p in datos["personas"]] == [str(org_a["usuario_id"])]

    assert _historial(cliente_http, h, cliente_id=cliente)["total"] == 1
    assert _historial(cliente_http, h, revisiones=True)["total"] == 3
    assert _historial(cliente_http, h, tipo="carga_gestiones")["total"] == 0
    assert _historial(cliente_http, h, q="carga", por_pagina=5, pagina=1)["total"] == 2
    hoy = hoy_chile().isoformat()
    assert _historial(cliente_http, h, desde=hoy, hasta=hoy)["total"] == 2

    # Otra organización no ve estas cargas; quien no es admin, tampoco.
    otra = crear_organizacion()
    assert _historial(cliente_http, login(cliente_http, otra["email"]))["total"] == 0
    ho = login(cliente_http, agregar_usuario(org_a["org_id"], "operador"))
    assert cliente_http.get("/api/importar/historial", headers=ho).status_code == 403
    r = cliente_http.post(f"/api/importar/trabajos/{primera['id']}/deshacer", headers=ho, json={"motivo": "error"})
    assert r.status_code == 403


def test_deshacer_carga_de_cobranzas_y_volver_a_subirla(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cliente = _cliente(cliente_http, h, 910)
    planilla = _planilla_cobranzas([[rut_valido(911), "Eva Uno", "D-1", 100000],
                                    [rut_valido(912), "Fran Dos", "D-2", 200000]])
    cargar(cliente_http, h, "/api/importar/cobranzas", planilla, {"cliente_id": cliente})
    [carga] = _historial(cliente_http, h)["items"]
    cobranzas = cliente_http.get("/api/cobranzas/", headers=h, params={"cliente_id": cliente}).json()
    cobranzas = cobranzas["items"] if isinstance(cobranzas, dict) else cobranzas
    assert len(cobranzas) == 2
    # A una le registran un abono: esa ya tiene trabajo y se conserva.
    con_pago = next(c for c in cobranzas if c["id_externo"] == "D-2")
    r = cliente_http.post("/api/pagos/", headers=h, json={"cobranza_id": con_pago["id"], "monto": 50000, "capital": 50000})
    assert r.status_code in (200, 201), r.text

    r = cliente_http.post(f"/api/importar/trabajos/{carga['id']}/deshacer", headers=h, json={"motivo": "Planilla mala"})
    assert r.status_code == 200, r.text
    assert r.json()["deshechas"] == 1 and r.json()["conservadas"] == 1
    sin_pago = next(c for c in cobranzas if c["id_externo"] == "D-1")
    detalle = cliente_http.get(f"/api/cobranzas/{sin_pago['id']}", headers=h).json()
    assert detalle["estado"] == "eliminada" and detalle["motivo_cierre"] == "carga_deshecha"
    gestiones = cliente_http.get("/api/gestiones/", headers=h, params={"cobranza_id": sin_pago["id"]}).json()
    assert any("CARGA DESHECHA" in g["descripcion"] and "Planilla mala" in g["descripcion"] for g in gestiones)
    assert cliente_http.get(f"/api/cobranzas/{con_pago['id']}", headers=h).json()["estado"] == "activa"

    [item] = _historial(cliente_http, h)["items"]
    assert item["deshecha"] == 1 and not item["puede_deshacer"] and item["deshacer"]["motivo"] == "Planilla mala"
    assert _historial(cliente_http, h, estado="deshecha")["total"] == 1
    assert _historial(cliente_http, h, estado="vigente")["total"] == 0
    r = cliente_http.post(f"/api/importar/trabajos/{carga['id']}/deshacer", headers=h, json={"motivo": "otra vez"})
    assert r.status_code == 409

    # La planilla corregida se vuelve a subir: D-1 entra como nueva, D-2 ya estaba.
    res = cargar(cliente_http, h, "/api/importar/cobranzas", planilla, {"cliente_id": cliente})
    assert res["cobranzas_creadas"] == 1 and res["ya_existian"] == 1, res


def test_deshacer_carga_de_acuerdos_anula_sus_pagos(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    c = crear_cartera(cliente_http, h, monto=500000, n=920)
    inicio = sumar_meses(hoy_chile(), -4)
    contenido = _excel([
        TITULOS_ACUERDOS,
        ["EXT-920", inicio, 100000, "Sí", 100000, 3, sumar_meses(inicio, 1), 2, None, None, None, None,
         "Transferencia", "Vigente", "", ""],
    ])
    res = cargar(cliente_http, h, "/api/importar/acuerdos", contenido, {"cliente_id": c["cliente_id"]})
    assert res["acuerdos_creados"] == 1, res
    cob = cliente_http.get(f"/api/cobranzas/{c['cobranza_id']}", headers=h).json()
    assert float(cob["monto_actual"]) == 200000 and cob["estado"] == "acuerdo_pago"

    [carga] = _historial(cliente_http, h, tipo="carga_acuerdos")["items"]
    assert carga["clientes"] == ["Mandante 920 SpA"]
    r = cliente_http.post(f"/api/importar/trabajos/{carga['id']}/deshacer", headers=h, json={"motivo": "Fechas malas"})
    assert r.status_code == 200, r.text
    assert r.json()["deshechos"] == 1 and r.json()["pagos_anulados"] == 3

    cob = cliente_http.get(f"/api/cobranzas/{c['cobranza_id']}", headers=h).json()
    assert float(cob["monto_actual"]) == 500000 and cob["estado"] == "activa"
    [a] = cliente_http.get("/api/acuerdos/", params={"cobranza_id": c["cobranza_id"]}, headers=h).json()
    assert a["estado"] == "anulado"
    pagos = cliente_http.get("/api/pagos/", params={"cobranza_id": c["cobranza_id"]}, headers=h).json()
    assert pagos and all(p["anulado_at"] for p in pagos)

    # La planilla corregida se puede volver a subir: el anulado no cuenta como "ya cargado".
    res = cargar(cliente_http, h, "/api/importar/acuerdos", contenido, {"cliente_id": c["cliente_id"]})
    assert res["acuerdos_creados"] == 1, res


def test_deshacer_carga_de_gestiones_desde_el_historial(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    c = crear_cartera(cliente_http, h, n=930)
    contenido = _excel([["ID cliente", "Gestión"], ["EXT-930", "Llamado viejo 1"], ["EXT-930", "Llamado viejo 2"]])
    res = cargar(cliente_http, h, "/api/importar/gestiones", contenido, {"cliente_id": c["cliente_id"]})
    assert res["gestiones_creadas"] == 2, res
    [carga] = _historial(cliente_http, h, tipo="carga_gestiones")["items"]
    assert carga["clientes"] == ["Mandante 930 SpA"]
    r = cliente_http.post(f"/api/importar/trabajos/{carga['id']}/deshacer", headers=h, json={"motivo": "Duplicada"})
    assert r.status_code == 200 and r.json()["deshechas"] == 2, r.text
    gestiones = cliente_http.get("/api/gestiones/", headers=h, params={"cobranza_id": c["cobranza_id"]}).json()
    assert not any("Llamado viejo" in g["descripcion"] for g in gestiones)
