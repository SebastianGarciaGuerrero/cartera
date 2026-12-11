"""
Resolución de la cobranza y Excel del informe general: la situación que
marca el equipo como resultado de la gestión (reclamo, pendiente solo gastos
de cobranza…) y la resolución que sale sola de pagos, acuerdos, gestiones y
trámites judiciales.
"""

from datetime import timedelta
from io import BytesIO

from openpyxl import load_workbook

from app.indicadores import hoy_chile
from tests.conftest import agregar_usuario, crear_cartera, login, rut_valido


def _completa(cliente_http, h, **datos):
    return cliente_http.post("/api/gestiones/completa", headers=h, json=datos)


def _cobranza(cliente_http, h, cobranza_id):
    return cliente_http.get(f"/api/cobranzas/{cobranza_id}", headers=h).json()


def _tipo_gestion(cliente_http, h, codigo):
    return next(t["id"] for t in cliente_http.get("/api/gestiones/tipos", headers=h).json() if t["codigo"] == codigo)


def test_situacion_como_resultado_de_la_gestion(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, h, monto=200_000, n=501)
    cid = cartera["cobranza_id"]
    llamada = _tipo_gestion(cliente_http, h, "llamada")

    # "Otra situación" exige decir cuál; una desconocida no entra.
    assert _completa(cliente_http, h, cobranza_id=cid, resultado="situacion", situacion="otra").status_code == 422
    assert _completa(cliente_http, h, cobranza_id=cid, resultado="situacion", situacion="inventada").status_code == 422
    assert _completa(cliente_http, h, cobranza_id=cid, resultado="situacion").status_code == 422
    # Quitar una situación que no hay.
    assert _completa(cliente_http, h, cobranza_id=cid, resultado="situacion", situacion="ninguna").status_code == 422

    r = _completa(cliente_http, h, cobranza_id=cid, resultado="situacion", situacion="reclamo", tipo_id=llamada,
                  descripcion="Reclama cobertura SIS de la clínica", fecha_proximo_contacto=
                  (hoy_chile() + timedelta(days=15)).isoformat())
    assert r.status_code == 201, r.text
    gestion = r.json()
    assert gestion["descripcion"].startswith("RECLAMO.")
    assert "Vía: Llamada telefónica." in gestion["descripcion"] and "SIS" in gestion["descripcion"]
    assert gestion["fecha_proximo_contacto"] == (hoy_chile() + timedelta(days=15)).isoformat()
    cob = _cobranza(cliente_http, h, cid)
    assert cob["situacion"] == "reclamo" and cob["situacion_nota"] == "Reclama cobertura SIS de la clínica"
    assert cob["situacion_desde"] == hoy_chile().isoformat()
    # Es una gestión con su tipo propio en el historial (como acuerdo o abono).
    detalle = cliente_http.get(f"/api/gestiones/{gestion['id']}", headers=h).json()
    assert detalle["tipo"]["codigo"] == "situacion_reclamo" and detalle["tipo"]["nombre"] == "Reclamo"

    # Cambia a "pendiente solo gastos" y después se resuelve.
    r = _completa(cliente_http, h, cobranza_id=cid, resultado="situacion", situacion="solo_gastos")
    assert r.status_code == 201 and "Antes: Reclamo." in r.json()["descripcion"]
    assert _cobranza(cliente_http, h, cid)["situacion"] == "solo_gastos"
    r = _completa(cliente_http, h, cobranza_id=cid, resultado="situacion", situacion="ninguna",
                  descripcion="El cliente confirma que se pagaron los gastos")
    assert r.status_code == 201 and r.json()["descripcion"].startswith("SITUACIÓN RESUELTA")
    cob = _cobranza(cliente_http, h, cid)
    assert cob["situacion"] is None and cob["situacion_desde"] is None

    # Un viewer no puede marcar; una cobranza cerrada tampoco se marca.
    hv = login(cliente_http, agregar_usuario(org_a["org_id"], "viewer"))
    assert _completa(cliente_http, h=hv, cobranza_id=cid, resultado="situacion",
                     situacion="reclamo").status_code == 403
    cliente_http.post("/api/pagos/", headers=h, json={"cobranza_id": cid, "monto": 200_000, "capital": 200_000})
    assert _cobranza(cliente_http, h, cid)["estado"] == "pagada"
    r = _completa(cliente_http, h, cobranza_id=cid, resultado="situacion", situacion="reclamo")
    assert r.status_code == 422 and "cerrada" in r.json()["detail"]


