"""
Gestiones editables con historial ("editado"), acuerdos antiguos, pago del
total, búsqueda por cualquier dato del deudor y traspaso del trabajo de una
cuenta a otra.
"""

from datetime import date, datetime, timedelta, timezone

import psycopg2
import pytest
from sqlalchemy import text

from app.indicadores import ZONA_CHILE, hoy_chile
from tests.conftest import URL_TEST, agregar_usuario, crear_cartera, login


def _tipo(cliente_http, h, codigo):
    return next(t["id"] for t in cliente_http.get("/api/gestiones/tipos", headers=h).json() if t["codigo"] == codigo)


def _gestion(cliente_http, h, cobranza_id, texto="Llamada, no contesta", tipo_id=None):
    r = cliente_http.post("/api/gestiones/", headers=h,
                          json={"cobranza_id": cobranza_id, "descripcion": texto, "tipo_id": tipo_id})
    assert r.status_code == 201, r.text
    return r.json()


def _yo(cliente_http, h):
    return cliente_http.get("/api/auth/me", headers=h).json()


# ------------------------------------------------------------ editar gestiones

def test_cada_uno_edita_sus_gestiones_y_quedan_las_versiones(cliente_http, org_a):
    ha = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, ha, n=801)
    he = login(cliente_http, agregar_usuario(org_a["org_id"], "operador"))
    ejecutivo = _yo(cliente_http, he)["nombre"]
    llamada, whatsapp = _tipo(cliente_http, he, "llamada"), _tipo(cliente_http, he, "whatsapp")
    g = _gestion(cliente_http, he, cartera["cobranza_id"], "Llamé, no contesta", llamada)
    assert g["ediciones"] == 0 and g["editada_at"] is None

    ayer = datetime.now(ZONA_CHILE).replace(microsecond=0) - timedelta(days=1)
    r = cliente_http.put(f"/api/gestiones/{g['id']}", headers=he, json={
        "descripcion": "Le escribí por WhatsApp, responde mañana", "tipo_id": whatsapp,
        "fecha_gestion": ayer.replace(tzinfo=None).isoformat(),  # hora de Chile, como en pantalla
        "fecha_proximo_contacto": (hoy_chile() + timedelta(days=1)).isoformat()})
    assert r.status_code == 200, r.text
    editada = r.json()
    assert editada["ediciones"] == 1 and editada["editada_at"] and editada["editada_por_nombre"] == ejecutivo
    assert editada["usuario_id"] == g["usuario_id"]  # quién la registró no cambia
    assert datetime.fromisoformat(editada["fecha_gestion"]) == ayer

    # Sin cambios no hay versión nueva; una fecha futura no se acepta.
    assert cliente_http.put(f"/api/gestiones/{g['id']}", headers=he,
                            json={"tipo_id": whatsapp}).json()["ediciones"] == 1
    futuro = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    assert cliente_http.put(f"/api/gestiones/{g['id']}", headers=he, json={"fecha_gestion": futuro}).status_code == 422
    assert cliente_http.put(f"/api/gestiones/{g['id']}", headers=he, json={"descripcion": "  "}).status_code == 422
    # Un tipo que pone el sistema no se elige al editar.
    assert cliente_http.put(f"/api/gestiones/{g['id']}", headers=he,
                            json={"tipo_id": _tipo(cliente_http, he, "abono")}).status_code == 422

    # El admin también la corrige; quedan la original y cada versión.
    r = cliente_http.put(f"/api/gestiones/{g['id']}", headers=ha, json={"descripcion": "WhatsApp: pagará el lunes"})
    assert r.json()["ediciones"] == 2
    versiones = cliente_http.get(f"/api/gestiones/{g['id']}/versiones", headers=he).json()
    assert [v["version"] for v in versiones] == [0, 1, 2]
    assert [v["actual"] for v in versiones] == [False, False, True]
    assert versiones[0]["descripcion"] == "Llamé, no contesta" and versiones[0]["escrita_por"] == ejecutivo
    assert versiones[0]["tipo_nombre"] == "Llamada telefónica"
    assert versiones[1]["descripcion"] == "Le escribí por WhatsApp, responde mañana"
    assert versiones[1]["escrita_por"] == ejecutivo
    assert versiones[2]["escrita_por"] == _yo(cliente_http, ha)["nombre"]

    # El historial muestra la versión actual, marcada como editada.
    lista = cliente_http.get("/api/gestiones/", params={"cobranza_id": cartera["cobranza_id"]}, headers=he).json()
    assert lista[0]["descripcion"] == "WhatsApp: pagará el lunes" and lista[0]["ediciones"] == 2


