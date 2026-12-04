"""Corregir pagos con historial, gestión del abono anulado y agenda con check."""

from datetime import timedelta
from decimal import Decimal

import psycopg2
import pytest

from app.indicadores import hoy_chile
from tests.conftest import URL_TEST, agregar_usuario, crear_cartera, login


def _cob(c, h, i):
    return c.get(f"/api/cobranzas/{i}", headers=h).json()


def _gestiones(c, h, i):
    return c.get("/api/gestiones/", params={"cobranza_id": i}, headers=h).json()


def test_corregir_un_pago_recalcula_todo_y_guarda_la_version(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    i = crear_cartera(cliente_http, h, monto=100_000, n=901)["cobranza_id"]
    cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": i, "resultado": "acuerdo",
        "acuerdo": {"monto_total_acordado": 110000, "numero_cuotas": 1, "fecha_primera_cuota": hoy_chile().isoformat()}})
    ac = cliente_http.get("/api/acuerdos/", params={"cobranza_id": i}, headers=h).json()[0]
    cuota = cliente_http.get(f"/api/acuerdos/{ac['id']}", headers=h).json()["cuotas"][0]
    pago = cliente_http.post("/api/pagos/", headers=h, json={
        "cobranza_id": i, "cuota_id": cuota["id"], "monto": 110000, "capital": 100000, "honorarios": 10000}).json()
    assert _cob(cliente_http, h, i)["estado"] == "pagada"
    assert any(g["pago_id"] == pago["id"] for g in _gestiones(cliente_http, h, i))

    url = f"/api/pagos/{pago['id']}"
    # El desglose debe cuadrar, el motivo es obligatorio y el capital no supera la deuda.
    assert cliente_http.put(url, headers=h, json={"capital": 50000, "motivo": "mal"}).status_code == 422
    assert cliente_http.put(url, headers=h, json={"monto": 60000, "capital": 50000}).status_code == 422
    assert cliente_http.put(url, headers=h,
                            json={"monto": 210000, "capital": 200000, "motivo": "mal"}).status_code == 400
    r = cliente_http.put(url, headers=h, json={"monto": 60000, "capital": 50000, "motivo": "era la mitad"})
    assert r.status_code == 200, r.text
    assert r.json()["ediciones"] == 1 and r.json()["editado_at"]
    c = _cob(cliente_http, h, i)
    assert c["estado"] == "acuerdo_pago" and Decimal(c["monto_actual"]) == 50000 and c["fecha_cierre"] is None
    det = cliente_http.get(f"/api/acuerdos/{ac['id']}", headers=h).json()
    assert det["estado"] == "vigente" and det["cuotas"][0]["estado"] == "pagada_parcial"
    assert any("PAGO CORREGIDO" in g["descripcion"] and "era la mitad" in g["descripcion"]
               for g in _gestiones(cliente_http, h, i))
    with psycopg2.connect(URL_TEST) as cx, cx.cursor() as cur:
        cur.execute("SELECT version, (datos->>'capital')::numeric FROM pagos_versiones WHERE pago_id = %s",
                    (pago["id"],))
        assert cur.fetchall() == [(0, Decimal(100000))]
    for sql in ("UPDATE pagos SET capital = 1 WHERE id = %s", "DELETE FROM pagos WHERE id = %s"):
        with psycopg2.connect(URL_TEST) as cx, cx.cursor() as cur, pytest.raises(psycopg2.Error):
            cur.execute(sql, (pago["id"],))
    # De vuelta al monto completo: queda saldada otra vez.
    cliente_http.put(url, headers=h, json={"monto": 110000, "capital": 100000, "motivo": "estaba bien"})
    assert _cob(cliente_http, h, i)["estado"] == "pagada"


def test_quien_corrige_y_gestion_del_pago_anulado(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    he = login(cliente_http, agregar_usuario(org_a["org_id"], "operador"))
    i = crear_cartera(cliente_http, h, monto=100_000, n=902)["cobranza_id"]
    ajeno = cliente_http.post("/api/pagos/", headers=h,
                              json={"cobranza_id": i, "monto": 10000, "capital": 10000}).json()
    propio = cliente_http.post("/api/pagos/", headers=he,
                               json={"cobranza_id": i, "monto": 5000, "capital": 5000}).json()
    cambio = {"monto": 6000, "capital": 6000, "motivo": "digitación"}
    assert cliente_http.put(f"/api/pagos/{ajeno['id']}", headers=he, json=cambio).status_code == 403
    assert cliente_http.put(f"/api/pagos/{propio['id']}", headers=he, json=cambio).status_code == 200
    assert Decimal(_cob(cliente_http, h, i)["monto_actual"]) == 84000

    cliente_http.post(f"/api/pagos/{propio['id']}/anular", headers=h, json={"motivo": "Cheque rebotado"})
    g = next(x for x in _gestiones(cliente_http, h, i) if x["pago_id"] == propio["id"])
    assert g["pago_anulado_at"] and g["pago_motivo_anulacion"] == "Cheque rebotado"
    assert Decimal(_cob(cliente_http, h, i)["monto_actual"]) == 90000
    assert cliente_http.put(f"/api/pagos/{propio['id']}", headers=h, json=cambio).status_code == 400


def test_marcar_hecho_en_la_agenda(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    i = crear_cartera(cliente_http, h, n=903)["cobranza_id"]
    hoy = hoy_chile()
    cliente_http.post("/api/gestiones/", headers=h, json={
        "cobranza_id": i, "descripcion": "Llamar hoy", "fecha_proximo_contacto": hoy.isoformat()})

    def agenda():
        return cliente_http.get("/api/agenda", params={"desde": (hoy - timedelta(1)).isoformat(),
                                                       "hasta": hoy.isoformat()}, headers=h).json()

    item = agenda()[0]
    assert item["hecho"] is False and item["clave"].startswith("contacto:")
    assert cliente_http.post("/api/agenda/hecho", headers=h, json={"clave": item["clave"]}).status_code == 204
    assert agenda()[0]["hecho"] is True  # sigue en el calendario, con su check
    assert cliente_http.get("/api/agenda/hoy", headers=h).json() == []
    assert cliente_http.get("/api/agenda/avisos", headers=h).json()["hoy"] == []
    cliente_http.post("/api/agenda/hecho", headers=h, json={"clave": item["clave"], "hecho": False})
    assert len(cliente_http.get("/api/agenda/hoy", headers=h).json()) == 1
    assert cliente_http.post("/api/agenda/hecho", headers=h, json={"clave": "x"}).status_code == 422


# ------------------------------------------------------------ renegociar y etapas

def _acuerdo(c, h, i, **extra):
    return c.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": i, "resultado": "acuerdo",
        "acuerdo": {"monto_total_acordado": 100000, "numero_cuotas": 2, "fecha_primera_cuota": hoy_chile().isoformat(),
                    **extra}})