def test_situaciones_nuevas_y_su_etapa(cliente_http, org_a):
    """Quiebra, inubicable y antieconómico demandar (del sistema antiguo): cada una en su etapa."""
    h = login(cliente_http, org_a["email"])
    cid = crear_cartera(cliente_http, h, monto=150_000, n=502)["cobranza_id"]
    for situacion, nombre, etapa in [("inubicable", "Inubicable", "en_riesgo"),
                                     ("quiebra", "Deudor en quiebra", "en_espera"),
                                     ("antieconomico", "Antieconómico demandar", "en_espera")]:
        r = _completa(cliente_http, h, cobranza_id=cid, resultado="situacion", situacion=situacion)
        assert r.status_code == 201, r.text
        detalle = cliente_http.get(f"/api/gestiones/{r.json()['id']}", headers=h).json()
        assert detalle["tipo"]["codigo"] == f"situacion_{situacion}" and detalle["tipo"]["nombre"] == nombre
        res = cliente_http.get("/api/cobranzas/resoluciones", headers=h, params={"ids": [cid]}).json()[cid]
        assert res["clave"] == situacion and res["etapa"]["clave"] == etapa, res


def test_sin_contactar_y_contactado(cliente_http, org_a):
    """Las gestiones masivas no cuentan; "no contesta" es intento; una llamada es contacto."""
    from app.models.gestion import Gestion
    from app.tenancy import sesion_sistema

    h = login(cliente_http, org_a["email"])
    cid = crear_cartera(cliente_http, h, monto=120_000, n=503)["cobranza_id"]

    def resolucion():
        return cliente_http.get("/api/cobranzas/resoluciones", headers=h, params={"ids": [cid]}).json()[cid]

    assert resolucion()["clave"] == "sin_gestion" and resolucion()["etapa"]["clave"] == "sin_contactar"
    # Una gestión masiva (de una carga) no la saca de "sin gestiones".
    with sesion_sistema() as db:
        db.add(Gestion(organizacion_id=org_a["org_id"], cobranza_id=cid, usuario_id=org_a["usuario_id"],
                       tipo_id=_tipo_gestion(cliente_http, h, "llamada"), descripcion="Carga masiva",
                       es_masivo=True))
        db.commit()
    assert resolucion()["clave"] == "sin_gestion"
    # "No contesta": hay gestión del equipo pero sin contacto.
    _completa(cliente_http, h, cobranza_id=cid, tipo_id=_tipo_gestion(cliente_http, h, "no_contesta"),
              descripcion="No contesta")
    r = resolucion()
    assert r["clave"] == "intentando" and r["etapa"]["clave"] == "sin_contactar", r
    # Una llamada con contacto: contactado sin compromiso.
    _completa(cliente_http, h, cobranza_id=cid, tipo_id=_tipo_gestion(cliente_http, h, "llamada"),
              descripcion="Contesta, revisará su situación")
    r = resolucion()
    assert r["clave"] == "en_gestion" and r["etapa"]["nombre"] == "Contactado sin compromiso", r