def test_quien_puede_editar(cliente_http, org_a):
    ha = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, ha, n=802)
    he = login(cliente_http, agregar_usuario(org_a["org_id"], "operador"))
    hv = login(cliente_http, agregar_usuario(org_a["org_id"], "viewer"))
    hs = login(cliente_http, agregar_usuario(org_a["org_id"], "supervisor"))

    del_admin = _gestion(cliente_http, ha, cartera["cobranza_id"], "Gestión del admin")
    r = cliente_http.put(f"/api/gestiones/{del_admin['id']}", headers=he, json={"descripcion": "x"})
    assert r.status_code == 403 and "tus propias" in r.json()["detail"]
    assert cliente_http.put(f"/api/gestiones/{del_admin['id']}", headers=hv, json={"descripcion": "x"}).status_code == 403
    # Supervisión tiene el permiso por defecto.
    assert cliente_http.put(f"/api/gestiones/{del_admin['id']}", headers=hs, json={"descripcion": "y"}).status_code == 200

    # Las que deja el sistema (aquí, un acuerdo del ejecutivo): solo con el permiso, y sin cambiar el tipo.
    hoy = hoy_chile()
    r = cliente_http.post("/api/gestiones/completa", headers=he, json={
        "cobranza_id": cartera["cobranza_id"], "resultado": "acuerdo",
        "acuerdo": {"monto_total_acordado": 100000, "numero_cuotas": 2,
                    "fecha_primera_cuota": (hoy + timedelta(days=10)).isoformat()}})
    acuerdo = r.json()
    r = cliente_http.put(f"/api/gestiones/{acuerdo['id']}", headers=he, json={"descripcion": "otro texto"})
    assert r.status_code == 403 and "administración" in r.json()["detail"]
    assert cliente_http.put(f"/api/gestiones/{acuerdo['id']}", headers=ha,
                            json={"tipo_id": _tipo(cliente_http, ha, "llamada")}).status_code == 422
    r = cliente_http.put(f"/api/gestiones/{acuerdo['id']}", headers=ha,
                         json={"descripcion": acuerdo["descripcion"] + " Firmado en notaría."})
    assert r.status_code == 200 and r.json()["ediciones"] == 1

    # Otra organización ni la ve.
    from tests.conftest import crear_organizacion
    hb = login(cliente_http, crear_organizacion()["email"])
    assert cliente_http.put(f"/api/gestiones/{del_admin['id']}", headers=hb, json={"descripcion": "z"}).status_code == 404
    assert cliente_http.get(f"/api/gestiones/{del_admin['id']}/versiones", headers=hb).status_code == 404


def _como_app(cur, org_id):
    cur.execute("SET ROLE cartera_app")
    cur.execute("SELECT set_config('app.organizacion_id', %s, false)", (str(org_id),))