def test_renegociar_reemplaza_el_acuerdo_con_su_motivo(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    i = crear_cartera(cliente_http, h, monto=100_000, n=904)["cobranza_id"]
    assert _acuerdo(cliente_http, h, i).status_code == 201
    viejo = cliente_http.get("/api/acuerdos/", params={"cobranza_id": i}, headers=h).json()[0]

    # Sin motivo, o con términos malos, no cambia nada: el anterior sigue vigente.
    assert _acuerdo(cliente_http, h, i, renegocia_id=viejo["id"]).status_code == 422
    assert _acuerdo(cliente_http, h, i, renegocia_id=viejo["id"], motivo_renegociacion="fecha mala",
                    pie=200000).status_code == 400
    assert cliente_http.get(f"/api/acuerdos/{viejo['id']}", headers=h).json()["estado"] == "vigente"

    r = _acuerdo(cliente_http, h, i, renegocia_id=viejo["id"], motivo_renegociacion="Me equivoqué en la primera fecha")
    assert r.status_code == 201, r.text
    assert "queda sin efecto. Motivo: Me equivoqué en la primera fecha." in r.json()["descripcion"]
    acuerdos = {a["id"]: a for a in cliente_http.get("/api/acuerdos/", params={"cobranza_id": i}, headers=h).json()}
    nuevo = next(a for a in acuerdos.values() if a["estado"] == "vigente")
    assert acuerdos[viejo["id"]]["estado"] == "renegociado"
    assert acuerdos[viejo["id"]]["reemplazado_por"] == nuevo["id"]
    assert acuerdos[viejo["id"]]["motivo_termino"] == "Me equivoqué en la primera fecha"
    assert _cob(cliente_http, h, i)["estado"] == "acuerdo_pago"
    # La gestión del anterior se ve sin efecto; la del nuevo, no.
    marcas = [g["acuerdo_renegociado"] for g in _gestiones(cliente_http, h, i)]
    assert sorted(marcas) == [False, True]
    grupos = cliente_http.get("/api/acuerdos/seguimiento", headers=h).json()["conteos"]
    assert grupos["renegociados"] == 1 and grupos["baja"] == 0 and grupos["activos"] == 1


def test_renegociar_con_la_calculadora(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    i = crear_cartera(cliente_http, h, monto=600_000, n=905)["cobranza_id"]
    base = {"cobranza_id": i, "capital": 600000, "numero_cuotas": 3, "uf": 39000,
            "fecha_primera_cuota": hoy_chile().isoformat()}
    a = cliente_http.post("/api/calculadora/acuerdo/crear", headers=h, json=base).json()
    assert cliente_http.post("/api/calculadora/acuerdo/crear", headers=h, json=base).status_code == 400
    b = cliente_http.post("/api/calculadora/acuerdo/crear", headers=h, json={
        **base, "renegocia_id": a["id"], "motivo_renegociacion": "pidió otra fecha"})
    assert b.status_code == 201, b.text
    viejo = cliente_http.get(f"/api/acuerdos/{a['id']}", headers=h).json()
    assert viejo["estado"] == "renegociado" and viejo["reemplazado_por"] == b.json()["id"]


def test_etapas_del_acuerdo(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    i = crear_cartera(cliente_http, h, monto=100_000, n=906)["cobranza_id"]
    _acuerdo(cliente_http, h, i)
    a = cliente_http.get("/api/acuerdos/", params={"cobranza_id": i}, headers=h).json()[0]
    url = f"/api/acuerdos/{a['id']}/etapa"
    r = cliente_http.post(url, headers=h, json={"etapa": "enviado"})
    assert r.status_code == 200 and r.json()["etapas"]["enviado"]["estado"] == "lista"
    assert cliente_http.post(url, headers=h, json={"etapa": "aceptado", "estado": "no_aplica"}).status_code == 422
    assert cliente_http.post(url, headers=h, json={"etapa": "notaria", "estado": "no_aplica"}).status_code == 200
    r = cliente_http.post(url, headers=h, json={"etapa": "enviado", "estado": "pendiente"})
    assert set(r.json()["etapas"]) == {"notaria"}
    assert sum("ETAPA DEL ACUERDO" in g["descripcion"] for g in _gestiones(cliente_http, h, i)) == 3