def _nueva(cliente_http, h, cliente_id, n, monto=100_000, filial_id=None):
    r = cliente_http.post("/api/deudores/", headers=h, json={"rut": rut_valido(n + 5000), "nombre": f"Deudor {n:03d}"})
    assert r.status_code == 201, r.text
    r = cliente_http.post("/api/cobranzas/", headers=h, json={
        "cliente_id": cliente_id, "deudor_id": r.json()["id"], "monto_original": monto,
        "id_externo": f"SAP-{n}", "filial_id": filial_id})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_excel_estado_de_cartera(cliente_http, org_a, org_b):
    h = login(cliente_http, org_a["email"])
    hoy = hoy_chile()
    base = crear_cartera(cliente_http, h, monto=100_000, n=601)
    cliente_id = base["cliente_id"]
    norte = cliente_http.post("/api/filiales/", headers=h, json={"cliente_id": cliente_id, "nombre": "Iquique"}).json()
    sur = cliente_http.post("/api/filiales/", headers=h, json={"cliente_id": cliente_id, "nombre": "Temuco"}).json()
    llamada = _tipo_gestion(cliente_http, h, "llamada")

    # Sin gestiones (la de crear_cartera queda en Iquique sin tocar).
    cliente_http.put(f"/api/cobranzas/{base['cobranza_id']}", headers=h, json={"filial_id": norte["id"]})
    # En gestión, con próximo contacto.
    en_gestion = _nueva(cliente_http, h, cliente_id, 1, filial_id=norte["id"])
    _completa(cliente_http, h, cobranza_id=en_gestion, tipo_id=llamada, descripcion="No contesta, volver a llamar",
              fecha_proximo_contacto=(hoy + timedelta(days=2)).isoformat())
    # Acuerdo al día y acuerdo atrasado.
    al_dia = _nueva(cliente_http, h, cliente_id, 2, monto=300_000, filial_id=norte["id"])
    r = cliente_http.post("/api/acuerdos/", headers=h, json={
        "cobranza_id": al_dia, "monto_total_acordado": 300_000, "numero_cuotas": 3,
        "fecha_primera_cuota": (hoy + timedelta(days=10)).isoformat(), "capital": 300_000})
    assert r.status_code == 201, r.text
    atrasado = _nueva(cliente_http, h, cliente_id, 3, monto=300_000, filial_id=sur["id"])
    r = cliente_http.post("/api/acuerdos/", headers=h, json={
        "cobranza_id": atrasado, "monto_total_acordado": 300_000, "numero_cuotas": 3,
        "fecha_primera_cuota": (hoy - timedelta(days=40)).isoformat(), "capital": 300_000})
    assert r.status_code == 201, r.text
    # Abona sin acuerdo y pagada.
    abona = _nueva(cliente_http, h, cliente_id, 4, monto=100_000, filial_id=sur["id"])
    cliente_http.post("/api/pagos/", headers=h, json={"cobranza_id": abona, "monto": 30_000, "capital": 30_000})
    pagada = _nueva(cliente_http, h, cliente_id, 5, monto=50_000, filial_id=sur["id"])
    cliente_http.post("/api/pagos/", headers=h, json={"cobranza_id": pagada, "monto": 55_000, "capital": 50_000,
                                                       "honorarios": 5_000})
    # Reclamo (marcado por el equipo) y promesa.
    reclamo = _nueva(cliente_http, h, cliente_id, 6, filial_id=sur["id"])
    _completa(cliente_http, h, cobranza_id=reclamo, resultado="situacion", situacion="reclamo",
              descripcion="Reclamo Isapre")
    promesa = _nueva(cliente_http, h, cliente_id, 7, filial_id=sur["id"])
    _completa(cliente_http, h, cobranza_id=promesa, resultado="promesa",
              promesa={"fecha": (hoy + timedelta(days=5)).isoformat()})
    # Demandada: último trámite "encarga notificación" → "Encargada a receptor".
    demandada = _nueva(cliente_http, h, cliente_id, 8, monto=900_000, filial_id=norte["id"])
    tribunal = cliente_http.get("/api/judicial/tribunales", headers=h).json()[0]
    causa = cliente_http.post("/api/judicial/causas", headers=h, json={
        "cobranza_ids": [demandada], "rol": "C-3494-2026", "tribunal_id": tribunal["id"],
        "procedimiento": "ejecutivo"}).json()
    tipos = {t["codigo"]: t["id"] for t in cliente_http.get("/api/judicial/tipos-tramite", headers=h).json()}
    assert "oficio_bancos" in tipos and "apercibimiento_banco" in tipos
    r = cliente_http.post(f"/api/judicial/causas/{causa['id']}/tramites", headers=h, json={
        "tipo_id": tipos["encarga_notificacion"], "fecha": hoy.isoformat(), "descripcion": "Receptor Pérez"})
    assert r.status_code == 201, r.text

    # La resolución de cada una con su etapa (la ficha y Cartera la piden por id).
    r = cliente_http.get("/api/cobranzas/resoluciones", headers=h,
                         params={"ids": [en_gestion, al_dia, atrasado, reclamo, pagada, demandada]})
    assert r.status_code == 200, r.text
    res = r.json()
    assert res[en_gestion]["etapa"]["nombre"] == "Contactado sin compromiso"
    assert res[al_dia]["etapa"]["clave"] == "compromiso" and res[al_dia]["nombre"] == "Acuerdo de pago al día"
    assert res[atrasado]["etapa"]["clave"] == "en_riesgo"
    assert res[reclamo]["etapa"]["clave"] == "en_espera" and res[reclamo]["detalle"].startswith("Reclamo Isapre")
    assert res[pagada]["etapa"]["clave"] == "terminada"
    assert res[demandada]["etapa"]["clave"] == "judicial"
    assert res[demandada]["judicial"]["nombre"] == "Encargada a receptor"
    # Otra organización no ve estas cobranzas.
    h_b = login(cliente_http, org_b["email"])
    assert cliente_http.get("/api/cobranzas/resoluciones", headers=h_b, params={"ids": [al_dia]}).json() == {}

    r = cliente_http.get("/api/exportar/estado-cartera", params={"cliente_id": cliente_id}, headers=h)
    assert r.status_code == 200, r.text
    assert "Informe_general" in r.headers["content-disposition"]
    wb = load_workbook(BytesIO(r.content))
    assert wb.sheetnames == ["Resumen", "Iquique", "Temuco"]

    resumen = wb["Resumen"]
    assert resumen["A1"].value == "Informe general"
    # Montos con punto de miles escrito en el formato (19.000 en cualquier computador).
    assert '"."' in resumen["C6"].number_format and "," not in resumen["C6"].number_format
    textos = [c for fila in resumen.iter_rows(values_only=True) for c in fila if c is not None]
    for nombre in ("Sin gestiones aún", "Contactado, sin compromiso", "Promesa de pago", "Acuerdo de pago al día",
                   "Acuerdo con cuotas atrasadas", "Abona sin acuerdo", "Reclamo", "En cobranza judicial",
                   "Pagado", "Encargada a receptor", "Por filial", "Qué significa cada resolución",
                   "Etapa de resolución", "Sin contactar", "Contactado sin compromiso", "Con compromiso", "En riesgo", "En espera", "Terminada"):
        assert nombre in textos, nombre
    assert 9 in textos  # cobranzas

    def detalle(hoja):
        ws = wb[hoja]
        encabezados = [c.value for c in ws[5]]
        filas = [dict(zip(encabezados, fila)) for fila in ws.iter_rows(min_row=6, values_only=True)]
        return encabezados, filas

    encabezados, norte_filas = detalle("Iquique")
    assert encabezados[:4] == ["N°", "ID cliente", "Deudor", "RUT"]
    assert "Resolución judicial" in encabezados and "Gestión 1" in encabezados
    por_deudor = {f["Deudor"]: f for f in norte_filas}
    assert por_deudor["Deudor 001"]["Resolución"] == "Contactado, sin compromiso"
    assert "Próximo contacto" in por_deudor["Deudor 001"]["Detalle"]
    assert "No contesta, volver a llamar" in por_deudor["Deudor 001"]["Gestión 1"]
    assert por_deudor["Deudor 002"]["Resolución"] == "Acuerdo de pago al día"
    assert por_deudor["Deudor 002"]["Etapa de resolución"] == "Con compromiso"
    assert por_deudor["Deudor 008"]["Resolución"] == "En cobranza judicial"
    assert por_deudor["Deudor 008"]["Resolución judicial"] == "Encargada a receptor"
    assert por_deudor["Deudor 008"]["Rol"] == "C-3494-2026"
    assert "Receptor Pérez" in por_deudor["Deudor 008"]["Trámite 1"]
    assert por_deudor["Deudor 601"]["Resolución"] == "Sin gestiones aún"
    # Cada celda del detalle con su recuadro, para no perderse en la fila.
    ws = wb["Iquique"]
    borde = ws.cell(row=6, column=10).border
    assert all(getattr(borde, lado).style == "thin" for lado in ("left", "right", "top", "bottom"))
    assert '"."' in ws.cell(row=6, column=5).number_format  # Monto asignado

    _, sur_filas = detalle("Temuco")
    por_deudor = {f["Deudor"]: f for f in sur_filas}
    assert por_deudor["Deudor 003"]["Resolución"] == "Acuerdo con cuotas atrasadas"
    assert por_deudor["Deudor 003"]["Detalle"] == "2 cuotas vencidas · 0 de 3 pagadas"
    assert por_deudor["Deudor 004"]["Resolución"] == "Abona sin acuerdo"
    assert float(por_deudor["Deudor 004"]["Recuperado"]) == 30_000
    assert float(por_deudor["Deudor 004"]["Saldo"]) == 70_000
    assert por_deudor["Deudor 005"]["Resolución"] == "Pagado"
    assert por_deudor["Deudor 006"]["Resolución"] == "Reclamo"
    assert por_deudor["Deudor 006"]["Detalle"].startswith("Reclamo Isapre")
    assert por_deudor["Deudor 007"]["Resolución"] == "Promesa de pago"
    # Ordenadas por resolución: lo en curso antes que lo pagado.
    orden = [f["Resolución"] for f in sur_filas]
    assert orden.index("Promesa de pago") < orden.index("Reclamo") < orden.index("Pagado")

    # Sin cerradas: la pagada no sale; por filial: solo esa hoja.
    r = cliente_http.get("/api/exportar/estado-cartera", headers=h,
                         params={"cliente_id": cliente_id, "filial_id": sur["id"], "cerradas": "false"})
    wb = load_workbook(BytesIO(r.content))
    assert wb.sheetnames == ["Resumen", "Temuco"]
    deudores = [f[2] for f in wb["Temuco"].iter_rows(min_row=6, values_only=True)]
    assert "Deudor 005" not in deudores and "Deudor 006" in deudores

    # Otra organización no ve este cliente.
    hb = login(cliente_http, org_b["email"])
    assert cliente_http.get("/api/exportar/estado-cartera", params={"cliente_id": cliente_id},
                            headers=hb).status_code == 404