def test_la_base_guarda_la_version_aunque_se_salte_la_app(cliente_http, org_a):
    ha = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, ha, n=803)
    g = _gestion(cliente_http, ha, cartera["cobranza_id"], "Texto original")
    otro = _yo(cliente_http, login(cliente_http, agregar_usuario(org_a["org_id"], "operador")))["id"]

    with psycopg2.connect(URL_TEST) as c, c.cursor() as cur:
        _como_app(cur, org_a["org_id"])
        cur.execute("UPDATE gestiones SET descripcion = 'Corregida', editada_por = %s, ediciones = ediciones + 1 "
                    "WHERE id = %s", (str(org_a["usuario_id"]), g["id"]))
        cur.execute("SELECT version, descripcion, reemplazada_por FROM gestiones_versiones WHERE gestion_id = %s",
                    (g["id"],))
        assert cur.fetchall() == [(0, "Texto original", str(org_a["usuario_id"]))]
    # Sin decir quién edita, sin sumar la edición o cambiando otra cosa: no.
    malos = [
        ("UPDATE gestiones SET descripcion = 'x' WHERE id = %s", (g["id"],)),
        ("UPDATE gestiones SET descripcion = 'x', editada_por = %s WHERE id = %s", (str(org_a["usuario_id"]), g["id"])),
        ("UPDATE gestiones SET usuario_id = %s, editada_por = %s, ediciones = ediciones + 1 WHERE id = %s",
         (otro, str(org_a["usuario_id"]), g["id"])),
        ("UPDATE gestiones SET es_masivo = true, editada_por = %s, ediciones = ediciones + 1 WHERE id = %s",
         (str(org_a["usuario_id"]), g["id"])),
        ("DELETE FROM gestiones WHERE id = %s", (g["id"],)),
        ("UPDATE gestiones_versiones SET descripcion = 'x' WHERE gestion_id = %s", (g["id"],)),
        ("DELETE FROM gestiones_versiones WHERE gestion_id = %s", (g["id"],)),
    ]
    for sql, params in malos:
        with psycopg2.connect(URL_TEST) as c, c.cursor() as cur:
            _como_app(cur, org_a["org_id"])
            with pytest.raises(psycopg2.Error):
                cur.execute(sql, params)
    # Ni siquiera el dueño de las tablas se salta el trigger.
    with psycopg2.connect(URL_TEST) as c, c.cursor() as cur:
        with pytest.raises(psycopg2.Error):
            cur.execute("UPDATE gestiones SET descripcion = 'y' WHERE id = %s", (g["id"],))


# ------------------------------------------------------------ acuerdos antiguos

def test_acuerdo_antiguo_con_cuotas_impagas_que_se_marcan_pagadas(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, h, monto=300_000, n=804)
    hoy = hoy_chile()
    fecha = hoy - timedelta(days=95)
    cuotas = [{"fecha_vencimiento": (fecha + timedelta(days=30 * i)).isoformat(), "monto": 75000} for i in range(1, 5)]
    base = {"monto_total_acordado": 300000, "numero_cuotas": 4,
            "fecha_primera_cuota": cuotas[0]["fecha_vencimiento"], "cuotas": cuotas}

    futuro = cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": cartera["cobranza_id"], "resultado": "acuerdo",
        "acuerdo": {**base, "fecha_acuerdo": (hoy + timedelta(days=1)).isoformat()}})
    assert futuro.status_code == 422

    r = cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": cartera["cobranza_id"], "resultado": "acuerdo", "descripcion": "Acuerdo de agosto",
        "acuerdo": {**base, "fecha_acuerdo": fecha.isoformat()}})
    assert r.status_code == 201, r.text
    gestion = r.json()
    # La gestión queda el día del acuerdo, avisando que se registró después.
    assert datetime.fromisoformat(gestion["fecha_gestion"]).astimezone(ZONA_CHILE).date() == fecha
    assert f"Acuerdo del {fecha.strftime('%d-%m-%Y')}, registrado el {hoy.strftime('%d-%m-%Y')}" in gestion["descripcion"]

    acuerdo = cliente_http.get("/api/acuerdos/", params={"cobranza_id": cartera["cobranza_id"]}, headers=h).json()[0]
    assert acuerdo["fecha_acuerdo"] == fecha.isoformat() and acuerdo["estado"] == "vigente"
    detalle = cliente_http.get(f"/api/acuerdos/{acuerdo['id']}", headers=h).json()
    assert {c["estado"] for c in detalle["cuotas"]} == {"pendiente"}  # todas impagas

    # Se marcan pagadas las que ya pagó, con su fecha: pagos normales (descuentan el saldo).
    for c in detalle["cuotas"][:3]:
        r = cliente_http.post("/api/pagos/", headers=h, json={
            "cobranza_id": cartera["cobranza_id"], "cuota_id": c["id"], "fecha_pago": c["fecha_vencimiento"],
            "monto": 75000, "capital": 75000, "estado_pago": "cuota"})
        assert r.status_code == 201, r.text
    detalle = cliente_http.get(f"/api/acuerdos/{acuerdo['id']}", headers=h).json()
    assert [c["estado"] for c in detalle["cuotas"]] == ["pagada", "pagada", "pagada", "pendiente"]
    assert float(cliente_http.get(f"/api/cobranzas/{cartera['cobranza_id']}", headers=h).json()["monto_actual"]) == 75000


