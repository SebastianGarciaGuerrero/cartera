"""
El admin cambia el monto de una cobranza (no es un pago) y el estado
"Pendiente GGCC": el capital está pagado y quedan los gastos de cobranza.
"""

from tests.conftest import agregar_usuario, crear_cartera, login


def _cobranza(cliente_http, h, cid):
    return cliente_http.get(f"/api/cobranzas/{cid}", headers=h).json()


def _gestiones(cliente_http, h, cid):
    return cliente_http.get("/api/gestiones/", headers=h, params={"cobranza_id": cid}).json()


def test_admin_cambia_el_monto_sin_que_sea_pago(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cid = crear_cartera(cliente_http, h, monto=299_396, n=701)["cobranza_id"]

    r = cliente_http.post(f"/api/cobranzas/{cid}/monto", headers=h,
                          json={"monto_actual": 13_835, "motivo": "Descuento por resolución de reclamo"})
    assert r.status_code == 200, r.text
    cob = _cobranza(cliente_http, h, cid)
    assert float(cob["monto_actual"]) == 13_835 and float(cob["monto_original"]) == 299_396
    assert cob["estado"] == "activa"
    texto = _gestiones(cliente_http, h, cid)[0]["descripcion"]
    assert "MONTO MODIFICADO: de $299.396 a $13.835" in texto and "No es un pago" in texto
    assert "Descuento por resolución de reclamo" in texto

    # No es un pago: ni en pagos ni en el recupero.
    assert cliente_http.get("/api/pagos/", headers=h, params={"cobranza_id": cid}).json() == []
    panel = cliente_http.get("/api/panel", headers=h).json()
    assert panel["recupero"]["pagos"] == 0

    # Igual al actual o sin motivo: no.
    assert cliente_http.post(f"/api/cobranzas/{cid}/monto", headers=h,
                             json={"monto_actual": 13_835, "motivo": "otra vez"}).status_code == 422
    assert cliente_http.post(f"/api/cobranzas/{cid}/monto", headers=h,
                             json={"monto_actual": 10}).status_code == 422

    # Solo el admin, por esta vía o por PUT.
    he = login(cliente_http, agregar_usuario(org_a["org_id"], "operador"))
    assert cliente_http.post(f"/api/cobranzas/{cid}/monto", headers=he,
                             json={"monto_actual": 1, "motivo": "no puedo"}).status_code == 403
    assert cliente_http.put(f"/api/cobranzas/{cid}", headers=he, json={"monto_actual": 1}).status_code == 403
    assert float(_cobranza(cliente_http, h, cid)["monto_actual"]) == 13_835


def test_pago_del_capital_con_ggcc_pendientes(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cid = crear_cartera(cliente_http, h, monto=100_000, n=702)["cobranza_id"]

    # Paga el capital, pero quedan los gastos de cobranza: no se cierra.
    r = cliente_http.post("/api/pagos/", headers=h, json={
        "cobranza_id": cid, "monto": 100_000, "capital": 100_000, "quedan_ggcc": True})
    assert r.status_code == 201, r.text
    cob = _cobranza(cliente_http, h, cid)
    assert cob["estado"] == "activa" and cob["situacion"] == "solo_gastos"
    assert float(cob["monto_actual"]) == 0 and cob["fecha_cierre"] is None
    assert any(g["descripcion"].startswith("PENDIENTE GGCC") for g in _gestiones(cliente_http, h, cid))

    # El filtro de la cartera lo encuentra como estado.
    lista = cliente_http.get("/api/cobranzas/", headers=h, params={"estado": "pendiente_ggcc"}).json()
    assert [c["id"] for c in lista] == [cid]
    assert cid not in [c["id"] for c in
                       cliente_http.get("/api/cobranzas/", headers=h, params={"estado": "pagada"}).json()]

    # Paga los GGCC (sin capital): ahora sí queda pagada y sin la marca.
    r = cliente_http.post("/api/pagos/", headers=h, json={
        "cobranza_id": cid, "monto": 15_000, "honorarios": 15_000})
    assert r.status_code == 201, r.text
    cob = _cobranza(cliente_http, h, cid)
    assert cob["estado"] == "pagada" and cob["situacion"] is None
    assert any(g["descripcion"].startswith("GGCC PAGADOS. CUENTA SALDADA") for g in _gestiones(cliente_http, h, cid))


def test_pagada_se_marca_pendiente_ggcc(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cid = crear_cartera(cliente_http, h, monto=50_000, n=703)["cobranza_id"]
    cliente_http.post("/api/pagos/", headers=h, json={"cobranza_id": cid, "monto": 50_000, "capital": 50_000})
    assert _cobranza(cliente_http, h, cid)["estado"] == "pagada"

    # Otra situación en una pagada, no; Pendiente GGCC sí, y la reabre.
    r = cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": cid, "resultado": "situacion", "situacion": "reclamo"})
    assert r.status_code == 422 and "Pendiente GGCC" in r.json()["detail"]
    r = cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": cid, "resultado": "situacion", "situacion": "solo_gastos",
        "descripcion": "El paciente pagó el capital a la clínica"})
    assert r.status_code == 201, r.text
    assert r.json()["descripcion"].startswith("PENDIENTE GGCC.")
    cob = _cobranza(cliente_http, h, cid)
    assert cob["estado"] == "activa" and cob["situacion"] == "solo_gastos" and cob["motivo_cierre"] is None

    # En el informe general sale como "Pendiente GGCC".
    from app.resolucion import EXTRAJUDICIAL
    assert EXTRAJUDICIAL["solo_gastos"][0] == "Pendiente GGCC"


def test_suspendida_y_reclamo_dejan_recordatorio_a_20_dias(cliente_http, org_a):
    from datetime import timedelta
    from app.indicadores import hoy_chile

    h = login(cliente_http, org_a["email"])
    cid = crear_cartera(cliente_http, h, monto=80_000, n=704)["cobranza_id"]
    r = cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": cid, "resultado": "situacion", "situacion": "suspendida_cliente",
        "descripcion": "La clínica pide esperar la revisión de la cuenta"})
    assert r.status_code == 201, r.text
    revisar = hoy_chile() + timedelta(days=20)
    assert f"el {revisar.strftime('%d-%m-%Y')}" in r.json()["descripcion"]
    agenda = cliente_http.get("/api/agenda", headers=h, params={
        "desde": revisar.isoformat(), "hasta": revisar.isoformat()}).json()
    textos = str(agenda)
    assert "Revisar estado de cuenta" in textos

    # Marcarla otra vez no duplica el recordatorio.
    cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": cid, "resultado": "situacion", "situacion": "suspendida_cliente"})
    agenda = cliente_http.get("/api/agenda", headers=h, params={
        "desde": revisar.isoformat(), "hasta": revisar.isoformat()}).json()
    assert str(agenda).count("Revisar estado de cuenta") == 1

    # El reclamo también deja su recordatorio a 20 días.
    otra = crear_cartera(cliente_http, h, monto=60_000, n=705)["cobranza_id"]
    r = cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": otra, "resultado": "situacion", "situacion": "reclamo",
        "descripcion": "Reclama que la cuenta la cubre su seguro"})
    assert r.status_code == 201, r.text
    assert f"revisar la respuesta del reclamo el {revisar.strftime('%d-%m-%Y')}" in r.json()["descripcion"]
    agenda = cliente_http.get("/api/agenda", headers=h, params={
        "desde": revisar.isoformat(), "hasta": revisar.isoformat()}).json()
    assert "Revisar respuesta del reclamo" in str(agenda)
