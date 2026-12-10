"""
Carga masiva de cobranzas: detección de cuentas que ya estaban, una planilla
con varias filiales (de clientes distintos), fecha de traspaso tomada de la
planilla, Excel de cuentas nuevas y cancelar una carga en curso.
"""

from datetime import date
from io import BytesIO

from openpyxl import Workbook, load_workbook

from app import trabajos
from app.database import SessionLocal
from app.models.trabajo import Trabajo
from app.tenancy import activar_organizacion
from tests.conftest import login, rut_valido
from tests.test_negocio import XLSX, cargar

TITULOS = ["Filial", "ID cliente", "Monto deuda", "Rut deudor", "Nombre deudor", "Fecha traspaso"]


def _excel(filas, titulos=TITULOS) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(titulos)
    for f in filas:
        ws.append(f)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _cliente(cliente_http, h, n, nombre):
    r = cliente_http.post("/api/clientes/", headers=h,
                          json={"rut": rut_valido(n), "razon_social": f"{nombre} SpA", "nombre_fantasia": nombre})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _cobranzas(cliente_http, h, cliente):
    return cliente_http.get("/api/cobranzas/", params={"cliente_id": cliente, "limit": 100}, headers=h).json()


def test_varias_filiales_en_una_planilla_sin_elegir_cliente(cliente_http, org_a):
    """La filial dice de qué cliente es cada fila; el mismo ID puede repetirse entre filiales,
    no dentro de la misma."""
    h = login(cliente_http, org_a["email"])
    santiago = _cliente(cliente_http, h, 900, "Clínica RedSalud Santiago")
    providencia = _cliente(cliente_http, h, 901, "Providencia")
    contenido = _excel([
        ["SANTIAGO", "12345", 100000, rut_valido(910), "Deudor A", date(2026, 8, 25)],
        ["PROVIDENCIA", "12345", 200000, rut_valido(911), "Deudor B", date(2026, 8, 26)],
        ["PROVIDENCIA", "12345", 300000, rut_valido(912), "Deudor C", date(2026, 8, 26)],  # repetido en Providencia
        ["LAS CONDES", "999", 300000, rut_valido(913), "Deudor D", None],  # no es cliente ni filial
    ])
    res = cargar(cliente_http, h, "/api/importar/cobranzas", contenido)
    assert res["cobranzas_creadas"] == 2, res
    errores = {e["fila"]: e["error"] for e in res["errores"]}
    assert "repetido en el archivo" in errores[4] and "fila 3" in errores[4]
    assert "Las Condes" in errores[5] or "LAS CONDES" in errores[5]
    assert [c["id_externo"] for c in _cobranzas(cliente_http, h, santiago)] == ["12345"]
    assert [c["id_externo"] for c in _cobranzas(cliente_http, h, providencia)] == ["12345"]

    # Fecha de ingreso = la "Fecha traspaso" de la planilla (no la de hoy ni la elegida en pantalla).
    cob = _cobranzas(cliente_http, h, santiago)[0]
    assert cliente_http.get(f"/api/cobranzas/{cob['id']}", headers=h).json()["fecha_ingreso"] == "2026-08-25"

    # Subir lo mismo otra vez: todo "ya estaba".
    otra = cargar(cliente_http, h, "/api/importar/cobranzas", contenido)
    assert otra["cobranzas_creadas"] == 0 and otra["ya_existian"] == 2 and otra["filiales_creadas"] == []