def test_acuerdo_antiguo_calculado(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, h, monto=600_000, n=805)
    fecha = hoy_chile() - timedelta(days=60)
    r = cliente_http.post("/api/calculadora/acuerdo/crear", headers=h, json={
        "cobranza_id": cartera["cobranza_id"], "capital": 600000, "numero_cuotas": 3, "uf": 39000,
        "abono_inicial": 100000, "fecha_acuerdo": fecha.isoformat(),
        "fecha_primera_cuota": (fecha + timedelta(days=30)).isoformat()})
    assert r.status_code == 201, r.text
    acuerdo = r.json()
    assert acuerdo["fecha_acuerdo"] == fecha.isoformat()
    pie = next(c for c in acuerdo["cuotas"] if c["numero_cuota"] == 0)
    assert pie["fecha_vencimiento"] == fecha.isoformat()  # sin fecha de pie: el día del acuerdo
    g = cliente_http.get("/api/gestiones/", params={"cobranza_id": cartera["cobranza_id"]}, headers=h).json()[0]
    assert datetime.fromisoformat(g["fecha_gestion"]).astimezone(ZONA_CHILE).date() == fecha
    assert "registrado el" in g["descripcion"]


# ------------------------------------------------------------ pagó el total

def test_pago_del_total_cumple_el_acuerdo_y_anularlo_lo_reabre(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, h, monto=300_000, n=806)
    hoy = hoy_chile()
    cliente_http.post("/api/gestiones/completa", headers=h, json={
        "cobranza_id": cartera["cobranza_id"], "resultado": "acuerdo",
        "acuerdo": {"monto_total_acordado": 330000, "numero_cuotas": 3,
                    "fecha_primera_cuota": (hoy + timedelta(days=5)).isoformat()}})
    # Pagó todo de una vez: capital completo + honorarios, sin imputar a una cuota.
    r = cliente_http.post("/api/pagos/", headers=h, json={
        "cobranza_id": cartera["cobranza_id"], "monto": 330000, "capital": 300000, "honorarios": 30000})
    assert r.status_code == 201, r.text
    pago = r.json()
    cob = cliente_http.get(f"/api/cobranzas/{cartera['cobranza_id']}", headers=h).json()
    assert cob["estado"] == "pagada" and float(cob["monto_actual"]) == 0
    acuerdo = cliente_http.get("/api/acuerdos/", params={"cobranza_id": cartera["cobranza_id"]}, headers=h).json()[0]
    assert acuerdo["estado"] == "cumplido"
    textos = [g["descripcion"] for g in
              cliente_http.get("/api/gestiones/", params={"cobranza_id": cartera["cobranza_id"]}, headers=h).json()]
    assert any("pagó el total por adelantado" in t for t in textos)

    r = cliente_http.post(f"/api/pagos/{pago['id']}/anular", headers=h, json={"motivo": "Cheque rebotado"})
    assert r.status_code == 200, r.text
    cob = cliente_http.get(f"/api/cobranzas/{cartera['cobranza_id']}", headers=h).json()
    assert cob["estado"] == "acuerdo_pago" and float(cob["monto_actual"]) == 300000
    acuerdo = cliente_http.get("/api/acuerdos/", params={"cobranza_id": cartera["cobranza_id"]}, headers=h).json()[0]
    assert acuerdo["estado"] == "vigente"


# ------------------------------------------------------------ buscar por cualquier dato

def test_buscar_por_cualquier_dato_del_deudor(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, h, n=807)
    otra = crear_cartera(cliente_http, h, n=808)
    deudor = cartera["deudor_id"]
    assert cliente_http.put(f"/api/deudores/{deudor}", headers=h, json={
        "direccion": "Pasaje Los Aromos 1234", "comuna": "Quilpué", "empleador": "Constructora Andina"}).status_code == 200
    assert cliente_http.post(f"/api/deudores/{deudor}/contactos", headers=h,
                             json={"tipo": "email", "valor": "pedro.aromos@correo.cl"}).status_code == 201
    assert cliente_http.post(f"/api/deudores/{otra['deudor_id']}/contactos", headers=h,
                             json={"tipo": "telefono", "valor": "+56 32 255 7788"}).status_code == 201
    assert cliente_http.put(f"/api/cobranzas/{cartera['cobranza_id']}", headers=h,
                            json={"numero_documento": "PG-99812"}).status_code == 200

    def cobranzas(q):
        return cliente_http.get("/api/cobranzas/buscar", params={"q": q}, headers=h).json()

    def deudores(q):
        return cliente_http.get("/api/deudores/buscar", params={"q": q}, headers=h).json()

    casos = [
        ("los aromos", cartera, "Dirección: Pasaje Los Aromos 1234"),
        ("quilpué", cartera, "Comuna: Quilpué"),
        ("andina", cartera, "Empleador: Constructora Andina"),
        ("pedro.aromos", cartera, "Correo: pedro.aromos@correo.cl"),
        ("32 2557788", otra, "Teléfono: +56 32 255 7788"),  # por los dígitos, con otros espacios
        ("PG-998", cartera, "N° documento: PG-99812"),
    ]
    for q, esperada, coincide in casos:
        encontradas = cobranzas(q)
        assert [c["id"] for c in encontradas] == [esperada["cobranza_id"]], q
        assert encontradas[0]["coincide"] == coincide, q
        d = deudores(q)
        assert [x["id"] for x in d] == [esperada["deudor_id"]], q
        assert d[0]["coincide"] == coincide, q
    # Lo de siempre sigue igual y no trae "coincide" (ya se ve a simple vista).
    por_nombre = cobranzas("Deudor 807")
    assert [c["id"] for c in por_nombre] == [cartera["cobranza_id"]] and por_nombre[0]["coincide"] is None
    # Con muy poco texto no se busca en todos los datos.
    assert cobranzas("qu") == []


# ------------------------------------------------------------ pasar el trabajo de una cuenta a otra

def test_transferir_trabajo_del_admin_a_otra_cuenta(cliente_http, org_a):
    ha = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, ha, monto=200_000, n=809)
    email_sgg = agregar_usuario(org_a["org_id"], "operador")
    hs = login(cliente_http, email_sgg)
    sgg = _yo(cliente_http, hs)
    admin_id = str(org_a["usuario_id"])

    g1 = _gestion(cliente_http, ha, cartera["cobranza_id"], "Llamada del admin")
    hoy = hoy_chile()
    cliente_http.post("/api/gestiones/completa", headers=ha, json={
        "cobranza_id": cartera["cobranza_id"], "resultado": "acuerdo",
        "acuerdo": {"monto_total_acordado": 200000, "numero_cuotas": 2,
                    "fecha_primera_cuota": (hoy + timedelta(days=5)).isoformat()}})
    cliente_http.post("/api/pagos/", headers=ha, json={"cobranza_id": cartera["cobranza_id"], "monto": 1000, "capital": 1000})
    # Una gestión de carga masiva del admin: se queda con el admin.
    from app.models.gestion import Gestion
    from app.tenancy import sesion_sistema
    with sesion_sistema() as db:
        db.add(Gestion(organizacion_id=org_a["org_id"], cobranza_id=cartera["cobranza_id"],
                       usuario_id=org_a["usuario_id"], descripcion="Carga masiva", es_masivo=True))
        db.commit()

    # Solo el admin, a una cuenta distinta y activa del equipo.
    assert cliente_http.post(f"/api/usuarios/{admin_id}/transferir", headers=hs,
                             json={"destino_id": sgg["id"]}).status_code == 403
    assert cliente_http.post(f"/api/usuarios/{admin_id}/transferir", headers=ha,
                             json={"destino_id": admin_id}).status_code == 422

    previa = cliente_http.get(f"/api/usuarios/{admin_id}/transferencia", params={"destino_id": sgg["id"]}, headers=ha)
    assert previa.status_code == 200, previa.text
    # gestiones: la llamada, la del acuerdo y la del abono; la masiva se queda.
    assert previa.json() == {"gestiones": 3, "acuerdos": 1, "pagos": 1, "recordatorios": 0, "masivas_se_quedan": 1}

    r = cliente_http.post(f"/api/usuarios/{admin_id}/transferir", headers=ha, json={"destino_id": sgg["id"]})
    assert r.status_code == 200, r.text
    assert r.json()["transferido"] == {"gestiones": 3, "acuerdos": 1, "pagos": 1, "recordatorios": 0}

    historial = cliente_http.get("/api/gestiones/", params={"cobranza_id": cartera["cobranza_id"]}, headers=hs).json()
    por_texto = {g["descripcion"]: g for g in historial}
    assert por_texto["Llamada del admin"]["usuario_nombre"] == sgg["nombre"]
    assert por_texto["Llamada del admin"]["ediciones"] == 0  # no queda como editada
    assert por_texto["Carga masiva"]["usuario_id"] == admin_id
    # Ahora SGG puede editar la que era del admin.
    assert cliente_http.put(f"/api/gestiones/{g1['id']}", headers=hs, json={"descripcion": "Mía"}).status_code == 200
    assert cliente_http.get(f"/api/usuarios/{admin_id}/transferencia", params={"destino_id": sgg["id"]},
                            headers=ha).json()["gestiones"] == 0

    # La protección de la base quedó encendida otra vez.
    from app.database import SessionLocal
    db = SessionLocal()
    try:
        with pytest.raises(Exception):
            db.execute(text("UPDATE gestiones SET usuario_id = :u WHERE id = :g"), {"u": admin_id, "g": g1["id"]})
    finally:
        db.rollback()
        db.close()