def test_ya_estaban_aunque_cambie_la_forma_del_id_o_de_la_filial(cliente_http, org_a):
    """Una cuenta no se toma por nueva por un cero a la izquierda, un punto, "Clínica" delante
    de la filial ni porque la del sistema quedó sin filial."""
    h = login(cliente_http, org_a["email"])
    vitacura = _cliente(cliente_http, h, 920, "Vitacura")
    cargar(cliente_http, h, "/api/importar/cobranzas", _excel([
        ["Clínica Vitacura", "0613705-9", 101966, rut_valido(921), "Miriam", None],
        [None, "620607-7", 269180, rut_valido(922), "Manuel", None],
    ]), {"cliente_id": vitacura, "fecha_asignacion": "2026-08-01"})
    assert len(_cobranzas(cliente_http, h, vitacura)) == 2

    res = cargar(cliente_http, h, "/api/importar/cobranzas", _excel([
        ["VITACURA", "613.705-9", 101966, rut_valido(921), "Miriam", None],
        ["Vitacura", "620607-7", 269180, rut_valido(922), "Manuel", None],
        ["Vitacura", "700001-1", 50000, rut_valido(921), "Miriam", None],  # nueva de verdad (mismo deudor)
    ]), {"cliente_id": vitacura, "simular": "true"})
    assert res["ya_existian"] == 2 and res["cobranzas_creadas"] == 1 and res["filiales_creadas"] == [], res
    assert res["nuevas_con_pista"] == 1 and res["excel_nuevas"] is True

    # El Excel de cuentas nuevas dice por qué la nueva podría ya estar.
    trabajo = cliente_http.post("/api/importar/cobranzas", headers=h, data={"cliente_id": vitacura, "simular": "true"},
                                files={"archivo": ("v.xlsx", _excel([
                                    ["Vitacura", "700001-1", 50000, rut_valido(921), "Miriam", None]]), XLSX)}).json()
    xlsx = cliente_http.get(f"/api/importar/trabajos/{trabajo['trabajo_id']}/nuevas", headers=h)
    assert xlsx.status_code == 200
    hoja = load_workbook(BytesIO(xlsx.content)).active
    assert hoja["E2"].value == "700001-1" and "ya tiene 1 cuenta" in hoja["I2"].value
    # La fecha elegida en pantalla vale para las filas que no traen fecha.
    cob = next(c for c in _cobranzas(cliente_http, h, vitacura) if c["id_externo"] == "620607-7")
    assert cliente_http.get(f"/api/cobranzas/{cob['id']}", headers=h).json()["fecha_ingreso"] == "2026-08-01"


def test_filial_de_otro_cliente_no_se_crea_en_el_elegido(cliente_http, org_a):
    h = login(cliente_http, org_a["email"])
    _cliente(cliente_http, h, 930, "Santiago")
    providencia = _cliente(cliente_http, h, 931, "Providencia")
    res = cargar(cliente_http, h, "/api/importar/cobranzas", _excel([
        ["Santiago", "1", 1000, rut_valido(932), "X", None]]), {"cliente_id": providencia})
    assert res["cobranzas_creadas"] == 0 and "es de Santiago" in res["errores"][0]["error"], res
    assert res["filiales_creadas"] == []


def test_cancelar_una_carga_no_deja_nada(cliente_http, org_a):
    """Cancelar detiene la carga en el próximo lote y deshace todo lo de ese archivo."""
    h = login(cliente_http, org_a["email"])
    cliente = _cliente(cliente_http, h, 940, "Cancelada")
    contenido = _excel([["Única", str(i), 1000, rut_valido(1000 + i), f"D{i}", None] for i in range(450)])

    from app import carga_masiva
    db = SessionLocal()
    activar_organizacion(db, org_a["org_id"])
    trabajo = Trabajo(tipo="carga_cobranzas", archivo="c.xlsx", creado_por=org_a["usuario_id"])
    db.add(trabajo)
    db.commit()
    trabajo_id = trabajo.id
    db.close()

    def funcion(sesion, usuario, avance):
        def avance_y_cancelar(hechas, total=None):
            if hechas == 200:  # la persona aprieta "Cancelar" a mitad de camino
                r = cliente_http.post(f"/api/importar/trabajos/{trabajo_id}/cancelar", headers=h)
                assert r.status_code == 200 and r.json()["estado"] == "cancelando", r.text
            avance(hechas, total)
        op = carga_masiva.OpcionesCarga(cliente_id=cliente)
        return carga_masiva.cargar_cobranzas(sesion, usuario, contenido, op, avance_y_cancelar)

    trabajos._ejecutar(trabajo_id, org_a["org_id"], org_a["usuario_id"], None, funcion)
    t = cliente_http.get(f"/api/importar/trabajos/{trabajo_id}", headers=h).json()
    assert t["estado"] == "cancelado" and t["resultado"]["cancelada"] is True, t
    assert _cobranzas(cliente_http, h, cliente) == []
    assert cliente_http.post(f"/api/importar/trabajos/{trabajo_id}/cancelar", headers=h).status_code == 409