def test_transferir_solo_lo_registrado_en_un_periodo(cliente_http, org_a):
    """Cuenta el día en que se registró (hora de Chile), no la fecha de la gestión."""
    ha = login(cliente_http, org_a["email"])
    cartera = crear_cartera(cliente_http, ha, monto=200_000, n=810)
    sgg = _yo(cliente_http, login(cliente_http, agregar_usuario(org_a["org_id"], "operador")))
    admin_id = str(org_a["usuario_id"])
    lunes, viernes = date(2026, 11, 30), date(2026, 12, 4)

    from app.models.gestion import Gestion
    from app.tenancy import sesion_sistema
    registradas = {
        "domingo 23:59": datetime(2026, 11, 29, 23, 59, tzinfo=ZONA_CHILE),
        "lunes 00:00": datetime(2026, 11, 30, 0, 0, tzinfo=ZONA_CHILE),
        "viernes 23:30": datetime(2026, 12, 4, 23, 30, tzinfo=ZONA_CHILE),  # en UTC ya es sábado
        "sábado 00:00": datetime(2026, 12, 5, 0, 0, tzinfo=ZONA_CHILE),
    }
    with sesion_sistema() as db:
        for texto, cuando in registradas.items():
            db.add(Gestion(organizacion_id=org_a["org_id"], cobranza_id=cartera["cobranza_id"],
                           usuario_id=org_a["usuario_id"], descripcion=texto, created_at=cuando,
                           fecha_gestion=datetime(2026, 10, 1, 12, tzinfo=ZONA_CHILE)))
        db.commit()

    periodo = {"destino_id": sgg["id"], "desde": lunes.isoformat(), "hasta": viernes.isoformat()}
    ruta = f"/api/usuarios/{admin_id}"
    alreves = {**periodo, "desde": viernes.isoformat(), "hasta": lunes.isoformat()}
    assert cliente_http.get(f"{ruta}/transferencia", params=alreves, headers=ha).status_code == 422
    assert cliente_http.post(f"{ruta}/transferir", json=alreves, headers=ha).status_code == 422

    previa = cliente_http.get(f"{ruta}/transferencia", params=periodo, headers=ha).json()
    r = cliente_http.post(f"{ruta}/transferir", headers=ha, json=periodo)
    assert r.status_code == 200, r.text
    assert r.json()["transferido"] == {k: v for k, v in previa.items() if k != "masivas_se_quedan"}

    historial = cliente_http.get("/api/gestiones/", params={"cobranza_id": cartera["cobranza_id"]}, headers=ha).json()
    de_sgg = {g["descripcion"] for g in historial if g["usuario_id"] == sgg["id"]} & set(registradas)
    assert de_sgg == {"lunes 00:00", "viernes 23:30"}
